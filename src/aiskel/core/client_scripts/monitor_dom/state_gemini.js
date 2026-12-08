  const GEMINI_RESPONSE_STABILITY_MS = 1800;
  const GEMINI_RESPONSE_TRACKER_MAX_HISTORY = 32;
  const GEMINI_NON_RESPONSE_UI_SELECTOR = [
    'model-thoughts',
    '.thoughts-container',
    '.response-footer',
    '.response-container-header',
    'bard-avatar',
    'tts-control',
    'message-actions',
    '.model-response-disclaimer',
    '.code-block-decoration',
    'button',
    '[role="button"]',
    'mat-icon',
    '.material-symbols-outlined',
    'svg',
    '.sr-only',
    '.visually-hidden',
    '.cdk-visually-hidden',
    '[data-aiskel-ui="true"]',
    'style',
    'script',
  ].join(', ');
  const _geminiResponseTracker = new WeakMap();
  let _geminiWaitingBaseline = null;

  function getGeminiChatHistoryRoot() {
    return (
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') ||
      document.querySelector('#chat-history') ||
      document
    );
  }

  function hasGeminiDomElements() {
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box, ms-chat-turn, ms-run-button')) {
      return false;
    }
    return Boolean(document.querySelector('infinite-scroller[data-test-id="chat-history-container"], #chat-history, user-query, model-response, input-area-v2, input-container, chat-app, bard-sidenav'));
  }

  function getGeminiFilteredTextLength(node) {
    if (!node) return 0;
    if (node.nodeType === 3) return (node.nodeValue || '').length;
    if (node.nodeType !== 1) return 0;
    if (
      node.matches(GEMINI_NON_RESPONSE_UI_SELECTOR) ||
      (node.matches('[aria-hidden="true"]') && !node.closest('.katex'))
    ) {
      return 0;
    }
    let total = 0;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      total += getGeminiFilteredTextLength(child);
    }
    return total;
  }

  function getGeminiResponseCharCount(turn) {
    if (!turn) return 0;
    const contentSelectors = [
      '.markdown.markdown-main-panel',
      'message-content',
      'structured-content-container.model-response-text',
      'model-response-content',
      'response-container',
    ];
    let hasContentContainer = false;
    for (const sel of contentSelectors) {
      const nodes = Array.from(turn.querySelectorAll(sel)).filter((el) => (
        !el.closest('model-thoughts, .thoughts-container, .response-footer, [data-aiskel-ui="true"]') &&
        !(el.parentElement && el.parentElement.closest(sel))
      ));
      if (nodes.length) {
        hasContentContainer = true;
        let len = 0;
        for (const n of nodes) len += getGeminiFilteredTextLength(n);
        if (len > 0) return len;
      }
    }
    // 空の本文コンテナ存在時は思考中クロム文字列による誤カウントを防ぐ
    if (hasContentContainer) return 0;
    return getGeminiFilteredTextLength(turn);
  }

  function getGeminiThoughtCharCount(turn) {
    if (!turn) return 0;
    const nodes = Array.from(turn.querySelectorAll('model-thoughts, .thoughts-container')).filter((el) => (
      !el.closest('[data-aiskel-ui="true"]') &&
      !(el.parentElement && el.parentElement.closest('model-thoughts, .thoughts-container'))
    ));
    let total = 0;
    for (const n of nodes) {
      total += (n.textContent || '').length;
    }
    return total;
  }

  function isGeminiResponseComplete(turn) {
    if (!turn) return false;
    const footers = turn.querySelectorAll('.response-footer.complete');
    for (const footer of footers) {
      if (footer.closest('[hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element')) continue;
      const style = window.getComputedStyle(footer);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      return true;
    }
    return false;
  }

  function hasGeminiExplicitNotBusyResponse(turn, mainLen) {
    if (!turn || mainLen <= 0) return false;
    if (turn.getAttribute && turn.getAttribute('aria-busy') === 'true') return false;
    const busyNodes = turn.querySelectorAll('[aria-busy="true"], [data-streaming="true"], .thinking-progress-icon.in-progress');
    for (const node of busyNodes) {
      if (isElementVisible(node) && !node.closest('[data-aiskel-ui="true"]')) return false;
    }
    if (turn.getAttribute && turn.getAttribute('aria-busy') === 'false') return true;
    const notBusyNodes = turn.querySelectorAll(
      '.markdown.markdown-main-panel[aria-busy="false"], message-content[aria-busy="false"], structured-content-container.model-response-text[aria-busy="false"], model-response-content[aria-busy="false"], response-container[aria-busy="false"]'
    );
    for (const node of notBusyNodes) {
      if (node.closest('model-thoughts, .thoughts-container, .response-footer, [hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element, [data-aiskel-ui="true"]')) {
        continue;
      }
      const style = window.getComputedStyle(node);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      return true;
    }
    return false;
  }

  function getGeminiResponseTrackerEntry(turn) {
    return turn ? (_geminiResponseTracker.get(turn) || null) : null;
  }

  function hasGeminiComposerStopSignal() {
    const stopCandidates = document.querySelectorAll(
      '.send-button-container button, .send-button-container [role="button"], button.send-button, button.stop, button.stop-button, [data-test-id="send-button"], [data-test-id="stop-button"], input-area-v2 [data-test-id*="stop"], input-container [data-test-id*="stop"], .input-area-container [data-test-id*="stop"], input-area-v2 button[aria-label*="停止"], input-container button[aria-label*="停止"], input-area-v2 button[aria-label*="Stop" i], input-container button[aria-label*="Stop" i]'
    );
    const isStopIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    for (const btn of stopCandidates) {
      if (btn.closest('ms-chat-turn, user-query, model-response, speech-dictation-mic-button, .mic-button-container, .persistent-mic, [data-aiskel-ui="true"]')) continue;
      if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(btn)) continue;
      if (btn.matches('button.mic-button, button.speech_dictation_mic_button, .persistent-mic, [data-test-id*="mic"]')) continue;
      if (!isElementVisible(btn)) continue;
      // 非表示のままDOMに常駐するstop-iconによる誤検知を防ぐため可視アイコンのみ判定
      const hasVisibleStopIcon = Array.from(
        btn.querySelectorAll('.stop-icon, mat-icon[fonticon="stop"], mat-icon[fonticon="stop_circle"], mat-icon[data-mat-icon-name="stop"], mat-icon[data-mat-icon-name="stop_circle"]')
      ).some((icon) => isStopIconVisible(icon, btn));
      if (btn.matches('.stop, .stop-button, [data-test-id*="stop"]') || hasVisibleStopIcon) {
        return true;
      }
      const lbl = (btn.getAttribute('aria-label') || '') + ' ' + (btn.getAttribute('title') || '');
      if (lbl && STOP_BUTTON_LABEL_RE.test(lbl)) return true;
      if (!isRunButtonDisabled(btn) && hasRunButtonStopSignal(btn, btn)) return true;
    }
    return false;
  }

  function isGeminiModelTurnInferring(ctx, options) {
    const nowMs = options && typeof options.nowMs === 'number' ? options.nowMs : Date.now();
    const stabilityMs = options && typeof options.stabilityMs === 'number' ? options.stabilityMs : GEMINI_RESPONSE_STABILITY_MS;
    const loc = parseThreadLocation(window.location.href);
    const threadKey = loc ? loc.threadKey : '';
    const geminiTurns = (ctx && Array.isArray(ctx.modelTurns))
      ? ctx.modelTurns.filter((t) => t && t.matches && t.matches('model-response'))
      : [];
    const isGeminiContext = Boolean((loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) || hasGeminiDomElements());
    if (!geminiTurns.length) {
      if (isGeminiContext && ctx && ctx.userTurnCount > 0) {
        _geminiWaitingBaseline = { threadKey, userTurnCount: ctx.userTurnCount };
        if (hasGeminiComposerStopSignal()) return true;
      }
      return false;
    }
    const latestTurn = geminiTurns[geminiTurns.length - 1];
    const isComplete = isGeminiResponseComplete(latestTurn);
    const mainLen = getGeminiResponseCharCount(latestTurn);
    const thoughtLen = getGeminiThoughtCharCount(latestTurn);
    let entry = _geminiResponseTracker.get(latestTurn);
    if (!entry) {
      const matchedWaiting = Boolean(
        _geminiWaitingBaseline &&
        _geminiWaitingBaseline.threadKey === threadKey &&
        ctx &&
        _geminiWaitingBaseline.userTurnCount === ctx.userTurnCount
      );
      const matchedPendingSubmit = Boolean(
        typeof pendingSubmitCtx !== 'undefined' &&
        pendingSubmitCtx &&
        ctx &&
        ctx.userTurnCount > pendingSubmitCtx.userTurnCount
      );
      if (matchedWaiting) _geminiWaitingBaseline = null;
      if ((matchedWaiting || matchedPendingSubmit) && !isComplete && (mainLen > 0 || thoughtLen > 0)) {
        entry = {
          lastLength: 0,
          lastThoughtLength: 0,
          lastIncreaseAt: nowMs,
          lastCheckedAt: nowMs,
          history: [{ length: 0, at: nowMs }],
        };
      } else {
        entry = {
          lastLength: mainLen,
          lastThoughtLength: thoughtLen,
          lastIncreaseAt: null,
          lastCheckedAt: nowMs,
          history: [{ length: mainLen, at: nowMs }],
        };
      }
      _geminiResponseTracker.set(latestTurn, entry);
    }
    const increased = mainLen > entry.lastLength || thoughtLen > entry.lastThoughtLength;
    if (mainLen !== entry.lastLength) {
      entry.history.push({ length: mainLen, at: nowMs });
      if (entry.history.length > GEMINI_RESPONSE_TRACKER_MAX_HISTORY) {
        entry.history.shift();
      }
    }
    entry.lastLength = mainLen;
    entry.lastThoughtLength = thoughtLen;
    entry.lastCheckedAt = nowMs;
    // 完了マーカー(.response-footer.complete)存在時は安定待ち残余で生成中と誤認しない
    if (isComplete) {
      entry.lastIncreaseAt = null;
      return false;
    }
    if (increased) {
      entry.lastIncreaseAt = nowMs;
      return true;
    }
    if (entry.lastIncreaseAt !== null && (nowMs - entry.lastIncreaseAt) < stabilityMs) {
      return true;
    }
    if (hasGeminiComposerStopSignal()) {
      return true;
    }
    // 応答完了済みのaria-busy="false"状態で残存するprocessing-state-visibleやアバタースピナーを無視
    if (hasGeminiExplicitNotBusyResponse(latestTurn, mainLen)) {
      return false;
    }
    const activeNodes = latestTurn.querySelectorAll(
      '.thinking-progress-icon.in-progress, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"], .avatar_spinner_animation'
    );
    for (const el of activeNodes) {
      if (
        isElementVisible(el) &&
        !el.closest('.cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')
      ) {
        return true;
      }
    }
    return false;
  }
