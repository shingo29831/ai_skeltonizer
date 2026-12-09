'use strict';

const BRIDGE_BASE_URL = __BRIDGE_BASE_URL__;
const BRIDGE_TOKEN = __BRIDGE_TOKEN__;
const BASE_ACTION_TITLE = __BASE_ACTION_TITLE__;
const ALLOW_REORGANIZE_STORAGE_KEY = __ALLOW_REORGANIZE_STORAGE_KEY__;
const ALLOW_REORGANIZE_DIRTY_KEY = __ALLOW_REORGANIZE_DIRTY_KEY__;
const APP_MODE_STORAGE_KEY = __APP_MODE_STORAGE_KEY__;
const APP_MODE_DIRTY_KEY = __APP_MODE_DIRTY_KEY__;
const DEFAULT_APP_MODE = __DEFAULT_APP_MODE__;
const SUPPORTED_APP_MODES = __SUPPORTED_APP_MODES__;
const APP_MODE_LABELS = __APP_MODE_LABELS__;
const AUTO_VERSION_ENABLED_STORAGE_KEY = __AUTO_VERSION_ENABLED_STORAGE_KEY__;
const AUTO_VERSION_PATH_STORAGE_KEY = __AUTO_VERSION_PATH_STORAGE_KEY__;
const AUTO_VERSION_DIRTY_KEY = __AUTO_VERSION_DIRTY_KEY__;
const DEFAULT_AUTO_VERSION_ENABLED = __DEFAULT_AUTO_VERSION_ENABLED__;
const DEFAULT_VERSION_FILE_PATH = __DEFAULT_VERSION_FILE_PATH__;
const AISTUDIO_TAB_PATTERNS = ['https://aistudio.google.com/*', 'https://gemini.google.com/*'];
const pendingHandoffsByTab = new Map();
const suppressedAutoBindTabIds = new Set();
const activeLocalCommands = new Map();
let nextLocalCommandSeq = 1;
let bridgeExecutionState = { running: false, commands: [] };
let executionTickTimer = null;
let lastBroadcastRunning = false;
let lastBroadcastCommand = '';
let bridgeReorganizeSynced = false;
let reorganizeMutationSeq = 0;
let bridgeAppModeSynced = false;
let appModeMutationSeq = 0;
let bridgeAutoVersionSynced = false;
let autoVersionMutationSeq = 0;
const BRIDGE_PASTE_POLL_MS = 800;
const BRIDGE_PASTE_IDLE_POLL_MS = 3000;
let bridgePastePollTimer = null;
let bridgePasteDrainInFlight = false;
let bridgePasteReachable = true;

/* __BACKGROUND_AUTO_VERSION_SYNC_JS__ */
/* __BACKGROUND_STATE_SYNC_JS__ */

function isGeminiUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'gemini.google.com';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

function getDefaultSiteTitle(urlStr) {
  return isGeminiUrl(urlStr) ? 'Google Gemini' : 'Google AI Studio';
}

function resolveFallbackNewChatUrl(urlStr) {
  if (isGeminiUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const match = u.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
      return 'https://gemini.google.com' + (match ? match[1] : '') + '/app';
    } catch (_e) {
      return 'https://gemini.google.com/app';
    }
  }
  return 'https://aistudio.google.com/prompts/new_chat';
}

function appendHandoffHash(urlStr, handoffId) {
  try {
    const u = new URL(urlStr);
    const raw = (u.hash || '').replace(/^#/, '');
    const parts = raw ? raw.split('&').filter((p) => p && !p.startsWith('aiskel_handoff=')) : [];
    parts.push('aiskel_handoff=' + encodeURIComponent(handoffId));
    u.hash = parts.join('&');
    return u.toString();
  } catch (_e) {
    const sep = urlStr.indexOf('#') === -1 ? '#' : '&';
    return urlStr + sep + 'aiskel_handoff=' + encodeURIComponent(handoffId);
  }
}

function createTabPreservingContext(baseProps, senderTab, cb) {
  const fullProps = Object.assign({}, baseProps);
  if (senderTab) {
    if (senderTab.windowId != null) fullProps.windowId = senderTab.windowId;
    if (typeof senderTab.index === 'number') fullProps.index = senderTab.index + 1;
    if (senderTab.id != null) fullProps.openerTabId = senderTab.id;
    if (senderTab.cookieStoreId) fullProps.cookieStoreId = senderTab.cookieStoreId;
  }
  chrome.tabs.create(fullProps, (tab) => {
    if (!chrome.runtime.lastError && tab && tab.id != null) {
      cb(tab);
      return;
    }
    // cookieStoreId/openerTabId非対応や権限制約時は基本プロパティでフォールバック
    chrome.tabs.create(baseProps, (fallbackTab) => {
      if (chrome.runtime.lastError || !fallbackTab || fallbackTab.id == null) {
        cb(null);
        return;
      }
      cb(fallbackTab);
    });
  });
}

function formatTabId(tabId) {
  const raw = String(tabId);
  return raw.startsWith('chrome-tab:') ? raw : ('chrome-tab:' + raw);
}

function parseChromeTabId(tabIdStr) {
  if (typeof tabIdStr === 'number' && Number.isInteger(tabIdStr) && tabIdStr >= 0) {
    return tabIdStr;
  }
  if (typeof tabIdStr !== 'string') return null;
  const match = tabIdStr.trim().match(/^(?:chrome-tab:)?(\d+)$/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

function sendPasteToTab(numericTabId, paste) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(
        numericTabId,
        { type: 'AISKEL_BRIDGE_PASTE', paste },
        (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'sendMessage failed' });
            return;
          }
          resolve(resp && typeof resp === 'object' ? resp : { ok: true });
        }
      );
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

function getTabStatusSafe(numericTabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(numericTabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null);
          return;
        }
        resolve(tab);
      });
    } catch (_e) {
      resolve(null);
    }
  });
}

async function sendPasteToTabWithRetry(numericTabId, paste) {
  let lastRes = { ok: false, error: 'sendMessage failed' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    lastRes = await sendPasteToTab(numericTabId, paste);
    if (lastRes && lastRes.ok) {
      return lastRes;
    }
    if (attempt < 2) {
      const tab = await getTabStatusSafe(numericTabId);
      if (!tab) {
        break;
      }
      const waitMs = tab.status === 'loading' ? 600 : 300;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return lastRes;
}

async function drainPendingBridgePastes(hintTabId) {
  if (bridgePasteDrainInFlight) return;
  bridgePasteDrainInFlight = true;
  try {
    let targetTabId = typeof hintTabId === 'string' && hintTabId.trim() ? hintTabId.trim() : '';
    if (!targetTabId) {
      const statusRes = await bridgeRequest('/api/paste/status', 'GET');
      bridgePasteReachable = Boolean(statusRes && statusRes.reachable);
      if (!statusRes.connected || !statusRes.data || !statusRes.data.has_pending_paste) {
        return;
      }
      targetTabId = typeof statusRes.data.pending_paste_tab_id === 'string' && statusRes.data.pending_paste_tab_id.trim()
        ? statusRes.data.pending_paste_tab_id.trim()
        : (typeof statusRes.data.tab_id === 'string' ? statusRes.data.tab_id.trim() : '');
    }
    const numericTabId = parseChromeTabId(targetTabId);
    if (numericTabId === null) return;

    for (let i = 0; i < 5; i += 1) {
      const claimRes = await bridgeRequest('/api/paste/claim', 'POST', { tab_id: targetTabId });
      bridgePasteReachable = Boolean(claimRes && claimRes.reachable);
      if (!claimRes.connected || !claimRes.data || !claimRes.data.has_paste || !claimRes.data.paste) {
        break;
      }
      const sendRes = await sendPasteToTabWithRetry(numericTabId, claimRes.data.paste);
      if (!sendRes || !sendRes.ok) {
        break;
      }
      if (!claimRes.data.pending_count || claimRes.data.pending_count <= 0) {
        break;
      }
    }
  } catch (_err) {
    bridgePasteReachable = false;
  } finally {
    bridgePasteDrainInFlight = false;
  }
}

function scheduleBridgePastePoll(delayMs) {
  if (bridgePastePollTimer !== null) {
    clearTimeout(bridgePastePollTimer);
    bridgePastePollTimer = null;
  }
  const waitMs = typeof delayMs === 'number' && delayMs >= 100
    ? delayMs
    : (bridgePasteReachable ? BRIDGE_PASTE_POLL_MS : BRIDGE_PASTE_IDLE_POLL_MS);
  bridgePastePollTimer = setTimeout(() => {
    bridgePastePollTimer = null;
    drainPendingBridgePastes('')
      .catch(() => {})
      .finally(() => {
        scheduleBridgePastePoll();
      });
  }, waitMs);
}

function getSenderTabId(sender) {
  if (sender && sender.tab && sender.tab.id != null) {
    return formatTabId(sender.tab.id);
  }
  return '';
}

/* __BACKGROUND_ORGANIZE_OPTIONS_JS__ */

async function bridgeRequest(path, method, bodyObj) {
  const headers = {};
  if (BRIDGE_TOKEN) {
    headers['X-Aiskel-Token'] = BRIDGE_TOKEN;
  }
  const init = { method, headers };
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyObj);
  }
  const res = await fetch(BRIDGE_BASE_URL + path, init);
  const data = await res.json().catch(() => ({}));
  const apiOk = res.status >= 200 && res.status < 300 && Boolean(data && data.ok === true);
  return {
    reachable: true,
    connected: apiOk,
    status: res.status,
    data,
    error: apiOk ? '' : String((data && data.message) || ('HTTP ' + res.status)),
  };
}

/* __BACKGROUND_EXECUTION_JS__ */
function describeHandoffCommand(messageType, payload) {
  if (payload && typeof payload.command === 'string' && payload.command.trim()) {
    return payload.command.trim();
  }
  if (messageType === 'AISKEL_PATCH_HANDOFF') {
    const flags = (payload && payload.force ? ' -f' : '')
      + (payload && (payload.test || payload.run_tests || payload.auto_test) ? ' -T' : '');
    return 'aiskel a' + flags + ' (パッチ適用)';
  }
  if (messageType === 'AISKEL_SPLIT_HANDOFF') return 'aiskel split (分割処理)';
  if (messageType === 'AISKEL_ORGANIZE_HANDOFF') return 'aiskel organize (整理処理)';
  if (messageType === 'AISKEL_CONFIG_HANDOFF') return 'aiskel config (設定推論)';
  return 'aiskel handoff';
}

function enrichBindingData(data, currentTabId, isConnected) {
  const copy = Object.assign({}, data || {});
  copy.current_tab_id = currentTabId || '';
  copy.is_current_tab_bound = Boolean(isConnected && copy.bound && currentTabId && copy.tab_id === currentTabId);
  copy.execution = getMergedExecutionState();
  return copy;
}

function broadcastBindingUpdated(bindingData, extraFields) {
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

function resolveTargetTab(message, sender, cb) {
  const explicitId = message && message.tabId != null ? message.tabId : (sender && sender.tab ? sender.tab.id : null);
  if (explicitId == null) {
    cb(null);
    return;
  }
  try {
    chrome.tabs.get(explicitId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        cb(sender && sender.tab ? sender.tab : { id: explicitId, title: message.tab_title || '', url: message.tab_url || '' });
        return;
      }
      cb(tab);
    });
  } catch (_e) {
    cb(sender && sender.tab ? sender.tab : { id: explicitId, title: message.tab_title || '', url: message.tab_url || '' });
  }
}

chrome.tabs.onRemoved.addListener((tabId) => {
  if (tabId == null) return;
  const tabIdStr = formatTabId(tabId);
  pendingHandoffsByTab.delete(tabIdStr);
  suppressedAutoBindTabIds.delete(tabIdStr);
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
  /* __BACKGROUND_COMMAND_HANDLERS_JS__ */
  /* __BACKGROUND_BINDING_HANDLERS_JS__ */
  /* __BACKGROUND_HANDOFF_HANDLERS_JS__ */
  return false;
});

(() => {
  const initSyncSeq = reorganizeMutationSeq;
  const initModeSyncSeq = appModeMutationSeq;
  const initAvSyncSeq = autoVersionMutationSeq;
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
      syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
      if (res.connected && res.data && res.data.has_pending_paste) {
        drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || '');
      }
    })
    .catch(() => {
      bridgeReorganizeSynced = false;
      bridgeAppModeSynced = false;
      bridgeAutoVersionSynced = false;
      syncBridgeExecutionState(false, null);
    })
    .finally(() => {
      scheduleBridgePastePoll();
    });
})();
