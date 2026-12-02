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

function hasAnyAutoOrganizeOption() {
  return Boolean(
    autoOrganizeSplitCheckbox.checked
    || autoOrganizeRenameCheckbox.checked
    || autoOrganizeMoveCheckbox.checked
  );
}

function clearAutoOrganizeDoneTimer() {
  if (autoOrganizeDoneTimer !== null) {
    window.clearTimeout(autoOrganizeDoneTimer);
    autoOrganizeDoneTimer = null;
  }
}

function updateAutoOrganizeControls(connected) {
  popupConnected = Boolean(connected);
  const hasOption = hasAnyAutoOrganizeOption();
  autoOrganizeToggleBtn.disabled = autoOrganizeRunning;
  autoOrganizeSplitCheckbox.disabled = autoOrganizeRunning;
  autoOrganizeRenameCheckbox.disabled = autoOrganizeRunning;
  autoOrganizeMoveCheckbox.disabled = autoOrganizeRunning;
  autoOrganizeRunBtn.disabled = !popupConnected || autoOrganizeRunning || !hasOption || autoOrganizeDoneTimer !== null;
  if (autoOrganizeRunning) {
    autoOrganizeRunBtn.textContent = '開始中...';
  } else if (autoOrganizeDoneTimer !== null) {
    autoOrganizeRunBtn.textContent = '開始しました ✓';
  } else {
    autoOrganizeRunBtn.textContent = '実行';
  }
}

function toggleAutoOrganizePanel() {
  const nextHidden = !autoOrganizePanel.hidden;
  autoOrganizePanel.hidden = nextHidden;
  autoOrganizeToggleBtn.setAttribute('aria-expanded', String(!nextHidden));
}

function pickAutoOrganizeTargetTab(tabs) {
  const list = Array.isArray(tabs) ? tabs : [];
  return list.find((t) => t && t.is_bound && t.id != null)
    || list.find((t) => t && t.active && t.id != null)
    || list.find((t) => t && t.id != null)
    || null;
}

async function runAutoOrganizeWithOptions() {
  if (!popupConnected || autoOrganizeRunning) return;
  const allowSplit = Boolean(autoOrganizeSplitCheckbox.checked);
  const allowRename = Boolean(autoOrganizeRenameCheckbox.checked);
  const allowMove = Boolean(autoOrganizeMoveCheckbox.checked);
  if (!allowSplit && !allowRename && !allowMove) {
    errorBox.hidden = false;
    errorBox.textContent = '実行する整理オプションを1つ以上選択してください';
    updateAutoOrganizeControls(popupConnected);
    return;
  }
  clearAutoOrganizeDoneTimer();
  autoOrganizeRunning = true;
  errorBox.hidden = true;
  updateAutoOrganizeControls(popupConnected);
  let succeeded = false;
  let didBind = false;
  try {
    // 実行直前に最新タブ一覧を取得し、閉鎖・紐づけ変更済みタブへの誤送信を防ぐ
    const listRes = await sendRuntimeMessage({ type: 'AISKEL_LIST_TABS' });
    if (!listRes || !listRes.connected) {
      errorBox.hidden = false;
      errorBox.textContent = (listRes && listRes.error) ? String(listRes.error) : 'ブリッジへ接続できませんでした';
      return;
    }
    currentTabs = Array.isArray(listRes.tabs) ? listRes.tabs : [];
    const targetTab = pickAutoOrganizeTargetTab(currentTabs);
    if (!targetTab) {
      errorBox.hidden = false;
      errorBox.textContent = 'Google AI Studio / Gemini のタブが開かれていません';
      return;
    }
    if (!targetTab.is_bound) {
      const bindRes = await sendRuntimeMessage({ type: 'AISKEL_BIND_TAB', tabId: targetTab.id });
      if (!bindRes || !bindRes.connected || (bindRes.data && bindRes.data.bound === false)) {
        errorBox.hidden = false;
        errorBox.textContent = (bindRes && bindRes.error) ? String(bindRes.error) : 'タブの紐づけに失敗しました';
        return;
      }
      didBind = true;
    }
    const res = await sendRuntimeMessage({
      type: 'AISKEL_START_AUTO_ORGANIZE',
      tabId: targetTab.id,
      allow_split: allowSplit,
      allow_rename: allowRename,
      allow_move: allowMove,
      organize_options: {
        allow_split: allowSplit,
        allow_rename: allowRename,
        allow_move: allowMove,
      },
      allow_reorganize: currentAllowReorganize,
      auto_run: true,
    });
    if (res && res.ok) {
      succeeded = true;
    } else {
      errorBox.hidden = false;
      errorBox.textContent = (res && (res.error || res.message))
        ? String(res.error || res.message)
        : '自動整理の開始に失敗しました';
    }
  } finally {
    autoOrganizeRunning = false;
    if (succeeded) {
      autoOrganizeDoneTimer = window.setTimeout(() => {
        autoOrganizeDoneTimer = null;
        updateAutoOrganizeControls(popupConnected);
        refresh({ preserveError: true });
      }, 1200);
    }
    updateAutoOrganizeControls(popupConnected);
  }
  if (didBind && !succeeded) {
    await refresh({ preserveError: true });
  }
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
    errorBox.textContent = (res && res.error) ? String(res.error) : '自動新タブ回数の更新に失敗しました';
  }
  await refresh({ preserveError: hadError });
}

async function refresh(options) {
  const mySeq = ++refreshSeq;
  refreshBtn.disabled = true;
  const storedAllowReorg = await readStoredAllowReorganize();
  if (!popupConnected && mySeq === refreshSeq && typeof storedAllowReorg === 'boolean' && !allowReorganizeUpdating) {
    updateAllowReorganizeControls(popupConnected, {}, storedAllowReorg);
  }
  const res = await sendRuntimeMessage({ type: 'AISKEL_LIST_TABS' });
  if (mySeq !== refreshSeq) return;
  refreshBtn.disabled = false;
  const reachable = Boolean(res && res.reachable);
  const connected = Boolean(res && res.connected);
  currentTabs = (res && Array.isArray(res.tabs)) ? res.tabs : [];
  const binding = (res && res.binding) || {};
  renderExecutionState((res && res.execution) || binding.execution || { running: false });
  updateMaxTabsControls(connected, binding);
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
  updateCommandControls(connected, binding);
  updateAutoOrganizeControls(connected);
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

maxTabsDecBtn.addEventListener('click', () => submitMaxAutoTabs(currentMaxAutoTabs - 1));
maxTabsIncBtn.addEventListener('click', () => submitMaxAutoTabs(currentMaxAutoTabs + 1));
maxTabsInput.addEventListener('change', () => submitMaxAutoTabs(maxTabsInput.value));
allowReorganizeCheckbox.addEventListener('change', () => submitAllowReorganize(allowReorganizeCheckbox.checked));
maxTabsInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
    ev.preventDefault();
    submitMaxAutoTabs(maxTabsInput.value);
    maxTabsInput.blur();
  }
});
autoOrganizeToggleBtn.addEventListener('click', () => toggleAutoOrganizePanel());
for (const cb of [autoOrganizeSplitCheckbox, autoOrganizeRenameCheckbox, autoOrganizeMoveCheckbox]) {
  cb.addEventListener('change', () => {
    clearAutoOrganizeDoneTimer();
    updateAutoOrganizeControls(popupConnected);
  });
}
autoOrganizeRunBtn.addEventListener('click', () => runAutoOrganizeWithOptions());
cmdRunBtn.addEventListener('click', () => runCustomCommand());
cmdInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
    ev.preventDefault();
    runCustomCommand();
  }
});
cmdCopyBtn.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText(cmdOutputEl.textContent || '');
    cmdCopyBtn.textContent = 'コピー済';
    window.setTimeout(() => { cmdCopyBtn.textContent = 'コピー'; }, 1200);
  } catch (_e) {}
});
try {
  chrome.runtime.onMessage.addListener((msg) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'AISKEL_EXECUTION_UPDATED' && msg.execution) {
      renderExecutionState(msg.execution);
    } else if (msg.type === 'AISKEL_BINDING_UPDATED' && msg.binding) {
      if (msg.binding.execution) {
        renderExecutionState(msg.binding.execution);
      }
      if (typeof msg.binding.patch_handoff_max_tabs === 'number' && !maxTabsUpdating) {
        updateMaxTabsControls(true, msg.binding);
      }
      if (typeof msg.binding.allow_reorganize === 'boolean' && !allowReorganizeUpdating) {
        updateAllowReorganizeControls(true, msg.binding);
      }
      if (!autoOrganizeRunning) {
        updateAutoOrganizeControls(true);
      }
    }
  });
} catch (_e) {}
try {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes || !changes[ALLOW_REORGANIZE_STORAGE_KEY]) return;
      const nextVal = changes[ALLOW_REORGANIZE_STORAGE_KEY].newValue;
      if (typeof nextVal === 'boolean' && !allowReorganizeUpdating) {
        updateAllowReorganizeControls(popupConnected, {}, nextVal);
      }
    });
  }
} catch (_e) {}
window.addEventListener('unload', () => {
  stopExecutionTimers();
  if (execDoneTimer !== null) window.clearTimeout(execDoneTimer);
  clearAutoOrganizeDoneTimer();
});
refreshBtn.addEventListener('click', () => refresh());
refresh();
