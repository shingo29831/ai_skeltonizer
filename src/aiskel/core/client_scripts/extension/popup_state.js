'use strict';

const ALLOW_REORGANIZE_STORAGE_KEY = __ALLOW_REORGANIZE_STORAGE_KEY__;
const ALLOW_REORGANIZE_DIRTY_KEY = __ALLOW_REORGANIZE_DIRTY_KEY__;
const APP_MODE_STORAGE_KEY = __APP_MODE_STORAGE_KEY__;
const APP_MODE_DIRTY_KEY = __APP_MODE_DIRTY_KEY__;
const DEFAULT_APP_MODE = __DEFAULT_APP_MODE__;
const DEFAULT_APP_MODES = __DEFAULT_APP_MODES__;
const AUTO_VERSION_ENABLED_STORAGE_KEY = __AUTO_VERSION_ENABLED_STORAGE_KEY__;
const AUTO_VERSION_PATH_STORAGE_KEY = __AUTO_VERSION_PATH_STORAGE_KEY__;
const AUTO_VERSION_DIRTY_KEY = __AUTO_VERSION_DIRTY_KEY__;
const DEFAULT_AUTO_VERSION_ENABLED = __DEFAULT_AUTO_VERSION_ENABLED__;
const DEFAULT_VERSION_FILE_PATH = __DEFAULT_VERSION_FILE_PATH__;
const INTERRUPTED_TASK_STORAGE_KEY = 'aiskel_interrupted_task_state';
const OPEN_NEW_TAB_STORAGE_KEY = 'aiskel_verify_open_new_tab';
const OPEN_NEW_TAB_DIRTY_KEY = 'aiskel_verify_open_new_tab_dirty';
const ALLOW_ALL_COMMANDS_STORAGE_KEY = 'aiskel_allow_all_commands';
const ALLOW_ALL_COMMANDS_DIRTY_KEY = 'aiskel_allow_all_commands_dirty';
const execBadge = document.getElementById('exec-badge');
const connBadge = document.getElementById('conn-badge');
const interruptedTaskBanner = document.getElementById('interrupted-task-banner');
const interruptedProgressBadge = document.getElementById('interrupted-progress-badge');
const interruptedTaskDetail = document.getElementById('interrupted-task-detail');
const resumeInterruptedBtn = document.getElementById('resume-interrupted-btn');
const discardInterruptedBtn = document.getElementById('discard-interrupted-btn');
const interruptedDiscardConfirm = document.getElementById('interrupted-discard-confirm');
const confirmDiscardInterruptedBtn = document.getElementById('confirm-discard-interrupted-btn');
const cancelDiscardInterruptedBtn = document.getElementById('cancel-discard-interrupted-btn');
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
const openNewTabCheckbox = document.getElementById('open-new-tab-checkbox');
const openNewTabStatus = document.getElementById('open-new-tab-status');
const allowReorganizeCheckbox = document.getElementById('allow-reorganize-checkbox');
const allowReorganizeStatus = document.getElementById('allow-reorganize-status');
const allowAllCommandsCheckbox = document.getElementById('allow-all-commands-checkbox');
const allowAllCommandsStatus = document.getElementById('allow-all-commands-status');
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
let currentOpenNewTab = true;
let openNewTabUpdating = false;
let currentAllowReorganize = false;
let allowReorganizeUpdating = false;
let currentAllowAllCommands = false;
let allowAllCommandsUpdating = false;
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
let currentExecRunning = false;
let currentInterruptedTask = null;
let hasInterruptedTask = false;
let interruptedTaskBusy = false;
let interruptedDiscardConfirming = false;

function formatInterruptedPhaseLabel(rawPhase) {
  const key = String(rawPhase || '').trim().toLowerCase();
  if (!key) return '';
  const map = {
    verifying: '検証中',
    verify: '検証中',
    reverify: '再検証中',
    generating: 'コード生成中',
    generate: 'コード生成中',
    applying: '適用中',
    apply: '適用中',
    planning: '計画中',
    discovery: '調査中',
    handoff: '引き継ぎ中',
    interrupted: '中断',
  };
  return map[key] || String(rawPhase).trim();
}

function normalizeInterruptedTaskPayload(raw) {
  if (!raw || typeof raw !== 'object') {
    return { hasInterruptedTask: false, interruptedTask: null };
  }
  const candidate = (raw.interrupted_task && typeof raw.interrupted_task === 'object')
    ? raw.interrupted_task
    : (raw.task && typeof raw.task === 'object' ? raw.task : raw);
  const explicitFlag = typeof raw.has_interrupted_task === 'boolean'
    ? raw.has_interrupted_task
    : (typeof raw.hasInterruptedTask === 'boolean' ? raw.hasInterruptedTask : null);
  const hasTaskObj = Boolean(
    candidate &&
    typeof candidate === 'object' &&
    (candidate.checkpoint_id || candidate.task_id || candidate.handoff_id || candidate.title || candidate.phase || candidate.status || typeof candidate.task_index === 'number' || typeof candidate.total_tasks === 'number')
  );
  if (explicitFlag === false || !hasTaskObj) {
    return { hasInterruptedTask: false, interruptedTask: null };
  }
  return { hasInterruptedTask: true, interruptedTask: candidate };
}

function readStoredInterruptedTaskState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasInterruptedTask: false, interruptedTask: null });
        return;
      }
      chrome.storage.local.get([INTERRUPTED_TASK_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasInterruptedTask: false, interruptedTask: null });
          return;
        }
        resolve(normalizeInterruptedTaskPayload(items && items[INTERRUPTED_TASK_STORAGE_KEY]));
      });
    } catch (_err) {
      resolve({ hasInterruptedTask: false, interruptedTask: null });
    }
  });
}

function formatInterruptedTaskProgress(task) {
  const t = task && typeof task === 'object' ? task : {};
  const rawIdx = typeof t.task_index === 'number'
    ? t.task_index
    : (typeof t.current_task_index === 'number' ? t.current_task_index : null);
  const rawTotal = typeof t.total_tasks === 'number'
    ? t.total_tasks
    : (typeof t.task_count === 'number' ? t.task_count : null);
  const idxText = (typeof rawIdx === 'number' && rawIdx > 0)
    ? (typeof rawTotal === 'number' && rawTotal > 0 ? `${rawIdx}/${rawTotal}` : `${rawIdx}件目`)
    : '';
  const phaseLabel = formatInterruptedPhaseLabel(t.phase || t.resumed_phase || t.status);
  return [idxText, phaseLabel].filter(Boolean).join(' ') || '中断中';
}

function formatInterruptedTaskDetail(task) {
  const t = task && typeof task === 'object' ? task : {};
  const title = String(t.title || t.task_title || t.summary || t.goal || t.checkpoint_id || '未完了タスク').trim();
  const verifyCount = typeof t.verification_count === 'number'
    ? t.verification_count
    : (typeof t.verify_count === 'number' ? t.verify_count : (typeof t.ai_verify_count === 'number' ? t.ai_verify_count : null));
  const metaParts = [];
  if (typeof verifyCount === 'number' && verifyCount >= 0) {
    metaParts.push(`AI検証 ${verifyCount}回`); } const cpId = t.checkpoint_id ? String(t.checkpoint_id).trim() : ''; if (cpId) { metaParts.push(`CP: ${cpId}`);
  }
  return metaParts.length > 0 ? `${title}（${metaParts.join(' / ')}）` : title;
}

function renderInterruptedTaskState(nextState) {
  if (!interruptedTaskBanner) return;
  if (nextState && typeof nextState === 'object') {
    const normalized = normalizeInterruptedTaskPayload(nextState);
    hasInterruptedTask = normalized.hasInterruptedTask;
    currentInterruptedTask = normalized.interruptedTask;
  }
  // タスク実行中は中断タスク通知バナーを表示しない
  if (!hasInterruptedTask || !currentInterruptedTask || currentExecRunning) {
    interruptedDiscardConfirming = false;
    interruptedTaskBanner.hidden = true;
    if (interruptedDiscardConfirm) interruptedDiscardConfirm.hidden = true;
    return;
  }
  interruptedTaskBanner.hidden = false;
  if (interruptedProgressBadge) {
    interruptedProgressBadge.textContent = formatInterruptedTaskProgress(currentInterruptedTask);
  }
  if (interruptedTaskDetail) {
    interruptedTaskDetail.textContent = formatInterruptedTaskDetail(currentInterruptedTask);
  }
  if (interruptedDiscardConfirm) {
    interruptedDiscardConfirm.hidden = !interruptedDiscardConfirming;
  }
  const disabled = interruptedTaskBusy || currentExecRunning;
  if (resumeInterruptedBtn) {
    resumeInterruptedBtn.disabled = disabled;
    resumeInterruptedBtn.textContent = interruptedTaskBusy ? '処理中...' : 'タスクを復帰';
  }
  if (discardInterruptedBtn) {
    discardInterruptedBtn.disabled = disabled || interruptedDiscardConfirming;
  }
  if (confirmDiscardInterruptedBtn) {
    confirmDiscardInterruptedBtn.disabled = disabled;
    confirmDiscardInterruptedBtn.textContent = interruptedTaskBusy ? 'ロールバック中...' : '確定して元に戻す';
  }
  if (cancelDiscardInterruptedBtn) {
    cancelDiscardInterruptedBtn.disabled = interruptedTaskBusy;
  }
}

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
  currentExecRunning = running;
  renderInterruptedTaskState();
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

function readStoredAllowAllCommandsState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: false, dirty: false });
        return;
      }
      chrome.storage.local.get([ALLOW_ALL_COMMANDS_STORAGE_KEY, ALLOW_ALL_COMMANDS_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: false, dirty: false });
          return;
        }
        const val = items && items[ALLOW_ALL_COMMANDS_STORAGE_KEY];
        const hasStored = typeof val === 'boolean';
        resolve({
          hasStored,
          value: hasStored ? val : false,
          dirty: Boolean(items && items[ALLOW_ALL_COMMANDS_DIRTY_KEY]),
        });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: false, dirty: false });
    }
  });
}

function readStoredAllowAllCommands() {
  return readStoredAllowAllCommandsState().then((state) => (state.hasStored ? state.value : undefined));
}

function writeStoredAllowAllCommands(value, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const payload = {};
      payload[ALLOW_ALL_COMMANDS_STORAGE_KEY] = Boolean(value);
      if (typeof dirty === 'boolean') {
        payload[ALLOW_ALL_COMMANDS_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function readStoredOpenNewTabState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: true, dirty: false });
        return;
      }
      chrome.storage.local.get([OPEN_NEW_TAB_STORAGE_KEY, OPEN_NEW_TAB_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: true, dirty: false });
          return;
        }
        const val = items && items[OPEN_NEW_TAB_STORAGE_KEY];
        const hasStored = typeof val === 'boolean';
        resolve({
          hasStored,
          value: hasStored ? val : true,
          dirty: hasStored ? Boolean(items && items[OPEN_NEW_TAB_DIRTY_KEY]) : false,
        });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: true, dirty: false });
    }
  });
}

function readStoredOpenNewTab() {
  return readStoredOpenNewTabState().then((state) => (state.hasStored ? state.value : undefined));
}

function writeStoredOpenNewTab(value, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const payload = {};
      payload[OPEN_NEW_TAB_STORAGE_KEY] = Boolean(value);
      if (typeof dirty === 'boolean') {
        payload[OPEN_NEW_TAB_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function restoreStoredOpenNewTabState(prevState) {
  if (prevState && prevState.hasStored) {
    return writeStoredOpenNewTab(Boolean(prevState.value), Boolean(prevState.dirty));
  }
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.remove([OPEN_NEW_TAB_STORAGE_KEY, OPEN_NEW_TAB_DIRTY_KEY], () => {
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
