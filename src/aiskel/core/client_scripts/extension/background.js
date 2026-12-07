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
    })
    .catch(() => {
      bridgeReorganizeSynced = false;
      bridgeAppModeSynced = false;
      bridgeAutoVersionSynced = false;
      syncBridgeExecutionState(false, null);
    });
})();
