    const triggerEndpoint = __TRIGGER_ENDPOINT__;
    const triggerToken = __TOKEN__;
    const tryUserscriptDomShortcutFallback = (errMsg) => {
      if (!isMonitoringActive() || (typeof isInferring === 'function' && isInferring())) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        if (onDone) onDone(false, errMsg);
        return;
      }
      const activeFallback = (
        document.activeElement &&
        typeof isEditableInputElement === 'function' &&
        isEditableInputElement(document.activeElement)
      ) ? document.activeElement : null;
      const rawEl = (
        (typeof findAutoRunPromptInputElement === 'function' && findAutoRunPromptInputElement()) ||
        (typeof findPromptInputElement === 'function' && findPromptInputElement()) ||
        activeFallback
      );
      const inputEl = typeof resolvePromptEditableTarget === 'function'
        ? resolvePromptEditableTarget(rawEl)
        : rawEl;
      if (
        !inputEl ||
        !inputEl.isConnected ||
        (inputEl.closest && inputEl.closest('[data-aiskel-ui="true"]')) ||
        (typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl))
      ) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      const preUserTurnCount = typeof getTurnContext === 'function' ? getTurnContext().userTurnCount : 0;
      const navPlatform = (typeof navigator !== 'undefined' && ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent)) || '';
      const isMac = /mac/i.test(navPlatform);
      const isGemini = typeof isGeminiAutoRunContext === 'function'
        ? isGeminiAutoRunContext()
        : (typeof isGeminiRunPromptContext === 'function' && isGeminiRunPromptContext());
      const keyInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        charCode: 13,
        view: typeof window !== 'undefined' ? window : undefined,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      if (!isGemini) {
        const prefersCtrlOnMac = isMac &&
          !document.querySelector('ms-run-button button.cmd-enter-submits, ms-run-button button.meta-enter-submits') &&
          Boolean(document.querySelector('ms-run-button button.ctrl-enter-submits'));
        if (isMac && !prefersCtrlOnMac) keyInit.metaKey = true;
        else keyInit.ctrlKey = true;
      }
      try {
        if (typeof inputEl.focus === 'function') {
          try { inputEl.focus({ preventScroll: true }); } catch (_e) { inputEl.focus(); }
        }
        const downNotCanceled = inputEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        if (downNotCanceled) {
          inputEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        }
        inputEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
      } catch (_e) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      window.setTimeout(() => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
          return;
        }
        const runBtnNow = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
        const started = Boolean(
          (typeof isInferring === 'function' && isInferring()) ||
          (isGemini && typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal()) ||
          (runBtnNow && typeof hasRunButtonStopSignal === 'function' && hasRunButtonStopSignal(runBtnNow)) ||
          (typeof getTurnContext === 'function' && getTurnContext().userTurnCount > preUserTurnCount) ||
          (inputEl.isConnected && typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl))
        );
        if (started) {
          if (onDone) onDone(true, 'ブラウザショートカット送信を実行しました');
          return;
        }
        if (onDone) onDone(false, errMsg);
      }, 350);
    };
    if (typeof GM_xmlhttpRequest !== 'function') {
      if (onDone) onDone(false, 'GM_xmlhttpRequestが利用できません');
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (triggerToken) headers['X-Aiskel-Token'] = triggerToken;
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: triggerEndpoint,
        headers,
        data: JSON.stringify(payload),
        onload: (resp) => {
          if (!isMonitoringActive()) {
            if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
            return;
          }
          try {
            const data = JSON.parse(resp.responseText || '{}');
            if (data.ok) {
              if (onDone) onDone(true, String(data.message || ('HTTP ' + resp.status)));
              return;
            }
            const errMsg = String(data.message || ('HTTP ' + resp.status));
            if (resp.status === 400 || resp.status === 401 || resp.status === 403 || resp.status === 409) {
              if (onDone) onDone(false, errMsg);
              return;
            }
            tryUserscriptDomShortcutFallback(errMsg);
          } catch (_e) {
            if (onDone) onDone(false, '応答JSON解析失敗');
          }
        },
        onerror: () => {
          if (!isMonitoringActive()) {
            if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
            return;
          }
          tryUserscriptDomShortcutFallback('ブリッジ接続失敗');
        },
        ontimeout: () => {
          if (!isMonitoringActive()) {
            if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
            return;
          }
          tryUserscriptDomShortcutFallback('タイムアウト');
        },
      });
    } catch (err) {
      if (onDone) onDone(false, String(err));
    }
