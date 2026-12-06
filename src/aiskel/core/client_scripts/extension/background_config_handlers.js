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
