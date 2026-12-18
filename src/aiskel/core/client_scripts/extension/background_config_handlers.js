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
    const startMutationSeq = allowAllCommandsMutationSeq;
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
        if (startMutationSeq === allowAllCommandsMutationSeq) {
          bridgeAllowAllCommandsSynced = false;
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
    const myMutationSeq = ++allowAllCommandsMutationSeq;
    (async () => {
      const prevStored = await readStoredAllowAllCommandsState();
      if (myMutationSeq === allowAllCommandsMutationSeq) {
        await writeStoredAllowAllCommandsState(nextVal, true);
      }
      try {
        const res = await bridgeRequest('/api/allow_all_commands', 'POST', { allow_all_commands: nextVal });
        const isLatestMutation = myMutationSeq === allowAllCommandsMutationSeq;
        if (res && res.connected && res.data) {
          const confirmed = typeof res.data.allow_all_commands === 'boolean'
            ? res.data.allow_all_commands
            : nextVal;
          const bindingData = res.data.binding && typeof res.data.binding === 'object'
            ? Object.assign({}, res.data.binding, { allow_all_commands: confirmed })
            : Object.assign({}, res.data, { allow_all_commands: confirmed });
          if (isLatestMutation) {
            await writeStoredAllowAllCommandsState(confirmed, false);
            bridgeAllowAllCommandsSynced = true;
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
            bridgeAllowAllCommandsSynced = false;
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
        if (myMutationSeq === allowAllCommandsMutationSeq) {
          bridgeAllowAllCommandsSynced = false;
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
