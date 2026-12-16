import { bgState } from '../runtime_state.js';
import { bridgeRequest } from '../bridge_client.js';
import {
  appendHandoffHash,
  createTabPreservingContext,
  describeHandoffCommand,
  formatTabId,
  getDefaultSiteTitle,
  getSenderTabId,
  resolveHandoffNewChatUrl,
} from '../tab_utils.js';
import { buildForwardPayload } from '../organize_payload.js';
import { syncLatestIntentFromBridgeData } from '../latest_intent_sync.js';
import { beginLocalCommand, broadcastBindingUpdated, enrichBindingData } from '../execution_tracker.js';
import { readStoredReorganizeState, syncReorganizeFromBridgeBinding } from '../reorganize_sync.js';
import { applyModeFieldsToData, readStoredAppModeState, syncAppModeFromBridgeBinding } from '../app_mode_sync.js';
import { refreshInterruptedTaskStateFromBridge, syncInterruptedTaskFromBridgeStatus } from '../interrupted_task_sync.js';

function openHandoffInNewTab(data, fallbackNewChatUrl, sender, sendResponse) {
  const senderUrl = (sender && sender.tab && (sender.tab.url || sender.tab.pendingUrl)) || '';
  const baseUrl = resolveHandoffNewChatUrl(data, fallbackNewChatUrl, senderUrl);
  const targetUrl = appendHandoffHash(baseUrl, data.handoff_id);
  createTabPreservingContext({ url: targetUrl, active: true }, sender && sender.tab ? sender.tab : null, (newTab) => {
    if (!newTab || newTab.id == null) {
      sendResponse({ reachable: true, connected: false, status: 500, data: { ok: false, message: '新しいタブの生成に失敗しました' }, error: '新しいタブの生成に失敗しました' });
      return;
    }
    const newTabIdStr = formatTabId(newTab.id);
    bgState.suppressedAutoBindTabIds.delete(newTabIdStr);
    const syncSeq = bgState.reorganizeMutationSeq;
    const modeSyncSeq = bgState.appModeMutationSeq;
    // 新規タブ側の早期AISKEL_TAKE_HANDOFFが/api/bind完了を待機できるよう先にPromiseを登録
    const bindPromise = bridgeRequest('/api/bind', 'POST', {
      tab_id: newTabIdStr,
      tab_title: newTab.title || getDefaultSiteTitle(targetUrl),
      tab_url: newTab.url || newTab.pendingUrl || targetUrl,
      handoff_id: data.handoff_id,
    });
    bgState.pendingHandoffsByTab.set(newTabIdStr, { handoffId: data.handoff_id, bindPromise });
    bindPromise
      .then(async (bindRes) => {
        if (!bindRes || !bindRes.connected) {
          bgState.pendingHandoffsByTab.delete(newTabIdStr);
          sendResponse({
            reachable: Boolean(bindRes && bindRes.reachable),
            connected: false,
            status: (bindRes && bindRes.status) || 500,
            data: { ok: false, message: (bindRes && bindRes.error) || '新規タブの紐づけに失敗しました' },
            error: (bindRes && bindRes.error) || '新規タブの紐づけに失敗しました',
          });
          return;
        }
        if (bindRes.data) {
          if (syncSeq === bgState.reorganizeMutationSeq) {
            await syncReorganizeFromBridgeBinding(bindRes, syncSeq);
          } else {
            const latestStored = await readStoredReorganizeState();
            if (latestStored.hasStored) {
              bindRes.data = Object.assign({}, bindRes.data, { allow_reorganize: latestStored.value });
            }
          }
          if (modeSyncSeq === bgState.appModeMutationSeq) {
            await syncAppModeFromBridgeBinding(bindRes, modeSyncSeq);
          } else {
            const latestModeStored = await readStoredAppModeState();
            if (latestModeStored.hasStored) {
              bindRes.data = applyModeFieldsToData(bindRes.data, latestModeStored.value);
            }
          }
          broadcastBindingUpdated(bindRes.data);
        }
        sendResponse({
          reachable: true,
          connected: true,
          status: 200,
          data: Object.assign({}, data, { new_chat_url: baseUrl, new_tab_id: newTabIdStr, binding: bindRes.data || {} }),
        });
      })
      .catch((err) => {
        bgState.pendingHandoffsByTab.delete(newTabIdStr);
        sendResponse({ reachable: false, connected: false, status: 0, data: { ok: false, message: String(err) }, error: String(err) });
      });
  });
}

export function handleHandoffMessage(message, sender, sendResponse) {
  if (
    message.type === 'AISKEL_PATCH_HANDOFF' ||
    message.type === 'AISKEL_SPLIT_HANDOFF' ||
    message.type === 'AISKEL_ORGANIZE_HANDOFF' ||
    message.type === 'AISKEL_ORGANIZE_FILE_HANDOFF' ||
    message.type === 'AISKEL_CONFIG_HANDOFF'
  ) {
    const apiPath = message.type === 'AISKEL_SPLIT_HANDOFF'
      ? '/api/split/handoff'
      : (message.type === 'AISKEL_ORGANIZE_HANDOFF'
        ? '/api/organize/handoff'
        : (message.type === 'AISKEL_ORGANIZE_FILE_HANDOFF'
          ? '/api/organize/file/handoff'
          : (message.type === 'AISKEL_CONFIG_HANDOFF' ? '/api/config/handoff' : '/api/handoff')));
    const payload = buildForwardPayload(message, sender);
    const finishCommand = beginLocalCommand({
      command: describeHandoffCommand(message.type, payload),
      kind: message.type.toLowerCase(),
      tab_id: payload.tab_id || '',
    });
    bridgeRequest(apiPath, 'POST', payload)
      .then((res) => {
        finishCommand();
        const data = res.data || {};
        if (res && res.reachable && res.data && typeof syncLatestIntentFromBridgeData === 'function') {
          syncLatestIntentFromBridgeData(true, res.data, {
            status: res.status,
            tabId: payload.tab_id || '',
            autoOpenOnNew: false,
          }).catch(() => {});
        }
        const useSameTab = Boolean(
          data.open_new_tab === false ||
          data.patch_handoff_open_new_tab === false ||
          data.same_tab_new_chat === true
        );
        const shouldOpenTab = Boolean(
          res.connected &&
          data.ok &&
          data.handoff_id &&
          (data.next_task_handoff || (!useSameTab && !data.skipped && !data.stop_signal_detected && !payload.stop_handoff))
        );
        if (!shouldOpenTab) {
          sendResponse(res);
          return;
        }
        openHandoffInNewTab(data, payload, sender, sendResponse);
      })
      .catch((err) => {
        finishCommand();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_NO_PATCH_TASK') {
    const payload = buildForwardPayload(message, sender);
    bridgeRequest('/api/tasks/no_patch', 'POST', payload)
      .then((res) => {
        const data = res.data || {};
        const shouldOpenTab = Boolean(
          res.connected &&
          data.ok &&
          data.handoff_id &&
          data.next_task_handoff
        );
        if (!shouldOpenTab) {
          sendResponse(res);
          return;
        }
        openHandoffInNewTab(data, payload, sender, sendResponse);
      })
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_RESUME_TASKS') {
    const payload = buildForwardPayload(message, sender);
    const finishCommand = beginLocalCommand({
      command: '残タスク継続',
      kind: 'resume_tasks',
      tab_id: payload.tab_id || '',
    });
    bridgeRequest('/api/tasks/resume', 'POST', payload)
      .then((res) => {
        finishCommand();
        const data = res.data || {};
        const shouldOpenTab = Boolean(
          res.connected &&
          data.ok &&
          data.handoff_id &&
          data.next_task_handoff
        );
        if (!shouldOpenTab) {
          sendResponse(res);
          return;
        }
        openHandoffInNewTab(data, payload, sender, sendResponse);
      })
      .catch((err) => {
        finishCommand();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_CONSUME_TASK_HANDOFF') {
    const payload = buildForwardPayload(message, sender);
    const body = {};
    if (payload.tab_id) {
      body.tab_id = payload.tab_id;
    }
    if (typeof message.handoff_id === 'string' && message.handoff_id) {
      body.handoff_id = message.handoff_id;
    } else if (typeof payload.handoff_id === 'string' && payload.handoff_id) {
      body.handoff_id = payload.handoff_id;
    }
    for (const key of ['source_site', 'source_url', 'tab_url', 'url', 'new_chat_url']) {
      if (typeof payload[key] === 'string' && payload[key].trim()) {
        body[key] = payload[key].trim();
      }
    }
    bridgeRequest('/api/tasks/consume_open', 'POST', body)
      .then((res) => {
        const data = res.data || {};
        if (!res.connected || !data.ok || !data.found || !data.handoff_id) {
          sendResponse(res);
          return;
        }
        openHandoffInNewTab(data, payload, sender, sendResponse);
      })
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_TAKE_HANDOFF') {
    const senderTabId = getSenderTabId(sender);
    if (!senderTabId) {
      sendResponse({ reachable: true, connected: true, status: 200, data: { ok: true, found: false } });
      return false;
    }
    (async () => {
      const pending = bgState.pendingHandoffsByTab.get(senderTabId);
      let handoffId = message.handoff_id || '';
      if (pending) {
        if (!handoffId && pending.handoffId) handoffId = pending.handoffId;
        await pending.bindPromise.catch(() => null);
      }
      const claimPayload = {
        tab_id: senderTabId,
        handoff_id: handoffId,
        tab_title: message.tab_title || (sender && sender.tab ? sender.tab.title : '') || '',
        tab_url: message.tab_url || (sender && sender.tab ? (sender.tab.url || sender.tab.pendingUrl) : '') || '',
      };
      const res = await bridgeRequest('/api/handoff/claim', 'POST', claimPayload);
      if (res.connected && res.data && res.data.binding) {
        res.data.binding = enrichBindingData(res.data.binding, senderTabId, true);
      }
      sendResponse(res);
    })().catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_ACK_HANDOFF') {
    const senderTabId = getSenderTabId(sender);
    if (senderTabId) bgState.pendingHandoffsByTab.delete(senderTabId);
    bridgeRequest('/api/handoff/ack', 'POST', { tab_id: senderTabId, handoff_id: message.handoff_id || '' })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_INTERRUPTED_TASK') {
    refreshInterruptedTaskStateFromBridge()
      .then(({ res, state }) => {
        const mergedData = Object.assign({}, (res && res.data) || {}, {
          has_interrupted_task: state.has_interrupted_task,
          interrupted_task: state.interrupted_task,
        });
        sendResponse(Object.assign({}, res, { data: mergedData }));
      })
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: { has_interrupted_task: false, interrupted_task: null }, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_RESUME_INTERRUPTED_TASK') {
    const payload = buildForwardPayload(message, sender);
    const body = {};
    if (payload.tab_id) body.tab_id = payload.tab_id;
    const checkpointId = (typeof message.checkpoint_id === 'string' && message.checkpoint_id.trim())
      || (typeof payload.checkpoint_id === 'string' && payload.checkpoint_id.trim())
      || '';
    if (checkpointId) body.checkpoint_id = checkpointId;
    for (const key of ['source_site', 'source_url', 'new_chat_url']) {
      if (typeof payload[key] === 'string' && payload[key].trim()) {
        body[key] = payload[key].trim();
      }
    }
    const finishCommand = beginLocalCommand({
      command: '中断タスク復帰',
      kind: 'resume_interrupted_task',
      tab_id: body.tab_id || '',
    });
    bridgeRequest('/api/tasks/interrupted/resume', 'POST', body)
      .then(async (res) => {
        finishCommand();
        const data = res && res.data ? res.data : {};
        const shouldOpenTab = Boolean(res && res.connected && data.ok && data.handoff_id);
        if (!shouldOpenTab) {
          await refreshInterruptedTaskStateFromBridge();
          sendResponse(res);
          return;
        }
        await syncInterruptedTaskFromBridgeStatus(true, { has_interrupted_task: false, interrupted_task: null });
        openHandoffInNewTab(data, payload, sender, (tabRes) => {
          if (!tabRes || !tabRes.connected) {
            refreshInterruptedTaskStateFromBridge().catch(() => {});
          }
          sendResponse(tabRes);
        });
      })
      .catch(async (err) => {
        finishCommand();
        await refreshInterruptedTaskStateFromBridge();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_DISCARD_INTERRUPTED_TASK') {
    const payload = buildForwardPayload(message, sender);
    const body = {};
    if (payload.tab_id) body.tab_id = payload.tab_id;
    const checkpointId = (typeof message.checkpoint_id === 'string' && message.checkpoint_id.trim())
      || (typeof payload.checkpoint_id === 'string' && payload.checkpoint_id.trim())
      || '';
    if (checkpointId) body.checkpoint_id = checkpointId;
    const finishCommand = beginLocalCommand({
      command: '中断タスク削除・ロールバック',
      kind: 'discard_interrupted_task',
      tab_id: body.tab_id || '',
    });
    bridgeRequest('/api/tasks/interrupted/discard', 'POST', body)
      .then(async (res) => {
        finishCommand();
        const { state } = await refreshInterruptedTaskStateFromBridge();
        const mergedData = Object.assign({}, (res && res.data) || {}, {
          has_interrupted_task: state.has_interrupted_task,
          interrupted_task: state.interrupted_task,
        });
        sendResponse(Object.assign({}, res, { data: mergedData }));
      })
      .catch(async (err) => {
        finishCommand();
        await refreshInterruptedTaskStateFromBridge();
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  return undefined;
}
