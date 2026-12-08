      __TAB_BINDING_UI_TAIL_CSS_ENTRIES__
    ].join('\n');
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
