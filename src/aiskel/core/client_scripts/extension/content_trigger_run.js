    try {
      chrome.runtime.sendMessage({ type: 'AISKEL_TRIGGER_RUN', payload }, (res) => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
          return;
        }
        if (chrome.runtime.lastError || !res || !res.reachable) {
          if (onDone) onDone(false, (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'ブリッジ通信失敗');
          return;
        }
        const data = res.data || {};
        if (onDone) onDone(Boolean(data.ok), String(data.message || res.error || ''));
      });
    } catch (err) {
      if (onDone) onDone(false, String(err));
    }
