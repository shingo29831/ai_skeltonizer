'use strict';

const OPEN_NEW_TAB_STORAGE_KEY = "aiskel_verify_open_new_tab";
const OPEN_NEW_TAB_DIRTY_KEY = "aiskel_verify_open_new_tab_dirty";
const ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize";
const ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty";
const ALLOW_ALL_COMMANDS_STORAGE_KEY = "aiskel_allow_all_commands";
const ALLOW_ALL_COMMANDS_DIRTY_KEY = "aiskel_allow_all_commands_dirty";
const APP_MODE_STORAGE_KEY = "aiskel_app_mode";
const APP_MODE_DIRTY_KEY = "aiskel_app_mode_dirty";
const DEFAULT_APP_MODE = "coding";
const DEFAULT_APP_MODES = [{"mode": "coding", "label": "コーディング"}, {"mode": "slide", "label": "スライド作成"}];
const AUTO_VERSION_ENABLED_STORAGE_KEY = "aiskel_auto_version_enabled";
const AUTO_VERSION_PATH_STORAGE_KEY = "aiskel_auto_version_path";
const AUTO_VERSION_DIRTY_KEY = "aiskel_auto_version_dirty";
const DEFAULT_AUTO_VERSION_ENABLED = false;
const DEFAULT_VERSION_FILE_PATH = ".aiskel/version.txt";
const INTERRUPTED_TASK_STORAGE_KEY = 'aiskel_interrupted_task_state';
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
    metaParts.push(`AI検証 ${verifyCount}回`);
  }
  const cpId = t.checkpoint_id ? String(t.checkpoint_id).trim() : '';
  if (cpId) {
    metaParts.push(`CP: ${cpId}`);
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
          dirty: Boolean(items && items[OPEN_NEW_TAB_DIRTY_KEY]),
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
    reverifyBtn.textContent = '推論を復帰';
    reverifyBtn.title = tab.is_bound
      ? '止まった推論・自動処理を復帰します（最新応答を再確認して適用・次タスク進行を再開）'
      : 'このタブを紐づけると推論を復帰できます';
    reverifyBtn.addEventListener('click', async () => {
      reverifyBtn.disabled = true;
      reverifyBtn.textContent = '復帰中...';
      errorBox.hidden = true;
      const res = await sendRuntimeMessage({ type: 'AISKEL_REVERIFY_RESPONSE', tabId: tab.id });
      if (res && res.ok) {
        reverifyBtn.textContent = '復帰完了 ✓';
        window.setTimeout(() => { refresh(); }, 1200);
      } else {
        reverifyBtn.textContent = '推論を復帰';
        reverifyBtn.disabled = !connected || !tab.is_bound;
        errorBox.hidden = false;
        errorBox.textContent = (res && (res.error || res.message)) ? String(res.error || res.message) : '推論の復帰に失敗しました';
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
const LATEST_INTENT_STORAGE_KEY = 'aiskel_latest_intent_state';
const showIntentPopupBtn = document.getElementById('show-intent-popup-btn');
const intentBtnTextEl = document.getElementById('intent-btn-text');
const intentBtnBadgeEl = document.getElementById('intent-btn-badge');
let currentLatestIntent = null;
let hasLatestIntent = false;
let intentPopupOpening = false;
let intentPopupFeedbackTimer = null;
let lastRenderedIntentSignature = '';
let lastIntentPopupErrorText = '';

function isIntentPopupOpening() {
  return intentPopupOpening;
}

function clearIntentPopupFeedbackTimer() {
  if (intentPopupFeedbackTimer !== null) {
    window.clearTimeout(intentPopupFeedbackTimer);
    intentPopupFeedbackTimer = null;
  }
}

function pickIntentStringField(obj, keys) {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return String(obj[key]).trim();
    }
  }
  return '';
}

function normalizeIntentTargetFilesList(rawFiles) {
  const list = Array.isArray(rawFiles) ? rawFiles : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (item && typeof item === 'object') {
      const fromPath = pickIntentStringField(item, ['from', 'old_path', 'oldPath', 'source']);
      const toPath = pickIntentStringField(item, ['to', 'new_path', 'newPath', 'target', 'dest']);
      if (fromPath && toPath) {
        text = fromPath + ' -> ' + toPath;
      } else {
        const filePath = pickIntentStringField(item, ['path', 'file', 'rel_path']);
        if (filePath) {
          const act = String(item.action || '').trim().toLowerCase();
          if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !/\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(filePath)) {
            text = filePath + ' (削除)';
          } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !/\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(filePath)) {
            text = filePath + ' (新規)';
          } else {
            text = filePath;
          }
        }
      }
    }
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push(text);
  }
  return out;
}

function normalizeLatestIntentPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const explicitFlag = typeof raw.has_latest_intent === 'boolean'
    ? raw.has_latest_intent
    : (typeof raw.hasLatestIntent === 'boolean' ? raw.hasLatestIntent : null);
  if (explicitFlag === false) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const hasDirectIntentFields = raw.reason_text != null
    || raw.reasonText != null
    || raw.reason != null
    || Array.isArray(raw.target_files)
    || Array.isArray(raw.targetFiles)
    || Array.isArray(raw.files)
    || raw.commit_message != null
    || raw.commitMessage != null;
  const candidate = (raw.latest_intent && typeof raw.latest_intent === 'object' && !Array.isArray(raw.latest_intent))
    ? raw.latest_intent
    : ((raw.intent_summary && typeof raw.intent_summary === 'object' && !Array.isArray(raw.intent_summary))
      ? raw.intent_summary
      : (hasDirectIntentFields ? raw : null));
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const reasonText = pickIntentStringField(candidate, ['reason_text', 'reasonText', 'reason']);
  const rawFiles = Array.isArray(candidate.target_files)
    ? candidate.target_files
    : (Array.isArray(candidate.targetFiles) ? candidate.targetFiles : (Array.isArray(candidate.files) ? candidate.files : []));
  const targetFiles = normalizeIntentTargetFilesList(rawFiles);
  const commitMessage = pickIntentStringField(candidate, ['commit_message', 'commitMessage']);
  if (!reasonText && targetFiles.length === 0 && !commitMessage) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  return {
    hasLatestIntent: true,
    latestIntent: Object.assign({}, candidate, {
      reason_text: reasonText,
      target_files: targetFiles,
      commit_message: commitMessage,
    }),
  };
}

function buildPopupIntentSignature(intent) {
  if (!intent) return '';
  return JSON.stringify({
    t: intent.title || '',
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    s: intent.status_label || '',
    u: intent.updated_at || 0,
  });
}

function readStoredLatestIntentState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasLatestIntent: false, latestIntent: null });
        return;
      }
      chrome.storage.local.get([LATEST_INTENT_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasLatestIntent: false, latestIntent: null });
          return;
        }
        resolve(normalizeLatestIntentPayload(items && items[LATEST_INTENT_STORAGE_KEY]));
      });
    } catch (_err) {
      resolve({ hasLatestIntent: false, latestIntent: null });
    }
  });
}

function renderLatestIntentState(nextState) {
  if (!showIntentPopupBtn) return;
  if (nextState !== undefined) {
    const normalized = normalizeLatestIntentPayload(nextState);
    const nextSig = normalized.hasLatestIntent ? buildPopupIntentSignature(normalized.latestIntent) : '';
    if (nextSig !== lastRenderedIntentSignature) {
      clearIntentPopupFeedbackTimer();
      lastRenderedIntentSignature = nextSig;
    }
    hasLatestIntent = normalized.hasLatestIntent;
    currentLatestIntent = normalized.latestIntent;
  }
  if (intentPopupOpening) {
    showIntentPopupBtn.disabled = true;
    showIntentPopupBtn.className = 'btn-intent is-ready';
    if (intentBtnTextEl) intentBtnTextEl.textContent = '中央ポップアップを表示中...';
    if (intentBtnBadgeEl) intentBtnBadgeEl.hidden = true;
    return;
  }
  if (!hasLatestIntent || !currentLatestIntent) {
    clearIntentPopupFeedbackTimer();
    lastRenderedIntentSignature = '';
    showIntentPopupBtn.disabled = true;
    showIntentPopupBtn.className = 'btn-intent is-empty';
    showIntentPopupBtn.title = 'AIの最新応答から変更理由・対象ファイルが取得されると有効になります';
    if (intentBtnTextEl) intentBtnTextEl.textContent = 'AIの変更内容: 未取得';
    if (intentBtnBadgeEl) {
      intentBtnBadgeEl.hidden = true;
      intentBtnBadgeEl.textContent = '';
    }
    return;
  }
  const fileCount = Array.isArray(currentLatestIntent.target_files)
    ? currentLatestIntent.target_files.length
    : 0;
  const statusLabel = String(currentLatestIntent.status_label || '').trim();
  const isApproval = /承認待ち|要承認/.test(statusLabel);
  showIntentPopupBtn.disabled = false;
  showIntentPopupBtn.className = isApproval ? 'btn-intent is-ready is-approval' : 'btn-intent is-ready';
  const titleLine = String(currentLatestIntent.title || '').trim();
  showIntentPopupBtn.title = titleLine
    ? (titleLine + ' — クリックして対象ページの画面中央に表示')
    : 'クリックして対象ページの画面中央にAIの変更内容を表示';
  if (intentBtnTextEl) {
    intentBtnTextEl.textContent = 'AIの変更内容を表示（' + fileCount + '件）';
  }
  if (intentBtnBadgeEl) {
    intentBtnBadgeEl.hidden = false;
    // クリック直後の表示済フィードバック期間中に定期再描画でバッジが上書きされるのを防ぐ
    if (intentPopupFeedbackTimer === null) {
      intentBtnBadgeEl.textContent = statusLabel || '詳細';
    }
  }
}

async function openLatestIntentPopup() {
  if (intentPopupOpening || !hasLatestIntent || !currentLatestIntent) return;
  clearIntentPopupFeedbackTimer();
  intentPopupOpening = true;
  renderLatestIntentState();
  let res = null;
  try {
    const msg = {
      type: 'AISKEL_SHOW_INTENT_POPUP',
      refresh: popupConnected,
      backdrop_dismiss: true,
    };
    // 接続中はバックグラウンドで最新同期し、未接続時のみポップアップ保持内容を渡す
    if (!popupConnected) {
      msg.intent_summary = currentLatestIntent;
    }
    res = await sendRuntimeMessage(msg);
  } catch (err) {
    res = { ok: false, error: String((err && err.message) || err || '表示に失敗しました') };
  } finally {
    intentPopupOpening = false;
  }
  if (res && (typeof res.has_latest_intent === 'boolean' || res.latest_intent !== undefined)) {
    renderLatestIntentState(res);
  } else {
    renderLatestIntentState();
  }
  if (res && res.ok) {
    const hadOwnError = Boolean(lastIntentPopupErrorText && errorBox && errorBox.textContent === lastIntentPopupErrorText);
    lastIntentPopupErrorText = '';
    if (popupConnected) {
      errorBox.hidden = true;
    } else if (hadOwnError && typeof refresh === 'function') {
      refresh();
    }
    if (intentBtnBadgeEl) {
      intentBtnBadgeEl.hidden = false;
      intentBtnBadgeEl.textContent = '表示済 ✓';
    }
    intentPopupFeedbackTimer = window.setTimeout(() => {
      intentPopupFeedbackTimer = null;
      renderLatestIntentState();
    }, 1500);
    return;
  }
  const errMsg = String(
    (res && (res.error || res.message)) || '対象タブにAIの変更内容ポップアップを表示できませんでした'
  );
  lastIntentPopupErrorText = errMsg;
  errorBox.hidden = false;
  errorBox.textContent = errMsg;
}

async function syncRefreshLatestIntentState(res, connected, mySeq, getLatestSeq) {
  if (intentPopupOpening) return;
  if (res && (typeof res.has_latest_intent === 'boolean' || res.latest_intent !== undefined)) {
    if (!connected && !res.has_latest_intent && res.stored_latest_intent) {
      renderLatestIntentState({ has_latest_intent: true, latest_intent: res.stored_latest_intent });
    } else {
      renderLatestIntentState({
        has_latest_intent: res.has_latest_intent,
        latest_intent: res.latest_intent,
      });
    }
    return;
  }
  if (!connected && res && res.stored_latest_intent) {
    renderLatestIntentState({ has_latest_intent: true, latest_intent: res.stored_latest_intent });
    return;
  }
  if (connected) {
    const intentRes = await sendRuntimeMessage({ type: 'AISKEL_GET_LATEST_INTENT', refresh: true });
    if (mySeq !== getLatestSeq()) return;
    const intentData = (intentRes && intentRes.data && typeof intentRes.data === 'object') ? intentRes.data : intentRes;
    renderLatestIntentState(intentData || { has_latest_intent: false, latest_intent: null });
    return;
  }
  const fallbackIntent = await readStoredLatestIntentState();
  if (mySeq !== getLatestSeq()) return;
  renderLatestIntentState(fallbackIntent);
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
  const storedOpenNewTab = await readStoredOpenNewTab();
  const storedAllowReorg = await readStoredAllowReorganize();
  const storedAllowAllCommands = await readStoredAllowAllCommands();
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
    const bindingOpenNewTab = (connected && binding)
      ? (typeof binding.patch_handoff_open_new_tab === 'boolean'
        ? binding.patch_handoff_open_new_tab
        : (typeof binding.open_new_tab === 'boolean' ? binding.open_new_tab : undefined))
      : undefined;
    if (connected && typeof bindingOpenNewTab === 'boolean') {
      updateOpenNewTabControls(true, binding);
    } else {
      const offlineOpenNewTab = typeof (res && res.stored_open_new_tab) === 'boolean'
        ? res.stored_open_new_tab
        : storedOpenNewTab;
      updateOpenNewTabControls(connected, binding, offlineOpenNewTab);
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
