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
        return bridgeRequest('/api/binding', 'GET').then((res) => ({ res, syncSeq }));
      })
      .then(async ({ res, syncSeq }) => {
        if (!res.reachable) {
          suppressedAutoBindTabIds.clear();
        }
        await syncReorganizeFromBridgeBinding(res, syncSeq);
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        res.data = enrichBindingData(res.data, currentTabId, res.connected);
        if (res.connected) {
          res.data.is_tab_active = isTabActive;
          res.data.auto_bind_suppressed = Boolean(currentTabId && suppressedAutoBindTabIds.has(currentTabId));
        } else {
          const storedReorg = await readStoredReorganizeState();
          if (storedReorg.hasStored) {
            if (!res.data || typeof res.data !== 'object') res.data = {};
            res.data.stored_allow_reorganize = storedReorg.value;
          }
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        suppressedAutoBindTabIds.clear();
        bridgeReorganizeSynced = false;
        syncBridgeExecutionState(false, null);
        const storedReorg = await readStoredReorganizeState();
        const fallbackData = storedReorg.hasStored ? { stored_allow_reorganize: storedReorg.value } : {};
        sendResponse({ reachable: false, connected: false, status: 0, data: fallbackData, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_PROMPT') {
    const rawPattern = message.payload && typeof message.payload.pattern === 'string' ? message.payload.pattern : message.pattern;
    const pattern = typeof rawPattern === 'string' && rawPattern.trim() ? rawPattern.trim() : 'default';
    let promptUrl = '/api/prompt?pattern=' + encodeURIComponent(pattern);
    const queryOpts = extractOrganizeQueryOptions(message);
    for (const key of ['allow_reorganize', 'allow_split', 'allow_rename', 'allow_move']) {
      if (typeof queryOpts[key] === 'boolean') {
        promptUrl += '&' + key + '=' + encodeURIComponent(String(queryOpts[key]));
      }
    }
    bridgeRequest(promptUrl, 'GET')
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
    return true;
  }
  if (message.type === 'AISKEL_GET_SUMMARY_PROMPT') {
    const body = buildForwardPayload(message, sender);
    const rawPattern = typeof body.pattern === 'string' && body.pattern.trim()
      ? body.pattern.trim()
      : (typeof message.pattern === 'string' && message.pattern.trim() ? message.pattern.trim() : 'default');
    body.pattern = rawPattern;
    if (body.two_stage === undefined && message.two_stage !== undefined) {
      body.two_stage = message.two_stage;
    }
    bridgeRequest('/api/summary_prompt', 'POST', body)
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
    const rawAllow = message.allow_reorganize !== undefined
      ? message.allow_reorganize
      : (message.payload && message.payload.allow_reorganize);
    if (typeof rawAllow !== 'boolean') {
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
    const body = { allow_reorganize: rawAllow };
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
        if (myMutationSeq === reorganizeMutationSeq) {
          await writeStoredReorganizeState(rawAllow, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/reorganize', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === reorganizeMutationSeq;
        if (res.connected && rawData) {
          const confirmed = typeof rawData.allow_reorganize === 'boolean' ? rawData.allow_reorganize : rawAllow;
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
          res.data = Object.assign({}, rawData || {}, { allow_reorganize: rawAllow, stored: true });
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
          data: { allow_reorganize: rawAllow, stored: true },
          error: String(err),
        });
      });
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
  if (message.type === 'AISKEL_INSERT_SUMMARY_PROMPT') {
    if (message.tabId == null) {
      sendResponse({ ok: false, error: '対象タブを指定してください' });
      return false;
    }
    const tabMsg = { type: 'AISKEL_INSERT_SUMMARY_PROMPT' };
    if (message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
      applyOrganizeOptionsFromSource(tabMsg, message.payload);
      if (typeof message.payload.pattern === 'string' && message.payload.pattern.trim()) {
        tabMsg.pattern = message.payload.pattern.trim();
      }
      if (message.payload.two_stage !== undefined) {
        tabMsg.two_stage = message.payload.two_stage;
      }
    }
    applyOrganizeOptionsFromSource(tabMsg, message);
    if (tabMsg.pattern === undefined && typeof message.pattern === 'string' && message.pattern.trim()) {
      tabMsg.pattern = message.pattern.trim();
    }
    if (tabMsg.two_stage === undefined && message.two_stage !== undefined) {
      tabMsg.two_stage = message.two_stage;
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
      chrome.tabs.sendMessage(message.tabId, { type: 'AISKEL_REVERIFY_RESPONSE' }, (resp) => {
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
