  function _parseDiscoveryDirsMatchList(sourceText) {
    const re = /<dirs>\s*([\s\S]*?)\s*<\/dirs>/gi;
    const dummySet = new Set(['...', '…', 'path/to/dir1', 'path/to/dir2', 'path/to/dir', 'path/to/file.py']);
    let match = null;
    let lastValid = [];
    while ((match = re.exec(sourceText)) !== null) {
      const items = [];
      const lines = (match[1] || '').split(/\r?\n/);
      for (const line of lines) {
        for (const part of line.split(',')) {
          const cleaned = part
            .replace(/^[ \t`'"\-•*]+/, '')
            .replace(/[ \t`'"]+$/, '')
            .trim();
          if (!cleaned || dummySet.has(cleaned.toLowerCase())) continue;
          if (cleaned.startsWith('<') && cleaned.endsWith('>')) continue;
          if (!items.includes(cleaned)) items.push(cleaned);
        }
      }
      if (items.length) lastValid = items;
    }
    return lastValid;
  }

  function extractDiscoveryDirsFromText(text) {
    if (!text) return [];
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const scrubbed = raw.replace(/<task>\s*[\s\S]*?\s*<\/task>/gi, '');
    const outerValid = _parseDiscoveryDirsMatchList(scrubbed);
    if (outerValid.length) return outerValid;
    return _parseDiscoveryDirsMatchList(raw);
  }

  function hasDiscoveryDirectiveInTurns(turns, options) {
    if (!Array.isArray(turns) || !turns.length) return false;
    if (hasHandoffStopSignalInTurns(turns)) return false;
    const isDiscoveryCtx = Boolean(options && options.discoveryContext);
    const fullText = extractFullResponseText(turns);
    // 1度目探索では<task>内の例示より<dirs>存在を優先検証し、パッチブロック誤爆を防ぐ
    if (!isDiscoveryCtx) {
      if (hasPatchBlockInTurns(turns)) return false;
      if (extractLatestCommands(turns).length > 0) return false;
    } else {
      const outsideTaskText = String(fullText || '').replace(/<task>\s*[\s\S]*?\s*<\/task>/gi, '');
      const hasOuterPatch = findValidPatchLineIndices(outsideTaskText.split(/\r?\n/)).size > 0;
      if (hasOuterPatch) return false;
    }
    return extractDiscoveryDirsFromText(fullText).length > 0;
  }

  function extractSingleTurnText(turn) {
    if (!turn) return '';
    const tagSelector = 'task_handoff, aiskel_handoff, task, dirs, ai_directory_index, ai_architecture_bundle, ms-code-block, code-block, pre, h1, h2, h3, h4, h5, h6';
    const chunks = Array.from(turn.querySelectorAll('ms-text-chunk'));
    if (chunks.length) {
      const parts = [];
      for (const chunk of chunks) {
        let txt = '';
        // XMLタグ・Markdown見出し・コードブロックを復元しマーカー誤検知を防止
        if (typeof serializeResponseNode === 'function' && chunk.querySelector(tagSelector)) {
          txt = serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim();
        } else {
          txt = (chunk.innerText || chunk.textContent || '').trim();
        }
        if (txt) parts.push(txt);
      }
      if (parts.length) return parts.join('\n\n');
    }
    if (turn.matches && turn.matches('user-query')) {
      const queryRoot = turn.querySelector('.query-text') || turn.querySelector('user-query-content') || turn;
      if (typeof serializeResponseNode === 'function') {
        const serialized = serializeResponseNode(queryRoot).replace(/\n{3,}/g, '\n\n').trim();
        if (serialized) return serialized;
      }
      return (queryRoot.innerText || queryRoot.textContent || '').trim();
    }
    if (typeof getGeminiTopResponseChunks === 'function' && turn.matches && turn.matches('model-response')) {
      const geminiChunks = getGeminiTopResponseChunks(turn);
      if (geminiChunks.length) {
        const parts = [];
        for (const chunk of geminiChunks) {
          const txt = typeof serializeResponseNode === 'function'
            ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
            : (chunk.innerText || chunk.textContent || '').trim();
          if (txt) parts.push(txt);
        }
        if (parts.length) return parts.join('\n\n');
      }
      if (typeof extractFallbackModelTurnText === 'function') {
        return extractFallbackModelTurnText(turn);
      }
    }
    if (typeof serializeResponseNode === 'function' && turn.querySelector(tagSelector)) {
      const serialized = serializeResponseNode(turn).replace(/\n{3,}/g, '\n\n').trim();
      if (serialized) return serialized;
    }
    return (turn.innerText || turn.textContent || '').trim();
  }

  function stripFencedCodeForMarker(text) {
    const lines = String(text || '').split(/\r?\n/);
    const excluded = findExcludedStopSignalLineIndices(lines);
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!excluded.has(i)) kept.push(lines[i]);
    }
    return kept.join('\n');
  }

  function hasSlidePromptMarker(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    if (/^[ \t]*===[ \t]*スライドデータJSON（[^）\r\n]+）出力・更新ルール[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*Role:[ \t]*エキスパート・プレゼンテーションデザイナー/m.test(nonCode) && /^[ \t]*===[ \t]*プロジェクト概要[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    return false;
  }

  function hasDiscoveryPromptMarker(text) {
    if (!text) return false;
    // aiskel c 等でコードブロック内に貼られた自己言及文字列での誤発火を防ぐ
    const nonCode = stripFencedCodeForMarker(text);
    // AI Studioの単一改行段落結合で [AISKEL-DISCOVERY] Role: ... と連結された場合も確実に検知
    if (/^[ \t]*\[AISKEL-DISCOVERY\](?=$|\s)/m.test(nonCode)) return true;
    // スライドプロンプト埋め込みのディレクトリインデックスを2段階探索と誤認しない
    if (hasSlidePromptMarker(text)) return false;
    if (/<ai_directory_index>/i.test(nonCode)) return true;
    if (/^[ \t]*# Directory Index\b/m.test(nonCode) && /^[ \t]*## Directories\b/m.test(nonCode)) return true;
    if (/Role:[ \t]*エキスパートソフトウェアエンジニア（調査・設計フェーズ）/.test(nonCode) && /=== 厳守事項 ===/.test(nonCode)) return true;
    return false;
  }

  function hasDiscoveryRetryErrorMarker(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    return /^[ \t]*=== (?:指定ディレクトリ解決エラー|探索出力フォーマットエラー（<task> \/ <dirs> 未出力）) ===/m.test(nonCode);
  }

  function extractDiscoveryUserPromptText(ctx) {
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return '';
    const texts = ctx.userTurns.map((t) => extractSingleTurnText(t));
    let startIdx = -1;
    for (let i = texts.length - 1; i >= 0; i -= 1) {
      if (hasDiscoveryPromptMarker(texts[i])) {
        startIdx = i;
        break;
      }
    }
    if (startIdx === -1) {
      return texts[texts.length - 1] || '';
    }
    // エラー再送ターンを除き元の探索要求とユーザー追記のみを保持する
    const kept = [];
    for (let i = startIdx; i < texts.length; i += 1) {
      const t = texts[i];
      if (!t) continue;
      if (i > startIdx && hasDiscoveryRetryErrorMarker(t)) continue;
      kept.push(t);
    }
    return kept.join('\n\n').trim();
  }

  function isSecondStageDiscoveryHandoffText(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    return /^[ \t]*=== (?:ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?) ===[ \t]*$/m.test(nonCode);
  }

  function isDiscoveryUserContext(ctx) {
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return false;
    if (ctx.userTurns.some((t) => isSecondStageDiscoveryHandoffText(extractSingleTurnText(t)))) {
      return false;
    }
    if (ctx.userTurns.some((t) => hasSlidePromptMarker(extractSingleTurnText(t)))) {
      return false;
    }
    if (ctx.userTurns.some((t) => hasDiscoveryPromptMarker(extractSingleTurnText(t)))) {
      return true;
    }
    if (typeof getActiveSummaryPromptPatternForThread === 'function') {
      return getActiveSummaryPromptPatternForThread() === 'discovery';
    }
    return false;
  }

  function isStrictDiscoveryTurnContext(ctx) {
    if (!isDiscoveryUserContext(ctx)) return false;
    if (ctx.userTurns.length <= 1) return true;
    const lastUserText = extractSingleTurnText(ctx.userTurns[ctx.userTurns.length - 1]);
    return hasDiscoveryPromptMarker(lastUserText) || hasDiscoveryRetryErrorMarker(lastUserText);
  }
