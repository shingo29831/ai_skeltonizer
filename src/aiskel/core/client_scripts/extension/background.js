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
function readStoredReorganizeState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: undefined, dirty: false });
        return;
      }
      chrome.storage.local.get([ALLOW_REORGANIZE_STORAGE_KEY, ALLOW_REORGANIZE_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: undefined, dirty: false });
          return;
        }
        const rawVal = items && items[ALLOW_REORGANIZE_STORAGE_KEY];
        const hasStored = typeof rawVal === 'boolean';
        const dirty = Boolean(items && items[ALLOW_REORGANIZE_DIRTY_KEY]);
        resolve({ hasStored, value: hasStored ? rawVal : undefined, dirty });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: undefined, dirty: false });
    }
  });
}

function writeStoredReorganizeState(value, dirty) {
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

function restoreStoredReorganizeState(prevState) {
  if (prevState && prevState.hasStored) {
    return writeStoredReorganizeState(prevState.value, Boolean(prevState.dirty));
  }
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.remove([ALLOW_REORGANIZE_STORAGE_KEY, ALLOW_REORGANIZE_DIRTY_KEY], () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

async function syncReorganizeFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bridgeReorganizeSynced = false;
    return res;
  }
  if (!res.connected || !res.data || typeof res.data.allow_reorganize !== 'boolean') {
    return res;
  }
  // 取得通信中に設定更新が割り込んだ場合は古いサーバー値による上書きを抑止
  if (typeof startMutationSeq === 'number' && startMutationSeq !== reorganizeMutationSeq) {
    const latestStored = await readStoredReorganizeState();
    if (latestStored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_reorganize: latestStored.value });
    }
    return res;
  }
  const serverVal = res.data.allow_reorganize;
  const stored = await readStoredReorganizeState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== reorganizeMutationSeq) {
    if (stored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_reorganize: stored.value });
    }
    return res;
  }
  const shouldPushStored = stored.hasStored && (
    stored.dirty || (!bridgeReorganizeSynced && stored.value === true && serverVal === false)
  );
  if (shouldPushStored) {
    try {
      const pushSeq = reorganizeMutationSeq;
      const pushRes = await bridgeRequest('/api/reorganize', 'POST', { allow_reorganize: stored.value });
      if (pushSeq !== reorganizeMutationSeq) {
        const latestStored = await readStoredReorganizeState();
        if (latestStored.hasStored) {
          res.data = Object.assign({}, res.data, { allow_reorganize: latestStored.value });
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const confirmed = typeof pushRes.data.allow_reorganize === 'boolean' ? pushRes.data.allow_reorganize : stored.value;
        await writeStoredReorganizeState(confirmed, false);
        bridgeReorganizeSynced = true;
        res.data = Object.assign({}, res.data, pushRes.data, { allow_reorganize: confirmed });
        broadcastBindingUpdated(res.data);
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        bridgeReorganizeSynced = false;
      }
    } catch (_err) {
      bridgeReorganizeSynced = false;
    }
    // 再同期POST失敗時は未同期変更(dirty)を破棄せずローカル保持値を優先
    res.data = Object.assign({}, res.data, { allow_reorganize: stored.value });
    return res;
  }
  await writeStoredReorganizeState(serverVal, false);
  bridgeReorganizeSynced = true;
  return res;
}

function normalizeAppModeValue(rawMode) {
  if (typeof rawMode !== 'string') return undefined;
  const cleaned = rawMode.trim().toLowerCase();
  if (!cleaned) return undefined;
  return Array.isArray(SUPPORTED_APP_MODES) && SUPPORTED_APP_MODES.includes(cleaned) ? cleaned : undefined;
}

function readStoredAppModeState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: undefined, dirty: false });
        return;
      }
      chrome.storage.local.get([APP_MODE_STORAGE_KEY, APP_MODE_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: undefined, dirty: false });
          return;
        }
        const normalized = normalizeAppModeValue(items && items[APP_MODE_STORAGE_KEY]);
        const hasStored = Boolean(normalized);
        const dirty = Boolean(items && items[APP_MODE_DIRTY_KEY]);
        resolve({ hasStored, value: hasStored ? normalized : undefined, dirty });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: undefined, dirty: false });
    }
  });
}

function writeStoredAppModeState(modeValue, dirty) {
  return new Promise((resolve) => {
    try {
      const normalized = normalizeAppModeValue(modeValue);
      if (!normalized || typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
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
  const prevMode = prevState && normalizeAppModeValue(prevState.value);
  if (prevState && prevState.hasStored && prevMode) {
    return writeStoredAppModeState(prevMode, Boolean(prevState.dirty));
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

function applyModeFieldsToData(data, modeValue, sourceData) {
  const next = Object.assign({}, data || {});
  const normalized = normalizeAppModeValue(modeValue);
  if (!normalized) return next;
  next.current_mode = normalized;
  next.mode = normalized;
  const srcLabel = sourceData && typeof sourceData.mode_label === 'string' && sourceData.mode_label.trim()
    ? sourceData.mode_label.trim()
    : '';
  next.mode_label = srcLabel || (APP_MODE_LABELS && APP_MODE_LABELS[normalized]) || normalized;
  if (!Array.isArray(next.supported_modes) || !next.supported_modes.length) {
    next.supported_modes = Array.isArray(sourceData && sourceData.supported_modes) && sourceData.supported_modes.length
      ? sourceData.supported_modes.slice()
      : SUPPORTED_APP_MODES.slice();
  }
  return next;
}

function broadcastModeUpdated(modeData, extraFields) {
  const raw = modeData && typeof modeData === 'object' ? modeData : {};
  const mode = normalizeAppModeValue(raw.current_mode || raw.mode) || DEFAULT_APP_MODE;
  const modeLabel = typeof raw.mode_label === 'string' && raw.mode_label.trim()
    ? raw.mode_label.trim()
    : ((APP_MODE_LABELS && APP_MODE_LABELS[mode]) || mode);
  const supportedModes = Array.isArray(raw.supported_modes) && raw.supported_modes.length
    ? raw.supported_modes.slice()
    : SUPPORTED_APP_MODES.slice();
  const modeStatus = {
    current_mode: mode,
    mode,
    mode_label: modeLabel,
    supported_modes: supportedModes,
  };
  if (Array.isArray(raw.modes)) {
    modeStatus.modes = raw.modes;
  }
  const msgPayload = Object.assign(
    {
      type: 'AISKEL_MODE_UPDATED',
      mode,
      current_mode: mode,
      mode_label: modeLabel,
      supported_modes: supportedModes,
      mode_status: modeStatus,
    },
    extraFields || {}
  );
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

async function syncAppModeFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bridgeAppModeSynced = false;
    return res;
  }
  if (!res.connected || !res.data) {
    return res;
  }
  const serverMode = normalizeAppModeValue(res.data.current_mode || res.data.mode);
  if (!serverMode) {
    return res;
  }
  // 取得通信中にモード変更が割り込んだ場合は古いサーバー値による上書きを抑止
  if (typeof startMutationSeq === 'number' && startMutationSeq !== appModeMutationSeq) {
    const latestStored = await readStoredAppModeState();
    if (latestStored.hasStored) {
      res.data = applyModeFieldsToData(res.data, latestStored.value);
    }
    return res;
  }
  const stored = await readStoredAppModeState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== appModeMutationSeq) {
    if (stored.hasStored) {
      res.data = applyModeFieldsToData(res.data, stored.value);
    }
    return res;
  }
  if (stored.hasStored && stored.dirty) {
    try {
      const pushSeq = appModeMutationSeq;
      const pushRes = await bridgeRequest('/api/mode', 'POST', { mode: stored.value, include_prompt: false });
      if (pushSeq !== appModeMutationSeq) {
        const latestStored = await readStoredAppModeState();
        if (latestStored.hasStored) {
          res.data = applyModeFieldsToData(res.data, latestStored.value);
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const confirmed = normalizeAppModeValue(pushRes.data.current_mode || pushRes.data.mode) || stored.value;
        await writeStoredAppModeState(confirmed, false);
        bridgeAppModeSynced = true;
        res.data = applyModeFieldsToData(Object.assign({}, res.data, pushRes.data), confirmed, pushRes.data);
        broadcastBindingUpdated(res.data);
        broadcastModeUpdated(res.data, { connected: true });
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        bridgeAppModeSynced = false;
      }
    } catch (_err) {
      bridgeAppModeSynced = false;
    }
    // 同期POST失敗時は未同期変更(dirty)を破棄せずローカル保持値を優先
    res.data = applyModeFieldsToData(res.data, stored.value);
    return res;
  }
  await writeStoredAppModeState(serverMode, false);
  bridgeAppModeSynced = true;
  return res;
}

async function syncDirtyAppModeBeforePrompt(explicitMode) {
  const validExplicit = normalizeAppModeValue(explicitMode);
  if (validExplicit) {
    return { effectiveMode: validExplicit, synced: false };
  }
  const stored = await readStoredAppModeState();
  if (!stored.hasStored || !stored.dirty) {
    return { effectiveMode: undefined, synced: false };
  }
  const pushSeq = appModeMutationSeq;
  try {
    const pushRes = await bridgeRequest('/api/mode', 'POST', { mode: stored.value, include_prompt: false });
    if (pushSeq !== appModeMutationSeq) {
      const latestStored = await readStoredAppModeState();
      return { effectiveMode: latestStored.hasStored ? latestStored.value : stored.value, synced: false };
    }
    if (pushRes && pushRes.connected && pushRes.data) {
      const confirmed = normalizeAppModeValue(pushRes.data.current_mode || pushRes.data.mode) || stored.value;
      await writeStoredAppModeState(confirmed, false);
      bridgeAppModeSynced = true;
      const merged = applyModeFieldsToData(pushRes.data, confirmed, pushRes.data);
      broadcastBindingUpdated(merged);
      broadcastModeUpdated(merged, { connected: true });
      return { effectiveMode: confirmed, synced: true };
    }
    if (!pushRes || !pushRes.reachable) {
      bridgeAppModeSynced = false;
    }
  } catch (_err) {
    bridgeAppModeSynced = false;
  }
  return { effectiveMode: stored.value, synced: false };
}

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

function normalizeOrganizeOptionsObject(rawOpts) {
  if (!rawOpts || typeof rawOpts !== 'object' || Array.isArray(rawOpts)) return null;
  const out = {};
  const keyPairs = [
    ['allow_split', 'allowSplit'],
    ['allow_rename', 'allowRename'],
    ['allow_move', 'allowMove'],
  ];
  for (const [snake, camel] of keyPairs) {
    if (rawOpts[snake] !== undefined) {
      out[snake] = rawOpts[snake];
    } else if (rawOpts[camel] !== undefined) {
      out[snake] = rawOpts[camel];
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function applyOrganizeOptionsFromSource(target, source) {
  if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return target;
  const rawOpts = source.organize_options !== undefined ? source.organize_options : source.organizeOptions;
  if (target.organize_options === undefined) {
    const normalizedOpts = normalizeOrganizeOptionsObject(rawOpts);
    if (normalizedOpts) {
      target.organize_options = normalizedOpts;
    } else if (rawOpts !== undefined) {
      target.organize_options = rawOpts;
    }
  }
  const keyPairs = [
    ['allow_split', 'allowSplit'],
    ['allow_rename', 'allowRename'],
    ['allow_move', 'allowMove'],
    ['allow_reorganize', 'allowReorganize'],
  ];
  for (const [snake, camel] of keyPairs) {
    if (target[snake] === undefined) {
      if (source[snake] !== undefined) {
        target[snake] = source[snake];
      } else if (source[camel] !== undefined) {
        target[snake] = source[camel];
      }
    }
  }
  return target;
}

function extractOrganizeQueryOptions(message) {
  const merged = {};
  if (message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
    applyOrganizeOptionsFromSource(merged, message.payload);
  }
  if (message && typeof message === 'object') {
    applyOrganizeOptionsFromSource(merged, message);
  }
  const opts = merged.organize_options && typeof merged.organize_options === 'object' ? merged.organize_options : null;
  const resolved = {};
  for (const key of ['allow_reorganize', 'allow_split', 'allow_rename', 'allow_move']) {
    if (typeof merged[key] === 'boolean') {
      resolved[key] = merged[key];
    } else if (opts && typeof opts[key] === 'boolean') {
      resolved[key] = opts[key];
    }
  }
  return resolved;
}

function buildForwardPayload(message, sender) {
  const rawPayload = message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)
    ? message.payload
    : {};
  const payload = Object.assign({}, rawPayload);
  applyOrganizeOptionsFromSource(payload, rawPayload);
  for (const camel of ['organizeOptions', 'allowSplit', 'allowRename', 'allowMove', 'allowReorganize']) {
    delete payload[camel];
  }
  if (message && typeof message === 'object') {
    for (const key of ['selected_files', 'target_files', 'selected_dirs', 'target_dirs']) {
      if (payload[key] === undefined && message[key] !== undefined) {
        payload[key] = message[key];
      }
    }
    applyOrganizeOptionsFromSource(payload, message);
  }
  const senderTabId = getSenderTabId(sender);
  if (senderTabId) {
    payload.tab_id = senderTabId;
  } else if (message && message.tabId != null) {
    payload.tab_id = formatTabId(message.tabId);
  } else if (!payload.tab_id && message && typeof message.tab_id === 'string' && message.tab_id.trim()) {
    payload.tab_id = message.tab_id.trim();
  }
  return payload;
}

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
