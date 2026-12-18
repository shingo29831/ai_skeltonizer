import { DEFAULT_VERSION_FILE_PATH } from '../constants.js';
import { bgState } from '../runtime_state.js';
import { bridgeRequest } from '../bridge_client.js';
import { formatTabId, getSenderTabId } from '../tab_utils.js';
import { broadcastBindingUpdated, enrichBindingData, syncBridgeExecutionState } from '../execution_tracker.js';
import {
  applyAutoVersionFieldsToData,
  normalizeAutoVersionPathValue,
  readStoredAutoVersionState,
  restoreStoredAutoVersionState,
  syncAutoVersionFromBridgeBinding,
  writeStoredAutoVersionState,
} from '../auto_version_sync.js';
import {
  readStoredAllowAllCommandsState,
  restoreStoredAllowAllCommandsState,
  syncAllowAllCommandsFromBridgeBinding,
  writeStoredAllowAllCommandsState,
} from '../allow_all_commands_sync.js';

export function handleVersionConfigMessage(message, sender, sendResponse) {
  if (message.type === 'AISKEL_GET_AUTO_VERSION') {
    const syncSeq = bgState.autoVersionMutationSeq;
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
        bgState.bridgeAutoVersionSynced = false;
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

    const myMutationSeq = ++bgState.autoVersionMutationSeq;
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
        if (myMutationSeq === bgState.autoVersionMutationSeq) {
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
        const isLatestMutation = myMutationSeq === bgState.autoVersionMutationSeq;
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
            bgState.bridgeAutoVersionSynced = true;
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
            bgState.bridgeAutoVersionSynced = false;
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
        if (myMutationSeq === bgState.autoVersionMutationSeq) {
          bgState.bridgeAutoVersionSynced = false;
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
  if (message.type === 'AISKEL_GET_ALLOW_ALL_COMMANDS') {
    const startMutationSeq = bgState.allowAllCommandsMutationSeq;
    bridgeRequest('/api/allow_all_commands', 'GET')
      .then(async (res) => {
        await syncAllowAllCommandsFromBridgeBinding(res, startMutationSeq);
        let data = res.data || {};
        if (!res.connected) {
          const stored = await readStoredAllowAllCommandsState();
          if (stored.hasStored) {
            data = Object.assign({}, data, { allow_all_commands: stored.value });
          }
        }
        sendResponse({
          ok: Boolean(res.connected),
          reachable: Boolean(res.reachable),
          connected: Boolean(res.connected),
          status: res.status || 0,
          data,
          error: res.error || '',
        });
      })
      .catch(async (err) => {
        if (startMutationSeq === bgState.allowAllCommandsMutationSeq) {
          bgState.bridgeAllowAllCommandsSynced = false;
        }
        const stored = await readStoredAllowAllCommandsState();
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          data: stored.hasStored ? { allow_all_commands: stored.value } : {},
          error: String(err),
        });
      });
    return true;
  }
  if (message.type === 'AISKEL_SET_ALLOW_ALL_COMMANDS') {
    const rawVal = message.allow_all_commands !== undefined
      ? message.allow_all_commands
      : (message.enabled !== undefined ? message.enabled : message.value);
    if (typeof rawVal !== 'boolean') {
      sendResponse({
        ok: false,
        reachable: false,
        connected: false,
        status: 400,
        data: { ok: false, message: 'allow_all_commands は真偽値で指定してください' },
        error: 'allow_all_commands は真偽値で指定してください',
      });
      return false;
    }
    const nextVal = Boolean(rawVal);
    const myMutationSeq = ++bgState.allowAllCommandsMutationSeq;
    (async () => {
      const prevStored = await readStoredAllowAllCommandsState();
      if (myMutationSeq === bgState.allowAllCommandsMutationSeq) {
        await writeStoredAllowAllCommandsState(nextVal, true);
      }
      try {
        const res = await bridgeRequest('/api/allow_all_commands', 'POST', { allow_all_commands: nextVal });
        const isLatestMutation = myMutationSeq === bgState.allowAllCommandsMutationSeq;
        if (res && res.connected && res.data) {
          const confirmed = typeof res.data.allow_all_commands === 'boolean'
            ? res.data.allow_all_commands
            : nextVal;
          const bindingData = res.data.binding && typeof res.data.binding === 'object'
            ? Object.assign({}, res.data.binding, { allow_all_commands: confirmed })
            : Object.assign({}, res.data, { allow_all_commands: confirmed });
          if (isLatestMutation) {
            await writeStoredAllowAllCommandsState(confirmed, false);
            bgState.bridgeAllowAllCommandsSynced = true;
            broadcastBindingUpdated(bindingData);
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              data: Object.assign({}, res.data, { allow_all_commands: confirmed }),
              error: '',
            });
          } else {
            const latestStored = await readStoredAllowAllCommandsState();
            const effectiveVal = latestStored.hasStored ? latestStored.value : confirmed;
            sendResponse({
              ok: true,
              reachable: true,
              connected: true,
              status: res.status || 200,
              data: Object.assign({}, res.data, { allow_all_commands: effectiveVal }),
              error: '',
            });
          }
          return;
        }
        if (!res || !res.reachable) {
          if (isLatestMutation) {
            bgState.bridgeAllowAllCommandsSynced = false;
          }
        } else if (isLatestMutation) {
          await restoreStoredAllowAllCommandsState(prevStored);
        }
        sendResponse({
          ok: false,
          reachable: Boolean(res && res.reachable),
          connected: false,
          status: (res && res.status) || 0,
          data: (res && res.data) || {},
          error: (res && res.error) || '',
        });
      } catch (err) {
        if (myMutationSeq === bgState.allowAllCommandsMutationSeq) {
          bgState.bridgeAllowAllCommandsSynced = false;
        }
        sendResponse({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          data: { allow_all_commands: nextVal },
          error: String(err),
        });
      }
    })();
    return true;
  }
  return undefined;
}
