  function startAutoOrganizeMode(options, done) {
    const finish = () => {
      autoSplitStartInFlight = false;
      if (typeof done === 'function') done();
    };
    if (autoSplitStartInFlight || autoOrganizePromptInFlight) {
      if (typeof done === 'function') done();
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ階層整理を実行できます', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため階層整理モードを開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は階層整理を開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    const rawSelectedFiles = options && (
      Array.isArray(options.selectedFiles) ? options.selectedFiles
        : (Array.isArray(options.selected_files) ? options.selected_files
          : (Array.isArray(options.targetFiles) ? options.targetFiles
            : (Array.isArray(options.target_files) ? options.target_files : null)))
    );
    const hasSelectedFiles = Array.isArray(rawSelectedFiles);
    const selectedFiles = hasSelectedFiles
      ? rawSelectedFiles
          .map((f) => String((f && typeof f === 'object' ? f.rel_path : f) || '').trim())
          .filter((f) => f.length > 0)
      : null;
    if (!hasSelectedFiles && (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function')) {
      showToast('階層整理対象取得機能が利用できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (hasSelectedFiles) {
      const canPrompt = hasBindingTransport && typeof bindingTransport.getOrganizeFilePrompt === 'function';
      const canHandoff = (typeof hasHandoffTransport !== 'undefined' && hasHandoffTransport && typeof handoffTransport.createOrganizeFileHandoff === 'function')
        || (hasBindingTransport && typeof bindingTransport.requestOrganizeFileHandoff === 'function');
      if (!canPrompt && !canHandoff) {
        showToast('単一ファイル自動整理機能が利用できません', true);
        if (typeof done === 'function') done();
        return;
      }
    }
    const optNested = options && ((options.organize_options && typeof options.organize_options === 'object' && options.organize_options) || (options.organizeOptions && typeof options.organizeOptions === 'object' && options.organizeOptions)) || null;
    const normOpts = typeof normalizeAutoOrganizeOptions === 'function'
      ? normalizeAutoOrganizeOptions(options)
      : {};
    const rawAllowRename = normOpts.allowRename;
    const rawAllowSplit = normOpts.allowSplit;
    const rawAllowMove = normOpts.allowMove;
    const hasNestedOptions = Boolean(
      optNested && (
        typeof optNested.allow_split === 'boolean' || typeof optNested.allowSplit === 'boolean'
        || typeof optNested.code_split === 'boolean' || typeof optNested.codeSplit === 'boolean'
        || typeof optNested.allow_rename === 'boolean' || typeof optNested.allowRename === 'boolean'
        || typeof optNested.rename_file === 'boolean' || typeof optNested.renameFile === 'boolean'
        || typeof optNested.allow_move === 'boolean' || typeof optNested.allowMove === 'boolean'
        || typeof optNested.change_hierarchy === 'boolean' || typeof optNested.changeHierarchy === 'boolean'
      )
    );
    const hasExplicitOptions = (typeof rawAllowSplit === 'boolean')
      || (typeof rawAllowMove === 'boolean')
      || hasNestedOptions
      || (hasSelectedFiles && typeof rawAllowRename === 'boolean');
    const effAllowSplit = typeof rawAllowSplit === 'boolean' ? rawAllowSplit : false;
    const effAllowRename = typeof rawAllowRename === 'boolean' ? rawAllowRename : false;
    const effAllowMove = typeof rawAllowMove === 'boolean' ? rawAllowMove : false;
    if ((hasExplicitOptions || hasSelectedFiles) && !effAllowSplit && !effAllowRename && !effAllowMove) {
      showToast('自動整理の実行オプションが1つも選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    const fullOrganizeOptions = {
      allow_split: effAllowSplit,
      allow_rename: effAllowRename,
      allow_move: effAllowMove,
    };
    const phaseSequence = typeof buildAutoOrganizePhaseSequence === 'function'
      ? buildAutoOrganizePhaseSequence(fullOrganizeOptions)
      : (effAllowSplit ? (effAllowRename || effAllowMove ? ['split', 'other'] : ['split']) : (effAllowRename || effAllowMove ? ['other'] : []));
    const initialPhase = phaseSequence.length ? phaseSequence[0] : null;
    const initialPhaseOpts = (initialPhase && typeof resolvePhaseOrganizeOptions === 'function')
      ? resolvePhaseOrganizeOptions(fullOrganizeOptions, initialPhase)
      : fullOrganizeOptions;
    if (hasSelectedFiles) {
      if (!selectedFiles.length) {
        showToast('実行対象のファイルが1件も選択されていません', true);
        if (typeof done === 'function') done();
        return;
      }
      autoSplitStartInFlight = true;
      const mappedFiles = selectedFiles.map((relPath) => ({ rel_path: relPath }));
      const nextState = {
        version: 1,
        mode: 'organize',
        organizeTargetKind: 'files',
        organizeOtherTargetKind: 'files',
        organizePhase: initialPhase,
        organizePhases: phaseSequence.slice(),
        allowReorganize: Boolean(initialPhaseOpts.allow_rename || initialPhaseOpts.allow_move),
        allowRename: Boolean(initialPhaseOpts.allow_rename),
        allowSplit: Boolean(initialPhaseOpts.allow_split),
        allowMove: Boolean(initialPhaseOpts.allow_move),
        organizeOptions: fullOrganizeOptions,
        projectRoot: String((bindingState && bindingState.projectRoot) || ''),
        active: true,
        files: mappedFiles,
        selectedFiles: selectedFiles.slice(),
        originalSelectedFiles: selectedFiles.slice(),
        selectedDirs: null,
        currentIndex: 0,
        batchIndexInDir: 1,
        stagnationCount: 0,
        completedDirs: [],
        maxFiles: mappedFiles.length,
        totalTargetFiles: mappedFiles.length,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      };
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (phaseSequence.length > 1) {
        showToast('自動整理を開始します: まずコード分割フェーズから選択ファイル ' + mappedFiles.length + '件を処理し、完了後にその他整理へ進みます', false);
      } else {
        showToast('自動整理を開始します: 選択ファイル ' + mappedFiles.length + '件を1ファイルずつ処理します', false);
      }
      dispatchCurrentOrganizeFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
        if (!ok) {
          clearAutoSplitState();
          syncAutoSplitUiState();
        }
        finish();
      });
      return;
    }
    if (!hasExplicitOptions && bindingState.allowReorganize === false) {
      showToast('階層構造・ファイル名変更の許可が OFF のため階層整理を開始できません（拡張機能の設定で許可してください）', true);
      if (typeof done === 'function') done();
      return;
    }
    const hasSelectedDirs = Boolean(options && Array.isArray(options.selectedDirs));
    const selectedDirs = hasSelectedDirs
      ? options.selectedDirs.map((d) => String(d || '')).filter((d) => d.length > 0)
      : null;
    if (hasSelectedDirs && selectedDirs.length === 0) {
      showToast('実行対象の整理候補が1件も選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    autoSplitStartInFlight = true;
    const beginOrganizeScan = (resolvedAllowReorg) => {
      if (!hasExplicitOptions && resolvedAllowReorg !== true) {
        showToast('階層構造・ファイル名変更の許可が OFF のため階層整理を開始できません（拡張機能の設定で許可してください）', true);
        finish();
        return;
      }
      const allowRename = hasExplicitOptions ? effAllowRename : (Boolean(rawAllowRename) && resolvedAllowReorg);
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'organize_targets',
            label: '階層整理スキャン中',
            detail: '過密ディレクトリを解析しています',
          })
        : 0;
      const handleOrganizeTargetsResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish();
          return;
        }
        if (!hasExplicitOptions && bindingState && bindingState.allowReorganize === false) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('階層構造・ファイル名変更の許可が OFF になったため階層整理を中止しました', true);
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
          showToast('階層整理対象取得エラー: ' + errMsg, true);
          finish();
          return;
        }
        const dirs = Array.isArray(data.dirs) ? data.dirs : [];
        if (!dirs.length) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('階層整理: 閾値 (' + (data.max_files || 10) + 'ファイル以上) の過密ディレクトリは検出されませんでした', false);
          finish();
          return;
        }
        const totalTargetFiles = Number(
          data.total_target_files || dirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0)
        );
        const topDir = dirs[0] && dirs[0].rel_dir ? String(dirs[0].rel_dir) : '';
        const topCount = dirs[0] && typeof dirs[0].file_count === 'number' ? dirs[0].file_count : 0;
        const renameLabel = allowRename ? 'リネーム許可' : 'リネーム禁止';
        showToast(
          '階層整理対象抽出: 対象ファイル ' + totalTargetFiles + '件 (' + dirs.length + '階層'
            + (topDir ? ' / 最多: ' + topDir + ' ' + topCount + '件' : '') + ' · ' + renameLabel + ')',
          false
        );
        const mappedFiles = dirs.map((d) => ({
          rel_path: String(d.rel_dir || ''),
          file_count: Number(d.file_count || 0),
          total_lines: Number(d.total_lines || 0),
          total_chars: Number(d.total_chars || 0),
        }));
        const dirPhase = hasExplicitOptions ? (effAllowRename || effAllowMove ? 'other' : initialPhase) : 'other';
        const dirPhaseOpts = hasExplicitOptions
          ? (typeof resolvePhaseOrganizeOptions === 'function' ? resolvePhaseOrganizeOptions(fullOrganizeOptions, dirPhase) : fullOrganizeOptions)
          : null;
        const nextState = {
          version: 1,
          mode: 'organize',
          organizeTargetKind: 'dirs',
          organizePhase: hasExplicitOptions ? dirPhase : undefined,
          organizePhases: hasExplicitOptions ? phaseSequence.slice() : undefined,
          allowReorganize: hasExplicitOptions ? Boolean(dirPhaseOpts.allow_rename || dirPhaseOpts.allow_move) : true,
          allowRename: hasExplicitOptions ? Boolean(dirPhaseOpts.allow_rename) : allowRename,
          allowSplit: hasExplicitOptions ? Boolean(dirPhaseOpts.allow_split) : undefined,
          allowMove: hasExplicitOptions ? Boolean(dirPhaseOpts.allow_move) : undefined,
          organizeOptions: hasExplicitOptions ? fullOrganizeOptions : undefined,
          projectRoot: String(data.project_root || bindingState.projectRoot || ''),
          active: true,
          files: mappedFiles,
          selectedDirs: hasSelectedDirs ? mappedFiles.map((d) => d.rel_path).filter((d) => d.length > 0) : null,
          currentIndex: 0,
          batchIndexInDir: 1,
          stagnationCount: 0,
          completedDirs: [],
          maxFiles: Number(data.max_files || 10),
          totalTargetFiles,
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
        if (hasSelectedDirs) {
          bindingTransport.getOrganizeTargets({ selected_dirs: selectedDirs }, handleOrganizeTargetsResponse);
        } else {
          bindingTransport.getOrganizeTargets(handleOrganizeTargetsResponse);
        }
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        notifyAutoSplitError('aiskel 階層整理エラー', (err && err.message) ? String(err.message) : '階層整理対象の取得に失敗しました');
        finish();
      }
    };
    const matchesSelectedDirs = (relPath) => {
      if (!hasSelectedDirs) return true;
      const normPath = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
      for (let i = 0; i < selectedDirs.length; i += 1) {
        const dir = String(selectedDirs[i] || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
        if (!dir || dir === '.') return true;
        if (normPath === dir || normPath.startsWith(dir + '/')) return true;
      }
      return false;
    };
    const beginSplitPhaseScan = () => {
      const canDispatchFile = (hasBindingTransport && typeof bindingTransport.getOrganizeFilePrompt === 'function')
        || (typeof hasHandoffTransport !== 'undefined' && hasHandoffTransport && typeof handoffTransport.createOrganizeFileHandoff === 'function')
        || (hasBindingTransport && typeof bindingTransport.requestOrganizeFileHandoff === 'function');
      if (!hasBindingTransport || typeof bindingTransport.getBloatTargets !== 'function' || !canDispatchFile) {
        beginOrganizeScan(Boolean(effAllowRename || effAllowMove));
        return;
      }
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'bloat_targets',
            label: 'コード分割対象スキャン中',
            detail: '未分析かつ文字数制限超過のファイルを降順で取得しています',
          })
        : 0;
      const handleSplitTargetsResponse = (res) => {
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
          showToast('コード分割対象取得エラー: ' + errMsg, true);
          finish();
          return;
        }
        const files = Array.isArray(data.files) ? data.files : [];
        const splitFiles = files
          .map((f) => ({
            rel_path: String((f && typeof f === 'object' ? f.rel_path : f) || '').trim(),
            lines: Number((f && f.lines) || 0),
            chars: Number((f && f.chars) || 0),
          }))
          .filter((f) => f.rel_path.length > 0 && matchesSelectedDirs(f.rel_path));
        if (!splitFiles.length) {
          if (effAllowRename || effAllowMove) {
            showToast('コード分割対象ファイルは0件のため、その他整理フェーズへ進みます', false);
            beginOrganizeScan(true);
            return;
          }
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('自動整理(コード分割): 未分析の分割対象ファイルは検出されませんでした', false);
          finish();
          return;
        }
        const nextState = {
          version: 1,
          mode: 'organize',
          organizeTargetKind: 'files',
          organizeOtherTargetKind: 'dirs',
          organizePhase: 'split',
          organizePhases: phaseSequence.slice(),
          allowReorganize: false,
          allowRename: false,
          allowSplit: true,
          allowMove: false,
          organizeOptions: fullOrganizeOptions,
          projectRoot: String(data.project_root || bindingState.projectRoot || ''),
          active: true,
          files: splitFiles,
          selectedFiles: splitFiles.map((f) => f.rel_path),
          selectedDirs: hasSelectedDirs ? selectedDirs.slice() : null,
          currentIndex: 0,
          batchIndexInDir: 1,
          stagnationCount: 0,
          completedDirs: [],
          maxFiles: splitFiles.length,
          totalTargetFiles: splitFiles.length,
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveAutoSplitState(nextState);
        syncAutoSplitUiState();
        if (phaseSequence.length > 1) {
          showToast('自動整理を開始します: 先にコード分割フェーズ (' + splitFiles.length + '件) を実行し、完了後にその他整理へ進みます', false);
        } else {
          showToast('自動整理(コード分割)を開始します: 対象 ' + splitFiles.length + '件を降順に処理します', false);
        }
        dispatchCurrentOrganizeFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
          if (!ok) {
            clearAutoSplitState();
            syncAutoSplitUiState();
          }
          finish();
        });
      };
      try {
        bindingTransport.getBloatTargets(handleSplitTargetsResponse);
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        notifyAutoSplitError('aiskel コード分割エラー', (err && err.message) ? String(err.message) : 'コード分割対象の取得に失敗しました');
        finish();
      }
    };
    try {
      if (hasExplicitOptions) {
        if (initialPhase === 'split') {
          beginSplitPhaseScan();
        } else {
          beginOrganizeScan(Boolean(effAllowRename || effAllowMove));
        }
      } else if (typeof bindingState.allowReorganize === 'boolean') {
        beginOrganizeScan(bindingState.allowReorganize);
      } else if (typeof bindingTransport.getAllowReorganize === 'function') {
        bindingTransport.getAllowReorganize((reorgRes) => {
          if (!isMonitoringActive()) {
            finish();
            return;
          }
          if (!reorgRes || !reorgRes.reachable) {
            showToast('VSCodeブリッジへ接続できませんでした', true);
            finish();
            return;
          }
          const reorgData = (reorgRes && reorgRes.data) || {};
          if (!reorgRes.connected) {
            const errMsg = (reorgData && reorgData.message) || reorgRes.error || ('HTTP ' + (reorgRes.status || '?'));
            showToast('階層整理許可設定の取得エラー: ' + errMsg, true);
            finish();
            return;
          }
          const fetchedAllow = typeof reorgData.allow_reorganize === 'boolean'
            ? reorgData.allow_reorganize
            : null;
          if (typeof fetchedAllow === 'boolean' && bindingState) {
            bindingState.allowReorganize = fetchedAllow;
          }
          beginOrganizeScan(fetchedAllow);
        });
      } else {
        beginOrganizeScan(false);
      }
    } catch (err) {
      notifyAutoSplitError('aiskel 階層整理エラー', (err && err.message) ? String(err.message) : '階層整理の開始に失敗しました');
      finish();
    }
  }

  function startAutoOrganizeFileMode(options, done) {
    startAutoOrganizeMode(options, done);
  }
