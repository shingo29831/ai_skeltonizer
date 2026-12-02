    const endpoint = __ENDPOINT__;
    const token = __TOKEN__;
    let settled = false;
    const finish = (ok, data) => {
      if (settled) return;
      settled = true;
      if (onDone) onDone(ok, data || null);
    };
    if (typeof GM_xmlhttpRequest !== 'function') {
      console.warn('[aiskel] GM_xmlhttpRequest が利用できません。Tampermonkey 等の Userscript マネージャまたは Chrome 拡張機能を使用してください。');
      finish(false, null);
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Aiskel-Token'] = token;
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: endpoint,
        headers,
        data: JSON.stringify(payload),
        onload: (resp) => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          try {
            const data = JSON.parse(resp.responseText || '{}');
            const succeeded = Boolean(data.ok);
            finish(succeeded, data);
            if (data.ok && data.skipped) return;
            if (resp.status === 409) {
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              reportBridgeError('aiskel タブ紐づけエラー', data.message || 'タブがVSCodeと紐づけられていません');
              return;
            }
            if (data.ok) {
              if (data.pasted) {
                clearErrorPanel();
                showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
              } else if (data.paste_reason) {
                reportBridgeError('aiskel 自動貼り付けスキップ', data.paste_reason + '\nコマンド: ' + (data.command || ''));
              } else {
                showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
              }
            } else if (data.pasted) {
              reportBridgeError(
                'aiskel 実行失敗 (エラー内容を貼付済)',
                (data.message || ('HTTP ' + resp.status)) + '\nコマンド: ' + (data.command || '')
              );
            } else {
              const reasonParts = [data.message || ('HTTP ' + resp.status)];
              if (data.paste_reason) reasonParts.push('貼付失敗: ' + data.paste_reason);
              if (data.command) reasonParts.push('コマンド: ' + data.command);
              reportBridgeError('aiskel 実行エラー', reasonParts.join('\n'));
            }
          } catch (_e) {
            reportBridgeError('aiskel 応答解析エラー', 'ブリッジ応答JSONの解析に失敗しました (HTTP ' + resp.status + ')');
            finish(false, null);
          }
        },
        onerror: () => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          reportBridgeError('aiskel ブリッジ接続エラー', 'ローカルブリッジへ接続できませんでした');
          finish(false, null);
        },
        ontimeout: () => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          reportBridgeError('aiskel ブリッジ通信タイムアウト', 'ローカルブリッジへの送信がタイムアウトしました');
          finish(false, null);
        },
        onabort: () => {
          finish(false, null);
        },
      });
    } catch (err) {
      reportBridgeError('aiskel 送信エラー', String(err));
      finish(false, null);
    }
