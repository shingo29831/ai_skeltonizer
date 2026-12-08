  let activeErrorHost = null;
  function copyTextToClipboard(text) {
    const value = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value).then(() => true).catch(() => fallbackCopyText(value));
    }
    return Promise.resolve(fallbackCopyText(value));
  }

  function fallbackCopyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      const ok = Boolean(document.execCommand && document.execCommand('copy'));
      ta.remove();
      return ok;
    } catch (_e) {
      return false;
    }
  }

  function clearErrorPanel() {
    if (activeErrorHost && activeErrorHost.parentElement) {
      activeErrorHost.remove();
    }
    activeErrorHost = null;
  }

  function showErrorPanel(title, detail, copyText) {
    const parent = document.body || document.documentElement;
    if (!parent) return;
    clearErrorPanel();
    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    const bottomOffset = (typeof getBindingUiBottomOffsetPx === 'function' ? getBindingUiBottomOffsetPx(12) : (hasBindingTransport ? 84 : 20)) + 'px';
    const shadow = host.attachShadow({ mode: 'open' });
    applyShadowCss(shadow, [
      ':host{all:initial !important;position:fixed !important;top:auto !important;left:auto !important;right:16px !important;bottom:' + bottomOffset + ' !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;width:auto !important;height:auto !important;margin:0 !important;padding:0 !important;border:0 !important;background:transparent !important;transform:none !important;pointer-events:auto !important;font-family:system-ui,-apple-system,sans-serif !important;}',
      '.err-card{width:min(420px,calc(100vw - 32px));border-radius:10px;background:rgba(30,15,20,0.96);color:#fef2f2;border:1px solid rgba(248,113,113,0.55);box-shadow:0 10px 28px rgba(0,0,0,0.45);overflow:hidden;backdrop-filter:blur(8px);}',
      '.err-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:rgba(185,28,28,0.85);font-size:12px;font-weight:700;}',
      '.err-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.err-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;}',
      '.err-btn{border:none;border-radius:5px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.18);color:#fff;}',
      '.err-btn:hover{background:rgba(255,255,255,0.28);}',
      '.err-btn-copy{background:#f8fafc;color:#7f1d1d;}',
      '.err-btn-copy:hover{background:#e2e8f0;}',
      '.err-body{padding:10px 12px;font-size:12px;line-height:1.45;max-height:180px;overflow-y:auto;white-space:pre-wrap;word-break:break-word;user-select:text;-webkit-user-select:text;color:#fee2e2;}',
    ].join(''));
    const card = document.createElement('div');
    card.className = 'err-card';
    const head = document.createElement('div');
    head.className = 'err-head';
    const titleEl = document.createElement('span');
    titleEl.className = 'err-title';
    titleEl.textContent = String(title || 'aiskel エラー');
    const actions = document.createElement('div');
    actions.className = 'err-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'err-btn err-btn-copy';
    copyBtn.textContent = 'コピー';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'err-btn';
    closeBtn.title = '閉じる';
    closeBtn.textContent = '×';
    actions.appendChild(copyBtn);
    actions.appendChild(closeBtn);
    head.appendChild(titleEl);
    head.appendChild(actions);
    const body = document.createElement('div');
    body.className = 'err-body';
    const detailStr = String(detail || '');
    body.textContent = detailStr;
    card.appendChild(head);
    card.appendChild(body);
    shadow.appendChild(card);
    const fullCopy = String(copyText || (String(title || '') + '\n' + detailStr)).trim();
    copyBtn.addEventListener('click', () => {
      copyTextToClipboard(fullCopy).then((ok) => {
        copyBtn.textContent = ok ? 'コピー完了 ✓' : 'コピー失敗';
        window.setTimeout(() => { copyBtn.textContent = 'コピー'; }, 1800);
      });
    });
    closeBtn.addEventListener('click', () => clearErrorPanel());
    parent.appendChild(host);
    activeErrorHost = host;
  }
