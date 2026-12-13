import { bgState } from '../runtime_state.js';
import { bridgeRequest } from '../bridge_client.js';
import { attachSenderSiteMetadata, drainPendingBridgePastes, getSenderTabId } from '../tab_utils.js';
import { buildForwardPayload } from '../organize_payload.js';
import { readStoredLatestIntentState, syncLatestIntentFromBridgeData } from '../latest_intent_sync.js';
import { beginLocalCommand, enrichBindingData, getMergedExecutionState, syncBridgeExecutionState } from '../execution_tracker.js';
import { readStoredReorganizeState, syncReorganizeFromBridgeBinding } from '../reorganize_sync.js';
import { readStoredAppModeState, syncAppModeFromBridgeBinding } from '../app_mode_sync.js';

export function handleCommandMessage(message, sender, sendResponse) {
  if (message.type === 'AISKEL_EXECUTE') {
    const payload = buildForwardPayload(message, sender);
    if (!payload.tab_id) {
      payload.tab_id = 'unknown-tab';
    }
    const cmdLabel = Array.isArray(payload.commands) && payload.commands.length
      ? payload.commands.join(' && ')
      : (typeof payload.command === 'string' && payload.command.trim() ? payload.command.trim() : 'aiskel execute');
    const finishCommand = beginLocalCommand({
      command: cmdLabel,
      kind: 'execute',
      tab_id: payload.tab_id || '',
    });
    bridgeRequest('/api/execute', 'POST', payload)
      .then((res) => {
        finishCommand();
        if (res && res.reachable && res.data && typeof syncLatestIntentFromBridgeData === 'function') {
          syncLatestIntentFromBridgeData(true, res.data, {
            status: res.status,
            tabId: payload.tab_id || '',
            autoOpenOnNew: true,
          }).catch(() => {});
        }
        if (res && res.reachable && res.data && (res.data.has_pending_paste || res.data.pasted)) {
          drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || payload.tab_id || '');
        }
        sendResponse(res);
      })
      .catch((err) => {
        finishCommand();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_TRIGGER_RUN') {
    const payload = Object.assign({}, message.payload || {});
    const senderTabId = getSenderTabId(sender);
    if (senderTabId) {
      payload.tab_id = senderTabId;
    }
    attachSenderSiteMetadata(payload, message, sender);
    bridgeRequest('/api/trigger_run', 'POST', payload)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_RUN_COMMAND') {
    const payload = Object.assign({}, message.payload || {});
    const senderTabId = getSenderTabId(sender);
    if (senderTabId) {
      payload.tab_id = senderTabId;
    }
    attachSenderSiteMetadata(payload, message, sender);
    const cmdLabel = typeof payload.command === 'string' && payload.command.trim()
      ? payload.command.trim()
      : 'aiskel command';
    const finishCommand = beginLocalCommand({
      command: cmdLabel,
      kind: 'run_command',
      tab_id: payload.tab_id || '',
    });
    bridgeRequest('/api/run_command', 'POST', payload)
      .then((res) => {
        finishCommand();
        if (res && res.reachable && res.data && typeof syncLatestIntentFromBridgeData === 'function') {
          syncLatestIntentFromBridgeData(true, res.data, {
            status: res.status,
            tabId: payload.tab_id || '',
            autoOpenOnNew: true,
          }).catch(() => {});
        }
        if (res && res.reachable && res.data && (res.data.has_pending_paste || res.data.pasted)) {
          drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || payload.tab_id || '');
        }
        sendResponse(res);
      })
      .catch((err) => {
        finishCommand();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_APPROVE_COMMAND') {
    const payload = Object.assign({}, message.payload || {});
    const senderTabId = getSenderTabId(sender);
    if (senderTabId && !payload.tab_id) {
      payload.tab_id = senderTabId;
    }
    if (!payload.action && payload.decision) {
      payload.action = payload.decision;
    }
    if (typeof payload.auto_feedback === 'undefined') {
      payload.auto_feedback = true;
    }
    attachSenderSiteMetadata(payload, message, sender);
    const action = String(payload.action || '').toLowerCase();
    const cmdLabel = typeof payload.command === 'string' && payload.command.trim()
      ? payload.command.trim()
      : 'command approval';
    const finishCommand = action !== 'skip'
      ? beginLocalCommand({
        command: cmdLabel,
        kind: 'command_approve',
        tab_id: payload.tab_id || '',
      })
      : () => {};
    bridgeRequest('/api/command/approve', 'POST', payload)
      .then((res) => {
        finishCommand();
        if (res && res.reachable && res.data && typeof syncLatestIntentFromBridgeData === 'function') {
          syncLatestIntentFromBridgeData(true, res.data, {
            status: res.status,
            tabId: payload.tab_id || '',
            autoOpenOnNew: false,
          }).catch(() => {});
        }
        if (res && res.reachable && res.data && (res.data.has_pending_paste || res.data.pasted)) {
          drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || payload.tab_id || '');
        }
        sendResponse(res);
      })
      .catch((err) => {
        finishCommand();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_EXECUTION_STATUS') {
    const currentTabId = getSenderTabId(sender) || (message.tab_id || '');
    bridgeRequest('/api/binding', 'GET')
      .then((res) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        sendResponse({
          reachable: Boolean(res.reachable),
          connected: Boolean(res.connected),
          status: res.status || 0,
          execution: getMergedExecutionState(),
          data: res.connected ? enrichBindingData(res.data, currentTabId, true) : {},
          error: res.error || '',
        });
      })
      .catch((err) => {
        syncBridgeExecutionState(false, null);
        sendResponse({
          reachable: false,
          connected: false,
          status: 0,
          execution: getMergedExecutionState(),
          data: {},
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_STATUS') {
    const currentTabId = getSenderTabId(sender) || (message.tab_id || '');
    const isTabActive = sender && sender.tab ? Boolean(sender.tab.active) : true;
    // Content Script新規読込時のみリロード前セッションの抑止フラグを解除
    if (message.client_boot && currentTabId) {
      bgState.suppressedAutoBindTabIds.delete(currentTabId);
    }
    // 新規タブの/api/bind完了前に古い紐づけ状態を取得して競合上書きするのを防止
    const pendingHandoff = currentTabId ? bgState.pendingHandoffsByTab.get(currentTabId) : null;
    const waitPending = pendingHandoff && pendingHandoff.bindPromise
      ? pendingHandoff.bindPromise.catch(() => null)
      : Promise.resolve();
    waitPending
      .then(() => {
        const syncSeq = bgState.reorganizeMutationSeq;
        const modeSyncSeq = bgState.appModeMutationSeq;
        return bridgeRequest('/api/binding', 'GET').then((res) => ({ res, syncSeq, modeSyncSeq }));
      })
      .then(async ({ res, syncSeq, modeSyncSeq }) => {
        if (!res.reachable) {
          bgState.suppressedAutoBindTabIds.clear();
        }
        await syncReorganizeFromBridgeBinding(res, syncSeq);
        await syncAppModeFromBridgeBinding(res, modeSyncSeq);
        await syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        res.data = enrichBindingData(res.data, currentTabId, res.connected);
        if (res.connected) {
          res.data.is_tab_active = isTabActive;
          res.data.auto_bind_suppressed = Boolean(currentTabId && bgState.suppressedAutoBindTabIds.has(currentTabId));
          if (res.data.has_pending_paste) {
            drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || '');
          }
        } else {
          const storedReorg = await readStoredReorganizeState();
          const storedMode = await readStoredAppModeState();
          const storedIntent = typeof readStoredLatestIntentState === 'function'
            ? await readStoredLatestIntentState()
            : { has_latest_intent: false, latest_intent: null };
          if (storedReorg.hasStored || storedMode.hasStored || storedIntent.has_latest_intent) {
            if (!res.data || typeof res.data !== 'object') res.data = {};
            if (storedReorg.hasStored) res.data.stored_allow_reorganize = storedReorg.value;
            if (storedMode.hasStored) res.data.stored_app_mode = storedMode.value;
            if (storedIntent.has_latest_intent) res.data.stored_latest_intent = storedIntent.latest_intent;
          }
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        bgState.suppressedAutoBindTabIds.clear();
        bgState.bridgeReorganizeSynced = false;
        bgState.bridgeAppModeSynced = false;
        syncBridgeExecutionState(false, null);
        const storedReorg = await readStoredReorganizeState();
        const storedMode = await readStoredAppModeState();
        const storedIntent = typeof readStoredLatestIntentState === 'function'
          ? await readStoredLatestIntentState()
          : { has_latest_intent: false, latest_intent: null };
        const fallbackData = {};
        if (storedReorg.hasStored) fallbackData.stored_allow_reorganize = storedReorg.value;
        if (storedMode.hasStored) fallbackData.stored_app_mode = storedMode.value;
        if (storedIntent.has_latest_intent) fallbackData.stored_latest_intent = storedIntent.latest_intent;
        sendResponse({ reachable: false, connected: false, status: 0, data: fallbackData, error: String(err) });
      });
    return true;
  }
  return undefined;
}
