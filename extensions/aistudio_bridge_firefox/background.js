'use strict';

const DEFAULT_BRIDGE_BASE_URL = 'http://127.0.0.1:18765';
const DEFAULT_BASE_ACTION_TITLE = 'aiskel AI Studio Bridge';
const BRIDGE_CONFIG_FILE = 'bridge_config.json';
let bridgeBaseUrl = DEFAULT_BRIDGE_BASE_URL;
let bridgeToken = '';
let baseActionTitle = DEFAULT_BASE_ACTION_TITLE;
let bridgeConfigLoadPromise = null;

function normalizeBridgeBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  return rawUrl.trim().replace(/\/+$/, '');
}

function ensureBridgeConfigLoaded() {
  if (bridgeConfigLoadPromise) {
    return bridgeConfigLoadPromise;
  }
  bridgeConfigLoadPromise = (async () => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
        return;
      }
      const configUrl = chrome.runtime.getURL(BRIDGE_CONFIG_FILE);
      const res = await fetch(configUrl, { cache: 'no-store' });
      if (!res || !res.ok) return;
      const cfg = await res.json();
      if (!cfg || typeof cfg !== 'object') return;
      const loadedUrl = normalizeBridgeBaseUrl(cfg.bridgeBaseUrl || cfg.bridge_base_url);
      if (loadedUrl) {
        bridgeBaseUrl = loadedUrl;
      } else if (cfg.bridgeHost || cfg.bridgePort) {
        const h = String(cfg.bridgeHost || '127.0.0.1').trim() || '127.0.0.1';
        const p = Number(cfg.bridgePort) || 18765;
        bridgeBaseUrl = 'http://' + h + ':' + p;
      }
      const rawToken = cfg.bridgeToken !== undefined ? cfg.bridgeToken : cfg.bridge_token;
      if (typeof rawToken === 'string') {
        bridgeToken = rawToken.trim();
      }
      const rawTitle = cfg.baseActionTitle !== undefined ? cfg.baseActionTitle : cfg.base_action_title;
      if (typeof rawTitle === 'string' && rawTitle.trim()) {
        baseActionTitle = rawTitle.trim();
      } else if (cfg.bridgePort && Number(cfg.bridgePort) !== 18765) {
        baseActionTitle = DEFAULT_BASE_ACTION_TITLE + ' (:' + Number(cfg.bridgePort) + ')';
      }
    } catch (_err) {
      // 設定ファイル未読込時はデフォルト値へフォールバック
    }
  })();
  return bridgeConfigLoadPromise;
}

const ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize";
const ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty";
const APP_MODE_STORAGE_KEY = "aiskel_app_mode";
const APP_MODE_DIRTY_KEY = "aiskel_app_mode_dirty";
const DEFAULT_APP_MODE = "coding";
const SUPPORTED_APP_MODES = ["coding", "slide"];
const APP_MODE_LABELS = {"coding": "コーディング", "slide": "スライド作成"};
const AUTO_VERSION_ENABLED_STORAGE_KEY = "aiskel_auto_version_enabled";
const AUTO_VERSION_PATH_STORAGE_KEY = "aiskel_auto_version_path";
const AUTO_VERSION_DIRTY_KEY = "aiskel_auto_version_dirty";
const DEFAULT_AUTO_VERSION_ENABLED = false;
const DEFAULT_VERSION_FILE_PATH = ".aiskel/version.txt";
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

function normalizeAutoVersionPathValue(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/\\/g, '/');
}

function readStoredAutoVersionState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({
          hasStored: false,
          enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED),
          version_file_path: String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt'),
          dirty: false,
        });
        return;
      }
      chrome.storage.local.get(
        [AUTO_VERSION_ENABLED_STORAGE_KEY, AUTO_VERSION_PATH_STORAGE_KEY, AUTO_VERSION_DIRTY_KEY],
        (items) => {
          if (chrome.runtime && chrome.runtime.lastError) {
            resolve({
              hasStored: false,
              enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED),
              version_file_path: String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt'),
              dirty: false,
            });
            return;
          }
          const rawEnabled = items && items[AUTO_VERSION_ENABLED_STORAGE_KEY];
          const normalizedPath = normalizeAutoVersionPathValue(items && items[AUTO_VERSION_PATH_STORAGE_KEY]);
          const hasEnabled = typeof rawEnabled === 'boolean';
          const hasPath = Boolean(normalizedPath);
          const hasStored = hasEnabled || hasPath;
          resolve({
            hasStored,
            enabled: hasEnabled ? rawEnabled : Boolean(DEFAULT_AUTO_VERSION_ENABLED),
            version_file_path: hasPath ? normalizedPath : String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt'),
            dirty: hasStored ? Boolean(items && items[AUTO_VERSION_DIRTY_KEY]) : false,
          });
        }
      );
    } catch (_err) {
      resolve({
        hasStored: false,
        enabled: Boolean(DEFAULT_AUTO_VERSION_ENABLED),
        version_file_path: String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt'),
        dirty: false,
      });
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
      const fallbackPath = String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt');
      const normalizedPath = normalizeAutoVersionPathValue(versionFilePath) || fallbackPath;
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
      prevState.version_file_path,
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

function applyAutoVersionFieldsToData(data, enabled, versionFilePath, sourceData) {
  const next = Object.assign({}, data || {});
  const src = sourceData && typeof sourceData === 'object' ? sourceData : {};
  const nestedSrc = src.auto_version && typeof src.auto_version === 'object' ? src.auto_version : {};
  const fallbackPath = String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt');
  const resolvedEnabled = Boolean(enabled);
  const resolvedPath = normalizeAutoVersionPathValue(versionFilePath) || fallbackPath;
  const defaultPath = normalizeAutoVersionPathValue(nestedSrc.default_version_file_path || src.default_version_file_path) || fallbackPath;
  const currentVersion = typeof nestedSrc.current_version === 'number'
    ? nestedSrc.current_version
    : (typeof src.current_version === 'number' ? src.current_version : null);
  const versionSource = typeof nestedSrc.version_source === 'string' && nestedSrc.version_source
    ? nestedSrc.version_source
    : (typeof src.version_source === 'string' && src.version_source ? src.version_source : 'unknown');
  const fileExists = typeof nestedSrc.file_exists === 'boolean'
    ? nestedSrc.file_exists
    : Boolean(src.file_exists);
  const lastResult = nestedSrc.last_result !== undefined
    ? nestedSrc.last_result
    : (src.last_result !== undefined ? src.last_result : null);

  next.enabled = resolvedEnabled;
  next.auto_version_enabled = resolvedEnabled;
  next.version_file_path = resolvedPath;
  next.default_version_file_path = defaultPath;
  next.current_version = currentVersion;
  next.version_source = versionSource;
  next.file_exists = fileExists;
  next.auto_version = {
    enabled: resolvedEnabled,
    auto_version_enabled: resolvedEnabled,
    version_file_path: resolvedPath,
    default_version_file_path: defaultPath,
    current_version: currentVersion,
    version_source: versionSource,
    file_exists: fileExists,
    last_result: lastResult,
  };
  return next;
}

function hasBridgeAutoVersionPayload(data) {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.auto_version_enabled === 'boolean' || typeof data.enabled === 'boolean') return true;
  return Boolean(data.auto_version && typeof data.auto_version === 'object');
}

async function syncAutoVersionFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bridgeAutoVersionSynced = false;
    return res;
  }
  if (!res.connected || !res.data || !hasBridgeAutoVersionPayload(res.data)) {
    return res;
  }
  const nested = res.data.auto_version && typeof res.data.auto_version === 'object' ? res.data.auto_version : {};
  const serverEnabled = typeof nested.enabled === 'boolean'
    ? nested.enabled
    : (typeof res.data.auto_version_enabled === 'boolean' ? res.data.auto_version_enabled : Boolean(res.data.enabled));
  const serverPath = normalizeAutoVersionPathValue(nested.version_file_path || res.data.version_file_path)
    || String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt');

  if (typeof startMutationSeq === 'number' && startMutationSeq !== autoVersionMutationSeq) {
    const latestStored = await readStoredAutoVersionState();
    if (latestStored.hasStored) {
      res.data = applyAutoVersionFieldsToData(res.data, latestStored.enabled, latestStored.version_file_path, res.data);
    }
    return res;
  }
  const stored = await readStoredAutoVersionState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== autoVersionMutationSeq) {
    if (stored.hasStored) {
      res.data = applyAutoVersionFieldsToData(res.data, stored.enabled, stored.version_file_path, res.data);
    }
    return res;
  }
  if (stored.hasStored && stored.dirty) {
    try {
      const pushSeq = autoVersionMutationSeq;
      const pushRes = await bridgeRequest('/api/auto_version', 'POST', {
        auto_version_enabled: stored.enabled,
        version_file_path: stored.version_file_path,
      });
      if (pushSeq !== autoVersionMutationSeq) {
        const latestStored = await readStoredAutoVersionState();
        if (latestStored.hasStored) {
          res.data = applyAutoVersionFieldsToData(res.data, latestStored.enabled, latestStored.version_file_path, res.data);
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const pushedNested = pushRes.data.auto_version && typeof pushRes.data.auto_version === 'object'
          ? pushRes.data.auto_version
          : {};
        const confirmedEnabled = typeof pushedNested.enabled === 'boolean'
          ? pushedNested.enabled
          : (typeof pushRes.data.auto_version_enabled === 'boolean' ? pushRes.data.auto_version_enabled : stored.enabled);
        const confirmedPath = normalizeAutoVersionPathValue(pushedNested.version_file_path || pushRes.data.version_file_path)
          || stored.version_file_path;
        await writeStoredAutoVersionState(confirmedEnabled, confirmedPath, false);
        bridgeAutoVersionSynced = true;
        res.data = applyAutoVersionFieldsToData(
          Object.assign({}, res.data, pushRes.data),
          confirmedEnabled,
          confirmedPath,
          pushRes.data
        );
        broadcastBindingUpdated(res.data);
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        bridgeAutoVersionSynced = false;
      }
    } catch (_err) {
      bridgeAutoVersionSynced = false;
    }
    res.data = applyAutoVersionFieldsToData(res.data, stored.enabled, stored.version_file_path, res.data);
    return res;
  }
  await writeStoredAutoVersionState(serverEnabled, serverPath, false);
  bridgeAutoVersionSynced = true;
  return res;
}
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

const INTERRUPTED_TASK_STORAGE_KEY = 'aiskel_interrupted_task_state';
let bridgeInterruptedTaskState = {
  has_interrupted_task: false,
  interrupted_task: null,
  updated_at: 0,
};

function normalizeInterruptedTaskState(data) {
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

function getInterruptedTaskState() {
  return {
    has_interrupted_task: Boolean(bridgeInterruptedTaskState && bridgeInterruptedTaskState.has_interrupted_task),
    interrupted_task: bridgeInterruptedTaskState && bridgeInterruptedTaskState.interrupted_task
      ? Object.assign({}, bridgeInterruptedTaskState.interrupted_task)
      : null,
    updated_at: (bridgeInterruptedTaskState && bridgeInterruptedTaskState.updated_at) || 0,
  };
}

function readStoredInterruptedTaskState() {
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

function writeStoredInterruptedTaskState(state) {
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

function updateInterruptedTaskBadge(state, executionState) {
  const exec = executionState || (typeof getMergedExecutionState === 'function' ? getMergedExecutionState() : { running: false });
  // 実行中バッジ(RUN)を上書きしないよう非実行時のみ中断通知バッジを反映
  if (exec && exec.running) {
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
        title: baseActionTitle + ' - 中断タスクあり' + progressLabel,
      }, () => { void chrome.runtime.lastError; });
    } else {
      chrome.action.setBadgeText({ text: '' }, () => { void chrome.runtime.lastError; });
      chrome.action.setTitle({ title: baseActionTitle }, () => { void chrome.runtime.lastError; });
    }
  } catch (_e) {}
}

function broadcastInterruptedTaskUpdated(state) {
  const current = state ? normalizeInterruptedTaskState(state) : getInterruptedTaskState();
  const msgPayload = {
    type: 'AISKEL_INTERRUPTED_TASK_UPDATED',
    has_interrupted_task: current.has_interrupted_task,
    interrupted_task: current.interrupted_task,
    updated_at: current.updated_at,
  };
  sendRuntimeMessageSafe(msgPayload);
  try {
    chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
      if (chrome.runtime.lastError || !Array.isArray(tabs)) return;
      for (const tab of tabs) {
        if (tab.id == null) continue;
        const tabMsg = Object.assign({}, msgPayload, { tab_id: formatTabId(tab.id) });
        try {
          if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
            const maybePromise = chrome.tabs.sendMessage(tab.id, tabMsg, () => {
              if (typeof chrome !== 'undefined' && chrome.runtime) {
                void chrome.runtime.lastError;
              }
            });
            if (maybePromise && typeof maybePromise.catch === 'function') {
              maybePromise.catch(() => {});
            }
          } else if (typeof browser !== 'undefined' && browser.tabs && typeof browser.tabs.sendMessage === 'function') {
            Promise.resolve(browser.tabs.sendMessage(tab.id, tabMsg)).catch(() => {});
          }
        } catch (_e) {}
      }
    });
  } catch (_e) {}
}

async function syncInterruptedTaskFromBridgeStatus(reachable, data) {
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
  bridgeInterruptedTaskState = next;
  await writeStoredInterruptedTaskState(next);
  updateInterruptedTaskBadge(next);
  if (prevKey !== nextKey) {
    broadcastInterruptedTaskUpdated(next);
  }
  return next;
}

async function refreshInterruptedTaskStateFromBridge() {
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

const LATEST_INTENT_STORAGE_KEY = 'aiskel_latest_intent_state';
const MAX_BG_INTENT_REASON_CHARS = 8000;
const MAX_BG_INTENT_FILES = 200;
const MAX_BG_INTENT_TITLE_CHARS = 200;
const MAX_BG_INTENT_COMMIT_CHARS = 500;
const MAX_BG_INTENT_STATUS_CHARS = 120;

let bridgeLatestIntentState = {
  has_latest_intent: false,
  latest_intent: null,
  updated_at: 0,
};
let bridgeLatestIntentHydrated = false;
let lastBroadcastIntentSignature = '';
let lastAutoPopupIntentSignature = '';
let lastKnownBoundTabId = '';

function clampBgIntentText(value, maxChars) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (typeof maxChars === 'number' && maxChars > 3 && text.length > maxChars) {
    return text.slice(0, maxChars - 3).trimEnd() + '...';
  }
  return text;
}

function normalizeValidIntentTabId(rawTabId) {
  const num = parseChromeTabId(rawTabId);
  return num !== null ? formatTabId(num) : '';
}

function isSupportedAiTabUrl(urlStr) {
  return Boolean(
    typeof urlStr === 'string' &&
    (isAiStudioUrl(urlStr) || isGeminiUrl(urlStr))
  );
}

function normalizeBgIntentTimestamp(rawVal) {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
    return rawVal < 1e12 ? Math.round(rawVal * 1000) : Math.trunc(rawVal);
  }
  if (typeof rawVal === 'string' && rawVal.trim()) {
    const trimmed = rawVal.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num) && num > 0) {
        return num < 1e12 ? Math.round(num * 1000) : Math.trunc(num);
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.trunc(parsed);
    }
  }
  return 0;
}

function normalizeBgIntentTargetFiles(rawFiles) {
  const list = Array.isArray(rawFiles) ? rawFiles : [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length && out.length < MAX_BG_INTENT_FILES; i += 1) {
    const item = list[i];
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (item && typeof item === 'object') {
      const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
      const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
      if (fromPath && toPath) {
        text = fromPath + ' -> ' + toPath;
      } else {
        const p = String(item.path || item.file || item.rel_path || '').trim();
        if (p) {
          const act = String(item.action || '').trim().toLowerCase();
          if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !/\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(p)) {
            text = p + ' (削除)';
          } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !/\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(p)) {
            text = p + ' (新規)';
          } else {
            text = p;
          }
        }
      }
    }
    const bounded = clampBgIntentText(text, 500);
    if (!bounded || seen.has(bounded)) continue;
    seen.add(bounded);
    out.push(bounded);
  }
  return out;
}

function normalizeLatestIntentSummary(rawIntent, fallbackMeta) {
  if (!rawIntent || typeof rawIntent !== 'object' || Array.isArray(rawIntent)) {
    return null;
  }
  const fb = fallbackMeta && typeof fallbackMeta === 'object' ? fallbackMeta : {};
  const reasonText = clampBgIntentText(
    rawIntent.reason_text !== undefined
      ? rawIntent.reason_text
      : (rawIntent.reasonText !== undefined ? rawIntent.reasonText : rawIntent.reason),
    MAX_BG_INTENT_REASON_CHARS
  );
  const targetFiles = normalizeBgIntentTargetFiles(
    Array.isArray(rawIntent.target_files)
      ? rawIntent.target_files
      : (Array.isArray(rawIntent.targetFiles) ? rawIntent.targetFiles : rawIntent.files)
  );
  const commitMessage = clampBgIntentText(
    rawIntent.commit_message !== undefined ? rawIntent.commit_message : rawIntent.commitMessage,
    MAX_BG_INTENT_COMMIT_CHARS
  );
  if (!reasonText && targetFiles.length === 0 && !commitMessage) {
    return null;
  }
  const title = clampBgIntentText(rawIntent.title || fb.title || 'AIの実行内容', MAX_BG_INTENT_TITLE_CHARS) || 'AIの実行内容';
  const statusLabel = clampBgIntentText(
    rawIntent.status_label !== undefined
      ? rawIntent.status_label
      : (rawIntent.statusLabel !== undefined ? rawIntent.statusLabel : (fb.status_label || '')),
    MAX_BG_INTENT_STATUS_CHARS
  );
  const updatedAt = normalizeBgIntentTimestamp(
    rawIntent.updated_at !== undefined ? rawIntent.updated_at : rawIntent.updatedAt
  ) || normalizeBgIntentTimestamp(fb.updated_at) || Date.now();
  const tabId = clampBgIntentText(
    rawIntent.tab_id !== undefined ? rawIntent.tab_id : (rawIntent.tabId !== undefined ? rawIntent.tabId : fb.tab_id),
    120
  );
  const source = clampBgIntentText(rawIntent.source || fb.source || '', 120);
  const normalized = {
    title,
    reason_text: reasonText,
    target_files: targetFiles,
    commit_message: commitMessage,
    status_label: statusLabel,
    updated_at: updatedAt,
  };
  if (tabId) normalized.tab_id = tabId;
  if (source) normalized.source = source;
  return normalized;
}

function cloneIntentSummary(intent) {
  const norm = normalizeLatestIntentSummary(intent);
  if (!norm) return null;
  return Object.assign({}, norm, { target_files: norm.target_files.slice() });
}

function getLatestIntentState() {
  const copied = cloneIntentSummary(bridgeLatestIntentState && bridgeLatestIntentState.latest_intent);
  return {
    has_latest_intent: Boolean(copied),
    latest_intent: copied,
    updated_at: (bridgeLatestIntentState && bridgeLatestIntentState.updated_at) || 0,
  };
}

function applyLatestIntentFieldsToData(data) {
  const copy = Object.assign({}, data || {});
  const hasExplicit = Object.prototype.hasOwnProperty.call(copy, 'has_latest_intent')
    || Object.prototype.hasOwnProperty.call(copy, 'latest_intent');
  if (hasExplicit) {
    const norm = normalizeLatestIntentSummary(copy.latest_intent);
    copy.has_latest_intent = Boolean(copy.has_latest_intent && norm);
    copy.latest_intent = norm;
    return copy;
  }
  const current = getLatestIntentState();
  copy.has_latest_intent = current.has_latest_intent;
  copy.latest_intent = current.latest_intent;
  return copy;
}

function buildIntentFullKey(intent) {
  if (!intent) return 'none';
  return JSON.stringify({
    t: intent.title || '',
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    s: intent.status_label || '',
    u: intent.updated_at || 0,
    tid: intent.tab_id || '',
  });
}

function buildIntentAutoOpenKey(intent, requiresApproval) {
  if (!intent) return '';
  return JSON.stringify({
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    u: intent.updated_at || 0,
    a: Boolean(requiresApproval),
  });
}

function readStoredLatestIntentState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
        return;
      }
      chrome.storage.local.get([LATEST_INTENT_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
          return;
        }
        const saved = items && items[LATEST_INTENT_STORAGE_KEY];
        const norm = saved && typeof saved === 'object' && saved.has_latest_intent !== false
          ? normalizeLatestIntentSummary(saved.latest_intent || saved)
          : null;
        const state = {
          has_latest_intent: Boolean(norm),
          latest_intent: norm,
          updated_at: (saved && typeof saved.updated_at === 'number' ? saved.updated_at : 0) || (norm ? norm.updated_at : 0),
        };
        if (!bridgeLatestIntentHydrated && !bridgeLatestIntentState.has_latest_intent && state.has_latest_intent) {
          bridgeLatestIntentState = state;
        }
        bridgeLatestIntentHydrated = true;
        resolve(state);
      });
    } catch (_err) {
      resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
    }
  });
}

function writeStoredLatestIntentState(state) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const norm = state && state.has_latest_intent ? cloneIntentSummary(state.latest_intent) : null;
      const payload = {};
      payload[LATEST_INTENT_STORAGE_KEY] = {
        has_latest_intent: Boolean(norm),
        latest_intent: norm,
        updated_at: (state && state.updated_at) || Date.now(),
      };
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function sendRuntimeMessageSafe(msgPayload) {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      const maybePromise = chrome.runtime.sendMessage(msgPayload, () => {
        if (typeof chrome !== 'undefined' && chrome.runtime) {
          void chrome.runtime.lastError;
        }
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
      return;
    }
    if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.sendMessage === 'function') {
      Promise.resolve(browser.runtime.sendMessage(msgPayload)).catch(() => {});
    }
  } catch (_e) {}
}

function sendMessageToTabSafe(numericTabId, message) {
  return new Promise((resolve) => {
    if (typeof numericTabId !== 'number' || !Number.isInteger(numericTabId) || numericTabId < 0) {
      resolve({ ok: false, error: '有効なタブIDを指定してください' });
      return;
    }
    const formatTabSendError = (rawErr) => {
      const detail = String(rawErr || '対象タブへ送信できませんでした');
      return '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + detail + ')';
    };
    const dispatchToTab = () => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      try {
        const hasChromeTabs = typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function';
        const hasBrowserTabs = typeof browser !== 'undefined' && browser.tabs && typeof browser.tabs.sendMessage === 'function';
        if (!hasChromeTabs && hasBrowserTabs) {
          Promise.resolve(browser.tabs.sendMessage(numericTabId, message))
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
          return;
        }
        if (!hasChromeTabs) {
          finish({ ok: false, error: 'tabs.sendMessage API が利用できません' });
          return;
        }
        const maybePromise = chrome.tabs.sendMessage(numericTabId, message, (resp) => {
          const lastErr = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.lastError : null;
          if (lastErr) {
            finish({ ok: false, unreachable_tab: true, error: formatTabSendError(lastErr.message) });
            return;
          }
          if (resp && typeof resp === 'object') {
            finish(Object.assign({ ok: resp.ok !== false }, resp));
            return;
          }
          finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
        }
      } catch (err) {
        finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
      }
    };
    if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.get === 'function') {
      getTabStatusSafe(numericTabId)
        .then((tab) => {
          if (!tab) {
            resolve({ ok: false, tab_missing: true, error: '対象タブが見つかりません（閉じられた可能性があります）' });
            return;
          }
          dispatchToTab();
        })
        .catch(() => dispatchToTab());
      return;
    }
    dispatchToTab();
  });
}

function queryAiTabsSafe(extraQuery) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
        resolve([]);
        return;
      }
      const queryInfo = Object.assign({ url: AISTUDIO_TAB_PATTERNS }, extraQuery || {});
      chrome.tabs.query(queryInfo, (tabs) => {
        if ((chrome.runtime && chrome.runtime.lastError) || !Array.isArray(tabs)) {
          resolve([]);
          return;
        }
        resolve(tabs.filter((t) => t && t.id != null));
      });
    } catch (_e) {
      resolve([]);
    }
  });
}

async function resolveIntentTargetTab(explicitTabId, intentObj) {
  const hasExplicit = explicitTabId !== undefined && explicitTabId !== null && String(explicitTabId).trim() !== '';
  const hasTabsGet = typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.get === 'function';
  if (hasExplicit) {
    const numericId = parseChromeTabId(explicitTabId);
    if (numericId === null) {
      return { ok: false, numericTabId: null, tabId: '', error: '対象タブIDが不正です' };
    }
    if (hasTabsGet) {
      const tab = await getTabStatusSafe(numericId);
      if (!tab) {
        return { ok: false, numericTabId: null, tabId: formatTabId(numericId), error: '指定されたタブが見つかりません（閉じられた可能性があります）' };
      }
    }
    return { ok: true, numericTabId: numericId, tabId: formatTabId(numericId) };
  }

  const checkLiveAiTab = async (candId) => {
    const num = parseChromeTabId(candId);
    if (num === null) return null;
    if (hasTabsGet) {
      const tab = await getTabStatusSafe(num);
      if (!tab) return null;
      const tabUrl = tab.url || tab.pendingUrl || '';
      if (tabUrl && !isSupportedAiTabUrl(tabUrl)) {
        return null;
      }
    }
    return { ok: true, numericTabId: num, tabId: formatTabId(num) };
  };

  if (lastKnownBoundTabId) {
    const boundTarget = await checkLiveAiTab(lastKnownBoundTabId);
    if (boundTarget) return boundTarget;
  }

  try {
    const bindRes = await bridgeRequest('/api/binding', 'GET');
    if (bindRes && bindRes.connected && bindRes.data && bindRes.data.bound && bindRes.data.tab_id) {
      const validBound = normalizeValidIntentTabId(bindRes.data.tab_id);
      if (validBound) {
        lastKnownBoundTabId = validBound;
        const liveBound = await checkLiveAiTab(validBound);
        if (liveBound) return liveBound;
      }
    }
  } catch (_e) {}

  if (intentObj && typeof intentObj.tab_id === 'string' && intentObj.tab_id.trim()) {
    const intentTarget = await checkLiveAiTab(intentObj.tab_id.trim());
    if (intentTarget) return intentTarget;
  }

  const aiTabs = await queryAiTabsSafe();
  if (aiTabs.length > 0) {
    const activeTab = aiTabs.find((t) => Boolean(t.active)) || aiTabs[0];
    return { ok: true, numericTabId: activeTab.id, tabId: formatTabId(activeTab.id) };
  }
  return { ok: false, numericTabId: null, tabId: '', error: '表示対象の Google AI Studio / Gemini タブが見つかりません' };
}

function broadcastIntentUpdated(state, options) {
  const current = state ? {
    has_latest_intent: Boolean(state.has_latest_intent && state.latest_intent),
    latest_intent: state.has_latest_intent && state.latest_intent ? cloneIntentSummary(state.latest_intent) : null,
    updated_at: state.updated_at || Date.now(),
  } : getLatestIntentState();
  const opts = options && typeof options === 'object' ? options : {};
  const targetTabId = normalizeValidIntentTabId(opts.targetTabId);
  const basePayload = {
    type: 'AISKEL_INTENT_UPDATED',
    has_latest_intent: current.has_latest_intent,
    latest_intent: current.latest_intent,
    intent_summary: current.latest_intent,
    is_new_intent: Boolean(opts.isNewIntent),
    requires_approval: Boolean(opts.requiresApproval),
    open_popup: false,
    updated_at: current.updated_at,
  };
  sendRuntimeMessageSafe(basePayload);
  queryAiTabsSafe().then((tabs) => {
    const hasMatchingTarget = Boolean(targetTabId && tabs.some((t) => formatTabId(t.id) === targetTabId));
    for (const tab of tabs) {
      const tabIdStr = formatTabId(tab.id);
      const shouldOpenTab = Boolean(
        opts.autoOpen &&
        current.has_latest_intent &&
        (hasMatchingTarget ? tabIdStr === targetTabId : Boolean(tab.active))
      );
      try {
        const tabMsg = Object.assign({}, basePayload, {
          tab_id: tabIdStr,
          open_popup: shouldOpenTab,
        });
        if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
          const maybePromise = chrome.tabs.sendMessage(tab.id, tabMsg, () => {
            if (typeof chrome !== 'undefined' && chrome.runtime) {
              void chrome.runtime.lastError;
            }
          });
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } else if (typeof browser !== 'undefined' && browser.tabs && typeof browser.tabs.sendMessage === 'function') {
          Promise.resolve(browser.tabs.sendMessage(tab.id, tabMsg)).catch(() => {});
        }
      } catch (_e) {}
    }
  }).catch(() => {});
}

function extractIntentPayloadFromBridgeData(data, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!data || typeof data !== 'object') {
    return { hasField: false, intent: null, requiresApproval: false, sourceTabId: '' };
  }
  if (data.bound === true && typeof data.tab_id === 'string' && data.tab_id.trim()) {
    const validBound = normalizeValidIntentTabId(data.tab_id);
    if (validBound) {
      lastKnownBoundTabId = validBound;
    }
  } else if (data.bound === false) {
    lastKnownBoundTabId = '';
  }
  const pendingApproval = data.pending_approval && typeof data.pending_approval === 'object'
    ? data.pending_approval
    : null;
  const requiresApproval = Boolean(
    opts.status === 202 ||
    data.requires_approval === true ||
    pendingApproval
  );
  const approvalIntent = pendingApproval && pendingApproval.intent_summary && typeof pendingApproval.intent_summary === 'object'
    ? pendingApproval.intent_summary
    : null;
  const directIntentSummary = data.intent_summary && typeof data.intent_summary === 'object'
    ? data.intent_summary
    : null;
  const bindingIntent = data.binding && typeof data.binding === 'object' && data.binding.latest_intent && typeof data.binding.latest_intent === 'object'
    ? data.binding.latest_intent
    : null;
  const hasLatestField = Object.prototype.hasOwnProperty.call(data, 'has_latest_intent')
    || Object.prototype.hasOwnProperty.call(data, 'latest_intent');
  const rawCandidate = approvalIntent || directIntentSummary || (hasLatestField ? data.latest_intent : null) || bindingIntent;
  if (!hasLatestField && !approvalIntent && !directIntentSummary && !bindingIntent) {
    return { hasField: false, intent: null, requiresApproval, sourceTabId: '' };
  }
  const fallbackTabId = [
    opts.tabId,
    pendingApproval && pendingApproval.tab_id,
    data.tab_id,
    lastKnownBoundTabId,
  ].map(normalizeValidIntentTabId).find(Boolean) || '';
  const normalized = normalizeLatestIntentSummary(rawCandidate, {
    status_label: requiresApproval ? '承認待ち' : '',
    tab_id: fallbackTabId,
  });
  if (normalized && requiresApproval && !normalized.status_label) {
    normalized.status_label = '承認待ち';
  }
  const resolvedSourceTabId = normalizeValidIntentTabId(normalized && normalized.tab_id) || fallbackTabId;
  return {
    hasField: true,
    intent: normalized,
    requiresApproval,
    sourceTabId: resolvedSourceTabId,
  };
}

async function syncLatestIntentFromBridgeData(reachable, data, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!reachable || !data) {
    if (!bridgeLatestIntentHydrated) {
      await readStoredLatestIntentState();
    }
    return getLatestIntentState();
  }
  const extracted = extractIntentPayloadFromBridgeData(data, opts);
  if (!extracted.hasField) {
    if (!bridgeLatestIntentHydrated) {
      await readStoredLatestIntentState();
    }
    return getLatestIntentState();
  }
  const nextIntent = extracted.intent;
  const nextState = {
    has_latest_intent: Boolean(nextIntent),
    latest_intent: nextIntent,
    updated_at: nextIntent ? nextIntent.updated_at : Date.now(),
  };
  const nextFullKey = buildIntentFullKey(nextIntent);
  const nextAutoOpenKey = buildIntentAutoOpenKey(nextIntent, extracted.requiresApproval);
  const changed = nextFullKey !== lastBroadcastIntentSignature;

  // await前にメモリ状態と重複抑止キーを更新し、並行ポーリングやストレージ読込による上書きを防止
  bridgeLatestIntentState = nextState;
  bridgeLatestIntentHydrated = true;

  if (opts.isStartupSync) {
    lastBroadcastIntentSignature = nextFullKey;
    if (nextAutoOpenKey) {
      lastAutoPopupIntentSignature = nextAutoOpenKey;
    }
    await writeStoredLatestIntentState(nextState);
    return getLatestIntentState();
  }

  let shouldAutoOpen = false;
  if (nextIntent && !opts.skipAutoOpen && nextAutoOpenKey && nextAutoOpenKey !== lastAutoPopupIntentSignature) {
    if (extracted.requiresApproval || opts.autoOpenOnNew) {
      shouldAutoOpen = true;
      lastAutoPopupIntentSignature = nextAutoOpenKey;
    }
  }
  if (changed || shouldAutoOpen) {
    lastBroadcastIntentSignature = nextFullKey;
  }

  await writeStoredLatestIntentState(nextState);

  if (changed || shouldAutoOpen) {
    broadcastIntentUpdated(nextState, {
      isNewIntent: Boolean(nextIntent && changed),
      requiresApproval: extracted.requiresApproval,
      autoOpen: shouldAutoOpen,
      targetTabId: extracted.sourceTabId || lastKnownBoundTabId || '',
    });
  }
  return getLatestIntentState();
}

async function fetchLatestIntentFromBridge(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let res = await bridgeRequest('/api/intent', 'GET');
  if (res && res.reachable && res.status === 404) {
    res = await bridgeRequest('/api/binding', 'GET');
  }
  if (res && res.reachable && res.connected && res.data) {
    const state = await syncLatestIntentFromBridgeData(true, res.data, {
      skipAutoOpen: opts.skipAutoOpen !== false,
    });
    return { res, state };
  }
  const stored = await readStoredLatestIntentState();
  return { res, state: stored };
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

const ORGANIZE_OPTION_TOKEN_MAP = {
  split: 'allow_split',
  allow_split: 'allow_split',
  allowsplit: 'allow_split',
  code_split: 'allow_split',
  codesplit: 'allow_split',
  split_code: 'allow_split',
  splitcode: 'allow_split',
  rename: 'allow_rename',
  allow_rename: 'allow_rename',
  allowrename: 'allow_rename',
  file_rename: 'allow_rename',
  filerename: 'allow_rename',
  rename_file: 'allow_rename',
  renamefile: 'allow_rename',
  rename_files: 'allow_rename',
  move: 'allow_move',
  allow_move: 'allow_move',
  allowmove: 'allow_move',
  hierarchy: 'allow_move',
  hierarchy_move: 'allow_move',
  hierarchymove: 'allow_move',
  change_hierarchy: 'allow_move',
  changehierarchy: 'allow_move',
  move_files: 'allow_move',
  file_move: 'allow_move',
  filemove: 'allow_move',
};

const ORGANIZE_FORWARD_MESSAGE_TYPES = new Set([
  'AISKEL_GET_PROMPT',
  'AISKEL_GET_SUMMARY_PROMPT',
  'AISKEL_GET_MODE_PROMPT',
  'AISKEL_GET_AUTO_ORGANIZE_PROMPT',
  'AISKEL_START_AUTO_ORGANIZE',
  'AISKEL_INSERT_AUTO_ORGANIZE_PROMPT',
  'AISKEL_GET_ORGANIZE_TARGETS',
  'AISKEL_GET_ORGANIZE_FILES',
  'AISKEL_GET_ORGANIZE_PROMPT',
  'AISKEL_GET_ORGANIZE_FILE_PROMPT',
  'AISKEL_ORGANIZE_HANDOFF',
  'AISKEL_ORGANIZE_FILE_HANDOFF',
  'AISKEL_GET_SPLIT_PROMPT',
  'AISKEL_SPLIT_HANDOFF',
  'AISKEL_INSERT_SUMMARY_PROMPT',
  'AISKEL_SET_REORGANIZE_OPTION',
]);

function normalizeOrganizeOptionsObject(rawOpts, config) {
  const allowArray = !config || config.allowArray !== false;
  const allowEmptyArray = Boolean(config && config.allowEmptyArray);
  const allowShortKeys = Boolean(config && config.allowShortKeys);
  const strictBoolShortKeys = Boolean(config && config.strictBoolShortKeys);
  if (Array.isArray(rawOpts)) {
    if (!allowArray) return null;
    if (rawOpts.length === 0 && !allowEmptyArray) return null;
    const out = { allow_split: false, allow_rename: false, allow_move: false };
    let matched = rawOpts.length === 0;
    for (const item of rawOpts) {
      if (typeof item !== 'string') continue;
      const token = item.trim().toLowerCase().replace(/[\s-]+/g, '_');
      const mapped = ORGANIZE_OPTION_TOKEN_MAP[token];
      if (mapped) {
        out[mapped] = true;
        matched = true;
      }
    }
    return matched ? out : null;
  }
  if (!rawOpts || typeof rawOpts !== 'object') return null;
  const out = {};
  const keyGroups = [
    ['allow_split', ['allow_split', 'allowSplit'], allowShortKeys ? ['split', 'code_split', 'codeSplit'] : []],
    ['allow_rename', ['allow_rename', 'allowRename'], allowShortKeys ? ['rename', 'file_rename', 'fileRename', 'rename_file', 'renameFile'] : []],
    ['allow_move', ['allow_move', 'allowMove'], allowShortKeys ? ['move', 'hierarchy_move', 'hierarchyMove', 'change_hierarchy', 'changeHierarchy', 'hierarchy'] : []],
  ];
  for (const [targetKey, canonicalKeys, shortKeys] of keyGroups) {
    let resolvedVal;
    let found = false;
    for (const cand of canonicalKeys) {
      if (rawOpts[cand] !== undefined) {
        resolvedVal = rawOpts[cand];
        found = true;
        break;
      }
    }
    if (!found) {
      for (const cand of shortKeys) {
        if (rawOpts[cand] !== undefined && (!strictBoolShortKeys || typeof rawOpts[cand] === 'boolean')) {
          resolvedVal = rawOpts[cand];
          found = true;
          break;
        }
      }
    }
    if (found) {
      out[targetKey] = resolvedVal;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

function applyOrganizeOptionsFromSource(target, source, config) {
  if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return target;
  const isOrganizeContext = Boolean(config && config.isOrganizeContext);
  const rawOpts = source.organize_options !== undefined ? source.organize_options : source.organizeOptions;

  // 配列オプションのfalse補完で明示フラットキーが上書きされるのを防ぐためフラットキーを先に解決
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
  if (isOrganizeContext) {
    for (const [flatKey, shortKey] of [['allow_split', 'split'], ['allow_rename', 'rename'], ['allow_move', 'move']]) {
      if (target[flatKey] === undefined && typeof source[shortKey] === 'boolean') {
        target[flatKey] = source[shortKey];
      }
    }
  }
  for (const nestedSrc of [rawOpts, source.options]) {
    if (nestedSrc && typeof nestedSrc === 'object' && !Array.isArray(nestedSrc) && target.allow_reorganize === undefined) {
      if (typeof nestedSrc.allow_reorganize === 'boolean') {
        target.allow_reorganize = nestedSrc.allow_reorganize;
      } else if (typeof nestedSrc.allowReorganize === 'boolean') {
        target.allow_reorganize = nestedSrc.allowReorganize;
      }
    }
  }

  const normalizedFromOrganize = rawOpts !== undefined && rawOpts !== null
    ? normalizeOrganizeOptionsObject(rawOpts, { allowArray: true, allowEmptyArray: true, allowShortKeys: true })
    : null;
  const normalizedFromOptions = (isOrganizeContext && source.options !== undefined && source.options !== null)
    ? normalizeOrganizeOptionsObject(source.options, {
        allowArray: true,
        allowEmptyArray: true,
        allowShortKeys: true,
        strictBoolShortKeys: true,
      })
    : null;
  const normalizedOpts = normalizedFromOrganize || normalizedFromOptions;
  if (normalizedOpts) {
    if (!target.organize_options || typeof target.organize_options !== 'object' || Array.isArray(target.organize_options)) {
      target.organize_options = {};
    }
    for (const k of ['allow_split', 'allow_rename', 'allow_move']) {
      if (normalizedOpts[k] !== undefined) {
        const effectiveVal = target[k] !== undefined ? target[k] : normalizedOpts[k];
        if (target.organize_options[k] === undefined) {
          target.organize_options[k] = effectiveVal;
        }
        if (target[k] === undefined) {
          target[k] = effectiveVal;
        }
      }
    }
  } else if (rawOpts !== undefined && rawOpts !== null && target.organize_options === undefined) {
    target.organize_options = rawOpts;
  }

  if (target.organize_options && typeof target.organize_options === 'object' && !Array.isArray(target.organize_options)) {
    for (const k of ['allow_split', 'allow_rename', 'allow_move']) {
      if (target.organize_options[k] === undefined && target[k] !== undefined) {
        target.organize_options[k] = target[k];
      }
    }
  } else if (
    typeof target.allow_split === 'boolean'
    && typeof target.allow_rename === 'boolean'
    && typeof target.allow_move === 'boolean'
  ) {
    target.organize_options = {
      allow_split: target.allow_split,
      allow_rename: target.allow_rename,
      allow_move: target.allow_move,
    };
  }
  return target;
}

function extractOrganizeQueryOptions(message) {
  const merged = {};
  if (message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
    applyOrganizeOptionsFromSource(merged, message.payload, { isOrganizeContext: true });
  }
  if (message && typeof message === 'object') {
    applyOrganizeOptionsFromSource(merged, message, { isOrganizeContext: true });
  }
  const opts = merged.organize_options && typeof merged.organize_options === 'object' && !Array.isArray(merged.organize_options)
    ? merged.organize_options
    : null;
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
  const isOrganizeContext = Boolean(message && ORGANIZE_FORWARD_MESSAGE_TYPES.has(message.type));
  const rawPayload = message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)
    ? message.payload
    : {};
  const payload = Object.assign({}, rawPayload);
  // rawPayloadの未正規化organize_optionsがapplyOrganizeOptionsFromSourceを素通りするのを防ぐ
  delete payload.organize_options;
  delete payload.organizeOptions;
  applyOrganizeOptionsFromSource(payload, rawPayload, { isOrganizeContext });
  for (const camel of ['organizeOptions', 'allowSplit', 'allowRename', 'allowMove', 'allowReorganize']) {
    delete payload[camel];
  }
  if (message && typeof message === 'object') {
    for (const [snake, camel] of [
      ['selected_files', 'selectedFiles'],
      ['target_file', 'targetFile'],
      ['file_index', 'fileIndex'],
    ]) {
      if (payload[snake] === undefined && payload[camel] !== undefined) {
        payload[snake] = payload[camel];
      }
      if (payload[snake] === undefined) {
        if (message[snake] !== undefined) {
          payload[snake] = message[snake];
        } else if (message[camel] !== undefined) {
          payload[snake] = message[camel];
        }
      }
      delete payload[camel];
    }
    for (const key of ['target_files', 'selected_dirs', 'target_dirs', 'pattern', 'two_stage']) {
      if (payload[key] === undefined && message[key] !== undefined) {
        payload[key] = message[key];
      }
    }
    if (isOrganizeContext && payload.options === undefined && message.options !== undefined) {
      payload.options = message.options;
    }
    applyOrganizeOptionsFromSource(payload, message, { isOrganizeContext });
  }
  const senderTabId = getSenderTabId(sender);
  if (senderTabId) {
    payload.tab_id = senderTabId;
  } else if (message && message.tabId != null) {
    payload.tab_id = formatTabId(message.tabId);
  } else if (!payload.tab_id && message && typeof message.tab_id === 'string' && message.tab_id.trim()) {
    payload.tab_id = message.tab_id.trim();
  }
  return attachSenderSiteMetadata(payload, message, sender);
}

async function bridgeRequest(path, method, bodyObj) {
  await ensureBridgeConfigLoaded();
  const headers = {};
  if (bridgeToken) {
    headers['X-Aiskel-Token'] = bridgeToken;
  }
  const init = { method, headers };
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyObj);
  }
  const res = await fetch(bridgeBaseUrl + path, init);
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

function parseTimestampMs(value) {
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

function normalizeExecutionItem(raw, fallbackData) {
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

function extractBridgeExecutionState(data) {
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

function isCompatibleCommandKind(localKind, bridgeKind) {
  const lk = String(localKind || '');
  const bk = String(bridgeKind || '');
  if (!bk || bk === 'bridge') return true;
  if (lk === bk) return true;
  if (lk.indexOf('_handoff') !== -1 && (bk === 'auto_check' || bk === 'auto_apply')) return true;
  return false;
}

function getMergedExecutionState() {
  const now = Date.now();
  const localItems = Array.from(activeLocalCommands.values()).map((item) => ({
    command: item.command,
    kind: item.kind,
    tab_id: item.tab_id,
    started_at: item.started_at,
    elapsed_ms: Math.max(0, now - item.started_at),
    source: 'extension',
  }));
  const bridgeItems = (bridgeExecutionState && bridgeExecutionState.running && Array.isArray(bridgeExecutionState.commands))
    ? bridgeExecutionState.commands.map((item) => ({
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

function formatActionElapsed(ms) {
  const sec = Math.max(0, Math.floor(ms / 1000));
  if (sec < 60) return sec + 's';
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return min + 'm' + String(rem).padStart(2, '0') + 's';
}

function updateExecutionBadge(execution) {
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
        title: baseActionTitle + ' - 実行中 (' + elapsedText + '): ' + (state.command || 'aiskel'),
      }, () => { void chrome.runtime.lastError; });
    } else if (typeof updateInterruptedTaskBadge === 'function') {
      // 非実行遷移時に中断タスク通知バッジ(!)を上書き消去しないよう復元を委譲
      updateInterruptedTaskBadge(null, state);
    } else {
      chrome.action.setBadgeText({ text: '' }, () => { void chrome.runtime.lastError; });
      chrome.action.setTitle({ title: baseActionTitle }, () => { void chrome.runtime.lastError; });
    }
  } catch (_e) {}
}

function broadcastExecutionUpdated(execution) {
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

function ensureExecutionTickTimer(isRunning) {
  if (isRunning && executionTickTimer === null) {
    executionTickTimer = setInterval(() => {
      const current = getMergedExecutionState();
      if (!current.running) {
        clearInterval(executionTickTimer);
        executionTickTimer = null;
        updateExecutionBadge(current);
        return;
      }
      updateExecutionBadge(current);
    }, 1000);
  } else if (!isRunning && executionTickTimer !== null) {
    clearInterval(executionTickTimer);
    executionTickTimer = null;
  }
}

function refreshExecutionIndicators(forceBroadcast) {
  const state = getMergedExecutionState();
  updateExecutionBadge(state);
  ensureExecutionTickTimer(state.running);
  const changed = state.running !== lastBroadcastRunning || state.command !== lastBroadcastCommand;
  if (forceBroadcast || changed) {
    lastBroadcastRunning = state.running;
    lastBroadcastCommand = state.command;
    broadcastExecutionUpdated(state);
  }
}

function syncBridgeExecutionState(reachable, data, options) {
  if (!reachable || !data) {
    bridgeExecutionState = { running: false, commands: [] };
  } else {
    bridgeExecutionState = extractBridgeExecutionState(data);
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

function beginLocalCommand(meta) {
  const id = 'local-' + String(nextLocalCommandSeq++);
  const rawCmd = String((meta && meta.command) || 'aiskel').trim();
  const boundedCmd = rawCmd.length > 240 ? (rawCmd.slice(0, 237) + '...') : rawCmd;
  activeLocalCommands.set(id, {
    id,
    command: boundedCmd || 'aiskel',
    kind: String((meta && meta.kind) || 'command'),
    tab_id: String((meta && meta.tab_id) || ''),
    started_at: Date.now(),
  });
  refreshExecutionIndicators(true);
  return () => endLocalCommand(id);
}

function endLocalCommand(id) {
  if (!activeLocalCommands.has(id)) return;
  activeLocalCommands.delete(id);
  const hadBridgeRunning = Boolean(bridgeExecutionState && bridgeExecutionState.running);
  if (activeLocalCommands.size === 0 && hadBridgeRunning) {
    // ローカル実行完了直後の古いブリッジ状態残存を防ぐため即座にクリアし再同期する
    bridgeExecutionState = { running: false, commands: [] };
    refreshExecutionIndicators(true);
    bridgeRequest('/api/binding', 'GET')
      .then((res) => syncBridgeExecutionState(res.reachable, res.connected ? res.data : null))
      .catch(() => {});
    return;
  }
  refreshExecutionIndicators(true);
}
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
      suppressedAutoBindTabIds.delete(currentTabId);
    }
    // 新規タブの/api/bind完了前に古い紐づけ状態を取得して競合上書きするのを防止
    const pendingHandoff = currentTabId ? pendingHandoffsByTab.get(currentTabId) : null;
    const waitPending = pendingHandoff && pendingHandoff.bindPromise
      ? pendingHandoff.bindPromise.catch(() => null)
      : Promise.resolve();
    waitPending
      .then(() => {
        const syncSeq = reorganizeMutationSeq;
        const modeSyncSeq = appModeMutationSeq;
        return bridgeRequest('/api/binding', 'GET').then((res) => ({ res, syncSeq, modeSyncSeq }));
      })
      .then(async ({ res, syncSeq, modeSyncSeq }) => {
        if (!res.reachable) {
          suppressedAutoBindTabIds.clear();
        }
        await syncReorganizeFromBridgeBinding(res, syncSeq);
        await syncAppModeFromBridgeBinding(res, modeSyncSeq);
        await syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        res.data = enrichBindingData(res.data, currentTabId, res.connected);
        if (res.connected) {
          res.data.is_tab_active = isTabActive;
          res.data.auto_bind_suppressed = Boolean(currentTabId && suppressedAutoBindTabIds.has(currentTabId));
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
        suppressedAutoBindTabIds.clear();
        bridgeReorganizeSynced = false;
        bridgeAppModeSynced = false;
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

if (message.type === 'AISKEL_GET_APP_MODE') {
    const modeSyncSeq = appModeMutationSeq;
    const includePrompt = Boolean(message.include_prompt || (message.payload && message.payload.include_prompt));
    const rawPattern = (message.payload && typeof message.payload.pattern === 'string' ? message.payload.pattern : message.pattern) || '';
    let modeUrl = '/api/mode';
    if (includePrompt) {
      modeUrl += '?include_prompt=true';
      if (typeof rawPattern === 'string' && rawPattern.trim()) {
        modeUrl += '&pattern=' + encodeURIComponent(rawPattern.trim());
      }
    }
    bridgeRequest(modeUrl, 'GET')
      .then(async (res) => {
        await syncAppModeFromBridgeBinding(res, modeSyncSeq);
        if (!res.reachable || !res.connected) {
          const storedMode = await readStoredAppModeState();
          const fallbackMode = storedMode.hasStored ? storedMode.value : DEFAULT_APP_MODE;
          res.data = applyModeFieldsToData(res.data, fallbackMode);
          if (storedMode.hasStored) {
            res.data.stored_app_mode = storedMode.value;
          }
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        bridgeAppModeSynced = false;
        const storedMode = await readStoredAppModeState();
        const fallbackMode = storedMode.hasStored ? storedMode.value : DEFAULT_APP_MODE;
        const fallbackData = applyModeFieldsToData({ ok: false }, fallbackMode);
        if (storedMode.hasStored) {
          fallbackData.stored_app_mode = storedMode.value;
        }
        sendResponse({ reachable: false, connected: false, status: 0, data: fallbackData, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_SET_APP_MODE') {
    const rawMode = message.mode !== undefined
      ? message.mode
      : (message.current_mode !== undefined
        ? message.current_mode
        : (message.app_mode !== undefined
          ? message.app_mode
          : (message.payload && (message.payload.mode || message.payload.current_mode || message.payload.app_mode))));
    const targetMode = normalizeAppModeValue(rawMode);
    if (!targetMode) {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: '有効な動作モードを指定してください', supported_modes: SUPPORTED_APP_MODES },
        error: '有効な動作モードを指定してください',
      });
      return false;
    }
    const myMutationSeq = ++appModeMutationSeq;
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const body = {
      mode: targetMode,
      include_prompt: message.include_prompt !== undefined ? Boolean(message.include_prompt) : true,
    };
    const rawPattern = (message.payload && typeof message.payload.pattern === 'string' ? message.payload.pattern : message.pattern);
    if (typeof rawPattern === 'string' && rawPattern.trim()) {
      body.pattern = rawPattern.trim();
    }
    const callerPrev = message.prev_stored && typeof message.prev_stored === 'object'
      ? {
          hasStored: Boolean(message.prev_stored.hasStored) && Boolean(normalizeAppModeValue(message.prev_stored.value)),
          value: normalizeAppModeValue(message.prev_stored.value),
          dirty: Boolean(message.prev_stored.dirty),
        }
      : null;
    (callerPrev ? Promise.resolve(callerPrev) : readStoredAppModeState())
      .then(async (prevStored) => {
        if (myMutationSeq === appModeMutationSeq) {
          await writeStoredAppModeState(targetMode, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/mode', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === appModeMutationSeq;
        if (res.connected && rawData) {
          const confirmedMode = normalizeAppModeValue(rawData.current_mode || rawData.mode) || targetMode;
          const confirmedRawData = applyModeFieldsToData(rawData, confirmedMode, rawData);
          if (isLatestMutation) {
            await writeStoredAppModeState(confirmedMode, false);
            bridgeAppModeSynced = true;
            broadcastModeUpdated(confirmedRawData, { connected: true });
            broadcastBindingUpdated(confirmedRawData);
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              mode: confirmedMode,
              data: enrichBindingData(confirmedRawData, currentTabId, true),
              error: '',
            });
          } else {
            const latestStored = await readStoredAppModeState();
            const effectiveMode = (latestStored.hasStored && latestStored.value) || confirmedMode;
            const effectiveRaw = applyModeFieldsToData(confirmedRawData, effectiveMode);
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              mode: effectiveMode,
              data: enrichBindingData(effectiveRaw, currentTabId, true),
              error: '',
            });
          }
          return;
        }
        if (!res.reachable) {
          if (isLatestMutation) {
            bridgeAppModeSynced = false;
            broadcastModeUpdated(applyModeFieldsToData({}, targetMode), { connected: false, stored: true });
          }
          sendResponse({
            ok: false,
            reachable: false,
            connected: false,
            status: 0,
            mode: targetMode,
            data: Object.assign(applyModeFieldsToData(rawData, targetMode), { stored: true }),
            error: res.error || '',
          });
          return;
        }
        if (isLatestMutation) {
          await restoreStoredAppModeState(prevStored);
        }
        const restored = await readStoredAppModeState();
        const rollbackMode = (restored.hasStored && restored.value) || DEFAULT_APP_MODE;
        if (isLatestMutation) {
          broadcastModeUpdated(applyModeFieldsToData({}, rollbackMode), { connected: false });
        }
        sendResponse({
          ok: false,
          reachable: true,
          connected: false,
          status: res.status || 500,
          mode: rollbackMode,
          data: enrichBindingData(rawData, currentTabId, false),
          error: res.error || '動作モードの切替に失敗しました',
        });
      })
      .catch((err) => {
        if (myMutationSeq === appModeMutationSeq) {
          bridgeAppModeSynced = false;
        }
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          mode: targetMode,
          data: Object.assign(applyModeFieldsToData({}, targetMode), { stored: true }),
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_CYCLE_APP_MODE') {
    const myMutationSeq = ++appModeMutationSeq;
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const body = {
      include_prompt: message.include_prompt !== undefined ? Boolean(message.include_prompt) : true,
    };
    if (typeof message.step === 'number') body.step = message.step;
    if (typeof message.direction === 'string' && message.direction.trim()) body.direction = message.direction.trim();
    bridgeRequest('/api/mode/cycle', 'POST', body)
      .then(async (res) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        if (res.connected && res.data) {
          const confirmedMode = normalizeAppModeValue(res.data.current_mode || res.data.mode) || DEFAULT_APP_MODE;
          const confirmedRawData = applyModeFieldsToData(res.data, confirmedMode, res.data);
          if (myMutationSeq === appModeMutationSeq) {
            await writeStoredAppModeState(confirmedMode, false);
            bridgeAppModeSynced = true;
            broadcastModeUpdated(confirmedRawData, { connected: true });
            broadcastBindingUpdated(confirmedRawData);
          }
          sendResponse({
            ok: true,
            reachable: true,
            connected: true,
            status: res.status || 200,
            mode: confirmedMode,
            data: enrichBindingData(confirmedRawData, currentTabId, true),
            error: '',
          });
          return;
        }
        sendResponse({
          ok: false,
          reachable: Boolean(res.reachable),
          connected: false,
          status: res.status || 0,
          data: enrichBindingData(res.data, currentTabId, false),
          error: res.error || '',
        });
      })
      .catch((err) => {
        if (myMutationSeq === appModeMutationSeq) {
          bridgeAppModeSynced = false;
        }
        sendResponse({ ok: false, reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_REORGANIZE_OPTION') {
    const syncSeq = reorganizeMutationSeq;
    bridgeRequest('/api/reorganize', 'GET')
      .then(async (res) => {
        await syncReorganizeFromBridgeBinding(res, syncSeq);
        if (!res.reachable || !res.connected) {
          const storedReorg = await readStoredReorganizeState();
          const fallbackAllow = storedReorg.hasStored ? storedReorg.value : false;
          const nextData = Object.assign({}, res.data || {}, {
            allow_reorganize: typeof (res.data && res.data.allow_reorganize) === 'boolean'
              ? res.data.allow_reorganize
              : fallbackAllow,
          });
          if (storedReorg.hasStored) {
            nextData.stored_allow_reorganize = storedReorg.value;
          }
          res.data = nextData;
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        bridgeReorganizeSynced = false;
        const storedReorg = await readStoredReorganizeState();
        const fallbackData = {
          ok: false,
          allow_reorganize: storedReorg.hasStored ? storedReorg.value : false,
        };
        if (storedReorg.hasStored) {
          fallbackData.stored_allow_reorganize = storedReorg.value;
        }
        sendResponse({
          reachable: false,
          connected: false,
          status: 0,
          data: fallbackData,
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_SET_REORGANIZE_OPTION') {
    const rawAllowInput = message.allow_reorganize !== undefined
      ? message.allow_reorganize
      : (message.payload && message.payload.allow_reorganize !== undefined
        ? message.payload.allow_reorganize
        : (message.allowReorganize !== undefined
          ? message.allowReorganize
          : (message.payload && message.payload.allowReorganize)));
    if (rawAllowInput !== undefined && rawAllowInput !== null && typeof rawAllowInput !== 'boolean') {
      sendResponse({
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'allow_reorganize を真偽値で指定してください' },
        error: 'allow_reorganize を真偽値で指定してください',
      });
      return false;
    }
    const optHolder = {};
    if (message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
      applyOrganizeOptionsFromSource(optHolder, message.payload, { isOrganizeContext: true });
    }
    applyOrganizeOptionsFromSource(optHolder, message, { isOrganizeContext: true });
    const hasExplicitOrgOpts = Boolean(
      optHolder.organize_options !== undefined
      || optHolder.allow_split !== undefined
      || optHolder.allow_rename !== undefined
      || optHolder.allow_move !== undefined
    );
    const explicitAllowReorg = typeof rawAllowInput === 'boolean'
      ? rawAllowInput
      : (typeof optHolder.allow_reorganize === 'boolean'
        ? optHolder.allow_reorganize
        : (typeof optHolder.allow_rename === 'boolean' || typeof optHolder.allow_move === 'boolean'
          ? Boolean(optHolder.allow_rename || optHolder.allow_move)
          : undefined));
    if (typeof explicitAllowReorg !== 'boolean' && !hasExplicitOrgOpts) {
      sendResponse({
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'allow_reorganize を真偽値で指定してください' },
        error: 'allow_reorganize を真偽値で指定してください',
      });
      return false;
    }
    const myMutationSeq = ++reorganizeMutationSeq;
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const body = {};
    if (typeof explicitAllowReorg === 'boolean') {
      body.allow_reorganize = explicitAllowReorg;
    }
    if (optHolder.organize_options !== undefined) {
      body.organize_options = optHolder.organize_options;
    }
    for (const key of ['allow_split', 'allow_rename', 'allow_move']) {
      if (optHolder[key] !== undefined) {
        body[key] = optHolder[key];
      }
    }
    if (currentTabId) {
      body.tab_id = currentTabId;
    }
    const callerPrevStored = message.prev_stored && typeof message.prev_stored === 'object'
      ? {
          hasStored: Boolean(message.prev_stored.hasStored),
          value: Boolean(message.prev_stored.value),
          dirty: Boolean(message.prev_stored.dirty),
        }
      : null;
    (callerPrevStored ? Promise.resolve(callerPrevStored) : readStoredReorganizeState())
      .then(async (prevStored) => {
        if (myMutationSeq === reorganizeMutationSeq && typeof explicitAllowReorg === 'boolean') {
          await writeStoredReorganizeState(explicitAllowReorg, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/reorganize', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === reorganizeMutationSeq;
        if (res.connected && rawData) {
          const fallbackAllow = typeof explicitAllowReorg === 'boolean'
            ? explicitAllowReorg
            : (prevStored.hasStored ? prevStored.value : false);
          const confirmed = typeof rawData.allow_reorganize === 'boolean' ? rawData.allow_reorganize : fallbackAllow;
          const confirmedRawData = typeof rawData.allow_reorganize === 'boolean'
            ? rawData
            : Object.assign({}, rawData, { allow_reorganize: confirmed });
          if (isLatestMutation) {
            await writeStoredReorganizeState(confirmed, false);
            bridgeReorganizeSynced = true;
            broadcastBindingUpdated(confirmedRawData);
            res.data = enrichBindingData(confirmedRawData, currentTabId, true);
          } else {
            // 先発の古い応答が後発の変更結果や進行中変更を上書き・再配信するのを防止
            const latestStored = await readStoredReorganizeState();
            const effectiveRaw = latestStored.hasStored
              ? Object.assign({}, confirmedRawData, { allow_reorganize: latestStored.value })
              : confirmedRawData;
            res.data = enrichBindingData(effectiveRaw, currentTabId, true);
          }
        } else if (!res.reachable) {
          if (isLatestMutation) {
            bridgeReorganizeSynced = false;
          }
          const offlineAllow = typeof explicitAllowReorg === 'boolean'
            ? explicitAllowReorg
            : (prevStored.hasStored ? prevStored.value : false);
          res.data = Object.assign({}, rawData || {}, { allow_reorganize: offlineAllow, stored: typeof explicitAllowReorg === 'boolean' });
        } else {
          if (isLatestMutation) {
            await restoreStoredReorganizeState(prevStored);
          }
          res.data = enrichBindingData(rawData, currentTabId, false);
        }
        sendResponse(res);
      })
      .catch((err) => {
        if (myMutationSeq === reorganizeMutationSeq) {
          bridgeReorganizeSynced = false;
        }
        sendResponse({
          reachable: false,
          connected: false,
          status: 0,
          data: typeof explicitAllowReorg === 'boolean'
            ? { allow_reorganize: explicitAllowReorg, stored: true }
            : {},
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_SET_HANDOFF_OPEN_NEW_TAB') {
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const openNewTabVal = typeof message.patch_handoff_open_new_tab === 'boolean'
      ? message.patch_handoff_open_new_tab
      : (typeof message.open_new_tab === 'boolean' ? message.open_new_tab : true);
    const body = { patch_handoff_open_new_tab: openNewTabVal };
    if (currentTabId) {
      body.tab_id = currentTabId;
    }
    bridgeRequest('/api/handoff/max_tabs', 'POST', body)
      .then((res) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        if (res.connected && rawData) {
          broadcastBindingUpdated(rawData);
        }
        res.data = enrichBindingData(rawData, currentTabId, res.connected);
        sendResponse(res);
      })
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_SET_HANDOFF_MAX_TABS') {
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const body = { patch_handoff_max_tabs: message.patch_handoff_max_tabs };
    if (currentTabId) {
      body.tab_id = currentTabId;
    }
    bridgeRequest('/api/handoff/max_tabs', 'POST', body)
      .then((res) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        if (res.connected && rawData) {
          broadcastBindingUpdated(rawData);
        }
        res.data = enrichBindingData(rawData, currentTabId, res.connected);
        sendResponse(res);
      })
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }

if (message.type === 'AISKEL_GET_PROMPT') {
    const rawPattern = message.payload && typeof message.payload.pattern === 'string' ? message.payload.pattern : message.pattern;
    const pattern = typeof rawPattern === 'string' && rawPattern.trim() ? rawPattern.trim() : 'default';
    const rawMode = (message.payload && (message.payload.mode || message.payload.app_mode)) || message.mode || message.app_mode;
    const explicitMode = normalizeAppModeValue(rawMode);
    if (rawMode !== undefined && rawMode !== null && String(rawMode).trim() && !explicitMode) {
      sendResponse({
        reachable: true,
        connected: false,
        status: 400,
        data: { ok: false, message: '未対応の動作モードです: ' + String(rawMode) },
        error: '未対応の動作モードです: ' + String(rawMode),
      });
      return false;
    }
    const queryOpts = extractOrganizeQueryOptions(message);
    syncDirtyAppModeBeforePrompt(explicitMode)
      .then(({ effectiveMode }) => {
        let promptUrl = '/api/prompt?pattern=' + encodeURIComponent(pattern);
        if (effectiveMode) {
          promptUrl += '&mode=' + encodeURIComponent(effectiveMode);
        }
        for (const key of ['allow_reorganize', 'allow_split', 'allow_rename', 'allow_move']) {
          if (typeof queryOpts[key] === 'boolean') {
            promptUrl += '&' + key + '=' + encodeURIComponent(String(queryOpts[key]));
          }
        }
        return bridgeRequest(promptUrl, 'GET');
      })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_SUMMARY_PROMPT' || message.type === 'AISKEL_GET_MODE_PROMPT' || message.type === 'AISKEL_GET_SLIDE_PROMPT') {
    const apiPath = message.type === 'AISKEL_GET_SLIDE_PROMPT'
      ? '/api/slide/prompt'
      : (message.type === 'AISKEL_GET_MODE_PROMPT' ? '/api/mode/prompt' : '/api/summary_prompt');
    const body = buildForwardPayload(message, sender);
    const rawPattern = typeof body.pattern === 'string' && body.pattern.trim()
      ? body.pattern.trim()
      : (typeof message.pattern === 'string' && message.pattern.trim() ? message.pattern.trim() : 'default');
    body.pattern = rawPattern;
    if (body.two_stage === undefined && message.two_stage !== undefined) {
      body.two_stage = message.two_stage;
    }
    const rawMode = message.type === 'AISKEL_GET_SLIDE_PROMPT'
      ? 'slide'
      : (body.mode !== undefined
        ? body.mode
        : (body.app_mode !== undefined ? body.app_mode : (message.mode !== undefined ? message.mode : message.app_mode)));
    const explicitMode = normalizeAppModeValue(rawMode);
    if (rawMode !== undefined && rawMode !== null && String(rawMode).trim() && !explicitMode) {
      sendResponse({
        reachable: true,
        connected: false,
        status: 400,
        data: { ok: false, message: '未対応の動作モードです: ' + String(rawMode) },
        error: '未対応の動作モードです: ' + String(rawMode),
      });
      return false;
    }
    delete body.app_mode;
    if (explicitMode) {
      body.mode = explicitMode;
    }
    (message.type === 'AISKEL_GET_SLIDE_PROMPT'
      ? Promise.resolve({ effectiveMode: 'slide' })
      : syncDirtyAppModeBeforePrompt(explicitMode))
      .then(({ effectiveMode }) => {
        if (effectiveMode && !body.mode) {
          body.mode = effectiveMode;
        }
        return bridgeRequest(apiPath, 'POST', body);
      })
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_BLOAT_TARGETS') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/bloat/targets', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_SPLIT_PROMPT') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/split/prompt', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_ORGANIZE_TARGETS') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/organize/targets', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_ORGANIZE_PROMPT') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/organize/prompt', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_ORGANIZE_FILES') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/organize/files', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_ORGANIZE_FILE_PROMPT') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/organize/file/prompt', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_AUTO_ORGANIZE_PROMPT') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/auto_organize/prompt', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_CONFIG_PROMPT') {
    const body = buildForwardPayload(message, sender);
    bridgeRequest('/api/config/prompt', 'POST', body)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_INSERT_SUMMARY_PROMPT') {
    if (message.tabId == null) {
      sendResponse({ ok: false, error: '対象タブを指定してください' });
      return false;
    }
    const tabMsg = { type: 'AISKEL_INSERT_SUMMARY_PROMPT' };
    if (message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
      applyOrganizeOptionsFromSource(tabMsg, message.payload, { isOrganizeContext: true });
      if (typeof message.payload.pattern === 'string' && message.payload.pattern.trim()) {
        tabMsg.pattern = message.payload.pattern.trim();
      }
      if (message.payload.two_stage !== undefined) {
        tabMsg.two_stage = message.payload.two_stage;
      }
      const payloadMode = normalizeAppModeValue(message.payload.mode || message.payload.app_mode);
      if (payloadMode) {
        tabMsg.mode = payloadMode;
      }
      if (typeof message.payload.auto_run === 'boolean') {
        tabMsg.auto_run = message.payload.auto_run;
      } else if (typeof message.payload.autoRun === 'boolean') {
        tabMsg.auto_run = message.payload.autoRun;
      }
    }
    applyOrganizeOptionsFromSource(tabMsg, message, { isOrganizeContext: true });
    if (tabMsg.pattern === undefined && typeof message.pattern === 'string' && message.pattern.trim()) {
      tabMsg.pattern = message.pattern.trim();
    }
    if (tabMsg.two_stage === undefined && message.two_stage !== undefined) {
      tabMsg.two_stage = message.two_stage;
    }
    if (tabMsg.mode === undefined) {
      const topMode = normalizeAppModeValue(message.mode || message.app_mode);
      if (topMode) {
        tabMsg.mode = topMode;
      }
    }
    if (tabMsg.auto_run === undefined) {
      if (typeof message.auto_run === 'boolean') {
        tabMsg.auto_run = message.auto_run;
      } else if (typeof message.autoRun === 'boolean') {
        tabMsg.auto_run = message.autoRun;
      }
    }
    try {
      chrome.tabs.sendMessage(message.tabId, tabMsg, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + chrome.runtime.lastError.message + ')',
          });
          return;
        }
        sendResponse(resp && typeof resp === 'object' ? resp : { ok: true });
      });
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return true;
  }
  if (message.type === 'AISKEL_START_AUTO_ORGANIZE' || message.type === 'AISKEL_INSERT_AUTO_ORGANIZE_PROMPT') {
    if (message.tabId == null) {
      sendResponse({ ok: false, error: '対象タブを指定してください' });
      return false;
    }
    const tabMsg = buildForwardPayload(message, sender);
    tabMsg.type = message.type;
    if (tabMsg.auto_run === undefined) {
      if (tabMsg.autoRun !== undefined) {
        tabMsg.auto_run = tabMsg.autoRun;
      } else if (message.auto_run !== undefined) {
        tabMsg.auto_run = message.auto_run;
      } else if (message.autoRun !== undefined) {
        tabMsg.auto_run = message.autoRun;
      }
    }
    delete tabMsg.autoRun;
    if (tabMsg.replaceExisting === undefined && message.replaceExisting !== undefined) {
      tabMsg.replaceExisting = message.replaceExisting;
    }
    if (tabMsg.selected_dirs === undefined && Array.isArray(message.selectedDirs)) {
      tabMsg.selected_dirs = message.selectedDirs;
    }
    try {
      chrome.tabs.sendMessage(message.tabId, tabMsg, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + chrome.runtime.lastError.message + ')',
          });
          return;
        }
        sendResponse(resp && typeof resp === 'object' ? resp : { ok: true });
      });
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return true;
  }
  if (message.type === 'AISKEL_START_CONFIG_INFER') {
    if (message.tabId == null) {
      sendResponse({ ok: false, error: '対象タブを指定してください' });
      return false;
    }
    try {
      chrome.tabs.sendMessage(message.tabId, { type: 'AISKEL_START_CONFIG_INFER' }, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + chrome.runtime.lastError.message + ')',
          });
          return;
        }
        sendResponse(resp && typeof resp === 'object' ? resp : { ok: true });
      });
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return true;
  }
  if (message.type === 'AISKEL_REVERIFY_RESPONSE') {
    if (message.tabId == null) {
      sendResponse({ ok: false, error: '対象タブを指定してください' });
      return false;
    }
    try {
      const forwardMsg = { type: 'AISKEL_REVERIFY_RESPONSE' };
      for (const key of ['continueTasks', 'resumeTasks', 'forceTaskResume', 'force', 'newChatUrl']) {
        if (message[key] !== undefined) {
          forwardMsg[key] = message[key];
        }
      }
      chrome.tabs.sendMessage(message.tabId, forwardMsg, (resp) => {
        if (chrome.runtime.lastError) {
          sendResponse({
            ok: false,
            error: '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + chrome.runtime.lastError.message + ')',
          });
          return;
        }
        sendResponse(resp && typeof resp === 'object' ? resp : { ok: false, error: '応答を取得できませんでした' });
      });
    } catch (err) {
      sendResponse({ ok: false, error: String(err) });
    }
    return true;
  }

if (message.type === 'AISKEL_GET_AUTO_VERSION') {
    const syncSeq = autoVersionMutationSeq;
    bridgeRequest('/api/auto_version', 'GET')
      .then(async (res) => {
        await syncAutoVersionFromBridgeBinding(res, syncSeq);
        if (!res.reachable || !res.connected) {
          const storedAv = await readStoredAutoVersionState();
          res.data = applyAutoVersionFieldsToData(res.data, storedAv.enabled, storedAv.version_file_path, res.data);
          if (storedAv.hasStored) {
            res.data.stored_auto_version = {
              hasStored: true,
              enabled: storedAv.enabled,
              version_file_path: storedAv.version_file_path,
            };
          }
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        bridgeAutoVersionSynced = false;
        const storedAv = await readStoredAutoVersionState();
        const fallbackData = applyAutoVersionFieldsToData({ ok: false }, storedAv.enabled, storedAv.version_file_path, {});
        if (storedAv.hasStored) {
          fallbackData.stored_auto_version = {
            hasStored: true,
            enabled: storedAv.enabled,
            version_file_path: storedAv.version_file_path,
          };
        }
        sendResponse({ reachable: false, connected: false, status: 0, data: fallbackData, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_SET_AUTO_VERSION') {
    const rawEnabled = message.auto_version_enabled !== undefined
      ? message.auto_version_enabled
      : (message.enabled !== undefined
        ? message.enabled
        : (message.payload && (message.payload.auto_version_enabled !== undefined ? message.payload.auto_version_enabled : message.payload.enabled)));
    const rawPath = message.version_file_path !== undefined
      ? message.version_file_path
      : (message.payload && message.payload.version_file_path);

    if (rawEnabled !== undefined && typeof rawEnabled !== 'boolean') {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'auto_version_enabled を真偽値で指定してください' },
        error: 'auto_version_enabled を真偽値で指定してください',
      });
      return false;
    }
    if (rawPath !== undefined && typeof rawPath !== 'string') {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'version_file_path を文字列で指定してください' },
        error: 'version_file_path を文字列で指定してください',
      });
      return false;
    }
    if (rawEnabled === undefined && rawPath === undefined) {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'auto_version_enabled または version_file_path を指定してください' },
        error: 'auto_version_enabled または version_file_path を指定してください',
      });
      return false;
    }

    const myMutationSeq = ++autoVersionMutationSeq;
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const callerPrev = message.prev_stored && typeof message.prev_stored === 'object'
      ? {
          hasStored: Boolean(message.prev_stored.hasStored),
          enabled: Boolean(message.prev_stored.enabled),
          version_file_path: normalizeAutoVersionPathValue(message.prev_stored.version_file_path)
            || String(DEFAULT_VERSION_FILE_PATH || '.aiskel/version.txt'),
          dirty: Boolean(message.prev_stored.dirty),
        }
      : null;

    (callerPrev ? Promise.resolve(callerPrev) : readStoredAutoVersionState())
      .then(async (prevStored) => {
        const nextEnabled = typeof rawEnabled === 'boolean' ? rawEnabled : Boolean(prevStored.enabled);
        const nextPath = typeof rawPath === 'string'
          ? normalizeAutoVersionPathValue(rawPath)
          : prevStored.version_file_path;
        if (myMutationSeq === autoVersionMutationSeq) {
          await writeStoredAutoVersionState(nextEnabled, nextPath || prevStored.version_file_path, true);
        }
        const body = {};
        if (typeof rawEnabled === 'boolean') {
          body.auto_version_enabled = rawEnabled;
        }
        if (typeof rawPath === 'string') {
          body.version_file_path = nextPath;
        }
        if (currentTabId) {
          body.tab_id = currentTabId;
        }
        return { prevStored, nextEnabled, nextPath, body };
      })
      .then(({ prevStored, nextEnabled, nextPath, body }) =>
        bridgeRequest('/api/auto_version', 'POST', body).then((res) => ({ res, prevStored, nextEnabled, nextPath }))
      )
      .then(async ({ res, prevStored, nextEnabled, nextPath }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === autoVersionMutationSeq;
        if (res.connected && rawData) {
          const nested = rawData.auto_version && typeof rawData.auto_version === 'object' ? rawData.auto_version : {};
          const confirmedEnabled = typeof nested.enabled === 'boolean'
            ? nested.enabled
            : (typeof rawData.auto_version_enabled === 'boolean' ? rawData.auto_version_enabled : nextEnabled);
          const confirmedPath = normalizeAutoVersionPathValue(nested.version_file_path || rawData.version_file_path)
            || nextPath
            || prevStored.version_file_path;
          const confirmedRaw = applyAutoVersionFieldsToData(rawData, confirmedEnabled, confirmedPath, rawData);
          if (isLatestMutation) {
            await writeStoredAutoVersionState(confirmedEnabled, confirmedPath, false);
            bridgeAutoVersionSynced = true;
            broadcastBindingUpdated(confirmedRaw);
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              data: enrichBindingData(confirmedRaw, currentTabId, true),
              error: '',
            });
          } else {
            const latestStored = await readStoredAutoVersionState();
            const effectiveRaw = latestStored.hasStored
              ? applyAutoVersionFieldsToData(confirmedRaw, latestStored.enabled, latestStored.version_file_path, confirmedRaw)
              : confirmedRaw;
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              data: enrichBindingData(effectiveRaw, currentTabId, true),
              error: '',
            });
          }
          return;
        }
        if (!res.reachable) {
          if (isLatestMutation) {
            bridgeAutoVersionSynced = false;
          }
          sendResponse({
            ok: false,
            reachable: false,
            connected: false,
            status: 0,
            data: Object.assign(
              applyAutoVersionFieldsToData(rawData, nextEnabled, nextPath || prevStored.version_file_path, {}),
              { stored: true }
            ),
            error: res.error || '',
          });
          return;
        }
        if (isLatestMutation) {
          await restoreStoredAutoVersionState(prevStored);
        }
        sendResponse({
          ok: false,
          reachable: true,
          connected: false,
          status: res.status || 400,
          data: enrichBindingData(rawData, currentTabId, false),
          error: res.error || '自動バージョン設定の更新に失敗しました',
        });
      })
      .catch((err) => {
        if (myMutationSeq === autoVersionMutationSeq) {
          bridgeAutoVersionSynced = false;
        }
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          data: { stored: true },
          error: String(err),
        });
      });
    return true;
  }

  if (message.type === 'AISKEL_GET_LATEST_INTENT') {
    let settled = false;
    const reply = (payload) => {
      if (settled) return;
      settled = true;
      sendResponse(payload);
    };
    const shouldRefresh = message.refresh !== false;
    if (!shouldRefresh) {
      readStoredLatestIntentState()
        .then((stored) => {
          const current = getLatestIntentState();
          const state = current.has_latest_intent ? current : stored;
          reply({
            ok: true,
            reachable: true,
            connected: true,
            status: 200,
            has_latest_intent: state.has_latest_intent,
            latest_intent: state.latest_intent,
            data: {
              has_latest_intent: state.has_latest_intent,
              latest_intent: state.latest_intent,
            },
            error: '',
          });
        })
        .catch((err) => {
          reply({
            ok: false,
            reachable: false,
            connected: false,
            status: 0,
            has_latest_intent: false,
            latest_intent: null,
            data: { has_latest_intent: false, latest_intent: null },
            error: String(err),
          });
        });
      return true;
    }
    fetchLatestIntentFromBridge({ skipAutoOpen: true })
      .then(({ res, state }) => {
        const connected = Boolean(res && res.connected);
        const reachable = Boolean(res && res.reachable);
        reply({
          ok: connected,
          reachable,
          connected,
          status: (res && res.status) || 0,
          has_latest_intent: state.has_latest_intent,
          latest_intent: state.latest_intent,
          data: Object.assign({}, (res && res.data) || {}, {
            has_latest_intent: state.has_latest_intent,
            latest_intent: state.latest_intent,
            stored: !connected && state.has_latest_intent,
          }),
          error: connected ? '' : ((res && res.error) || 'ローカルブリッジへ接続できませんでした'),
        });
      })
      .catch(async (err) => {
        const stored = await readStoredLatestIntentState();
        reply({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          has_latest_intent: stored.has_latest_intent,
          latest_intent: stored.latest_intent,
          data: {
            has_latest_intent: stored.has_latest_intent,
            latest_intent: stored.latest_intent,
            stored: stored.has_latest_intent,
          },
          error: String(err),
        });
      });
    return true;
  }
  if (
    message.type === 'AISKEL_SHOW_INTENT_POPUP' ||
    message.type === 'AISKEL_TOGGLE_INTENT_POPUP' ||
    message.type === 'AISKEL_HIDE_INTENT_POPUP'
  ) {
    let settled = false;
    const reply = (payload) => {
      if (settled) return;
      settled = true;
      sendResponse(payload);
    };
    const explicitTabId = message.tabId != null
      ? message.tabId
      : (typeof message.tab_id === 'string' && message.tab_id.trim()
        ? message.tab_id.trim()
        : (sender && sender.tab && sender.tab.id != null ? sender.tab.id : null));
    const rawExplicitSummary = message.intent_summary ||
      message.latest_intent ||
      message.summary ||
      (message.payload && (message.payload.intent_summary || message.payload.latest_intent || message.payload.summary)) ||
      null;
    const explicitSummary = normalizeLatestIntentSummary(rawExplicitSummary);
    const popupOpts = Object.assign(
      {},
      (message.options && typeof message.options === 'object' ? message.options : {}),
      {
        backdropDismiss: message.backdrop_dismiss !== undefined
          ? message.backdrop_dismiss !== false
          : (message.backdropDismiss !== false),
        forceOpen: true,
      }
    );

    (async () => {
      if (message.type === 'AISKEL_HIDE_INTENT_POPUP') {
        const target = await resolveIntentTargetTab(explicitTabId, explicitSummary || getLatestIntentState().latest_intent);
        if (!target.ok) {
          reply({ ok: false, closed: false, is_open: false, error: target.error });
          return;
        }
        const tabRes = await sendMessageToTabSafe(target.numericTabId, { type: 'AISKEL_HIDE_INTENT_POPUP' });
        reply({
          ok: Boolean(tabRes && tabRes.ok),
          closed: Boolean(tabRes && tabRes.closed),
          is_open: Boolean(tabRes && tabRes.is_open),
          tab_id: target.tabId,
          error: (tabRes && tabRes.error) || '',
        });
        return;
      }

      let summary = explicitSummary;
      if (summary) {
        bridgeLatestIntentState = {
          has_latest_intent: true,
          latest_intent: summary,
          updated_at: summary.updated_at || Date.now(),
        };
        bridgeLatestIntentHydrated = true;
        await writeStoredLatestIntentState(bridgeLatestIntentState);
      } else {
        if (message.refresh === true || !getLatestIntentState().has_latest_intent) {
          await fetchLatestIntentFromBridge({ skipAutoOpen: true }).catch(() => null);
        }
        const state = getLatestIntentState();
        summary = state.latest_intent;
        if (!summary) {
          const stored = await readStoredLatestIntentState();
          summary = stored.latest_intent;
        }
      }

      if (message.type === 'AISKEL_SHOW_INTENT_POPUP' && !summary) {
        reply({
          ok: false,
          shown: false,
          is_open: false,
          has_latest_intent: false,
          latest_intent: null,
          error: '表示できるAIの実行内容がまだありません',
        });
        return;
      }

      const target = await resolveIntentTargetTab(explicitTabId, summary);
      if (!target.ok) {
        reply({
          ok: false,
          shown: false,
          is_open: false,
          has_latest_intent: Boolean(summary),
          latest_intent: summary,
          error: target.error,
        });
        return;
      }

      const tabRes = await sendMessageToTabSafe(target.numericTabId, {
        type: message.type,
        intent_summary: summary,
        latest_intent: summary,
        options: popupOpts,
      });
      if (!tabRes || !tabRes.ok) {
        reply({
          ok: false,
          shown: false,
          is_open: Boolean(tabRes && tabRes.is_open),
          has_latest_intent: Boolean(summary),
          latest_intent: summary,
          tab_id: target.tabId,
          error: (tabRes && tabRes.error) || '対象タブへ表示指示を送信できませんでした',
        });
        return;
      }
      reply({
        ok: true,
        shown: Boolean(tabRes.shown !== false),
        is_open: Boolean(tabRes.is_open),
        has_latest_intent: Boolean(summary),
        latest_intent: summary,
        tab_id: target.tabId,
        data: tabRes,
        error: '',
      });
    })().catch((err) => {
      reply({
        ok: false,
        shown: false,
        is_open: false,
        error: String(err),
      });
    });
    return true;
  }

  if (message.type === 'AISKEL_GET_CONFIG') {
    bridgeRequest('/api/config', 'GET')
      .then((res) => {
        sendResponse({
          ok: Boolean(res.connected),
          reachable: Boolean(res.reachable),
          connected: Boolean(res.connected),
          status: res.status || 0,
          data: res.data || {},
          error: res.error || '',
        });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          data: {},
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_SAVE_CONFIG') {
    const rawPayload = message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)
      ? message.payload
      : null;
    const rawReplace = message.replace !== undefined
      ? message.replace
      : (rawPayload && rawPayload.replace !== undefined ? rawPayload.replace : false);
    if (typeof rawReplace !== 'boolean') {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'replace は真偽値で指定してください' },
        error: 'replace は真偽値で指定してください',
      });
      return false;
    }
    let rawConfig;
    if (message.config !== undefined) {
      rawConfig = message.config;
    } else if (rawPayload && rawPayload.config !== undefined) {
      rawConfig = rawPayload.config;
    } else if (rawPayload) {
      // フラットpayload利用時に制御用replaceキーがconfig.jsonへ混入するのを防ぐ
      rawConfig = Object.assign({}, rawPayload);
      delete rawConfig.replace;
    }
    if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'config はJSONオブジェクトで指定してください' },
        error: 'config はJSONオブジェクトで指定してください',
      });
      return false;
    }
    bridgeRequest('/api/config', 'POST', { config: rawConfig, replace: rawReplace })
      .then((res) => {
        sendResponse({
          ok: Boolean(res.connected),
          reachable: Boolean(res.reachable),
          connected: Boolean(res.connected),
          status: res.status || 0,
          data: res.data || {},
          error: res.error || '',
        });
      })
      .catch((err) => {
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          data: {},
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_BIND_TAB') {
    const isAutoBind = Boolean(message.auto_bind);
    resolveTargetTab(message, sender, async (tab) => {
      if (!tab || tab.id == null) {
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: '対象タブを特定できませんでした' });
        return;
      }
      const tabIdStr = formatTabId(tab.id);
      if (isAutoBind && (tab.active === false || suppressedAutoBindTabIds.has(tabIdStr))) {
        const syncSeq = reorganizeMutationSeq;
        bridgeRequest('/api/binding', 'GET')
          .then(async (res) => {
            if (!res.reachable) {
              suppressedAutoBindTabIds.clear();
            }
            await syncReorganizeFromBridgeBinding(res, syncSeq);
            syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
            if (res.connected && res.data && res.data.has_pending_paste && typeof drainPendingBridgePastes === 'function') {
              drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || '');
            }
            res.data = enrichBindingData(res.data, tabIdStr, res.connected);
            if (res.connected) {
              res.data.is_tab_active = Boolean(tab.active);
              res.data.auto_bind_suppressed = suppressedAutoBindTabIds.has(tabIdStr);
            }
            sendResponse(res);
          })
          .catch((err) => {
            suppressedAutoBindTabIds.clear();
            bridgeReorganizeSynced = false;
            sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
          });
        return;
      }
      const bindPayload = {
        tab_id: tabIdStr,
        tab_title: tab.title || message.tab_title || '',
        tab_url: tab.url || message.tab_url || '',
      };
      if (isAutoBind) {
        bindPayload.only_if_unbound = true;
      }
      const syncSeq = reorganizeMutationSeq;
      const modeSyncSeq = appModeMutationSeq;
      const storedReorg = await readStoredReorganizeState();
      const storedMode = await readStoredAppModeState();
      const optHolder = {};
      if (message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
        applyOrganizeOptionsFromSource(optHolder, message.payload, { isOrganizeContext: true });
      }
      applyOrganizeOptionsFromSource(optHolder, message, { isOrganizeContext: true });
      if (optHolder.organize_options !== undefined) {
        bindPayload.organize_options = optHolder.organize_options;
      }
      for (const key of ['allow_split', 'allow_rename', 'allow_move']) {
        if (optHolder[key] !== undefined) {
          bindPayload[key] = optHolder[key];
        }
      }
      const explicitAllowReorg = typeof message.allow_reorganize === 'boolean'
        ? message.allow_reorganize
        : (message.payload && typeof message.payload.allow_reorganize === 'boolean'
          ? message.payload.allow_reorganize
          : (typeof optHolder.allow_reorganize === 'boolean'
            ? optHolder.allow_reorganize
            : (typeof optHolder.allow_rename === 'boolean' && typeof optHolder.allow_move === 'boolean'
              ? Boolean(optHolder.allow_rename || optHolder.allow_move)
              : undefined)));
      const rawExplicitMode = message.current_mode || message.mode || message.app_mode
        || (message.payload && (message.payload.current_mode || message.payload.mode || message.payload.app_mode));
      const explicitMode = normalizeAppModeValue(rawExplicitMode);
      let myMutationSeq = null;
      let myModeMutationSeq = null;
      if (typeof explicitAllowReorg === 'boolean') {
        bindPayload.allow_reorganize = explicitAllowReorg;
        myMutationSeq = ++reorganizeMutationSeq;
        await writeStoredReorganizeState(explicitAllowReorg, true);
      } else if (syncSeq === reorganizeMutationSeq && storedReorg.hasStored && (storedReorg.dirty || (!bridgeReorganizeSynced && storedReorg.value === true))) {
        bindPayload.allow_reorganize = storedReorg.value;
      }
      if (explicitMode) {
        bindPayload.current_mode = explicitMode;
        myModeMutationSeq = ++appModeMutationSeq;
        await writeStoredAppModeState(explicitMode, true);
      } else if (modeSyncSeq === appModeMutationSeq && storedMode.hasStored && storedMode.dirty) {
        bindPayload.current_mode = storedMode.value;
      }
      const expectedSeq = myMutationSeq !== null ? myMutationSeq : syncSeq;
      const expectedModeSeq = myModeMutationSeq !== null ? myModeMutationSeq : modeSyncSeq;
      bridgeRequest('/api/bind', 'POST', bindPayload)
        .then(async (res) => {
          if (!res.reachable) {
            suppressedAutoBindTabIds.clear();
            if (expectedSeq === reorganizeMutationSeq) {
              bridgeReorganizeSynced = false;
            }
            if (expectedModeSeq === appModeMutationSeq) {
              bridgeAppModeSynced = false;
            }
          }
          syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
          // 自動紐づけ通信中に明示解除が割り込んだ場合は即座にロールバックして再紐づけを防止
          if (isAutoBind && res.connected && res.data && res.data.bound && res.data.tab_id === tabIdStr && suppressedAutoBindTabIds.has(tabIdStr)) {
            return bridgeRequest('/api/unbind', 'POST', { tab_id: tabIdStr })
              .then((unbindRes) => {
                if (unbindRes.connected && unbindRes.data) {
                  broadcastBindingUpdated(unbindRes.data, !unbindRes.data.bound ? { explicit_unbind: true } : null);
                }
                const baseData = unbindRes.connected && unbindRes.data ? unbindRes.data : { ok: true, bound: false };
                const enriched = enrichBindingData(baseData, tabIdStr, Boolean(unbindRes.connected));
                enriched.is_tab_active = Boolean(tab.active);
                enriched.auto_bind_suppressed = true;
                unbindRes.data = enriched;
                sendResponse(unbindRes);
              })
              .catch(() => {
                res.data = enrichBindingData({ ok: true, bound: false }, tabIdStr, false);
                res.data.is_tab_active = Boolean(tab.active);
                res.data.auto_bind_suppressed = true;
                sendResponse(res);
              });
          }
          if (!isAutoBind && res.connected) {
            suppressedAutoBindTabIds.clear();
          }
          if (res.connected && res.data) {
            const appliedByBind = (typeof bindPayload.allow_reorganize === 'boolean' || bindPayload.organize_options !== undefined) && (!isAutoBind || (res.data.bound && res.data.tab_id === tabIdStr));
            if (appliedByBind) {
              const confirmedAllow = typeof res.data.allow_reorganize === 'boolean'
                ? res.data.allow_reorganize
                : bindPayload.allow_reorganize;
              if (expectedSeq === reorganizeMutationSeq) {
                await writeStoredReorganizeState(confirmedAllow, false);
                bridgeReorganizeSynced = true;
              } else {
                const latestStored = await readStoredReorganizeState();
                if (latestStored.hasStored) {
                  res.data = Object.assign({}, res.data, { allow_reorganize: latestStored.value });
                }
              }
            } else {
              await syncReorganizeFromBridgeBinding(res, expectedSeq);
            }
            const appliedModeByBind = Boolean(bindPayload.current_mode) && (!isAutoBind || (res.data.bound && res.data.tab_id === tabIdStr));
            if (appliedModeByBind) {
              const confirmedMode = normalizeAppModeValue(res.data.current_mode || res.data.mode) || bindPayload.current_mode;
              if (expectedModeSeq === appModeMutationSeq) {
                await writeStoredAppModeState(confirmedMode, false);
                bridgeAppModeSynced = true;
              } else {
                const latestModeStored = await readStoredAppModeState();
                if (latestModeStored.hasStored) {
                  res.data = applyModeFieldsToData(res.data, latestModeStored.value);
                }
              }
            } else {
              await syncAppModeFromBridgeBinding(res, expectedModeSeq);
            }
          }
          const rawBindingData = res.data;
          if (res.connected && rawBindingData && rawBindingData.has_pending_paste && typeof drainPendingBridgePastes === 'function') {
            drainPendingBridgePastes(rawBindingData.pending_paste_tab_id || rawBindingData.tab_id || '');
          }
          res.data = enrichBindingData(rawBindingData, tabIdStr, res.connected);
          if (res.connected) {
            res.data.is_tab_active = Boolean(tab.active);
            res.data.auto_bind_suppressed = suppressedAutoBindTabIds.has(tabIdStr);
            if (!isAutoBind) {
              broadcastBindingUpdated(rawBindingData, { auto_bind_suppressed: false });
            } else if (res.data.is_current_tab_bound) {
              broadcastBindingUpdated(rawBindingData);
            }
          }
          sendResponse(res);
        })
        .catch((err) => {
          suppressedAutoBindTabIds.clear();
          if (expectedSeq === reorganizeMutationSeq) {
            bridgeReorganizeSynced = false;
          }
          if (expectedModeSeq === appModeMutationSeq) {
            bridgeAppModeSynced = false;
          }
          sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
        });
    });
    return true;
  }
  if (message.type === 'AISKEL_UNBIND_TAB') {
    const currentTabId = message.tabId != null ? formatTabId(message.tabId) : (getSenderTabId(sender) || '');
    const isExplicit = message.explicit !== false;
    const performUnbind = () => {
      const body = message.force ? {} : (currentTabId ? { tab_id: currentTabId } : {});
      bridgeRequest('/api/unbind', 'POST', body)
        .then((res) => {
          syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
          const didUnbind = Boolean(res.connected && res.data && !res.data.bound);
          if (!res.reachable) {
            suppressedAutoBindTabIds.clear();
          } else if (res.connected && res.data) {
            // 別タブ紐づけ維持で解除不成立だった場合に実監視中タブを抑止汚染しないよう未紐づけ時のみ明示解除通知
            if (res.data.bound && res.data.tab_id) {
              suppressedAutoBindTabIds.delete(res.data.tab_id);
            }
            broadcastBindingUpdated(res.data, isExplicit && didUnbind ? { explicit_unbind: true } : null);
          }
          res.data = enrichBindingData(res.data, currentTabId, res.connected);
          if (res.connected && isExplicit && didUnbind) {
            res.data.auto_bind_suppressed = true;
          }
          sendResponse(res);
        })
        .catch((err) => {
          suppressedAutoBindTabIds.clear();
          sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
        });
    };
    if (isExplicit) {
      if (currentTabId) {
        suppressedAutoBindTabIds.add(currentTabId);
      }
      // 明示解除時に他ウィンドウ等の表示中タブが直後に自動再紐づけされるのを防止
      try {
        chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
          if (!chrome.runtime.lastError && Array.isArray(tabs)) {
            for (const t of tabs) {
              if (t.id != null) {
                suppressedAutoBindTabIds.add(formatTabId(t.id));
              }
            }
          }
          performUnbind();
        });
      } catch (_e) {
        performUnbind();
      }
    } else {
      performUnbind();
    }
    return true;
  }
  if (message.type === 'AISKEL_LIST_TABS') {
    chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
      const safeTabs = Array.isArray(tabs) ? tabs : [];
      const syncSeq = reorganizeMutationSeq;
      const modeSyncSeq = appModeMutationSeq;
      const avSyncSeq = autoVersionMutationSeq;
      bridgeRequest('/api/binding', 'GET')
        .then(async (res) => {
          await syncReorganizeFromBridgeBinding(res, syncSeq);
          await syncAppModeFromBridgeBinding(res, modeSyncSeq);
          const connected = Boolean(res.connected);
          if (connected && res.data && !hasBridgeAutoVersionPayload(res.data)) {
            const avRes = await bridgeRequest('/api/auto_version', 'GET').catch(() => null);
            if (avRes && avRes.connected && avRes.data) {
              await syncAutoVersionFromBridgeBinding(avRes, avSyncSeq);
              const avObj = avRes.data.auto_version && typeof avRes.data.auto_version === 'object'
                ? avRes.data.auto_version
                : avRes.data;
              res.data = applyAutoVersionFieldsToData(
                res.data,
                avObj.enabled,
                avObj.version_file_path,
                avObj
              );
            }
          } else {
            await syncAutoVersionFromBridgeBinding(res, avSyncSeq);
          }
          await syncBridgeExecutionState(res.reachable, connected ? res.data : null, { skipAutoOpen: true });
          const execution = getMergedExecutionState();
          const binding = connected ? Object.assign({}, res.data || {}, { execution }) : {};
          const storedReorg = await readStoredReorganizeState();
          const storedMode = await readStoredAppModeState();
          const storedAv = await readStoredAutoVersionState();
          const activeMode = connected
            ? (normalizeAppModeValue(binding.current_mode || binding.mode) || (storedMode.hasStored ? storedMode.value : DEFAULT_APP_MODE))
            : (storedMode.hasStored ? storedMode.value : undefined);
          const modeStatus = activeMode
            ? {
                current_mode: activeMode,
                mode: activeMode,
                mode_label: (connected && typeof binding.mode_label === 'string' && binding.mode_label.trim())
                  ? binding.mode_label.trim()
                  : ((APP_MODE_LABELS && APP_MODE_LABELS[activeMode]) || activeMode),
                supported_modes: Array.isArray(binding.supported_modes) && binding.supported_modes.length
                  ? binding.supported_modes.slice()
                  : SUPPORTED_APP_MODES.slice(),
              }
            : undefined;
          const mapped = safeTabs.map((t) => {
            const tabIdStr = t.id != null ? formatTabId(t.id) : '';
            const tabUrl = t.url || '';
            return {
              id: t.id,
              tab_id: tabIdStr,
              title: t.title || getDefaultSiteTitle(tabUrl),
              url: tabUrl,
              active: Boolean(t.active),
              is_bound: Boolean(connected && binding.bound && tabIdStr && binding.tab_id === tabIdStr),
            };
          });
          const autoVersionStatus = connected && binding.auto_version && typeof binding.auto_version === 'object'
            ? binding.auto_version
            : undefined;
          const storedIntent = typeof readStoredLatestIntentState === 'function'
            ? await readStoredLatestIntentState()
            : { has_latest_intent: false, latest_intent: null };
          const liveIntentState = typeof getLatestIntentState === 'function'
            ? getLatestIntentState()
            : storedIntent;
          const effectiveIntentState = connected ? liveIntentState : storedIntent;
          sendResponse({
            reachable: Boolean(res.reachable),
            connected,
            status: res.status || 0,
            error: res.error || '',
            binding,
            mode_status: modeStatus,
            auto_version: autoVersionStatus,
            execution,
            has_latest_intent: Boolean(effectiveIntentState && effectiveIntentState.has_latest_intent),
            latest_intent: effectiveIntentState ? effectiveIntentState.latest_intent : null,
            stored_latest_intent: storedIntent.has_latest_intent ? storedIntent.latest_intent : undefined,
            stored_allow_reorganize: storedReorg.hasStored ? storedReorg.value : undefined,
            stored_app_mode: storedMode.hasStored ? storedMode.value : undefined,
            stored_auto_version: storedAv.hasStored ? {
              hasStored: true,
              enabled: storedAv.enabled,
              version_file_path: storedAv.version_file_path,
            } : undefined,
            tabs: mapped,
          });
        })
        .catch(async (err) => {
          bridgeReorganizeSynced = false;
          bridgeAppModeSynced = false;
          bridgeAutoVersionSynced = false;
          syncBridgeExecutionState(false, null);
          const storedReorg = await readStoredReorganizeState();
          const storedMode = await readStoredAppModeState();
          const storedAv = await readStoredAutoVersionState();
          const storedIntent = typeof readStoredLatestIntentState === 'function'
            ? await readStoredLatestIntentState()
            : { has_latest_intent: false, latest_intent: null };
          const mapped = safeTabs.map((t) => ({
            id: t.id,
            tab_id: t.id != null ? formatTabId(t.id) : '',
            title: t.title || getDefaultSiteTitle(t.url || ''),
            url: t.url || '',
            active: Boolean(t.active),
            is_bound: false,
          }));
          sendResponse({
            reachable: false,
            connected: false,
            status: 0,
            error: String(err),
            binding: {},
            execution: getMergedExecutionState(),
            has_latest_intent: Boolean(storedIntent.has_latest_intent),
            latest_intent: storedIntent.latest_intent,
            stored_latest_intent: storedIntent.has_latest_intent ? storedIntent.latest_intent : undefined,
            stored_allow_reorganize: storedReorg.hasStored ? storedReorg.value : undefined,
            stored_app_mode: storedMode.hasStored ? storedMode.value : undefined,
            stored_auto_version: storedAv.hasStored ? {
              hasStored: true,
              enabled: storedAv.enabled,
              version_file_path: storedAv.version_file_path,
            } : undefined,
            tabs: mapped,
          });
        });
    });
    return true;
  }
  if (message.type === 'AISKEL_FOCUS_TAB' && message.tabId != null) {
    chrome.tabs.update(message.tabId, { active: true }, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        sendResponse({ ok: false });
        return;
      }
      if (tab.windowId != null) {
        chrome.windows.update(tab.windowId, { focused: true }, () => sendResponse({ ok: true }));
      } else {
        sendResponse({ ok: true });
      }
    });
    return true;
  }
  if (message.type === 'AISKEL_OPEN_AISTUDIO' || message.type === 'AISKEL_OPEN_GEMINI') {
    const isGeminiTarget = message.type === 'AISKEL_OPEN_GEMINI' || message.target === 'gemini';
    const targetUrl = isGeminiTarget ? 'https://gemini.google.com/app' : 'https://aistudio.google.com/';
    chrome.tabs.create({ url: targetUrl, active: true }, (tab) => {
      sendResponse({ ok: Boolean(tab && !chrome.runtime.lastError) });
    });
    return true;
  }
  if (message.type === 'AISKEL_OPEN_OPTIONS_PAGE') {
    let settled = false;
    let fallbackOpened = false;
    const finish = (ok, errMsg) => {
      if (settled) return;
      settled = true;
      sendResponse({ ok: Boolean(ok), error: ok ? '' : String(errMsg || '設定画面を開けませんでした') });
    };
    const openFallbackTab = () => {
      // callbackとPromiseの双方で失敗通知された場合の重複タブ作成を防止
      if (settled || fallbackOpened) return;
      fallbackOpened = true;
      try {
        const optionsUrl = chrome.runtime.getURL('options.html');
        const baseProps = { url: optionsUrl, active: true };
        const createInDefault = () => {
          chrome.tabs.create(baseProps, (tab) => {
            const lastErr = chrome.runtime && chrome.runtime.lastError;
            if (lastErr || !tab) {
              finish(false, (lastErr && lastErr.message) || '設定画面タブを開けませんでした');
              return;
            }
            finish(true, '');
          });
        };
        if (sender && sender.tab && sender.tab.windowId != null) {
          chrome.tabs.create(Object.assign({}, baseProps, { windowId: sender.tab.windowId }), (tab) => {
            const lastErr = chrome.runtime && chrome.runtime.lastError;
            if (!lastErr && tab) {
              finish(true, '');
              return;
            }
            createInDefault();
          });
          return;
        }
        createInDefault();
      } catch (err) {
        finish(false, err && err.message ? err.message : String(err));
      }
    };
    try {
      if (chrome.runtime && typeof chrome.runtime.openOptionsPage === 'function') {
        const maybePromise = chrome.runtime.openOptionsPage(() => {
          if (chrome.runtime && chrome.runtime.lastError) {
            openFallbackTab();
            return;
          }
          finish(true, '');
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            () => finish(true, ''),
            () => openFallbackTab()
          );
        }
        return !settled;
      }
    } catch (_e) {}
    openFallbackTab();
    return !settled;
  }
  const openHandoffInNewTab = (data, fallbackNewChatUrl, sender, sendResponse) => {
    const senderUrl = (sender && sender.tab && (sender.tab.url || sender.tab.pendingUrl)) || '';
    const baseUrl = resolveHandoffNewChatUrl(data, fallbackNewChatUrl, senderUrl);
    const targetUrl = appendHandoffHash(baseUrl, data.handoff_id);
    createTabPreservingContext({ url: targetUrl, active: true }, sender && sender.tab ? sender.tab : null, (newTab) => {
      if (!newTab || newTab.id == null) {
        sendResponse({ reachable: true, connected: false, status: 500, data: { ok: false, message: '新しいタブの生成に失敗しました' }, error: '新しいタブの生成に失敗しました' });
        return;
      }
      const newTabIdStr = formatTabId(newTab.id);
      suppressedAutoBindTabIds.delete(newTabIdStr);
      const syncSeq = reorganizeMutationSeq;
      const modeSyncSeq = appModeMutationSeq;
      // 新規タブ側の早期AISKEL_TAKE_HANDOFFが/api/bind完了を待機できるよう先にPromiseを登録
      const bindPromise = bridgeRequest('/api/bind', 'POST', {
        tab_id: newTabIdStr,
        tab_title: newTab.title || getDefaultSiteTitle(targetUrl),
        tab_url: newTab.url || newTab.pendingUrl || targetUrl,
        handoff_id: data.handoff_id,
      });
      pendingHandoffsByTab.set(newTabIdStr, { handoffId: data.handoff_id, bindPromise });
      bindPromise
        .then(async (bindRes) => {
          if (!bindRes || !bindRes.connected) {
            pendingHandoffsByTab.delete(newTabIdStr);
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
            if (syncSeq === reorganizeMutationSeq) {
              await syncReorganizeFromBridgeBinding(bindRes, syncSeq);
            } else {
              const latestStored = await readStoredReorganizeState();
              if (latestStored.hasStored) {
                bindRes.data = Object.assign({}, bindRes.data, { allow_reorganize: latestStored.value });
              }
            }
            if (modeSyncSeq === appModeMutationSeq) {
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
          pendingHandoffsByTab.delete(newTabIdStr);
          sendResponse({ reachable: false, connected: false, status: 0, data: { ok: false, message: String(err) }, error: String(err) });
        });
    });
  };
  if (message.type === 'AISKEL_PATCH_HANDOFF' || message.type === 'AISKEL_SPLIT_HANDOFF' || message.type === 'AISKEL_ORGANIZE_HANDOFF' || message.type === 'AISKEL_ORGANIZE_FILE_HANDOFF' || message.type === 'AISKEL_CONFIG_HANDOFF') {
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
      const pending = pendingHandoffsByTab.get(senderTabId);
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
    if (senderTabId) pendingHandoffsByTab.delete(senderTabId);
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
      syncBridgeExecutionState(res.reachable, res.connected ? res.data : null, { isStartupSync: true });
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
