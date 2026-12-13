import {
  AUTO_VERSION_DIRTY_KEY,
  AUTO_VERSION_ENABLED_STORAGE_KEY,
  AUTO_VERSION_PATH_STORAGE_KEY,
  DEFAULT_AUTO_VERSION_ENABLED,
  DEFAULT_VERSION_FILE_PATH,
} from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';
import { broadcastBindingUpdated } from './execution_tracker.js';

export function normalizeAutoVersionPathValue(rawPath) {
  if (typeof rawPath !== 'string') return '';
  return rawPath.trim().replace(/\\/g, '/');
}

export function readStoredAutoVersionState() {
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

export function writeStoredAutoVersionState(enabled, versionFilePath, dirty) {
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

export function restoreStoredAutoVersionState(prevState) {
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

export function applyAutoVersionFieldsToData(data, enabled, versionFilePath, sourceData) {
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

export function hasBridgeAutoVersionPayload(data) {
  if (!data || typeof data !== 'object') return false;
  if (typeof data.auto_version_enabled === 'boolean' || typeof data.enabled === 'boolean') return true;
  return Boolean(data.auto_version && typeof data.auto_version === 'object');
}

export async function syncAutoVersionFromBridgeBinding(res, startMutationSeq) {
  if (!res || !res.reachable) {
    bgState.bridgeAutoVersionSynced = false;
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

  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.autoVersionMutationSeq) {
    const latestStored = await readStoredAutoVersionState();
    if (latestStored.hasStored) {
      res.data = applyAutoVersionFieldsToData(res.data, latestStored.enabled, latestStored.version_file_path, res.data);
    }
    return res;
  }
  const stored = await readStoredAutoVersionState();
  if (typeof startMutationSeq === 'number' && startMutationSeq !== bgState.autoVersionMutationSeq) {
    if (stored.hasStored) {
      res.data = applyAutoVersionFieldsToData(res.data, stored.enabled, stored.version_file_path, res.data);
    }
    return res;
  }
  if (stored.hasStored && stored.dirty) {
    try {
      const pushSeq = bgState.autoVersionMutationSeq;
      const pushRes = await bridgeRequest('/api/auto_version', 'POST', {
        auto_version_enabled: stored.enabled,
        version_file_path: stored.version_file_path,
      });
      if (pushSeq !== bgState.autoVersionMutationSeq) {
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
        bgState.bridgeAutoVersionSynced = true;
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
        bgState.bridgeAutoVersionSynced = false;
      }
    } catch (_err) {
      bgState.bridgeAutoVersionSynced = false;
    }
    res.data = applyAutoVersionFieldsToData(res.data, stored.enabled, stored.version_file_path, res.data);
    return res;
  }
  await writeStoredAutoVersionState(serverEnabled, serverPath, false);
  bgState.bridgeAutoVersionSynced = true;
  return res;
}
