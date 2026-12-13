import { AISTUDIO_TAB_PATTERNS } from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { formatTabId } from './tab_utils.js';
import { applyLatestIntentFieldsToData, syncLatestIntentFromBridgeData } from './latest_intent_sync.js';
import { syncInterruptedTaskFromBridgeStatus, updateInterruptedTaskBadge } from './interrupted_task_sync.js';

export function parseTimestampMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === 'string' && value.trim()) {
    const trimmed = value.trim();
    if (/^\d+(\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num) && num > 0) {
        return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 0;
}

export function normalizeExecutionItem(raw, fallbackData) {
  const now = Date.now();
  const obj = raw && typeof raw === 'object' ? raw : {};
  const fb = fallbackData && typeof fallbackData === 'object' ? fallbackData : {};
  const command = String(
    obj.command || obj.cmd || obj.label || obj.name ||
    (typeof raw === 'string' ? raw : '') ||
    fb.running_command || fb.executing_command || fb.current_command || fb.command || ''
  ).trim();
  const kind = String(obj.kind || obj.type || fb.running_command_kind || fb.command_kind || fb.execution_kind || 'bridge').trim();
  const tabId = String(obj.tab_id || fb.running_tab_id || fb.tab_id || '').trim();
  let elapsedMs = 0;
  if (typeof obj.elapsed_ms === 'number' && Number.isFinite(obj.elapsed_ms)) {
    elapsedMs = Math.max(0, Math.round(obj.elapsed_ms));
  } else if (typeof obj.elapsed_sec === 'number' && Number.isFinite(obj.elapsed_sec)) {
    elapsedMs = Math.max(0, Math.round(obj.elapsed_sec * 1000));
  } else if (typeof obj.elapsed_seconds === 'number' && Number.isFinite(obj.elapsed_seconds)) {
    elapsedMs = Math.max(0, Math.round(obj.elapsed_seconds * 1000));
  } else if (typeof fb.command_elapsed_ms === 'number' && Number.isFinite(fb.command_elapsed_ms)) {
    elapsedMs = Math.max(0, Math.round(fb.command_elapsed_ms));
  } else if (typeof fb.command_elapsed_sec === 'number' && Number.isFinite(fb.command_elapsed_sec)) {
    elapsedMs = Math.max(0, Math.round(fb.command_elapsed_sec * 1000));
  } else if (typeof fb.elapsed_sec === 'number' && Number.isFinite(fb.elapsed_sec)) {
    elapsedMs = Math.max(0, Math.round(fb.elapsed_sec * 1000));
  }
  let startedAt = parseTimestampMs(
    obj.started_at_ms || fb.started_at_ms ||
    obj.started_at || obj.start_time || fb.command_started_at || fb.execution_started_at || fb.started_at
  );
  if ((!startedAt || (!obj.started_at_ms && !fb.started_at_ms && elapsedMs > 0)) && elapsedMs > 0) {
    startedAt = Math.max(1, now - elapsedMs);
  }
  if (startedAt && elapsedMs === 0) {
    elapsedMs = Math.max(0, now - startedAt);
  }
  return {
    command: command || 'aiskel コマンド',
    kind: kind || 'bridge',
    tab_id: tabId,
    started_at: startedAt || now,
    elapsed_ms: elapsedMs,
    source: 'bridge',
  };
}

export function extractBridgeExecutionState(data) {
  if (!data || typeof data !== 'object') {
    return { running: false, commands: [] };
  }
  const listCandidates = [data.running_commands, data.active_commands, data.executions];
  for (const list of listCandidates) {
    if (Array.isArray(list) && list.length > 0) {
      const items = list
        .filter((item) => item && (typeof item !== 'object' || (item.running !== false && item.active !== false && item.is_running !== false)))
        .map((item) => normalizeExecutionItem(item, data));
      if (items.length > 0) {
        return { running: true, commands: items };
      }
    }
  }
  const objCandidates = [
    data.execution,
    data.command_execution,
    data.active_execution,
    data.running_command,
    data.active_command,
    data.current_command,
  ];
  for (const cand of objCandidates) {
    if (!cand) continue;
    if (typeof cand === 'object') {
      const explicitStopped = cand.running === false || cand.active === false || cand.is_running === false || cand.is_executing === false;
      if (explicitStopped) continue;
      if (Array.isArray(cand.commands) && cand.commands.length > 0) {
        const subItems = cand.commands
          .filter((item) => item && (typeof item !== 'object' || (item.running !== false && item.active !== false && item.is_running !== false)))
          .map((item) => normalizeExecutionItem(item, cand));
        if (subItems.length > 0) {
          return { running: true, commands: subItems };
        }
      }
      const explicitRunning = cand.running === true || cand.active === true || cand.is_running === true || cand.is_executing === true;
      const hasCommand = Boolean(String(cand.command || cand.cmd || cand.label || '').trim());
      if (explicitRunning || hasCommand) {
        return { running: true, commands: [normalizeExecutionItem(cand, data)] };
      }
    } else if (typeof cand === 'string' && cand.trim()) {
      return { running: true, commands: [normalizeExecutionItem(cand, data)] };
    }
  }
  const flatRunning = Boolean(
    data.is_executing || data.executing || data.is_command_running || data.command_running || data.is_running || data.busy
  );
  if (flatRunning) {
    return { running: true, commands: [normalizeExecutionItem(null, data)] };
  }
  return { running: false, commands: [] };
}

export function isCompatibleCommandKind(localKind, bridgeKind) {
  const lk = String(localKind || '');
  const bk = String(bridgeKind || '');
  if (!bk || bk === 'bridge') return true;
  if (lk === bk) return true;
  if (lk.indexOf('_handoff') !== -1 && (bk === 'auto_check' || bk === 'auto_apply')) return true;
  return false;
}

export function getMergedExecutionState() {
  const now = Date.now();
  const localItems = Array.from(bgState.activeLocalCommands.values()).map((item) => ({
    command: item.command,
    kind: item.kind,
    tab_id: item.tab_id,
    started_at: item.started_at,
    elapsed_ms: Math.max(0, now - item.started_at),
    source: 'extension',
  }));
  const bridgeItems = (bgState.bridgeExecutionState && bgState.bridgeExecutionState.running && Array.isArray(bgState.bridgeExecutionState.commands))
    ? bgState.bridgeExecutionState.commands.map((item) => ({
      command: item.command,
      kind: item.kind,
      tab_id: item.tab_id,
      started_at: item.started_at || now,
      elapsed_ms: item.started_at ? Math.max(0, now - item.started_at) : (item.elapsed_ms || 0),
      source: 'bridge',
    }))
    : [];

  let combined = [];
  let source = 'idle';
  if (localItems.length > 0 && bridgeItems.length > 0) {
    const usedBridge = new Set();
    let matchedAny = false;
    combined = localItems.map((loc) => {
      let matchIdx = -1;
      for (let i = 0; i < bridgeItems.length; i += 1) {
        if (usedBridge.has(i)) continue;
        const br = bridgeItems[i];
        if (!isCompatibleCommandKind(loc.kind, br.kind)) continue;
        if (loc.tab_id && br.tab_id && loc.tab_id !== br.tab_id) continue;
        matchIdx = i;
        break;
      }
      if (matchIdx === -1) {
        return loc;
      }
      usedBridge.add(matchIdx);
      matchedAny = true;
      const br = bridgeItems[matchIdx];
      const preferBridgeCmd = Boolean(
        br.command && br.command !== 'aiskel コマンド' &&
        (loc.command === 'aiskel execute' || loc.command.indexOf('(パッチ適用)') !== -1)
      );
      const startedAt = (br.started_at && br.started_at < loc.started_at) ? br.started_at : loc.started_at;
      return {
        command: preferBridgeCmd ? br.command : loc.command,
        kind: loc.kind || br.kind || 'command',
        tab_id: loc.tab_id || br.tab_id || '',
        started_at: startedAt,
        elapsed_ms: Math.max(0, now - startedAt),
        source: 'both',
      };
    });
    for (let i = 0; i < bridgeItems.length; i += 1) {
      if (!usedBridge.has(i)) {
        combined.push(bridgeItems[i]);
      }
    }
    source = matchedAny ? 'both' : 'extension';
  } else if (localItems.length > 0) {
    combined = localItems;
    source = 'extension';
  } else if (bridgeItems.length > 0) {
    combined = bridgeItems;
    source = 'bridge';
  }

  if (combined.length === 0) {
    return {
      running: false,
      command: '',
      kind: '',
      tab_id: '',
      started_at: 0,
      elapsed_ms: 0,
      count: 0,
      commands: [],
      source: 'idle',
    };
  }
  const primary = combined[0];
  return {
    running: true,
    command: combined.length > 1 ? (primary.command + ' (+' + (combined.length - 1) + '件)') : primary.command,
    kind: primary.kind,
    tab_id: primary.tab_id,
    started_at: primary.started_at,
    elapsed_ms: primary.elapsed_ms,
    count: combined.length,
    commands: combined,
    source,
  };
}

export function formatActionElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min + 'm' + String(rem).padStart(2, '0') + 's';
}

export function updateExecutionBadge(execution) {
  const state = execution || getMergedExecutionState();
  try {
    if (!chrome.action) return;
    if (state.running) {
      const badgeText = state.count > 1 ? ('R' + Math.min(99, state.count)) : 'RUN';
      chrome.action.setBadgeText({ text: badgeText }, () => { void chrome.runtime.lastError; });
      chrome.action.setBadgeBackgroundColor({ color: '#d97706' }, () => { void chrome.runtime.lastError; });
      if (typeof chrome.action.setBadgeTextColor === 'function') {
        chrome.action.setBadgeTextColor({ color: '#ffffff' }, () => { void chrome.runtime.lastError; });
      }
      const elapsedText = formatActionElapsed(state.elapsed_ms || 0);
      chrome.action.setTitle({
        title: bgState.baseActionTitle + ' - 実行中 (' + elapsedText + '): ' + (state.command || 'aiskel'),
      }, () => { void chrome.runtime.lastError; });
    } else if (typeof updateInterruptedTaskBadge === 'function') {
      // 非実行遷移時に中断タスク通知バッジ(!)を上書き消去しないよう復元を委譲
      updateInterruptedTaskBadge(null, state);
    } else {
      chrome.action.setBadgeText({ text: '' }, () => { void chrome.runtime.lastError; });
      chrome.action.setTitle({ title: bgState.baseActionTitle }, () => { void chrome.runtime.lastError; });
    }
  } catch (_e) {}
}

export function broadcastExecutionUpdated(execution) {
  const state = execution || getMergedExecutionState();
  try {
    chrome.runtime.sendMessage(
      { type: 'AISKEL_EXECUTION_UPDATED', execution: state },
      () => { void chrome.runtime.lastError; }
    );
  } catch (_e) {}
  try {
    chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        try {
          chrome.tabs.sendMessage(
            tab.id,
            { type: 'AISKEL_EXECUTION_UPDATED', execution: state, tab_id: formatTabId(tab.id) },
            () => { void chrome.runtime.lastError; }
          );
        } catch (_e) {}
      }
    });
  } catch (_e) {}
}

export function ensureExecutionTickTimer(isRunning) {
  if (isRunning && bgState.executionTickTimer === null) {
    bgState.executionTickTimer = setInterval(() => {
      const current = getMergedExecutionState();
      if (!current.running) {
        clearInterval(bgState.executionTickTimer);
        bgState.executionTickTimer = null;
        updateExecutionBadge(current);
        return;
      }
      updateExecutionBadge(current);
    }, 1000);
  } else if (!isRunning && bgState.executionTickTimer !== null) {
    clearInterval(bgState.executionTickTimer);
    bgState.executionTickTimer = null;
  }
}

export function refreshExecutionIndicators(forceBroadcast) {
  const state = getMergedExecutionState();
  updateExecutionBadge(state);
  ensureExecutionTickTimer(state.running);
  const changed = state.running !== bgState.lastBroadcastRunning || state.command !== bgState.lastBroadcastCommand;
  if (forceBroadcast || changed) {
    bgState.lastBroadcastRunning = state.running;
    bgState.lastBroadcastCommand = state.command;
    broadcastExecutionUpdated(state);
  }
}

export function syncBridgeExecutionState(reachable, data, options) {
  if (!reachable || !data) {
    bgState.bridgeExecutionState = { running: false, commands: [] };
  } else {
    bgState.bridgeExecutionState = extractBridgeExecutionState(data);
  }
  refreshExecutionIndicators(false);
  const intentSyncPromise = typeof syncLatestIntentFromBridgeData === 'function'
    ? syncLatestIntentFromBridgeData(Boolean(reachable), reachable ? data : null, options).catch(() => null)
    : Promise.resolve(null);
  if (typeof syncInterruptedTaskFromBridgeStatus === 'function') {
    const hasInterruptedPayload = Boolean(
      data && typeof data === 'object' && (
        Object.prototype.hasOwnProperty.call(data, 'has_interrupted_task') ||
        Object.prototype.hasOwnProperty.call(data, 'interrupted_task')
      )
    );
    if (!reachable || hasInterruptedPayload) {
      syncInterruptedTaskFromBridgeStatus(Boolean(reachable), reachable ? data : null).catch(() => {});
    }
  }
  return intentSyncPromise;
}

export function beginLocalCommand(meta) {
  const id = 'local-' + String(bgState.nextLocalCommandSeq++);
  const rawCmd = String((meta && meta.command) || 'aiskel').trim();
  const boundedCmd = rawCmd.length > 240 ? (rawCmd.slice(0, 237) + '...') : rawCmd;
  bgState.activeLocalCommands.set(id, {
    id,
    command: boundedCmd || 'aiskel',
    kind: String((meta && meta.kind) || 'command'),
    tab_id: String((meta && meta.tab_id) || ''),
    started_at: Date.now(),
  });
  refreshExecutionIndicators(true);
  return () => endLocalCommand(id);
}

export function endLocalCommand(id) {
  if (!bgState.activeLocalCommands.has(id)) return;
  bgState.activeLocalCommands.delete(id);
  const hadBridgeRunning = Boolean(bgState.bridgeExecutionState && bgState.bridgeExecutionState.running);
  if (bgState.activeLocalCommands.size === 0 && hadBridgeRunning) {
    // ローカル実行完了直後の古いブリッジ状態残存を防ぐため即座にクリアし再同期する
    bgState.bridgeExecutionState = { running: false, commands: [] };
    refreshExecutionIndicators(true);
    bridgeRequest('/api/binding', 'GET')
      .then((res) => syncBridgeExecutionState(res.reachable, res.connected ? res.data : null))
      .catch(() => {});
    return;
  }
  refreshExecutionIndicators(true);
}

export function enrichBindingData(data, currentTabId, isConnected) {
  const copy = Object.assign({}, data || {});
  copy.current_tab_id = currentTabId || '';
  copy.is_current_tab_bound = Boolean(isConnected && copy.bound && currentTabId && copy.tab_id === currentTabId);
  copy.execution = getMergedExecutionState();
  if (isConnected && typeof applyLatestIntentFieldsToData === 'function') {
    return applyLatestIntentFieldsToData(copy);
  }
  return copy;
}

export function broadcastBindingUpdated(bindingData, extraFields) {
  const baseData = Object.assign({}, bindingData || {});
  if (!baseData.execution) {
    baseData.execution = getMergedExecutionState();
  }
  const payloadData = extraFields ? Object.assign({}, baseData, extraFields) : baseData;
  try {
    chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        try {
          chrome.tabs.sendMessage(
            tab.id,
            { type: 'AISKEL_BINDING_UPDATED', binding: payloadData, tab_id: formatTabId(tab.id) },
            () => { void chrome.runtime.lastError; }
          );
        } catch (_e) {}
      }
    });
  } catch (_e) {}
}
