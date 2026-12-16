  const CONFIG_INFER_STORAGE_KEY = 'aiskel_config_infer_state_v1';
  const MAX_CONFIG_INFER_APPLY_RETRIES = 2;
  const CONFIG_INFER_STALE_MS = 12 * 60 * 60 * 1000;
  let configInferStartInFlight = false;

  function readRawConfigInferState() {
    try {
      const raw = window.localStorage.getItem(CONFIG_INFER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.active) return null;
      const updatedAt = Number(parsed.updatedAt || 0);
      if (!updatedAt || (Date.now() - updatedAt) > CONFIG_INFER_STALE_MS) {
        window.localStorage.removeItem(CONFIG_INFER_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (_e) {
      return null;
    }
  }

  function saveConfigInferState(state) {
    try {
      window.localStorage.setItem(CONFIG_INFER_STORAGE_KEY, JSON.stringify(state));
    } catch (_e) {}
  }

  function clearConfigInferState() {
    try {
      window.localStorage.removeItem(CONFIG_INFER_STORAGE_KEY);
    } catch (_e) {}
  }

  function getActiveConfigInferStateForCurrentProject() {
    const state = readRawConfigInferState();
    if (!state) return null;
    if (!bindingState || !bindingState.connected || !bindingState.projectRoot) return null;
    if (state.projectRoot !== bindingState.projectRoot) return null;
    return state;
  }

  function isConfigInferActiveForCurrentProject() {
    return Boolean(getActiveConfigInferStateForCurrentProject());
  }

  function getConfigInferSummaryForUi() {
    const state = getActiveConfigInferStateForCurrentProject();
    if (!state) {
      return {
        configInferActive: false,
        configInferTargetFile: '',
      };
    }
    return {
      configInferActive: true,
      configInferTargetFile: String(state.targetFile || 'ai_meta/config.json'),
    };
  }

  function syncConfigInferUiState() {
    const summary = getConfigInferSummaryForUi();
    bindingState = Object.assign({}, bindingState, summary, {
      autoRunEnabled: isAutoRunEffectiveEnabled(),
    });
    if (bindingUi && typeof bindingUi.render === 'function') {
      bindingUi.render(bindingState);
    }
  }

  function startConfigInferMode(done) {
    const finish = (ok, message) => {
      configInferStartInFlight = false;
      if (typeof done === 'function') done(Boolean(ok), message || '');
    };
    if (configInferStartInFlight) {
      if (typeof done === 'function') done(false, '設定推論を開始中です');
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ設定推論を実行できます', true);
      if (typeof done === 'function') done(false, 'VSCodeと紐づけ中のタブでのみ実行できます');
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため設定推論を開始できません', true);
      if (typeof done === 'function') done(false, '自動送信が無効化されています');
      return;
    }
    if (isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードはすでに実行中です', true);
      if (typeof done === 'function') done(false, '設定推論モードはすでに実行中です');
      return;
    }
    if (typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
      showToast('自動整理モードの実行中は設定推論を開始できません', true);
      if (typeof done === 'function') done(false, '自動整理モードの実行中です');
      return;
    }
    const useCurrentTab = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
    if (useCurrentTab) {
      if (!hasBindingTransport || typeof bindingTransport.getConfigPrompt !== 'function') {
        showToast('設定推論プロンプト取得機能が利用できません', true);
        if (typeof done === 'function') done(false, '設定推論プロンプト取得機能が利用できません');
        return;
      }
      configInferStartInFlight = true;
      showToast('aiskel を実行して要約と ai_meta/config.json を準備しています...', false);
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'config_prompt',
            label: 'aiskel 設定推論準備中',
            detail: 'ai_meta/config.json',
          })
        : 0;
      bindingTransport.getConfigPrompt({}, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || (res && res.error) || '設定推論プロンプトの取得に失敗しました';
          reportBridgeError('aiskel 設定推論エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const targetFile = String(data.target_file || 'ai_meta/config.json');
        const nextState = {
          version: 1,
          projectRoot: String(bindingState.projectRoot || ''),
          active: true,
          targetFile,
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveConfigInferState(nextState);
        const prevOverride = autoRunUserOverride;
        autoRunUserOverride = true;
        syncConfigInferUiState();
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel 設定推論を開始します: ' + targetFile, false);
        const started = pasteSplitTextAndAutoRun(
          data.combined_text,
          'CONFIG_INFER_START::' + targetFile + '::' + Date.now(),
          {
            replaceExisting: true,
            isEmptyChat: true,
            resetConsecutiveCounter: true,
            modeLabel: '設定推論',
            abortIf: () => !isConfigInferActiveForCurrentProject(),
            onDone: (ok, message) => {
              if (!ok) {
                autoRunUserOverride = prevOverride;
                clearConfigInferState();
                syncConfigInferUiState();
              }
              finish(ok, message);
            },
          }
        );
        if (!started) {
          autoRunUserOverride = prevOverride;
          clearConfigInferState();
          syncConfigInferUiState();
          finish(false, '貼付タスクの開始に失敗しました');
        }
      });
      return;
    }
    if (!hasHandoffTransport || typeof handoffTransport.createConfigHandoff !== 'function') {
      showToast('新規タブでの設定推論引き継ぎ機能が利用できません', true);
      if (typeof done === 'function') done(false, '新規タブ引き継ぎ機能が利用できません');
      return;
    }
    configInferStartInFlight = true;
    showToast('aiskel を実行して要約と ai_meta/config.json を準備しています...', false);
    const nextState = {
      version: 1,
      projectRoot: String(bindingState.projectRoot || ''),
      active: true,
      targetFile: 'ai_meta/config.json',
      applyRetryCount: 0,
      updatedAt: Date.now(),
    };
    saveConfigInferState(nextState);
    syncConfigInferUiState();
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'config_handoff',
          label: 'aiskel 設定推論引き継ぎ中',
          detail: 'ai_meta/config.json',
        })
      : 0;
    handoffTransport.createConfigHandoff(
      {
        new_chat_url: buildSameAccountNewChatUrl(window.location.href),
      },
      (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          clearConfigInferState();
          syncConfigInferUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok) {
          const errMsg = (data && data.message) || (res && res.error) || '新規タブでの設定推論開始に失敗しました';
          clearConfigInferState();
          syncConfigInferUiState();
          reportBridgeError('aiskel 設定推論エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const saved = readRawConfigInferState();
        if (saved && data.target_file) {
          saved.targetFile = String(data.target_file);
          saved.updatedAt = Date.now();
          saveConfigInferState(saved);
          syncConfigInferUiState();
        }
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel 設定推論 (' + String(data.target_file || 'ai_meta/config.json') + ') を新タブで開始します', false);
        finish(true, '');
      }
    );
  }

  function stopConfigInferMode(done) {
    configInferStartInFlight = false;
    clearConfigInferState();
    clearAutoRunTimer();
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask({ notifyAbort: true });
    }
    syncConfigInferUiState();
    showToast('aiskel 設定推論モードを停止しました', false);
    if (typeof done === 'function') done();
  }

  function handleConfigInferTerminalApplyResult(data) {
    const inferState = getActiveConfigInferStateForCurrentProject();
    if (!inferState || !data) return false;
    const targetFile = String(inferState.targetFile || 'ai_meta/config.json');
    if (!data.apply_attempted) {
      if (data.stop_signal_detected) {
        clearConfigInferState();
        syncConfigInferUiState();
        if (typeof reportBridgeError === 'function') {
          reportBridgeError('aiskel 設定推論停止', '適用対象のパッチが見つからないまま完了合図を受信したため停止しました');
        } else {
          showToast('aiskel 設定推論停止: 適用対象パッチなし', true);
        }
        return true;
      }
      return false;
    }
    if (data.applied) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      const applyMsg = String(data.apply_message || 'aiskel a で設定を更新しました');
      showToast(applyMsg + ' [' + targetFile + ']', false);
      if (data.all_tasks_completed && typeof showTaskCompletionPopup === 'function') {
        showTaskCompletionPopup(data);
      }
      return true;
    }
    const nextRetry = Number(inferState.applyRetryCount || 0) + 1;
    const detail = data.apply_message || '設定ファイルの自動適用に失敗しました';
    const errorReport = String(data.apply_error_report || detail);
    const phaseCmd = data.apply_phase === 'config_policy'
      ? '設定ファイル検証'
      : (data.apply_phase === 'check' ? 'aiskel check' : 'aiskel a');
    if (nextRetry > MAX_CONFIG_INFER_APPLY_RETRIES) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel 設定推論停止 (' + phaseCmd + ' 連続失敗)',
          '対象ファイル: ' + targetFile + '\n' + detail,
          errorReport
        );
      } else {
        showToast('aiskel 設定推論停止: ' + detail, true);
      }
      return true;
    }
    const nextState = Object.assign({}, inferState, {
      applyRetryCount: nextRetry,
      updatedAt: Date.now(),
    });
    saveConfigInferState(nextState);
    syncConfigInferUiState();
    const retryPrompt = [
      '【設定推論モード: ' + phaseCmd + ' エラー修正依頼 (' + nextRetry + '/' + MAX_CONFIG_INFER_APPLY_RETRIES + ')】',
      '対象ファイル: ' + targetFile,
      'エラー内容:',
      errorReport,
      '',
      '上記エラーを解消し、' + targetFile + ' のみを対象としてそのまま aiskel a 適用できる有効なJSONパッチ（aiskel a 準拠形式）を再出力してください。',
    ].join('\n');
    showToast(phaseCmd + ' 失敗 (' + targetFile + '): ' + detail, true);
    showToast(phaseCmd + ' 失敗のため修正依頼を自動送信します (' + nextRetry + '/' + MAX_CONFIG_INFER_APPLY_RETRIES + ')', true);
    const retryStarted = pasteSplitTextAndAutoRun(
      retryPrompt,
      'CONFIG_INFER_RETRY::' + targetFile + '::' + nextRetry + '::' + Date.now(),
      {
        replaceExisting: false,
        isEmptyChat: false,
        resetConsecutiveCounter: true,
        modeLabel: '設定推論',
        abortIf: () => !isConfigInferActiveForCurrentProject(),
        onDone: (ok, msg) => {
          if (!ok) {
            if (!readRawConfigInferState()) {
              syncConfigInferUiState();
              return;
            }
            clearConfigInferState();
            syncConfigInferUiState();
            if (typeof reportBridgeError === 'function') {
              reportBridgeError('aiskel 設定推論停止 (リトライ送信失敗)', msg || detail, errorReport);
            }
          }
        },
      }
    );
    if (!retryStarted) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError('aiskel 設定推論停止 (リトライ送信失敗)', detail, errorReport);
      }
    }
    return true;
  }

  window.addEventListener('storage', (ev) => {
    if (ev && ev.key === CONFIG_INFER_STORAGE_KEY) {
      syncConfigInferUiState();
    }
  });
