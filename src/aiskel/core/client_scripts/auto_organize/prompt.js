  let autoOrganizePromptInFlight = false;

  function normalizeOrganizePhaseValue(rawPhase) {
    if (typeof rawPhase !== 'string') return null;
    const cleaned = rawPhase.trim().toLowerCase();
    if (!cleaned) return null;
    if (cleaned === 'split') return 'split';
    if (cleaned === 'other' || cleaned === 'organize') return 'other';
    return null;
  }

  function buildAutoOrganizePhaseSequence(rawOptions) {
    const norm = normalizeAutoOrganizeOptions(rawOptions);
    const phases = [];
    if (norm.allowSplit === true) phases.push('split');
    if (norm.allowRename === true || norm.allowMove === true) phases.push('other');
    return phases;
  }

  function resolveNextAutoOrganizePhase(rawOptions, currentPhase) {
    const sequence = buildAutoOrganizePhaseSequence(rawOptions);
    if (!sequence.length) return null;
    const normalized = normalizeOrganizePhaseValue(currentPhase);
    if (!normalized) return sequence[0];
    const idx = sequence.indexOf(normalized);
    if (idx < 0 || idx + 1 >= sequence.length) return null;
    return sequence[idx + 1];
  }

  function resolvePhaseOrganizeOptions(rawOptions, phase) {
    const norm = normalizeAutoOrganizeOptions(rawOptions);
    const base = {
      allow_split: Boolean(norm.allowSplit),
      allow_rename: Boolean(norm.allowRename),
      allow_move: Boolean(norm.allowMove),
    };
    const normalized = normalizeOrganizePhaseValue(phase);
    if (normalized === 'split') {
      return {
        allow_split: base.allow_split,
        allow_rename: false,
        allow_move: false,
      };
    }
    if (normalized === 'other') {
      return {
        allow_split: false,
        allow_rename: base.allow_rename,
        allow_move: base.allow_move,
      };
    }
    return base;
  }

  function getAutoOrganizePhaseLabel(phase) {
    const normalized = normalizeOrganizePhaseValue(phase);
    if (normalized === 'split') return 'コード分割';
    if (normalized === 'other') return 'その他整理';
    return '自動整理';
  }

  function normalizeAutoOrganizeOptions(rawOptions) {
    const src = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {};
    const nested = src.organize_options && typeof src.organize_options === 'object' && !Array.isArray(src.organize_options)
      ? src.organize_options
      : (src.organizeOptions && typeof src.organizeOptions === 'object' && !Array.isArray(src.organizeOptions) ? src.organizeOptions : null);
    const pickBool = (keys) => {
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (typeof src[k] === 'boolean') return src[k];
      }
      if (nested) {
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (typeof nested[k] === 'boolean') return nested[k];
        }
      }
      return undefined;
    };
    const allowSplit = pickBool(['allow_split', 'allowSplit', 'code_split', 'codeSplit']);
    const allowRename = pickBool(['allow_rename', 'allowRename', 'rename_file', 'renameFile']);
    const allowMove = pickBool(['allow_move', 'allowMove', 'change_hierarchy', 'changeHierarchy']);
    const allowReorg = pickBool(['allow_reorganize', 'allowReorganize']);
    return { allowSplit, allowRename, allowMove, allowReorg };
  }

  function buildAutoOrganizePromptRequestPayload(options) {
    const src = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const norm = normalizeAutoOrganizeOptions(src);
    const explicitPhase = normalizeOrganizePhaseValue(src.organize_phase || src.organizePhase || src.phase);
    const hasSplitAndOther = norm.allowSplit === true && (norm.allowRename === true || norm.allowMove === true);
    // 複数オプション同時指定時はフェーズ未指定でもコード分割フェーズを優先する
    const resolvedPhase = explicitPhase
      || (hasSplitAndOther ? 'split' : (norm.allowSplit === true ? 'split' : (norm.allowSplit === false && (norm.allowRename === true || norm.allowMove === true) ? 'other' : null)));
    const payload = {};
    if (resolvedPhase) {
      payload.organize_phase = resolvedPhase;
    }
    if (explicitPhase || hasSplitAndOther) {
      const phaseOpts = resolvePhaseOrganizeOptions(norm, resolvedPhase);
      payload.allow_split = phaseOpts.allow_split;
      payload.allow_rename = phaseOpts.allow_rename;
      payload.allow_move = phaseOpts.allow_move;
      payload.organize_options = phaseOpts;
      payload.allow_reorganize = Boolean(phaseOpts.allow_rename || phaseOpts.allow_move);
    } else {
      if (typeof norm.allowSplit === 'boolean') payload.allow_split = norm.allowSplit;
      if (typeof norm.allowRename === 'boolean') payload.allow_rename = norm.allowRename;
      if (typeof norm.allowMove === 'boolean') payload.allow_move = norm.allowMove;
      if (typeof norm.allowSplit === 'boolean' && typeof norm.allowRename === 'boolean' && typeof norm.allowMove === 'boolean') {
        payload.organize_options = {
          allow_split: norm.allowSplit,
          allow_rename: norm.allowRename,
          allow_move: norm.allowMove,
        };
      }
      if (typeof norm.allowReorg === 'boolean') {
        payload.allow_reorganize = norm.allowReorg;
      } else if (payload.organize_options) {
        payload.allow_reorganize = Boolean(norm.allowRename || norm.allowMove);
      } else if (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean') {
        payload.allow_reorganize = bindingState.allowReorganize;
      }
    }
    const targetFile = src.target_file || src.targetFile;
    if (typeof targetFile === 'string' && targetFile.trim()) {
      payload.target_file = targetFile.trim();
    }
    const rawSelected = src.selected_files || src.selectedFiles || src.target_files || src.targetFiles;
    if (Array.isArray(rawSelected)) {
      payload.selected_files = rawSelected.map((f) => String(f || '').trim()).filter((f) => f.length > 0);
    }
    const rawIndex = typeof src.file_index === 'number' ? src.file_index : src.fileIndex;
    if (typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 1) {
      payload.file_index = Math.floor(rawIndex);
    }
    const rawTotal = typeof src.total_files === 'number' ? src.total_files : src.totalFiles;
    if (typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 1) {
      payload.total_files = Math.floor(rawTotal);
    }
    return payload;
  }

  function dispatchCurrentOrganizeFile(splitState, opts, done) {
    const finish = (ok, message) => {
      if (typeof done === 'function') done(Boolean(ok), message || '');
    };
    if (!splitState || !Array.isArray(splitState.files) || !splitState.files.length) {
      finish(false, '自動整理対象ファイル情報が不正です');
      return;
    }
    const fileIndex = Math.max(0, Math.floor(Number(splitState.currentIndex || 0)));
    const curEntry = splitState.files[fileIndex];
    const targetFile = String((curEntry && typeof curEntry === 'object' ? curEntry.rel_path : curEntry) || '').trim();
    if (!targetFile) {
      finish(false, '自動整理対象ファイルパスが不正です');
      return;
    }
    const isStateStillCurrent = () => {
      const raw = typeof readRawAutoSplitState === 'function' ? readRawAutoSplitState() : null;
      return Boolean(raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot);
    };
    const selectedFiles = splitState.files
      .map((f) => String((f && typeof f === 'object' ? f.rel_path : f) || '').trim())
      .filter((f) => f.length > 0);
    const totalFiles = selectedFiles.length || splitState.files.length;
    const rawOrgOpts = splitState.organizeOptions || {
      allow_split: Boolean(splitState.allowSplit),
      allow_rename: Boolean(splitState.allowRename),
      allow_move: Boolean(splitState.allowMove),
    };
    const phaseSequence = Array.isArray(splitState.organizePhases) && splitState.organizePhases.length
      ? splitState.organizePhases
      : buildAutoOrganizePhaseSequence(rawOrgOpts);
    const currentPhase = normalizeOrganizePhaseValue(splitState.organizePhase)
      || (phaseSequence.length ? phaseSequence[0] : null);
    const phaseOrgOpts = currentPhase
      ? resolvePhaseOrganizeOptions(rawOrgOpts, currentPhase)
      : rawOrgOpts;
    const phaseLabel = getAutoOrganizePhaseLabel(currentPhase);
    const stepPrefix = phaseSequence.length > 1
      ? ('自動整理[' + phaseLabel + ']')
      : (currentPhase === 'split' ? 'コード分割' : '自動整理');
    const reqPayload = buildAutoOrganizePromptRequestPayload({
      organize_options: phaseOrgOpts,
      organize_phase: currentPhase || undefined,
      target_file: targetFile,
      selected_files: selectedFiles,
      file_index: fileIndex + 1,
      total_files: totalFiles,
    });
    const canReuse = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
    const useCurrentTab = Boolean(opts && opts.allowCurrentEmptyTab) && canReuse;
    if (useCurrentTab) {
      if (!hasBindingTransport || typeof bindingTransport.getOrganizeFilePrompt !== 'function') {
        const msg = '単一ファイル自動整理プロンプト取得機能が利用できません';
        notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
        finish(false, msg);
        return;
      }
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'organize_file_prompt',
            label: stepPrefix + ' (' + (fileIndex + 1) + '/' + totalFiles + ')',
            detail: targetFile + ' の' + phaseLabel + 'プロンプトを生成しています',
          })
        : 0;
      try {
        bindingTransport.getOrganizeFilePrompt(reqPayload, (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          if (!isMonitoringActive()) {
            if (isStateStillCurrent()) {
              notifyAutoSplitError('aiskel 自動整理停止', 'タブ監視が無効になったためプロンプト取得を中断しました');
            }
            finish(false, '');
            return;
          }
          if (!isStateStillCurrent()) {
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            finish(false, '');
            return;
          }
          const data = (res && res.data) || {};
          if (!res || !res.reachable || !res.connected || !data.ok || !data.combined_text) {
            const errMsg = (data && data.message) || (res && res.error) || '単一ファイル自動整理プロンプトの取得に失敗しました';
            notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
            finish(false, errMsg);
            return;
          }
          if (typeof pasteSplitTextAndAutoRun !== 'function') {
            const msg = 'チャット欄への自動送信機能が利用できません';
            notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
            finish(false, msg);
            return;
          }
          const prevOverride = autoRunUserOverride;
          autoRunUserOverride = true;
          if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          const started = pasteSplitTextAndAutoRun(
            data.combined_text,
            'ORGANIZE_FILE::' + (currentPhase || 'default') + '::' + fileIndex + '::' + targetFile + '::' + Date.now(),
            {
              modeLabel: stepPrefix + ' (' + (fileIndex + 1) + '/' + totalFiles + ')',
              replaceExisting: true,
              isEmptyChat: true,
              resetConsecutiveCounter: fileIndex === 0,
              abortIf: () => typeof isAutoSplitActiveForCurrentProject === 'function' && !isAutoSplitActiveForCurrentProject(),
              onDone: (ok, msg) => {
                if (!ok) {
                  autoRunUserOverride = prevOverride;
                  if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
                  if (isStateStillCurrent() && msg) {
                    notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
                  }
                } else {
                  showToast('aiskel ' + stepPrefix + ' (' + (fileIndex + 1) + '/' + totalFiles + '): ' + targetFile + ' を送信しました', false);
                }
                finish(ok, msg);
              },
            }
          );
          if (!started) {
            autoRunUserOverride = prevOverride;
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            const msg = 'チャット欄への自動整理プロンプト送信を開始できませんでした';
            notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
            finish(false, msg);
          }
        });
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        const errMsg = (err && err.message) ? String(err.message) : '単一ファイル自動整理プロンプトの取得に失敗しました';
        notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
        finish(false, errMsg);
      }
      return;
    }
    const handoffFn = (typeof hasHandoffTransport !== 'undefined' && hasHandoffTransport && typeof handoffTransport.createOrganizeFileHandoff === 'function')
      ? handoffTransport.createOrganizeFileHandoff
      : ((hasBindingTransport && typeof bindingTransport.requestOrganizeFileHandoff === 'function') ? bindingTransport.requestOrganizeFileHandoff : null);
    if (typeof handoffFn !== 'function') {
      const msg = '単一ファイル自動整理の新規タブ引き継ぎ機能が利用できません';
      notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', msg, msg);
      finish(false, msg);
      return;
    }
    const handoffPayload = Object.assign({}, reqPayload, {
      new_chat_url: typeof buildSameAccountNewChatUrl === 'function' ? buildSameAccountNewChatUrl(window.location.href) : window.location.href,
      source_command_notice: opts && opts.prevApplyNotice ? String(opts.prevApplyNotice) : '',
      source_command_is_error: Boolean(opts && opts.prevApplyIsError),
    });
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'organize_file_handoff',
          label: stepPrefix + ' (' + (fileIndex + 1) + '/' + totalFiles + ')',
          detail: targetFile + ' の' + phaseLabel + '次タブ引き継ぎを準備しています',
        })
      : 0;
    try {
      handoffFn(handoffPayload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          if (isStateStillCurrent()) {
            notifyAutoSplitError('aiskel 自動整理停止', 'タブ監視が無効になったため次ファイルへの引き継ぎを中断しました');
          }
          finish(false, 'タブ監視が無効になったため引き継ぎを中断しました');
          return;
        }
        if (!isStateStillCurrent()) {
          if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok) {
          const errMsg = (data && data.message) || (res && res.error) || '次ファイルの自動整理引き継ぎに失敗しました';
          notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel ' + stepPrefix + ' (' + (fileIndex + 1) + '/' + totalFiles + '): ' + targetFile + ' を新タブで開始します', false);
        finish(true, '');
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '次ファイルの自動整理引き継ぎに失敗しました';
      notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
      finish(false, errMsg);
    }
  }

  function runAutoOrganizePromptRequest(optionsOrDone, maybeDone, modeConfig) {
    const hasOptions = typeof optionsOrDone === 'object' && optionsOrDone !== null;
    const opts = hasOptions ? optionsOrDone : {};
    const done = hasOptions ? maybeDone : optionsOrDone;
    const insertOnly = Boolean(modeConfig && modeConfig.insertOnly);
    let settled = false;
    const finish = (ok, message, releaseLock, data) => {
      if (settled) return;
      settled = true;
      if (releaseLock) {
        autoOrganizePromptInFlight = false;
      }
      if (typeof done === 'function') done(Boolean(ok), message || '', data || null);
    };
    if (autoOrganizePromptInFlight || autoSplitStartInFlight) {
      finish(false, '自動整理を実行中です', false, null);
      return;
    }
    if (!bindingState || !bindingState.connected) {
      showToast('VSCodeブリッジへ接続されていないため自動整理を実行できません', true);
      finish(false, 'VSCodeブリッジへ接続されていません', false, null);
      return;
    }
    if (!insertOnly && !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ自動整理を実行できます', true);
      finish(false, 'VSCodeと紐づけ中のタブでのみ実行できます', false, null);
      return;
    }
    if (!hasBindingTransport || typeof bindingTransport.getAutoOrganizePrompt !== 'function') {
      showToast('自動整理プロンプト取得機能が利用できません', true);
      finish(false, '自動整理プロンプト取得機能が利用できません', false, null);
      return;
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      showToast('aiskel 新規タブ引き継ぎ処理中のため開始をスキップしました', true);
      finish(false, '新規タブ引き継ぎ処理中のためスキップしました', false, null);
      return;
    }
    if (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) {
      finish(false, '送信前の挿入処理を実行中です', false, null);
      return;
    }
    if (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) {
      finish(false, '要約とプロンプトを挿入中です', false, null);
      return;
    }
    if (!insertOnly && typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は自動整理を開始できません', true);
      finish(false, '設定推論モードの実行中です', false, null);
      return;
    }
    if (!insertOnly && typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
      showToast('別の自動整理モードがすでに実行中です', true);
      finish(false, '別の自動整理モードが実行中です', false, null);
      return;
    }
    const reqPayload = buildAutoOrganizePromptRequestPayload(opts);
    const reqPhaseLabel = getAutoOrganizePhaseLabel(reqPayload.organize_phase);
    autoOrganizePromptInFlight = true;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'auto_organize_prompt',
          label: reqPhaseLabel + 'プロンプト生成 (aiskel)',
          detail: 'オプションに応じた' + reqPhaseLabel + 'プロンプトを準備しています',
        })
      : 0;
    try {
      bindingTransport.getAutoOrganizePrompt(reqPayload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        // 未紐づけタブでも挿入専用(insertOnly)は許可し、開始(start)のみ監視有効を必須とする
        if (!insertOnly && !isMonitoringActive()) {
          finish(false, 'タブ監視が無効になったため中断しました', true, null);
          return;
        }
        if (insertOnly && (!bindingState || !bindingState.connected)) {
          finish(false, 'VSCodeブリッジへの接続が切断されました', true, null);
          return;
        }
        if (!res || !res.reachable) {
          showToast('VSCodeブリッジへ接続できませんでした', true);
          finish(false, 'VSCodeブリッジへ接続できませんでした', true, null);
          return;
        }
        const data = res.data || {};
        if (!res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          showToast('自動整理プロンプト取得エラー: ' + errMsg, true);
          finish(false, errMsg, true, data);
          return;
        }
        const forceAutoRun = opts.autoRun === true || opts.auto_run === true;
        const disableAutoRun = insertOnly || opts.autoRun === false || opts.auto_run === false;
        const canAutoRun = !disableAutoRun
          && typeof pasteSplitTextAndAutoRun === 'function'
          && typeof autoRunAllowed !== 'undefined' && autoRunAllowed
          && (forceAutoRun || (typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled()));
        if (canAutoRun) {
          const prevOverride = autoRunUserOverride;
          if (forceAutoRun) {
            autoRunUserOverride = true;
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          }
          const isEmptyChat = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
          const started = pasteSplitTextAndAutoRun(
            data.combined_text,
            'AUTO_ORGANIZE::' + Date.now(),
            {
              modeLabel: '自動整理',
              replaceExisting: Boolean(opts.replaceExisting || isEmptyChat),
              isEmptyChat,
              resetConsecutiveCounter: true,
              onDone: (ok, msg) => {
                if (!ok && forceAutoRun) {
                  autoRunUserOverride = prevOverride;
                  if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
                }
                if (ok) {
                  showToast('aiskel 自動整理プロンプトを送信しました', false);
                } else if (msg) {
                  showToast('aiskel 自動整理: ' + msg, true);
                }
                finish(ok, msg, true, data);
              },
            }
          );
          if (!started) {
            if (forceAutoRun) {
              autoRunUserOverride = prevOverride;
              if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            }
            finish(false, 'チャット欄への自動整理プロンプト送信を開始できませんでした', true, data);
          }
          return;
        }
        if (typeof pasteSummaryAndPromptToChat !== 'function') {
          showToast('チャット欄への挿入処理を実行できませんでした', true);
          finish(false, 'チャット欄への挿入処理を実行できませんでした', true, data);
          return;
        }
        const pasted = pasteSummaryAndPromptToChat(data.combined_text, {
          onDone: (ok, msg) => {
            finish(ok, msg, true, data);
          },
        });
        if (!pasted) {
          finish(false, 'チャット欄への挿入を開始できませんでした', true, data);
        }
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '自動整理プロンプトの取得に失敗しました';
      showToast('自動整理エラー: ' + errMsg, true);
      finish(false, errMsg, true, null);
    }
  }

  function insertAutoOrganizePrompt(optionsOrDone, maybeDone) {
    runAutoOrganizePromptRequest(optionsOrDone, maybeDone, { insertOnly: true });
  }

  function startAutoOrganizePromptMode(optionsOrDone, maybeDone) {
    runAutoOrganizePromptRequest(optionsOrDone, maybeDone, { insertOnly: false });
  }
