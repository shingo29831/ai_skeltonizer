function updateMaxTabsControls(connected, binding) {
  popupConnected = Boolean(connected);
  if (connected && typeof binding.patch_handoff_max_tabs === 'number') {
    currentMaxAutoTabs = Math.max(0, Math.min(999, Math.floor(binding.patch_handoff_max_tabs)));
    if (document.activeElement !== maxTabsInput) {
      maxTabsInput.value = String(currentMaxAutoTabs);
    }
    remainTabsLabel.textContent = typeof binding.remaining_auto_tabs === 'number' ? '(残: ' + binding.remaining_auto_tabs + ')' : '';
  } else {
    remainTabsLabel.textContent = '';
  }
  const disabled = !connected || maxTabsUpdating;
  maxTabsInput.disabled = disabled;
  maxTabsDecBtn.disabled = disabled || currentMaxAutoTabs <= 0;
  maxTabsIncBtn.disabled = disabled || currentMaxAutoTabs >= 999;
}

function updateOpenNewTabControls(connected, binding, storedVal) {
  popupConnected = Boolean(connected);
  if (!openNewTabCheckbox || !openNewTabStatus) return;
  const bindingVal = (connected && binding)
    ? (typeof binding.patch_handoff_open_new_tab === 'boolean'
      ? binding.patch_handoff_open_new_tab
      : (typeof binding.open_new_tab === 'boolean' ? binding.open_new_tab : undefined))
    : undefined;
  if (typeof bindingVal === 'boolean') {
    currentOpenNewTab = bindingVal;
  } else if (typeof storedVal === 'boolean') {
    currentOpenNewTab = storedVal;
  }
  if (!openNewTabUpdating) {
    openNewTabCheckbox.checked = Boolean(currentOpenNewTab);
  }
  openNewTabCheckbox.disabled = openNewTabUpdating;
  if (openNewTabUpdating) {
    openNewTabStatus.textContent = '更新中...';
  } else if (!connected) {
    openNewTabStatus.textContent = currentOpenNewTab ? '新タブ (未接続)' : '同一タブ (未接続)';
  } else {
    openNewTabStatus.textContent = currentOpenNewTab ? '新タブ' : '同一タブ';
  }
}

async function submitOpenNewTab(nextChecked) {
  if (openNewTabUpdating) return;
  openNewTabUpdating = true;
  // 先行refresh結果による切替直後のUI上書きを防止
  ++refreshSeq;
  const nextValue = Boolean(nextChecked);
  const prevValue = currentOpenNewTab;
  currentOpenNewTab = nextValue;
  updateOpenNewTabControls(popupConnected, { patch_handoff_open_new_tab: nextValue });
  const prevStored = await readStoredOpenNewTabState();
  await writeStoredOpenNewTab(nextValue, true);
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_HANDOFF_OPEN_NEW_TAB',
    patch_handoff_open_new_tab: nextValue,
    open_new_tab: nextValue,
    prev_stored: prevStored,
  });
  openNewTabUpdating = false;
  let hadError = false;
  if (res && res.connected) {
    const confirmed = (res.data && typeof res.data.patch_handoff_open_new_tab === 'boolean')
      ? res.data.patch_handoff_open_new_tab
      : ((res.data && typeof res.data.open_new_tab === 'boolean') ? res.data.open_new_tab : nextValue);
    currentOpenNewTab = confirmed;
    await writeStoredOpenNewTab(confirmed, false);
    updateOpenNewTabControls(true, Object.assign({}, res.data || {}, { patch_handoff_open_new_tab: confirmed }));
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    await restoreStoredOpenNewTabState(prevStored);
    const restoredVal = await readStoredOpenNewTab();
    const rollbackVal = typeof restoredVal === 'boolean' ? restoredVal : prevValue;
    currentOpenNewTab = rollbackVal;
    updateOpenNewTabControls(false, {}, rollbackVal);
    errorBox.hidden = false;
    errorBox.textContent = (res && res.error) ? String(res.error) : '新タブ開閉設定の更新に失敗しました';
  } else {
    updateOpenNewTabControls(false, {}, nextValue);
  }
  await refresh({ preserveError: hadError });
}

function updateAllowReorganizeControls(connected, binding, storedVal) {
  popupConnected = Boolean(connected);
  if (connected && binding && typeof binding.allow_reorganize === 'boolean') {
    currentAllowReorganize = binding.allow_reorganize;
  } else if (typeof storedVal === 'boolean') {
    currentAllowReorganize = storedVal;
  }
  if (!allowReorganizeUpdating) {
    allowReorganizeCheckbox.checked = Boolean(currentAllowReorganize);
  }
  allowReorganizeCheckbox.disabled = allowReorganizeUpdating;
  if (allowReorganizeUpdating) {
    allowReorganizeStatus.textContent = '更新中...';
  } else if (!connected) {
    allowReorganizeStatus.textContent = currentAllowReorganize ? '許可 (未接続)' : '禁止 (未接続)';
  } else {
    allowReorganizeStatus.textContent = currentAllowReorganize ? '許可' : '禁止';
  }
}

async function submitAllowReorganize(nextChecked) {
  if (allowReorganizeUpdating) return;
  allowReorganizeUpdating = true;
  const nextValue = Boolean(nextChecked);
  const prevValue = currentAllowReorganize;
  currentAllowReorganize = nextValue;
  updateAllowReorganizeControls(popupConnected, { allow_reorganize: nextValue });
  // 即時永続化前に変更前状態を退避し、ブリッジエラー時のロールバックを正確に保つ
  const prevStored = await readStoredAllowReorganizeState();
  await writeStoredAllowReorganize(nextValue, true);
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_REORGANIZE_OPTION',
    allow_reorganize: nextValue,
    prev_stored: prevStored,
  });
  allowReorganizeUpdating = false;
  let hadError = false;
  if (res && res.connected) {
    const confirmed = (res.data && typeof res.data.allow_reorganize === 'boolean')
      ? res.data.allow_reorganize
      : nextValue;
    currentAllowReorganize = confirmed;
    updateAllowReorganizeControls(true, Object.assign({}, res.data || {}, { allow_reorganize: confirmed }));
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    // ストレージのdirty状態復元はバックグラウンド層の結果を参照して誤消去を防止
    const restoredVal = await readStoredAllowReorganize();
    const rollbackVal = typeof restoredVal === 'boolean' ? restoredVal : prevValue;
    currentAllowReorganize = rollbackVal;
    updateAllowReorganizeControls(false, {}, rollbackVal);
    errorBox.hidden = false;
    errorBox.textContent = (res && res.error) ? String(res.error) : '階層構造・ファイル名変更許可の更新に失敗しました';
  } else {
    updateAllowReorganizeControls(false, {}, nextValue);
  }
  await refresh({ preserveError: hadError });
}

function updateAllowAllCommandsControls(connected, binding, storedVal) {
  if (!allowAllCommandsCheckbox || !allowAllCommandsStatus) return;
  popupConnected = Boolean(connected);
  if (connected && binding && typeof binding.allow_all_commands === 'boolean') {
    currentAllowAllCommands = binding.allow_all_commands;
  } else if (typeof storedVal === 'boolean') {
    currentAllowAllCommands = storedVal;
  }
  if (!allowAllCommandsUpdating) {
    allowAllCommandsCheckbox.checked = Boolean(currentAllowAllCommands);
  }
  allowAllCommandsCheckbox.disabled = allowAllCommandsUpdating;
  if (allowAllCommandsUpdating) {
    allowAllCommandsStatus.textContent = '更新中...';
  } else if (!connected) {
    allowAllCommandsStatus.textContent = currentAllowAllCommands ? '許可 (未接続)' : '確認 (未接続)';
  } else {
    allowAllCommandsStatus.textContent = currentAllowAllCommands ? '許可' : '確認';
  }
}

async function submitAllowAllCommands(nextChecked) {
  if (allowAllCommandsUpdating) return;
  allowAllCommandsUpdating = true;
  // 先行refresh結果による切替直後のUI上書きを防止
  ++refreshSeq;
  const nextValue = Boolean(nextChecked);
  const prevValue = currentAllowAllCommands;
  currentAllowAllCommands = nextValue;
  updateAllowAllCommandsControls(popupConnected, { allow_all_commands: nextValue });
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_ALLOW_ALL_COMMANDS',
    allow_all_commands: nextValue,
  });
  allowAllCommandsUpdating = false;
  let hadError = false;
  if (res && res.connected) {
    const confirmed = (res.data && typeof res.data.allow_all_commands === 'boolean')
      ? res.data.allow_all_commands
      : nextValue;
    currentAllowAllCommands = confirmed;
    updateAllowAllCommandsControls(true, Object.assign({}, res.data || {}, { allow_all_commands: confirmed }));
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    const restoredVal = await readStoredAllowAllCommands();
    const rollbackVal = typeof restoredVal === 'boolean' ? restoredVal : prevValue;
    currentAllowAllCommands = rollbackVal;
    updateAllowAllCommandsControls(false, {}, rollbackVal);
    errorBox.hidden = false;
    errorBox.textContent = (res && res.error) ? String(res.error) : '任意コマンド実行許可の更新に失敗しました';
  } else {
    updateAllowAllCommandsControls(false, {}, nextValue);
  }
  await refresh({ preserveError: hadError });
}

function updateAppModeControls(connected, modeSource, storedMode) {
  popupConnected = Boolean(connected);
  const src = modeSource && typeof modeSource === 'object' ? modeSource : {};
  if (Array.isArray(src.modes) || Array.isArray(src.supported_modes)) {
    availableAppModes = normalizeAppModeList(src.modes, src.supported_modes);
  }
  const incomingMode = normalizeAppModeValue(src.current_mode || src.mode, availableAppModes);
  if (connected && incomingMode) {
    currentAppMode = incomingMode;
  } else {
    const normalizedStored = normalizeAppModeValue(storedMode, availableAppModes);
    if (normalizedStored) {
      currentAppMode = normalizedStored;
    } else if (incomingMode) {
      currentAppMode = incomingMode;
    }
  }
  const explicitLabel = (incomingMode === currentAppMode && typeof src.mode_label === 'string' && src.mode_label.trim())
    ? src.mode_label.trim()
    : null;
  const displayLabel = getAppModeDisplayLabel(currentAppMode, availableAppModes, explicitLabel);
  if (modeCurrentLabel) {
    modeCurrentLabel.textContent = displayLabel;
    modeCurrentLabel.dataset.mode = currentAppMode;
    const classSuffix = currentAppMode.replace(/[^a-z0-9_-]/g, '');
    modeCurrentLabel.className = classSuffix ? ('mode-current-pill is-' + classSuffix) : 'mode-current-pill';
    modeCurrentLabel.title = '現在の動作モード: ' + displayLabel + ' (' + currentAppMode + ')';
  }
  const disableArrows = appModeUpdating || availableAppModes.length <= 1;
  if (modePrevBtn) modePrevBtn.disabled = disableArrows;
  if (modeNextBtn) modeNextBtn.disabled = disableArrows;
  if (modeStatusLabel) {
    if (appModeUpdating) {
      modeStatusLabel.textContent = '切替中...';
    } else if (!connected) {
      modeStatusLabel.textContent = '(未接続)';
    } else {
      modeStatusLabel.textContent = '';
    }
  }
}

function computeCycledAppMode(step) {
  const list = availableAppModes.length > 0 ? availableAppModes : DEFAULT_APP_MODES;
  const idx = list.findIndex((item) => item && item.mode === currentAppMode);
  const baseIdx = idx >= 0 ? idx : 0;
  const delta = Number.isFinite(step) ? Math.trunc(step) : 1;
  const nextIdx = ((baseIdx + delta) % list.length + list.length) % list.length;
  return list[nextIdx].mode;
}

async function submitAppModeCycle(step) {
  if (appModeUpdating || availableAppModes.length <= 1) return;
  appModeUpdating = true;
  // 進行中の先行refresh結果で切替直後のUI表示が上書きされるのを防ぐ
  ++refreshSeq;
  const prevMode = currentAppMode;
  const nextMode = computeCycledAppMode(step);
  const direction = step < 0 ? 'prev' : 'next';
  currentAppMode = nextMode;
  updateAppModeControls(popupConnected, { current_mode: nextMode });
  // 即時永続化前に変更前状態を退避し、ブリッジエラー時のロールバックを正確に保つ
  const prevStored = await readStoredAppModeState();
  await writeStoredAppMode(nextMode, true);
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_APP_MODE',
    mode: nextMode,
    direction,
    step: step < 0 ? -1 : 1,
    prev_stored: prevStored,
  });
  appModeUpdating = false;
  let hadError = false;
  if (res && res.connected) {
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    if (Array.isArray(data.modes) || Array.isArray(data.supported_modes)) {
      availableAppModes = normalizeAppModeList(data.modes, data.supported_modes);
    }
    const confirmed = normalizeAppModeValue(data.current_mode || data.mode || res.mode, availableAppModes) || nextMode;
    currentAppMode = confirmed;
    await writeStoredAppMode(confirmed, false);
    updateAppModeControls(true, Object.assign({}, data, { current_mode: confirmed }));
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    await restoreStoredAppModeState(prevStored);
    const restoredMode = await readStoredAppMode();
    const rollbackMode = normalizeAppModeValue(restoredMode, availableAppModes) || prevMode;
    currentAppMode = rollbackMode;
    updateAppModeControls(false, {}, rollbackMode);
    errorBox.hidden = false;
    errorBox.textContent = (res && res.error) ? String(res.error) : '動作モードの切替に失敗しました';
  } else {
    updateAppModeControls(false, {}, nextMode);
  }
  await refresh({ preserveError: hadError });
}

function updateCommandControls(connected, binding) {
  popupConnected = Boolean(connected);
  const cwd = popupConnected ? String((binding && (binding.command_cwd || binding.project_root)) || '') : '';
  cmdCwdEl.textContent = cwd ? ('実行パス: ' + cwd) : '実行パス: 未接続';
  cmdCwdEl.title = cwd;
  const disabled = !popupConnected || cmdRunning;
  cmdInput.disabled = disabled;
  cmdRunBtn.disabled = disabled;
  cmdRunBtn.textContent = cmdRunning ? '実行中...' : '実行';
}

async function runCustomCommand() {
  if (!popupConnected || cmdRunning) return;
  const command = cmdInput.value.trim();
  if (!command) return;
  cmdRunning = true;
  updateCommandControls(popupConnected, { command_cwd: cmdCwdEl.title });
  renderExecutionState({ running: true, command, kind: 'run_command', started_at: Date.now(), elapsed_ms: 0, count: 1, commands: [{ command }] });
  const res = await sendRuntimeMessage({ type: 'AISKEL_RUN_COMMAND', payload: { command } });
  cmdRunning = false;
  updateCommandControls(popupConnected, { command_cwd: cmdCwdEl.title });
  const data = (res && res.data) || {};
  cmdResultBox.hidden = false;
  if (res && res.reachable && res.status >= 200 && res.status < 300 && typeof data.exit_code === 'number') {
    if (data.cwd) {
      cmdCwdEl.textContent = '実行パス: ' + data.cwd;
      cmdCwdEl.title = data.cwd;
    }
    const isOk = data.exit_code === 0;
    cmdStatusEl.className = isOk ? 'cmd-status-ok' : 'cmd-status-err';
    cmdStatusEl.textContent = data.timed_out
      ? 'タイムアウト'
      : (isOk ? '成功 (exit 0)' : '失敗 (exit ' + data.exit_code + ')');
    cmdOutputEl.textContent = data.output ? String(data.output) : (data.message ? String(data.message) : '(出力なし)');
  } else {
    cmdStatusEl.className = 'cmd-status-err';
    cmdStatusEl.textContent = '実行エラー';
    cmdOutputEl.textContent = String((data && data.message) || (res && res.error) || 'ブリッジへの送信に失敗しました');
    if (!res || !res.reachable) {
      await refresh({ preserveError: true });
    }
  }
  const execPoll = await sendRuntimeMessage({ type: 'AISKEL_GET_EXECUTION_STATUS' });
  renderExecutionState((execPoll && execPoll.execution) || { running: false });
}

async function submitMaxAutoTabs(rawValue) {
  if (!popupConnected || maxTabsUpdating) return;
  const trimmed = String(rawValue).trim();
  if (!/^-?\d+$/.test(trimmed)) {
    maxTabsInput.value = String(currentMaxAutoTabs);
    return;
  }
  const parsed = Number.parseInt(trimmed, 10);
  const clamped = Math.max(0, Math.min(999, parsed));
  maxTabsInput.value = String(clamped);
  maxTabsUpdating = true;
  updateMaxTabsControls(popupConnected, { patch_handoff_max_tabs: currentMaxAutoTabs });
  const res = await sendRuntimeMessage({ type: 'AISKEL_SET_HANDOFF_MAX_TABS', patch_handoff_max_tabs: clamped });
  maxTabsUpdating = false;
  let hadError = false;
  if (!res || !res.connected) {
    hadError = true;
    errorBox.hidden = false;
    errorBox.textContent = (res && res.error) ? String(res.error) : '検証回数の更新に失敗しました';
  }
  await refresh({ preserveError: hadError });
}

function findPreferredTabContext() {
  const tabs = Array.isArray(currentTabs) ? currentTabs : [];
  const bound = tabs.find((t) => t && t.bound && typeof t.id === 'number');
  if (bound) {
    return { tabId: bound.id, source_url: bound.url || '' };
  }
  const active = tabs.find((t) => t && t.active && typeof t.id === 'number');
  if (active) {
    return { tabId: active.id, source_url: active.url || '' };
  }
  return { tabId: undefined, source_url: '' };
}

async function handleResumeInterruptedTask() {
  if (interruptedTaskBusy || currentExecRunning || !hasInterruptedTask || !currentInterruptedTask) return;
  interruptedTaskBusy = true;
  interruptedDiscardConfirming = false;
  renderInterruptedTaskState();
  let hadError = false;
  try {
    const tabCtx = findPreferredTabContext();
    const payload = {
      type: 'AISKEL_RESUME_INTERRUPTED_TASK',
      checkpoint_id: currentInterruptedTask.checkpoint_id || undefined,
      tabId: tabCtx.tabId,
      source_url: tabCtx.source_url || undefined,
    };
    const res = await sendRuntimeMessage(payload);
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    if (res && res.reachable && res.connected && data.ok !== false && !data.error) {
      errorBox.hidden = true;
    } else {
      hadError = true;
      errorBox.hidden = false;
      errorBox.textContent = String(data.message || data.error || (res && res.error) || '中断タスクの復帰に失敗しました');
    }
  } catch (err) {
    hadError = true;
    errorBox.hidden = false;
    errorBox.textContent = String((err && err.message) || err || '中断タスクの復帰に失敗しました');
  } finally {
    // 通信例外時も操作ロックを解除しUI状態を同期する
    interruptedTaskBusy = false;
  }
  await refresh({ preserveError: hadError });
}

function requestDiscardInterruptedTask() {
  if (interruptedTaskBusy || currentExecRunning || !hasInterruptedTask) return;
  interruptedDiscardConfirming = true;
  renderInterruptedTaskState();
}

function cancelDiscardInterruptedTask() {
  if (interruptedTaskBusy) return;
  interruptedDiscardConfirming = false;
  renderInterruptedTaskState();
}

async function confirmDiscardInterruptedTask() {
  if (interruptedTaskBusy || currentExecRunning || !hasInterruptedTask || !currentInterruptedTask) return;
  interruptedTaskBusy = true;
  renderInterruptedTaskState();
  let hadError = false;
  try {
    const tabCtx = findPreferredTabContext();
    const payload = {
      type: 'AISKEL_DISCARD_INTERRUPTED_TASK',
      checkpoint_id: currentInterruptedTask.checkpoint_id || undefined,
      tabId: tabCtx.tabId,
    };
    const res = await sendRuntimeMessage(payload);
    interruptedDiscardConfirming = false;
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    if (res && res.reachable && res.connected && data.ok !== false && !data.error) {
      hasInterruptedTask = false;
      currentInterruptedTask = null;
      errorBox.hidden = true;
    } else {
      hadError = true;
      errorBox.hidden = false;
      errorBox.textContent = String(data.message || data.error || (res && res.error) || '中断タスクの削除・ロールバックに失敗しました');
    }
  } catch (err) {
    interruptedDiscardConfirming = false;
    hadError = true;
    errorBox.hidden = false;
    errorBox.textContent = String((err && err.message) || err || '中断タスクの削除・ロールバックに失敗しました');
  } finally {
    // 通信例外時も操作ロックを解除し確認ダイアログを閉じる
    interruptedTaskBusy = false;
  }
  await refresh({ preserveError: hadError });
}

async function refresh(options) {
  const mySeq = ++refreshSeq;
  refreshBtn.disabled = true;
  const storedAllowReorg = await readStoredAllowReorganize();
  const storedAllowAllCommands = await readStoredAllowAllCommands();
  const storedOpenNewTab = await readStoredOpenNewTab();
  const initialStoredAppModeState = await readStoredAppModeState();
  const initialStoredAppMode = initialStoredAppModeState.hasStored ? initialStoredAppModeState.value : undefined;
  const initialStoredAutoVersionState = await readStoredAutoVersionState();
  const initialStoredInterruptedState = await readStoredInterruptedTaskState();
  const initialStoredIntentState = (typeof readStoredLatestIntentState === 'function')
    ? await readStoredLatestIntentState()
    : null;
  if (mySeq !== refreshSeq) return;
  if (!popupConnected && mySeq === refreshSeq && !interruptedTaskBusy) {
    renderInterruptedTaskState(initialStoredInterruptedState);
  }
  if (!popupConnected && mySeq === refreshSeq && initialStoredIntentState && !(typeof isIntentPopupOpening === 'function' && isIntentPopupOpening()) && typeof renderLatestIntentState === 'function') {
    renderLatestIntentState(initialStoredIntentState);
  }
  if (!popupConnected && mySeq === refreshSeq && typeof storedOpenNewTab === 'boolean' && !openNewTabUpdating) {
    updateOpenNewTabControls(popupConnected, {}, storedOpenNewTab);
  }
  if (!popupConnected && mySeq === refreshSeq && typeof storedAllowReorg === 'boolean' && !allowReorganizeUpdating) {
    updateAllowReorganizeControls(popupConnected, {}, storedAllowReorg);
  }
  if (!popupConnected && mySeq === refreshSeq && typeof storedAllowAllCommands === 'boolean' && !allowAllCommandsUpdating) {
    updateAllowAllCommandsControls(popupConnected, {}, storedAllowAllCommands);
  }
  if (!popupConnected && mySeq === refreshSeq && initialStoredAppMode && !appModeUpdating) {
    updateAppModeControls(popupConnected, {}, initialStoredAppMode);
  }
  if (!popupConnected && mySeq === refreshSeq && !autoVersionUpdating && typeof updateAutoVersionControls === 'function') {
    updateAutoVersionControls(popupConnected, {}, initialStoredAutoVersionState);
  }
  const res = await sendRuntimeMessage({ type: 'AISKEL_LIST_TABS' });
  if (mySeq !== refreshSeq) return;
  const latestStoredAppModeState = await readStoredAppModeState();
  const latestStoredAutoVersionState = await readStoredAutoVersionState();
  if (mySeq !== refreshSeq) return;
  refreshBtn.disabled = false;
  const reachable = Boolean(res && res.reachable);
  const connected = Boolean(res && res.connected);
  currentTabs = (res && Array.isArray(res.tabs)) ? res.tabs : [];
  const binding = (res && res.binding) || {};
  renderExecutionState((res && res.execution) || binding.execution || { running: false });
  updateMaxTabsControls(connected, binding);
  if (!openNewTabUpdating) {
    if (connected && (typeof binding.patch_handoff_open_new_tab === 'boolean' || typeof binding.open_new_tab === 'boolean')) {
      updateOpenNewTabControls(true, binding);
    } else {
      const offlineOpenNewTab = typeof (res && res.stored_open_new_tab) === 'boolean'
        ? res.stored_open_new_tab
        : storedOpenNewTab;
      updateOpenNewTabControls(connected, {}, offlineOpenNewTab);
    }
  }
  if (!appModeUpdating) {
    const modeSource = (res && res.mode_status && typeof res.mode_status === 'object')
      ? res.mode_status
      : binding;
    if (modeSource && (Array.isArray(modeSource.modes) || Array.isArray(modeSource.supported_modes))) {
      availableAppModes = normalizeAppModeList(modeSource.modes, modeSource.supported_modes);
    }
    const bridgeMode = normalizeAppModeValue(
      (modeSource && (modeSource.current_mode || modeSource.mode)) || (res && (res.current_mode || res.mode)),
      availableAppModes
    );
    const storedAppMode = latestStoredAppModeState.hasStored ? latestStoredAppModeState.value : undefined;
    if (connected && bridgeMode) {
      // 未同期(dirty)のローカル変更がサーバー値と異なる場合はUI表示をローカル保持値のまま維持する
      if (latestStoredAppModeState.dirty && storedAppMode && storedAppMode !== bridgeMode) {
        updateAppModeControls(true, Object.assign({}, modeSource || {}, { current_mode: storedAppMode }));
      } else {
        updateAppModeControls(true, Object.assign({}, modeSource || {}, { current_mode: bridgeMode }));
        if (latestStoredAppModeState.dirty || !latestStoredAppModeState.hasStored || storedAppMode !== bridgeMode) {
          writeStoredAppMode(bridgeMode, false);
        }
      }
    } else if (connected) {
      updateAppModeControls(true, modeSource || {}, storedAppMode || currentAppMode);
    } else {
      const offlineMode = normalizeAppModeValue(res && res.stored_app_mode, availableAppModes) || storedAppMode;
      updateAppModeControls(false, modeSource || {}, offlineMode);
    }
  }
  if (!allowReorganizeUpdating) {
    if (connected && typeof binding.allow_reorganize === 'boolean') {
      updateAllowReorganizeControls(true, binding);
    } else {
      const offlineAllowReorg = typeof (res && res.stored_allow_reorganize) === 'boolean'
        ? res.stored_allow_reorganize
        : storedAllowReorg;
      updateAllowReorganizeControls(false, {}, offlineAllowReorg);
    }
  }
  if (!allowAllCommandsUpdating) {
    if (connected && typeof binding.allow_all_commands === 'boolean') {
      updateAllowAllCommandsControls(true, binding);
    } else {
      const offlineAllowAllCommands = typeof (res && res.stored_allow_all_commands) === 'boolean'
        ? res.stored_allow_all_commands
        : storedAllowAllCommands;
      updateAllowAllCommandsControls(connected, {}, offlineAllowAllCommands);
    }
  }
  if (!autoVersionUpdating && typeof updateAutoVersionControls === 'function') {
    if (connected) {
      const avSource = (res && res.auto_version && typeof res.auto_version === 'object')
        ? Object.assign({}, binding, res.auto_version, { auto_version: res.auto_version })
        : binding;
      updateAutoVersionControls(true, avSource, latestStoredAutoVersionState);
    } else {
      const offlineAv = (res && res.stored_auto_version && typeof res.stored_auto_version === 'object')
        ? Object.assign({}, latestStoredAutoVersionState, res.stored_auto_version)
        : latestStoredAutoVersionState;
      updateAutoVersionControls(false, {}, offlineAv);
    }
  }
  updateCommandControls(connected, binding);
  updateAutoOrganizeControls(connected);
  if (mySeq !== refreshSeq) return;
  if (typeof syncRefreshLatestIntentState === 'function') {
    await syncRefreshLatestIntentState(res, connected, mySeq, () => refreshSeq);
    if (mySeq !== refreshSeq) return;
  }
  if (!interruptedTaskBusy) {
    if (res && (typeof res.has_interrupted_task === 'boolean' || res.interrupted_task !== undefined)) {
      renderInterruptedTaskState({
        has_interrupted_task: res.has_interrupted_task,
        interrupted_task: res.interrupted_task,
      });
    } else if (connected) {
      const intrRes = await sendRuntimeMessage({ type: 'AISKEL_GET_INTERRUPTED_TASK' });
      if (mySeq !== refreshSeq) return;
      const intrData = (intrRes && intrRes.data && typeof intrRes.data === 'object') ? intrRes.data : intrRes;
      renderInterruptedTaskState(intrData || { has_interrupted_task: false, interrupted_task: null });
    } else {
      const fallbackInterrupted = await readStoredInterruptedTaskState();
      if (mySeq !== refreshSeq) return;
      renderInterruptedTaskState(fallbackInterrupted);
    }
  }
  const preserveError = Boolean(options && options.preserveError);
  if (connected) {
    connBadge.className = binding.bound ? 'badge ok' : 'badge warn';
    connBadge.textContent = binding.bound ? '紐づけ済' : '未紐づけ';
    projectInfo.textContent = '対象: ' + (binding.project_name || binding.project_root || 'VSCode');
    projectInfo.title = binding.project_root || '';
    if (!preserveError) {
      errorBox.hidden = true;
    }
  } else if (reachable) {
    connBadge.className = 'badge err';
    connBadge.textContent = 'エラー (' + (res.status || '?') + ')';
    projectInfo.textContent = 'ブリッジ応答エラー';
    projectInfo.title = '';
    if (!preserveError || errorBox.hidden) {
      errorBox.hidden = false;
      errorBox.textContent = 'ブリッジからエラー応答を受信しました (HTTP ' + (res.status || '?') + '): ' + (res.error || '拡張機能の再読み込みやトークン設定を確認してください。');
    }
  } else {
    connBadge.className = 'badge';
    connBadge.textContent = '未接続';
    projectInfo.textContent = 'VSCode / aiskel ブリッジ未接続';
    projectInfo.title = '';
    if (!preserveError || errorBox.hidden) {
      errorBox.hidden = false;
      errorBox.textContent = 'ローカルブリッジに接続できません。ターミナルで `aiskel s` または `aiskel listen` を起動してから更新してください。';
    }
  }
  renderTabs((res && res.tabs) || [], connected);
}
