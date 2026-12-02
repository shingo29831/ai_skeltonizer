function renderTabs(tabs, connected) {
  clearElement(tabList);
  if (!tabs || tabs.length === 0) {
    const emptyDiv = document.createElement('div');
    emptyDiv.className = 'empty';
    const msg = document.createElement('div');
    msg.textContent = 'Google AI Studio / Gemini のタブが開かれていません';
    msg.style.marginBottom = '10px';
    const btnRow = document.createElement('div');
    btnRow.className = 'tab-actions';
    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'btn-primary';
    openBtn.textContent = 'Google AI Studio を開く';
    openBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_OPEN_AISTUDIO' });
      window.setTimeout(refresh, 400);
    });
    const openGeminiBtn = document.createElement('button');
    openGeminiBtn.type = 'button';
    openGeminiBtn.className = 'btn-primary';
    openGeminiBtn.textContent = 'Gemini を開く';
    openGeminiBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_OPEN_GEMINI' });
      window.setTimeout(refresh, 400);
    });
    btnRow.appendChild(openBtn);
    btnRow.appendChild(openGeminiBtn);
    emptyDiv.appendChild(msg);
    emptyDiv.appendChild(btnRow);
    tabList.appendChild(emptyDiv);
    return;
  }

  for (const tab of tabs) {
    const card = document.createElement('div');
    card.className = 'tab-card' + (tab.is_bound ? ' bound' : '');

    const header = document.createElement('div');
    header.className = 'tab-header';
    const title = document.createElement('span');
    title.className = 'tab-title';
    title.textContent = tab.title || (/^https:\/\/gemini\.google\.com(?:\/|$)/i.test(String(tab.url || '')) ? 'Google Gemini' : 'Google AI Studio');
    header.appendChild(title);

    if (tab.is_bound) {
      const tag = document.createElement('span');
      tag.className = 'badge ok';
      tag.textContent = '監視中';
      header.appendChild(tag);
    } else if (tab.active) {
      const tag = document.createElement('span');
      tag.className = 'badge';
      tag.textContent = '表示中';
      header.appendChild(tag);
    }

    const urlEl = document.createElement('div');
    urlEl.className = 'tab-url';
    urlEl.textContent = tab.url || '';

    const actions = document.createElement('div');
    actions.className = 'tab-actions';

    const bindBtn = document.createElement('button');
    bindBtn.type = 'button';
    bindBtn.disabled = !connected;
    if (tab.is_bound) {
      bindBtn.className = 'btn-danger';
      bindBtn.textContent = '紐づけ解除';
      bindBtn.addEventListener('click', async () => {
        bindBtn.disabled = true;
        await sendRuntimeMessage({ type: 'AISKEL_UNBIND_TAB', tabId: tab.id, explicit: true });
        await refresh();
      });
    } else {
      bindBtn.className = 'btn-primary';
      bindBtn.textContent = 'VSCodeと紐づける';
      bindBtn.addEventListener('click', async () => {
        bindBtn.disabled = true;
        await sendRuntimeMessage({ type: 'AISKEL_BIND_TAB', tabId: tab.id });
        await refresh();
      });
    }

    const focusBtn = document.createElement('button');
    focusBtn.type = 'button';
    focusBtn.className = 'btn-secondary';
    focusBtn.textContent = '開く';
    focusBtn.addEventListener('click', async () => {
      await sendRuntimeMessage({ type: 'AISKEL_FOCUS_TAB', tabId: tab.id });
    });

    const configInferBtn = document.createElement('button');
    configInferBtn.type = 'button';
    configInferBtn.className = 'btn-config';
    configInferBtn.disabled = !connected;
    configInferBtn.textContent = '設定推論 (config.json) を実行';
    configInferBtn.addEventListener('click', async () => {
      configInferBtn.disabled = true;
      configInferBtn.textContent = '準備中...';
      errorBox.hidden = true;
      if (!tab.is_bound) {
        const bindRes = await sendRuntimeMessage({ type: 'AISKEL_BIND_TAB', tabId: tab.id });
        if (!bindRes || !bindRes.connected) {
          configInferBtn.textContent = '設定推論 (config.json) を実行';
          configInferBtn.disabled = !connected;
          errorBox.hidden = false;
          errorBox.textContent = (bindRes && bindRes.error) ? String(bindRes.error) : 'タブの紐づけに失敗しました';
          return;
        }
      }
      const res = await sendRuntimeMessage({ type: 'AISKEL_START_CONFIG_INFER', tabId: tab.id });
      if (res && res.ok) {
        configInferBtn.textContent = '送信を開始しました ✓';
        window.setTimeout(() => { refresh(); }, 1200);
      } else {
        configInferBtn.textContent = '設定推論 (config.json) を実行';
        configInferBtn.disabled = !connected;
        errorBox.hidden = false;
        errorBox.textContent = (res && res.error) ? String(res.error) : '設定推論の開始に失敗しました';
      }
    });

    const reverifyBtn = document.createElement('button');
    reverifyBtn.type = 'button';
    reverifyBtn.className = 'btn-reverify';
    reverifyBtn.disabled = !connected || !tab.is_bound;
    reverifyBtn.textContent = '応答を再検証';
    reverifyBtn.title = tab.is_bound
      ? '最新のAI応答を再スキャンしてパッチ適用・コマンド実行・引き継ぎを再試行します'
      : 'このタブを紐づけると再検証できます';
    reverifyBtn.addEventListener('click', async () => {
      reverifyBtn.disabled = true;
      reverifyBtn.textContent = '再検証中...';
      errorBox.hidden = true;
      const res = await sendRuntimeMessage({ type: 'AISKEL_REVERIFY_RESPONSE', tabId: tab.id });
      if (res && res.ok) {
        reverifyBtn.textContent = '再検証完了 ✓';
        window.setTimeout(() => { refresh(); }, 1200);
      } else {
        reverifyBtn.textContent = '応答を再検証';
        reverifyBtn.disabled = !connected || !tab.is_bound;
        errorBox.hidden = false;
        errorBox.textContent = (res && (res.error || res.message)) ? String(res.error || res.message) : '応答の再検証に失敗しました';
      }
    });

    actions.appendChild(bindBtn);
    actions.appendChild(focusBtn);
    actions.appendChild(reverifyBtn);
    actions.appendChild(configInferBtn);
    card.appendChild(header);
    card.appendChild(urlEl);
    card.appendChild(actions);
    tabList.appendChild(card);
  }
}
