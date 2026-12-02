      '.auto-tab-ctrl{display:inline-flex;align-items:center;gap:4px;padding:3px 5px;border-radius:8px;background:rgba(148,163,184,0.14);border:1px solid rgba(148,163,184,0.22);}',
      '.auto-tab-step{border:none;border-radius:5px;padding:4px 9px;font-size:14px;font-weight:700;line-height:1.2;background:rgba(148,163,184,0.24);color:#f8fafc;cursor:pointer;}',
      '.auto-tab-step:hover:not(:disabled){background:rgba(148,163,184,0.4);}',
      '.auto-tab-step:disabled{opacity:0.45;cursor:not-allowed;}',
      '.auto-tab-input{width:44px;padding:3px 4px;border-radius:5px;border:1px solid rgba(148,163,184,0.35);background:rgba(15,23,42,0.85);color:#f8fafc;font-size:14px;font-weight:600;text-align:center;-moz-appearance:textfield;}',
      '.auto-tab-input::-webkit-outer-spin-button,.auto-tab-input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}',
      '.auto-tab-input:disabled{opacity:0.55;cursor:not-allowed;}',
      '.cmd-box{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:10px;background:rgba(30,41,59,0.72);border:1px solid rgba(148,163,184,0.16);}',
      '.cmd-cwd{font-size:12px;color:#94a3b8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.cmd-row{display:flex;align-items:center;gap:6px;}',
      '.cmd-input{flex:1;min-width:0;padding:7px 10px;border-radius:6px;border:1px solid rgba(148,163,184,0.35);background:rgba(15,23,42,0.88);color:#f8fafc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;}',
      '.cmd-input:disabled{opacity:0.55;}',
      '.cmd-run-btn{padding:7px 12px;flex-shrink:0;}',
      '.cmd-result{display:flex;flex-direction:column;gap:4px;border-radius:8px;border:1px solid rgba(148,163,184,0.22);background:rgba(2,6,23,0.78);overflow:hidden;}',
      '.cmd-result-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;background:rgba(30,41,59,0.85);font-size:12px;}',
      '.cmd-status-ok{color:#86efac;font-weight:700;}',
      '.cmd-status-err{color:#fca5a5;font-weight:700;}',
      '.cmd-close-btn{border:none;background:transparent;color:#94a3b8;font-size:15px;line-height:1;padding:2px 6px;cursor:pointer;}',
      '.cmd-close-btn:hover{color:#fff;}',
      '.cmd-output{margin:0;padding:8px 10px;max-height:150px;overflow:auto;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.4;color:#e2e8f0;white-space:pre-wrap;word-break:break-all;}',
      '.btn-min{background:transparent;color:#94a3b8;padding:4px 8px;font-size:16px;line-height:1;flex-shrink:0;}',
      '.btn-min:hover{color:#fff;}',
      '.btn-hidden{display:none !important;}',
    ].join('');
    let sheetApplied = false;
    try {
      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
        const sheet = new CSSStyleSheet();
        if (typeof sheet.replaceSync === 'function') {
          sheet.replaceSync(cssText);
          shadow.adoptedStyleSheets = [sheet];
          // XrayWrapper環境での無音代入失敗を検出するため適用後の長さを検証
          if (shadow.adoptedStyleSheets && shadow.adoptedStyleSheets.length > 0) {
            sheetApplied = true;
          }
        }
      }
    } catch (_e) {}
    if (!sheetApplied) {
      const styleEl = document.createElement('style');
      styleEl.textContent = cssText;
      shadow.appendChild(styleEl);
    }
