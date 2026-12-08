export const DEFAULT_BRIDGE_HOST = '127.0.0.1';
export const DEFAULT_BRIDGE_PORT = 18765;
export const DEFAULT_BRIDGE_BASE_URL = `http://${DEFAULT_BRIDGE_HOST}:${DEFAULT_BRIDGE_PORT}`;
export const DEFAULT_ACTION_TITLE = 'aiskel AI Studio Bridge';

export const ALLOW_REORGANIZE_STORAGE_KEY = 'aiskel_allow_reorganize';
export const ALLOW_REORGANIZE_DIRTY_KEY = 'aiskel_allow_reorganize_dirty';
export const APP_MODE_STORAGE_KEY = 'aiskel_app_mode';
export const APP_MODE_DIRTY_KEY = 'aiskel_app_mode_dirty';
export const DEFAULT_APP_MODE = 'coding';
export const SUPPORTED_APP_MODES = ['coding', 'slide'];
export const APP_MODE_LABELS = {
  coding: 'コーディング',
  slide: 'スライド作成',
};

export const AUTO_VERSION_ENABLED_STORAGE_KEY = 'aiskel_auto_version_enabled';
export const AUTO_VERSION_PATH_STORAGE_KEY = 'aiskel_auto_version_path';
export const AUTO_VERSION_DIRTY_KEY = 'aiskel_auto_version_dirty';
export const DEFAULT_AUTO_VERSION_ENABLED = false;
export const DEFAULT_VERSION_FILE_PATH = '.aiskel/version.txt';

export const AISTUDIO_TAB_PATTERNS = [
  'https://aistudio.google.com/*',
  'https://gemini.google.com/*',
];

export const BRIDGE_PASTE_POLL_MS = 800;
export const BRIDGE_PASTE_IDLE_POLL_MS = 3000;

let cachedBridgeConfig = null;
let bridgeConfigPromise = null;

function buildActionTitle(port) {
  const numPort = Number(port);
  if (!Number.isFinite(numPort) || numPort === DEFAULT_BRIDGE_PORT) {
    return DEFAULT_ACTION_TITLE;
  }
  return `${DEFAULT_ACTION_TITLE} (:${numPort})`;
}

export function getBaseActionTitle() {
  if (cachedBridgeConfig && cachedBridgeConfig.baseActionTitle) {
    return cachedBridgeConfig.baseActionTitle;
  }
  return DEFAULT_ACTION_TITLE;
}

export async function loadBridgeConfig() {
  if (cachedBridgeConfig) {
    return cachedBridgeConfig;
  }
  if (!bridgeConfigPromise) {
    bridgeConfigPromise = (async () => {
      const fallback = {
        bridgeHost: DEFAULT_BRIDGE_HOST,
        bridgePort: DEFAULT_BRIDGE_PORT,
        bridgeBaseUrl: DEFAULT_BRIDGE_BASE_URL,
        bridgeToken: '',
        baseActionTitle: DEFAULT_ACTION_TITLE,
      };
      try {
        if (typeof chrome === 'undefined' || !chrome.runtime || typeof chrome.runtime.getURL !== 'function') {
          cachedBridgeConfig = fallback;
          return fallback;
        }
        const configUrl = chrome.runtime.getURL('bridge_config.json');
        const res = await fetch(configUrl, { cache: 'no-store' });
        if (!res.ok) {
          cachedBridgeConfig = fallback;
          return fallback;
        }
        const raw = await res.json();
        const port = Number(raw && raw.bridgePort) || DEFAULT_BRIDGE_PORT;
        const baseUrl = typeof (raw && raw.bridgeBaseUrl) === 'string' && raw.bridgeBaseUrl.trim()
          ? raw.bridgeBaseUrl.trim().replace(/\/+$/, '')
          : DEFAULT_BRIDGE_BASE_URL;
        const token = typeof (raw && raw.bridgeToken) === 'string' ? raw.bridgeToken : '';
        cachedBridgeConfig = {
          bridgeHost: typeof (raw && raw.bridgeHost) === 'string' && raw.bridgeHost.trim()
            ? raw.bridgeHost.trim()
            : DEFAULT_BRIDGE_HOST,
          bridgePort: port,
          bridgeBaseUrl: baseUrl,
          bridgeToken: token,
          baseActionTitle: buildActionTitle(port),
        };
        return cachedBridgeConfig;
      } catch (_err) {
        cachedBridgeConfig = fallback;
        return fallback;
      }
    })();
  }
  return bridgeConfigPromise;
}

export async function bridgeRequest(path, method, bodyObj) {
  const cfg = await loadBridgeConfig();
  const headers = {};
  if (cfg.bridgeToken) {
    headers['X-Aiskel-Token'] = cfg.bridgeToken;
  }
  const init = { method, headers };
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(bodyObj);
  }
  const res = await fetch(cfg.bridgeBaseUrl + path, init);
  const data = await res.json().catch(() => ({}));
  const apiOk = res.status >= 200 && res.status < 300 && Boolean(data && data.ok === true);
  return {
    reachable: true,
    connected: apiOk,
    status: res.status,
    data,
    error: apiOk ? '' : String((data && data.message) || (`HTTP ${res.status}`)),
  };
}
