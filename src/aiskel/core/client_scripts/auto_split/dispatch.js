  function advancePastEmptyOrganizeTarget(splitState, options, done) {
    const nextIdx = splitState.currentIndex + 1;
    if (nextIdx >= splitState.files.length) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 全対象ディレクトリの整理が完了しました！', false);
      done(true, '');
      return;
    }
    const nextState = Object.assign({}, splitState, {
      currentIndex: nextIdx,
      batchIndexInDir: 1,
      stagnationCount: 0,
      applyRetryCount: 0,
      updatedAt: Date.now(),
    });
    saveAutoSplitState(nextState);
    syncAutoSplitUiState();
    dispatchCurrentSplitFile(nextState, options, done);
  }

  function dispatchCurrentSplitFile(splitState, options, done) {
    const finish = (ok, message) => {
      if (typeof done === 'function') done(ok, message || '');
    };
    const isOrganize = isOrganizeModeState(splitState);
    const modeLabel = isOrganize ? '階層整理' : '自動分割';
    if (isOrganize && resolveCurrentAllowReorganize(splitState) === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF のため停止しました', true);
      finish(false, '階層構造・ファイル名変更の許可が OFF のため停止しました');
      return;
    }
    const target = splitState && Array.isArray(splitState.files) ? splitState.files[splitState.currentIndex] : null;
    if (!target || !target.rel_path) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel ' + modeLabel + '停止', '分割対象ファイル情報が不正です', '分割対象ファイル情報が不正です');
      finish(false, '分割対象ファイル情報が不正です');
      return;
    }
    const isStateStillCurrent = () => {
      const raw = readRawAutoSplitState();
      return Boolean(raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot);
    };
    const reqPayload = buildSplitTargetRequestPayload(splitState);
    const useCurrentTab = Boolean(options && options.allowCurrentEmptyTab) && canReuseCurrentTabForSplitStart();
    if (useCurrentTab) {
      const promptFn = isOrganize ? bindingTransport.getOrganizePrompt : bindingTransport.getSplitPrompt;
      if (!hasBindingTransport || typeof promptFn !== 'function') {
        const msg = modeLabel + 'プロンプト取得機能が利用できません';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', msg, msg);
        finish(false, msg);
        return;
      }
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: isOrganize ? 'organize_prompt' : 'split_prompt',
            label: modeLabel + 'プロンプト生成 (aiskel)',
            detail: String(target.rel_path || ''),
          })
        : 0;
      const handlePromptResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          if (isStateStillCurrent()) {
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel ' + modeLabel + '停止', 'タブ監視が無効になったためプロンプト取得を中断しました');
          }
          finish(false, '');
          return;
        }
        if (!isStateStillCurrent()) {
          syncAutoSplitUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (isOrganize && res && res.connected && data.ok && data.skipped_empty) {
          advancePastEmptyOrganizeTarget(splitState, options, finish);
          return;
        }
        // 409(タブ不整合)を除く肥大化対象0件(skipped)は正常終了として扱う
        if (!isOrganize && res && res.status !== 409 && data.skipped) {
          const skipMsg = (data && data.message) || 'aiskel b: 肥大化ファイルは検出されませんでした';
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast(skipMsg, false);
          finish(true, '');
          return;
        }
        if (!res || !res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || (res && res.error) || (modeLabel + 'プロンプトの取得に失敗しました');
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const prevOverride = autoRunUserOverride;
        autoRunUserOverride = true;
        syncAutoSplitUiState();
        const batchNum = isOrganize ? Number(splitState.batchIndexInDir || 1) : 0;
        const stepTag = isOrganize ? (' · ステップ' + batchNum) : '';
        const detailTag = isOrganize ? (' (' + (data.file_count || target.file_count || 0) + 'ファイル)') : '';
        showToast(
          'aiskel ' + modeLabel + '開始 (' + (splitState.currentIndex + 1) + '/' + splitState.files.length + stepTag + '): ' + target.rel_path + detailTag,
          false
        );
        const started = pasteSplitTextAndAutoRun(
          data.combined_text,
          (isOrganize ? 'ORGANIZE_START::' : 'SPLIT_START::') + target.rel_path + '::' + Date.now(),
          {
            modeLabel,
            replaceExisting: true,
            isEmptyChat: true,
            resetConsecutiveCounter: true,
            abortIf: () => !isAutoSplitActiveForCurrentProject(),
            onDone: (ok, message) => {
              if (!ok) {
                autoRunUserOverride = prevOverride;
                if (!isStateStillCurrent()) {
                  syncAutoSplitUiState();
                  finish(false, message || '');
                  return;
                }
                const errMsg = message || (modeLabel + 'プロンプトの送信に失敗しました');
                clearAutoSplitState();
                syncAutoSplitUiState();
                notifyAutoSplitError('aiskel ' + modeLabel + '停止', errMsg, errMsg);
              }
              finish(ok, message);
            },
          }
        );
        if (!started) {
          autoRunUserOverride = prevOverride;
          if (isStateStillCurrent()) {
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel ' + modeLabel + '停止', '貼付タスクの開始に失敗しました', '貼付タスクの開始に失敗しました');
          }
          finish(false, '貼付タスクの開始に失敗しました');
        }
      };
      try {
        promptFn(reqPayload, handlePromptResponse);
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        const errMsg = (err && err.message) ? String(err.message) : (modeLabel + 'プロンプトの取得に失敗しました');
        if (isStateStillCurrent()) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', errMsg, errMsg);
        }
        finish(false, errMsg);
      }
      return;
    }
    const handoffFn = isOrganize ? handoffTransport.createOrganizeHandoff : handoffTransport.createSplitHandoff;
    if (!hasHandoffTransport || typeof handoffFn !== 'function') {
      const msg = '新規タブ引き継ぎ機能が利用できません';
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', msg, msg);
      finish(false, msg);
      return;
    }
    const handoffPayload = Object.assign({}, reqPayload, {
      new_chat_url: buildSameAccountNewChatUrl(window.location.href),
      source_command_notice: options && options.prevApplyNotice ? String(options.prevApplyNotice) : '',
      source_command_is_error: Boolean(options && options.prevApplyIsError),
    });
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: isOrganize ? 'organize_handoff' : 'split_handoff',
          label: modeLabel + '引き継ぎ準備 (aiskel)',
          detail: String(target.rel_path || ''),
        })
      : 0;
    const handleHandoffResponse = (res) => {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      if (!isMonitoringActive()) {
        if (isStateStillCurrent()) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + '停止', 'タブ監視が無効になったため次対象への引き継ぎを中断しました');
        }
        finish(false, 'タブ監視が無効になったため引き継ぎを中断しました');
        return;
      }
      if (!isStateStillCurrent()) {
        syncAutoSplitUiState();
        finish(false, '');
        return;
      }
      const data = (res && res.data) || {};
      if (isOrganize && res && res.connected && data.ok && data.skipped_empty) {
        advancePastEmptyOrganizeTarget(splitState, options, finish);
        return;
      }
      // 409(タブ不整合)を除く肥大化対象0件(skipped)は正常終了として扱う
      if (!isOrganize && res && res.status !== 409 && data.skipped) {
        const skipMsg = (data && data.message) || 'aiskel b: 肥大化ファイルは検出されませんでした';
        clearAutoSplitState();
        syncAutoSplitUiState();
        showToast(skipMsg, false);
        finish(true, '');
        return;
      }
      if (!res || !res.connected || !data.ok) {
        const errMsg = (data && data.message) || (res && res.error) || '次対象の新規タブ引き継ぎに失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
        finish(false, errMsg);
        return;
      }
      if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
      const batchNum = isOrganize ? Number(splitState.batchIndexInDir || 1) : 0;
      const stepTag = isOrganize ? (' · ステップ' + batchNum) : '';
      showToast(
        'aiskel ' + modeLabel + ' (' + (splitState.currentIndex + 1) + '/' + splitState.files.length + stepTag + '): ' + target.rel_path + ' を新タブで開始します',
        false
      );
      finish(true, '');
    };
    try {
      handoffFn(handoffPayload, handleHandoffResponse);
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '次対象の新規タブ引き継ぎに失敗しました';
      if (isStateStillCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
      }
      finish(false, errMsg);
    }
  }

  function startAutoSplitMode(optionsOrDone, maybeDone) {
    const hasOptions = typeof optionsOrDone === 'object' && optionsOrDone !== null;
    const opts = hasOptions ? optionsOrDone : {};
    const done = hasOptions ? maybeDone : optionsOrDone;
    const finish = () => {
      autoSplitStartInFlight = false;
      if (typeof done === 'function') done();
    };
    if (autoSplitStartInFlight || (typeof autoOrganizePromptInFlight !== 'undefined' && autoOrganizePromptInFlight)) {
      if (typeof done === 'function') done();
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ自動分割を実行できます', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため自動分割モードを開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は自動分割を開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!hasBindingTransport || typeof bindingTransport.getBloatTargets !== 'function') {
      showToast('aiskel b 対象取得機能が利用できません', true);
      if (typeof done === 'function') done();
      return;
    }
    const hasSelectedFiles = Array.isArray(opts.selectedFiles);
    const selectedFiles = hasSelectedFiles
      ? opts.selectedFiles.map((p) => String(p || '')).filter((p) => p.length > 0)
      : null;
    if (hasSelectedFiles && selectedFiles.length === 0) {
      showToast('実行対象ファイルが1件も選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    autoSplitStartInFlight = true;
    const beginBloatTargetsFetch = (resolvedAllowReorg) => {
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'bloat_targets',
            label: 'aiskel b 実行中',
            detail: '肥大化ファイルを検出しています',
          })
        : 0;
      const handleTargetsResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish();
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.reachable) {
          showToast('VSCodeブリッジへ接続できませんでした', true);
          finish();
          return;
        }
        if (!res.connected || !data.ok) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          showToast('aiskel b 取得エラー: ' + errMsg, true);
          finish();
          return;
        }
        const files = Array.isArray(data.files) ? data.files : [];
        if (!files.length) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          const emptyMsg = hasSelectedFiles
            ? 'aiskel b: 選択されたファイルに肥大化ファイルは検出されませんでした'
            : 'aiskel b: 肥大化ファイルは検出されませんでした';
          showToast(emptyMsg, false);
          finish();
          return;
        }
        const topRel = files[0] && files[0].rel_path ? String(files[0].rel_path) : '';
        showToast(
          'aiskel b 完了: 肥大化ファイル ' + files.length + '件を検出' + (topRel ? ' (最大: ' + topRel + ')' : ''),
          false
        );
        const liveAllowReorg = typeof bindingState.allowReorganize === 'boolean'
          ? bindingState.allowReorganize
          : (typeof resolvedAllowReorg === 'boolean' ? resolvedAllowReorg : null);
        const nextState = {
          version: 1,
          mode: 'split',
          allowReorganize: liveAllowReorg,
          projectRoot: String(data.project_root || bindingState.projectRoot || ''),
          active: true,
          files,
          selectedFiles: hasSelectedFiles ? files.map((f) => String(f.rel_path || '')).filter((p) => p.length > 0) : null,
          currentIndex: 0,
          maxLines: Number(data.max_lines || 500),
          maxChars: Number(data.max_chars || 25000),
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveAutoSplitState(nextState);
        syncAutoSplitUiState();
        dispatchCurrentSplitFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
          if (!ok) {
            clearAutoSplitState();
            syncAutoSplitUiState();
          }
          finish();
        });
      };
      try {
        if (hasSelectedFiles) {
          bindingTransport.getBloatTargets({ selected_files: selectedFiles }, handleTargetsResponse);
        } else {
          bindingTransport.getBloatTargets(handleTargetsResponse);
        }
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        notifyAutoSplitError('aiskel 自動分割エラー', (err && err.message) ? String(err.message) : '肥大化対象の取得に失敗しました');
        finish();
      }
    };
    try {
      if (typeof bindingState.allowReorganize === 'boolean') {
        beginBloatTargetsFetch(bindingState.allowReorganize);
      } else if (typeof bindingTransport.getAllowReorganize === 'function') {
        bindingTransport.getAllowReorganize((reorgRes) => {
          if (!isMonitoringActive()) {
            finish();
            return;
          }
          const reorgData = (reorgRes && reorgRes.data) || {};
          const connectedAllow = reorgRes && reorgRes.connected && typeof reorgData.allow_reorganize === 'boolean'
            ? reorgData.allow_reorganize
            : null;
          if (connectedAllow !== null && bindingState) {
            bindingState.allowReorganize = connectedAllow;
          }
          beginBloatTargetsFetch(connectedAllow);
        });
      } else {
        beginBloatTargetsFetch(null);
      }
    } catch (err) {
      notifyAutoSplitError('aiskel 自動分割エラー', (err && err.message) ? String(err.message) : '自動分割の開始に失敗しました');
      finish();
    }
  }

  function stopAutoSplitMode(done) {
    const prev = getActiveAutoSplitStateForCurrentProject();
    const modeLabel = isOrganizeModeState(prev) ? '階層整理' : '自動分割';
    autoSplitAdvanceInFlight = false;
    autoSplitStartInFlight = false;
    clearAutoSplitState();
    clearAutoRunTimer();
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask({ notifyAbort: true });
    }
    syncAutoSplitUiState();
    showToast('aiskel ' + modeLabel + 'モードを停止しました', false);
    if (typeof done === 'function') done();
  }
