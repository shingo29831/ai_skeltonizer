import { ALLOW_ALL_COMMANDS_DIRTY_KEY, ALLOW_ALL_COMMANDS_STORAGE_KEY } from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { broadcastBindingUpdated } from './execution_tracker.js';

export function readStoredAllowAllCommandsState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasStored: false, value: undefined, dirty: false });
        return;
      }
      chrome.storage.local.get([ALLOW_ALL_COMMANDS_STORAGE_KEY, ALLOW_ALL_COMMANDS_DIRTY_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasStored: false, value: undefined, dirty: false });
          return;
        }
        const rawVal = items && items[ALLOW_ALL_COMMANDS_STORAGE_KEY];
        const hasStored = typeof rawVal === 'boolean';
        const dirty = Boolean(items && items[ALLOW_ALL_COMMANDS_DIRTY_KEY]);
        resolve({ hasStored, value: hasStored ? rawVal : undefined, dirty });
      });
    } catch (_err) {
      resolve({ hasStored: false, value: undefined, dirty: false });
    }
  });
}

export function writeStoredAllowAllCommandsState(value, dirty) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const payload = {};
      payload[ALLOW_ALL_COMMANDS_STORAGE_KEY] = Boolean(value);
      if (typeof dirty === 'boolean') {
        payload[ALLOW_ALL_COMMANDS_DIRTY_KEY] = dirty;
      }
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

export function restoreStoredAllowAllCommandsState(prevState) {
  if (prevState && prevState.hasStored) {
    return writeStoredAllowAllCommandsState(prevState.value, Boolean(prevState.dirty));
  }
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      chrome.storage.local.remove([ALLOW_ALL_COMMANDS_STORAGE_KEY, ALLOW_ALL_COMMANDS_DIRTY_KEY], () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

export async function syncAllowAllCommandsFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bgState.bridgeAllowAllCommandsSynced = false;
    return res;
  }
  if (!res.connected || !res.data || typeof res.data.allow_all_commands !== 'boolean') {
    return res;
  }
  // 取得通信中に設定更新が割り込んだ場合は古いサーバー値による上書きを抑止
  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.allowAllCommandsMutationSeq) {
    const latestStored = await readStoredAllowAllCommandsState();
    if (latestStored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_all_commands: latestStored.value });
    }
    return res;
  }
  const serverVal = res.data.allow_all_commands;
  const stored = await readStoredAllowAllCommandsState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.allowAllCommandsMutationSeq) {
    if (stored.hasStored) {
      res.data = Object.assign({}, res.data, { allow_all_commands: stored.value });
    }
    return res;
  }
  const shouldPushStored = stored.hasStored && (
    stored.dirty || (!bgState.bridgeAllowAllCommandsSynced && stored.value === true && serverVal === false)
  );
  if (shouldPushStored) {
    try {
      const pushSeq = bgState.allowAllCommandsMutationSeq;
      const pushRes = await bridgeRequest('/api/allow_all_commands', 'POST', { allow_all_commands: stored.value });
      if (pushSeq !== bgState.allowAllCommandsMutationSeq) {
        const latestStored = await readStoredAllowAllCommandsState();
        if (latestStored.hasStored) {
          res.data = Object.assign({}, res.data, { allow_all_commands: latestStored.value });
        }
        return res;
      }
      if (pushRes && pushRes.connected && pushRes.data) {
        const confirmed = typeof pushRes.data.allow_all_commands === 'boolean'
          ? pushRes.data.allow_all_commands
          : stored.value;
        await writeStoredAllowAllCommandsState(confirmed, false);
        bgState.bridgeAllowAllCommandsSynced = true;
        const bindingData = pushRes.data.binding && typeof pushRes.data.binding === 'object'
          ? Object.assign({}, res.data, pushRes.data.binding, { allow_all_commands: confirmed })
          : Object.assign({}, res.data, pushRes.data, { allow_all_commands: confirmed });
        res.data = bindingData;
        broadcastBindingUpdated(bindingData);
        return res;
      }
      if (!pushRes || !pushRes.reachable) {
        bgState.bridgeAllowAllCommandsSynced = false;
      }
    } catch (_err) {
      bgState.bridgeAllowAllCommandsSynced = false;
    }
    res.data = Object.assign({}, res.data, { allow_all_commands: stored.value });
    return res;
  }
  await writeStoredAllowAllCommandsState(serverVal, false);
  bgState.bridgeAllowAllCommandsSynced = true;
  return res;
}
