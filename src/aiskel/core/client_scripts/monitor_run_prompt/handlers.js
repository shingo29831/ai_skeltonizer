  function isRunPromptComposerInputCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if ((el.matches && el.matches('.ql-clipboard')) || (el.closest && el.closest('.ql-clipboard'))) return false;
    if (el.closest && el.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) return false;
    if (typeof isComposerInputCandidate === 'function') {
      return Boolean(isComposerInputCandidate(el));
    }
    if (
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign')
    ) {
      return false;
    }
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute && (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true')) {
      return false;
    }
    if (!isElementVisible(el)) return false;
    return Boolean(
      el.matches &&
      el.matches('.ql-editor[contenteditable]:not([contenteditable="false"]), [contenteditable]:not([contenteditable="false"])[role="textbox"], textarea')
    );
  }

  function resolveComposerInputForKeydown(targetEl, composerRoot) {
    if (targetEl && targetEl.closest && targetEl.closest('.ql-clipboard')) {
      return null;
    }
    const preferred = resolveRunPromptInputElement(composerRoot, targetEl);
    if (preferred && (!targetEl || preferred === targetEl || preferred.contains(targetEl))) {
      return preferred;
    }
    let candidate = targetEl;
    // contenteditable内の子要素上でCtrl+Enter押下時に一部だけ上書きされるのを防止
    while (
      candidate &&
      candidate.parentElement &&
      candidate.parentElement.nodeType === 1 &&
      candidate.parentElement.isContentEditable &&
      isRunPromptComposerInputCandidate(candidate.parentElement)
    ) {
      candidate = candidate.parentElement;
    }
    candidate = normalizeRunPromptInputElement(candidate);
    if (candidate && isRunPromptComposerInputCandidate(candidate)) {
      return candidate;
    }
    // 非コンポーザ上の操作でメイン入力欄を誤取得しないようtargetElあり時はnullを返す
    return targetEl ? null : preferred;
  }

  function isGeminiSendOrStopButtonElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isGeminiMicButtonTarget(el)) return false;
    if (el.closest && el.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) return false;
    if (
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign')
    ) {
      return false;
    }
    if (
      el.matches &&
      el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], button.stop, [role="button"].stop, button.stop-button, [role="button"].stop-button, [data-test-id="stop-button"]')
    ) {
      return true;
    }
    if (el.closest && el.closest('.send-button-container')) return true;
    if (typeof findPromptRunButton === 'function') {
      const found = findPromptRunButton();
      if (
        found &&
        !isGeminiMicButtonTarget(found) &&
        (found === el || el.contains(found) || (found.closest && found.closest('button, [role="button"]') === el))
      ) {
        return true;
      }
    }
    const inComposer = Boolean(el.closest && el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign, .send-button-container'));
    if (inComposer && hasGeminiStopSignalInButton(el)) return true;
    // mat-iconはaria-hidden="true"を標準付与するため専用可視判定を使用
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll('.stop-icon, .send-icon, .send-button-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.stop-icon, .send-icon, .send-button-icon')) return true;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle'
        ) {
          return true;
        }
      }
    }
    const label = el.getAttribute ? String(el.getAttribute('aria-label') || '').trim().toLowerCase() : '';
    if (
      label.includes('プロンプトを送信') ||
      label.includes('send prompt') ||
      label.includes('send message') ||
      label.includes('回答を停止') ||
      label.includes('生成を停止') ||
      label.includes('stop generating') ||
      label.includes('stop response')
    ) {
      return true;
    }
    if (inComposer && (label === '送信' || label === 'send' || label === '停止' || label === 'stop')) {
      return true;
    }
    return false;
  }

  function resolveRunPromptClickTargets(targetEl) {
    const msRunHost = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('ms-run-button') : null;
    if (msRunHost) {
      const clickedBtn = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('button, [role="button"]') : null;
      const popupAttr = clickedBtn ? clickedBtn.getAttribute('aria-haspopup') : '';
      if (popupAttr && popupAttr !== 'false') return null;
      const submitBtn = typeof findSubmitButtonInRunHost === 'function'
        ? findSubmitButtonInRunHost(msRunHost, targetEl)
        : (msRunHost.querySelector('button.ctrl-enter-submits, button.cmd-enter-submits, button.meta-enter-submits, button, [role="button"]') || msRunHost);
      return { runHost: msRunHost, submitBtn, isGemini: false };
    }
    if (!isGeminiRunPromptContext()) {
      if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
        return null;
      }
      const clickedBtn = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('button, [role="button"]') : null;
      if (!clickedBtn) return null;
      const popupAttr = clickedBtn.getAttribute ? clickedBtn.getAttribute('aria-haspopup') : '';
      if (popupAttr && popupAttr !== 'false') return null;
      const inComposer = Boolean(clickedBtn.closest && clickedBtn.closest('ms-prompt-box, ms-prompt-input-wrapper, .composer-send-button'));
      if (
        inComposer &&
        (
          (clickedBtn.matches && clickedBtn.matches('.ctrl-enter-submits, .cmd-enter-submits, .meta-enter-submits')) ||
          Boolean(clickedBtn.querySelector && clickedBtn.querySelector('.run-button-label')) ||
          (typeof findPromptRunButton === 'function' && findPromptRunButton() === clickedBtn)
        )
      ) {
        const runHost = (clickedBtn.closest && clickedBtn.closest('ms-run-button, .composer-send-button')) || clickedBtn;
        return { runHost, submitBtn: clickedBtn, isGemini: false };
      }
      return null;
    }
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      return null;
    }
    const clickedBtn = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('button, [role="button"]') : null;
    if (!clickedBtn) return null;
    const popupAttr = clickedBtn.getAttribute ? clickedBtn.getAttribute('aria-haspopup') : '';
    if (popupAttr && popupAttr !== 'false') return null;
    if (!isGeminiSendOrStopButtonElement(clickedBtn)) return null;
    return { runHost: clickedBtn, submitBtn: clickedBtn, isGemini: true };
  }

  function canTriggerRunPromptKeydown(ev) {
    if (!ev) return false;
    if (ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process' || ev.altKey) {
      return false;
    }
    if (isGeminiRunPromptContext()) {
      const isEnterKey = ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.keyCode === 13;
      return Boolean(isEnterKey && !ev.shiftKey);
    }
    return typeof canTriggerKeyboardSubmit === 'function' ? Boolean(canTriggerKeyboardSubmit(ev)) : false;
  }

  function isTabBoundForRunPrompt() {
    if (typeof hasBindingTransport !== 'undefined' && !hasBindingTransport) {
      return false;
    }
    if (typeof isCurrentTabBoundToApp === 'function') {
      return Boolean(isCurrentTabBoundToApp());
    }
    if (typeof bindingState !== 'undefined' && bindingState) {
      return Boolean(bindingState.connected && bindingState.isCurrentTabBound);
    }
    return false;
  }

  function canProcessRunMonitorEvents() {
    // transport無し単体監視モードでは従来通り送信・停止イベントを捕捉
    if (typeof hasBindingTransport !== 'undefined' && !hasBindingTransport) {
      return typeof isMonitoringActive === 'function' ? Boolean(isMonitoringActive()) : true;
    }
    return isTabBoundForRunPrompt();
  }

  function canInterceptManualSubmit(runHost, submitBtn, inputEl) {
    if (
      !hasBindingTransport ||
      !isTabBoundForRunPrompt() ||
      !isMonitoringActive() ||
      typeof fetchSummaryPromptForSubmit !== 'function' ||
      (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive())
    ) {
      return false;
    }
    if (!inputEl) return false;
    const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
    const existingText = readComposerTextForAppend(inputEl);
    if ((!snap || !snap.hasContent) && !existingText.trim()) {
      return false;
    }
    if (typeof hasExistingConversationForRunPrompt === 'function' && hasExistingConversationForRunPrompt()) {
      return false;
    }
    const cached = typeof getCachedSummaryPromptIfValid === 'function' ? getCachedSummaryPromptIfValid() : null;
    const cachedPrompt = cached ? cached.promptText : '';
    const cachedCombined = cached ? cached.combinedText : '';
    if (hasAiskelContextInConversation(cachedPrompt, cachedCombined)) {
      return false;
    }
    const isSlideMode = typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide';
    const hasCustomAutoOrganizeInCur = (
      hasSpecializedAiskelPromptInText(existingText) ||
      /^[ \t]*### Auto Organize Options[ \t]*$/m.test(stripInvisibleMarkerChars(existingText))
    );
    // 既存プロンプト+バンドル貼付済みでも、階層変更ポリシーが変わっている場合はRun前に差し替える
    if (
      !isSlideMode &&
      !hasCustomAutoOrganizeInCur &&
      hasSummaryBundleMarkerInText(existingText) &&
      typeof hasReorganizePolicySectionInText === 'function' &&
      hasReorganizePolicySectionInText(existingText)
    ) {
      const curPolicy = typeof extractReorganizePolicySectionFromText === 'function'
        ? extractReorganizePolicySectionFromText(existingText)
        : '';
      const cachedPolicy = cachedPrompt && typeof extractReorganizePolicySectionFromText === 'function'
        ? extractReorganizePolicySectionFromText(cachedPrompt)
        : '';
      if (cachedPolicy) {
        return curPolicy !== cachedPolicy;
      }
      if (
        typeof bindingState !== 'undefined' &&
        bindingState &&
        typeof bindingState.allowReorganize === 'boolean' &&
        typeof doesReorganizePolicyMatchAllow === 'function'
      ) {
        return !doesReorganizePolicyMatchAllow(curPolicy, bindingState.allowReorganize);
      }
      return true;
    }
    if (hasAiskelPromptOrSummaryInInput(existingText, cachedPrompt, cachedCombined)) {
      return false;
    }
    return true;
  }

  function handleRunButtonClickEvent(ev) {
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    if (!ev.isTrusted && matchesManualSubmitBypassTarget(ev.target)) {
      pendingManualSubmitTarget = null;
      if (canProcessRunMonitorEvents()) {
        handleManualSubmitAction();
      }
      return;
    }
    const canMonitorNow = canProcessRunMonitorEvents();
    const monitoringAlive = typeof isMonitoringActive === 'function' && isMonitoringActive();
    // 未紐づけかつ非監視時はDOM探索や送信イベント捕捉を一切行わず即抜ける
    if (!canMonitorNow && !monitoringAlive) {
      pendingManualSubmitTarget = null;
      return;
    }
    const rawTarget = ev.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('[data-aiskel-ui="true"]')) {
      return;
    }
    const clickTargets = resolveRunPromptClickTargets(targetEl);
    if (!clickTargets) return;
    const { runHost, submitBtn } = clickTargets;
    if (!isElementVisible(runHost) || isExplicitButtonDisabled(runHost)) return;
    if (submitBtn && submitBtn !== runHost) {
      if (isExplicitButtonDisabled(submitBtn)) return;
    } else if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(runHost)) {
      return;
    }
    if (!ev.isTrusted) {
      handleAutoSubmitAction();
      return;
    }
    if (runHost.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      if (canMonitorNow && !isInferring()) {
        handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      }
      return;
    }
    if (isInferring() || hasRunPromptStopSignal(submitBtn, runHost)) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      userCancelledRun = true;
      userCancelRequestedAt = Date.now();
      resubmitRequestedAt = 0;
      consecutiveAutoRuns = 0;
      lastAutoRunCommandKey = '';
      return;
    }
    // 一時通信断や切断後は停止キャンセル以外の通常手動送信を捕捉せず通過させる
    if (!canMonitorNow) {
      pendingManualSubmitTarget = null;
      return;
    }
    if (runPromptAppendInFlight || (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation();
      }
      return;
    }
    const composerRoot = resolveRunPromptComposerRoot(runHost);
    const inputEl = resolveRunPromptInputElement(composerRoot, runHost);
    if (!canInterceptManualSubmit(runHost, submitBtn, inputEl)) {
      const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
      const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
      handleManualSubmitAction({ trackPendingSubmit: hasInputContent });
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') {
      ev.stopImmediatePropagation();
    }
    interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl);
  }

  function handleRunKeydownEvent(ev) {
    const canMonitorNow = canProcessRunMonitorEvents();
    const monitoringAlive = typeof isMonitoringActive === 'function' && isMonitoringActive();
    if (!canMonitorNow && !monitoringAlive) {
      return;
    }
    // IME確定操作やAlt修飾付きキーは送信しないため状態更新せず通過させる
    if (isInferring() || !canTriggerRunPromptKeydown(ev)) {
      return;
    }
    const isGemini = isGeminiRunPromptContext();
    const rawTarget = ev.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : (rawTarget && rawTarget.nodeType === 1 ? rawTarget : document.activeElement);
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      if (!isGemini && canMonitorNow) {
        handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      }
      return;
    }
    const { activeHost: runHost, activeBtn: submitBtn } = resolveActiveRunTargets(null, null);
    const composerRoot = resolveRunPromptComposerRoot(runHost || targetEl);
    const inputEl = resolveComposerInputForKeydown(targetEl, composerRoot);
    // Geminiではコンポーザ入力欄外のEnter（ボタンやリンク・ダイアログ操作）を送信扱いにしない
    if (isGemini && !inputEl) {
      return;
    }
    if (!canMonitorNow) {
      if (osTriggerRunInFlight || !ev.isTrusted) {
        handleAutoSubmitAction();
      }
      return;
    }
    if (osTriggerRunInFlight || !ev.isTrusted) {
      handleAutoSubmitAction();
      return;
    }
    if (runPromptAppendInFlight || (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation();
      }
      return;
    }
    if (!submitBtn || !isTargetSendableForManualBypass(runHost, submitBtn)) {
      if (isGemini) {
        const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
        const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
        const isAttachmentLoading = Boolean(snap && snap.isAttachmentLoading);
        const hasStopSignal = typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal();
        // 入力直後等で送信ボタン未取得でも入力ありなら初回プロンプト挿入を優先して捕捉する
        if (!submitBtn && hasInputContent && !isAttachmentLoading && !hasStopSignal) {
          if (canInterceptManualSubmit(runHost, null, inputEl)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') {
              ev.stopImmediatePropagation();
            }
            interceptRunAndInsertSummaryPrompt(runHost, null, inputEl);
            return;
          }
          const micVisible = typeof hasVisibleGeminiMicButton === 'function' && hasVisibleGeminiMicButton();
          if (!micVisible) {
            handleManualSubmitAction({ trackPendingSubmit: true });
          }
        }
        return;
      }
      handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      return;
    }
    if (!canInterceptManualSubmit(runHost, submitBtn, inputEl)) {
      const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
      const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
      handleManualSubmitAction({ trackPendingSubmit: hasInputContent });
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') {
      ev.stopImmediatePropagation();
    }
    interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl);
  }
