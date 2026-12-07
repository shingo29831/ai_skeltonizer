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
