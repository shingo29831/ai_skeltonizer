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
        const runBtnLabelEl = document.querySelector('ms-run-button .run-button-label, ms-run-button button');
        const runBtnLabelText = runBtnLabelEl ? (runBtnLabelEl.textContent || '') : '';
        const hasCmdSubmitHint = Boolean(
          document.querySelector('ms-run-button button.cmd-enter-submits, ms-run-button button.meta-enter-submits') ||
          /[⌘]|cmd/i.test(runBtnLabelText)
        );
        const hasCtrlSubmitHint = Boolean(
          document.querySelector('ms-run-button button.ctrl-enter-submits') ||
          /\bctrl\b/i.test(runBtnLabelText)
        );
        const prefersCtrlOnMac = isMac && !hasCmdSubmitHint && hasCtrlSubmitHint;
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
      const hasUserscriptTriggerSubmitStarted = () => {
        const resolvedNow = typeof resolveAutoRunButtonTarget === 'function' ? resolveAutoRunButtonTarget() : null;
        const runBtnNow = (resolvedNow && resolvedNow.runBtn) || (typeof findPromptRunButton === 'function' ? findPromptRunButton() : null);
        const runHostNow = (resolvedNow && resolvedNow.runHost) || (
          runBtnNow && runBtnNow.closest ? (runBtnNow.closest('ms-run-button, .composer-send-button') || runBtnNow) : runBtnNow
        );
        const stopSignal = Boolean(
          (runBtnNow && runHostNow && typeof hasAutoRunStopSignal === 'function' && hasAutoRunStopSignal(runBtnNow, runHostNow)) ||
          (runBtnNow && typeof hasRunButtonStopSignal === 'function' && hasRunButtonStopSignal(runBtnNow, runHostNow))
        );
        const inputEmptyNow = Boolean(
          inputEl.isConnected && (
            (typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl)) ||
            (typeof inputEl.value === 'string' && !inputEl.value.trim())
          )
        );
        return Boolean(
          (typeof isInferring === 'function' && isInferring()) ||
          (isGemini && typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal()) ||
          stopSignal ||
          (typeof getTurnContext === 'function' && getTurnContext().userTurnCount > preUserTurnCount) ||
          inputEmptyNow
        );
      };
      window.setTimeout(() => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
          return;
        }
        if (hasUserscriptTriggerSubmitStarted()) {
          if (onDone) onDone(true, 'ブラウザショートカット送信を実行しました');
          return;
        }
        // DOMショートカットが空振りした場合、送信可能なRunボタンが利用できればクリックで救済する
        const resolvedBtn = typeof resolveAutoRunButtonTarget === 'function' ? resolveAutoRunButtonTarget() : null;
        let btnToClick = (resolvedBtn && resolvedBtn.runBtn) || (typeof findPromptRunButton === 'function' ? findPromptRunButton() : null);
        if (btnToClick && !isGemini && btnToClick.matches && !btnToClick.matches('button, [role="button"]')) {
          const innerBtn = typeof findSubmitButtonInRunHost === 'function'
            ? findSubmitButtonInRunHost(btnToClick, null)
            : (btnToClick.querySelector ? btnToClick.querySelector('button[type="submit"], button, [role="button"]') : null);
          if (innerBtn) btnToClick = innerBtn;
        }
        const hostForClick = (resolvedBtn && resolvedBtn.runHost) || (
          btnToClick && btnToClick.closest ? (btnToClick.closest('ms-run-button, .composer-send-button') || btnToClick) : btnToClick
        );
        const btnSendable = Boolean(
          btnToClick &&
          hostForClick &&
          (
            (typeof isAutoRunButtonSendable === 'function' && isAutoRunButtonSendable(btnToClick, hostForClick, isGemini)) ||
            (typeof isSendableRunButton === 'function' && isSendableRunButton(btnToClick, hostForClick))
          )
        );
        if (btnSendable && typeof btnToClick.click === 'function') {
          try { btnToClick.click(); } catch (_e) {}
          window.setTimeout(() => {
            if (!isMonitoringActive()) {
              if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
              return;
            }
            if (hasUserscriptTriggerSubmitStarted()) {
              if (onDone) onDone(true, 'ブラウザRunボタンクリック送信を実行しました');
              return;
            }
            if (onDone) onDone(false, errMsg);
          }, 350);
          return;
        }
        if (onDone) onDone(false, errMsg);
      }, 350);
    };
    if (document.hasFocus() && document.visibilityState === 'visible' && !(typeof isInferring === 'function' && isInferring())) {
      const preFocusEl = (
        (typeof findAutoRunPromptInputElement === 'function' && findAutoRunPromptInputElement()) ||
        (typeof findPromptInputElement === 'function' && findPromptInputElement())
      );
      const editableFocusEl = typeof resolvePromptEditableTarget === 'function'
        ? resolvePromptEditableTarget(preFocusEl)
        : preFocusEl;
      if (editableFocusEl && editableFocusEl.isConnected && typeof editableFocusEl.focus === 'function') {
        try { editableFocusEl.focus({ preventScroll: true }); } catch (_e) {}
      }
    }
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
