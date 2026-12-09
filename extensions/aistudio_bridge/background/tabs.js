import {
  BRIDGE_PASTE_IDLE_POLL_MS,
  BRIDGE_PASTE_POLL_MS,
  bridgeRequest,
} from './config.js';
import { backgroundState } from './state.js';

export function isGeminiUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'gemini.google.com';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

export function getDefaultSiteTitle(urlStr) {
  return isGeminiUrl(urlStr) ? 'Google Gemini' : 'Google AI Studio';
}

export function resolveFallbackNewChatUrl(urlStr) {
  if (isGeminiUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const match = u.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
      return 'https://gemini.google.com' + (match ? match[1] : '') + '/app';
    } catch (_e) {
      return 'https://gemini.google.com/app';
    }
  }
  return 'https://aistudio.google.com/prompts/new_chat';
}

export function appendHandoffHash(urlStr, handoffId) {
  try {
    const u = new URL(urlStr);
    const raw = (u.hash || '').replace(/^#/, '');
    const parts = raw ? raw.split('&').filter((p) => p && !p.startsWith('aiskel_handoff=')) : [];
    parts.push('aiskel_handoff=' + encodeURIComponent(handoffId));
    u.hash = parts.join('&');
    return u.toString();
  } catch (_e) {
    const sep = urlStr.indexOf('#') === -1 ? '#' : '&';
    return urlStr + sep + 'aiskel_handoff=' + encodeURIComponent(handoffId);
  }
}

export function createTabPreservingContext(baseProps, senderTab, cb) {
  const fullProps = Object.assign({}, baseProps);
  if (senderTab) {
    if (senderTab.windowId != null) fullProps.windowId = senderTab.windowId;
    if (typeof senderTab.index === 'number') fullProps.index = senderTab.index + 1;
    if (senderTab.id != null) fullProps.openerTabId = senderTab.id;
    if (senderTab.cookieStoreId) fullProps.cookieStoreId = senderTab.cookieStoreId;
  }
  chrome.tabs.create(fullProps, (tab) => {
    if (!chrome.runtime.lastError && tab && tab.id != null) {
      cb(tab);
      return;
    }
    // cookieStoreId/openerTabId非対応や権限制約時は基本プロパティでフォールバック
    chrome.tabs.create(baseProps, (fallbackTab) => {
      if (chrome.runtime.lastError || !fallbackTab || fallbackTab.id == null) {
        cb(null);
        return;
      }
      cb(fallbackTab);
    });
  });
}

export function formatTabId(tabId) {
  const raw = String(tabId);
  return raw.startsWith('chrome-tab:') ? raw : ('chrome-tab:' + raw);
}

export function parseChromeTabId(tabIdStr) {
  if (typeof tabIdStr === 'number' && Number.isInteger(tabIdStr) && tabIdStr >= 0) {
    return tabIdStr;
  }
  if (typeof tabIdStr !== 'string') return null;
  const match = tabIdStr.trim().match(/^(?:chrome-tab:)?(\d+)$/);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isInteger(num) && num >= 0 ? num : null;
}

export function sendPasteToTab(numericTabId, paste) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.sendMessage(
        numericTabId,
        { type: 'AISKEL_BRIDGE_PASTE', paste },
        (resp) => {
          if (chrome.runtime.lastError) {
            resolve({ ok: false, error: chrome.runtime.lastError.message || 'sendMessage failed' });
            return;
          }
          resolve(resp && typeof resp === 'object' ? resp : { ok: true });
        }
      );
    } catch (err) {
      resolve({ ok: false, error: String(err) });
    }
  });
}

export function getTabStatusSafe(numericTabId) {
  return new Promise((resolve) => {
    try {
      chrome.tabs.get(numericTabId, (tab) => {
        if (chrome.runtime.lastError || !tab) {
          resolve(null);
          return;
        }
        resolve(tab);
      });
    } catch (_e) {
      resolve(null);
    }
  });
}

export async function sendPasteToTabWithRetry(numericTabId, paste) {
  let lastRes = { ok: false, error: 'sendMessage failed' };
  for (let attempt = 0; attempt < 3; attempt += 1) {
    lastRes = await sendPasteToTab(numericTabId, paste);
    if (lastRes && lastRes.ok) {
      return lastRes;
    }
    if (attempt < 2) {
      const tab = await getTabStatusSafe(numericTabId);
      if (!tab) {
        break;
      }
      const waitMs = tab.status === 'loading' ? 600 : 300;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return lastRes;
}

export async function drainPendingBridgePastes(hintTabId) {
  if (backgroundState.bridgePasteDrainInFlight) return;
  backgroundState.bridgePasteDrainInFlight = true;
  try {
    let targetTabId = typeof hintTabId === 'string' && hintTabId.trim() ? hintTabId.trim() : '';
    if (!targetTabId) {
      const statusRes = await bridgeRequest('/api/paste/status', 'GET');
      backgroundState.bridgePasteReachable = Boolean(statusRes && statusRes.reachable);
      if (!statusRes.connected || !statusRes.data || !statusRes.data.has_pending_paste) {
        return;
      }
      targetTabId = typeof statusRes.data.pending_paste_tab_id === 'string' && statusRes.data.pending_paste_tab_id.trim()
        ? statusRes.data.pending_paste_tab_id.trim()
        : (typeof statusRes.data.tab_id === 'string' ? statusRes.data.tab_id.trim() : '');
    }
    const numericTabId = parseChromeTabId(targetTabId);
    if (numericTabId === null) return;

    for (let i = 0; i < 5; i += 1) {
      const claimRes = await bridgeRequest('/api/paste/claim', 'POST', { tab_id: targetTabId });
      backgroundState.bridgePasteReachable = Boolean(claimRes && claimRes.reachable);
      if (!claimRes.connected || !claimRes.data || !claimRes.data.has_paste || !claimRes.data.paste) {
        break;
      }
      const sendRes = await sendPasteToTabWithRetry(numericTabId, claimRes.data.paste);
      if (!sendRes || !sendRes.ok) {
        break;
      }
      if (!claimRes.data.pending_count || claimRes.data.pending_count <= 0) {
        break;
      }
    }
  } catch (_err) {
    backgroundState.bridgePasteReachable = false;
  } finally {
    backgroundState.bridgePasteDrainInFlight = false;
  }
}

export function scheduleBridgePastePoll(delayMs) {
  if (backgroundState.bridgePastePollTimer !== null) {
    clearTimeout(backgroundState.bridgePastePollTimer);
    backgroundState.bridgePastePollTimer = null;
  }
  const waitMs = typeof delayMs === 'number' && delayMs >= 100
    ? delayMs
    : (backgroundState.bridgePasteReachable ? BRIDGE_PASTE_POLL_MS : BRIDGE_PASTE_IDLE_POLL_MS);
  backgroundState.bridgePastePollTimer = setTimeout(() => {
    backgroundState.bridgePastePollTimer = null;
    drainPendingBridgePastes('')
      .catch(() => {})
      .finally(() => {
        scheduleBridgePastePoll();
      });
  }, waitMs);
}

export function getSenderTabId(sender) {
  if (sender && sender.tab && sender.tab.id != null) {
    return formatTabId(sender.tab.id);
  }
  return '';
}

export function describeHandoffCommand(messageType, payload) {
  if (payload && typeof payload.command === 'string' && payload.command.trim()) {
    return payload.command.trim();
  }
  if (messageType === 'AISKEL_PATCH_HANDOFF') {
    const flags = (payload && payload.force ? ' -f' : '')
      + (payload && (payload.test || payload.run_tests || payload.auto_test) ? ' -T' : '');
    return 'aiskel a' + flags + ' (パッチ適用)';
  }
  if (messageType === 'AISKEL_SPLIT_HANDOFF') return 'aiskel split (分割処理)';
  if (messageType === 'AISKEL_ORGANIZE_HANDOFF') return 'aiskel organize (整理処理)';
  if (messageType === 'AISKEL_CONFIG_HANDOFF') return 'aiskel config (設定推論)';
  return 'aiskel handoff';
}

export function resolveTargetTab(message, sender, cb) {
  const explicitId = message && message.tabId != null ? message.tabId : (sender && sender.tab ? sender.tab.id : null);
  if (explicitId == null) {
    cb(null);
    return;
  }
  try {
    chrome.tabs.get(explicitId, (tab) => {
      if (chrome.runtime.lastError || !tab) {
        cb(sender && sender.tab ? sender.tab : { id: explicitId, title: message.tab_title || '', url: message.tab_url || '' });
        return;
      }
      cb(tab);
    });
  } catch (_e) {
    cb(sender && sender.tab ? sender.tab : { id: explicitId, title: message.tab_title || '', url: message.tab_url || '' });
  }
}
