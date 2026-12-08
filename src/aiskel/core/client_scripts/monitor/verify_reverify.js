  function isOperationBusyForReverify() {
    return (
      autoRunTimer !== null ||
      autoRunVerifyTimer !== null ||
      autoRunCleanupInFlight ||
      cleanupTurnsInFlight ||
      (typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight()) ||
      (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
      osTriggerRunInFlight ||
      runPromptAppendInFlight ||
      pendingSubmitCtx !== null ||
      (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
      (typeof autoSplitStartInFlight !== 'undefined' && autoSplitStartInFlight) ||
      (typeof autoSplitAdvanceInFlight !== 'undefined' && autoSplitAdvanceInFlight) ||
      (typeof configInferStartInFlight !== 'undefined' && configInferStartInFlight) ||
      inFlightKeys.size > 0
    );
  }

  function reverifyLatestResponse(optionsOrDone, maybeDone) {
    const done = typeof optionsOrDone === 'function'
      ? optionsOrDone
      : (typeof maybeDone === 'function' ? maybeDone : null);
    let settled = false;
    let safetyTimer = null;
    let ownsFlightLock = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      // 後続の重複拒否で先行ロックを解除しないよう所有権者のみ解放する
      if (ownsFlightLock) {
        reverifyInFlight = false;
        ownsFlightLock = false;
      }
      if (done) {
        try {
          done(result);
        } catch (_e) {}
      }
    };
    if (!isMonitoringActive()) {
      const msg = 'このタブはVSCodeと紐づけられていません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'not_bound', reason: 'not_bound', message: msg });
      return false;
    }
    const startUrl = window.location.href;
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(startUrl)) {
      const msg = '認証リダイレクト完了後に再検証を実行してください';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'not_found', reason: 'auth_redirect', message: msg });
      return false;
    }
    if (
      typeof isKnownPromptHost === 'function' &&
      typeof parseThreadLocation === 'function' &&
      isKnownPromptHost(startUrl)
    ) {
      const startLoc = parseThreadLocation(startUrl);
      if (!startLoc || !startLoc.isPromptRoute) {
        const msg = 'プロンプト画面以外では再検証を実行できません';
        showToast('aiskel 再検証: ' + msg, true);
        finish({ ok: false, status: 'not_found', reason: 'invalid_route', message: msg });
        return false;
      }
    }
    if (reverifyInFlight) {
      const msg = '再検証を実行中です';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'reverify_in_flight', message: msg });
      return false;
    }
    if (isInferring()) {
      const msg = 'AIの推論が完了するまで再検証を実行できません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'inferring', reason: 'inferring', message: msg });
      return false;
    }
    if (isOperationBusyForReverify()) {
      const msg = '別の送信・通信処理が進行中のため再検証を待機してください';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'operation_in_flight', message: msg });
      return false;
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      const msg = '新規タブ引き継ぎ処理中のため再検証できません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'handoff_active', message: msg });
      return false;
    }
    reverifyInFlight = true;
    ownsFlightLock = true;
    safetyTimer = window.setTimeout(() => {
      safetyTimer = null;
      const msg = '再検証の応答がタイムアウトしました';
      showToast('aiskel 再検証: ' + msg, true);
      finish({
        ok: false,
        status: 'error',
        reason: 'timeout',
        message: msg,
      });
    }, REVERIFY_TIMEOUT_MS);
    const runVerification = () => {
      try {
        if (!isMonitoringActive()) {
          const msg = 'このタブはVSCodeと紐づけられていません';
          showToast('aiskel 再検証: ' + msg, true);
          finish({
            ok: false,
            status: 'not_bound',
            reason: 'not_bound',
            message: msg,
          });
          return;
        }
        const currentUrl = window.location.href;
        const invalidRouteNow = (
          (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(currentUrl)) ||
          (typeof isKnownPromptHost === 'function' &&
            typeof parseThreadLocation === 'function' &&
            isKnownPromptHost(currentUrl) &&
            (() => {
              const loc = parseThreadLocation(currentUrl);
              return !loc || !loc.isPromptRoute;
            })())
        );
        const threadCompatibleNow = typeof isThreadLocationCompatible === 'function'
          ? isThreadLocationCompatible(startUrl, currentUrl)
          : currentUrl === startUrl;
        if (invalidRouteNow || !threadCompatibleNow) {
          const msg = 'スレッドまたは画面が切り替わったため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'aborted', reason: 'thread_changed', message: msg });
          return;
        }
        if (isInferring()) {
          const msg = 'AIの推論が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'inferring', reason: 'inferring', message: msg });
          return;
        }
        if (isOperationBusyForReverify()) {
          const msg = '別の送信・通信処理が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'busy', reason: 'operation_in_flight', message: msg });
          return;
        }
        if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
          const msg = '新規タブ引き継ぎ処理が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'busy', reason: 'handoff_active', message: msg });
          return;
        }
        const ctx = getTurnContext();
        const currentSig = buildModelSignature(ctx);
        if (!ctx.modelTurns.length || !currentSig) {
          const msg = '検証対象のAI応答が画面上に見つかりません';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'not_found', reason: 'no_model_turn', message: msg });
          return;
        }
        // 検証対象が確定してから待機状態や既実行キーによるスキップを解除する
        abortCancelledCycle();
        manualActionEpoch += 1;
        runSeq += 1;
        currentRunSeq = runSeq;
        consecutiveAutoRuns = 0;
        lastAutoRunCommandKey = '';
        if (typeof resetAutoApplyErrorRetries === 'function') {
          resetAutoApplyErrorRetries();
        }
        executeResponseVerification(ctx, currentSig, currentRunSeq, {
          forceReverify: true,
          expectedUrl: startUrl,
          onComplete: (res) => finish(res),
        });
      } catch (err) {
        const errMsg = err && err.message ? String(err.message) : '再検証中に予期しないエラーが発生しました';
        showToast('aiskel 再検証エラー: ' + errMsg, true);
        finish({ ok: false, status: 'error', reason: 'exception', message: errMsg });
      }
    };
    const scrolled = typeof scrollChatToBottom === 'function' ? scrollChatToBottom() : false;
    if (scrolled) {
      // 仮想スクロール最下部移動後のDOM描画確定を待ってから応答を抽出する
      window.setTimeout(runVerification, REVERIFY_SCROLL_SETTLE_MS);
    } else {
      runVerification();
    }
    return true;
  }
