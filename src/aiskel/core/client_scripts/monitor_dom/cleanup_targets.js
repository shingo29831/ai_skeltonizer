  const TURN_COPY_RESPONSE_ATTR = 'data-aiskel-copy-response';
  const TURN_KIND_ATTR = 'data-aiskel-turn-kind';
  const TURN_KIND_COPY_RESPONSE = 'copy-response';
  const CLEANUP_IGNORED_UI_SELECTOR = [
    '[data-aiskel-ui="true"]',
    'ms-chat-turn-options',
    'ms-turn-actions',
    '.actions-container',
    '.turn-footer',
    '.response-footer',
    '.response-container-header',
    'bard-avatar',
    'tts-control',
    'message-actions',
    '.model-response-disclaimer',
    '.code-block-decoration',
    'user-query-actions',
    '.query-actions',
  ].join(', ');

  function isAiStudioChatTurn(turn) {
    return Boolean(turn && turn.nodeType === 1 && turn.matches && turn.matches('ms-chat-turn'));
  }

  function isGeminiChatTurn(turn) {
    if (!turn || turn.nodeType !== 1 || !turn.matches) return false;
    if (!turn.matches('user-query, model-response')) return false;
    return !(turn.closest && turn.closest('[data-aiskel-ui="true"]'));
  }

  function isSupportedChatTurn(turn) {
    return isAiStudioChatTurn(turn) || isGeminiChatTurn(turn);
  }

  function isGeminiCleanupContext() {
    if (document.querySelector('ms-chat-turn')) return false;
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box')) {
      return false;
    }
    if (typeof hasGeminiDomElements === 'function') {
      return Boolean(hasGeminiDomElements());
    }
    return Boolean(
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"], user-query, model-response')
    );
  }

  function isTurnMenuDeletionSupported(turn) {
    // Geminiには個別ターンのメニュー削除機能が存在しないためms-chat-turnのみ許可する
    return isAiStudioChatTurn(turn);
  }

  function getAllCleanupConversationTurns() {
    const msTurns = Array.from(document.querySelectorAll('ms-chat-turn'));
    if (msTurns.length) return msTurns;
    const historyRoot = typeof getGeminiChatHistoryRoot === 'function'
      ? getGeminiChatHistoryRoot()
      : (document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') || document);
    return Array.from(historyRoot.querySelectorAll('user-query, model-response')).filter(
      (el) => !el.closest('[data-aiskel-ui="true"]') && !(el.parentElement && el.parentElement.closest('user-query, model-response'))
    );
  }

  function isUserChatTurn(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (turn.closest && turn.closest('[data-aiskel-ui="true"]')) return false;
    if (turn.matches && turn.matches('model-response')) return false;
    if (turn.matches && turn.matches('user-query')) return true;
    if (turn.getAttribute && turn.getAttribute('data-turn-role') === 'User') return true;
    return Boolean(turn.querySelector && turn.querySelector('[data-turn-role="User"]'));
  }

  function isModelChatTurn(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (turn.closest && turn.closest('[data-aiskel-ui="true"]')) return false;
    if (isUserChatTurn(turn)) return false;
    if (turn.matches && turn.matches('model-response')) return true;
    if (turn.getAttribute && turn.getAttribute('data-turn-role') === 'Model') return true;
    if (turn.matches && turn.matches('.thought-activity-host')) return true;
    return Boolean(
      turn.querySelector &&
      turn.querySelector('[data-turn-role="Model"], .thought-activity-host, ms-thought-chunk')
    );
  }

  function isChatTurnStreaming(turn) {
    if (!turn || !turn.isConnected) return false;
    if (turn.getAttribute && turn.getAttribute('data-streaming') === 'true') return true;
    const nodes = turn.querySelectorAll(
      '.thinking-progress-icon.in-progress, ms-chat-loading-indicator, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"], .avatar_spinner_animation'
    );
    for (const el of nodes) {
      if (el.closest('[data-aiskel-ui="true"]')) continue;
      if (typeof isElementVisible !== 'function' || isElementVisible(el)) {
        return true;
      }
    }
    return false;
  }

  function extractCleanNodeTextForCleanup(root, excludeThoughts) {
    if (!root || root.nodeType !== 1) return '';
    const clone = typeof root.cloneNode === 'function' ? root.cloneNode(true) : null;
    if (!clone) return '';
    if (typeof clone.querySelectorAll === 'function') {
      const ignoredChromeSel = CLEANUP_IGNORED_UI_SELECTOR +
        ', button, [role="button"], mat-icon, .material-symbols-outlined, .google-symbols, svg, .sr-only, .visually-hidden, .cdk-visually-hidden, .katex-mathml, style, script';
      const removeSel = excludeThoughts
        ? 'ms-thought-chunk, model-thoughts, .thoughts-container, ' + ignoredChromeSel
        : ignoredChromeSel;
      for (const el of clone.querySelectorAll(removeSel)) el.remove();
    }
    if (typeof serializeResponseNode === 'function') {
      return serializeResponseNode(clone).replace(/\n{3,}/g, '\n\n').trim();
    }
    return (clone.textContent || '').trim();
  }

  function hasNonThoughtModelContent(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    const contentNodes = turn.querySelectorAll(
      'ms-text-chunk, ms-code-block, code-block, pre, .markdown.markdown-main-panel, message-content, structured-content-container.model-response-text, model-response-content'
    );
    for (const node of contentNodes) {
      const insideThought = typeof isInsideThoughtChunk === 'function'
        ? isInsideThoughtChunk(node)
        : Boolean(node.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
      if (insideThought || node.closest(CLEANUP_IGNORED_UI_SELECTOR)) continue;
      if (extractCleanNodeTextForCleanup(node, true)) return true;
    }
    const mediaNodes = turn.querySelectorAll(
      'ms-image-chunk, ms-audio-chunk, ms-video-chunk, ms-file-chunk, ms-grounding-sources, img, video, audio, canvas'
    );
    for (const media of mediaNodes) {
      const insideThought = typeof isInsideThoughtChunk === 'function'
        ? isInsideThoughtChunk(media)
        : Boolean(media.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
      if (insideThought || media.closest(CLEANUP_IGNORED_UI_SELECTOR + ', button, [role="button"]')) continue;
      return true;
    }
    return false;
  }

  function extractTurnNonThoughtFallbackText(turn, excludeThoughts) {
    if (!turn || turn.nodeType !== 1) return '';
    // Geminiや個別ノード抽出時はquerySelector先頭一致で思考側や分割チャンクを取りこぼさないよう要素全体を使う
    const root = isAiStudioChatTurn(turn)
      ? (turn.querySelector('[data-turn-role] .turn-content, [data-turn-role]') || turn)
      : turn;
    return extractCleanNodeTextForCleanup(root, excludeThoughts);
  }

  function isThoughtTurn(turn) {
    if (!isAiStudioChatTurn(turn)) {
      return false;
    }
    if (isUserChatTurn(turn)) return false;
    const hasThoughtHost =
      turn.matches('.thought-activity-host') ||
      Boolean(turn.querySelector('.thought-activity-host'));
    const hasThoughtChunk = Boolean(turn.querySelector('ms-thought-chunk'));
    if (!hasThoughtHost && !hasThoughtChunk) return false;
    if (hasNonThoughtModelContent(turn)) return false;
    if (!hasThoughtHost && extractTurnNonThoughtFallbackText(turn, true)) {
      // 複合ターンでms-text-chunk未使用の通常応答本文を誤削除しないよう残余テキストを検証
      return false;
    }
    return true;
  }

  function markCopyResponseUserTurn(turn) {
    if (!isSupportedChatTurn(turn)) {
      return false;
    }
    if (!isUserChatTurn(turn)) return false;
    turn.setAttribute(TURN_COPY_RESPONSE_ATTR, 'true');
    turn.setAttribute(TURN_KIND_ATTR, TURN_KIND_COPY_RESPONSE);
    return true;
  }

  function extractUserTurnTextForCleanup(turn) {
    if (!turn || turn.nodeType !== 1) return '';
    if (turn.querySelector && turn.querySelector('ms-text-chunk') && typeof extractSingleTurnText === 'function') {
      return extractSingleTurnText(turn);
    }
    if (isGeminiChatTurn(turn) && turn.querySelectorAll) {
      const queryNodes = Array.from(turn.querySelectorAll('.query-text')).filter(
        (el) => !el.closest(CLEANUP_IGNORED_UI_SELECTOR) && !(el.parentElement && el.parentElement.closest('.query-text'))
      );
      if (queryNodes.length) {
        const parts = queryNodes.map((n) => extractCleanNodeTextForCleanup(n, false)).filter(Boolean);
        if (parts.length) return parts.join('\n').trim();
      }
    }
    return extractTurnNonThoughtFallbackText(turn, false);
  }

  function isProtectedInstructionTurnText(text) {
    if (!text) return false;
    if (typeof hasDiscoveryPromptMarker === 'function' && hasDiscoveryPromptMarker(text)) return true;
    if (typeof isSecondStageDiscoveryHandoffText === 'function' && isSecondStageDiscoveryHandoffText(text)) return true;
    if (typeof hasDiscoveryRetryErrorMarker === 'function' && hasDiscoveryRetryErrorMarker(text)) return true;
    if (typeof hasSpecializedAiskelPromptInText === 'function' && hasSpecializedAiskelPromptInText(text)) return true;
    const nonCode = typeof stripFencedCodeForMarker === 'function'
      ? stripFencedCodeForMarker(text)
      : String(text);
    if (/^[ \t]*Role:[ \t]*エキスパートソフトウェアエンジニア/m.test(nonCode)) return true;
    if (/^[ \t]*【(?:依頼タスク|自動分割モード|階層整理モード|設定推論モード):/m.test(nonCode)) return true;
    if (/^[ \t]*<proposed_implementation(?:_\d+)?>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*=== (?:ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?|前提条件[^=\r\n]*|検証観点[^=\r\n]*|検証手順と出力方針|基本規約[^=\r\n]*|事前検証結果[^=\r\n]*|自動分割モードの実行ルール|段階的階層整理モードの実行ルール|設定推論モードの実行ルール|厳守事項|タスク) ===/m.test(nonCode)) {
      return true;
    }
    return /^[ \t]*提示されたパッチの適用(?:後に行われた静的コード解析)?に失敗したため、|^[ \t]*提示されたパッチの適用に失敗しました \(/m.test(nonCode);
  }

  function isMinimalAutomatedRemainder(text) {
    // 任意の手動指示・質問文を含むターンを誤削除しないよう空または区切り記号のみ許可
    const cleaned = String(text || '').replace(/[-_=*\s]/g, '');
    return cleaned.length === 0;
  }

  function hasAiskelCopyPayloadStructure(text, turn) {
    const raw = String(text || '');
    const nonCode = typeof stripFencedCodeForMarker === 'function'
      ? stripFencedCodeForMarker(raw)
      : raw;
    if (/^[ \t]*\[AISKEL-COPY-RESPONSE\](?=$|\s)/m.test(nonCode)) return true;
    if (/^[ \t]*<!--\s*aiskel-copy-response\s*-->/im.test(nonCode)) return true;
    if (/<ai_architecture_bundle\b/i.test(raw)) return false;
    const withoutStartEndMarkers = (s) => String(s || '')
      .replace(/^[ \t]*---[ \t]*(?:START|END) OF FILE[^\r\n]*---[ \t]*$/gim, '')
      .replace(/^[ \t]*\[(?:AISKEL-COPY-RESPONSE)\][ \t]*$/gim, '')
      .replace(/^[ \t]*(?:aiskel|skelify)[ \t]+(?:c|copy)\b[^\r\n]*$/gim, '');
    const fileHeaderRe = /^[ \t]*(?:ファイルパス|File(?:[ \t]+path)?|Path)[ \t]*:[ \t]*\S+[^\r\n]*$/gim;
    const headerMatches = nonCode.match(fileHeaderRe) || [];
    const hasCodeFence = /^[ \t]*(?:`{3,}|~{3,})/m.test(raw) ||
      Boolean(turn && turn.querySelector && turn.querySelector('ms-code-block, code-block, pre'));
    const hasStartOfFileBanner = /^[ \t]*---[ \t]*START OF FILE\b/im.test(nonCode);
    const hasUnescapedPatchBlock = /^[ \t]*<<<<[ \t]*$/m.test(nonCode) && /^[ \t]*====[ \t]*$/m.test(nonCode);
    if (headerMatches.length >= 1 && !hasUnescapedPatchBlock && (hasCodeFence || hasStartOfFileBanner)) {
      const remainder = withoutStartEndMarkers(nonCode.replace(fileHeaderRe, ''));
      if (isMinimalAutomatedRemainder(remainder)) return true;
    }
    if (turn && turn.querySelectorAll) {
      const chunkNodes = turn.querySelectorAll(
        'ms-file-chunk, ms-pasted-text-chunk, ms-code-chunk, ms-chunk-attachment, ms-attachment, ms-paste-chip, ms-file-chip, .file-chunk-container, [class*="file-chunk"], [class*="paste-chip"]'
      );
      for (const chunk of chunkNodes) {
        if (chunk.closest('ms-image-chunk, ms-audio-chunk, ms-video-chunk, ms-chat-turn-options, [data-aiskel-ui="true"]')) {
          continue;
        }
        const chunkInfo = [
          chunk.getAttribute ? (chunk.getAttribute('aria-label') || '') : '',
          chunk.getAttribute ? (chunk.getAttribute('title') || '') : '',
          chunk.textContent || '',
        ].join('\n');
        if (/<ai_architecture_bundle\b/i.test(chunkInfo)) continue;
        const matchesChunkPayload =
          /\baiskel[-_]?(?:c|copy|context|output|snippet)\b/i.test(chunkInfo) ||
          (/(?:ファイルパス|File(?:[ \t]+path)?|Path)[ \t]*:|---[ \t]*START OF FILE\b/i.test(chunkInfo) &&
            !isProtectedInstructionTurnText(chunkInfo));
        if (matchesChunkPayload) {
          const textChunks = Array.from(turn.querySelectorAll('ms-text-chunk'));
          const outerBody = textChunks
            .filter((el) => !chunk.contains(el))
            .map((el) => (el.innerText || el.textContent || '').trim())
            .join('\n');
          if (isMinimalAutomatedRemainder(withoutStartEndMarkers(outerBody))) return true;
        }
      }
    }
    return false;
  }

  function isCopyResponseUserTurn(turn) {
    if (!isSupportedChatTurn(turn)) {
      return false;
    }
    if (!isUserChatTurn(turn)) return false;
    if (
      turn.getAttribute(TURN_COPY_RESPONSE_ATTR) === 'true' ||
      turn.getAttribute(TURN_KIND_ATTR) === TURN_KIND_COPY_RESPONSE
    ) {
      return true;
    }
    const turnText = extractUserTurnTextForCleanup(turn);
    if (isProtectedInstructionTurnText(turnText)) return false;
    return hasAiskelCopyPayloadStructure(turnText, turn);
  }

  function isCopyResponseTurnConsumed(turn, allTurns) {
    if (!turn || !turn.isConnected) return false;
    const turns = Array.isArray(allTurns) ? allTurns : getAllCleanupConversationTurns();
    const idx = turns.indexOf(turn);
    if (idx === -1) return false;
    let lastUserIdx = -1;
    for (let i = 0; i < turns.length; i += 1) {
      if (isUserChatTurn(turns[i])) lastUserIdx = i;
    }
    const inferring = typeof isInferring === 'function' ? isInferring() : false;
    if (inferring && idx >= lastUserIdx) return false;
    for (let i = idx + 1; i < turns.length; i += 1) {
      const laterTurn = turns[i];
      if (!laterTurn || !laterTurn.isConnected) continue;
      if (isUserChatTurn(laterTurn)) return true;
      if (isModelChatTurn(laterTurn) && !isChatTurnStreaming(laterTurn) && !isThoughtTurn(laterTurn)) {
        if (
          isGeminiChatTurn(laterTurn) &&
          inferring &&
          typeof isGeminiResponseComplete === 'function' &&
          !isGeminiResponseComplete(laterTurn)
        ) {
          continue;
        }
        // 空のモデルターン(生成直後や異常終了)で誤消費判定しないよう実コンテンツ有無を確認
        if (hasNonThoughtModelContent(laterTurn) || Boolean(extractTurnNonThoughtFallbackText(laterTurn, true))) {
          return true;
        }
      }
    }
    return false;
  }

  function collectDeletableTurnEntries(options) {
    const opts = options || {};
    const includeThoughts = opts.includeThoughts !== false;
    const includeCopyResponses = opts.includeCopyResponses !== false;
    const onlyConsumedCopyResponses = opts.onlyConsumedCopyResponses !== false;
    const skipWhileInferring = opts.skipWhileInferring !== false;
    if (skipWhileInferring && typeof isInferring === 'function' && isInferring()) {
      return [];
    }
    const allTurns = getAllCleanupConversationTurns();
    const entries = [];
    for (let i = 0; i < allTurns.length; i += 1) {
      const turn = allTurns[i];
      if (!turn || !turn.isConnected || !isTurnMenuDeletionSupported(turn)) continue;
      if (includeThoughts && isThoughtTurn(turn) && !isChatTurnStreaming(turn)) {
        entries.push({ turn, kind: 'thought', index: i });
        continue;
      }
      if (includeCopyResponses && isCopyResponseUserTurn(turn)) {
        if (!onlyConsumedCopyResponses || isCopyResponseTurnConsumed(turn, allTurns)) {
          entries.push({ turn, kind: 'copy-response', index: i });
        }
      }
    }
    return entries;
  }

  function collectDeletableTurns(options) {
    return collectDeletableTurnEntries(options).map((entry) => entry.turn);
  }
