import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { drainPendingBridgePastes, formatTabId, scheduleBridgePastePoll } from './tab_utils.js';
import { broadcastBindingUpdated, syncBridgeExecutionState } from './execution_tracker.js';
import { hasBridgeAutoVersionPayload, syncAutoVersionFromBridgeBinding } from './auto_version_sync.js';
import { syncReorganizeFromBridgeBinding } from './reorganize_sync.js';
import { syncAppModeFromBridgeBinding } from './app_mode_sync.js';
import { syncAllowAllCommandsFromBridgeBinding } from './allow_all_commands_sync.js';
import { handleCommandMessage } from './handlers/command_handlers.js';
import { handleModeReorganizeMessage } from './handlers/mode_reorganize_handlers.js';
import { handlePromptMessage } from './handlers/prompt_handlers.js';
import { handleVersionConfigMessage } from './handlers/version_config_handlers.js';
import { handleIntentMessage } from './handlers/intent_handlers.js';
import { handleBindingMessage } from './handlers/binding_handlers.js';
import { handleHandoffMessage } from './handlers/handoff_handlers.js';

const MESSAGE_HANDLERS = [
  handleCommandMessage,
  handleModeReorganizeMessage,
  handlePromptMessage,
  handleVersionConfigMessage,
  handleIntentMessage,
  handleBindingMessage,
  handleHandoffMessage,
];

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId == null) return;
  const tabIdStr = formatTabId(tabId);
  bgState.pendingHandoffsByTab.delete(tabIdStr);
  bgState.suppressedAutoBindTabIds.delete(tabIdStr);
  bridgeRequest('/api/unbind', 'POST', { tab_id: tabIdStr })
    .then((res) => {
      syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
      if (res.connected && res.data) {
        broadcastBindingUpdated(res.data);
      }
    })
    .catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) {
    return false;
  }
  for (const handler of MESSAGE_HANDLERS) {
    const result = handler(message, sender, sendResponse);
    if (result !== undefined) {
      return result;
    }
  }
  return false;
});

(() => {
  const initSyncSeq = bgState.reorganizeMutationSeq;
  const initModeSyncSeq = bgState.appModeMutationSeq;
  const initAvSyncSeq = bgState.autoVersionMutationSeq;
  const initAllowAllSeq = bgState.allowAllCommandsMutationSeq;
  bridgeRequest('/api/binding', 'GET')
    .then(async (res) => {
      await syncReorganizeFromBridgeBinding(res, initSyncSeq);
      await syncAppModeFromBridgeBinding(res, initModeSyncSeq);
      if (res.connected && res.data && !hasBridgeAutoVersionPayload(res.data)) {
        const avRes = await bridgeRequest('/api/auto_version', 'GET').catch(() => null);
        if (avRes && avRes.connected && avRes.data) {
          await syncAutoVersionFromBridgeBinding(avRes, initAvSyncSeq);
        }
      } else {
        await syncAutoVersionFromBridgeBinding(res, initAvSyncSeq);
      }
      if (res.connected && res.data && typeof res.data.allow_all_commands !== 'boolean') {
        const allowAllRes = await bridgeRequest('/api/allow_all_commands', 'GET').catch(() => null);
        if (allowAllRes && allowAllRes.connected && allowAllRes.data) {
          await syncAllowAllCommandsFromBridgeBinding(allowAllRes, initAllowAllSeq);
        }
      } else {
        await syncAllowAllCommandsFromBridgeBinding(res, initAllowAllSeq);
      }
      syncBridgeExecutionState(res.reachable, res.connected ? res.data : null, { isStartupSync: true });
      if (res.connected && res.data && res.data.has_pending_paste) {
        drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || '');
      }
    })
    .catch(() => {
      bgState.bridgeReorganizeSynced = false;
      bgState.bridgeAppModeSynced = false;
      bgState.bridgeAutoVersionSynced = false;
      bgState.bridgeAllowAllCommandsSynced = false;
      syncBridgeExecutionState(false, null);
    })
    .finally(() => {
      scheduleBridgePastePoll();
    });
})();
