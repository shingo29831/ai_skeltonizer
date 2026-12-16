  function handleAutoSplitTerminalApplyResult(data) {
    const splitState = getActiveAutoSplitStateForCurrentProject();
    if (!splitState || !data) return false;
    const isOrganize = isOrganizeModeState(splitState);
    const isOrganizeFiles = isOrganize && splitState.organizeTargetKind === 'files';
    const modeLabel = isOrganizeFiles ? '自動整理' : (isOrganize ? '階層整理' : '自動分割');
    const targetPrefix = (isOrganize && !isOrganizeFiles) ? '対象ディレクトリ: ' : '対象ファイル: ';
    if (!data.apply_attempted) {
      // 自動整理モードでは変更不要の完了合図を1件完了として次対象へ進行させる
      if (isOrganize && (data.continue_auto_organize || data.action === 'organize_task_completed' || data.stop_signal_detected)) {
        if (autoSplitAdvanceInFlight) return true;
        const curTarget = splitState.files[splitState.currentIndex] || { rel_path: '' };
        const baseMsg = String(data.message || (data.task_skipped ? 'スキップして次へ進みます' : '変更不要のため完了として次へ進みます'));
        const notice = curTarget.rel_path ? (baseMsg + ' [' + curTarget.rel_path + ']') : baseMsg;
        if (typeof resetAutoApplyErrorRetries === 'function') resetAutoApplyErrorRetries();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast(notice, false);
        if (typeof advanceOrganizeAfterApply === 'function') {
          advanceOrganizeAfterApply(splitState, notice, false, { markCurrentDirCompleted: true });
          return true;
        }
        clearAutoSplitState();
        syncAutoSplitUiState();
        return true;
      }
      if (data.stop_signal_detected) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止', '適用対象のパッチが見つからないまま完了合図を受信したため停止しました');
        return true;
      }
      return false;
    }
    if (autoSplitAdvanceInFlight) return true;
    const curFile = splitState.files[splitState.currentIndex] || { rel_path: '' };
    if (data.applied) {
      const applyMsgBase = String(data.apply_message || 'aiskel a でパッチを適用しました');
      const applyNotice = curFile.rel_path ? (applyMsgBase + ' [' + curFile.rel_path + ']') : applyMsgBase;
      const applyHasWarn = Boolean(data.apply_test_failed);
      showToast(applyNotice, applyHasWarn);
      if (isOrganize && typeof advanceOrganizeAfterApply === 'function') {
        advanceOrganizeAfterApply(splitState, applyNotice, applyHasWarn);
        return true;
      }
      const nextIndex = splitState.currentIndex + 1;
      if (nextIndex >= splitState.files.length) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 自動分割: 全 ' + splitState.files.length + ' 件の分割・適用が完了しました！', false);
        if (data.all_tasks_completed && typeof showTaskCompletionPopup === 'function') {
          showTaskCompletionPopup(data);
        }
        return true;
      }
      autoSplitAdvanceInFlight = true;
      const nextAllowReorg = resolveCurrentAllowReorganize(splitState);
      const nextState = Object.assign({}, splitState, {
        currentIndex: nextIndex,
        allowReorganize: typeof nextAllowReorg === 'boolean' ? nextAllowReorg : splitState.allowReorganize,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      try {
        dispatchCurrentSplitFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: applyNotice,
            prevApplyIsError: applyHasWarn,
          },
          () => {
            autoSplitAdvanceInFlight = false;
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次対象の引き継ぎ開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
      }
      return true;
    }
    const nextRetry = Number(splitState.applyRetryCount || 0) + 1;
    const detail = data.apply_message || 'パッチの自動適用に失敗しました';
    const errorReport = String(data.apply_error_report || detail);
    const phaseCmd = data.apply_phase === 'organize_policy'
      ? '階層整理ポリシー検証'
      : (data.apply_phase === 'check' ? 'aiskel check' : 'aiskel a');
    if (nextRetry > MAX_AUTO_SPLIT_APPLY_RETRIES) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel ' + modeLabel + '停止 (' + phaseCmd + ' 連続失敗)',
          targetPrefix + curFile.rel_path + '\n' + detail,
          errorReport
        );
      } else {
        showToast('aiskel ' + modeLabel + '停止: ' + detail, true);
      }
      return true;
    }
    const currentAllowReorg = resolveCurrentAllowReorganize(splitState);
    if (isOrganize && !splitState.organizeOptions && currentAllowReorg === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel 階層整理停止 (許可設定 OFF)',
          (curFile.rel_path ? '対象ディレクトリ: ' + curFile.rel_path + '\n' : '') + detail,
          errorReport
        );
      } else {
        showToast('aiskel 階層整理停止: 階層構造・ファイル名変更の許可が OFF です', true);
      }
      return true;
    }
    const nextState = Object.assign({}, splitState, {
      allowReorganize: typeof currentAllowReorg === 'boolean' ? currentAllowReorg : splitState.allowReorganize,
      applyRetryCount: nextRetry,
      updatedAt: Date.now(),
    });
    saveAutoSplitState(nextState);
    syncAutoSplitUiState();
    const orgOpts = isOrganize && splitState.organizeOptions && typeof splitState.organizeOptions === 'object' ? splitState.organizeOptions : null;
    const orgPolicyLines = [];
    if (isOrganize && orgOpts) {
      if (orgOpts.allow_rename === false) orgPolicyLines.push('ファイル名変更（basename変更）は禁止です。');
      if (orgOpts.allow_move === false) orgPolicyLines.push('別ディレクトリへのファイル移動は禁止です。');
      if (orgOpts.allow_split === false) orgPolicyLines.push('不要なファイル分割は行わないでください。');
    }
    const policyLine = isOrganize
      ? (orgOpts
        ? (orgPolicyLines.length ? '制約: ' + orgPolicyLines.join('') : '')
        : (!splitState.allowRename ? '制約: ファイル名変更は不許可です。各ファイルのbasenameは変更せずディレクトリ移動のみを行ってください。' : ''))
      : (currentAllowReorg === false
        ? '制約: 階層移動・ファイル名変更は禁止（RESTRICTED）です。既存ファイルの移動・リネームは行わず、既存構造内で分割を完結させてください。'
        : (splitState.allowReorganize === false && currentAllowReorg === true
          ? '制約更新: 階層移動・ファイル名変更は許可（ALLOWED）に変更されました。必要に応じて責務別サブパッケージ化・移動・リネームを行って構いません。'
          : ''));
    const retryPrompt = [
      '【' + modeLabel + 'モード: ' + phaseCmd + ' エラー修正依頼 (' + nextRetry + '/' + MAX_AUTO_SPLIT_APPLY_RETRIES + ')】',
      targetPrefix + curFile.rel_path,
      policyLine,
      'エラー内容:',
      errorReport,
      '',
      '上記エラーを解消し、未適用の現行コードベースに対して単体でそのまま aiskel a 適用できる完全版パッチ（aiskel a 準拠形式）を再出力してください。',
      '調査が必要な場合は aiskel c -d ...（1行ワンライナー）で該当ファイルを取得してください。',
    ].filter(Boolean).join('\n');
    const fileTag = curFile.rel_path ? (' (' + curFile.rel_path + ')') : '';
    showToast(phaseCmd + ' 失敗' + fileTag + ': ' + detail, true);
    showToast(phaseCmd + ' 失敗のため修正依頼を自動送信します (' + nextRetry + '/' + MAX_AUTO_SPLIT_APPLY_RETRIES + ')', true);
    autoSplitAdvanceInFlight = true;
    const isRetryStateCurrent = () => {
      const raw = readRawAutoSplitState();
      return Boolean(raw && raw.updatedAt === nextState.updatedAt && raw.projectRoot === nextState.projectRoot);
    };
    let retryStarted = false;
    try {
      retryStarted = pasteSplitTextAndAutoRun(
        retryPrompt,
        'SPLIT_RETRY::' + curFile.rel_path + '::' + nextRetry + '::' + Date.now(),
        {
          modeLabel,
          replaceExisting: false,
          isEmptyChat: false,
          resetConsecutiveCounter: true,
          abortIf: () => !isAutoSplitActiveForCurrentProject(),
          onDone: (ok, msg) => {
            autoSplitAdvanceInFlight = false;
            if (!ok) {
              if (!isRetryStateCurrent()) {
                syncAutoSplitUiState();
                return;
              }
              clearAutoSplitState();
              syncAutoSplitUiState();
              notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ送信失敗)', msg || detail, errorReport);
            }
          },
        }
      );
    } catch (err) {
      autoSplitAdvanceInFlight = false;
      const errMsg = (err && err.message) ? String(err.message) : detail;
      if (isRetryStateCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ送信エラー)', errMsg, errorReport);
      }
      return true;
    }
    if (!retryStarted) {
      autoSplitAdvanceInFlight = false;
      if (isRetryStateCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ開始失敗)', '修正依頼の貼付タスクを開始できませんでした', errorReport);
      }
    }
    return true;
  }
