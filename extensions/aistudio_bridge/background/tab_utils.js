import { AISTUDIO_TAB_PATTERNS, BRIDGE_PASTE_IDLE_POLL_MS, BRIDGE_PASTE_POLL_MS } from './constants.js';
import { bgState } from './runtime_state.js';
import { bridgeRequest } from './bridge_client.js';

export function isGeminiUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'gemini.google.com';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

export function isAiStudioUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  try {
    const u = new URL(urlStr);
    return u.protocol === 'https:' && u.hostname === 'aistudio.google.com';
  } catch (_e) {
    return /^https:\/\/aistudio\.google\.com(?:\/|$)/i.test(urlStr);
  }
}

export function isSupportedAiTabUrl(urlStr) {
  return Boolean(
    typeof urlStr === 'string' &&
    (isAiStudioUrl(urlStr) || isGeminiUrl(urlStr))
  );
}

export function isDefaultAiStudioNewChatUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.hostname !== 'aistudio.google.com' || u.search) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/' || path === '/prompts/new_chat';
  } catch (_e) {
    return /^https:\/\/aistudio\.google\.com(?:\/(?:prompts\/new_chat)?)?\/?(?:#.*)?$/i.test(trimmed);
  }
}

export function isBareGeminiAppUrl(urlStr) {
  if (typeof urlStr !== 'string') return false;
  const trimmed = urlStr.trim();
  if (!trimmed) return false;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'https:' || u.hostname !== 'gemini.google.com' || u.search) return false;
    const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
    return path === '/' || path === '/app';
  } catch (_e) {
    return /^https:\/\/gemini\.google\.com(?:\/app)?\/?(?:#.*)?$/i.test(trimmed);
  }
}

export function normalizeHandoffSite(rawSite) {
  if (typeof rawSite !== 'string') return '';
  const cleaned = rawSite.trim().toLowerCase();
  if (cleaned === 'gemini') return 'gemini';
  if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
    return 'aistudio';
  }
  return '';
}

export function inferHandoffSiteFromUrl(urlStr) {
  if (isGeminiUrl(urlStr)) return 'gemini';
  if (isAiStudioUrl(urlStr)) return 'aistudio';
  return '';
}

export function getDefaultSiteTitle(urlStr) {
  return isGeminiUrl(urlStr) ? 'Google Gemini' : 'Google AI Studio';
}

export function resolveFallbackNewChatUrl(urlStr, siteHint) {
  const normalizedSite = normalizeHandoffSite(siteHint);
  if (isGeminiUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const match = u.pathname.match(/^(\/u\/\d+)(?:\/|$)/);
      const target = new URL('https://gemini.google.com' + (match ? match[1] : '') + '/app');
      const authuser = u.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      }
      return target.toString();
    } catch (_e) {
      return 'https://gemini.google.com/app';
    }
  }
  if (normalizedSite === 'gemini') {
    return 'https://gemini.google.com/app';
  }
  if (isAiStudioUrl(urlStr)) {
    try {
      const u = new URL(urlStr);
      const target = new URL('https://aistudio.google.com/prompts/new_chat');
      const authuser = u.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      }
      return target.toString();
    } catch (_e) {}
  }
  return 'https://aistudio.google.com/prompts/new_chat';
}

export function resolveHandoffNewChatUrl(data, fallbackContext, senderUrl) {
  const dataObj = data && typeof data === 'object' ? data : {};
  const fbObj = typeof fallbackContext === 'string'
    ? { new_chat_url: fallbackContext }
    : (fallbackContext && typeof fallbackContext === 'object' ? fallbackContext : {});
  const dataNewUrl = typeof dataObj.new_chat_url === 'string' ? dataObj.new_chat_url.trim() : '';
  const fbNewUrl = typeof fbObj.new_chat_url === 'string' ? fbObj.new_chat_url.trim() : '';
  const dataSite = normalizeHandoffSite(dataObj.source_site);
  const fbSite = normalizeHandoffSite(fbObj.source_site);
  const dataSourceUrl = [dataObj.source_url, dataObj.tab_url, dataObj.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const fbSourceUrl = [fbObj.source_url, fbObj.tab_url, fbObj.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const cleanSenderUrl = typeof senderUrl === 'string' ? senderUrl.trim() : '';

  // 既定のAI Studio URLがフォールバック混入しても元Geminiサイトの判定を優先する
  const nonDefaultDataNewSite = dataNewUrl && !isDefaultAiStudioNewChatUrl(dataNewUrl)
    ? inferHandoffSiteFromUrl(dataNewUrl)
    : '';
  const nonDefaultFbNewSite = fbNewUrl && !isDefaultAiStudioNewChatUrl(fbNewUrl)
    ? inferHandoffSiteFromUrl(fbNewUrl)
    : '';

  const resolvedSite = dataSite
    || nonDefaultDataNewSite
    || inferHandoffSiteFromUrl(dataSourceUrl)
    || fbSite
    || nonDefaultFbNewSite
    || inferHandoffSiteFromUrl(fbSourceUrl)
    || inferHandoffSiteFromUrl(cleanSenderUrl)
    || inferHandoffSiteFromUrl(dataNewUrl)
    || inferHandoffSiteFromUrl(fbNewUrl)
    || 'aistudio';

  const accountUrlHint = [dataSourceUrl, fbSourceUrl, cleanSenderUrl]
    .find((u) => inferHandoffSiteFromUrl(u) === resolvedSite) || '';

  if (dataNewUrl && (!inferHandoffSiteFromUrl(dataNewUrl) || inferHandoffSiteFromUrl(dataNewUrl) === resolvedSite)) {
    if (resolvedSite === 'gemini' && isBareGeminiAppUrl(dataNewUrl) && accountUrlHint) {
      return resolveFallbackNewChatUrl(accountUrlHint, 'gemini');
    }
    return dataNewUrl;
  }
  if (fbNewUrl && (!inferHandoffSiteFromUrl(fbNewUrl) || inferHandoffSiteFromUrl(fbNewUrl) === resolvedSite)) {
    if (resolvedSite === 'gemini' && isBareGeminiAppUrl(fbNewUrl) && accountUrlHint) {
      return resolveFallbackNewChatUrl(accountUrlHint, 'gemini');
    }
    return fbNewUrl;
  }
  return resolveFallbackNewChatUrl(accountUrlHint, resolvedSite);
}

export function attachSenderSiteMetadata(payload, message, sender) {
  if (!payload || typeof payload !== 'object') return payload;
  const msg = message && typeof message === 'object' ? message : {};
  for (const [snake, camel] of [
    ['source_site', 'sourceSite'],
    ['source_url', 'sourceUrl'],
    ['tab_url', 'tabUrl'],
    ['new_chat_url', 'newChatUrl'],
  ]) {
    const curVal = typeof payload[snake] === 'string' ? payload[snake].trim() : '';
    if (!curVal) {
      const cand = [payload[camel], msg[snake], msg[camel]].find((v) => typeof v === 'string' && v.trim());
      if (cand) {
        payload[snake] = cand.trim();
      }
    }
    delete payload[camel];
  }
  if ((typeof payload.url !== 'string' || !payload.url.trim()) && typeof msg.url === 'string' && msg.url.trim()) {
    payload.url = msg.url.trim();
  }
  const rawSenderUrl = (sender && sender.tab && (sender.tab.url || sender.tab.pendingUrl)) || '';
  const cleanSenderUrl = typeof rawSenderUrl === 'string' ? rawSenderUrl.trim() : '';
  if (cleanSenderUrl && inferHandoffSiteFromUrl(cleanSenderUrl)) {
    if (typeof payload.tab_url !== 'string' || !payload.tab_url.trim()) {
      payload.tab_url = cleanSenderUrl;
    }
    if (typeof payload.source_url !== 'string' || !payload.source_url.trim()) {
      payload.source_url = cleanSenderUrl;
    }
  }
  const explicitSite = normalizeHandoffSite(payload.source_site);
  if (explicitSite) {
    payload.source_site = explicitSite;
  } else {
    delete payload.source_site;
  }
  const urlCandidate = [payload.source_url, payload.tab_url, payload.url]
    .find((v) => typeof v === 'string' && v.trim()) || '';
  const urlSite = inferHandoffSiteFromUrl(urlCandidate);
  const rawNewUrl = typeof payload.new_chat_url === 'string' ? payload.new_chat_url.trim() : '';
  const nonDefaultNewSite = rawNewUrl && !isDefaultAiStudioNewChatUrl(rawNewUrl)
    ? inferHandoffSiteFromUrl(rawNewUrl)
    : '';
  const resolvedSite = explicitSite || nonDefaultNewSite || urlSite;
  if (resolvedSite && !payload.source_site) {
    payload.source_site = resolvedSite;
  }
  if (resolvedSite === 'gemini' && rawNewUrl && isDefaultAiStudioNewChatUrl(rawNewUrl)) {
    payload.new_chat_url = resolveFallbackNewChatUrl(urlCandidate, 'gemini');
  }
  return payload;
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
  if (bgState.bridgePasteDrainInFlight) return;
  bgState.bridgePasteDrainInFlight = true;
  try {
    let targetTabId = typeof hintTabId === 'string' && hintTabId.trim() ? hintTabId.trim() : '';
    if (!targetTabId) {
      const statusRes = await bridgeRequest('/api/paste/status', 'GET');
      bgState.bridgePasteReachable = Boolean(statusRes && statusRes.reachable);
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
      bgState.bridgePasteReachable = Boolean(claimRes && claimRes.reachable);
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
    bgState.bridgePasteReachable = false;
  } finally {
    bgState.bridgePasteDrainInFlight = false;
  }
}

export function scheduleBridgePastePoll(delayMs) {
  if (bgState.bridgePastePollTimer !== null) {
    clearTimeout(bgState.bridgePastePollTimer);
    bgState.bridgePastePollTimer = null;
  }
  const waitMs = typeof delayMs === 'number' && delayMs >= 100
    ? delayMs
    : (bgState.bridgePasteReachable ? BRIDGE_PASTE_POLL_MS : BRIDGE_PASTE_IDLE_POLL_MS);
  bgState.bridgePastePollTimer = setTimeout(() => {
    bgState.bridgePastePollTimer = null;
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

export function sendRuntimeMessageSafe(msgPayload) {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      const maybePromise = chrome.runtime.sendMessage(msgPayload, () => {
        if (typeof chrome !== 'undefined' && chrome.runtime) {
          void chrome.runtime.lastError;
        }
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
      return;
    }
    if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.sendMessage === 'function') {
      Promise.resolve(browser.runtime.sendMessage(msgPayload)).catch(() => {});
    }
  } catch (_e) {}
}

export function sendMessageToTabSafe(numericTabId, message) {
  return new Promise((resolve) => {
    if (typeof numericTabId !== 'number' || !Number.isInteger(numericTabId) || numericTabId < 0) {
      resolve({ ok: false, error: '有効なタブIDを指定してください' });
      return;
    }
    const formatTabSendError = (rawErr) => {
      const detail = String(rawErr || '対象タブへ送信できませんでした');
      return '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + detail + ')';
    };
    const dispatchToTab = () => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      try {
        const hasChromeTabs = typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function';
        const hasBrowserTabs = typeof browser !== 'undefined' && browser.tabs && typeof browser.tabs.sendMessage === 'function';
        if (!hasChromeTabs && hasBrowserTabs) {
          Promise.resolve(browser.tabs.sendMessage(numericTabId, message))
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
          return;
        }
        if (!hasChromeTabs) {
          finish({ ok: false, error: 'tabs.sendMessage API が利用できません' });
          return;
        }
        const maybePromise = chrome.tabs.sendMessage(numericTabId, message, (resp) => {
          const lastErr = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.lastError : null;
          if (lastErr) {
            finish({ ok: false, unreachable_tab: true, error: formatTabSendError(lastErr.message) });
            return;
          }
          if (resp && typeof resp === 'object') {
            finish(Object.assign({ ok: resp.ok !== false }, resp));
            return;
          }
          finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
        }
      } catch (err) {
        finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
      }
    };
    if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.get === 'function') {
      getTabStatusSafe(numericTabId)
        .then((tab) => {
          if (!tab) {
            resolve({ ok: false, tab_missing: true, error: '対象タブが見つかりません（閉じられた可能性があります）' });
            return;
          }
          dispatchToTab();
        })
        .catch(() => dispatchToTab());
      return;
    }
    dispatchToTab();
  });
}

export function queryAiTabsSafe(extraQuery) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
        resolve([]);
        return;
      }
      const queryInfo = Object.assign({ url: AISTUDIO_TAB_PATTERNS }, extraQuery || {});
      chrome.tabs.query(queryInfo, (tabs) => {
        if ((chrome.runtime && chrome.runtime.lastError) || !Array.isArray(tabs)) {
          resolve([]);
          return;
        }
        resolve(tabs.filter((t) => t && t.id != null));
      });
    } catch (_e) {
      resolve([]);
    }
  });
}
