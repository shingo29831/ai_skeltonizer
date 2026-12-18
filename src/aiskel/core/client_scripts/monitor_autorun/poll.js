  function tryClickRunButtonAfterPaste() {
    autoRunTimer = null;
    const ctxSnapshot = pendingAutoRunContext;
    if (!ctxSnapshot || !isMonitoringActive() || isInferring()) {
      clearAutoRunTimer();
      return;
    }
    const deleteBusy = cleanupTurnsInFlight || (typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight());
    if (autoRunCleanupInFlight || (deleteBusy && Date.now() < autoRunDeadline)) {
      autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
      return;
    }
    if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        clearAutoRunTimer();
        reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブになったため自動送信を中止しました。');
        return;
      }
    }
    const isAuthRedirect = typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href);
    if (isAuthRedirect) {
      ctxSnapshot.authReadyStableSince = 0;
      lastAutoRunDiagReason = 'Google認証リダイレクトの完了を待機しています';
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (ctxSnapshot.isNewChatHandoff && Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      reportBridgeError(
        'aiskel 自動送信タイムアウト',
        '自動Runをスキップしました: ' + lastAutoRunDiagReason + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
      );
      return;
    }
    if (!isAutoRunThreadIntact(ctxSnapshot)) {
      clearAutoRunTimer();
      reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    const { runBtn, runHost, isGemini } = resolveAutoRunButtonTarget();
    const snap = getAutoRunPromptInputSnapshot(runBtn);
    const cleanSnapText = snap && typeof snap.text === 'string' ? stripAutoRunInvisibleChars(snap.text) : '';
    const hasStableInput = Boolean(snap && snap.hasContent && (cleanSnapText.length > 0 || (typeof snap.chipCount === 'number' && snap.chipCount > 0)));
    ctxSnapshot.stableContentPolls = hasStableInput ? ((ctxSnapshot.stableContentPolls || 0) + 1) : 0;
    const reflected = isPasteReflectedForContext(ctxSnapshot, snap);
    if (isGemini) {
      const needsSendButtonNudge = !runBtn || !runHost || (
        isAutoRunButtonDisabled(runBtn, runHost) && !hasAutoRunStopSignal(runBtn, runHost)
      );
      if (!needsSendButtonNudge) {
        ctxSnapshot.geminiMissingSendButtonPolls = 0;
      } else if (reflected && !snap.isAttachmentLoading && !hasBlockingAuthOrInitReadiness(readiness)) {
        nudgeGeminiComposerForSendButton(ctxSnapshot);
      }
    } else {
      const needsAiStudioNudge = Boolean(
        !runBtn || !runHost || (isAutoRunButtonDisabled(runBtn, runHost) && !hasAutoRunStopSignal(runBtn, runHost))
      );
      if (!needsAiStudioNudge) {
        ctxSnapshot.aiStudioDisabledRunButtonPolls = 0;
      } else if (
        (reflected || (hasStableInput && ctxSnapshot.responsePasted)) &&
        !snap.isAttachmentLoading &&
        !hasBlockingAuthOrInitReadiness(readiness, { allowUnreadyComposer: true })
      ) {
        nudgeAiStudioComposerForRunButton(ctxSnapshot);
      }
    }
    const readinessReady = isAutoRunReadinessReady(readiness, runBtn, runHost, isGemini);
    if (readiness && !readinessReady) {
      lastAutoRunDiagReason = describeReadinessBlockReason(readiness);
    } else if (!runBtn || !runHost) {
      if (isGemini) {
        lastAutoRunDiagReason = hasVisibleGeminiMicButton()
          ? 'Geminiの送信ボタンの表示を待機しています（音声入力ボタン表示中）'
          : 'Geminiの送信ボタンが見つかりません';
      } else {
        lastAutoRunDiagReason = 'Runボタン(ms-run-button)が見つかりません';
      }
    } else if (snap.isAttachmentLoading) {
      lastAutoRunDiagReason = '添付メディアの処理完了を待機しています';
    } else if (hasAutoRunStopSignal(runBtn, runHost)) {
      lastAutoRunDiagReason = isGemini
        ? '送信ボタンが停止(Stop)状態と判定されました'
        : 'Runボタンが停止(Stop)状態と判定されました';
    } else if (isAutoRunButtonDisabled(runBtn, runHost)) {
      lastAutoRunDiagReason = isGemini
        ? '送信ボタンが無効(disabled)のままです'
        : 'Runボタンが無効(disabled)のままです';
    } else if (!snap.hasContent) {
      lastAutoRunDiagReason = '入力欄に貼り付けられたテキスト・添付チップを検出できません';
    } else if (!reflected) {
      lastAutoRunDiagReason = 'pasteイベントまたは入力内容の変化を確認できません';
    }
    const readyToSend = Boolean(
      readinessReady &&
      runBtn &&
      runHost &&
      isAutoRunButtonSendable(runBtn, runHost, isGemini) &&
      reflected &&
      !snap.isAttachmentLoading
    );
    if (!readyToSend) {
      ctxSnapshot.authReadyStableSince = 0;
    }
    const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
    let stabilitySatisfied = true;
    if (readyToSend) {
      const requiresStableHold = Boolean(
        ctxSnapshot.isNewChatHandoff ||
        ctxSnapshot.requireAuthReadiness ||
        (readiness && readiness.location && readiness.location.isNewChat)
      );
      const requiredStableMs = requiresStableHold ? AUTO_RUN_NEW_TAB_AUTH_STABLE_MS : 0;
      if (requiredStableMs > 0) {
        const now = Date.now();
        if (!ctxSnapshot.authReadyStableSince) {
          ctxSnapshot.authReadyStableSince = now;
          autoRunDeadline = Math.min(hardLimit, Math.max(autoRunDeadline, now + requiredStableMs + AUTO_RUN_POLL_MS));
        }
        const currentLimit = Math.min(autoRunDeadline, hardLimit);
        if ((now - ctxSnapshot.authReadyStableSince) < requiredStableMs) {
          stabilitySatisfied = false;
          if (now < currentLimit) {
            lastAutoRunDiagReason = 'タブの認証・初期化状態の安定化を待機しています';
            autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Math.min(AUTO_RUN_POLL_MS, requiredStableMs));
            return;
          }
          lastAutoRunDiagReason = 'タブの認証・初期化状態の安定化待機がタイムアウトしました';
        }
      }
    }
    if (readyToSend && stabilitySatisfied) {
      const hasCleanupApi = typeof collectDeletableTurnEntries === 'function' && typeof cleanupUnusedChatTurns === 'function';
      const deletableEntries = (!ctxSnapshot.cleanupAttempted && hasCleanupApi)
        ? collectDeletableTurnEntries({ skipWhileInferring: true })
        : [];
      const canRunCleanupNow = (
        !ctxSnapshot.cleanupAttempted &&
        deletableEntries.length > 0 &&
        !cleanupTurnsInFlight &&
        !(typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight()) &&
        !(typeof hasOpenCdkDialog === 'function' && hasOpenCdkDialog())
      );
      if (!canRunCleanupNow) {
        submitAutoRunWithButton(ctxSnapshot, runBtn);
        return;
      }
      ctxSnapshot.cleanupAttempted = true;
      autoRunCleanupInFlight = true;
      const expectedThreadKey = typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '';
      const activeEl = document.activeElement;
      const promptInput = typeof findAutoRunPromptInputElement === 'function'
        ? findAutoRunPromptInputElement()
        : (typeof findPromptInputElement === 'function' ? findPromptInputElement() : null);
      const hadComposerFocus = Boolean(
        promptInput && activeEl && (activeEl === promptInput || promptInput.contains(activeEl))
      );
      cleanupUnusedChatTurns({ skipWhileInferring: true, expectedThreadKey })
        .then((res) => {
          autoRunCleanupInFlight = false;
          if (pendingAutoRunContext !== ctxSnapshot) {
            return;
          }
          if (!isMonitoringActive() || isInferring() || userCancelledRun) {
            clearAutoRunTimer();
            return;
          }
          if (res && res.reason === 'thread_changed') {
            clearAutoRunTimer();
            reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
            return;
          }
          if (res && res.reason === 'inferring') {
            clearAutoRunTimer();
            return;
          }
          if (res && res.deletedCount > 0) {
            if (typeof scrollChatToBottom === 'function') {
              scrollChatToBottom();
            }
            if (hadComposerFocus) {
              const curInput = (promptInput && promptInput.isConnected)
                ? promptInput
                : (typeof findAutoRunPromptInputElement === 'function'
                  ? findAutoRunPromptInputElement()
                  : (typeof findPromptInputElement === 'function' ? findPromptInputElement() : null));
              if (curInput && typeof curInput.focus === 'function') {
                try { curInput.focus(); } catch (_e) {}
              }
            }
            if (typeof isThreadUrlCompatibleForSnapshot === 'function' && !isThreadUrlCompatibleForSnapshot(ctxSnapshot, true)) {
              clearAutoRunTimer();
              reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
              return;
            }
            // 削除でターン数とモデルターン参照が変化するためスナップショットを再同期する
            const refreshedTurn = getTurnContext();
            ctxSnapshot.modelTurnRefs = refreshedTurn.modelTurns.slice();
            ctxSnapshot.modelTurnSigs = refreshedTurn.modelTurns.map((turn) => buildModelTurnsContentSignature([turn]));
            ctxSnapshot.modelContentSig = buildModelContentSignature(refreshedTurn);
            ctxSnapshot.userTurnCountBefore = refreshedTurn.userTurnCount;
            ctxSnapshot.allowEmptyModelTurnsAfterCleanup = refreshedTurn.modelTurns.length === 0;
            autoRunDeadline = Math.max(autoRunDeadline, Date.now() + 1500);
            ctxSnapshot.hardDeadline = Math.max(ctxSnapshot.hardDeadline || 0, autoRunDeadline);
          }
          if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
            if (!document.hasFocus() || document.visibilityState !== 'visible') {
              clearAutoRunTimer();
              reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブになったため自動送信を中止しました。');
              return;
            }
          }
          if (!isAutoRunThreadIntact(ctxSnapshot)) {
            clearAutoRunTimer();
            reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
            return;
          }
          const nextReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
          const nextTarget = resolveAutoRunButtonTarget();
          const nextRunBtn = nextTarget.runBtn;
          const nextRunHost = nextTarget.runHost;
          const nextSnap = getAutoRunPromptInputSnapshot(nextRunBtn);
          const nextReflected = isPasteReflectedForContext(ctxSnapshot, nextSnap);
          const nextReadinessReady = isAutoRunReadinessReady(nextReadiness, nextRunBtn, nextRunHost, nextTarget.isGemini);
          if (nextReadinessReady && nextRunBtn && nextRunHost && isAutoRunButtonSendable(nextRunBtn, nextRunHost, nextTarget.isGemini) && nextReflected && !nextSnap.isAttachmentLoading) {
            submitAutoRunWithButton(ctxSnapshot, nextRunBtn);
            return;
          }
          if (nextReadiness && !nextReadinessReady) {
            ctxSnapshot.authReadyStableSince = 0;
            lastAutoRunDiagReason = describeReadinessBlockReason(nextReadiness);
          }
          const nextLimit = Math.min(autoRunDeadline, ctxSnapshot.hardDeadline || hardLimit);
          autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Date.now() < nextLimit ? AUTO_RUN_POLL_MS : 0);
        })
        .catch(() => {
          autoRunCleanupInFlight = false;
          if (pendingAutoRunContext !== ctxSnapshot) {
            return;
          }
          if (!isMonitoringActive() || isInferring() || userCancelledRun) {
            clearAutoRunTimer();
            return;
          }
          const nextReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
          const nextTarget = resolveAutoRunButtonTarget();
          const nextRunBtn = nextTarget.runBtn;
          const nextRunHost = nextTarget.runHost;
          const nextSnap = getAutoRunPromptInputSnapshot(nextRunBtn);
          const nextReflected = isPasteReflectedForContext(ctxSnapshot, nextSnap);
          const nextReadinessReady = isAutoRunReadinessReady(nextReadiness, nextRunBtn, nextRunHost, nextTarget.isGemini);
          if (nextReadinessReady && nextRunBtn && nextRunHost && isAutoRunButtonSendable(nextRunBtn, nextRunHost, nextTarget.isGemini) && nextReflected && !nextSnap.isAttachmentLoading) {
            submitAutoRunWithButton(ctxSnapshot, nextRunBtn);
            return;
          }
          if (nextReadiness && !nextReadinessReady) {
            ctxSnapshot.authReadyStableSince = 0;
            lastAutoRunDiagReason = describeReadinessBlockReason(nextReadiness);
          }
          const nextLimit = Math.min(autoRunDeadline, hardLimit);
          autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Date.now() < nextLimit ? AUTO_RUN_POLL_MS : 0);
        });
      return;
    }
    if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
      autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
    } else {
      if (!isMonitoringActive()) {
        clearAutoRunTimer();
        return;
      }
      const diag = lastAutoRunDiagReason || '貼り付け反映待ちがタイムアウトしました';
      const hasStopSignal = Boolean(runBtn && runHost && hasAutoRunStopSignal(runBtn, runHost));
      const cleanBeforeText = stripAutoRunInvisibleChars(ctxSnapshot.inputTextBefore);
      const hasUpdatedTextInput = Boolean(hasStableInput && cleanSnapText && cleanSnapText !== cleanBeforeText);
      const hasConfirmedInput = Boolean(
        reflected ||
        (hasStableInput && (ctxSnapshot.responsePasted || hasUpdatedTextInput || (typeof hasAiskelContextOutputInText === 'function' && hasAiskelContextOutputInText(cleanSnapText))))
      );
      const allowFallback = Boolean(
        hasConfirmedInput &&
        !snap.isAttachmentLoading &&
        !hasStopSignal &&
        !hasBlockingAuthOrInitReadiness(readiness, { allowUnreadyComposer: hasStableInput })
      );
      clearAutoRunTimer();
      // 認証・初期化未完了、停止表示中および添付処理未完了のタイムアウト時は強行送信を抑止
      if (allowFallback) {
        recordAutoRunAttemptCount(ctxSnapshot);
        tryAutoRunSubmitFallback(ctxSnapshot, diag);
      } else {
        reportBridgeError(
          'aiskel 自動送信タイムアウト',
          '自動Runをスキップしました: ' + diag + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
        );
      }
    }
  }

  function scheduleAutoRunAfterPaste(dispatchCtx) {
    if (typeof cancelScheduledTurnCleanup === 'function') {
      cancelScheduledTurnCleanup();
    }
    clearAutoRunTimer();
    if (!isMonitoringActive() || isInferring()) return;
    const baseTimeout = typeof AUTO_RUN_TIMEOUT_MS === 'number' ? AUTO_RUN_TIMEOUT_MS : 10000;
    const requiresAuthWait = Boolean(
      dispatchCtx && (
        dispatchCtx.isNewChatHandoff ||
        dispatchCtx.requireAuthReadiness ||
        (typeof isNewChatUrl === 'function' && isNewChatUrl(window.location.href))
      )
    );
    const effectiveTimeout = requiresAuthWait ? Math.max(baseTimeout, AUTO_RUN_NEW_TAB_AUTH_TIMEOUT_MS) : baseTimeout;
    const stableHoldMs = requiresAuthWait ? AUTO_RUN_NEW_TAB_AUTH_STABLE_MS : 0;
    if (dispatchCtx) {
      dispatchCtx.authReadyStableSince = 0;
      dispatchCtx.geminiMissingSendButtonPolls = 0;
      dispatchCtx.geminiSendButtonNudgeCount = 0;
      dispatchCtx.geminiSendButtonNudged = false;
      dispatchCtx.aiStudioDisabledRunButtonPolls = 0;
      dispatchCtx.aiStudioRunButtonNudgeCount = 0;
      dispatchCtx.stableContentPolls = 0;
      dispatchCtx.buttonClickRetryCount = 0;
      dispatchCtx.domShortcutFallbackAttempted = false;
      dispatchCtx.postShortcutClickAttempted = false;
      dispatchCtx.autoRunCounted = false;
      dispatchCtx.hardDeadline = Date.now() + effectiveTimeout + stableHoldMs + 1000;
    }
    pendingAutoRunContext = dispatchCtx;
    autoRunDeadline = Date.now() + effectiveTimeout;
    autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_INITIAL_DELAY_MS);
  }
