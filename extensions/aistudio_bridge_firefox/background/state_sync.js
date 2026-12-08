import {
  AISTUDIO_TAB_PATTERNS,
  ALLOW_REORGANIZE_DIRTY_KEY,
  ALLOW_REORGANIZE_STORAGE_KEY,
  APP_MODE_DIRTY_KEY,
  APP_MODE_LABELS,
  APP_MODE_STORAGE_KEY,
  DEFAULT_APP_MODE,
  SUPPORTED_APP_MODES,
  bridgeRequest,
} from './config.js';
import { broadcastBindingUpdated } from './execution.js';
import { backgroundState } from './state.js';
import { formatTabId } from './tabs.js';

export function readStoredReorganizeState() {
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

export function writeStoredReorganizeState(value, dirty) {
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

export function restoreStoredReorganizeState(prevState) {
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

export async function syncReorganizeFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    backgroundState.bridgeReorganizeSynced = false;
    return res;
  }
  if (!res.connected || !res.data || typeof res.data.allow_reorganize !== 'boolean') {
    return res;
  }
  // 取得通信中に設定更新が割り込んだ場合は古いサーバー値による上書きを抑止
  if (typeof startMutationSeq === 'number' && startMutationSeq !== backgroundState.reorganizeMutationSeq) {
    const latestStored = await readStoredReorganizeState();
    if (latestStored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_reorganize: latestStored.value });
    }
    return res;
  }
  const serverVal = res.data.allow_reorganize;
  const stored = await readStoredReorganizeState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== backgroundState.reorganizeMutationSeq) {
    if (stored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_reorganize: stored.value });
    }
    return res;
  }
  const shouldPushStored = stored.hasStored && (
    stored.dirty || (!backgroundState.bridgeReorganizeSynced && stored.value === true && serverVal === false)
  );
  if (shouldPushStored) {
    try {
      const pushSeq = backgroundState.reorganizeMutationSeq;
      const pushRes = await bridgeRequest('/api/reorganize', 'POST', { allow_reorganize: stored.value });
      if (pushSeq !== backgroundState.reorganizeMutationSeq) {
        const latestStored = await readStoredReorganizeState();
        if (latestStored.hasStored) {
          res.data = Object.assign({}, res.data, { allow_reorganize: latestStored.value });
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const confirmed = typeof pushRes.data.allow_reorganize === 'boolean' ? pushRes.data.allow_reorganize : stored.value;
        await writeStoredReorganizeState(confirmed, false);
        backgroundState.bridgeReorganizeSynced = true;
        res.data = Object.assign({}, res.data, pushRes.data, { allow_reorganize: confirmed });
        broadcastBindingUpdated(res.data);
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        backgroundState.bridgeReorganizeSynced = false;
      }
    } catch (_err) {
      backgroundState.bridgeReorganizeSynced = false;
    }
    // 再同期POST失敗時は未同期変更(dirty)を破棄せずローカル保持値を優先
    res.data = Object.assign({}, res.data, { allow_reorganize: stored.value });
    return res;
  }
  await writeStoredReorganizeState(serverVal, false);
  backgroundState.bridgeReorganizeSynced = true;
  return res;
}

export function normalizeAppModeValue(rawMode) {
  if (typeof rawMode !== 'string') return undefined;
  const cleaned = rawMode.trim().toLowerCase();
  if (!cleaned) return undefined;
  return Array.isArray(SUPPORTED_APP_MODES) && SUPPORTED_APP_MODES.includes(cleaned) ? cleaned : undefined;
}

export function readStoredAppModeState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage
```
