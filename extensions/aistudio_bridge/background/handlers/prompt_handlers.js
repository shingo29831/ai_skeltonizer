import { bridgeRequest } from '../bridge_client.js';
import { applyOrganizeOptionsFromSource, buildForwardPayload, extractOrganizeQueryOptions } from '../organize_payload.js';
import { normalizeAppModeValue, syncDirtyAppModeBeforePrompt } from '../app_mode_sync.js';

export function handlePromptMessage(message, sender, sendResponse) {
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
  return undefined;
}
