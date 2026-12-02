    const triggerEndpoint = __TRIGGER_ENDPOINT__;
    const triggerToken = __TOKEN__;
    if (typeof GM_xmlhttpRequest !== 'function') {
      if (onDone) onDone(false, 'GM_xmlhttpRequestが利用できません');
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (triggerToken) headers['X-Aiskel-Token'] = triggerToken;
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: triggerEndpoint,
        headers,
        data: JSON.stringify(payload),
        onload: (resp) => {
          if (!isMonitoringActive()) {
            if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
            return;
          }
          try {
            const data = JSON.parse(resp.responseText || '{}');
            if (onDone) onDone(Boolean(data.ok), String(data.message || ('HTTP ' + resp.status)));
          } catch (_e) {
            if (onDone) onDone(false, '応答JSON解析失敗');
          }
        },
        onerror: () => {
          if (onDone) onDone(false, isMonitoringActive() ? 'ブリッジ接続失敗' : 'タブが未紐づけのため送信を中止しました');
        },
        ontimeout: () => {
          if (onDone) onDone(false, isMonitoringActive() ? 'タイムアウト' : 'タブが未紐づけのため送信を中止しました');
        },
      });
    } catch (err) {
      if (onDone) onDone(false, String(err));
    }
