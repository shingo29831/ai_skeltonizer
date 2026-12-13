  const AUTO_SPLIT_STORAGE_KEY = 'aiskel_auto_split_state_v1';
  const MAX_AUTO_SPLIT_APPLY_RETRIES = 2;
  const AUTO_SPLIT_STALE_MS = 12 * 60 * 60 * 1000;
  const BUNDLE_ONLY_INPUT_RE = /^<ai_architecture_bundle>[\s\S]*<\/ai_architecture_bundle>$/;
  let autoSplitStartInFlight = false;
  let autoSplitAdvanceInFlight = false;

  function readRawAutoSplitState() {
    try {
      const raw = window.localStorage.getItem(AUTO_SPLIT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.active) return null;
      if (!Array.isArray(parsed.files) || !parsed.files.length) return null;
      const idx = Number(parsed.currentIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= parsed.files.length) return null;
      const curItem = parsed.files[idx];
      if (!curItem || typeof curItem !== 'object' || typeof curItem.rel_path !== 'string' || !curItem.rel_path) return null;
      const updatedAt = Number(parsed.updatedAt || 0);
      if (!updatedAt || (Date.now() - updatedAt) > AUTO_SPLIT_STALE_MS) {
        window.localStorage.removeItem(AUTO_SPLIT_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (_e) {
      return null;
    }
  }

  function saveAutoSplitState(state) {
    try {
      window.localStorage.setItem(AUTO_SPLIT_STORAGE_KEY, JSON.stringify(state));
    } catch (_e) {}
  }

  function clearAutoSplitState() {
    try {
      window.localStorage.removeItem(AUTO_SPLIT_STORAGE_KEY);
    } catch (_e) {}
  }

  function notifyAutoSplitError(title, message, detail) {
    if (typeof reportBridgeError === 'function') {
      reportBridgeError(title, message, detail || message);
    } else if (typeof showToast === 'function') {
      showToast(title + ': ' + message, true);
    }
  }

  function getActiveAutoSplitStateForCurrentProject() {
    const state = readRawAutoSplitState();
    if (!state) return null;
    if (!bindingState || !bindingState.connected || !bindingState.projectRoot) return null;
    if (state.projectRoot !== bindingState.projectRoot) return null;
    return state;
  }

  function isAutoSplitActiveForCurrentProject() {
    return Boolean(getActiveAutoSplitStateForCurrentProject());
  }

  function isOrganizeModeState(state) {
    return Boolean(state && state.mode === 'organize');
  }

  function resolveCurrentAllowReorganize(fallbackState) {
    if (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean') {
      return bindingState.allowReorganize;
    }
    if (fallbackState && typeof fallbackState.allowReorganize === 'boolean') {
      return fallbackState.allowReorganize;
    }
    return null;
  }

  function getAutoSplitSummaryForUi() {
    const state = getActiveAutoSplitStateForCurrentProject();
    if (!state) {
      return {
        autoSplitActive: false,
        autoOrganizeMode: 'split',
        autoOrganizeAllowRename: false,
        autoOrganizeCurrentFileCount: 0,
        autoOrganizeTotalFileCount: 0,
        autoOrganizeBatchIndex: 0,
        autoSplitCurrentIndex: 0,
        autoSplitTotalCount: 0,
        autoSplitCurrentFile: '',
      };
    }
    const cur = state.files[state.currentIndex] || {};
    const organizeMode = isOrganizeModeState(state);
    return {
      autoSplitActive: true,
      autoOrganizeMode: organizeMode ? 'organize' : 'split',
      autoOrganizeAllowRename: Boolean(state.allowRename),
      autoOrganizeCurrentFileCount: organizeMode ? Number(cur.file_count || 0) : 0,
      autoOrganizeTotalFileCount: organizeMode ? Number(state.totalTargetFiles || 0) : 0,
      autoOrganizeBatchIndex: organizeMode ? Number(state.batchIndexInDir || 1) : 0,
      autoSplitCurrentIndex: state.currentIndex,
      autoSplitTotalCount: state.files.length,
      autoSplitCurrentFile: String(cur.rel_path || ''),
    };
  }

  function syncAutoSplitUiState() {
    const summary = getAutoSplitSummaryForUi();
    bindingState = Object.assign({}, bindingState, summary, {
      autoRunEnabled: isAutoRunEffectiveEnabled(),
    });
    if (bindingUi && typeof bindingUi.render === 'function') {
      bindingUi.render(bindingState);
    }
  }

  function canReuseCurrentTabForSplitStart() {
    if (typeof isChatConversationEmpty !== 'function' || !isChatConversationEmpty()) return false;
    if (typeof findPromptInputElement !== 'function') return false;
    const inputEl = findPromptInputElement();
    if (!inputEl) return false;
    if (typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl)) return true;
    const trimmed = typeof getEditableInputText === 'function' ? getEditableInputText(inputEl).trim() : '';
    return BUNDLE_ONLY_INPUT_RE.test(trimmed);
  }

  function scheduleAutoSplitRun(commandsKey, pasteMeta, options) {
    if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
      return false;
    }
    const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
    const turnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isNewChatHandoff: Boolean(options && options.isEmptyChat),
      allowBackgroundDomSubmit: true,
      domPasteVerified: true,
      resetConsecutiveCounter: Boolean(options && options.resetConsecutiveCounter),
      modelTurnRefs: turnCtx.modelTurns.slice(),
      modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(turnCtx),
      userTurnCountBefore: turnCtx.userTurnCount,
      commandsKey: String(commandsKey || ('SPLIT::' + Date.now())),
      pasteSeqBefore: pasteEventSeq,
      inputTextBefore: preSnap ? preSnap.text : '',
      chipCountBefore: preSnap ? preSnap.chipCount : 0,
      chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
      hadContentBefore: preSnap ? preSnap.hasContent : false,
      responsePasted: true,
      commandOk: true,
    };
    const syntheticResponse = {
      pasted: true,
      auto_run: isAutoRunEffectiveEnabled(),
      auto_run_allowed: autoRunAllowed,
    };
    if (typeof isInferring === 'function' && isInferring()) {
      return false;
    }
    if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
      return false;
    }
    scheduleAutoRunAfterPaste(dispatchCtx);
    return true;
  }

  function pasteSplitTextAndAutoRun(textToPaste, commandsKey, options) {
    const opts = options || {};
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    const customAbortIf = typeof opts.abortIf === 'function' ? opts.abortIf : null;
    if (typeof waitAndPasteText !== 'function') {
      return false;
    }
    return waitAndPasteText({
      textToPaste,
      priority: 'normal',
      timeoutMs: SUMMARY_PROMPT_PASTE_TIMEOUT_MS,
      settleMs: 120,
      requireEmptyInput: false,
      replaceExisting: Boolean(opts.replaceExisting),
      exactDuplicateCheck: true,
      abortIf: () => !isMonitoringActive() || Boolean(customAbortIf && customAbortIf()),
      onAborted: () => {
        if (onDone) onDone(false, '挿入が中断されました');
      },
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブの紐づけが解除されました');
          return;
        }
        if (customAbortIf && customAbortIf()) {
          if (onDone) onDone(false, '挿入が中断されました');
          return;
        }
        const scheduled = scheduleAutoSplitRun(commandsKey, pasteMeta, {
          isEmptyChat: Boolean(opts.isEmptyChat),
          resetConsecutiveCounter: Boolean(opts.resetConsecutiveCounter),
        });
        if (!scheduled) {
          const autoRunDisabled = (typeof autoRunAllowed !== 'undefined' && !autoRunAllowed)
            || (typeof isAutoRunEffectiveEnabled === 'function' && !isAutoRunEffectiveEnabled());
          const inferringNow = typeof isInferring === 'function' && isInferring();
          const reason = inferringNow
            ? '別の推論が進行中のため自動送信をスケジュールできませんでした'
            : (autoRunDisabled
              ? '自動送信が無効化されているため自動送信をスケジュールできませんでした'
              : '自動送信のスケジュールに失敗しました');
          if (onDone) onDone(false, reason);
          return;
        }
        if (onDone) onDone(true, '');
      },
      onTimeout: (timeoutInfo) => {
        const label = String(opts.modeLabel || '自動分割');
        const diag = (timeoutInfo && timeoutInfo.diagMessage) ? String(timeoutInfo.diagMessage) : 'チャット入力欄が見つかりませんでした';
        showToast('aiskel ' + label + 'の貼付がタイムアウトしました: ' + diag, true);
        if (onDone) onDone(false, diag);
      },
      onVerifyFailed: () => {
        const label = String(opts.modeLabel || '自動分割');
        showToast('aiskel ' + label + 'プロンプトの挿入を確認できませんでした', true);
        if (onDone) onDone(false, 'チャット欄への挿入を確認できませんでした');
      },
    });
  }

  function buildSplitTargetRequestPayload(splitState) {
    const target = splitState.files[splitState.currentIndex];
    const currentAllowReorg = resolveCurrentAllowReorganize(splitState);
    const attachOrganizeOptions = (payload) => {
      const normalizedPhase = typeof normalizeOrganizePhaseValue === 'function'
        ? normalizeOrganizePhaseValue(splitState.organizePhase)
        : (typeof splitState.organizePhase === 'string' && splitState.organizePhase.trim() ? splitState.organizePhase.trim().toLowerCase() : null);
      if (normalizedPhase) {
        payload.organize_phase = normalizedPhase;
      }
      if (splitState.organizeOptions && typeof splitState.organizeOptions === 'object') {
        // フェーズ指定時は全オプションではなく現在フェーズ特化オプションを送信する
        const resolvedOpts = (normalizedPhase && typeof resolvePhaseOrganizeOptions === 'function')
          ? resolvePhaseOrganizeOptions(splitState.organizeOptions, normalizedPhase)
          : Object.assign({}, splitState.organizeOptions);
        payload.organize_options = resolvedOpts;
        payload.allow_split = Boolean(resolvedOpts.allow_split);
        payload.allow_rename = Boolean(resolvedOpts.allow_rename);
        payload.allow_move = Boolean(resolvedOpts.allow_move);
        payload.allow_reorganize = Boolean(resolvedOpts.allow_rename || resolvedOpts.allow_move);
      } else {
        if (typeof splitState.allowSplit === 'boolean') {
          payload.allow_split = splitState.allowSplit;
        }
        if (typeof splitState.allowMove === 'boolean') {
          payload.allow_move = splitState.allowMove;
        }
      }
      return payload;
    };
    if (isOrganizeModeState(splitState)) {
      const payload = {
        target_dir: target.rel_path,
        file_count: target.file_count,
        max_files: splitState.maxFiles,
        dir_index: splitState.currentIndex + 1,
        total_dirs: splitState.files.length,
        total_target_files: splitState.totalTargetFiles,
        batch_index: Number(splitState.batchIndexInDir || 1),
        allow_rename: Boolean(splitState.allowRename),
      };
      if (typeof currentAllowReorg === 'boolean') {
        payload.allow_reorganize = currentAllowReorg;
      }
      attachOrganizeOptions(payload);
      if (Array.isArray(splitState.selectedDirs) && splitState.selectedDirs.length) {
        payload.selected_dirs = splitState.selectedDirs;
      }
      return payload;
    }
    const payload = {
      target_file: target.rel_path,
      lines: target.lines,
      chars: target.chars,
      max_lines: splitState.maxLines,
      max_chars: splitState.maxChars,
      file_index: splitState.currentIndex + 1,
      total_files: splitState.files.length,
    };
    if (typeof currentAllowReorg === 'boolean') {
      payload.allow_reorganize = currentAllowReorg;
    }
    if (typeof splitState.allowRename === 'boolean') {
      payload.allow_rename = splitState.allowRename;
    }
    attachOrganizeOptions(payload);
    if (Array.isArray(splitState.selectedFiles) && splitState.selectedFiles.length) {
      payload.selected_files = splitState.selectedFiles;
    }
    return payload;
  }
