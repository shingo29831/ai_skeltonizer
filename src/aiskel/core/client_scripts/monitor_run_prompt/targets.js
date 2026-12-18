  function isGeminiRunPromptContext() {
    if (document.querySelector('ms-run-button, ms-prompt-box, ms-prompt-input-wrapper, ms-autosize-textarea, ms-chat-session, ms-chat-turn, ms-account-switcher, ms-model-selector')) return false;
    if (typeof isGeminiAutoRunContext === 'function') {
      return Boolean(isGeminiAutoRunContext());
    }
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof hasGeminiDomElements === 'function' && hasGeminiDomElements()) {
      return true;
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    const host = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (host.includes('gemini.google.com')) return true;
    return Boolean(
      document.querySelector(
        'input-area-v2, input-container, chat-app, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, bard-mode-switcher, bard-sidenav, user-query, model-response, #chat-history, infinite-scroller[data-test-id="chat-history-container"]'
      )
    );
  }

  function isGeminiMicButtonTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container, button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) {
      return true;
    }
    if (el.closest && el.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) {
      return true;
    }
    // .persistent-mic配下の送信・停止ボタンが誤除外されないよう先に確定する
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.matches && el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) {
      return false;
    }
    if (el.querySelectorAll) {
      const actionIcons = el.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of actionIcons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.send-button-icon, .send-icon, .stop-icon')) return false;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return false;
        }
      }
    }
    const label = el.getAttribute ? String(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('mattooltip') || el.getAttribute('data-tooltip') || '').trim().toLowerCase() : '';
    if (
      label &&
      (
        label.includes('送信') ||
        label === 'send' ||
        label.includes('send prompt') ||
        label.includes('send message') ||
        label === '停止' ||
        label === 'stop' ||
        label.includes('停止') ||
        label.includes('stop generating') ||
        label.includes('stop response')
      )
    ) {
      return false;
    }
    if (el.matches && el.matches('.persistent-mic')) return true;
    if (el.closest && el.closest('.persistent-mic')) return true;
    return Boolean(typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(el));
  }

  function hasGeminiStopSignalInButton(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof isElementVisible === 'function' && !isElementVisible(el)) return false;
    if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) return true;
    // mat-iconはaria-hidden="true"を標準付与するため専用可視判定を優先
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.querySelectorAll) {
      const stopIcons = el.querySelectorAll('.stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of stopIcons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.stop-icon')) return true;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return true;
        }
      }
    }
    const aria = el.getAttribute ? String(el.getAttribute('aria-label') || '').trim().toLowerCase() : '';
    if (!aria) return false;
    return (
      aria === '停止' ||
      aria === 'stop' ||
      aria.includes('回答を停止') ||
      aria.includes('生成を停止') ||
      aria.includes('stop generating') ||
      aria.includes('stop response')
    );
  }

  function hasRunPromptStopSignal(submitBtn, runHost) {
    if (isGeminiRunPromptContext()) {
      if (hasGeminiStopSignalInButton(submitBtn) || (runHost && runHost !== submitBtn && hasGeminiStopSignalInButton(runHost))) {
        return true;
      }
    }
    if (typeof hasRunButtonStopSignal === 'function') {
      return Boolean(hasRunButtonStopSignal(submitBtn, runHost));
    }
    return false;
  }

  function findFallbackGeminiSendButtonForRunPrompt() {
    if (typeof findFallbackGeminiSendButton === 'function') {
      const btn = findFallbackGeminiSendButton();
      if (btn && !isGeminiMicButtonTarget(btn)) return btn;
    }
    const selectors = [
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.lm-input-redesign .send-button-container button.send-button, .lm-input-redesign .send-button-container button, .lm-input-redesign .send-button-container [role="button"]',
      'input-area-v2 button[data-test-id="send-button"], input-area-v2 button[data-test-id="stop-button"], input-container button[data-test-id="send-button"], input-container button[data-test-id="stop-button"], .input-area-container button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="stop-button"]',
      'input-area-v2 button.send-button, input-container button.send-button, .lm-input-redesign button.send-button, button.send-button',
      '.send-button-container button, .send-button-container [role="button"]',
      'button[data-test-id="send-button"], [role="button"][data-test-id="send-button"], button[data-test-id="stop-button"], [role="button"][data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="プロンプトを送信"], .lm-input-redesign button[aria-label*="プロンプトを送信"]',
      'input-area-v2 button[aria-label*="送信"], input-container button[aria-label*="送信"], .input-area-container button[aria-label*="送信"], .lm-input-redesign button[aria-label*="送信"]',
      'input-area-v2 button[aria-label*="Send message" i], input-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send message" i], .lm-input-redesign button[aria-label*="Send message" i]',
      'input-area-v2 button[aria-label*="Send prompt" i], input-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label*="Send prompt" i], .lm-input-redesign button[aria-label*="Send prompt" i]',
      'input-area-v2 button[aria-label="Send" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label="Send" i], .lm-input-redesign button[aria-label="Send" i]',
      'button[aria-label*="プロンプトを送信"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send message" i]',
      'button[aria-label="Send" i]',
    ];
    const isExcludedHistoryBtn = (el) => Boolean(
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign')
    );
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      let menuFallback = null;
      for (const cand of candidates) {
        if (!cand || cand.nodeType !== 1) continue;
        if (cand.closest && cand.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) continue;
        if (isExcludedHistoryBtn(cand)) continue;
        if (isGeminiMicButtonTarget(cand)) continue;
        if (!isElementVisible(cand)) continue;
        const popupAttr = cand.getAttribute ? cand.getAttribute('aria-haspopup') : '';
        if (!popupAttr || popupAttr === 'false') return cand;
        if (!menuFallback) menuFallback = cand;
      }
      if (menuFallback) return menuFallback;
    }
    const isIconVis = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]');
    for (const cand of composerBtns) {
      if (!cand || cand.nodeType !== 1) continue;
      if (cand.closest && cand.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) continue;
      if (isExcludedHistoryBtn(cand) || isGeminiMicButtonTarget(cand) || !isElementVisible(cand)) continue;
      const popupAttr = cand.getAttribute ? cand.getAttribute('aria-haspopup') : '';
      if (popupAttr && popupAttr !== 'false') continue;
      const icons = cand.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon, cand)) continue;
        if (icon.matches('.send-button-icon, .send-icon, .stop-icon')) return cand;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle'
        ) {
          return cand;
        }
      }
    }
    return null;
  }

  function resolveRunPromptComposerRoot(anchorEl) {
    if (typeof findOutermostPromptComposer === 'function') {
      const found = findOutermostPromptComposer(anchorEl);
      if (found) return found;
    }
    if (anchorEl && typeof anchorEl.closest === 'function') {
      const msRoot = anchorEl.closest('ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-editor, ms-prompt-renderer');
      if (msRoot && !(msRoot.closest && msRoot.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR))) {
        return msRoot;
      }
      const geminiRoot = anchorEl.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign, .text-input-field, chat-window');
      if (geminiRoot) return geminiRoot;
    }
    if (isGeminiRunPromptContext()) {
      return document.querySelector('input-area-v2, input-container, .input-area-container, .lm-input-redesign');
    }
    return null;
  }

  function resolveRunPromptInputElement(composerRoot, anchorEl) {
    const root = composerRoot || resolveRunPromptComposerRoot(anchorEl);
    const isAllowedInputNode = (node) => Boolean(
      node &&
      isElementVisible(node) &&
      !(node.closest && node.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR + ', .ql-clipboard')) &&
      !(node.closest && node.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !node.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign'))
    );
    if (typeof findPromptInputElement === 'function') {
      const direct = normalizeRunPromptInputElement(findPromptInputElement(root));
      if (isAllowedInputNode(direct)) {
        return direct;
      }
      if (root) {
        const globalEl = normalizeRunPromptInputElement(findPromptInputElement());
        if (isAllowedInputNode(globalEl)) {
          return globalEl;
        }
      }
    }
    const selectors = [
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.input-area-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.lm-input-redesign rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.ql-editor[contenteditable]:not([contenteditable="false"])',
      'ms-prompt-box ms-autosize-textarea textarea',
      'ms-prompt-input-wrapper ms-autosize-textarea textarea',
      'ms-autosize-textarea textarea',
      'ms-prompt-input-wrapper textarea',
      'ms-prompt-box textarea',
      'textarea',
      '[contenteditable]:not([contenteditable="false"])[role="textbox"]',
    ];
    const scopes = root ? [root, document] : [document];
    for (const scope of scopes) {
      for (const sel of selectors) {
        const nodes = scope.querySelectorAll(sel);
        for (const rawNode of nodes) {
          const node = normalizeRunPromptInputElement(rawNode);
          if (!node) continue;
          if (node.disabled || node.readOnly) continue;
          if (node.getAttribute && (node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) continue;
          if (isAllowedInputNode(node)) return node;
        }
      }
    }
    return null;
  }

  function isExplicitButtonDisabled(el) {
    if (!el || !isElementVisible(el)) return true;
    if (typeof isButtonNodeDisabled === 'function' && isButtonNodeDisabled(el)) {
      return true;
    }
    const ariaDisabled = typeof el.getAttribute === 'function'
      ? (el.getAttribute('aria-disabled') || '').trim().toLowerCase()
      : '';
    if (ariaDisabled === 'true') return true;
    // aria-disabled="false"明示時は装飾クラス残存による誤無効化を防止
    if (
      el.classList &&
      (
        el.classList.contains('disabled') ||
        el.classList.contains('mat-mdc-button-disabled') ||
        el.classList.contains('ms-button-disabled')
      ) &&
      ariaDisabled !== 'false'
    ) {
      return true;
    }
    return Boolean(
      el.disabled ||
      (el.hasAttribute && el.hasAttribute('disabled'))
    );
  }


  function resolveActiveRunTargets(runHost, submitBtn) {
    const isGemini = isGeminiRunPromptContext();
    const isUsableEl = (el) => Boolean(el && el.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(el)));
    // DOMに接続されたまま非表示化された旧ボタンを保持し続けて再探索を阻害するのを防止
    let activeHost = isUsableEl(runHost) ? runHost : null;
    let activeBtn = isUsableEl(submitBtn) ? submitBtn : null;
    if (isGemini) {
      if (activeBtn && isGeminiMicButtonTarget(activeBtn)) activeBtn = null;
      if (activeHost && isGeminiMicButtonTarget(activeHost)) activeHost = null;
      if (!activeBtn && typeof findPromptRunButton === 'function') {
        let found = findPromptRunButton();
        if (found && found.closest) {
          const clickable = found.closest('button, [role="button"]');
          if (clickable && isUsableEl(clickable)) found = clickable;
        }
        if (found && isUsableEl(found) && !isGeminiMicButtonTarget(found)) activeBtn = found;
      }
      if (!activeBtn) {
        activeBtn = findFallbackGeminiSendButtonForRunPrompt();
      }
      if (activeBtn && activeBtn.closest) {
        const clickable = activeBtn.closest('button, [role="button"]');
        if (clickable && isUsableEl(clickable) && !isGeminiMicButtonTarget(clickable)) activeBtn = clickable;
      }
      if (activeBtn) {
        activeHost = activeBtn;
      }
      return { activeHost, activeBtn };
    }
    if (activeBtn && !activeHost && typeof activeBtn.closest === 'function') {
      activeHost = activeBtn.closest('ms-run-button, .composer-send-button');
    }
    if (!activeBtn && activeHost && typeof findSubmitButtonInRunHost === 'function') {
      activeBtn = findSubmitButtonInRunHost(activeHost, null);
    }
    if (!activeBtn && typeof findPromptRunButton === 'function') {
      activeBtn = findPromptRunButton();
      if (activeBtn && !activeHost && typeof activeBtn.closest === 'function') {
        activeHost = activeBtn.closest('ms-run-button, .composer-send-button');
      }
    }
    return { activeHost, activeBtn };
  }


  function isTargetSendableForManualBypass(activeHost, activeBtn) {
    const targetBtn = activeBtn || activeHost;
    if (!targetBtn) return false;
    if (isGeminiRunPromptContext() && isGeminiMicButtonTarget(targetBtn)) return false;
    if (hasRunPromptStopSignal(targetBtn, activeHost)) return false;
    if (activeHost) {
      if (isExplicitButtonDisabled(activeHost)) return false;
      if (activeBtn && activeBtn !== activeHost) {
        if (isExplicitButtonDisabled(activeBtn)) return false;
      } else if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(activeHost)) {
        return false;
      }
    } else if (isExplicitButtonDisabled(targetBtn)) {
      return false;
    }
    return true;
  }
