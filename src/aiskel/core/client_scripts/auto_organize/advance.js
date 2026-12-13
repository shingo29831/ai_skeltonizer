  function advanceOrganizeAfterApply(splitState, applyNotice, applyHasWarn, options) {
    const markCurrentDirCompleted = Boolean(options && options.markCurrentDirCompleted);
    if (splitState && splitState.organizeTargetKind === 'files') {
      const files = Array.isArray(splitState.files) ? splitState.files : [];
      const nextIndex = Math.max(0, Math.floor(Number(splitState.currentIndex || 0))) + 1;
      if (nextIndex >= files.length) {
        const fullOpts = splitState.organizeOptions || {
          allow_split: Boolean(splitState.allowSplit),
          allow_rename: Boolean(splitState.allowRename),
          allow_move: Boolean(splitState.allowMove),
        };
        const nextPhase = typeof resolveNextAutoOrganizePhase === 'function'
          ? resolveNextAutoOrganizePhase(fullOpts, splitState.organizePhase)
          : null;
        if (nextPhase) {
          const nextPhaseOpts = typeof resolvePhaseOrganizeOptions === 'function'
            ? resolvePhaseOrganizeOptions(fullOpts, nextPhase)
            : { allow_split: false, allow_rename: Boolean(fullOpts.allow_rename), allow_move: Boolean(fullOpts.allow_move) };
          const nextPhaseLabel = typeof getAutoOrganizePhaseLabel === 'function'
            ? getAutoOrganizePhaseLabel(nextPhase)
            : 'その他整理';
          if (splitState.organizeOtherTargetKind === 'dirs') {
            if (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function') {
              clearAutoSplitState();
              syncAutoSplitUiState();
              if (typeof reportBridgeError === 'function') {
                reportBridgeError('aiskel 自動整理停止', '次フェーズの階層整理対象取得機能が利用できません');
              }
              return;
            }
            autoSplitAdvanceInFlight = true;
            const trackId = typeof beginTrackedCommand === 'function'
              ? beginTrackedCommand({
                  kind: 'organize_targets',
                  label: nextPhaseLabel + 'フェーズ準備中',
                  detail: 'コード分割完了後の整理対象ディレクトリをスキャンしています',
                })
              : 0;
            const hasSelectedDirs = Array.isArray(splitState.selectedDirs) && splitState.selectedDirs.length > 0;
            const handlePhaseDirTargets = (res) => {
              if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
              if (!isMonitoringActive()) {
                autoSplitAdvanceInFlight = false;
                clearAutoSplitState();
                syncAutoSplitUiState();
                notifyAutoSplitError('aiskel 自動整理停止', 'タブ監視が無効になったため次フェーズへの移行を中断しました');
                return;
              }
              const activeNow = getActiveAutoSplitStateForCurrentProject();
              if (!activeNow || activeNow.updatedAt !== splitState.updatedAt || !isOrganizeModeState(activeNow)) {
                autoSplitAdvanceInFlight = false;
                return;
              }
              const data = (res && res.data) || {};
              if (!res || !res.connected || !data.ok) {
                autoSplitAdvanceInFlight = false;
                const errMsg = (data && data.message) || (res && res.error) || '次フェーズの整理対象取得に失敗しました';
                clearAutoSplitState();
                syncAutoSplitUiState();
                notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
                return;
              }
              const dirs = (Array.isArray(data.dirs) ? data.dirs : []).map((d) => ({
                rel_path: String(d.rel_dir || ''),
                file_count: Number(d.file_count || 0),
                total_lines: Number(d.total_lines || 0),
                total_chars: Number(d.total_chars || 0),
              })).filter((d) => d.rel_path.length > 0);
              if (!dirs.length) {
                autoSplitAdvanceInFlight = false;
                clearAutoSplitState();
                syncAutoSplitUiState();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                showToast('aiskel 自動整理: コード分割フェーズが完了し、その他整理対象は検出されませんでした！', false);
                return;
              }
              const totalTargetFiles = dirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0);
              const nextDirState = Object.assign({}, splitState, {
                organizeTargetKind: 'dirs',
                organizePhase: nextPhase,
                allowSplit: Boolean(nextPhaseOpts.allow_split),
                allowRename: Boolean(nextPhaseOpts.allow_rename),
                allowMove: Boolean(nextPhaseOpts.allow_move),
                allowReorganize: Boolean(nextPhaseOpts.allow_rename || nextPhaseOpts.allow_move),
                files: dirs,
                currentIndex: 0,
                batchIndexInDir: 1,
                stagnationCount: 0,
                completedDirs: [],
                maxFiles: Number(data.max_files || splitState.maxFiles || 10),
                totalTargetFiles,
                applyRetryCount: 0,
                updatedAt: Date.now(),
              });
              saveAutoSplitState(nextDirState);
              syncAutoSplitUiState();
              if (typeof clearErrorPanel === 'function') clearErrorPanel();
              showToast('aiskel 自動整理: コード分割フェーズ完了 -> ' + nextPhaseLabel + 'フェーズ (' + dirs.length + '階層) へ切り替えます', false);
              try {
                dispatchCurrentSplitFile(
                  nextDirState,
                  {
                    allowCurrentEmptyTab: false,
                    prevApplyNotice: applyNotice || '',
                    prevApplyIsError: Boolean(applyHasWarn),
                  },
                  (ok) => {
                    autoSplitAdvanceInFlight = false;
                    if (!ok) {
                      clearAutoSplitState();
                      syncAutoSplitUiState();
                    }
                  }
                );
              } catch (err) {
                autoSplitAdvanceInFlight = false;
                const errMsg = (err && err.message) ? String(err.message) : '次フェーズの開始に失敗しました';
                clearAutoSplitState();
                syncAutoSplitUiState();
                notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
              }
            };
            try {
              if (hasSelectedDirs) {
                bindingTransport.getOrganizeTargets({ selected_dirs: splitState.selectedDirs }, handlePhaseDirTargets);
              } else {
                bindingTransport.getOrganizeTargets(handlePhaseDirTargets);
              }
            } catch (err) {
              if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
              autoSplitAdvanceInFlight = false;
              const errMsg = (err && err.message) ? String(err.message) : '次フェーズの整理対象取得に失敗しました';
              clearAutoSplitState();
              syncAutoSplitUiState();
              notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
            }
            return;
          }
          const phaseFiles = Array.isArray(splitState.originalSelectedFiles) && splitState.originalSelectedFiles.length
            ? splitState.originalSelectedFiles.map((relPath) => ({ rel_path: String(relPath || '').trim() })).filter((f) => f.rel_path.length > 0)
            : files;
          autoSplitAdvanceInFlight = true;
          const nextPhaseState = Object.assign({}, splitState, {
            organizePhase: nextPhase,
            allowSplit: Boolean(nextPhaseOpts.allow_split),
            allowRename: Boolean(nextPhaseOpts.allow_rename),
            allowMove: Boolean(nextPhaseOpts.allow_move),
            allowReorganize: Boolean(nextPhaseOpts.allow_rename || nextPhaseOpts.allow_move),
            files: phaseFiles,
            currentIndex: 0,
            applyRetryCount: 0,
            updatedAt: Date.now(),
          });
          saveAutoSplitState(nextPhaseState);
          syncAutoSplitUiState();
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast('aiskel 自動整理: コード分割フェーズ完了 -> ' + nextPhaseLabel + 'フェーズへ切り替えます', false);
          try {
            dispatchCurrentOrganizeFile(
              nextPhaseState,
              {
                allowCurrentEmptyTab: false,
                prevApplyNotice: applyNotice || '',
                prevApplyIsError: Boolean(applyHasWarn),
              },
              (ok) => {
                autoSplitAdvanceInFlight = false;
                if (!ok) {
                  clearAutoSplitState();
                  syncAutoSplitUiState();
                }
              }
            );
          } catch (err) {
            autoSplitAdvanceInFlight = false;
            const errMsg = (err && err.message) ? String(err.message) : '次フェーズの自動整理開始に失敗しました';
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
          }
          return;
        }
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 自動整理: 選択された全 ' + files.length + ' ファイルの整理・適用が完了しました！', false);
        return;
      }
      autoSplitAdvanceInFlight = true;
      const nextState = Object.assign({}, splitState, {
        currentIndex: nextIndex,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      try {
        dispatchCurrentOrganizeFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: applyNotice || '',
            prevApplyIsError: Boolean(applyHasWarn),
          },
          (ok) => {
            autoSplitAdvanceInFlight = false;
            if (!ok) {
              clearAutoSplitState();
              syncAutoSplitUiState();
            }
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次ファイルの自動整理開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
      }
      return;
    }
    const curFile = splitState.files[splitState.currentIndex] || { rel_path: '', file_count: 0 };
    const curRelDir = String(curFile.rel_path || '');
    const prevFileCount = Number(curFile.file_count || 0);
    const completedDirs = Array.isArray(splitState.completedDirs) ? splitState.completedDirs.slice() : [];
    const prevBatchIndex = Number(splitState.batchIndexInDir || 1);
    const prevStagnation = Number(splitState.stagnationCount || 0);

    const curAllowReorg = typeof resolveCurrentAllowReorganize === 'function'
      ? resolveCurrentAllowReorganize(splitState)
      : (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
        ? bindingState.allowReorganize
        : null);
    if (!splitState.organizeOptions && curAllowReorg === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF になったため停止しました', true);
      return;
    }

    if (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function') {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError('aiskel 階層整理停止', '階層整理対象の取得機能が利用できません');
      }
      return;
    }

    autoSplitAdvanceInFlight = true;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'organize_targets',
          label: '階層整理の次ステップ確認中',
          detail: curRelDir || 'ディレクトリ構成を再スキャンしています',
        })
      : 0;
    const hasSelectedDirs = Array.isArray(splitState.selectedDirs);
    if (hasSelectedDirs && splitState.selectedDirs.length === 0) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      autoSplitAdvanceInFlight = false;
      clearAutoSplitState();
      syncAutoSplitUiState();
      return;
    }
    const handleNextOrganizeTargets = (res) => {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      if (!isMonitoringActive()) {
        autoSplitAdvanceInFlight = false;
        const raw = readRawAutoSplitState();
        if (raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel 階層整理停止', 'タブ監視が無効になったため次ステップの確認を中断しました');
        }
        return;
      }
      const activeNow = getActiveAutoSplitStateForCurrentProject();
      if (!activeNow || activeNow.updatedAt !== splitState.updatedAt || !isOrganizeModeState(activeNow)) {
        autoSplitAdvanceInFlight = false;
        return;
      }
      const liveAllowReorg = typeof resolveCurrentAllowReorganize === 'function'
        ? resolveCurrentAllowReorganize(activeNow)
        : (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
          ? bindingState.allowReorganize
          : null);
      if (!activeNow.organizeOptions && liveAllowReorg === false) {
        autoSplitAdvanceInFlight = false;
        clearAutoSplitState();
        syncAutoSplitUiState();
        showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF になったため停止しました', true);
        return;
      }
      const data = (res && res.data) || {};
      if (!res || !res.connected || !data.ok) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (data && data.message) || (res && res.error) || '次ステップの階層整理対象取得に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof reportBridgeError === 'function') {
          reportBridgeError('aiskel 階層整理エラー', errMsg, errMsg);
        } else {
          showToast('aiskel 階層整理エラー: ' + errMsg, true);
        }
        return;
      }

      const latestDirs = (Array.isArray(data.dirs) ? data.dirs : []).map((d) => ({
        rel_path: String(d.rel_dir || ''),
        file_count: Number(d.file_count || 0),
        total_lines: Number(d.total_lines || 0),
        total_chars: Number(d.total_chars || 0),
      }));

      const sameDirEntry = latestDirs.find((d) => d.rel_path === curRelDir);
      const nextCompletedDirs = completedDirs.slice();
      let nextBatchIndex = 1;
      let nextStagnation = 0;
      let stagnationNotice = '';

      if (markCurrentDirCompleted && curRelDir && !nextCompletedDirs.includes(curRelDir)) {
        // 変更不要完了時は停滞扱いにせず現在ディレクトリを即座に完了済みとする
        nextCompletedDirs.push(curRelDir);
      } else if (sameDirEntry && !nextCompletedDirs.includes(curRelDir)) {
        if (prevFileCount > 0 && sameDirEntry.file_count >= prevFileCount) {
          nextStagnation = prevStagnation + 1;
          if (nextStagnation >= 2) {
            // 直下ファイル数が連続して減らない場合の無限ループを防止
            nextCompletedDirs.push(curRelDir);
            stagnationNotice = '⚠ ' + curRelDir + ' の直下ファイル数が減少しないため次の階層へ進みます';
            showToast(stagnationNotice, true);
          } else {
            nextBatchIndex = prevBatchIndex + 1;
          }
        } else {
          nextBatchIndex = prevBatchIndex + 1;
          nextStagnation = 0;
        }
      } else if (curRelDir && !nextCompletedDirs.includes(curRelDir)) {
        nextCompletedDirs.push(curRelDir);
      }

      let remainingDirs = latestDirs.filter((d) => !nextCompletedDirs.includes(d.rel_path));
      if (!remainingDirs.length) {
        const nextDirPhase = (splitState.organizeOptions && typeof resolveNextAutoOrganizePhase === 'function')
          ? resolveNextAutoOrganizePhase(splitState.organizeOptions, splitState.organizePhase)
          : null;
        if (nextDirPhase && latestDirs.length) {
          const nextPhaseOpts = typeof resolvePhaseOrganizeOptions === 'function'
            ? resolvePhaseOrganizeOptions(splitState.organizeOptions, nextDirPhase)
            : { allow_split: false, allow_rename: Boolean(splitState.organizeOptions.allow_rename), allow_move: Boolean(splitState.organizeOptions.allow_move) };
          const totalTargetFiles = latestDirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0);
          const nextPhaseDirState = Object.assign({}, splitState, {
            organizePhase: nextDirPhase,
            allowSplit: Boolean(nextPhaseOpts.allow_split),
            allowRename: Boolean(nextPhaseOpts.allow_rename),
            allowMove: Boolean(nextPhaseOpts.allow_move),
            allowReorganize: Boolean(nextPhaseOpts.allow_rename || nextPhaseOpts.allow_move),
            files: latestDirs,
            currentIndex: 0,
            batchIndexInDir: 1,
            stagnationCount: 0,
            completedDirs: [],
            maxFiles: Number(data.max_files || splitState.maxFiles || 10),
            totalTargetFiles,
            applyRetryCount: 0,
            updatedAt: Date.now(),
          });
          saveAutoSplitState(nextPhaseDirState);
          syncAutoSplitUiState();
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast('aiskel 自動整理: コード分割フェーズ完了 -> その他整理フェーズへ切り替えます', false);
          try {
            dispatchCurrentSplitFile(
              nextPhaseDirState,
              {
                allowCurrentEmptyTab: false,
                prevApplyNotice: applyNotice || '',
                prevApplyIsError: Boolean(applyHasWarn),
              },
              (ok) => {
                autoSplitAdvanceInFlight = false;
                if (!ok) {
                  clearAutoSplitState();
                  syncAutoSplitUiState();
                }
              }
            );
          } catch (err) {
            autoSplitAdvanceInFlight = false;
            const errMsg = (err && err.message) ? String(err.message) : '次フェーズの引き継ぎ開始に失敗しました';
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel 階層整理引き継ぎエラー', errMsg, errMsg);
          }
          return;
        }
        autoSplitAdvanceInFlight = false;
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (stagnationNotice) {
          showToast('aiskel 階層整理: 停滞スキップにより残りの対象ディレクトリがなくなったため終了しました', true);
        } else {
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast('aiskel 階層整理: 全対象ディレクトリの整理・適用が完了しました！', false);
        }
        return;
      }

      if (sameDirEntry && !nextCompletedDirs.includes(curRelDir)) {
        remainingDirs = [sameDirEntry].concat(remainingDirs.filter((d) => d.rel_path !== curRelDir));
      } else {
        nextBatchIndex = 1;
        nextStagnation = 0;
      }

      const totalTargetFiles = remainingDirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0);
      const nextState = Object.assign({}, splitState, {
        files: remainingDirs,
        currentIndex: 0,
        batchIndexInDir: nextBatchIndex,
        stagnationCount: nextStagnation,
        completedDirs: nextCompletedDirs,
        maxFiles: Number(data.max_files || splitState.maxFiles || 10),
        totalTargetFiles,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();

      const combinedNotice = [applyNotice, stagnationNotice].filter(Boolean).join('\n');
      try {
        dispatchCurrentSplitFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: combinedNotice,
            prevApplyIsError: applyHasWarn || Boolean(stagnationNotice),
          },
          () => {
            autoSplitAdvanceInFlight = false;
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次ステップの引き継ぎ開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel 階層整理引き継ぎエラー', errMsg, errMsg);
      }
    };
    try {
      if (hasSelectedDirs) {
        bindingTransport.getOrganizeTargets({ selected_dirs: splitState.selectedDirs }, handleNextOrganizeTargets);
      } else {
        bindingTransport.getOrganizeTargets(handleNextOrganizeTargets);
      }
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      autoSplitAdvanceInFlight = false;
      const errMsg = (err && err.message) ? String(err.message) : '次ステップの階層整理対象取得に失敗しました';
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel 階層整理エラー', errMsg, errMsg);
    }
  }
