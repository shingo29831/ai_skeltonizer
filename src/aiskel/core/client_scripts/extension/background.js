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
const ALLOW_ALL_COMMANDS_STORAGE_KEY = 'aiskel_allow_all_commands';
const ALLOW_ALL_COMMANDS_DIRTY_KEY = 'aiskel_allow_all_commands_dirty';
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
let bridgeAllowAllCommandsSynced = false;
let allowAllCommandsMutationSeq = 0;
const BRIDGE_PASTE_POLL_MS = 800;
const BRIDGE_PASTE_IDLE_POLL_MS = 3000;
let bridgePastePollTimer = null;
let bridgePasteDrainInFlight = false;
let bridgePasteReachable = true;

/* __BACKGROUND_AUTO_VERSION_SYNC_JS__ */
/* __BACKGROUND_STATE_SYNC_JS__ */
/* __BACKGROUND_INTENT_SYNC_JS__ */

function isGeminiUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'gemini.google.com';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

function isAiStudioUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'aistudio.google.com';
  } catch (_e) {
    return /^https:\/\/aistudio\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

function isDefaultAiStudioNewChatUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.hostname !== 'aistudio.google.com' || u.search) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/' || path === '/prompts/new_chat';
  } catch (_e) {
    return /^https:\/\/aistudio\.google\.com(?:\/(?:prompts\/new_chat)?)?\/?(?:#.*)?$/i.test(trimmed);
  }
}

function isBareGeminiAppUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.hostname !== 'gemini.google.com' || u.search) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/' || path === '/app';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/app)?\/?(?:#.*)?$/i.test(trimmed);
  }
}

function normalizeHandoffSite(rawSite) {
  if (typeof rawSite !== 'string') return '';
  const cleaned = rawSite.trim().toLowerCase();
  if (cleaned === 'gemini') return 'gemini';
  if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
    return 'aistudio';
  }
  return '';
}

function inferHandoffSiteFromUrl(urlStr) {
  if (isGeminiUrl(urlStr)) return 'gemini';
  if (isAiStudioUrl(urlStr)) return 'aistudio';
  return '';
}

function getDefaultSiteTitle(urlStr) {
  return isGeminiUrl(urlStr) ? 'Google Gemini' : 'Google AI Studio';
}

function resolveFallbackNewChatUrl(urlStr, siteHint) {
  const normalizedSite = normalizeHandoffSite(siteHint);
  if (isGeminiUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const match = u.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
      const target = new URL('https://gemini.google.com' + (match ? match[1] : '') + '/app');
      const authuser = u.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      }
      return target.toString();
    } catch (_e) {
      return 'https://gemini.google.com/app';
    }
  }
  if (normalizedSite === 'gemini') {
    return 'https://gemini.google.com/app';
  }
  if (isAiStudioUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const target = new URL('https://aistudio.google.com/prompts/new_chat');
      const authuser = u.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      }
      return target.toString();
    } catch (_e) {}
  }
  return 'https://aistudio.google.com/prompts/new_chat';
}

function resolveHandoffNewChatUrl(data, fallbackContext, senderUrl) {
  const dataObj = data && typeof data === 'object' ? data : {};
  const fbObj = typeof fallbackContext === 'string'
    ? { new_chat_url: fallbackContext }
    : (fallbackContext && typeof fallbackContext === 'object' ? fallbackContext : {});
  const dataNewUrl = typeof dataObj.new_chat_url === 'string' ? dataObj.new_chat_url.trim() : '';
  const fbNewUrl = typeof fbObj.new_chat_url === 'string' ? fbObj.new_chat_url.trim() : '';
  const dataSite = normalizeHandoffSite(dataObj.source_site);
  const fbSite = normalizeHandoffSite(fbObj.source_site);
  const dataSourceUrl = [dataObj.source_url, dataObj.tab_url, dataObj.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const fbSourceUrl = [fbObj.source_url, fbObj.tab_url, fbObj.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const cleanSenderUrl = typeof senderUrl === 'string' ? senderUrl.trim() : '';

  // 既定のAI Studio URLがフォールバック混入しても元Geminiサイトの判定を優先する
  const nonDefaultDataNewSite = dataNewUrl && !isDefaultAiStudioNewChatUrl(dataNewUrl)
    ? inferHandoffSiteFromUrl(dataNewUrl)
    : '';
  const nonDefaultFbNewSite = fbNewUrl && !isDefaultAiStudioNewChatUrl(fbNewUrl)
    ? inferHandoffSiteFromUrl(fbNewUrl)
    : '';

  const resolvedSite = dataSite
    || nonDefaultDataNewSite
    || inferHandoffSiteFromUrl(dataSourceUrl)
    || fbSite
    || nonDefaultFbNewSite
    || inferHandoffSiteFromUrl(fbSourceUrl)
    || inferHandoffSiteFromUrl(cleanSenderUrl)
    || inferHandoffSiteFromUrl(dataNewUrl)
    || inferHandoffSiteFromUrl(fbNewUrl)
    || 'aistudio';

  const accountUrlHint = [dataSourceUrl, fbSourceUrl, cleanSenderUrl]
    .find((u) => inferHandoffSiteFromUrl(u) === resolvedSite) || '';

  if (dataNewUrl && (!inferHandoffSiteFromUrl(dataNewUrl) || inferHandoffSiteFromUrl(dataNewUrl) === resolvedSite)) {
    if (resolvedSite === 'gemini' && isBareGeminiAppUrl(dataNewUrl) && accountUrlHint) {
      return resolveFallbackNewChatUrl(accountUrlHint, 'gemini');
    }
    return dataNewUrl;
  }
  if (fbNewUrl && (!inferHandoffSiteFromUrl(fbNewUrl) || inferHandoffSiteFromUrl(fbNewUrl) === resolvedSite)) {
    if (resolvedSite === 'gemini' && isBareGeminiAppUrl(fbNewUrl) && accountUrlHint) {
      return resolveFallbackNewChatUrl(accountUrlHint, 'gemini');
    }
    return fbNewUrl;
  }
  return resolveFallbackNewChatUrl(accountUrlHint, resolvedSite);
}

function attachSenderSiteMetadata(payload, message, sender) {
  if (!payload || typeof payload !== 'object') return payload;
  const msg = message && typeof message === 'object' ? message : {};
  for (const [snake, camel] of [
    ['source_site', 'sourceSite'],
    ['source_url', 'sourceUrl'],
    ['tab_url', 'tabUrl'],
    ['new_chat_url', 'newChatUrl'],
  ]) {
    const curVal = typeof payload[snake] === 'string' ? payload[snake].trim() : '';
    if (!curVal) {
      const cand = [payload[camel], msg[snake], msg[camel]].find((v) => typeof v === 'string' && v.trim());
      if (cand) {
        payload[snake] = cand.trim();
      }
    }
    delete payload[camel];
  }
  if ((typeof payload.url !== 'string' || !payload.url.trim()) && typeof msg.url === 'string' && msg.url.trim()) {
    payload.url = msg.url.trim();
  }
  const rawSenderUrl = (sender && sender.tab && (sender.tab.url || sender.tab.pendingUrl)) || '';
  const cleanSenderUrl = typeof rawSenderUrl === 'string' ? rawSenderUrl.trim() : '';
  if (cleanSenderUrl && inferHandoffSiteFromUrl(cleanSenderUrl)) {
    if (typeof payload.tab_url !== 'string' || !payload.tab_url.trim()) {
      payload.tab_url = cleanSenderUrl;
    }
    if (typeof payload.source_url !== 'string' || !payload.source_url.trim()) {
      payload.source_url = cleanSenderUrl;
    }
  }
  const explicitSite = normalizeHandoffSite(payload.source_site);
  if (explicitSite) {
    payload.source_site = explicitSite;
  } else {
    delete payload.source_site;
  }
  const urlCandidate = [payload.source_url, payload.tab_url, payload.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const urlSite = inferHandoffSiteFromUrl(urlCandidate);
  const rawNewUrl = typeof payload.new_chat_url === 'string' ? payload.new_chat_url.trim() : '';
  const nonDefaultNewSite = rawNewUrl && !isDefaultAiStudioNewChatUrl(rawNewUrl)
    ? inferHandoffSiteFromUrl(rawNewUrl)
    : '';
  const resolvedSite = explicitSite || nonDefaultNewSite || urlSite;
  if (resolvedSite && !payload.source_site) {
    payload.source_site = resolvedSite;
  }
  if (resolvedSite === 'gemini' && rawNewUrl && isDefaultAiStudioNewChatUrl(rawNewUrl)) {
    payload.new_chat_url = resolveFallbackNewChatUrl(urlCandidate, 'gemini');
  }
  return payload;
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
  if (isConnected && typeof applyLatestIntentFieldsToData === 'function') {
    return applyLatestIntentFieldsToData(copy);
  }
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
  const initAllowAllSeq = allowAllCommandsMutationSeq;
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
      bridgeReorganizeSynced = false;
      bridgeAppModeSynced = false;
      bridgeAutoVersionSynced = false;
      bridgeAllowAllCommandsSynced = false;
      syncBridgeExecutionState(false, null);
    })
    .finally(() => {
      scheduleBridgePastePoll();
    });
})();
