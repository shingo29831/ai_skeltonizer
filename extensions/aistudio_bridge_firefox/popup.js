'use strict';

const ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize";
const ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty";
const APP_MODE_STORAGE_KEY = "aiskel_app_mode";
const APP_MODE_DIRTY_KEY = "aiskel_app_mode_dirty";
const DEFAULT_APP_MODE = "coding";
const DEFAULT_APP_MODES = [{"mode": "coding", "label": "コーディング"}, {"mode": "slide", "label": "スライド作成"}];
const AUTO_VERSION_ENABLED_STORAGE_KEY = "aiskel_auto_version_enabled";
const AUTO_VERSION_PATH_STORAGE_KEY = "aiskel_auto_version_path";
const AUTO_VERSION_DIRTY_KEY = "aiskel_auto_version_dirty";
const DEFAULT_AUTO_VERSION_ENABLED = false;
const DEFAULT_VERSION_FILE_PATH = ".aiskel/version.txt";
const execBadge = document.getElementById('exec-badge');
const connBadge = document.getElementById('conn-badge');
const execBanner = document.getElementById('exec-banner');
const execTitleEl = document.getElementById('exec-title');
const execElapsedEl = document.getElementById('exec-elapsed');
const execCmdEl = document.getElementById('exec-cmd');
const projectInfo = document.getElementById('project-info');
const errorBox = document.getElementById('error-box');
const tabList = document.getElementById('tab-list');
const refreshBtn = document.getElementById('refresh-btn');
const modePrevBtn = document.getElementById('mode-prev-btn');
const modeCurrentLabel = document.getElementById('mode-current-label');
const modeNextBtn = document.getElementById('mode-next-btn');
const modeStatusLabel = document.getElementById('mode-status-label');
const remainTabsLabel = document.getElementById('remain-tabs-label');
const maxTabsDecBtn = document.getElementById('max-tabs-dec');
const maxTabsInput = document.getElementById('max-tabs-input');
const maxTabsIncBtn = document.getElementById('max-tabs-inc');
const allowReorganizeCheckbox = document.getElementById('allow-reorganize-checkbox');
const allowReorganizeStatus = document.getElementById('allow-reorganize-status');
const autoVersionEnabledCheckbox = document.getElementById('auto-version-enabled-checkbox');
const autoVersionCurrentLabel = document.getElementById('auto-version-current-label');
const autoVersionStatus = document.getElementById('auto-version-status');
const autoVersionPathInput = document.getElementById('auto-version-path-input');
const autoVersionSaveBtn = document.getElementById('auto-version-save-btn');
const cmdCwdEl = document.getElementById('cmd-cwd');
const cmdInput = document.getElementById('cmd-input');
const cmdRunBtn = document.getElementById('cmd-run-btn');
const cmdResultBox = document.getElementById('cmd-result');
const cmdStatusEl = document.getElementById('cmd-status');
const cmdCopyBtn = document.getElementById('cmd-copy-btn');
const cmdOutputEl = document.getElementById('cmd-output');
const autoOrganizeToggleBtn = document.getElementById('auto-organize-toggle-btn');
const autoOrganizePanel = document.getElementById('auto-organize-panel');
const autoOrganizeSplitCheckbox = document.getElementById('auto-organize-split-checkbox');
const autoOrganizeRenameCheckbox = document.getElementById('auto-organize-rename-checkbox');
const autoOrganizeMoveCheckbox = document.getElementById('auto-organize-move-checkbox');
const autoOrganizeRunBtn = document.getElementById('auto-organize-run-btn');
const autoOrganizeCancelBtn = document.getElementById('auto-organize-cancel-btn');
let currentMaxAutoTabs = 1;
let maxTabsUpdating = false;
let currentAllowReorganize = false;
let allowReorganizeUpdating = false;
let currentAutoVersionEnabled = Boolean(DEFAULT_AUTO_VERSION_ENABLED);
let currentAutoVersionPath = String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt');
let defaultAutoVersionPath = String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt');
let currentAutoVersionNumber = null;
let currentAutoVersionSource = 'unknown';
let currentAutoVersionFileExists = false;
let autoVersionSupported = true;
let autoVersionUpdating = false;
let autoVersionPathDirty = false;
let currentAppMode = DEFAULT_APP_MODE;
let availableAppModes = DEFAULT_APP_MODES.slice();
let appModeUpdating = false;
let refreshSeq = 0;
let cmdRunning = false;
let autoOrganizeRunning = false;
let autoOrganizeDoneTimer = null;
let currentTabs = [];
let popupConnected = false;
let execElapsedTimer = null;
let execPollTimer = null;
let execDoneTimer = null;
let execStartedAt = 0;
let wasExecRunning = false;

function formatElapsed(ms) {
  const totalSec = Math.max(0, ms) / 1000;
  if (totalSec < 60) return totalSec.toFixed(1) + 's';
  const mins = Math.floor(totalSec / 60);
  const secs = Math.floor(totalSec % 60);
  return mins + 'm ' + String(secs).padStart(2, '0') + 's';
}

function stopExecutionTimers() {
  if (execElapsedTimer !== null) {
    window.clearInterval(execElapsedTimer);
    execElapsedTimer = null;
  }
  if (execPollTimer !== null) {
    window.clearInterval(execPollTimer);
    execPollTimer = null;
  }
}

function renderExecutionState(execState) {
  const state = execState && typeof execState === 'object' ? execState : {};
  const running = Boolean(state.running);
  if (running) {
    if (execDoneTimer !== null) {
      window.clearTimeout(execDoneTimer);
      execDoneTimer = null;
    }
    wasExecRunning = true;
    const count = typeof state.count === 'number' && state.count > 0 ? state.count : 1;
    const command = String(state.command || 'aiskel コマンド');
    const elapsedMs = typeof state.elapsed_ms === 'number' ? Math.max(0, state.elapsed_ms) : 0;
    execStartedAt = (typeof state.started_at === 'number' && state.started_at > 0) ? state.started_at : (Date.now() - elapsedMs);
    execBadge.hidden = false;
    execBadge.textContent = count > 1 ? ('実行中 (' + count + ')') : '実行中';
    execBanner.hidden = false;
    execBanner.className = 'exec-banner';
    execTitleEl.textContent = count > 1 ? ('コマンド実行中 (' + count + '件)') : 'コマンド実行中';
    execCmdEl.textContent = command;
    execCmdEl.title = (Array.isArray(state.commands) && state.commands.length)
      ? state.commands.map((c) => c.command || '').filter(Boolean).join('\n')
      : command;
    execElapsedEl.textContent = formatElapsed(Date.now() - execStartedAt);
    if (execElapsedTimer === null) {
      execElapsedTimer = window.setInterval(() => {
        execElapsedEl.textContent = formatElapsed(Date.now() - execStartedAt);
      }, 200);
    }
    if (execPollTimer === null) {
      execPollTimer = window.setInterval(async () => {
        const pollRes = await sendRuntimeMessage({ type: 'AISKEL_GET_EXECUTION_STATUS' });
        if (pollRes && pollRes.execution) {
          renderExecutionState(pollRes.execution);
        }
      }, 1500);
    }
    return;
  }
  stopExecutionTimers();
  execBadge.hidden = true;
  if (wasExecRunning) {
    wasExecRunning = false;
    execBanner.hidden = false;
    execBanner.className = 'exec-banner done';
    execTitleEl.textContent = 'コマンド実行完了';
    if (execStartedAt > 0) {
      execElapsedEl.textContent = formatElapsed(Date.now() - execStartedAt);
    }
    execDoneTimer = window.setTimeout(() => {
      execDoneTimer = null;
      execBanner.hidden = true;
    }, 2500);
    refresh({ preserveError: true });
  } else if (execDoneTimer === null) {
    execBanner.hidden = true;
  }
}

function clearElement(el) {
  while (el.firstChild) {
    el.removeChild(el.firstChild);
  }
}

function sendRuntimeMessage(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(res || {});
      });
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

function readStoredAllowReorganizeState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: false, dirty: false });
        return;
      }
      chrome.storage.local.get([ALLOW_REORGANIZE_STORAGE_KEY, ALLOW_REORGANIZE_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: false, dirty: false });
          return;
        }
        const val = items && items[ALLOW_REORGANIZE_STORAGE_KEY];
        const hasStored = typeof val === 'boolean';
        resolve({
          hasStored,
          value: hasStored ? val : false,
          dirty: Boolean(items && items[ALLOW_REORGANIZE_DIRTY_KEY]),
        });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: false, dirty: false });
    }
  });
}

function readStoredAllowReorganize() {
  return readStoredAllowReorganizeState().then((state) => (state.hasStored ? state.value : undefined));
}

function writeStoredAllowReorganize(value, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const payload = {};
      payload[ALLOW_REORGANIZE_STORAGE_KEY] = Boolean(value);
      if (typeof dirty === 'boolean') {
        payload[ALLOW_REORGANIZE_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function normalizeAutoVersionPathInput(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/\\/g, '/');
}

function readStoredAutoVersionState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED), version_file_path: defaultAutoVersionPath, dirty: false });
        return;
      }
      chrome.storage.local.get(
        [AUTO_VERSION_ENABLED_STORAGE_KEY, AUTO_VERSION_PATH_STORAGE_KEY, AUTO_VERSION_DIRTY_KEY],
        (items) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve({ hasStored: false, enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED), version_file_path: defaultAutoVersionPath, dirty: false });
            return;
          }
          const rawEnabled = items && items[AUTO_VERSION_ENABLED_STORAGE_KEY];
          const rawPath = items && items[AUTO_VERSION_PATH_STORAGE_KEY];
          const hasEnabled = typeof rawEnabled === 'boolean';
          const normalizedPath = normalizeAutoVersionPathInput(rawPath);
          const hasPath = Boolean(normalizedPath);
          const hasStored = hasEnabled || hasPath;
          resolve({
            hasStored,
            enabled: hasEnabled ? rawEnabled : Boolean(DEFAULT_AUTO_VERSION_ENABLED),
            version_file_path: hasPath ? normalizedPath : defaultAutoVersionPath,
            dirty: hasStored ? Boolean(items && items[AUTO_VERSION_DIRTY_KEY]) : false,
          });
        }
      );
    } catch (_err) {
      resolve({ hasStored: false, enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED), version_file_path: defaultAutoVersionPath, dirty: false });
    }
  });
}

function writeStoredAutoVersionState(enabled, versionFilePath, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const normalizedPath = normalizeAutoVersionPathInput(versionFilePath) || defaultAutoVersionPath;
      const payload = {};
      payload[AUTO_VERSION_ENABLED_STORAGE_KEY] = Boolean(enabled);
      payload[AUTO_VERSION_PATH_STORAGE_KEY] = normalizedPath;
      if (typeof dirty === 'boolean') {
        payload[AUTO_VERSION_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function restoreStoredAutoVersionState(prevState) {
  if (prevState && prevState.hasStored) {
    return writeStoredAutoVersionState(
      Boolean(prevState.enabled),
      prevState.version_file_path || defaultAutoVersionPath,
      Boolean(prevState.dirty)
    );
  }
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.remove(
        [AUTO_VERSION_ENABLED_STORAGE_KEY, AUTO_VERSION_PATH_STORAGE_KEY, AUTO_VERSION_DIRTY_KEY],
        () => {
          resolve(!(chrome.runtime && chrome.runtime.lastError));
        }
      );
    } catch (_err) {
      resolve(false);
    }
  });
}

function normalizeAppModeList(rawModes, supportedModes) {
  const defaultLabels = new Map();
  for (const item of DEFAULT_APP_MODES) {
    if (item && typeof item.mode === 'string') {
      defaultLabels.set(item.mode, String(item.label || item.mode));
    }
  }
  const normalized = [];
  const seen = new Set();
  if (Array.isArray(rawModes)) {
    for (const entry of rawModes) {
      if (entry && typeof entry === 'object' && typeof entry.mode === 'string') {
        const modeId = entry.mode.trim().toLowerCase();
        if (!modeId || seen.has(modeId)) continue;
        seen.add(modeId);
        const label = typeof entry.label === 'string' && entry.label.trim()
          ? entry.label.trim()
          : (defaultLabels.get(modeId) || modeId);
        normalized.push({ mode: modeId, label });
      } else if (typeof entry === 'string') {
        const modeId = entry.trim().toLowerCase();
        if (!modeId || seen.has(modeId)) continue;
        seen.add(modeId);
        normalized.push({ mode: modeId, label: defaultLabels.get(modeId) || modeId });
      }
    }
  }
  if (normalized.length === 0 && Array.isArray(supportedModes)) {
    for (const rawId of supportedModes) {
      if (typeof rawId !== 'string') continue;
      const modeId = rawId.trim().toLowerCase();
      if (!modeId || seen.has(modeId)) continue;
      seen.add(modeId);
      normalized.push({ mode: modeId, label: defaultLabels.get(modeId) || modeId });
    }
  }
  return normalized.length > 0 ? normalized : DEFAULT_APP_MODES.slice();
}

function normalizeAppModeValue(rawMode, modes) {
  if (typeof rawMode !== 'string') return null;
  const candidate = rawMode.trim().toLowerCase();
  if (!candidate) return null;
  const list = Array.isArray(modes) && modes.length > 0 ? modes : DEFAULT_APP_MODES;
  for (const item of list) {
    if (item && item.mode === candidate) {
      return candidate;
    }
  }
  for (const item of DEFAULT_APP_MODES) {
    if (item && item.mode === candidate) {
      return candidate;
    }
  }
  return null;
}

function getAppModeDisplayLabel(mode, modes, explicitLabel) {
  const list = Array.isArray(modes) && modes.length > 0 ? modes : DEFAULT_APP_MODES;
  for (const item of list) {
    if (item && item.mode === mode && typeof item.label === 'string' && item.label.trim()) {
      return item.label.trim();
    }
  }
  if (typeof explicitLabel === 'string' && explicitLabel.trim()) {
    return explicitLabel.trim();
  }
  for (const item of DEFAULT_APP_MODES) {
    if (item && item.mode === mode && typeof item.label === 'string' && item.label.trim()) {
      return item.label.trim();
    }
  }
  return String(mode || DEFAULT_APP_MODE);
}

function readStoredAppModeState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: DEFAULT_APP_MODE, dirty: false });
        return;
      }
      chrome.storage.local.get([APP_MODE_STORAGE_KEY, APP_MODE_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: DEFAULT_APP_MODE, dirty: false });
          return;
        }
        const normalized = normalizeAppModeValue(items && items[APP_MODE_STORAGE_KEY], availableAppModes);
        const hasStored = normalized !== null;
        resolve({
          hasStored,
          value: hasStored ? normalized : DEFAULT_APP_MODE,
          dirty: hasStored ? Boolean(items && items[APP_MODE_DIRTY_KEY]) : false,
        });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: DEFAULT_APP_MODE, dirty: false });
    }
  });
}

function readStoredAppMode() {
  return readStoredAppModeState().then((state) => (state.hasStored ? state.value : undefined));
}

function writeStoredAppMode(mode, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const normalized = normalizeAppModeValue(mode, availableAppModes) || DEFAULT_APP_MODE;
      const payload = {};
      payload[APP_MODE_STORAGE_KEY] = normalized;
      if (typeof dirty === 'boolean') {
        payload[APP_MODE_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function restoreStoredAppModeState(prevState) {
  if (prevState && prevState.hasStored) {
    return writeStoredAppMode(prevState.value, Boolean(prevState.dirty));
  }
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.remove([APP_MODE_STORAGE_KEY, APP_MODE_DIRTY_KEY], () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}
function renderTabs(tabs, connected) {
  clearElement(tabList);
  if (!tabs || tabs.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty';
    const msg = document.createElement('div');
    msg.textContent = 'Google AI Studio / Gemini のタブが開かれていません';
    msg.style.marginBottom = '10px';
    const btnRow = document.createElement('div');
    btnRow.className = 'tab-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn-primary';
    openBtn.textContent = 'Google AI Studio を開く';
    openBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_OPEN_AISTUDIO' });
      window.setTimeout(refresh, 400);
    });
    const openGeminiBtn = document.createElement('button');
    openGeminiBtn.type = 'button';
    openGeminiBtn.className = 'btn-primary';
    openGeminiBtn.textContent = 'Gemini を開く';
    openGeminiBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_OPEN_GEMINI' });
      window.setTimeout(refresh, 400);
    });
    btnRow.appendChild(openBtn);
    btnRow.appendChild(openGeminiBtn);
    emptyDiv.appendChild(msg);
    emptyDiv.appendChild(btnRow);
    tabList.appendChild(emptyDiv);
    return;
  }

  for (const tab of tabs) {
    const card = document.createElement('div');
    card.className = 'tab-card' + (tab.is_bound ? ' bound' : '');

    const header = document.createElement('div');
    header.className = 'tab-header';
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.title || (/^https:\/\/gemini\.google\.com(?:\/|$)/i.test(String(tab.url || '')) ? 'Google Gemini' : 'Google AI Studio');
    header.appendChild(title);

    if (tab.is_bound) {
      const tag = document.createElement('span');
      tag.className = 'badge ok';
      tag.textContent = '監視中';
      header.appendChild(tag);
    } else if (tab.active) {
      const tag = document.createElement('span');
      tag.className = 'badge';
      tag.textContent = '表示中';
      header.appendChild(tag);
    }

    const urlEl = document.createElement('div');
    urlEl.className = 'tab-url';
    urlEl.textContent = tab.url || '';

    const actions = document.createElement('div');
    actions.className = 'tab-actions';

    const bindBtn = document.createElement('button');
    bindBtn.type = 'button';
    bindBtn.disabled = !connected;
    if (tab.is_bound) {
      bindBtn.className = 'btn-danger';
      bindBtn.textContent = '紐づけ解除';
      bindBtn.addEventListener('click', async () => {
        bindBtn.disabled = true;
        await sendRuntimeMessage({ type: 'AISKEL_UNBIND_TAB', tabId: tab.id, explicit: true });
        await refresh();
      });
    } else {
      bindBtn.className = 'btn-primary';
      bindBtn.textContent = 'VSCodeと紐づける';
      bindBtn.addEventListener('click', async () => {
        bindBtn.disabled = true;
        await sendRuntimeMessage({ type: 'AISKEL_BIND_TAB', tabId: tab.id });
        await refresh();
      });
    }

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'btn-secondary';
    focusBtn.textContent = '開く';
    focusBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_FOCUS_TAB', tabId: tab.id });
    });

    const configInferBtn = document.createElement('button');
    configInferBtn.type = 'button';
    configInferBtn.className = 'btn-config';
    configInferBtn.disabled = !connected;
    configInferBtn.textContent = '設定推論 (config.json) を実行';
    configInferBtn.addEventListener('click', async () => {
      configInferBtn.disabled = true;
      configInferBtn.textContent = '準備中...';
      errorBox.hidden = true;
      if (!tab.is_bound) {
        const bindRes = await sendRuntimeMessage({ type: 'AISKEL_BIND_TAB', tabId: tab.id });
        if (!bindRes || !bindRes.connected) {
          configInferBtn.textContent = '設定推論 (config.json) を実行';
          configInferBtn.disabled = !connected;
          errorBox.hidden = false;
          errorBox.textContent = (bindRes && bindRes.error) ? String(bindRes.error) : 'タブの紐づけに失敗しました';
          return;
        }
      }
      const res = await sendRuntimeMessage({ type: 'AISKEL_START_CONFIG_INFER', tabId: tab.id });
      if (res && res.ok) {
        configInferBtn.textContent = '送信を開始しました ✓';
        window.setTimeout(() => { refresh(); }, 1200);
      } else {
        configInferBtn.textContent = '設定推論 (config.json) を実行';
        configInferBtn.disabled = !connected;
        errorBox.hidden = false;
        errorBox.textContent = (res && res.error) ? String(res.error) : '設定推論の開始に失敗しました';
      }
    });

    const reverifyBtn = document.createElement('button');
    reverifyBtn.type = 'button';
    reverifyBtn.className = 'btn-reverify';
    reverifyBtn.disabled = !connected || !tab.is_bound;
    reverifyBtn.textContent = '応答を再検証';
    reverifyBtn.title = tab.is_bound
      ? '最新のAI応答を再スキャンしてパッチ適用・コマンド実行・引き継ぎを再試行します'
      : 'このタブを紐づけると再検証できます';
    reverifyBtn.addEventListener('click', async () => {
      reverifyBtn.disabled = true;
      reverifyBtn.textContent = '再検証中...';
      errorBox.hidden = true;
      const res = await sendRuntimeMessage({ type: 'AISKEL_REVERIFY_RESPONSE', tabId: tab.id });
      if (res && res.ok) {
        reverifyBtn.textContent = '再検証完了 ✓';
        window.setTimeout(() => { refresh(); }, 1200);
      } else {
        reverifyBtn.textContent = '応答を再検証';
        reverifyBtn.disabled = !connected || !tab.is_bound;
        errorBox.hidden = false;
        errorBox.textContent = (res && (res.error || res.message)) ? String(res.error || res.message) : '応答の再検証に失敗しました';
      }
    });

    actions.appendChild(bindBtn);
    actions.appendChild(focusBtn);
    actions.appendChild(reverifyBtn);
    actions.appendChild(configInferBtn);
    card.appendChild(header);
    card.appendChild(urlEl);
    card.appendChild(actions);
    tabList.appendChild(card);
  }
}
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
    errorBox.textContent = (res && res.error) ? String(res.error) : '自動新タブ回数の更新に失敗しました';
  }
  await refresh({ preserveError: hadError });
}

async function refresh(options) {
  const mySeq = ++refreshSeq;
  refreshBtn.disabled = true;
  const storedAllowReorg = await readStoredAllowReorganize();
  const initialStoredAppModeState = await readStoredAppModeState();
  const initialStoredAppMode = initialStoredAppModeState.hasStored ? initialStoredAppModeState.value : undefined;
  const initialStoredAutoVersionState = await readStoredAutoVersionState();
  if (!popupConnected && mySeq === refreshSeq && typeof storedAllowReorg === 'boolean' && !allowReorganizeUpdating) {
    updateAllowReorganizeControls(popupConnected, {}, storedAllowReorg);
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

function extractAutoVersionPayloadFromSource(source) {
  const src = source && typeof source === 'object' ? source : {};
  const nested = src.auto_version && typeof src.auto_version === 'object' ? src.auto_version : null;
  const hasEnabled = typeof src.auto_version_enabled === 'boolean'
    || typeof src.enabled === 'boolean'
    || Boolean(nested && (typeof nested.auto_version_enabled === 'boolean' || typeof nested.enabled === 'boolean'));
  if (!hasEnabled && !nested) {
    return { supported: false };
  }
  const enabled = nested && typeof nested.enabled === 'boolean'
    ? nested.enabled
    : (nested && typeof nested.auto_version_enabled === 'boolean'
      ? nested.auto_version_enabled
      : (typeof src.auto_version_enabled === 'boolean'
        ? src.auto_version_enabled
        : Boolean(src.enabled)));
  const rawDefaultPath = (nested && typeof nested.default_version_file_path === 'string' && nested.default_version_file_path.trim())
    ? nested.default_version_file_path.trim()
    : (typeof src.default_version_file_path === 'string' && src.default_version_file_path.trim()
      ? src.default_version_file_path.trim()
      : defaultAutoVersionPath);
  const rawPath = (nested && typeof nested.version_file_path === 'string' && nested.version_file_path.trim())
    ? nested.version_file_path.trim()
    : (typeof src.version_file_path === 'string' && src.version_file_path.trim()
      ? src.version_file_path.trim()
      : rawDefaultPath);
  const rawVersion = nested && typeof nested.current_version === 'number'
    ? nested.current_version
    : (typeof src.current_version === 'number' ? src.current_version : null);
  const versionSource = (nested && typeof nested.version_source === 'string' && nested.version_source)
    ? nested.version_source
    : (typeof src.version_source === 'string' && src.version_source ? src.version_source : 'unknown');
  const fileExists = nested && typeof nested.file_exists === 'boolean'
    ? nested.file_exists
    : Boolean(src.file_exists);
  return {
    supported: true,
    enabled,
    version_file_path: rawPath,
    default_version_file_path: rawDefaultPath,
    current_version: rawVersion,
    version_source: versionSource,
    file_exists: fileExists,
  };
}

function renderAutoVersionCurrentPill() {
  if (!autoVersionCurrentLabel) return;
  if (!popupConnected || !autoVersionSupported) {
    autoVersionCurrentLabel.textContent = 'v-';
    autoVersionCurrentLabel.className = 'version-pill';
    autoVersionCurrentLabel.title = popupConnected ? '現在のブリッジは自動バージョン管理に非対応です' : '現在のバージョン: 未接続';
    return;
  }
  if (typeof currentAutoVersionNumber === 'number') {
    if (currentAutoVersionFileExists) {
      autoVersionCurrentLabel.textContent = 'v' + currentAutoVersionNumber;
      autoVersionCurrentLabel.className = currentAutoVersionEnabled ? 'version-pill is-active' : 'version-pill';
      autoVersionCurrentLabel.title = '現在バージョン: v' + currentAutoVersionNumber + '（ファイル作成済 / ソース: ' + currentAutoVersionSource + '）';
    } else {
      autoVersionCurrentLabel.textContent = 'v' + currentAutoVersionNumber + ' (未作成)';
      autoVersionCurrentLabel.className = 'version-pill is-uncreated';
      autoVersionCurrentLabel.title = '現在バージョン: v' + currentAutoVersionNumber + '（ファイル未作成 / ソース: ' + currentAutoVersionSource + '）';
    }
    return;
  }
  autoVersionCurrentLabel.textContent = '未作成';
  autoVersionCurrentLabel.className = 'version-pill is-uncreated';
  autoVersionCurrentLabel.title = 'バージョン管理ファイル未作成';
}

function syncAutoVersionSaveButtonVisual() {
  if (!autoVersionSaveBtn || !autoVersionPathInput) return;
  const inputPath = normalizeAutoVersionPathInput(autoVersionPathInput.value);
  const hasUnsavedPath = Boolean(autoVersionPathDirty && inputPath !== currentAutoVersionPath);
  autoVersionSaveBtn.className = hasUnsavedPath
    ? 'btn-primary auto-version-save-btn'
    : 'btn-secondary auto-version-save-btn';
}

function updateAutoVersionControls(connected, source, storedState, statusOverride) {
  popupConnected = Boolean(connected);
  const parsed = extractAutoVersionPayloadFromSource(source);
  if (popupConnected) {
    autoVersionSupported = Boolean(parsed.supported);
    if (parsed.supported) {
      defaultAutoVersionPath = parsed.default_version_file_path || defaultAutoVersionPath;
      const serverEnabled = Boolean(parsed.enabled);
      const serverPath = parsed.version_file_path || defaultAutoVersionPath;
      const hasDirtyLocal = Boolean(storedState && storedState.hasStored && storedState.dirty);
      const localPath = hasDirtyLocal
        ? (normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath)
        : serverPath;
      // 未同期(dirty)のローカル変更が残存している間はサーバー値による表示巻き戻しを抑止
      if (hasDirtyLocal && (Boolean(storedState.enabled) !== serverEnabled || localPath !== serverPath)) {
        currentAutoVersionEnabled = Boolean(storedState.enabled);
        currentAutoVersionPath = localPath;
      } else {
        currentAutoVersionEnabled = serverEnabled;
        currentAutoVersionPath = serverPath;
      }
      currentAutoVersionNumber = parsed.current_version;
      currentAutoVersionSource = parsed.version_source || 'unknown';
      currentAutoVersionFileExists = Boolean(parsed.file_exists);
    } else {
      currentAutoVersionNumber = null;
      currentAutoVersionSource = 'unknown';
      currentAutoVersionFileExists = false;
      if (storedState && storedState.hasStored) {
        currentAutoVersionEnabled = Boolean(storedState.enabled);
        currentAutoVersionPath = normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath;
      }
    }
  } else {
    autoVersionSupported = true;
    currentAutoVersionNumber = null;
    currentAutoVersionSource = 'unknown';
    currentAutoVersionFileExists = false;
    if (storedState && storedState.hasStored) {
      currentAutoVersionEnabled = Boolean(storedState.enabled);
      currentAutoVersionPath = normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath;
    }
  }

  if (autoVersionEnabledCheckbox) {
    if (!autoVersionUpdating) {
      autoVersionEnabledCheckbox.checked = Boolean(currentAutoVersionEnabled);
    }
    autoVersionEnabledCheckbox.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
  }
  if (autoVersionPathInput) {
    autoVersionPathInput.placeholder = defaultAutoVersionPath;
    const isEditing = document.activeElement === autoVersionPathInput;
    if (!autoVersionUpdating && !isEditing && !autoVersionPathDirty) {
      autoVersionPathInput.value = currentAutoVersionPath;
    }
    autoVersionPathInput.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
  }
  if (autoVersionSaveBtn) {
    autoVersionSaveBtn.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
    autoVersionSaveBtn.textContent = autoVersionUpdating ? '保存中...' : '保存';
    syncAutoVersionSaveButtonVisual();
  }
  renderAutoVersionCurrentPill();

  if (autoVersionStatus) {
    if (typeof statusOverride === 'string' && statusOverride) {
      autoVersionStatus.textContent = statusOverride;
    } else if (autoVersionUpdating) {
      autoVersionStatus.textContent = '更新中...';
    } else if (popupConnected && !autoVersionSupported) {
      autoVersionStatus.textContent = '非対応';
    } else if (!popupConnected) {
      autoVersionStatus.textContent = currentAutoVersionEnabled ? 'ON (未接続)' : 'OFF (未接続)';
    } else {
      autoVersionStatus.textContent = currentAutoVersionEnabled ? 'ON' : 'OFF';
    }
  }
}

async function submitAutoVersionUpdate(nextEnabled, rawNextPath, options) {
  if (autoVersionUpdating) return;
  if (popupConnected && !autoVersionSupported) return;
  const opts = options && typeof options === 'object' ? options : {};
  const normalizedPath = normalizeAutoVersionPathInput(rawNextPath);
  if (opts.requireNonEmptyPath && !normalizedPath) {
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = 'バージョン管理用ファイルパスを入力してください';
    }
    return;
  }
  const targetEnabled = typeof nextEnabled === 'boolean' ? nextEnabled : currentAutoVersionEnabled;
  const targetPath = normalizedPath || currentAutoVersionPath || defaultAutoVersionPath;
  const prevEnabled = currentAutoVersionEnabled;
  const prevPath = currentAutoVersionPath;

  autoVersionUpdating = true;
  ++refreshSeq;
  currentAutoVersionEnabled = targetEnabled;
  currentAutoVersionPath = targetPath;
  if (autoVersionPathInput) {
    autoVersionPathInput.value = targetPath;
  }
  updateAutoVersionControls(popupConnected, {
    auto_version_enabled: targetEnabled,
    version_file_path: targetPath,
    default_version_file_path: defaultAutoVersionPath,
    current_version: currentAutoVersionNumber,
    version_source: currentAutoVersionSource,
    file_exists: currentAutoVersionFileExists,
  });

  const prevStored = await readStoredAutoVersionState();
  await writeStoredAutoVersionState(targetEnabled, targetPath, true);
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_AUTO_VERSION',
    auto_version_enabled: targetEnabled,
    version_file_path: targetPath,
    prev_stored: prevStored,
  });
  autoVersionUpdating = false;

  let hadError = false;
  let statusNotice = '';
  if (res && res.connected) {
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    const parsed = extractAutoVersionPayloadFromSource(data);
    const confirmedEnabled = parsed.supported ? Boolean(parsed.enabled) : targetEnabled;
    const confirmedPath = (parsed.supported && parsed.version_file_path) ? parsed.version_file_path : targetPath;
    autoVersionPathDirty = false;
    await writeStoredAutoVersionState(confirmedEnabled, confirmedPath, false);
    if (data.file_created) {
      statusNotice = '作成済';
    } else if (opts.fromSaveButton) {
      statusNotice = '保存済';
    }
    if (errorBox && !opts.preserveError) {
      errorBox.hidden = true;
    }
    updateAutoVersionControls(
      true,
      Object.assign({}, data, {
        auto_version_enabled: confirmedEnabled,
        version_file_path: confirmedPath,
      }),
      undefined,
      statusNotice
    );
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    await restoreStoredAutoVersionState(prevStored);
    const restored = await readStoredAutoVersionState();
    const rollbackEnabled = restored.hasStored ? Boolean(restored.enabled) : prevEnabled;
    const rollbackPath = (restored.hasStored && restored.version_file_path) ? restored.version_file_path : prevPath;
    currentAutoVersionEnabled = rollbackEnabled;
    currentAutoVersionPath = rollbackPath;
    autoVersionPathDirty = false;
    if (autoVersionPathInput) {
      autoVersionPathInput.value = rollbackPath;
    }
    updateAutoVersionControls(popupConnected, {
      auto_version_enabled: rollbackEnabled,
      version_file_path: rollbackPath,
      default_version_file_path: defaultAutoVersionPath,
      current_version: currentAutoVersionNumber,
      version_source: currentAutoVersionSource,
      file_exists: currentAutoVersionFileExists,
    });
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = (res && res.error) ? String(res.error) : '自動バージョン設定の更新に失敗しました';
    }
  } else {
    autoVersionPathDirty = false;
    statusNotice = opts.fromSaveButton ? 'ローカル保存 (未接続)' : '';
    updateAutoVersionControls(false, {}, {
      hasStored: true,
      enabled: targetEnabled,
      version_file_path: targetPath,
    }, statusNotice);
  }

  await refresh({ preserveError: hadError });
}

if (autoVersionEnabledCheckbox) {
  autoVersionEnabledCheckbox.addEventListener('change', () => {
    const inputPath = autoVersionPathInput ? autoVersionPathInput.value : currentAutoVersionPath;
    submitAutoVersionUpdate(autoVersionEnabledCheckbox.checked, inputPath, { fromSaveButton: false });
  });
}
if (autoVersionPathInput) {
  autoVersionPathInput.addEventListener('input', () => {
    const normalized = normalizeAutoVersionPathInput(autoVersionPathInput.value);
    autoVersionPathDirty = normalized !== currentAutoVersionPath;
    syncAutoVersionSaveButtonVisual();
  });
  autoVersionPathInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
      ev.preventDefault();
      submitAutoVersionUpdate(currentAutoVersionEnabled, autoVersionPathInput.value, {
        requireNonEmptyPath: true,
        fromSaveButton: true,
      });
      autoVersionPathInput.blur();
    }
  });
}
if (autoVersionSaveBtn) {
  autoVersionSaveBtn.addEventListener('click', () => {
    const inputPath = autoVersionPathInput ? autoVersionPathInput.value : currentAutoVersionPath;
    submitAutoVersionUpdate(currentAutoVersionEnabled, inputPath, {
      requireNonEmptyPath: true,
      fromSaveButton: true,
    });
  });
}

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
allowReorganizeCheckbox.addEventListener('change', () => submitAllowReorganize(allowReorganizeCheckbox.checked));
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
      if ((msg.binding.current_mode || msg.binding.mode) && !appModeUpdating) {
        updateAppModeControls(true, msg.binding);
      }
      if (!autoVersionUpdating && typeof updateAutoVersionControls === 'function' && (typeof msg.binding.auto_version_enabled === 'boolean' || (msg.binding.auto_version && typeof msg.binding.auto_version === 'object'))) {
        updateAutoVersionControls(true, msg.binding);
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
    }
  });
} catch (_e) {}
try {
  if (chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, areaName) => {
      if (areaName !== 'local' || !changes) return;
      if (changes[ALLOW_REORGANIZE_STORAGE_KEY]) {
        const nextVal = changes[ALLOW_REORGANIZE_STORAGE_KEY].newValue;
        if (typeof nextVal === 'boolean' && !allowReorganizeUpdating) {
          updateAllowReorganizeControls(popupConnected, {}, nextVal);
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
});
const openSettingsBtn = document.getElementById('open-settings-btn');
if (openSettingsBtn) {
  openSettingsBtn.addEventListener('click', () => openExtensionOptionsPage());
}
refreshBtn.addEventListener('click', () => refresh());
refresh();
