function openExtensionOptionsPage() {
  let fallbackOpened = false;
  const openFallbackTab = () => {
    if (fallbackOpened) return;
    fallbackOpened = true;
    try {
      const url = chrome.runtime.getURL('options.html');
      if (chrome.tabs && typeof chrome.tabs.create === 'function') {
        chrome.tabs.create({ url });
      } else {
        window.open(url, '_blank', 'noopener');
      }
    } catch (_e) {}
  };
  try {
    if (chrome.runtime && typeof chrome.runtime.openOptionsPage === 'function') {
      const maybePromise = chrome.runtime.openOptionsPage(() => {
        if (chrome.runtime && chrome.runtime.lastError) {
          openFallbackTab();
        }
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => openFallbackTab());
      }
      return;
    }
  } catch (_e) {}
  openFallbackTab();
}

maxTabsDecBtn.addEventListener('click', () => submitMaxAutoTabs(currentMaxAutoTabs - 1));
maxTabsIncBtn.addEventListener('click', () => submitMaxAutoTabs(currentMaxAutoTabs + 1));
maxTabsInput.addEventListener('change', () => submitMaxAutoTabs(maxTabsInput.value));
if (openNewTabCheckbox) {
  openNewTabCheckbox.addEventListener('change', () => submitOpenNewTab(openNewTabCheckbox.checked));
}
allowReorganizeCheckbox.addEventListener('change', () => submitAllowReorganize(allowReorganizeCheckbox.checked));
if (allowAllCommandsCheckbox) {
  allowAllCommandsCheckbox.addEventListener('change', () => submitAllowAllCommands(allowAllCommandsCheckbox.checked));
}
if (modePrevBtn) modePrevBtn.addEventListener('click', () => submitAppModeCycle(-1));
if (modeNextBtn) modeNextBtn.addEventListener('click', () => submitAppModeCycle(1));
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
    if (hasAnyAutoOrganizeOption()) {
      clearAutoOrganizeOptionError();
    }
    updateAutoOrganizeControls(popupConnected);
  });
}
autoOrganizeRunBtn.addEventListener('click', () => runAutoOrganizeWithOptions());
if (autoOrganizeCancelBtn) {
  autoOrganizeCancelBtn.addEventListener('click', () => cancelAutoOrganizePanel());
}
cmdRunBtn.addEventListener('click', () => runCustomCommand());
cmdInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
    ev.preventDefault();
    runCustomCommand();
  }
});
if (resumeInterruptedBtn) {
  resumeInterruptedBtn.addEventListener('click', () => handleResumeInterruptedTask());
}
if (discardInterruptedBtn) {
  discardInterruptedBtn.addEventListener('click', () => requestDiscardInterruptedTask());
}
if (confirmDiscardInterruptedBtn) {
  confirmDiscardInterruptedBtn.addEventListener('click', () => confirmDiscardInterruptedTask());
}
if (cancelDiscardInterruptedBtn) {
  cancelDiscardInterruptedBtn.addEventListener('click', () => cancelDiscardInterruptedTask());
}
if (typeof showIntentPopupBtn !== 'undefined' && showIntentPopupBtn && typeof openLatestIntentPopup === 'function') {
  showIntentPopupBtn.addEventListener('click', () => openLatestIntentPopup());
}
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
      if ((typeof msg.binding.patch_handoff_open_new_tab === 'boolean' || typeof msg.binding.open_new_tab === 'boolean') && !openNewTabUpdating) {
        updateOpenNewTabControls(true, msg.binding);
      }
      if (typeof msg.binding.allow_reorganize === 'boolean' && !allowReorganizeUpdating) {
        updateAllowReorganizeControls(true, msg.binding);
      }
      if (typeof msg.binding.allow_all_commands === 'boolean' && !allowAllCommandsUpdating) {
        updateAllowAllCommandsControls(true, msg.binding);
      }
      if ((msg.binding.current_mode || msg.binding.mode) && !appModeUpdating) {
        updateAppModeControls(true, msg.binding);
      }
      if (!autoVersionUpdating && typeof updateAutoVersionControls === 'function' && (typeof msg.binding.auto_version_enabled === 'boolean' || (msg.binding.auto_version && typeof msg.binding.auto_version === 'object'))) {
        updateAutoVersionControls(true, msg.binding);
      }
      if (
        typeof renderLatestIntentState === 'function' &&
        !(typeof isIntentPopupOpening === 'function' && isIntentPopupOpening()) &&
        (typeof msg.binding.has_latest_intent === 'boolean' || msg.binding.latest_intent !== undefined || msg.binding.intent_summary !== undefined)
      ) {
        renderLatestIntentState({
          has_latest_intent: msg.binding.has_latest_intent,
          latest_intent: msg.binding.latest_intent !== undefined ? msg.binding.latest_intent : msg.binding.intent_summary,
        });
      }
      if (!autoOrganizeRunning) {
        updateAutoOrganizeControls(true);
      }
    } else if (msg.type === 'AISKEL_MODE_UPDATED' && !appModeUpdating) {
      const modePayload = (msg.mode_status && typeof msg.mode_status === 'object') ? msg.mode_status : msg;
      if (Array.isArray(modePayload.modes) || Array.isArray(modePayload.supported_modes)) {
        availableAppModes = normalizeAppModeList(modePayload.modes, modePayload.supported_modes);
      }
      const updatedMode = normalizeAppModeValue(modePayload.current_mode || modePayload.mode, availableAppModes);
      const nextConnected = typeof msg.connected === 'boolean' ? msg.connected : popupConnected;
      if (updatedMode) {
        updateAppModeControls(nextConnected, Object.assign({}, modePayload, { current_mode: updatedMode }));
      }
    } else if (msg && msg.type === 'AISKEL_INTERRUPTED_TASK_UPDATED') {
      if (!interruptedTaskBusy) {
        renderInterruptedTaskState({
          has_interrupted_task: msg.has_interrupted_task,
          interrupted_task: msg.interrupted_task,
        });
      }
    } else if (msg && msg.type === 'AISKEL_INTENT_UPDATED') {
      if (
        typeof renderLatestIntentState === 'function' &&
        !(typeof isIntentPopupOpening === 'function' && isIntentPopupOpening())
      ) {
        renderLatestIntentState({
          has_latest_intent: msg.has_latest_intent,
          latest_intent: msg.latest_intent !== undefined ? msg.latest_intent : msg.intent_summary,
        });
      }
    }
  });
} catch (_e) {}
try {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes) return;
      if (changes[INTERRUPTED_TASK_STORAGE_KEY] && !interruptedTaskBusy) {
        renderInterruptedTaskState(changes[INTERRUPTED_TASK_STORAGE_KEY].newValue);
      }
      if (
        typeof LATEST_INTENT_STORAGE_KEY === 'string' &&
        changes[LATEST_INTENT_STORAGE_KEY] &&
        typeof renderLatestIntentState === 'function' &&
        !(typeof isIntentPopupOpening === 'function' && isIntentPopupOpening())
      ) {
        renderLatestIntentState(changes[LATEST_INTENT_STORAGE_KEY].newValue);
      }
      if (changes[OPEN_NEW_TAB_STORAGE_KEY]) {
        const nextVal = changes[OPEN_NEW_TAB_STORAGE_KEY].newValue;
        if (typeof nextVal === 'boolean' && !openNewTabUpdating) {
          updateOpenNewTabControls(popupConnected, {}, nextVal);
        }
      }
      if (changes[ALLOW_REORGANIZE_STORAGE_KEY]) {
        const nextVal = changes[ALLOW_REORGANIZE_STORAGE_KEY].newValue;
        if (typeof nextVal === 'boolean' && !allowReorganizeUpdating) {
          updateAllowReorganizeControls(popupConnected, {}, nextVal);
        }
      }
      if (changes[ALLOW_ALL_COMMANDS_STORAGE_KEY]) {
        const nextVal = changes[ALLOW_ALL_COMMANDS_STORAGE_KEY].newValue;
        if (typeof nextVal === 'boolean' && !allowAllCommandsUpdating) {
          updateAllowAllCommandsControls(popupConnected, {}, nextVal);
        }
      }
      if (changes[APP_MODE_STORAGE_KEY]) {
        const nextMode = normalizeAppModeValue(changes[APP_MODE_STORAGE_KEY].newValue, availableAppModes);
        if (nextMode && !appModeUpdating) {
          updateAppModeControls(popupConnected, {}, nextMode);
        }
      }
      if ((changes[AUTO_VERSION_ENABLED_STORAGE_KEY] || changes[AUTO_VERSION_PATH_STORAGE_KEY]) && !autoVersionUpdating && typeof updateAutoVersionControls === 'function') {
        const nextEnabled = changes[AUTO_VERSION_ENABLED_STORAGE_KEY] && typeof changes[AUTO_VERSION_ENABLED_STORAGE_KEY].newValue === 'boolean'
          ? changes[AUTO_VERSION_ENABLED_STORAGE_KEY].newValue
          : currentAutoVersionEnabled;
        const nextPath = changes[AUTO_VERSION_PATH_STORAGE_KEY] && typeof changes[AUTO_VERSION_PATH_STORAGE_KEY].newValue === 'string'
          ? changes[AUTO_VERSION_PATH_STORAGE_KEY].newValue
          : currentAutoVersionPath;
        updateAutoVersionControls(popupConnected, {}, {
          hasStored: true,
          enabled: nextEnabled,
          version_file_path: nextPath,
        });
      }
    });
  }
} catch (_e) {}
window.addEventListener('unload', () => {
  stopExecutionTimers();
  if (execDoneTimer !== null) window.clearTimeout(execDoneTimer);
  clearAutoOrganizeDoneTimer();
  if (typeof clearIntentPopupFeedbackTimer === 'function') clearIntentPopupFeedbackTimer();
});
const openSettingsBtn = document.getElementById('open-settings-btn');
if (openSettingsBtn) {
  openSettingsBtn.addEventListener('click', () => openExtensionOptionsPage());
}
refreshBtn.addEventListener('click', () => refresh());
refresh();
