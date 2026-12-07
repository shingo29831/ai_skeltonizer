      '.auto-tab-ctrl{display:inline-flex;align-items:center;gap:4px;padding:3px 5px;border-radius:8px;background:var(--aiskel-step-ctrl-bg);border:1px solid var(--aiskel-step-ctrl-border);}',
      '.auto-tab-step{border:none;border-radius:5px;padding:4px 9px;font-size:14px;font-weight:700;line-height:1.2;background:var(--aiskel-step-btn-bg);color:var(--aiskel-text);cursor:pointer;}',
      '.auto-tab-step:hover:not(:disabled){background:var(--aiskel-step-btn-hover-bg);}',
      '.auto-tab-step:disabled{opacity:0.45;cursor:not-allowed;}',
      '.auto-tab-input{width:44px;padding:3px 4px;border-radius:5px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-step-input-bg);color:var(--aiskel-text);font-size:14px;font-weight:600;text-align:center;-moz-appearance:textfield;}',
      '.auto-tab-input::-webkit-outer-spin-button,.auto-tab-input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}',
      '.auto-tab-input:disabled{opacity:0.55;cursor:not-allowed;}',
      '.mode-ctrl{display:inline-flex;align-items:center;gap:4px;padding:3px 5px;border-radius:8px;background:var(--aiskel-step-ctrl-bg);border:1px solid var(--aiskel-step-ctrl-border);}',
      '.mode-step{padding:3px 7px;font-size:11px;line-height:1.2;}',
      '.mode-pill{min-width:92px;padding:3px 8px;border-radius:5px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-step-input-bg);color:var(--aiskel-text);font-size:12px;font-weight:700;text-align:center;white-space:nowrap;user-select:none;}',
      '.mode-pill.is-coding{border-color:rgba(59,130,246,0.55);background:rgba(37,99,235,0.16);color:#93c5fd;}',
      '.mode-pill.is-slide{border-color:rgba(168,85,247,0.6);background:rgba(147,51,234,0.2);color:#d8b4fe;}',
      ':host([data-aiskel-theme="light"]) .mode-pill.is-coding{color:#1d4ed8;background:rgba(37,99,235,0.12);}',
      ':host([data-aiskel-theme="light"]) .mode-pill.is-slide{color:#7e22ce;background:rgba(147,51,234,0.12);}',
      '.cmd-box{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:10px;background:var(--aiskel-surface-bg);border:1px solid var(--aiskel-surface-border);}',
      '.cmd-cwd{font-size:12px;color:var(--aiskel-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.cmd-row{display:flex;align-items:center;gap:6px;}',
      '.cmd-input{flex:1;min-width:0;padding:7px 10px;border-radius:6px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-input-bg);color:var(--aiskel-text);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;}',
      '.cmd-input:disabled{opacity:0.55;}',
      '.cmd-run-btn{padding:7px 12px;flex-shrink:0;}',
      '.cmd-result{display:flex;flex-direction:column;gap:4px;border-radius:8px;border:1px solid var(--aiskel-cmd-result-border);background:var(--aiskel-cmd-result-bg);overflow:hidden;}',
      '.cmd-result-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;background:var(--aiskel-cmd-result-head-bg);font-size:12px;}',
      '.cmd-status-ok{color:var(--aiskel-cmd-status-ok);font-weight:700;}',
      '.cmd-status-err{color:var(--aiskel-cmd-status-err);font-weight:700;}',
      '.cmd-close-btn{border:none;background:transparent;color:var(--aiskel-text-dim);font-size:15px;line-height:1;padding:2px 6px;cursor:pointer;}',
      '.cmd-close-btn:hover{color:var(--aiskel-hover-text);}',
      '.cmd-output{margin:0;padding:8px 10px;max-height:150px;overflow:auto;overscroll-behavior:contain;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.4;color:var(--aiskel-cmd-output-text);white-space:pre-wrap;word-break:break-all;}',
      '.btn-settings{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:6px;background:transparent;color:var(--aiskel-text-dim);line-height:1;flex-shrink:0;}',
      '.btn-settings svg{display:block;pointer-events:none;}',
      '.btn-settings:hover:not(:disabled){background:var(--aiskel-chip-bg);color:var(--aiskel-hover-text);}',
      '.btn-settings:focus-visible{outline:2px solid #60a5fa;outline-offset:1px;}',
      '.btn-min{background:transparent;color:var(--aiskel-text-dim);padding:4px 8px;font-size:16px;line-height:1;flex-shrink:0;}',
      '.btn-min:hover{color:var(--aiskel-hover-text);}',
      '.btn-hidden{display:none !important;}',
      // Geminiの固定上部ヘッダーや狭い画面幅での重なりを回避
      ':host([data-aiskel-host="gemini"]) .panel{max-height:calc(100vh - 88px);max-height:calc(100dvh - 88px);}',
      '@media (max-width:600px){:host([data-aiskel-host="gemini"]){right:10px !important;bottom:10px !important;}:host([data-aiskel-host="gemini"]) .panel{width:calc(100vw - 20px);max-width:calc(100vw - 20px);max-height:calc(100vh - 76px);max-height:calc(100dvh - 76px);}:host([data-aiskel-host="gemini"]) .pill{max-width:calc(100vw - 20px);}}',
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
    try {
      const hostEl = shadow && shadow.host ? shadow.host : null;
      const hostname = (typeof location !== 'undefined' && location && location.hostname) ? String(location.hostname) : '';
      if (hostEl && /(^|\.)gemini\.google\.com$/i.test(hostname)) {
        hostEl.setAttribute('data-aiskel-host', 'gemini');
        const parseLuminanceTheme = function (el) {
          if (!el || typeof getComputedStyle !== 'function') return '';
          try {
            const bg = getComputedStyle(el).backgroundColor || '';
            const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
            if (!m) return '';
            if (m[4] !== undefined && parseFloat(m[4]) <= 0.1) return '';
            const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
            return lum < 0.5 ? 'dark' : 'light';
          } catch (_e) {
            return '';
          }
        };
        const resolveGeminiTheme = function () {
          const docEl = document.documentElement;
          const bodyEl = document.body;
          const targets = [bodyEl, docEl];
          for (let i = 0; i < targets.length; i += 1) {
            const el = targets[i];
            if (!el) continue;
            if (el.classList && el.classList.contains('dark-theme')) return 'dark';
            if (el.classList && el.classList.contains('light-theme')) return 'light';
            const attrTheme = el.getAttribute && (el.getAttribute('data-theme') || el.getAttribute('data-color-scheme') || el.getAttribute('data-color-mode') || '');
            if (/^dark$/i.test(attrTheme)) return 'dark';
            if (/^light$/i.test(attrTheme)) return 'light';
          }
          const surfaceEls = [bodyEl, docEl, document.querySelector('chat-app'), document.querySelector('bard-sidenav-content')];
          for (let i = 0; i < surfaceEls.length; i += 1) {
            const detected = parseLuminanceTheme(surfaceEls[i]);
            if (detected) return detected;
          }
          if (typeof getComputedStyle === 'function') {
            for (let i = 0; i < targets.length; i += 1) {
              const el = targets[i];
              if (!el) continue;
              try {
                const cs = (getComputedStyle(el).colorScheme || '').trim();
                if (/^dark$/i.test(cs)) return 'dark';
                if (/^light$/i.test(cs)) return 'light';
              } catch (_e) {}
            }
          }
          if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
          }
          return 'light';
        };
        const syncGeminiTheme = function () {
          const nextTheme = resolveGeminiTheme();
          if (hostEl.getAttribute('data-aiskel-theme') !== nextTheme) {
            hostEl.setAttribute('data-aiskel-theme', nextTheme);
          }
        };
        syncGeminiTheme();
        if (hostEl.getAttribute('data-aiskel-theme-sync') !== '1') {
          hostEl.setAttribute('data-aiskel-theme-sync', '1');
          let observer = null;
          let mql = null;
          let onMqlChange = null;
          let bodyObserved = false;
          const cleanup = function () {
            if (observer) {
              try { observer.disconnect(); } catch (_e) {}
              observer = null;
            }
            if (mql && onMqlChange) {
              try {
                if (typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onMqlChange);
                else if (typeof mql.removeListener === 'function') mql.removeListener(onMqlChange);
              } catch (_e) {}
              onMqlChange = null;
            }
          };
          // SPAによる一時除去後のensureMounted再マウントで監視を失わないよう置換時のみ解除
          const isSuperseded = function () {
            if (hostEl.isConnected || typeof document.querySelectorAll !== 'function') return false;
            const existing = document.querySelectorAll('[data-aiskel-binding-ui="true"]');
            for (let i = 0; i < existing.length; i += 1) {
              if (existing[i] !== hostEl) return true;
            }
            return false;
          };
          const handleMutation = function () {
            if (isSuperseded()) {
              cleanup();
              return;
            }
            if (!bodyObserved && document.body && observer) {
              bodyObserved = true;
              try { observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'] }); } catch (_e) {}
            }
            syncGeminiTheme();
          };
          if (typeof MutationObserver === 'function') {
            observer = new MutationObserver(handleMutation);
            if (document.documentElement) {
              try { observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'], childList: !document.body }); } catch (_e) {}
            }
            if (document.body) {
              bodyObserved = true;
              try { observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'] }); } catch (_e) {}
            }
          }
          if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            mql = window.matchMedia('(prefers-color-scheme: dark)');
            onMqlChange = function () {
              if (isSuperseded()) {
                cleanup();
                return;
              }
              syncGeminiTheme();
            };
            try {
              if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onMqlChange);
              else if (typeof mql.addListener === 'function') mql.addListener(onMqlChange);
            } catch (_e) {}
          }
          if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
            document.addEventListener('DOMContentLoaded', handleMutation, { once: true });
          }
        }
      }
    } catch (_e) {}
