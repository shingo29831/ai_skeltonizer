import { DEFAULT_APP_MODE, SUPPORTED_APP_MODES } from '../constants.js';
import { bgState } from '../runtime_state.js';
import { bridgeRequest } from '../bridge_client.js';
import { formatTabId, getSenderTabId } from '../tab_utils.js';
import { applyOrganizeOptionsFromSource } from '../organize_payload.js';
import { broadcastBindingUpdated, enrichBindingData, syncBridgeExecutionState } from '../execution_tracker.js';
import {
  applyModeFieldsToData,
  broadcastModeUpdated,
  normalizeAppModeValue,
  readStoredAppModeState,
  restoreStoredAppModeState,
  syncAppModeFromBridgeBinding,
  writeStoredAppModeState,
} from '../app_mode_sync.js';
import {
  readStoredReorganizeState,
  restoreStoredReorganizeState,
  syncReorganizeFromBridgeBinding,
  writeStoredReorganizeState,
} from '../reorganize_sync.js';

export function handleModeReorganizeMessage(message, sender, sendResponse) {
  if (message.type === 'AISKEL_GET_APP_MODE') {
    const modeSyncSeq = bgState.appModeMutationSeq;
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
        bgState.bridgeAppModeSynced = false;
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
    const myMutationSeq = ++bgState.appModeMutationSeq;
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
        if (myMutationSeq === bgState.appModeMutationSeq) {
          await writeStoredAppModeState(targetMode, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/mode', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === bgState.appModeMutationSeq;
        if (res.connected && rawData) {
          const confirmedMode = normalizeAppModeValue(rawData.current_mode || rawData.mode) || targetMode;
          const confirmedRawData = applyModeFieldsToData(rawData, confirmedMode, rawData);
          if (isLatestMutation) {
            await writeStoredAppModeState(confirmedMode, false);
            bgState.bridgeAppModeSynced = true;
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
            bgState.bridgeAppModeSynced = false;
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
        if (myMutationSeq === bgState.appModeMutationSeq) {
          bgState.bridgeAppModeSynced = false;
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
    const myMutationSeq = ++bgState.appModeMutationSeq;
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
          if (myMutationSeq === bgState.appModeMutationSeq) {
            await writeStoredAppModeState(confirmedMode, false);
            bgState.bridgeAppModeSynced = true;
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
        if (myMutationSeq === bgState.appModeMutationSeq) {
          bgState.bridgeAppModeSynced = false;
        }
        sendResponse({ ok: false, reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_REORGANIZE_OPTION') {
    const syncSeq = bgState.reorganizeMutationSeq;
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
        bgState.bridgeReorganizeSynced = false;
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
    const myMutationSeq = ++bgState.reorganizeMutationSeq;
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
        if (myMutationSeq === bgState.reorganizeMutationSeq && typeof explicitAllowReorg === 'boolean') {
          await writeStoredReorganizeState(explicitAllowReorg, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/reorganize', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === bgState.reorganizeMutationSeq;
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
            bgState.bridgeReorganizeSynced = true;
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
            bgState.bridgeReorganizeSynced = false;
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
        if (myMutationSeq === bgState.reorganizeMutationSeq) {
          bgState.bridgeReorganizeSynced = false;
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
  return undefined;
}
