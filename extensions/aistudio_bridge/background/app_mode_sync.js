import {
  AISTUDIO_TAB_PATTERNS,
  APP_MODE_DIRTY_KEY,
  APP_MODE_LABELS,
  APP_MODE_STORAGE_KEY,
  DEFAULT_APP_MODE,
  SUPPORTED_APP_MODES,
} from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { formatTabId } from './tab_utils.js';
import { broadcastBindingUpdated } from './execution_tracker.js';

export function normalizeAppModeValue(rawMode) {
  if (typeof rawMode !== 'string') return undefined;
  const cleaned = rawMode.trim().toLowerCase();
  if (!cleaned) return undefined;
  return Array.isArray(SUPPORTED_APP_MODES) && SUPPORTED_APP_MODES.includes(cleaned) ? cleaned : undefined;
}

export function readStoredAppModeState() {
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

export function writeStoredAppModeState(modeValue, dirty) {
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

export function restoreStoredAppModeState(prevState) {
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

export function applyModeFieldsToData(data, modeValue, sourceData) {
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

export function broadcastModeUpdated(modeData, extraFields) {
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

export async function syncAppModeFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bgState.bridgeAppModeSynced = false;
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
  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.appModeMutationSeq) {
    const latestStored = await readStoredAppModeState();
    if (latestStored.hasStored) {
      res.data = applyModeFieldsToData(res.data, latestStored.value);
    }
    return res;
  }
  const stored = await readStoredAppModeState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.appModeMutationSeq) {
    if (stored.hasStored) {
      res.data = applyModeFieldsToData(res.data, stored.value);
    }
    return res;
  }
  if (stored.hasStored && stored.dirty) {
    try {
      const pushSeq = bgState.appModeMutationSeq;
      const pushRes = await bridgeRequest('/api/mode', 'POST', { mode: stored.value, include_prompt: false });
      if (pushSeq !== bgState.appModeMutationSeq) {
        const latestStored = await readStoredAppModeState();
        if (latestStored.hasStored) {
          res.data = applyModeFieldsToData(res.data, latestStored.value);
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const confirmed = normalizeAppModeValue(pushRes.data.current_mode || pushRes.data.mode) || stored.value;
        await writeStoredAppModeState(confirmed, false);
        bgState.bridgeAppModeSynced = true;
        res.data = applyModeFieldsToData(Object.assign({}, res.data, pushRes.data), confirmed, pushRes.data);
        broadcastBindingUpdated(res.data);
        broadcastModeUpdated(res.data, { connected: true });
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        bgState.bridgeAppModeSynced = false;
      }
    } catch (_err) {
      bgState.bridgeAppModeSynced = false;
    }
    // 同期POST失敗時は未同期変更(dirty)を破棄せずローカル保持値を優先
    res.data = applyModeFieldsToData(res.data, stored.value);
    return res;
  }
  await writeStoredAppModeState(serverMode, false);
  bgState.bridgeAppModeSynced = true;
  return res;
}

export async function syncDirtyAppModeBeforePrompt(explicitMode) {
  const validExplicit = normalizeAppModeValue(explicitMode);
  if (validExplicit) {
    return { effectiveMode: validExplicit, synced: false };
  }
  const stored = await readStoredAppModeState();
  if (!stored.hasStored || !stored.dirty) {
    return { effectiveMode: undefined, synced: false };
  }
  const pushSeq = bgState.appModeMutationSeq;
  try {
    const pushRes = await bridgeRequest('/api/mode', 'POST', { mode: stored.value, include_prompt: false });
    if (pushSeq !== bgState.appModeMutationSeq) {
      const latestStored = await readStoredAppModeState();
      return { effectiveMode: latestStored.hasStored ? latestStored.value : stored.value, synced: false };
    }
    if (pushRes && pushRes.connected && pushRes.data) {
      const confirmed = normalizeAppModeValue(pushRes.data.current_mode || pushRes.data.mode) || stored.value;
      await writeStoredAppModeState(confirmed, false);
      bgState.bridgeAppModeSynced = true;
      const merged = applyModeFieldsToData(pushRes.data, confirmed, pushRes.data);
      broadcastBindingUpdated(merged);
      broadcastModeUpdated(merged, { connected: true });
      return { effectiveMode: confirmed, synced: true };
    }
    if (!pushRes || !pushRes.reachable) {
      bgState.bridgeAppModeSynced = false;
    }
  } catch (_err) {
    bgState.bridgeAppModeSynced = false;
  }
  return { effectiveMode: stored.value, synced: false };
}
