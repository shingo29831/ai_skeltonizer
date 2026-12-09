  function resolveFallbackPromptInput() {
    const selectors = [
      'ms-prompt-box textarea[formcontrolname="promptText"]',
      'ms-prompt-box textarea',
      'ms-prompt-input-wrapper textarea',
      'ms-prompt-box [contenteditable="true"], ms-prompt-box [role="textbox"]',
      'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-area-v2 .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.input-area-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-area-v2 [contenteditable="true"]:not(.ql-clipboard), input-area-v2 [role="textbox"]:not(.ql-clipboard)',
      'input-container [contenteditable="true"]:not(.ql-clipboard), input-container [role="textbox"]:not(.ql-clipboard)',
      '.input-area-container [contenteditable="true"]:not(.ql-clipboard), .input-area-container [role="textbox"]:not(.ql-clipboard)',
      'input-area-v2 textarea, input-container textarea, .input-area-container textarea',
      'footer textarea, textarea[formcontrolname="promptText"]',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.closest('ms-chat-turn, ms-system-instructions, ms-model-selector, user-query, model-response, .ql-clipboard, .cdk-visually-hidden, .cdk-live-announcer-element, [data-aiskel-ui="true"]')) continue;
        if (el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !el.closest('input-area-v2, .input-area-container, input-container')) continue;
        if ((el.tagName || '').toUpperCase() === 'RICH-TEXTAREA' && !el.isContentEditable) continue;
        if (
          isElementVisible(el) &&
          !el.disabled &&
          !el.readOnly &&
          el.getAttribute('aria-disabled') !== 'true' &&
          el.getAttribute('aria-readonly') !== 'true' &&
          el.getAttribute('contenteditable') !== 'false'
        ) {
          return el;
        }
      }
    }
    return null;
  }

  function resolveFallbackPromptRunButton() {
    const selectors = [
      'ms-prompt-box ms-run-button button.ctrl-enter-submits, ms-prompt-box ms-run-button button.cmd-enter-submits, ms-prompt-box ms-run-button button.meta-enter-submits',
      'ms-run-button button.ctrl-enter-submits, ms-run-button button.cmd-enter-submits, ms-run-button button.meta-enter-submits',
      'ms-prompt-box ms-run-button button, ms-prompt-box ms-run-button [role="button"]',
      'ms-run-button button, ms-run-button [role="button"]',
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.send-button-container button.send-button, .send-button-container button, .send-button-container [role="button"]',
      'input-area-v2 button.send-button, input-container button.send-button, button.send-button',
      'input-area-v2 [data-test-id="send-button"], input-area-v2 [data-test-id="stop-button"], input-container [data-test-id="send-button"], input-container [data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-area-v2 button[aria-label*="送信"], input-area-v2 button[aria-label*="Send message" i], input-area-v2 button[aria-label*="Send prompt" i], input-area-v2 button[aria-label="Send" i], input-container button[aria-label*="プロンプトを送信"], input-container button[aria-label*="送信"], input-container button[aria-label*="Send message" i], input-container button[aria-label*="Send prompt" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="送信"], .input-area-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label="Send" i]',
    ];
    const isMenuFree = (btn) => (!btn.getAttribute('aria-haspopup') || btn.getAttribute('aria-haspopup') === 'false');
    const isIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      let fallbackBtn = null;
      for (const btn of nodes) {
        if (btn.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, speech-dictation-mic-button, .mic-button-container, [data-aiskel-ui="true"]')) continue;
        if (btn.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !btn.closest('input-area-v2, .input-area-container, input-container')) continue;
        if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(btn)) continue;
        if (
          btn.matches('button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]') ||
          Array.from(btn.querySelectorAll('mat-icon[fonticon="mic"], mat-icon[fonticon="mic_none"], mat-icon[fonticon="settings_voice"], mat-icon[fonticon="keyboard_voice"], mat-icon[data-mat-icon-name="mic"], mat-icon[data-mat-icon-name="mic_none"], mat-icon[data-mat-icon-name="settings_voice"], mat-icon[data-mat-icon-name="keyboard_voice"]')).some((icon) => isIconVisible(icon, btn))
        ) continue;
        if (!isElementVisible(btn)) continue;
        if (isMenuFree(btn)) return btn;
        if (!fallbackBtn) fallbackBtn = btn;
      }
      if (fallbackBtn) return fallbackBtn;
    }
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"]');
    for (const btn of composerBtns) {
      if (btn.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, speech-dictation-mic-button, .mic-button-container, [data-aiskel-ui="true"]')) continue;
      if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(btn)) continue;
      if (!isElementVisible(btn) || !isMenuFree(btn)) continue;
      const actionIcon = btn.querySelector('mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .send-button-icon');
      if (actionIcon && isIconVisible(actionIcon, btn)) return btn;
    }
    return null;
  }

  function isFallbackPromptInputEmpty(el) {
    if (!el || !el.isConnected) return false;
    if (el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard'))) return false;
    const tag = (el.tagName || '').toUpperCase();
    const rawText = (tag === 'TEXTAREA' || tag === 'INPUT') ? (el.value || '') : (el.textContent || '');
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, rawText);
    }
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      return !String(rawText).replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '').trim();
    }
    /* __STANDALONE_PLACEHOLDER_MATCH_JS__ */
  }

  function getPageAuthReadinessState() {
    const reasons = [];
    if (document.readyState === 'loading') {
      reasons.push('document_loading');
    }
    const loc = parseThreadLocation(window.location.href);
    if (isAuthRedirectLocation(window.location.href)) {
      reasons.push('auth_redirect');
    } else if (!loc || !loc.isPromptRoute) {
      reasons.push('invalid_route');
    }
    const authError = detectAuthOrPermissionError();
    if (authError.hasError) {
      reasons.push(authError.kind === 'sign_in_required' ? 'sign_in_required' : 'auth_or_permission_error');
    }
    const account = getAccountAuthState();
    if (account.signInRequired) {
      if (!reasons.includes('sign_in_required')) reasons.push('sign_in_required');
    } else if (account.isLoading) {
      reasons.push('account_loading');
    } else if (account.authUserMismatch) {
      reasons.push('authuser_mismatch');
    } else if (!account.confirmed) {
      reasons.push('account_unconfirmed');
    }
    const isGeminiContext = isGeminiReadinessContext();
    const model = getModelSelectorState();
    const pageLoading = hasPageInitializationLoader();
    const inputEl = typeof findPromptInputElement === 'function'
      ? findPromptInputElement()
      : resolveFallbackPromptInput();
    const runBtn = typeof findPromptRunButton === 'function'
      ? findPromptRunButton()
      : resolveFallbackPromptRunButton();
    const runHost = runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button') || runBtn)
      : null;
    const composerReady = Boolean(inputEl && isElementVisible(inputEl));
    const modelReadyEffective = Boolean(
      model.isReady || (isGeminiContext && !model.hasSelector && !model.isLoading && composerReady)
    );
    if (model.isLoading) {
      reasons.push('model_loading');
    } else if (!modelReadyEffective) {
      reasons.push('model_unready');
    }
    if (pageLoading) {
      reasons.push('page_loading');
    }
    const runButtonPresent = Boolean(runBtn && isElementVisible(runBtn));
    const hasVisibleMicButton = Array.from(
      document.querySelectorAll('speech-dictation-mic-button, .mic-button-container, .persistent-mic, button.speech_dictation_mic_button, button.mic-button, input-area-v2 .input-buttons-wrapper-bottom, input-area-v2 .trailing-actions-wrapper, input-container .input-buttons-wrapper-bottom, input-container .trailing-actions-wrapper, .input-area-container .input-buttons-wrapper-bottom, .input-area-container .trailing-actions-wrapper')
    ).some((el) => (
      !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]') &&
      (!el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || el.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(el)
    ));
    const inputEmpty = composerReady
      ? (typeof isPromptInputEmpty === 'function' ? isPromptInputEmpty(inputEl) : isFallbackPromptInputEmpty(inputEl))
      : false;
    // Geminiは空入力時に送信ボタンを隠しpersistent-mic等のみ表示するため空入力待機中はreadyを許容
    const isGeminiEmptyComposer = Boolean(
      isGeminiContext &&
      composerReady &&
      inputEmpty &&
      (
        (inputEl.closest && inputEl.closest('input-area-v2, .input-area-container, input-container, rich-textarea, .text-input-field')) ||
        hasVisibleMicButton
      )
    );
    if (!composerReady) {
      reasons.push('composer_unready');
    }
    if (!runButtonPresent && !isGeminiEmptyComposer) {
      reasons.push('run_button_missing');
    }
    const ready = reasons.length === 0;
    const inferring = isInferring();
    const attachmentLoading = (typeof getPromptInputSnapshot === 'function' && (runBtn || inputEl))
      ? Boolean(getPromptInputSnapshot(runBtn || inputEl).isAttachmentLoading)
      : false;
    const isStopIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const geminiStopBtn = Boolean(
      runBtn &&
      (
        (runBtn.matches && runBtn.matches('.stop, .stop-button, [data-test-id*="stop"]')) ||
        (runBtn.querySelectorAll && Array.from(runBtn.querySelectorAll('.stop-icon, mat-icon[fonticon="stop"], mat-icon[fonticon="stop_circle"], mat-icon[data-mat-icon-name="stop"], mat-icon[data-mat-icon-name="stop_circle"]')).some((icon) => isStopIconVisible(icon, runBtn)))
      )
    );
    const sendableRunButton = Boolean(runBtn && runHost && !geminiStopBtn && isSendableRunButton(runBtn, runHost));
    const canSendNow = ready && !inferring && !attachmentLoading && sendableRunButton;
    return {
      ready,
      canSendNow,
      reasons,
      accountEmail: account.email,
      accountConfirmed: account.confirmed,
      modelName: model.modelName,
      modelReady: modelReadyEffective,
      hasAuthError: authError.hasError,
      authErrorKind: authError.kind,
      authErrorMessage: authError.message,
      pageLoading,
      composerReady,
      runButtonPresent,
      sendableRunButton,
      inferring,
      attachmentLoading,
      location: loc,
    };
  }

  function isPageAuthAndUiReady() {
    return getPageAuthReadinessState().ready;
  }

  function isPageReadyToSend() {
    return getPageAuthReadinessState().canSendNow;
  }
