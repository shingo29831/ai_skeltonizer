import { AISTUDIO_TAB_PATTERNS, APP_MODE_LABELS, DEFAULT_APP_MODE, SUPPORTED_APP_MODES } from '../constants.js';
import { bgState } from '../runtime_state.js';
import { bridgeRequest } from '../bridge_client.js';
import {
  drainPendingBridgePastes,
  formatTabId,
  getDefaultSiteTitle,
  getSenderTabId,
  resolveTargetTab,
} from '../tab_utils.js';
import { applyOrganizeOptionsFromSource } from '../organize_payload.js';
import { getLatestIntentState, readStoredLatestIntentState } from '../latest_intent_sync.js';
import {
  broadcastBindingUpdated,
  enrichBindingData,
  getMergedExecutionState,
  syncBridgeExecutionState,
} from '../execution_tracker.js';
import {
  applyAutoVersionFieldsToData,
  hasBridgeAutoVersionPayload,
  readStoredAutoVersionState,
  syncAutoVersionFromBridgeBinding,
} from '../auto_version_sync.js';
import {
  readStoredReorganizeState,
  syncReorganizeFromBridgeBinding,
  writeStoredReorganizeState,
} from '../reorganize_sync.js';
import {
  applyModeFieldsToData,
  normalizeAppModeValue,
  readStoredAppModeState,
  syncAppModeFromBridgeBinding,
  writeStoredAppModeState,
} from '../app_mode_sync.js';
import {
  readStoredAllowAllCommandsState,
  syncAllowAllCommandsFromBridgeBinding,
} from '../allow_all_commands_sync.js';

export function handleBindingMessage(message, sender, sendResponse) {
  if (message.type === 'AISKEL_BIND_TAB') {
    const isAutoBind = Boolean(message.auto_bind);
    resolveTargetTab(message, sender, async (tab) => {
      if (!tab || tab.id == null) {
        sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: '対象タブを特定できませんでした' });
        return;
      }
      const tabIdStr = formatTabId(tab.id);
      if (isAutoBind && (tab.active === false || bgState.suppressedAutoBindTabIds.has(tabIdStr))) {
        const syncSeq = bgState.reorganizeMutationSeq;
        bridgeRequest('/api/binding', 'GET')
          .then(async (res) => {
            if (!res.reachable) {
              bgState.suppressedAutoBindTabIds.clear();
            }
            await syncReorganizeFromBridgeBinding(res, syncSeq);
            syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
            if (res.connected && res.data && res.data.has_pending_paste && typeof drainPendingBridgePastes === 'function') {
              drainPendingBridgePastes(res.data.pending_paste_tab_id || res.data.tab_id || '');
            }
            res.data = enrichBindingData(res.data, tabIdStr, res.connected);
            if (res.connected) {
              res.data.is_tab_active = Boolean(tab.active);
              res.data.auto_bind_suppressed = bgState.suppressedAutoBindTabIds.has(tabIdStr);
            }
            sendResponse(res);
          })
          .catch((err) => {
            bgState.suppressedAutoBindTabIds.clear();
            bgState.bridgeReorganizeSynced = false;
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
      const syncSeq = bgState.reorganizeMutationSeq;
      const modeSyncSeq = bgState.appModeMutationSeq;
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
        myMutationSeq = ++bgState.reorganizeMutationSeq;
        await writeStoredReorganizeState(explicitAllowReorg, true);
      } else if (syncSeq === bgState.reorganizeMutationSeq && storedReorg.hasStored && (storedReorg.dirty || (!bgState.bridgeReorganizeSynced && storedReorg.value === true))) {
        bindPayload.allow_reorganize = storedReorg.value;
      }
      if (explicitMode) {
        bindPayload.current_mode = explicitMode;
        myModeMutationSeq = ++bgState.appModeMutationSeq;
        await writeStoredAppModeState(explicitMode, true);
      } else if (modeSyncSeq === bgState.appModeMutationSeq && storedMode.hasStored && storedMode.dirty) {
        bindPayload.current_mode = storedMode.value;
      }
      const expectedSeq = myMutationSeq !== null ? myMutationSeq : syncSeq;
      const expectedModeSeq = myModeMutationSeq !== null ? myModeMutationSeq : modeSyncSeq;
      bridgeRequest('/api/bind', 'POST', bindPayload)
        .then(async (res) => {
          if (!res.reachable) {
            bgState.suppressedAutoBindTabIds.clear();
            if (expectedSeq === bgState.reorganizeMutationSeq) {
              bgState.bridgeReorganizeSynced = false;
            }
            if (expectedModeSeq === bgState.appModeMutationSeq) {
              bgState.bridgeAppModeSynced = false;
            }
          }
          syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
          // 自動紐づけ通信中に明示解除が割り込んだ場合は即座にロールバックして再紐づけを防止
          if (isAutoBind && res.connected && res.data && res.data.bound && res.data.tab_id === tabIdStr && bgState.suppressedAutoBindTabIds.has(tabIdStr)) {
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
            bgState.suppressedAutoBindTabIds.clear();
          }
          if (res.connected && res.data) {
            const appliedByBind = (typeof bindPayload.allow_reorganize === 'boolean' || bindPayload.organize_options !== undefined) && (!isAutoBind || (res.data.bound && res.data.tab_id === tabIdStr));
            if (appliedByBind) {
              const confirmedAllow = typeof res.data.allow_reorganize === 'boolean'
                ? res.data.allow_reorganize
                : bindPayload.allow_reorganize;
              if (expectedSeq === bgState.reorganizeMutationSeq) {
                await writeStoredReorganizeState(confirmedAllow, false);
                bgState.bridgeReorganizeSynced = true;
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
              if (expectedModeSeq === bgState.appModeMutationSeq) {
                await writeStoredAppModeState(confirmedMode, false);
                bgState.bridgeAppModeSynced = true;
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
            res.data.auto_bind_suppressed = bgState.suppressedAutoBindTabIds.has(tabIdStr);
            if (!isAutoBind) {
              broadcastBindingUpdated(rawBindingData, { auto_bind_suppressed: false });
            } else if (res.data.is_current_tab_bound) {
              broadcastBindingUpdated(rawBindingData);
            }
          }
          sendResponse(res);
        })
        .catch((err) => {
          bgState.suppressedAutoBindTabIds.clear();
          if (expectedSeq === bgState.reorganizeMutationSeq) {
            bgState.bridgeReorganizeSynced = false;
          }
          if (expectedModeSeq === bgState.appModeMutationSeq) {
            bgState.bridgeAppModeSynced = false;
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
            bgState.suppressedAutoBindTabIds.clear();
          } else if (res.connected && res.data) {
            // 別タブ紐づけ維持で解除不成立だった場合に実監視中タブを抑止汚染しないよう未紐づけ時のみ明示解除通知
            if (res.data.bound && res.data.tab_id) {
              bgState.suppressedAutoBindTabIds.delete(res.data.tab_id);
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
          bgState.suppressedAutoBindTabIds.clear();
          sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
        });
    };
    if (isExplicit) {
      if (currentTabId) {
        bgState.suppressedAutoBindTabIds.add(currentTabId);
      }
      // 明示解除時に他ウィンドウ等の表示中タブが直後に自動再紐づけされるのを防止
      try {
        chrome.tabs.query({ url: AISTUDIO_TAB_PATTERNS }, (tabs) => {
          if (!chrome.runtime.lastError && Array.isArray(tabs)) {
            for (const t of tabs) {
              if (t.id != null) {
                bgState.suppressedAutoBindTabIds.add(formatTabId(t.id));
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
      const syncSeq = bgState.reorganizeMutationSeq;
      const modeSyncSeq = bgState.appModeMutationSeq;
      const avSyncSeq = bgState.autoVersionMutationSeq;
      const allowAllSeq = bgState.allowAllCommandsMutationSeq;
      bridgeRequest('/api/binding', 'GET')
        .then(async (res) => {
          await syncReorganizeFromBridgeBinding(res, syncSeq);
          await syncAppModeFromBridgeBinding(res, modeSyncSeq);
          await syncAllowAllCommandsFromBridgeBinding(res, allowAllSeq);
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
          const storedAllowAll = await readStoredAllowAllCommandsState();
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
            stored_allow_all_commands: storedAllowAll.hasStored ? storedAllowAll.value : undefined,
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
          bgState.bridgeReorganizeSynced = false;
          bgState.bridgeAppModeSynced = false;
          bgState.bridgeAutoVersionSynced = false;
          bgState.bridgeAllowAllCommandsSynced = false;
          syncBridgeExecutionState(false, null);
          const storedReorg = await readStoredReorganizeState();
          const storedMode = await readStoredAppModeState();
          const storedAv = await readStoredAutoVersionState();
          const storedAllowAll = await readStoredAllowAllCommandsState();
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
            stored_allow_all_commands: storedAllowAll.hasStored ? storedAllowAll.value : undefined,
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
  return undefined;
}
