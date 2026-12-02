    let settled = false;
    const finish = (ok, data) => {
      if (settled) return;
      settled = true;
      if (onDone) onDone(ok, data || null);
    };
    try {
      chrome.runtime.sendMessage({ type: 'AISKEL_EXECUTE', payload }, (res) => {
        if (!isMonitoringActive()) {
          finish(false, null);
          return;
        }
        if (chrome.runtime.lastError || !res || !res.reachable) {
          const errDetail = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'ローカルブリッジへ接続できませんでした';
          reportBridgeError('aiskel ブリッジ接続エラー', errDetail + '\nコマンド: ' + (payload.commands || []).join(' ; '));
          finish(false, null);
          return;
        }
        const data = res.data || {};
        const succeeded = Boolean(data.ok);
        finish(succeeded, data);
        if (data.ok && data.skipped) return;
        if (data.ok) {
          if (data.pasted) {
            clearErrorPanel();
            showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
          } else if (data.paste_reason) {
            reportBridgeError(
              'aiskel 自動貼り付けスキップ',
              data.paste_reason + '\nコマンド: ' + (data.command || '')
            );
          } else {
            showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
          }
        } else if (res.status === 409) {
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          reportBridgeError('aiskel タブ紐づけエラー', data.message || 'タブがVSCodeと紐づけられていません');
        } else if (data.pasted) {
          reportBridgeError(
            'aiskel 実行失敗 (エラー内容を貼付済)',
            (data.message || res.error || String(res.status)) + '\nコマンド: ' + (data.command || '')
          );
        } else {
          const reasonParts = [data.message || res.error || ('HTTP ' + res.status)];
          if (data.paste_reason) reasonParts.push('貼付失敗: ' + data.paste_reason);
          if (data.command) reasonParts.push('コマンド: ' + data.command);
          reportBridgeError('aiskel 実行エラー', reasonParts.join('\n'));
        }
      });
    } catch (err) {
      // 拡張機能リロード後の未リロードタブでの同期例外を捕捉しinFlight残存を防止
      console.debug('[aiskel] 拡張機能コンテキストが無効化されました。タブを再読み込みしてください:', err);
      reportBridgeError('aiskel 拡張機能エラー', '拡張機能コンテキストが無効化されました。タブを再読み込みしてください: ' + String(err));
      finish(false, null);
    }
