import { AISTUDIO_TAB_PATTERNS, INTERRUPTED_TASK_STORAGE_KEY } from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { formatTabId } from './tab_utils.js';

export function normalizeInterruptedTaskState(data) {
  const raw = data && typeof data === 'object' ? data : {};
  const taskObj = raw.interrupted_task && typeof raw.interrupted_task === 'object'
    ? Object.assign({}, raw.interrupted_task)
    : null;
  const hasInterrupted = Boolean(raw.has_interrupted_task && taskObj);
  return {
    has_interrupted_task: hasInterrupted,
    interrupted_task: hasInterrupted ? taskObj : null,
    updated_at: Date.now(),
  };
}

export function getInterruptedTaskState() {
  return {
    has_interrupted_task: Boolean(bgState.bridgeInterruptedTaskState && bgState.bridgeInterruptedTaskState.has_interrupted_task),
    interrupted_task: bgState.bridgeInterruptedTaskState && bgState.bridgeInterruptedTaskState.interrupted_task
      ? Object.assign({}, bgState.bridgeInterruptedTaskState.interrupted_task)
      : null,
    updated_at: (bgState.bridgeInterruptedTaskState && bgState.bridgeInterruptedTaskState.updated_at) || 0,
  };
}

export function readStoredInterruptedTaskState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ has_interrupted_task: false, interrupted_task: null, updated_at: 0 });
        return;
      }
      chrome.storage.local.get([INTERRUPTED_TASK_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ has_interrupted_task: false, interrupted_task: null, updated_at: 0 });
          return;
        }
        const saved = items && items[INTERRUPTED_TASK_STORAGE_KEY];
        resolve(normalizeInterruptedTaskState(saved));
      });
    } catch (_err) {
      resolve({ has_interrupted_task: false, interrupted_task: null, updated_at: 0 });
    }
  });
}

export function writeStoredInterruptedTaskState(state) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const normalized = normalizeInterruptedTaskState(state);
      const payload = {};
      payload[INTERRUPTED_TASK_STORAGE_KEY] = normalized;
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

export function updateInterruptedTaskBadge(state, executionState) {
  const isRunning = executionState
    ? Boolean(executionState.running)
    : (bgState.activeLocalCommands.size > 0
      || Boolean(
        bgState.bridgeExecutionState
        && bgState.bridgeExecutionState.running
        && Array.isArray(bgState.bridgeExecutionState.commands)
        && bgState.bridgeExecutionState.commands.length > 0
      ));
  // 実行中バッジ(RUN)を上書きしないよう非実行時のみ中断通知バッジを反映
  if (isRunning) {
    return;
  }
  const current = state ? normalizeInterruptedTaskState(state) : getInterruptedTaskState();
  try {
    if (typeof chrome === 'undefined' || !chrome.action) return;
    if (current.has_interrupted_task && current.interrupted_task) {
      const task = current.interrupted_task;
      const curNum = typeof task.current_task_number === 'number' ? task.current_task_number : 0;
      const totalNum = typeof task.total_tasks === 'number' ? task.total_tasks : 0;
      const progressLabel = curNum > 0 && totalNum > 0 ? (' (' + curNum + '/' + totalNum + ')') : '';
      chrome.action.setBadgeText({ text: '!' }, () => { void chrome.runtime.lastError; });
      chrome.action.setBadgeBackgroundColor({ color: '#dc2626' }, () => { void chrome.runtime.lastError; });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        chrome.action.setBadgeTextColor({ color: '#ffffff' }, () => { void chrome.runtime.lastError; });
      }
      chrome.action.setTitle({
        title: bgState.baseActionTitle + ' - 中断タスクあり' + progressLabel,
      }, () => { void chrome.runtime.lastError; });
    } else {
      chrome.action.setBadgeText({ text: '' }, () => { void chrome.runtime.lastError; });
      chrome.action.setTitle({ title: bgState.baseActionTitle }, () => { void chrome.runtime.lastError; });
    }
  } catch (_e) {}
}

export function broadcastInterruptedTaskUpdated(state) {
  const current = state ? normalizeInterruptedTaskState(state) : getInterruptedTaskState();
  const msgPayload = {
    type: 'AISKEL_INTERRUPTED_TASK_UPDATED',
    has_interrupted_task: current.has_interrupted_task,
    interrupted_task: current.interrupted_task,
    updated_at: current.updated_at,
  };
  try {
    const maybePromise = chrome.runtime.sendMessage(msgPayload, () => { void chrome.runtime.lastError; });
    if (maybePromise && typeof maybePromise.catch === 'function') {
      maybePromise.catch(() => {});
    }
  } catch (_e) {}
  try {
    chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        try {
          chrome.tabs.sendMessage(
            tab.id,
            Object.assign({}, msgPayload, { tab_id: formatTabId(tab.id) }),
            () => { void chrome.runtime.lastError; }
          );
        } catch (_e) {}
      }
    });
  } catch (_e) {}
}

export async function syncInterruptedTaskFromBridgeStatus(reachable, data) {
  const prev = getInterruptedTaskState();
  const next = reachable && data
    ? normalizeInterruptedTaskState(data)
    : { has_interrupted_task: false, interrupted_task: null, updated_at: Date.now() };
  const prevKey = JSON.stringify({
    has: prev.has_interrupted_task,
    id: prev.interrupted_task && prev.interrupted_task.checkpoint_id,
    phase: prev.interrupted_task && prev.interrupted_task.phase,
    cur: prev.interrupted_task && prev.interrupted_task.current_task_number,
    verify: prev.interrupted_task && prev.interrupted_task.verify_count,
  });
  const nextKey = JSON.stringify({
    has: next.has_interrupted_task,
    id: next.interrupted_task && next.interrupted_task.checkpoint_id,
    phase: next.interrupted_task && next.interrupted_task.phase,
    cur: next.interrupted_task && next.interrupted_task.current_task_number,
    verify: next.interrupted_task && next.interrupted_task.verify_count,
  });
  bgState.bridgeInterruptedTaskState = next;
  await writeStoredInterruptedTaskState(next);
  updateInterruptedTaskBadge(next);
  if (prevKey !== nextKey) {
    broadcastInterruptedTaskUpdated(next);
  }
  return next;
}

export async function refreshInterruptedTaskStateFromBridge() {
  try {
    const res = await bridgeRequest('/api/tasks/interrupted', 'GET');
    const synced = await syncInterruptedTaskFromBridgeStatus(
      Boolean(res && res.reachable),
      res && res.connected ? res.data : null
    );
    return { res, state: synced };
  } catch (err) {
    const synced = await syncInterruptedTaskFromBridgeStatus(false, null);
    return {
      res: { reachable: false, connected: false, status: 0, data: {}, error: String(err) },
      state: synced,
    };
  }
}
