  function recordAutoRunAttemptCount(ctxSnapshot) {
    if (!ctxSnapshot || ctxSnapshot.autoRunCounted) return;
    ctxSnapshot.prevAutoRunCommandKey = lastAutoRunCommandKey;
    ctxSnapshot.autoRunCounted = true;
    consecutiveAutoRuns += 1;
    lastAutoRunCommandKey = ctxSnapshot.commandsKey;
  }

  function rollbackFailedAutoRunCount(ctxSnapshot) {
    if (!ctxSnapshot || !ctxSnapshot.autoRunCounted) return;
    // 送信失敗を連続送信成功と誤カウントして次回自動送信が解除されるのを防ぐ
    ctxSnapshot.autoRunCounted = false;
    if (consecutiveAutoRuns > 0) {
      consecutiveAutoRuns -= 1;
    }
    if (lastAutoRunCommandKey === ctxSnapshot.commandsKey) {
      lastAutoRunCommandKey = typeof ctxSnapshot.prevAutoRunCommandKey === 'string'
        ? ctxSnapshot.prevAutoRunCommandKey
        : '';
    }
  }

  function tryGeminiEnterFallback(ctxSnapshot, reasonPrefix) {
    if (!isMonitoringActive()) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    if (readiness && hasBlockingAuthOrInitReadiness(readiness)) {
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        reasonPrefix + '\n認証・ページ初期化が完了していないためEnter送信を抑止しました: ' + describeReadinessBlockReason(readiness)
      );
      return;
    }
    if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        rollbackFailedAutoRunCount(ctxSnapshot);
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブのためEnter送信フォールバックを中止しました。');
        return;
      }
    }
    const inputEl = findAutoRunPromptInputElement();
    if (!inputEl) {
      if (typeof hasTriggerRunTransport !== 'undefined' && hasTriggerRunTransport && document.hasFocus() && document.visibilityState === 'visible') {
        executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix + '\n入力欄未検出のためOS送信へフォールバック');
        return;
      }
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nプロンプト入力欄が見つからないためEnter送信できませんでした'
      );
      return;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
    }
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if ((typeof pendingCopyResponseSubmit === 'undefined' || !pendingCopyResponseSubmit) && typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    if (inputEl.classList && inputEl.classList.contains('ql-editor') && inputEl.classList.contains('ql-blank')) {
      const cleanText = typeof getAutoRunQuillEditorText === 'function' ? getAutoRunQuillEditorText(inputEl) : '';
      if (typeof isAutoRunQuillPlaceholderOnly === 'function' && !isAutoRunQuillPlaceholderOnly(inputEl, cleanText)) {
        inputEl.classList.remove('ql-blank');
      }
    }
    if (typeof inputEl.focus === 'function') {
      try { inputEl.focus(); } catch (_e) {}
    }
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
    try {
      const downNotCanceled = inputEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
      if (downNotCanceled) {
        inputEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
      }
      inputEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
    } catch (err) {
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nEnter送信フォールバックに失敗しました: ' + (err && err.message ? err.message : String(err))
      );
      return;
    }
    osTriggerRunInFlight = true;
    autoRunVerifyTimer = window.setTimeout(() => {
      autoRunVerifyTimer = null;
      osTriggerRunInFlight = false;
      if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        return;
      }
      if (!hasRunStartedForContext(ctxSnapshot)) {
        if (typeof hasTriggerRunTransport !== 'undefined' && hasTriggerRunTransport && document.hasFocus() && document.visibilityState === 'visible') {
          executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix + '\nDOM Enter送信後に推論開始を検出できなかったためOS送信へフォールバック');
          return;
        }
        rollbackFailedAutoRunCount(ctxSnapshot);
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        reportBridgeError(
          'aiskel 自動Run送信エラー',
          reasonPrefix + '\nEnter送信フォールバック後も推論開始を確認できませんでした（手動で送信を押してください）'
        );
      } else if (ctxSnapshot.commandOk) {
        clearErrorPanel();
      }
    }, AUTO_RUN_VERIFY_DELAY_MS);
  }

  function tryAiStudioDomShortcutFallback(ctxSnapshot, reasonPrefix) {
    if (!isMonitoringActive()) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      return;
    }
    if (isInferring() || hasRunStartedForContext(ctxSnapshot)) {
      if (ctxSnapshot && ctxSnapshot.commandOk) clearErrorPanel();
      return;
    }
    if (ctxSnapshot) {
      ctxSnapshot.domShortcutFallbackAttempted = true;
    }
    const inputEl = findAutoRunPromptInputElement();
    if (!inputEl) {
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nプロンプト入力欄が見つからないためショートカット送信できませんでした'
      );
      return;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
    }
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if ((typeof pendingCopyResponseSubmit === 'undefined' || !pendingCopyResponseSubmit) && typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    if (typeof inputEl.focus === 'function') {
      try { inputEl.focus({ preventScroll: true }); } catch (_e) { try { inputEl.focus(); } catch (_e2) {} }
    }
    const navPlatform = (typeof navigator !== 'undefined' && ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent)) || '';
    const isMac = /mac/i.test(navPlatform);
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
    const keyInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      charCode: 13,
      ctrlKey: !(isMac && !prefersCtrlOnMac),
      metaKey: Boolean(isMac && !prefersCtrlOnMac),
      view: typeof window !== 'undefined' ? window : undefined,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    try {
      const downNotCanceled = inputEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
      if (downNotCanceled) {
        inputEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
      }
      inputEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
    } catch (err) {
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nDOMショートカット送信に失敗しました: ' + (err && err.message ? err.message : String(err))
      );
      return;
    }
    osTriggerRunInFlight = true;
    autoRunVerifyTimer = window.setTimeout(() => {
      autoRunVerifyTimer = null;
      osTriggerRunInFlight = false;
      if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        return;
      }
      if (!hasRunStartedForContext(ctxSnapshot)) {
        const finalTarget = resolveAutoRunButtonTarget();
        const finalSnap = getAutoRunPromptInputSnapshot(finalTarget.runBtn);
        if (
          !(ctxSnapshot && ctxSnapshot.postShortcutClickAttempted) &&
          finalSnap &&
          finalSnap.hasContent &&
          !finalSnap.isAttachmentLoading &&
          finalTarget.runBtn &&
          finalTarget.runHost &&
          isAutoRunButtonSendable(finalTarget.runBtn, finalTarget.runHost, finalTarget.isGemini)
        ) {
          if (ctxSnapshot) ctxSnapshot.postShortcutClickAttempted = true;
          try {
            if (typeof finalTarget.runBtn.click === 'function') {
              finalTarget.runBtn.click();
            }
          } catch (_e) {}
          osTriggerRunInFlight = true;
          autoRunVerifyTimer = window.setTimeout(() => {
            autoRunVerifyTimer = null;
            osTriggerRunInFlight = false;
            if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
              if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
              return;
            }
            if (!hasRunStartedForContext(ctxSnapshot)) {
              rollbackFailedAutoRunCount(ctxSnapshot);
              if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
              reportBridgeError(
                'aiskel 自動Run送信エラー',
                reasonPrefix + '\nDOMショートカット送信後も推論開始を確認できませんでした（手動でRunを押してください）'
              );
            } else if (ctxSnapshot.commandOk) {
              clearErrorPanel();
            }
          }, AUTO_RUN_VERIFY_DELAY_MS);
          return;
        }
        rollbackFailedAutoRunCount(ctxSnapshot);
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        reportBridgeError(
          'aiskel 自動Run送信エラー',
          reasonPrefix + '\nDOMショートカット送信後も推論開始を確認できませんでした（手動でRunを押してください）'
        );
      } else if (ctxSnapshot.commandOk) {
        clearErrorPanel();
      }
    }, AUTO_RUN_VERIFY_DELAY_MS);
  }

  function executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix) {
    if (!isMonitoringActive()) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    if (readiness && hasBlockingAuthOrInitReadiness(readiness)) {
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        reasonPrefix + '\n認証・ページ初期化が完了していないためCtrl+Enter送信を抑止しました: ' + describeReadinessBlockReason(readiness)
      );
      return;
    }
    const isFocusedVisible = document.hasFocus() && document.visibilityState === 'visible';
    if (!hasTriggerRunTransport) {
      if (isFocusedVisible || (ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
        tryAiStudioDomShortcutFallback(ctxSnapshot, reasonPrefix);
        return;
      }
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
      );
      return;
    }
    if (!isFocusedVisible) {
      if (ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit) {
        tryAiStudioDomShortcutFallback(ctxSnapshot, reasonPrefix);
        return;
      }
      rollbackFailedAutoRunCount(ctxSnapshot);
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブのためCtrl+Enterフォールバックを中止しました。');
      return;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
    }
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if ((typeof pendingCopyResponseSubmit === 'undefined' || !pendingCopyResponseSubmit) && typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    const inputElForFocus = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    // OSネイティブキー送信が空振りしないよう入力欄へ事前にフォーカスを当てる
    if (inputElForFocus && typeof inputElForFocus.focus === 'function') {
      try { inputElForFocus.focus({ preventScroll: true }); } catch (_e) { try { inputElForFocus.focus(); } catch (_e2) {} }
    }
    osTriggerRunInFlight = true;
    dispatchTriggerRun(
      {
        tab_title: document.title || '',
        page_focused: document.hasFocus() && document.visibilityState === 'visible',
      },
      (ok, msg) => {
        if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
          osTriggerRunInFlight = false;
          if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
          return;
        }
        const canDomFallbackNow = Boolean(
          !isGeminiAutoRunContext() &&
          !(ctxSnapshot && ctxSnapshot.domShortcutFallbackAttempted) &&
          ((document.hasFocus() && document.visibilityState === 'visible') || (ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit))
        );
        if (!ok) {
          osTriggerRunInFlight = false;
          if (canDomFallbackNow && !isInferring() && !hasRunStartedForContext(ctxSnapshot)) {
            tryAiStudioDomShortcutFallback(ctxSnapshot, reasonPrefix + '\nOS Ctrl+Enterフォールバックも失敗: ' + (msg || '不明なエラー'));
            return;
          }
          rollbackFailedAutoRunCount(ctxSnapshot);
          if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
          reportBridgeError(
            'aiskel 自動Run送信エラー',
            reasonPrefix + '\nOS Ctrl+Enterフォールバックも失敗: ' + (msg || '不明なエラー')
          );
          return;
        }
        if (autoRunVerifyTimer !== null) {
          window.clearTimeout(autoRunVerifyTimer);
        }
        autoRunVerifyTimer = window.setTimeout(() => {
          autoRunVerifyTimer = null;
          osTriggerRunInFlight = false;
          if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
            if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
            return;
          }
          if (!hasRunStartedForContext(ctxSnapshot)) {
            const canDomFallbackAfterVerify = Boolean(
              !isGeminiAutoRunContext() &&
              !(ctxSnapshot && ctxSnapshot.domShortcutFallbackAttempted) &&
              ((document.hasFocus() && document.visibilityState === 'visible') || (ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit))
            );
            if (canDomFallbackAfterVerify) {
              tryAiStudioDomShortcutFallback(ctxSnapshot, reasonPrefix + '\nOS Ctrl+Enter送信後に推論開始を検出できませんでした');
              return;
            }
            rollbackFailedAutoRunCount(ctxSnapshot);
            if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
            reportBridgeError(
              'aiskel 自動Run送信エラー',
              reasonPrefix + '\nOS Ctrl+Enter送信後も推論開始を確認できませんでした（手動でRunを押してください）'
            );
          } else if (ctxSnapshot.commandOk) {
            clearErrorPanel();
          }
        }, AUTO_RUN_VERIFY_DELAY_MS);
      }
    );
  }

  function tryAutoRunSubmitFallback(ctxSnapshot, reasonPrefix) {
    if (isGeminiAutoRunContext()) {
      tryGeminiEnterFallback(ctxSnapshot, reasonPrefix);
      return;
    }
    executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix);
  }

  function tryNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix) {
    tryAutoRunSubmitFallback(ctxSnapshot, reasonPrefix);
  }

  function shouldScheduleAutoRun(responseData, dispatchCtx) {
    if (!responseData || !responseData.pasted || !isMonitoringActive()) {
      return false;
    }
    if (isInferring()) {
      reportBridgeError('aiskel 自動送信スキップ', '推論中状態が残っているため自動送信をスキップしました。');
      return false;
    }
    const serverAllows = Boolean(responseData.auto_run || responseData.auto_run_allowed);
    if (!serverAllows) return false;
    const effectiveEnabled = autoRunUserOverride !== null
      ? autoRunUserOverride
      : Boolean(responseData.auto_run);
    if (!effectiveEnabled) return false;
    if (!(dispatchCtx && dispatchCtx.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        reportBridgeError('aiskel 自動送信スキップ', 'ブラウザタブが非アクティブまたは非表示のため自動送信をスキップしました。');
        return false;
      }
    }
    if (!isAutoRunThreadIntact(dispatchCtx)) {
      reportBridgeError('aiskel 自動送信中止', '画面遷移またはスレッド変化を検知したため自動送信を中止しました。');
      return false;
    }
    if (dispatchCtx && dispatchCtx.resetConsecutiveCounter) {
      consecutiveAutoRuns = 0;
      lastAutoRunCommandKey = '';
    }
    if (
      (lastAutoRunCommandKey && dispatchCtx.commandsKey === lastAutoRunCommandKey) ||
      consecutiveAutoRuns >= MAX_CONSECUTIVE_AUTO_RUNS
    ) {
      autoRunUserOverride = false;
      bindingState = Object.assign({}, bindingState, { autoRunEnabled: false });
      if (bindingUi) bindingUi.render(bindingState);
      reportBridgeError(
        'aiskel 自動送信一時停止',
        '連続自動送信のループ防止のため自動送信を一時停止しました（コマンド: ' + dispatchCtx.commandsKey + '）'
      );
      return false;
    }
    return true;
  }

  function submitAutoRunWithButton(ctxSnapshot, runBtn) {
    const preClickReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    const isGemini = isGeminiAutoRunContext();
    let targetBtn = runBtn;
    if (
      !targetBtn ||
      (
        targetBtn.nodeType === 1 &&
        (targetBtn.isConnected === false || !isAutoRunElementVisible(targetBtn) || (isGemini && isGeminiMicButtonElement(targetBtn)))
      )
    ) {
      const refreshed = resolveAutoRunButtonTarget();
      targetBtn = refreshed.runBtn;
    }
    if (
      targetBtn &&
      targetBtn.nodeType === 1 &&
      !isGemini &&
      targetBtn.matches &&
      !targetBtn.matches('button, [role="button"]')
    ) {
      const innerBtn = typeof findSubmitButtonInRunHost === 'function'
        ? findSubmitButtonInRunHost(targetBtn, null)
        : (targetBtn.querySelector ? targetBtn.querySelector('button[type="submit"], button, [role="button"]') : null);
      if (innerBtn && isAutoRunElementVisible(innerBtn)) {
        targetBtn = innerBtn;
      }
    }
    const runHost = targetBtn && typeof targetBtn.closest === 'function'
      ? (targetBtn.closest('ms-run-button, .composer-send-button') || targetBtn)
      : targetBtn;
    if (preClickReadiness && !isAutoRunReadinessReady(preClickReadiness, targetBtn, runHost, isGemini)) {
      ctxSnapshot.authReadyStableSince = 0;
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        lastAutoRunDiagReason = describeReadinessBlockReason(preClickReadiness);
        pendingAutoRunContext = ctxSnapshot;
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        '認証・初期化完了を確認できなかったため自動送信を中止しました: ' + describeReadinessBlockReason(preClickReadiness)
      );
      return;
    }
    // 再描画で送信ボタンが消失・無効・停止化した直前の誤クリックを防止する
    if (!targetBtn || (targetBtn.nodeType === 1 && !isAutoRunButtonSendable(targetBtn, runHost, isGemini))) {
      if (isInferring() || (targetBtn && runHost && hasAutoRunStopSignal(targetBtn, runHost))) {
        clearAutoRunTimer();
        return;
      }
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        pendingAutoRunContext = ctxSnapshot;
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      recordAutoRunAttemptCount(ctxSnapshot);
      tryAutoRunSubmitFallback(
        ctxSnapshot,
        isGemini ? '送信ボタンがクリック可能になりませんでした' : 'Runボタンがクリック可能になりませんでした'
      );
      return;
    }
    clearAutoRunTimer();
    recordAutoRunAttemptCount(ctxSnapshot);
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if (typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    if (typeof targetBtn.click === 'function') {
      targetBtn.click();
    }
    // click()が無視されるケースを検出しOSネイティブCtrl+Enterへフォールバックする
    autoRunVerifyTimer = window.setTimeout(() => {
      autoRunVerifyTimer = null;
      if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        return;
      }
      if (hasRunStartedForContext(ctxSnapshot)) {
        if (ctxSnapshot.commandOk) clearErrorPanel();
        return;
      }
      const postClickReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
      if (postClickReadiness && hasBlockingAuthOrInitReadiness(postClickReadiness, { allowUnreadyComposer: true })) {
        rollbackFailedAutoRunCount(ctxSnapshot);
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        const errTitle = postClickReadiness.hasAuthError ? 'aiskel 自動Run送信エラー' : 'aiskel 自動Run送信中止';
        const errPrefix = postClickReadiness.hasAuthError
          ? '送信直後に未認証または権限エラーを検出しました: '
          : '送信直後にページ初期化または認証未完了状態を検出しました: ';
        reportBridgeError(errTitle, errPrefix + describeReadinessBlockReason(postClickReadiness));
        return;
      }
      // クリック抜け時にチャット欄へテキストが残存し送信可能なら1回だけ再クリックで救済する
      const retryTarget = resolveAutoRunButtonTarget();
      const retrySnap = getAutoRunPromptInputSnapshot(retryTarget.runBtn);
      if (
        (ctxSnapshot.buttonClickRetryCount || 0) < 1 &&
        retrySnap &&
        retrySnap.hasContent &&
        !retrySnap.isAttachmentLoading &&
        retryTarget.runBtn &&
        retryTarget.runHost &&
        isAutoRunButtonSendable(retryTarget.runBtn, retryTarget.runHost, retryTarget.isGemini)
      ) {
        ctxSnapshot.buttonClickRetryCount = (ctxSnapshot.buttonClickRetryCount || 0) + 1;
        rollbackFailedAutoRunCount(ctxSnapshot);
        submitAutoRunWithButton(ctxSnapshot, retryTarget.runBtn);
        return;
      }
      const failReason = isGeminiAutoRunContext()
        ? '送信ボタンのクリック後に推論開始を検出できませんでした'
        : 'Runボタンのクリック後に推論開始を検出できませんでした';
      tryAutoRunSubmitFallback(ctxSnapshot, failReason);
    }, AUTO_RUN_VERIFY_DELAY_MS);
  }
