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

  function getDiscoveryTaskResumeState() {
    const dt = (bindingState && bindingState.discoveryTasks && typeof bindingState.discoveryTasks === 'object')
      ? bindingState.discoveryTasks
      : null;
    const executionActive = Boolean(
      (dt && dt.execution_active) ||
      (bindingState && bindingState.discoveryTaskActive)
    );
    const canResume = Boolean(
      (dt && dt.can_resume) ||
      (bindingState && bindingState.discoveryTaskCanResume)
    );
    const canForceResume = Boolean(
      (dt && dt.can_force_resume) ||
      (bindingState && bindingState.discoveryTaskCanForceResume)
    );
    const hasResumableTasks = Boolean(
      (dt && dt.has_resumable_tasks) ||
      (bindingState && bindingState.discoveryTaskHasResumable)
    );
    const totalTasks = Number(
      (dt && dt.total_tasks) ||
      (bindingState && bindingState.discoveryTaskTotal) ||
      0
    );
    return {
      executionActive,
      canResume,
      canForceResume,
      hasResumableTasks,
      totalTasks,
      shouldAttemptResume: Boolean(
        canResume || canForceResume || hasResumableTasks || executionActive || totalTasks > 0
      ),
    };
  }

  function requestDiscoveryTaskResume(resumeOpts, onDone) {
    const opts = resumeOpts || {};
    const finishResume = typeof onDone === 'function' ? onDone : () => {};
    if (!hasHandoffTransport || typeof handoffTransport.resumeTasks !== 'function') {
      finishResume({
        ok: false,
        status: 'not_resumed',
        action: 'task_resume',
        hasQueue: false,
        data: {},
        message: 'タスク継続機能が利用できません',
      });
      return;
    }
    const siteMeta = resolveReverifySiteMetadata(opts);
    const payload = {
      force: true,
      reverify: true,
    };
    if (siteMeta.source_site) payload.source_site = siteMeta.source_site;
    if (siteMeta.source_url) payload.source_url = siteMeta.source_url;
    if (siteMeta.tab_url) payload.tab_url = siteMeta.tab_url;
    if (siteMeta.new_chat_url) payload.new_chat_url = siteMeta.new_chat_url;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({ kind: 'resume_tasks', label: 'タスク継続処理中', detail: '' })
      : 0;
    try {
      handoffTransport.resumeTasks(payload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') {
          endTrackedCommand(trackId);
        }
        const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
        const connected = Boolean(res && res.connected);
        if (connected && data.ok && data.resumed) {
          const msg = String(data.message || '残タスクの継続を開始しました');
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          if (typeof showToast === 'function') showToast('aiskel タスク継続: ' + msg, false);
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          finishResume({
            ok: true,
            status: 'resumed',
            action: 'task_resume',
            resumed: true,
            data,
            message: msg,
          });
          return;
        }
        if (connected && data.ok && data.all_tasks_completed) {
          const msg = String(data.message || 'すべてのタスクが完了しています');
          if (typeof showToast === 'function') showToast('aiskel タスク継続: ' + msg, false);
          if (typeof showTaskCompletionPopup === 'function') {
            showTaskCompletionPopup(data);
          }
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          finishResume({
            ok: true,
            status: 'completed',
            action: 'task_resume',
            allTasksCompleted: true,
            data,
            message: msg,
          });
          return;
        }
        finishResume({
          ok: false,
          status: data.has_queue === false ? 'no_queue' : 'not_resumed',
          action: 'task_resume',
          hasQueue: Boolean(data.has_queue),
          data,
          message: String(data.message || (res && res.error) || ''),
        });
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') {
        endTrackedCommand(trackId);
      }
      finishResume({
        ok: false,
        status: 'not_resumed',
        action: 'task_resume',
        hasQueue: false,
        data: {},
        message: err && err.message ? String(err.message) : 'タスク継続リクエストに失敗しました',
      });
    }
  }

  function reverifyLatestResponse(optionsOrDone, maybeDone) {
    const opts = (optionsOrDone && typeof optionsOrDone === 'object') ? optionsOrDone : {};
    const done = typeof optionsOrDone === 'function'
      ? optionsOrDone
      : (typeof maybeDone === 'function'
        ? maybeDone
        : (typeof opts.onComplete === 'function' ? opts.onComplete : null));
    const allowTaskResume = opts.continueTasks !== false && opts.resumeTasks !== false;
    const forceTaskResume = Boolean(opts.forceTaskResume || opts.force || opts.continueTasks);
    const taskResumeState = getDiscoveryTaskResumeState();
    // 強制タスク継続指定または停滞再開可能時は引き継ぎ中ロックをバイパスする
    const canBypassHandoffLock = Boolean(
      allowTaskResume && (forceTaskResume || taskResumeState.canForceResume)
    );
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
    if (!canBypassHandoffLock && typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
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
        if (!canBypassHandoffLock && typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
          const msg = '新規タブ引き継ぎ処理が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'busy', reason: 'handoff_active', message: msg });
          return;
        }
        const ctx = getTurnContext();
        const currentSig = buildModelSignature(ctx);
        const currentTaskState = getDiscoveryTaskResumeState();
        const shouldTryTaskResume = Boolean(
          allowTaskResume && (forceTaskResume || currentTaskState.shouldAttemptResume)
        );
        if (!ctx.modelTurns.length || !currentSig) {
          if (shouldTryTaskResume) {
            requestDiscoveryTaskResume(
              {
                newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl : opts.new_chat_url,
                sourceUrl: currentUrl || startUrl,
                tabUrl: currentUrl || startUrl,
                sourceSite: opts.sourceSite || opts.source_site,
              },
              (resumeRes) => {
              if (resumeRes && (resumeRes.ok || resumeRes.resumed || resumeRes.allTasksCompleted)) {
                finish(resumeRes);
                return;
              }
              const msg = '検証対象のAI応答が画面上に見つかりません';
              showToast('aiskel 再検証: ' + msg, true);
              finish({ ok: false, status: 'not_found', reason: 'no_model_turn', message: msg });
            });
            return;
          }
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
        const explicitOpenNewTab = typeof opts.openNewTab === 'boolean'
          ? opts.openNewTab
          : (typeof opts.patchHandoffOpenNewTab === 'boolean'
            ? opts.patchHandoffOpenNewTab
            : (typeof opts.open_new_tab === 'boolean' ? opts.open_new_tab : undefined));
        executeResponseVerification(ctx, currentSig, currentRunSeq, {
          forceReverify: true,
          expectedUrl: startUrl,
          sourceSite: opts.sourceSite || opts.source_site,
          newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl.trim() : opts.new_chat_url,
          openNewTab: explicitOpenNewTab,
          onComplete: (res) => {
            const resData = (res && res.data && typeof res.data === 'object') ? res.data : null;
            const handledAction = Boolean(
              res &&
              res.ok &&
              (res.status === 'dispatched' ||
                res.status === 'resumed' ||
                res.action === 'patch_handoff' ||
                res.action === 'discovery_handoff' ||
                res.action === 'task_resume' ||
                Boolean(resData && (resData.next_task_handoff || resData.all_tasks_completed || resData.applied)))
            );
            const fallbackEligible = Boolean(
              shouldTryTaskResume &&
              !handledAction &&
              (!res ||
                res.status === 'not_found' ||
                res.status === 'skipped' ||
                res.status === 'completed' ||
                res.reason === 'no_actionable_target')
            );
            if (fallbackEligible) {
              requestDiscoveryTaskResume(
                {
                  newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl : opts.new_chat_url,
                  sourceUrl: currentUrl || startUrl,
                  tabUrl: currentUrl || startUrl,
                  sourceSite: opts.sourceSite || opts.source_site,
                },
                (resumeRes) => {
                if (resumeRes && (resumeRes.ok || resumeRes.resumed || resumeRes.allTasksCompleted)) {
                  finish(resumeRes);
                  return;
                }
                finish(res);
              });
              return;
            }
            finish(res);
          },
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
