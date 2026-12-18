  // 要約+プロンプト取得はrun_syncを伴うため同期完了に十分なタイムアウトを確保
  const RUN_PROMPT_FETCH_TIMEOUT_MS = 15000;
  const RUN_PROMPT_CLICK_DELAY_MS = 40;
  const RUN_PROMPT_ENABLE_POLL_MS = 40;
  const RUN_PROMPT_ENABLE_TIMEOUT_MS = 1500;
  const RUN_PROMPT_EXCLUDED_HOST_SELECTOR = [
    'ms-chat-turn',
    '.chat-turn-exchange',
    '.user-turn',
    '.agent-turn',
    '.model-turn',
    '.user-prompt-container',
    '.model-prompt-container',
    '[data-turn-role="User"]',
    '[data-turn-role="Model"]',
    'ms-system-instructions',
    'ms-run-settings',
    'ms-prompt-options',
    'ms-model-selector',
    'ms-header',
    'ms-toolbar',
    'user-query',
    'model-response',
    'bard-sidenav',
    'header',
    'nav',
    'aside',
    '[role="dialog"]',
    '[role="toolbar"]',
    '[data-aiskel-ui="true"]',
  ].join(', ');

  function normalizeRunPromptInputElement(el) {
    if (!el || el.nodeType !== 1) return null;
    if ((el.matches && el.matches('.ql-clipboard')) || (el.closest && el.closest('.ql-clipboard'))) {
      return null;
    }
    const resolved = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    if (!resolved || resolved.nodeType !== 1) return null;
    if ((resolved.matches && resolved.matches('.ql-clipboard')) || (resolved.closest && resolved.closest('.ql-clipboard'))) {
      return null;
    }
    if (resolved.matches && resolved.matches('rich-textarea')) {
      const inner = resolved.querySelector('.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)');
      if (inner && !(inner.closest && inner.closest('.ql-clipboard'))) return inner;
      return resolved.isContentEditable ? resolved : null;
    }
    return resolved;
  }

  function stripInvisibleMarkerChars(text) {
    return String(text || '').replace(/[\u200B-\u200D\u2060\uFEFF]/g, '');
  }

  function hasBaseAiskelPromptInText(text) {
    if (!text || !String(text).trim()) return false;
    const cleaned = stripInvisibleMarkerChars(text);
    const nonCode = typeof stripFencedCodeForMarker === 'function' ? stripFencedCodeForMarker(cleaned) : cleaned;
    if (/^[ \t]*Role:[ \t]*エキスパートソフトウェアエンジニア/m.test(nonCode)) {
      if (
        /(?:aiskel[ \t]+[ca]\b|<static_skeleton>|=== プロジェクト固有制約|### Write Path Policy Constraints|### Split Target Files & Bloat Thresholds|### Reorganize & File Structure Policy)/m.test(nonCode)
      ) {
        return true;
      }
    }
    if (/^[ \t]*===[ \t]*プロジェクト固有制約（書き込みパス・分割対象）[ \t]*===[ \t]*$/m.test(nonCode)) {
      return true;
    }
    return (
      /^[ \t]*### Write Path Policy Constraints[ \t]*$/m.test(nonCode) &&
      /^[ \t]*### Reorganize & File Structure Policy[ \t]*$/m.test(nonCode)
    );
  }

  function hasSpecializedAiskelPromptInText(text) {
    if (!text || !String(text).trim()) return false;
    const cleaned = stripInvisibleMarkerChars(text);
    const nonCode = typeof stripFencedCodeForMarker === 'function' ? stripFencedCodeForMarker(cleaned) : cleaned;
    // インデックス本体のみ貼付時はプロンプト未挿入扱いにするためプロンプト識別子のみ検査
    if (/^[ \t]*\[AISKEL-DISCOVERY\](?=$|\s)/m.test(nonCode)) return true;
    if (typeof hasSlidePromptMarker === 'function' && hasSlidePromptMarker(cleaned)) return true;
    if (/^[ \t]*===[ \t]*スライドデータJSON（[^）\r\n]+）出力・更新ルール[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*Role:[ \t]*エキスパート・プレゼンテーションデザイナー/m.test(nonCode) && /^[ \t]*===[ \t]*プロジェクト概要[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*【(?:依頼タスク|自動分割モード|階層整理モード|設定推論モード):/m.test(nonCode)) return true;
    if (/^[ \t]*<proposed_implementation(?:_\d+)?>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*=== (?:事前検証結果 \(aiskel a --check エラー\)|指定ディレクトリ解決エラー|探索出力フォーマットエラー（<task> \/ <dirs> 未出力）|ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?) ===[ \t]*$/m.test(nonCode)) {
      return true;
    }
    if (/^[ \t]*(?:階層整理モードでは「ファイル名変更を許可」が無効|設定推論モードでは|設定推論パッチ(?:に置換ブロック|の構文))/m.test(nonCode)) {
      return true;
    }
    return /^[ \t]*提示されたパッチの適用(?:後に行われた静的コード解析)?に失敗したため、|^[ \t]*提示されたパッチの適用に失敗しました \(/m.test(nonCode);
  }

  function hasSummaryBundleMarkerInText(text) {
    if (!text || !String(text).trim()) return false;
    const cleaned = stripInvisibleMarkerChars(text);
    const nonCode = typeof stripFencedCodeForMarker === 'function' ? stripFencedCodeForMarker(cleaned) : cleaned;
    if (/^[ \t]*<ai_directory_index>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*# Directory Index\b/m.test(nonCode) && /^[ \t]*## Directories\b/m.test(nonCode)) return true;
    if (/^[ \t]*<ai_architecture_bundle(?:\s+[^>]*)?>[ \t]*$/im.test(nonCode)) {
      return /^[ \t]*<\/(?:ai_architecture_bundle|project_tree|role_architecture_map|dependency_graph)>[ \t]*$/im.test(nonCode) ||
        /^[ \t]*<(?:project_tree|role_architecture_map|dependency_graph)>[ \t]*$/im.test(nonCode);
    }
    if (/^[ \t]*# (?:Scoped )?(?:Architecture|Project) Bundle\b/im.test(nonCode)) {
      return /^[ \t]*(?:## (?:Tree|Policy|Project Tree|Role Architecture Map|File Contents|Non-Code Files)|# (?:Role Map|Dependency Graph))\b/im.test(nonCode);
    }
    return /^[ \t]*# Role Map[ \t]*$/m.test(nonCode) && /^[ \t]*# Dependency Graph[ \t]*$/m.test(nonCode);
  }

  function isPromptAlreadyPresentInInput(currentText, promptText) {
    if (!currentText || !promptText) return false;
    if (typeof isHandoffTextPresent === 'function') {
      return isHandoffTextPresent(currentText, promptText);
    }
    return String(currentText).includes(String(promptText).trim());
  }

  function hasAiskelPromptOrSummaryInInput(text, promptText, combinedText) {
    if (!text || !String(text).trim()) return false;
    if (hasSpecializedAiskelPromptInText(text)) return true;
    if (hasBaseAiskelPromptInText(text)) return true;
    if (hasSummaryBundleMarkerInText(text)) return true;
    if (combinedText && isPromptAlreadyPresentInInput(text, combinedText)) return true;
    if (promptText && isPromptAlreadyPresentInInput(text, promptText)) return true;
    return false;
  }

  const RUN_PROMPT_TURN_FALLBACK_EXCLUDED_SELECTOR = [
    'ms-prompt-box',
    'ms-prompt-input-wrapper',
    'ms-system-instructions',
    'ms-run-settings',
    'ms-prompt-options',
    'ms-model-selector',
    'ms-header',
    'ms-toolbar',
    'bard-sidenav',
    'header',
    'nav',
    'aside',
    'footer',
    '[role="dialog"]',
    '[hidden]',
    '[data-aiskel-ui="true"]',
  ].join(', ');

  function isGeminiNewGemChatLocation(rawUrl) {
    if (typeof parseThreadLocation !== 'function') return false;
    const loc = parseThreadLocation(rawUrl || window.location.href);
    if (!loc || !loc.origin || !loc.origin.toLowerCase().includes('gemini.google.com')) {
      return false;
    }
    return /^\/gem\/[^/]+$/.test(String(loc.normalizedPath || ''));
  }

  function hasExistingConversationForRunPrompt() {
    // URLやタブ状態に関わらずDOMに既存ターン・exchangeが1件以上あれば既存会話あり
    if (typeof hasExistingChatTurns === 'function' && hasExistingChatTurns()) {
      return true;
    }
    if (typeof isChatConversationEmpty === 'function') {
      if (!isChatConversationEmpty()) {
        // Geminiの未会話Gem画面(/gem/<id>)のみURL基準の除外を緩和し推論・ローダー有無を確認
        if (!isGeminiNewGemChatLocation(window.location.href)) {
          return true;
        }
        if (typeof isInferring === 'function' && isInferring()) {
          return true;
        }
        const geminiRoot = typeof getGeminiChatHistoryRoot === 'function' ? getGeminiChatHistoryRoot() : document;
        if (geminiRoot && geminiRoot !== document) {
          const spinners = geminiRoot.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"]');
          for (const sp of spinners) {
            if (sp.closest('input-area-v2, .input-area-container, input-container, [data-aiskel-ui="true"]')) continue;
            if (typeof isElementVisible !== 'function' || isElementVisible(sp)) return true;
          }
        }
      }
    }
    if (typeof getTurnContext === 'function') {
      const ctx = getTurnContext();
      if (
        ctx &&
        (
          (typeof ctx.userTurnCount === 'number' && ctx.userTurnCount > 0) ||
          (Array.isArray(ctx.userTurns) && ctx.userTurns.length > 0) ||
          (Array.isArray(ctx.modelTurns) && ctx.modelTurns.length > 0)
        )
      ) {
        return true;
      }
    }
    // state_core未定義の単体実行環境でも最新DOMターン・exchange存在を直接検知
    if (typeof hasExistingChatTurns !== 'function' && typeof document !== 'undefined' && document.querySelectorAll) {
      const fallbackTurns = document.querySelectorAll(
        'ms-chat-turn, .chat-turn-exchange, [data-turn-role="User"], [data-turn-role="Model"], ' +
        '.user-turn, .agent-turn, .model-turn, .user-prompt-container, .model-prompt-container, ' +
        'ms-prompt-chunk.user-prompt, user-query, model-response'
      );
      for (const el of fallbackTurns) {
        if (el.closest && el.closest(RUN_PROMPT_TURN_FALLBACK_EXCLUDED_SELECTOR)) {
          continue;
        }
        return true;
      }
    }
    return false;
  }

  function hasAiskelContextInConversation(promptText, combinedText) {
    // 2ターン目以降のaiskel c結果送信等で巨大な要約+プロンプトが重複挿入されるのを防止
    if (typeof getTurnContext !== 'function') return false;
    const ctx = getTurnContext();
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return false;
    for (const turn of ctx.userTurns) {
      const extracted = typeof extractSingleTurnText === 'function' ? extractSingleTurnText(turn) : '';
      const turnText = (extracted && String(extracted).trim())
        ? extracted
        : ((turn && (turn.innerText || turn.textContent)) || '').trim();
      if (!turnText || !String(turnText).trim()) continue;
      if (
        hasSpecializedAiskelPromptInText(turnText) ||
        hasBaseAiskelPromptInText(turnText) ||
        hasSummaryBundleMarkerInText(turnText) ||
        (combinedText && isPromptAlreadyPresentInInput(turnText, combinedText)) ||
        (promptText && isPromptAlreadyPresentInInput(turnText, promptText))
      ) {
        return true;
      }
    }
    return false;
  }

  function isSameThreadForPromptAppend(startUrl, startLoc) {
    if (!startLoc || typeof parseThreadLocation !== 'function') {
      return window.location.href === startUrl;
    }
    const curLoc = parseThreadLocation(window.location.href);
    if (!curLoc) return false;
    return (
      curLoc.origin === startLoc.origin &&
      curLoc.accountPrefix === startLoc.accountPrefix &&
      curLoc.authUser === startLoc.authUser &&
      curLoc.isPromptRoute &&
      curLoc.threadKey === startLoc.threadKey
    );
  }

  function readComposerTextForAppend(inputEl) {
    const targetInput = normalizeRunPromptInputElement(inputEl);
    if (!targetInput) return '';
    const raw = typeof getEditableInputText === 'function' ? getEditableInputText(targetInput) : '';
    const isPh = typeof isPlaceholderOnlyInputText === 'function'
      ? isPlaceholderOnlyInputText(targetInput, raw)
      : !raw.trim();
    return isPh ? '' : raw;
  }

  function prependSummaryPromptAtTop(inputEl, combinedText) {
    const targetInput = normalizeRunPromptInputElement(inputEl);
    if (!targetInput || typeof pasteTextIntoPromptInput !== 'function') return '';
    const existingText = readComposerTextForAppend(targetInput);
    const cleanCombined = String(combinedText || '').trim();
    if (!cleanCombined) return '';
    const cleanExisting = existingText.replace(/^(?:[ \t]*\r?\n)+/, '');
    const nextValue = cleanExisting.trim() ? (cleanCombined + '\n\n' + cleanExisting) : cleanCombined;
    // 通常優先の保留ペーストが後から上書きしないよう事前停止
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask();
    }
    return pasteTextIntoPromptInput(targetInput, nextValue) ? nextValue : '';
  }

  function findReorganizePolicyLineRange(lines) {
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let bundleTag = '';
    for (let i = 0; i < lines.length; i += 1) {
      const line = stripInvisibleMarkerChars(lines[i]);
      const trimmed = line.trim();
      // バンドル内の未閉鎖フェンスで終了タグを見落とさないよう先にタグ終端を判定
      if (bundleTag) {
        const closeMatch = trimmed.match(/^<\/(ai_architecture_bundle|ai_directory_index)>$/i);
        if (closeMatch && closeMatch[1].toLowerCase() === bundleTag) {
          bundleTag = '';
        }
        continue;
      }
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }
      if (inFence) continue;
      const openMatch = trimmed.match(/^<(ai_architecture_bundle|ai_directory_index)(?:\s+[^>]*)?>$/i);
      if (openMatch) {
        bundleTag = openMatch[1].toLowerCase();
        continue;
      }
      if (/^[ \t]*### Reorganize & File Structure Policy[ \t]*$/.test(line)) {
        let end = i + 1;
        while (end < lines.length && /^[ \t]*-/.test(stripInvisibleMarkerChars(lines[end]))) {
          end += 1;
        }
        if (end > i + 1) {
          return { start: i, end };
        }
      }
    }
    return null;
  }

  function extractReorganizePolicySectionFromText(text) {
    if (!text || !String(text).trim()) return '';
    const lines = String(text).split(/\r?\n/);
    const range = findReorganizePolicyLineRange(lines);
    if (!range) return '';
    return stripInvisibleMarkerChars(lines.slice(range.start, range.end).join('\n')).trim();
  }

  function hasReorganizePolicySectionInText(text) {
    return Boolean(extractReorganizePolicySectionFromText(text));
  }

  function doesReorganizePolicyMatchAllow(policySection, allowReorganize) {
    if (typeof allowReorganize !== 'boolean' || !policySection) return false;
    const expectedMode = allowReorganize ? 'ALLOWED' : 'RESTRICTED';
    const match = stripInvisibleMarkerChars(policySection).match(/^[ \t]*-[ \t]*Reorganize mode:[ \t]*(ALLOWED|RESTRICTED)\b/im);
    return Boolean(match && match[1].toUpperCase() === expectedMode);
  }

  function replaceReorganizePolicySectionInText(text, newPolicySection) {
    const raw = String(text || '');
    const target = stripInvisibleMarkerChars(newPolicySection).trim();
    if (!raw || !target) return { found: false, changed: false, text: raw };
    const lines = raw.split(/\r?\n/);
    const range = findReorganizePolicyLineRange(lines);
    if (!range) return { found: false, changed: false, text: raw };
    const current = stripInvisibleMarkerChars(lines.slice(range.start, range.end).join('\n')).trim();
    if (current === target) {
      return { found: true, changed: false, text: raw };
    }
    const nextLines = lines.slice();
    const targetLines = target.split(/\r?\n/);
    nextLines.splice(range.start, range.end - range.start, ...targetLines);
    return { found: true, changed: true, text: nextLines.join('\n') };
  }
