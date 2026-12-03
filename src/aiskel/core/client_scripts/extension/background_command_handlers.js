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
        const modeSyncSeq = appModeMutationSeq;
        return bridgeRequest('/api/binding', 'GET').then((res) => ({ res, syncSeq, modeSyncSeq }));
      })
      .then(async ({ res, syncSeq, modeSyncSeq }) => {
        if (!res.reachable) {
          suppressedAutoBindTabIds.clear();
        }
        await syncReorganizeFromBridgeBinding(res, syncSeq);
        await syncAppModeFromBridgeBinding(res, modeSyncSeq);
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        res.data = enrichBindingData(res.data, currentTabId, res.connected);
        if (res.connected) {
          res.data.is_tab_active = isTabActive;
          res.data.auto_bind_suppressed = Boolean(currentTabId && suppressedAutoBindTabIds.has(currentTabId));
        } else {
          const storedReorg = await readStoredReorganizeState();
          const storedMode = await readStoredAppModeState();
          if (storedReorg.hasStored || storedMode.hasStored) {
            if (!res.data || typeof res.data !== 'object') res.data = {};
            if (storedReorg.hasStored) res.data.stored_allow_reorganize = storedReorg.value;
            if (storedMode.hasStored) res.data.stored_app_mode = storedMode.value;
          }
        }
        sendResponse(res);
      })
      .catch(async (err) => {
        suppressedAutoBindTabIds.clear();
        bridgeReorganizeSynced = false;
        bridgeAppModeSynced = false;
        syncBridgeExecutionState(false, null);
        const storedReorg = await readStoredReorganizeState();
        const storedMode = await readStoredAppModeState();
        const fallbackData = {};
        if (storedReorg.hasStored) fallbackData.stored_allow_reorganize = storedReorg.value;
        if (storedMode.hasStored) fallbackData.stored_app_mode = storedMode.value;
        sendResponse({ reachable: false, connected: false, status: 0, data: fallbackData, error: String(err) });
      });
    return true;
  }
  if (message.type === 'AISKEL_GET_APP_MODE') {
    const modeSyncSeq = appModeMutationSeq;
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
        bridgeAppModeSynced = false;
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
    const myMutationSeq = ++appModeMutationSeq;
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
        if (myMutationSeq === appModeMutationSeq) {
          await writeStoredAppModeState(targetMode, true);
        }
        return prevStored;
      })
      .then((prevStored) => bridgeRequest('/api/mode', 'POST', body).then((res) => ({ res, prevStored })))
      .then(async ({ res, prevStored }) => {
        syncBridgeExecutionState(res.reachable, res.connected ? res.data : null);
        const rawData = res.data;
        const isLatestMutation = myMutationSeq === appModeMutationSeq;
        if (res.connected && rawData) {
          const confirmedMode = normalizeAppModeValue(rawData.current_mode || rawData.mode) || targetMode;
          const confirmedRawData = applyModeFieldsToData(rawData, confirmedMode, rawData);
          if (isLatestMutation) {
            await writeStoredAppModeState(confirmedMode, false);
            bridgeAppModeSynced = true;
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
            bridgeAppModeSynced = false;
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
        if (myMutationSeq === appModeMutationSeq) {
          bridgeAppModeSynced = false;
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
    const myMutationSeq = ++appModeMutationSeq;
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
          if (myMutationSeq === appModeMutationSeq) {
            await writeStoredAppModeState(confirmedMode, false);
            bridgeAppModeSynced = true;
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
        if (myMutationSeq === appModeMutationSeq) {
          bridgeAppModeSynced = false;
        }
        sendResponse({ ok: false, reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      });
    return true;
  }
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
    applyOrganizeOptionsFromSource(tabMsg, message);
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
