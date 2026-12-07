const AUTO_ORGANIZE_OPTION_REQUIRED_ERROR = '実行する整理オプションを1つ以上選択してください';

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

function clearAutoOrganizeOptionError() {
  if (errorBox && errorBox.textContent === AUTO_ORGANIZE_OPTION_REQUIRED_ERROR) {
    errorBox.hidden = true;
    errorBox.textContent = '';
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
  if (autoOrganizeCancelBtn) {
    autoOrganizeCancelBtn.disabled = autoOrganizeRunning;
  }
  if (autoOrganizeRunning) {
    autoOrganizeRunBtn.textContent = '開始中...';
    autoOrganizeToggleBtn.textContent = '自動整理 (開始中...)';
  } else if (autoOrganizeDoneTimer !== null) {
    autoOrganizeRunBtn.textContent = '開始しました ✓';
    autoOrganizeToggleBtn.textContent = '自動整理 (開始しました ✓)';
  } else {
    autoOrganizeRunBtn.textContent = '実行';
    autoOrganizeToggleBtn.textContent = '自動整理';
  }
}

function setAutoOrganizePanelOpen(isOpen) {
  const nextOpen = Boolean(isOpen);
  autoOrganizePanel.hidden = !nextOpen;
  autoOrganizeToggleBtn.setAttribute('aria-expanded', String(nextOpen));
}

function resetAutoOrganizeCheckboxes() {
  autoOrganizeSplitCheckbox.checked = false;
  autoOrganizeRenameCheckbox.checked = false;
  autoOrganizeMoveCheckbox.checked = false;
}

function closeAutoOrganizePanel(options) {
  const opts = options && typeof options === 'object' ? options : {};
  setAutoOrganizePanelOpen(false);
  if (opts.resetOptions) {
    resetAutoOrganizeCheckboxes();
  }
  clearAutoOrganizeOptionError();
}

function toggleAutoOrganizePanel() {
  if (autoOrganizeRunning) return;
  const nextOpen = Boolean(autoOrganizePanel.hidden);
  if (nextOpen) {
    clearAutoOrganizeDoneTimer();
    setAutoOrganizePanelOpen(true);
  } else {
    closeAutoOrganizePanel({ resetOptions: false });
  }
  updateAutoOrganizeControls(popupConnected);
}

function cancelAutoOrganizePanel() {
  if (autoOrganizeRunning) return;
  clearAutoOrganizeDoneTimer();
  closeAutoOrganizePanel({ resetOptions: false });
  updateAutoOrganizeControls(popupConnected);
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
    errorBox.textContent = AUTO_ORGANIZE_OPTION_REQUIRED_ERROR;
    updateAutoOrganizeControls(popupConnected);
    return;
  }
  clearAutoOrganizeDoneTimer();
  autoOrganizeRunning = true;
  errorBox.hidden = true;
  updateAutoOrganizeControls(popupConnected);
  let succeeded = false;
  let didBind = false;
  let needRefresh = false;
  try {
    // 実行直前に最新タブ一覧を取得し、閉鎖・紐づけ変更済みタブへの誤送信を防ぐ
    const listRes = await sendRuntimeMessage({ type: 'AISKEL_LIST_TABS' });
    if (!listRes || !listRes.connected) {
      popupConnected = false;
      needRefresh = true;
      errorBox.hidden = false;
      errorBox.textContent = (listRes && listRes.error) ? String(listRes.error) : 'ブリッジへ接続できませんでした';
      return;
    }
    popupConnected = true;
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
      allow_reorganize: Boolean(allowRename || allowMove),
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
      closeAutoOrganizePanel({ resetOptions: true });
      autoOrganizeDoneTimer = window.setTimeout(() => {
        autoOrganizeDoneTimer = null;
        updateAutoOrganizeControls(popupConnected);
        refresh({ preserveError: true });
      }, 1200);
    }
    updateAutoOrganizeControls(popupConnected);
  }
  if ((didBind && !succeeded) || needRefresh) {
    await refresh({ preserveError: true });
  }
}
