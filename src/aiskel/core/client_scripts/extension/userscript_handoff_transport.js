const USERSCRIPT_HANDOFF_KEY = 'aiskel_userscript_pending_handoff';
const USERSCRIPT_HANDOFF_TTL_MS = 120000;

function readPendingUserscriptHandoffId() {
  const rawHash = (window.location.hash || '').replace(/^#/, '');
  if (rawHash) {
    for (const part of rawHash.split('&')) {
      if (part.startsWith('aiskel_handoff=')) {
        let hid = part.slice('aiskel_handoff='.length);
        try { hid = decodeURIComponent(hid); } catch (_e) {}
        if (hid) {
          try {
            window.sessionStorage.setItem(USERSCRIPT_HANDOFF_KEY, JSON.stringify({ handoff_id: hid, created_at: Date.now() }));
          } catch (_e) {}
          return hid;
        }
      }
    }
  }
  try {
    const raw = window.sessionStorage.getItem(USERSCRIPT_HANDOFF_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (parsed && parsed.handoff_id && (Date.now() - Number(parsed.created_at || 0)) <= USERSCRIPT_HANDOFF_TTL_MS) {
      return String(parsed.handoff_id);
    }
    window.sessionStorage.removeItem(USERSCRIPT_HANDOFF_KEY);
  } catch (_e) {}
  return '';
}

function clearPendingUserscriptHandoffMarker() {
  try { window.sessionStorage.removeItem(USERSCRIPT_HANDOFF_KEY); } catch (_e) {}
  try {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (!rawHash) return;
    const kept = rawHash.split('&').filter((part) => part && !part.startsWith('aiskel_handoff='));
    const nextHash = kept.length ? '#' + kept.join('&') : '';
    window.history.replaceState(null, '', window.location.pathname + window.location.search + nextHash);
  } catch (_e) {}
}

function appendUserscriptHandoffHash(baseUrl, handoffId) {
  try {
    const u = new URL(baseUrl);
    const raw = (u.hash || '').replace(/^#/, '');
    const kept = raw ? raw.split('&').filter((p) => p && !p.startsWith('aiskel_handoff=')) : [];
    kept.push('aiskel_handoff=' + encodeURIComponent(handoffId));
    u.hash = kept.join('&');
    return u.toString();
  } catch (_e) {
    const sep = baseUrl.indexOf('#') === -1 ? '#' : '&';
    return baseUrl + sep + 'aiskel_handoff=' + encodeURIComponent(handoffId);
  }
}

function normalizeUserscriptHandoffSite(rawSite) {
  if (typeof rawSite !== 'string') return '';
  const cleaned = rawSite.trim().toLowerCase();
  if (cleaned === 'gemini') return 'gemini';
  if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
    return 'aistudio';
  }
  return '';
}

function inferUserscriptHandoffSiteFromUrl(urlStr) {
  if (typeof urlStr !== 'string') return '';
  const trimmed = urlStr.trim();
  if (!trimmed) return '';
  try {
    const u = new URL(trimmed);
    if (u.protocol === 'https:' && u.hostname === 'gemini.google.com') return 'gemini';
    if (u.protocol === 'https:' && u.hostname === 'aistudio.google.com') return 'aistudio';
  } catch (_e) {
    if (/^https:\/\/gemini\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'gemini';
    if (/^https:\/\/aistudio\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'aistudio';
  }
  return '';
}

function isUserscriptDefaultAiStudioNewChatUrl(urlStr) {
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

function isUserscriptBareGeminiAppUrl(urlStr) {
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

function resolveUserscriptSameSiteNewChatUrl(urlStr, siteHint) {
  const urlSite = inferUserscriptHandoffSiteFromUrl(urlStr);
  const site = normalizeUserscriptHandoffSite(siteHint) || urlSite;
  if (!site) return '';
  if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
    const built = buildSameAccountNewChatUrl(urlStr);
    if (inferUserscriptHandoffSiteFromUrl(built) === site) {
      return built;
    }
  }
  const basePath = site === 'gemini' ? '/app' : '/prompts/new_chat';
  const origin = site === 'gemini' ? 'https://gemini.google.com' : 'https://aistudio.google.com';
  if (urlSite === site) {
    try {
      const u = new URL(urlStr);
      const match = (u.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
      const target = new URL(origin + (match ? match[1] : '') + basePath);
      const authuser = u.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      }
      return target.toString();
    } catch (_e) {}
  }
  return origin + basePath;
}

function enrichUserscriptHandoffPayload(payload) {
  const out = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? Object.assign({}, payload)
    : {};
  const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
    ? window.location.href.trim()
    : '';
  const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
    ? window.location.hostname.trim().toLowerCase()
    : '';
  const hostSite = currentHost === 'gemini.google.com'
    ? 'gemini'
    : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
  const currentUrlSite = inferUserscriptHandoffSiteFromUrl(currentUrl);
  const currentSite = currentUrlSite || hostSite;
  for (const [snake, camel] of [
    ['source_site', 'sourceSite'],
    ['source_url', 'sourceUrl'],
    ['tab_url', 'tabUrl'],
    ['new_chat_url', 'newChatUrl'],
  ]) {
    const curVal = typeof out[snake] === 'string' ? out[snake].trim() : '';
    if (!curVal && typeof out[camel] === 'string' && out[camel].trim()) {
      out[snake] = out[camel].trim();
    }
    delete out[camel];
  }
  if (currentUrlSite && currentUrl) {
    if (typeof out.source_url !== 'string' || !out.source_url.trim()) out.source_url = currentUrl;
    if (typeof out.tab_url !== 'string' || !out.tab_url.trim()) out.tab_url = currentUrl;
  } else if (currentUrl && hostSite && (typeof out.tab_url !== 'string' || !out.tab_url.trim())) {
    out.tab_url = currentUrl;
  }
  const explicitSite = normalizeUserscriptHandoffSite(out.source_site);
  const rawUrlCandidates = [out.source_url, out.tab_url, out.url, currentUrl]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim());
  const urlCandidate = rawUrlCandidates.find((v) => inferUserscriptHandoffSiteFromUrl(v)) || rawUrlCandidates[0] || '';
  const rawNewUrl = typeof out.new_chat_url === 'string' ? out.new_chat_url.trim() : '';
  const nonDefaultNewSite = rawNewUrl && !isUserscriptDefaultAiStudioNewChatUrl(rawNewUrl)
    ? inferUserscriptHandoffSiteFromUrl(rawNewUrl)
    : '';
  const resolvedSite = explicitSite || nonDefaultNewSite || inferUserscriptHandoffSiteFromUrl(urlCandidate) || currentSite;
  if (resolvedSite) {
    out.source_site = resolvedSite;
  } else {
    delete out.source_site;
  }
  const siteUrlHint = rawUrlCandidates.concat(rawNewUrl ? [rawNewUrl] : [])
    .find((v) => inferUserscriptHandoffSiteFromUrl(v) === resolvedSite) || '';
  if (resolvedSite === 'gemini') {
    // 他サイトURLや既定AI Studio URLが混入してもGemini側URLとアカウント情報を維持する
    if (!rawNewUrl || inferUserscriptHandoffSiteFromUrl(rawNewUrl) !== 'gemini' || (isUserscriptBareGeminiAppUrl(rawNewUrl) && siteUrlHint)) {
      out.new_chat_url = resolveUserscriptSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'gemini');
    }
  } else if (resolvedSite === 'aistudio') {
    if (!rawNewUrl || inferUserscriptHandoffSiteFromUrl(rawNewUrl) !== 'aistudio' || (isUserscriptDefaultAiStudioNewChatUrl(rawNewUrl) && siteUrlHint)) {
      out.new_chat_url = resolveUserscriptSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'aistudio');
    }
  }
  return out;
}

function resolveUserscriptHandoffNewChatUrl(data, fallbackContext, currentUrl) {
  const dataObj = data && typeof data === 'object' ? data : {};
  const fbObj = fallbackContext && typeof fallbackContext === 'object' ? fallbackContext : {};
  const dataNewUrl = typeof dataObj.new_chat_url === 'string' ? dataObj.new_chat_url.trim() : '';
  const fbNewUrl = typeof fbObj.new_chat_url === 'string' ? fbObj.new_chat_url.trim() : '';
  const dataSite = normalizeUserscriptHandoffSite(dataObj.source_site);
  const fbSite = normalizeUserscriptHandoffSite(fbObj.source_site);
  const dataSourceCandidates = [dataObj.source_url, dataObj.tab_url, dataObj.url]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim());
  const fbSourceCandidates = [fbObj.source_url, fbObj.tab_url, fbObj.url]
    .filter((v) => typeof v === 'string' && v.trim())
    .map((v) => v.trim());
  const dataSourceUrl = dataSourceCandidates.find((v) => inferUserscriptHandoffSiteFromUrl(v)) || dataSourceCandidates[0] || '';
  const fbSourceUrl = fbSourceCandidates.find((v) => inferUserscriptHandoffSiteFromUrl(v)) || fbSourceCandidates[0] || '';
  const cleanCurrentUrl = typeof currentUrl === 'string' ? currentUrl.trim() : '';
  const nonDefaultDataNewSite = dataNewUrl && !isUserscriptDefaultAiStudioNewChatUrl(dataNewUrl)
    ? inferUserscriptHandoffSiteFromUrl(dataNewUrl)
    : '';
  const nonDefaultFbNewSite = fbNewUrl && !isUserscriptDefaultAiStudioNewChatUrl(fbNewUrl)
    ? inferUserscriptHandoffSiteFromUrl(fbNewUrl)
    : '';
  const resolvedSite = dataSite
    || nonDefaultDataNewSite
    || inferUserscriptHandoffSiteFromUrl(dataSourceUrl)
    || fbSite
    || nonDefaultFbNewSite
    || inferUserscriptHandoffSiteFromUrl(fbSourceUrl)
    || inferUserscriptHandoffSiteFromUrl(cleanCurrentUrl)
    || inferUserscriptHandoffSiteFromUrl(dataNewUrl)
    || inferUserscriptHandoffSiteFromUrl(fbNewUrl)
    || 'aistudio';
  const accountUrlHint = [dataSourceUrl, fbSourceUrl, cleanCurrentUrl]
    .find((u) => inferUserscriptHandoffSiteFromUrl(u) === resolvedSite) || '';

  if (dataNewUrl && inferUserscriptHandoffSiteFromUrl(dataNewUrl) === resolvedSite) {
    if (resolvedSite === 'gemini' && isUserscriptBareGeminiAppUrl(dataNewUrl) && accountUrlHint) {
      return resolveUserscriptSameSiteNewChatUrl(accountUrlHint, 'gemini');
    }
    if (resolvedSite === 'aistudio' && isUserscriptDefaultAiStudioNewChatUrl(dataNewUrl) && accountUrlHint) {
      return resolveUserscriptSameSiteNewChatUrl(accountUrlHint, 'aistudio');
    }
    return dataNewUrl;
  }
  if (fbNewUrl && inferUserscriptHandoffSiteFromUrl(fbNewUrl) === resolvedSite) {
    if (resolvedSite === 'gemini' && isUserscriptBareGeminiAppUrl(fbNewUrl) && accountUrlHint) {
      return resolveUserscriptSameSiteNewChatUrl(accountUrlHint, 'gemini');
    }
    if (resolvedSite === 'aistudio' && isUserscriptDefaultAiStudioNewChatUrl(fbNewUrl) && accountUrlHint) {
      return resolveUserscriptSameSiteNewChatUrl(accountUrlHint, 'aistudio');
    }
    return fbNewUrl;
  }
  return resolveUserscriptSameSiteNewChatUrl(accountUrlHint, resolvedSite);
}

function sendUserscriptHandoffRequest(apiPath, payload, onDone) {
  const safePayload = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const mergedPayload = assignOrganizeOptionsToUserscriptPayload(Object.assign({}, safePayload, { tab_id: getUserscriptTabId() }), safePayload);
  const body = enrichUserscriptHandoffPayload(mergedPayload);
  gmRequest(apiPath, 'POST', body, (res) => {
    const data = (res && res.data) || {};
    const ok = Boolean(res && res.connected && data.ok);
    const shouldOpenTab = Boolean(
      ok &&
      data.handoff_id &&
      (data.next_task_handoff || (!data.skipped && !data.stop_signal_detected && !(payload && payload.stop_handoff)))
    );
    if (shouldOpenTab) {
      const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
        ? window.location.href
        : '';
      const baseNewUrl = resolveUserscriptHandoffNewChatUrl(data, body, currentUrl);
      const targetUrl = appendUserscriptHandoffHash(baseNewUrl, data.handoff_id);
      if (typeof GM_openInTab === 'function') {
        try {
          GM_openInTab(targetUrl, { active: true, insert: true });
        } catch (_e) {
          window.open(targetUrl, '_blank');
        }
      } else {
        window.open(targetUrl, '_blank');
      }
    }
    if (onDone) onDone(res);
  });
}

const handoffTransport = {
  createHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/handoff', payload, onDone),
  createSplitHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/split/handoff', payload, onDone),
  createOrganizeHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/organize/handoff', payload, onDone),
  createOrganizeFileHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/organize/file/handoff', payload, onDone),
  createConfigHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/config/handoff', payload, onDone),
  reportNoPatchTask: (payload, onDone) => sendUserscriptHandoffRequest('/api/tasks/no_patch', payload, onDone),
  resumeTasks: (payload, onDone) => sendUserscriptHandoffRequest('/api/tasks/resume', payload, onDone),
  claimHandoff: (cb) => {
    const handoffId = readPendingUserscriptHandoffId();
    if (!handoffId) {
      cb({ reachable: true, connected: true, data: { ok: true, found: false } });
      return;
    }
    const currentUrl = window.location.href;
    const currentSite = inferUserscriptHandoffSiteFromUrl(currentUrl);
    const claimBody = {
      handoff_id: handoffId,
      tab_id: getUserscriptTabId(),
      tab_title: document.title || '',
      tab_url: currentUrl,
      source_url: currentUrl,
    };
    if (currentSite) {
      claimBody.source_site = currentSite;
    }
    gmRequest('/api/handoff/claim', 'POST', claimBody, (res) => {
      if (res && res.connected && res.data && res.data.binding) {
        const tabId = getUserscriptTabId();
        const b = Object.assign({}, res.data.binding);
        b.current_tab_id = tabId;
        b.is_current_tab_bound = Boolean(b.bound && b.tab_id === tabId);
        res.data.binding = b;
        if (typeof userscriptSyncChannel !== 'undefined' && userscriptSyncChannel && b.bound) {
          try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data.binding }); } catch (_e) {}
        }
      }
      cb(res);
    });
  },
  ackHandoff: (handoffId, cb) => {
    clearPendingUserscriptHandoffMarker();
    gmRequest('/api/handoff/ack', 'POST', {
      handoff_id: handoffId || '',
      tab_id: getUserscriptTabId(),
    }, (res) => { if (cb) cb(res || {}); });
  },
  openPendingTaskHandoff: (handoffInfo, onDone) => {
    const infoObj = handoffInfo && typeof handoffInfo === 'object' ? handoffInfo : {};
    const requestBase = Object.assign({}, infoObj, { tab_id: getUserscriptTabId() });
    if (typeof infoObj.handoff_id === 'string' && infoObj.handoff_id.trim()) {
      requestBase.handoff_id = infoObj.handoff_id.trim();
    } else {
      delete requestBase.handoff_id;
    }
    const body = enrichUserscriptHandoffPayload(requestBase);
    gmRequest('/api/tasks/consume_open', 'POST', body, (res) => {
      const data = (res && res.data) || {};
      if (res && res.connected && data.ok && data.found && data.handoff_id) {
        const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
          ? window.location.href
          : '';
        const baseNewUrl = resolveUserscriptHandoffNewChatUrl(data, body, currentUrl);
        const targetUrl = appendUserscriptHandoffHash(baseNewUrl, data.handoff_id);
        if (typeof GM_openInTab === 'function') {
          try {
            GM_openInTab(targetUrl, { active: true, insert: true });
          } catch (_e) {
            window.open(targetUrl, '_blank');
          }
        } else {
          window.open(targetUrl, '_blank');
        }
      }
      if (onDone) onDone(res);
    });
  },
};
