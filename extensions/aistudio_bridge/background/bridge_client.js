import { BRIDGE_CONFIG_FILE, DEFAULT_BASE_ACTION_TITLE } from './constants.js';
import { bgState } from './runtime_state.js';

export function normalizeBridgeBaseUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  return rawUrl.trim().replace(/\/+$/, '');
}

export function ensureBridgeConfigLoaded() {
  if (bgState.bridgeConfigLoadPromise) {
    return bgState.bridgeConfigLoadPromise;
  }
  bgState.bridgeConfigLoadPromise = (async () => {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
        return;
      }
      const configUrl = chrome.runtime.getURL(BRIDGE_CONFIG_FILE);
      const res = await fetch(configUrl, { cache: 'no-store' });
      if (!res || !res.ok) return;
      const cfg = await res.json();
      if (!cfg || typeof cfg !== 'object') return;
      const loadedUrl = normalizeBridgeBaseUrl(cfg.bridgeBaseUrl || cfg.bridge_base_url);
      if (loadedUrl) {
        bgState.bridgeBaseUrl = loadedUrl;
      } else if (cfg.bridgeHost || cfg.bridgePort) {
        const h = String(cfg.bridgeHost || '127.0.0.1').trim() || '127.0.0.1';
        const p = Number(cfg.bridgePort) || 18765;
        bgState.bridgeBaseUrl = 'http://' + h + ':' + p;
      }
      const rawToken = cfg.bridgeToken !== undefined ? cfg.bridgeToken : cfg.bridge_token;
      if (typeof rawToken === 'string') {
        bgState.bridgeToken = rawToken.trim();
      }
      const rawTitle = cfg.baseActionTitle !== undefined ? cfg.baseActionTitle : cfg.base_action_title;
      if (typeof rawTitle === 'string' && rawTitle.trim()) {
        bgState.baseActionTitle = rawTitle.trim();
      } else if (cfg.bridgePort && Number(cfg.bridgePort) !== 18765) {
        bgState.baseActionTitle = DEFAULT_BASE_ACTION_TITLE + ' (:' + Number(cfg.bridgePort) + ')';
      }
    } catch (_err) {
      // 設定ファイル未読込時はデフォルト値へフォールバック
    }
  })();
  return bgState.bridgeConfigLoadPromise;
}

export async function bridgeRequest(path, method, bodyObj) {
  await ensureBridgeConfigLoaded();
  const headers = {};
  if (bgState.bridgeToken) {
    headers['X-Aiskel-Token'] = bgState.bridgeToken;
  }
  const init = { method, headers };
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyObj);
  }
  const res = await fetch(bgState.bridgeBaseUrl + path, init);
  const data = await res.json().catch(() => ({}));
  const apiOk = res.status >= 200 && res.status < 300 && Boolean(data && data.ok === true);
  return {
    reachable: true,
    connected: apiOk,
    status: res.status,
    data,
    error: apiOk ? '' : String((data && data.message) || ('HTTP ' + res.status)),
  };
}
