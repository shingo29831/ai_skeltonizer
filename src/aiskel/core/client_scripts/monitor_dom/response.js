  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function isInsideThoughtChunk(el) {
    return Boolean(el && el.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
  }

  function getGeminiTopResponseChunks(turn) {
    if (!turn) return [];
    const panelSelector = '.markdown.markdown-main-panel, code-block';
    const panelMatches = Array.from(turn.querySelectorAll(panelSelector)).filter((el) => {
      if (isInsideThoughtChunk(el)) return false;
      if (el.closest('.response-footer, [data-aiskel-ui="true"]')) return false;
      let p = el.parentElement;
      while (p && p !== turn) {
        if (p.matches && p.matches(panelSelector)) return false;
        p = p.parentElement;
      }
      return true;
    });
    if (panelMatches.length) return panelMatches;
    const fallbackSelectors = [
      'message-content',
      'structured-content-container.model-response-text',
      'model-response-content',
      'response-container',
    ];
    for (const sel of fallbackSelectors) {
      const matches = Array.from(turn.querySelectorAll(sel)).filter((el) => {
        if (isInsideThoughtChunk(el)) return false;
        if (el.closest('.response-footer, [data-aiskel-ui="true"]')) return false;
        let p = el.parentElement;
        while (p && p !== turn) {
          if (p.matches && p.matches(sel)) return false;
          p = p.parentElement;
        }
        return true;
      });
      if (matches.length) return matches;
    }
    return [];
  }

  function findFirstModelContentRoot(turn) {
    if (!turn) return null;
    const selectors = [
      '[data-turn-role="Model"] .turn-content',
      '.model-prompt-container .turn-content',
      '.agent-turn .turn-content, .model-turn .turn-content',
      '[data-turn-role="Model"]',
      '.model-prompt-container',
      '.agent-turn, .model-turn',
      'structured-content-container.model-response-text',
      'message-content',
      '.markdown.markdown-main-panel',
      'model-response-content',
      'response-container',
    ];
    for (const sel of selectors) {
      const nodes = turn.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isInsideThoughtChunk(node) && !node.closest('.response-footer, [data-aiskel-ui="true"]')) {
          return node;
        }
      }
    }
    if (
      turn.matches &&
      turn.matches('[data-turn-role="Model"], .model-prompt-container, .agent-turn, .model-turn') &&
      !isInsideThoughtChunk(turn) &&
      !turn.closest('.response-footer, [data-aiskel-ui="true"]')
    ) {
      return turn;
    }
    return null;
  }

  function normalizeKatexArtifacts(text) {
    if (!text) return '';
    // KaTeXのTeX展開で混入した\vert表記を元のパイプ記号へ復元する
    return String(text)
      .replace(/\\vert\{\}\\vert\{\}/g, '||')
      .replace(/\\vert\{\}/g, '|');
  }

  function extractKatexElementText(node) {
    if (!node) return '';
    const dataMath = node.getAttribute ? (node.getAttribute('data-math') || '') : '';
    if (dataMath) return normalizeKatexArtifacts(dataMath);
    const katexHtml = node.querySelector ? node.querySelector('.katex-html') : null;
    if (katexHtml) return normalizeKatexArtifacts(katexHtml.textContent || '');
    return normalizeKatexArtifacts(node.textContent || '');
  }

  function extractCodeElementText(el) {
    if (!el) return '';
    const complexSelector =
      'br, div, p, li, tr, .katex, [data-math], .katex-mathml, [aria-hidden="true"], ' +
      '.sr-only, .visually-hidden, .cdk-visually-hidden, ' +
      'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script';
    if (!el.querySelector || !el.querySelector(complexSelector)) {
      return normalizeKatexArtifacts(el.textContent || '');
    }
    const skipSelector =
      '.katex-mathml, .sr-only, .visually-hidden, .cdk-visually-hidden, ' +
      'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script';
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.matches && (node.matches(skipSelector) || (node.matches('[aria-hidden="true"]') && !node.closest('.katex')))) {
        return;
      }
      if (node.matches && node.matches('.katex, [data-math]')) {
        parts.push(extractKatexElementText(node));
        return;
      }
      const tag = (node.tagName || '').toUpperCase();
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      const isLineBlock = tag === 'DIV' || tag === 'P' || tag === 'LI' || tag === 'TR';
      if (isLineBlock && parts.length) {
        const last = parts[parts.length - 1];
        if (last && !last.endsWith('\n')) parts.push('\n');
      }
      for (let child = node.firstChild; child; child = child.nextSibling) {
        walk(child);
      }
      if (isLineBlock && parts.length) {
        const last = parts[parts.length - 1];
        if (last && !last.endsWith('\n')) parts.push('\n');
      }
    };
    walk(el);
    return normalizeKatexArtifacts(parts.join(''));
  }

  function extractFallbackModelTurnText(turn, options) {
    if (!turn) return '';
    const modelRoot = findFirstModelContentRoot(turn) || turn;
    if (typeof serializeResponseNode === 'function') {
      return serializeResponseNode(modelRoot, options).replace(/\n{3,}/g, '\n\n').trim();
    }
    if (options && options.excludeCodeBlocks) return '';
    return normalizeKatexArtifacts(modelRoot.innerText || modelRoot.textContent || '').trim();
  }

  function collectResponseTexts(turns) {
    const codeTexts = [];
    const inlineCodeTexts = [];
    const bodyTexts = [];
    for (const turn of turns) {
      let turnHasBody = false;
      let turnHasCodeBlock = false;
      const codeBlockHosts = turn.querySelectorAll('ms-code-block, code-block');
      for (const host of codeBlockHosts) {
        if (isInsideThoughtChunk(host)) continue;
        if (host.parentElement && host.parentElement.closest('ms-code-block, code-block')) continue;
        const codeNodes = host.querySelectorAll('pre code');
        const targets = codeNodes.length ? codeNodes : host.querySelectorAll('pre');
        for (const el of targets) {
          const txt = extractCodeElementText(el).trim();
          if (txt) {
            codeTexts.push(txt);
            turnHasCodeBlock = true;
          }
        }
      }
      const standalonePres = turn.querySelectorAll('pre');
      for (const preEl of standalonePres) {
        if (isInsideThoughtChunk(preEl) || preEl.closest('ms-code-block, code-block, [data-aiskel-ui="true"]')) continue;
        const txt = extractCodeElementText(preEl).trim();
        if (txt) codeTexts.push(txt);
      }
      const inlineCodes = turn.querySelectorAll('code, .inline-code');
      for (const el of inlineCodes) {
        if (isInsideThoughtChunk(el) || el.closest('ms-code-block, code-block, pre')) continue;
        const txt = extractCodeElementText(el).trim();
        if (txt) inlineCodeTexts.push(txt);
      }
      const textChunks = turn.querySelectorAll('ms-text-chunk');
      for (const chunk of textChunks) {
        if (isInsideThoughtChunk(chunk)) continue;
        const txt = typeof serializeResponseNode === 'function'
          ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
          : normalizeKatexArtifacts(chunk.innerText || chunk.textContent || '').trim();
        if (txt) {
          bodyTexts.push(txt);
          turnHasBody = true;
        }
      }
      if (!textChunks.length) {
        const geminiChunks = getGeminiTopResponseChunks(turn);
        for (const chunk of geminiChunks) {
          const txt = typeof serializeResponseNode === 'function'
            ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
            : normalizeKatexArtifacts(chunk.innerText || chunk.textContent || '').trim();
          if (txt) {
            bodyTexts.push(txt);
            turnHasBody = true;
          }
        }
      }
      // ms-text-chunk未使用のエラー・単文応答を取りこぼさないためのフォールバック
      if (!turnHasBody && !turnHasCodeBlock) {
        const fallbackTxt = extractFallbackModelTurnText(turn);
        if (fallbackTxt) bodyTexts.push(fallbackTxt);
      }
    }
    return { codeTexts, inlineCodeTexts, bodyTexts };
  }

  function buildBaseTurnIdentifier(ctx) {
    const explicitIds = ctx.modelTurns.map((t) => (t.id || '').trim()).filter(Boolean);
    const indexPart = 'u' + ctx.userTurnCount + ':idx' + ctx.modelIndices.join(',');
    return explicitIds.length ? indexPart + ':' + explicitIds.join(',') : indexPart;
  }

  function buildTurnIdentifier(ctx, seq) {
    return buildBaseTurnIdentifier(ctx) + ':r' + seq;
  }

  function buildModelTurnsContentSignature(turns) {
    if (!Array.isArray(turns) || !turns.length) return '';
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    if (!bodyTexts.length && !codeTexts.length && !inlineCodeTexts.length) {
      return '';
    }
    // 別コンテナのコードブロック遅延更新を見逃さないよう全テキスト群を署名対象化
    const combined = [
      bodyTexts.join('\n'),
      codeTexts.join('\n'),
      inlineCodeTexts.join('\n'),
    ].join('\n---\n');
    return (
      'b' + bodyTexts.length + ':c' + codeTexts.length + ':i' + inlineCodeTexts.length +
      '::' + combined.length + '::' + hashText(combined)
    );
  }

  function buildModelContentSignature(ctx) {
    if (!ctx || !ctx.modelTurns.length) return '';
    return buildModelTurnsContentSignature(ctx.modelTurns);
  }

  function buildModelSignature(ctx) {
    if (!ctx.modelTurns.length) return 'u' + ctx.userTurnCount + ':empty';
    return buildBaseTurnIdentifier(ctx) + '::' + (buildModelContentSignature(ctx) || 'empty');
  }

  function buildSettleSignature(ctx) {
    const baseSig = buildModelSignature(ctx);
    if (!ctx.modelTurns.length) return baseSig;
    // 思考ブロック更新中の本応答静止区間で早期確定しないよう思考テキストも安定監視に含める
    const thoughtTexts = [];
    for (const turn of ctx.modelTurns) {
      const thoughts = turn.querySelectorAll('ms-thought-chunk, model-thoughts, .thoughts-container');
      for (const th of thoughts) {
        if (th.parentElement && th.parentElement.closest('ms-thought-chunk, model-thoughts, .thoughts-container')) continue;
        const txt = (th.innerText || th.textContent || '').trim();
        if (txt) thoughtTexts.push(txt);
      }
    }
    const joined = thoughtTexts.join('\n');
    return baseSig + '::t' + thoughtTexts.length + ':' + joined.length + ':' + hashText(joined);
  }

  function extractCodeBlockFenceLang(codeBlockEl) {
    if (!codeBlockEl) return '';
    const codeEl = (codeBlockEl.matches && codeBlockEl.matches('pre'))
      ? codeBlockEl.querySelector('code')
      : codeBlockEl.querySelector('pre code, code');
    if (codeEl && codeEl.className) {
      const m = /(?:^|\s)language-([A-Za-z0-9_+-]+)/.exec(codeEl.className);
      if (m) return m[1];
    }
    const header = codeBlockEl.querySelector('ms-code-block-header, .code-block-header, .code-block-decoration');
    if (header) {
      const ignored = new Set(['content_copy', 'download', 'code', 'copy', 'コピー', 'check', 'done']);
      const spans = header.querySelectorAll('span, div');
      for (const sp of spans) {
        if (sp.closest('button, [role="button"], mat-icon, .material-symbols-outlined')) continue;
        if (sp.querySelector('button, [role="button"], mat-icon, .material-symbols-outlined')) continue;
        const txt = (sp.textContent || '').trim();
        if (txt && !ignored.has(txt.toLowerCase()) && /^[A-Za-z0-9_+-]{1,24}$/.test(txt)) {
          return txt;
        }
      }
    }
    return '';
  }

  function formatCodeBlockMarkdown(codeBlockEl) {
    const codeEl = (codeBlockEl.matches && codeBlockEl.matches('pre'))
      ? (codeBlockEl.querySelector('code') || codeBlockEl)
      : (codeBlockEl.querySelector('pre code') || codeBlockEl.querySelector('pre'));
    const rawCode = codeEl ? extractCodeElementText(codeEl).replace(/^\n+|\n+$/g, '') : '';
    if (!rawCode) return '';
    const lang = extractCodeBlockFenceLang(codeBlockEl);
    let maxTicks = 2;
    const tickRuns = rawCode.match(/`+/g) || [];
    for (const run of tickRuns) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
    const fence = '`'.repeat(Math.max(3, maxTicks + 1));
    return '\n' + fence + lang + '\n' + rawCode + '\n' + fence + '\n';
  }

  function wrapInlineCode(text) {
    if (!text) return '';
    let maxTicks = 0;
    const tickRuns = text.match(/`+/g) || [];
    for (const run of tickRuns) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
    const fence = '`'.repeat(maxTicks + 1);
    const pad = maxTicks > 0 ? ' ' : '';
    return fence + pad + text + pad + fence;
  }

  function serializeResponseNode(node, options) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== 1) return '';
    const excludeCodeBlocks = Boolean(options && options.excludeCodeBlocks);
    if (
      node.matches(
        'ms-thought-chunk, model-thoughts, .thoughts-container, ms-chat-loading-indicator, .thinking-progress-icon, [data-aiskel-ui="true"], ' +
        'ms-code-block-header, .code-block-header, .code-block-decoration, .actions-container, ms-turn-actions, ms-chat-turn-options, .turn-header, .author-label, .turn-footer, ' +
        '.response-footer, .response-container-header, bard-avatar, tts-control, message-actions, .model-response-disclaimer, ' +
        'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script, ' +
        '.katex-mathml, .sr-only, .visually-hidden, .cdk-visually-hidden'
      ) ||
      (node.matches('[aria-hidden="true"]') && !node.closest('.katex'))
    ) {
      return '';
    }
    if (node.matches('ms-code-block, code-block')) {
      return excludeCodeBlocks ? '' : formatCodeBlockMarkdown(node);
    }
    if (node.matches('.katex, [data-math]')) {
      return extractKatexElementText(node);
    }
    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n---\n';
    if (tag === 'PRE') {
      if (excludeCodeBlocks) return '';
      if (!node.closest('ms-code-block, code-block') && node.querySelector('code[class*="language-"]')) {
        return formatCodeBlockMarkdown(node);
      }
      const preText = extractCodeElementText(node).replace(/^\n+|\n+$/g, '');
      return preText ? '\n' + preText + '\n' : '';
    }
    if (tag === 'CODE' && !node.closest('ms-code-block, code-block, pre')) {
      const codeText = extractCodeElementText(node).trim();
      return codeText ? wrapInlineCode(codeText) : '';
    }
    if (tag === 'TR') {
      const cells = [];
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const cTag = (child.tagName || '').toUpperCase();
        if (cTag === 'TD' || cTag === 'TH') {
          cells.push(serializeResponseNode(child, options).replace(/\s+/g, ' ').trim());
        }
      }
      if (cells.length) {
        if (excludeCodeBlocks && !cells.some(Boolean)) return '';
        return '\n| ' + cells.join(' | ') + ' |\n';
      }
    }
    const parts = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
      parts.push(serializeResponseNode(child, options));
    }
    const inner = parts.join('');
    if (tag === ('COM' + 'MIT')) {
      const cleaned = inner.trim();
      return cleaned ? '\n<' + 'commit>\n' + cleaned + '\n</' + 'commit>\n' : '';
    }
    if (tag === 'AI_ARCHITECTURE_BUNDLE') {
      const cleaned = inner.trim();
      if (!cleaned) return '';
      const scopeAttr = node.getAttribute ? (node.getAttribute('scope') || '').trim().replace(/"/g, '&quot;') : '';
      const openTag = scopeAttr ? ('<ai_architecture_bundle scope="' + scopeAttr + '">') : '<ai_architecture_bundle>';
      return '\n' + openTag + '\n' + cleaned + '\n</ai_architecture_bundle>\n';
    }
    if (tag === 'EM' || tag === 'I') {
      // Markdownの_装飾によるファイルパス・識別子内のアンダースコア欠損を復元する
      if (node.closest && node.closest('task_handoff, aiskel_handoff, dirs') && /^[A-Za-z0-9_./:,-]+$/.test(inner)) {
        return '_' + inner + '_';
      }
      return inner;
    }
    if (tag === 'STRONG' || tag === 'B') {
      if (node.closest && node.closest('task_handoff, aiskel_handoff, dirs') && /^[A-Za-z0-9_./:,-]+$/.test(inner)) {
        return '__' + inner + '__';
      }
      return inner;
    }
    if (tag === 'TASK_HANDOFF' || tag === 'AISKEL_HANDOFF' || tag === 'TASK' || tag === 'DIRS' || tag === 'AI_DIRECTORY_INDEX' || tag === 'POLICY' || tag === 'PROJECT_ROOT_FILES' || tag === 'DIRECTORIES' || tag === 'PROJECT_TREE' || tag === 'ROLE_ARCHITECTURE_MAP' || tag === 'DEPENDENCY_GRAPH' || tag === 'SCOPED_NON_CODE_FILES') {
      const lower = tag.toLowerCase();
      const cleaned = inner.trim();
      return cleaned ? '\n<' + lower + '>\n' + cleaned + '\n</' + lower + '>\n' : '';
    }
    if (tag === 'TD' || tag === 'TH') {
      return inner.trim() ? ' ' + inner.trim() + ' ' : '';
    }
    if (tag === 'P' || tag === 'DIV' || tag === 'BLOCKQUOTE' || tag === 'SECTION' || tag === 'ARTICLE') {
      return inner.trim() ? '\n' + inner.trim() + '\n' : '';
    }
    if (/^H[1-6]$/.test(tag)) {
      const level = parseInt(tag.slice(1), 10) || 1;
      const cleaned = inner.trim();
      return cleaned ? '\n' + '#'.repeat(level) + ' ' + cleaned + '\n' : '';
    }
    if (tag === 'LI') {
      const cleaned = inner.trim();
      return cleaned ? '\n- ' + cleaned : '';
    }
    if (tag === 'UL' || tag === 'OL') {
      return inner ? '\n' + inner + '\n' : '';
    }
    return inner;
  }

  function extractResponseTextFromTurns(turns, options) {
    if (!Array.isArray(turns) || !turns.length) return '';
    const excludeCodeBlocks = Boolean(options && options.excludeCodeBlocks);
    const turnOutputs = [];
    for (const turn of turns) {
      if (!turn || typeof turn.querySelectorAll !== 'function') continue;
      const candidates = Array.from(turn.querySelectorAll('ms-text-chunk, ms-code-block'));
      const topChunks = candidates.filter((el) => {
        if (isInsideThoughtChunk(el)) return false;
        let parent = el.parentElement;
        while (parent && parent !== turn) {
          if (parent.matches && parent.matches('ms-text-chunk, ms-code-block')) {
            return false;
          }
          parent = parent.parentElement;
        }
        return true;
      });
      if (topChunks.length) {
        const chunkTexts = [];
        for (const chunk of topChunks) {
          if (chunk.matches('ms-code-block')) {
            if (excludeCodeBlocks) continue;
            const rendered = formatCodeBlockMarkdown(chunk).replace(/\n{3,}/g, '\n\n').trim();
            if (rendered) chunkTexts.push(rendered);
            continue;
          }
          const cleaned = serializeResponseNode(chunk, options).replace(/\n{3,}/g, '\n\n').trim();
          if (cleaned) chunkTexts.push(cleaned);
        }
        if (chunkTexts.length) {
          turnOutputs.push(chunkTexts.join('\n\n'));
          continue;
        }
        // コードブロックのみのターンでフォールバック走査へ落ちないようここで打ち切る
        if (excludeCodeBlocks) continue;
      }
      const geminiChunks = getGeminiTopResponseChunks(turn);
      if (geminiChunks.length) {
        const geminiTexts = [];
        for (const chunk of geminiChunks) {
          if (chunk.matches('code-block')) {
            if (excludeCodeBlocks) continue;
            const rendered = formatCodeBlockMarkdown(chunk).replace(/\n{3,}/g, '\n\n').trim();
            if (rendered) geminiTexts.push(rendered);
            continue;
          }
          const cleaned = serializeResponseNode(chunk, options).replace(/\n{3,}/g, '\n\n').trim();
          if (cleaned) geminiTexts.push(cleaned);
        }
        if (geminiTexts.length) {
          turnOutputs.push(geminiTexts.join('\n\n'));
          continue;
        }
        if (excludeCodeBlocks) continue;
      }
      const fallbackTxt = extractFallbackModelTurnText(turn, options);
      if (fallbackTxt) turnOutputs.push(fallbackTxt);
    }
    return turnOutputs.join('\n\n').trim();
  }

  function extractFullResponseText(turns) {
    return extractResponseTextFromTurns(turns);
  }

  function extractNonCodeResponseText(turns) {
    return extractResponseTextFromTurns(turns, { excludeCodeBlocks: true });
  }
