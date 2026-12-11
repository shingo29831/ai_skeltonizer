  let pendingTaskOpenInFlight = false;
  const openedTaskHandoffIds = new Set();

  function triggerAutoBind() {
    if (!hasBindingTransport || autoBindInFlight || autoBindSuppressed) return;
    autoBindInFlight = true;
    // 通信中のブロードキャスト先着による二重抑制を防ぐため送信前状態を保持
    const wasBoundBeforeRequest = monitoringBound;
    bindingTransport.bindTab((res) => {
      autoBindInFlight = false;
      const data = (res && res.data) || {};
      // 自動紐づけ通信中にユーザーが明示解除した場合はUserscriptを含め即座にロールバック
      if (autoBindSuppressed && res && res.connected && data.is_current_tab_bound) {
        bindingTransport.unbindTab((unbindRes) => {
          applyBindingResponse(unbindRes, { skipAutoBind: true });
        });
        return;
      }
      applyBindingResponse(res, { skipAutoBind: true });
      if (res && res.connected && data.is_current_tab_bound && !wasBoundBeforeRequest) {
        showToast('このタブを VSCode (' + (data.project_name || 'aiskel') + ') と自動で紐づけました', false);
      }
    }, { autoBind: true });
  }

  function shouldAutoBindOnStatus(connected, data) {
    if (!hasBindingTransport || !connected || !data) return false;
    if (data.bound || autoBindSuppressed || autoBindInFlight) return false;
    if (data.auto_bind_suppressed === true || data.is_tab_active === false) return false;
    if (document.visibilityState !== 'visible') return false;
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) return false;
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      return false;
    }
    let currentHost = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (!currentHost && window.location && window.location.href) {
      try { currentHost = (new URL(window.location.href).hostname || '').toLowerCase(); } catch (_e) {}
    }
    const isGeminiHost = currentHost === 'gemini.google.com';
    if (
      typeof parseThreadLocation === 'function' &&
      (isGeminiHost || (typeof isKnownPromptHost === 'function' && isKnownPromptHost(window.location.href)))
    ) {
      const loc = parseThreadLocation(window.location.href);
      if (!loc || !loc.isPromptRoute) return false;
    }
    return true;
  }

  function applyBindingResponse(res, options) {
    // 先発getStatus応答が後発claim/bind結果を巻き戻すレースコンディションを抑止
    const statusReqSeq = options && typeof options._statusReqSeq === 'number' ? options._statusReqSeq : null;
    if (statusReqSeq !== null) {
      if (statusReqSeq < latestBindingSyncSeq) return;
      latestBindingSyncSeq = statusReqSeq;
    } else {
      latestBindingSyncSeq = ++bindingSyncSeq;
    }
    const prevMonitoring = monitoringBound;
    const prevProjectRoot = (bindingState && bindingState.projectRoot) || '';
    const reachable = Boolean(res && res.reachable);
    const connected = Boolean(res && res.connected);
    const status = (res && res.status) || 0;
    const data = (res && res.data) || {};
    const errorMessage = (res && res.error) ? String(res.error) : '';
    if (!reachable) {
      if (wasBridgeConnected) {
        autoBindSuppressed = false;
      }
      wasBridgeConnected = false;
    } else if (connected) {
      wasBridgeConnected = true;
      if ((data.explicit_unbind && !data.bound) || data.auto_bind_suppressed === true) {
        autoBindSuppressed = true;
      } else if (data.auto_bind_suppressed === false) {
        autoBindSuppressed = false;
      }
      autoRunServerDefault = Boolean(data.auto_run_default);
      autoRunAllowed = Boolean(data.auto_run_allowed);
    } else if (reachable && (status === 401 || status === 403 || status === 404)) {
      autoRunServerDefault = false;
      autoRunAllowed = false;
    }
    bindingState = {
      reachable,
      connected,
      status,
      errorMessage,
      bound: Boolean(connected && data.bound),
      isCurrentTabBound: Boolean(connected && data.is_current_tab_bound),
      projectName: String(data.project_name || ''),
      projectRoot: String(data.project_root || ''),
      commandCwd: String(data.command_cwd || data.project_root || ''),
      boundTabTitle: String(data.tab_title || ''),
      boundTabId: String(data.tab_id || ''),
      currentTabId: String(data.current_tab_id || ''),
      autoRunDefault: autoRunServerDefault,
      autoRunAllowed,
      autoRunEnabled: isAutoRunEffectiveEnabled(),
      twoStageMode: (bindingState && bindingState.twoStageMode) || 'auto',
      twoStageEnabled: data.two_stage_enabled !== false,
      twoStageMinTokens: typeof data.two_stage_min_tokens === 'number' ? data.two_stage_min_tokens : 4000,
      currentMode: (() => {
        const rawMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
          ? data.current_mode.trim().toLowerCase()
          : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
        if (connected && rawMode) return rawMode;
        const storedMode = typeof data.stored_app_mode === 'string' ? data.stored_app_mode.trim().toLowerCase() : '';
        if (storedMode) return storedMode;
        return (bindingState && bindingState.currentMode) || 'coding';
      })(),
      modeLabel: (() => {
        if (typeof data.mode_label === 'string' && data.mode_label.trim()) return data.mode_label.trim();
        const rawMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
          ? data.current_mode.trim().toLowerCase()
          : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
        if (rawMode === 'slide') return 'スライド作成';
        if (rawMode === 'coding') return 'コーディング';
        return (bindingState && bindingState.modeLabel) || 'コーディング';
      })(),
      supportedModes: Array.isArray(data.supported_modes) && data.supported_modes.length
        ? data.supported_modes.slice()
        : ((bindingState && Array.isArray(bindingState.supportedModes) && bindingState.supportedModes.length) ? bindingState.supportedModes.slice() : ['coding', 'slide']),
      allowReorganize: connected
        ? (typeof data.allow_reorganize === 'boolean'
          ? data.allow_reorganize
          : (bindingState && typeof bindingState.allowReorganize === 'boolean' ? bindingState.allowReorganize : null))
        : null,
      patchHandoffMaxTabs: typeof data.patch_handoff_max_tabs === 'number' ? data.patch_handoff_max_tabs : null,
      remainingAutoTabs: typeof data.remaining_auto_tabs === 'number' ? data.remaining_auto_tabs : null,
      isAutoGeneratedTab: Boolean(data.is_auto_generated_tab),
      discoveryTaskActive: Boolean(data.discovery_task_active),
      discoveryTaskIndex: typeof data.discovery_task_index === 'number' ? data.discovery_task_index : 0,
      discoveryTaskTotal: typeof data.discovery_task_total === 'number' ? data.discovery_task_total : 0,
      discoveryTaskTitle: String(data.discovery_task_title || ''),
      discoveryTasks: (data.discovery_tasks && typeof data.discovery_tasks === 'object' && !Array.isArray(data.discovery_tasks))
        ? data.discovery_tasks
        : null,
      discoveryTaskStatus: String(
        data.discovery_task_status ||
        (data.discovery_tasks && (data.discovery_tasks.queue_status || data.discovery_tasks.status)) ||
        ''
      ),
      discoveryTaskStopped: Boolean(
        data.discovery_task_stopped ||
        (data.discovery_tasks && (data.discovery_tasks.queue_status === 'stopped' || data.discovery_tasks.stopped || data.discovery_tasks.stop_reason))
      ),
      discoveryTaskStopReason: String(
        data.discovery_task_stop_reason ||
        (data.discovery_tasks && (data.discovery_tasks.stop_reason || data.discovery_tasks.stopReason)) ||
        ''
      ),
      discoveryTaskCanResume: Boolean(
        data.discovery_task_can_resume ||
        (data.discovery_tasks && data.discovery_tasks.can_resume)
      ),
      discoveryTaskCanForceResume: Boolean(
        data.discovery_task_can_force_resume ||
        (data.discovery_tasks && data.discovery_tasks.can_force_resume)
      ),
      discoveryTaskHasResumable: Boolean(
        data.discovery_task_has_resumable ||
        (data.discovery_tasks && data.discovery_tasks.has_resumable_tasks)
      ),
      recoveryStopped: Boolean(data.recovery_stopped || (data.recovery && data.recovery.stopped)),
      hasLatestIntent: Boolean(
        connected && (
          data.has_latest_intent ||
          (data.latest_intent && typeof data.latest_intent === 'object') ||
          (data.pending_approval && data.pending_approval.intent_summary && typeof data.pending_approval.intent_summary === 'object')
        )
      ),
      latestIntent: connected
        ? (
          (data.latest_intent && typeof data.latest_intent === 'object')
            ? data.latest_intent
            : ((data.pending_approval && data.pending_approval.intent_summary && typeof data.pending_approval.intent_summary === 'object')
              ? data.pending_approval.intent_summary
              : null)
        )
        : (bindingState && bindingState.latestIntent ? bindingState.latestIntent : null),
    };
    if (connected) {
      if (bindingState.latestIntent && typeof updateAiIntentPopup === 'function') {
        updateAiIntentPopup(bindingState.latestIntent, { open: false, preserveScroll: true });
      } else if (
        !bindingState.latestIntent &&
        typeof clearAiIntentPopup === 'function' &&
        typeof isAiIntentPopupOpen === 'function' &&
        !isAiIntentPopupOpen()
      ) {
        clearAiIntentPopup();
      }
    }
    const statusSentAt = options && typeof options._statusSentAt === 'number' ? options._statusSentAt : 0;
    const isStaleExecPoll = Boolean(statusSentAt && typeof lastCommandEndedAt === 'number' && statusSentAt < lastCommandEndedAt);
    if (typeof extractServerCommandExecutionState === 'function' && typeof serverCommandState !== 'undefined') {
      if (!connected || !isStaleExecPoll) {
        serverCommandState = extractServerCommandExecutionState(connected, data);
      }
    }
    if (typeof getAutoSplitSummaryForUi === 'function') {
      bindingState = Object.assign({}, bindingState, getAutoSplitSummaryForUi());
    }
    if (typeof getConfigInferSummaryForUi === 'function') {
      bindingState = Object.assign({}, bindingState, getConfigInferSummaryForUi());
    }
    if (typeof getEffectiveCommandExecutionState === 'function') {
      bindingState = Object.assign({}, bindingState, getEffectiveCommandExecutionState());
    }
    if (bindingUi) {
      bindingUi.render(bindingState);
    }
    if (hasBindingTransport && typeof bindingTransport.notifyState === 'function') {
      bindingTransport.notifyState(bindingState);
    }
    if (typeof syncRunningStatusPolling === 'function') {
      syncRunningStatusPolling();
    }
    if (!hasBindingTransport) {
      return;
    }
    // 推論中の単発通信失敗では維持し、非推論時失敗または連続到達不能時は監視を解除
    if (connected) {
      unreachableStreak = 0;
      monitoringBound = Boolean(data.is_current_tab_bound);
    } else if (reachable && (status === 401 || status === 403 || status === 404)) {
      unreachableStreak = 0;
      monitoringBound = false;
    } else if (reachable) {
      unreachableStreak = 0;
    } else {
      unreachableStreak += 1;
      if ((!wasInferring && !isInferring()) || unreachableStreak >= 2) {
        monitoringBound = false;
      }
    }
    if (
      !isCurrentTabBoundToApp() ||
      !monitoringBound ||
      (connected && bindingState.projectRoot !== cachedSummaryPromptProjectRoot) ||
      (connected && typeof bindingState.allowReorganize === 'boolean' && cachedSummaryPromptAllowReorganize !== null && cachedSummaryPromptAllowReorganize !== bindingState.allowReorganize) ||
      (connected && cachedSummaryPromptAppMode && bindingState.currentMode && cachedSummaryPromptAppMode !== bindingState.currentMode)
    ) {
      cachedSummaryPromptText = '';
      cachedSummaryPromptBaseText = '';
      cachedSummaryPromptProjectRoot = '';
      cachedSummaryPromptTwoStageMode = '';
      cachedSummaryPromptAllowReorganize = null;
      cachedSummaryPromptAppMode = '';
    }
    // 未キャッシュ時の空文字比較による毎ポーリングのパターン消去を防ぐ
    if (!monitoringBound || (connected && prevProjectRoot && bindingState.projectRoot !== prevProjectRoot)) {
      clearActiveSummaryPromptPatternForThread();
    }
    if (!prevMonitoring && monitoringBound) {
      abortCancelledCycle();
      if (typeof runPendingHandoffPasteOnLoad === 'function') {
        runPendingHandoffPasteOnLoad(0);
      }
      if (isInferring()) {
        beginNewInferenceCycle();
      }
    } else if (prevMonitoring && !monitoringBound) {
      if (typeof clearTrackedCommands === 'function') {
        clearTrackedCommands();
      }
      abortCancelledCycle();
      if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
        cancelActivePasteTask({ notifyAbort: true });
      }
      if (typeof clearErrorPanel === 'function') {
        clearErrorPanel();
      }
    }
    if (
      connected &&
      data.is_current_tab_bound &&
      data.pending_task_handoff &&
      data.pending_task_handoff.handoff_id &&
      hasHandoffTransport &&
      typeof handoffTransport.openPendingTaskHandoff === 'function'
    ) {
      const pendingTask = data.pending_task_handoff;
      const pendingHid = String(pendingTask.handoff_id || '');
      if (pendingHid && !pendingTaskOpenInFlight && !openedTaskHandoffIds.has(pendingHid)) {
        pendingTaskOpenInFlight = true;
        openedTaskHandoffIds.add(pendingHid);
        handoffTransport.openPendingTaskHandoff(pendingTask, (openRes) => {
          pendingTaskOpenInFlight = false;
          const openData = (openRes && openRes.data) || {};
          if (openRes && openRes.connected && openData.found) {
            showToast(
              'aiskel 分割タスク (' + (openData.task_index || pendingTask.task_index || '?') + '/' +
              (openData.total_tasks || pendingTask.total_tasks || '?') + ') を新タブで開始します',
              false
            );
          } else if (!openRes || !openRes.reachable || !openRes.connected || openRes.status >= 500) {
            // 未消費エラー（通信失敗・起動直後・409競合等）時は再試行できるよう履歴を解放する
            openedTaskHandoffIds.delete(pendingHid);
          }
        });
      }
    }
    if (!(options && options.skipAutoBind) && shouldAutoBindOnStatus(connected, data)) {
      triggerAutoBind();
    }
  }

  function isCurrentTabBoundToApp() {
    if (!hasBindingTransport) return false;
    return Boolean(bindingState && bindingState.connected && bindingState.isCurrentTabBound);
  }

  function refreshBindingStatus(done, options) {
    if (!hasBindingTransport) {
      if (done) done();
      return;
    }
    const reqSeq = ++bindingSyncSeq;
    const reqOptions = Object.assign({}, options || {}, { _statusReqSeq: reqSeq, _statusSentAt: Date.now() });
    bindingTransport.getStatus((res) => {
      applyBindingResponse(res, reqOptions);
      if (done) done();
    }, options);
  }
