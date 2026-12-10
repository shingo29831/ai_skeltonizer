(function (globalScope) {
  'use strict';

  const ns = globalScope.__AISKEL_CONTENT__ || (globalScope.__AISKEL_CONTENT__ = {});

  function readExtensionHandoffIdFromHash() {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (!rawHash) return '';
    for (const part of rawHash.split('&')) {
      if (part.startsWith('aiskel_handoff=')) {
        try {
          return decodeURIComponent(part.slice('aiskel_handoff='.length));
        } catch (_e) {
          return part.slice('aiskel_handoff='.length);
        }
      }
    }
    return '';
  }

  function stripExtensionHandoffHash() {
    try {
      const rawHash = (window.location.hash || '').replace(/^#/, '');
      if (!rawHash) return;
      const kept = rawHash.split('&').filter((part) => part && !part.startsWith('aiskel_handoff='));
      const nextHash = kept.length ? '#' + kept.join('&') : '';
      window.history.replaceState(null, '', window.location.pathname + window.location.search + nextHash);
    } catch (_e) {}
  }

  function normalizeExtensionHandoffSite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferExtensionHandoffSiteFromUrl(urlStr) {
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

  function isExtensionDefaultAiStudioNewChatUrl(urlStr) {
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

  function isExtensionBareGeminiAppUrl(urlStr) {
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

  function resolveExtensionSameSiteNewChatUrl(urlStr, siteHint) {
    const urlSite = inferExtensionHandoffSiteFromUrl(urlStr);
    const site = normalizeExtensionHandoffSite(siteHint) || urlSite;
    if (!site) return '';
    const buildFn = typeof ns.buildSameAccountNewChatUrl === 'function'
      ? ns.buildSameAccountNewChatUrl
      : (typeof globalScope.buildSameAccountNewChatUrl === 'function' ? globalScope.buildSameAccountNewChatUrl : null);
    if (urlSite === site && buildFn) {
      const built = buildFn(urlStr);
      if (inferExtensionHandoffSiteFromUrl(built) === site) {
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

  function enrichExtensionHandoffPayload(payload) {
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
    const currentUrlSite = inferExtensionHandoffSiteFromUrl(currentUrl);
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
    const explicitSite = normalizeExtensionHandoffSite(out.source_site);
    const rawUrlCandidates = [out.source_url, out.tab_url, out.url, currentUrl]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const urlCandidate = rawUrlCandidates.find((v) => inferExtensionHandoffSiteFromUrl(v)) || rawUrlCandidates[0] || '';
    const rawNewUrl = typeof out.new_chat_url === 'string' ? out.new_chat_url.trim() : '';
    const nonDefaultNewSite = rawNewUrl && !isExtensionDefaultAiStudioNewChatUrl(rawNewUrl)
      ? inferExtensionHandoffSiteFromUrl(rawNewUrl)
      : '';
    const resolvedSite = explicitSite || nonDefaultNewSite || inferExtensionHandoffSiteFromUrl(urlCandidate) || currentSite;
    if (resolvedSite) {
      out.source_site = resolvedSite;
    } else {
      delete out.source_site;
    }
    const siteUrlHint = rawUrlCandidates.concat(rawNewUrl ? [rawNewUrl] : [])
      .find((v) => inferExtensionHandoffSiteFromUrl(v) === resolvedSite) || '';
    if (resolvedSite === 'gemini') {
      // 他サイトURLや既定AI Studio URLが混入してもGemini側URLとアカウント情報を維持する
      if (!rawNewUrl || inferExtensionHandoffSiteFromUrl(rawNewUrl) !== 'gemini' || (isExtensionBareGeminiAppUrl(rawNewUrl) && siteUrlHint)) {
        out.new_chat_url = resolveExtensionSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'gemini');
      }
    } else if (resolvedSite === 'aistudio') {
      if (!rawNewUrl || inferExtensionHandoffSiteFromUrl(rawNewUrl) !== 'aistudio' || (isExtensionDefaultAiStudioNewChatUrl(rawNewUrl) && siteUrlHint)) {
        out.new_chat_url = resolveExtensionSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'aistudio');
      }
    }
    return out;
  }

  function sendExtensionHandoffMessage(message, onDone) {
    const done = typeof onDone === 'function' ? onDone : null;
    const outboundMessage = (message && typeof message === 'object' && Object.prototype.hasOwnProperty.call(message, 'payload'))
      ? Object.assign({}, message, { payload: enrichExtensionHandoffPayload(message.payload) })
      : message;
    try {
      chrome.runtime.sendMessage(outboundMessage, (res) => {
        if (chrome.runtime.lastError || !res) {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
          return;
        }
        if (done) done(res);
      });
    } catch (_err) {
      if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
    }
  }

  const handoffTransport = {
    createHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_PATCH_HANDOFF', payload }, onDone),
    createSplitHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_SPLIT_HANDOFF', payload }, onDone),
    createOrganizeHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_ORGANIZE_HANDOFF', payload }, onDone),
    createOrganizeFileHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_ORGANIZE_FILE_HANDOFF', payload }, onDone),
    createConfigHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_CONFIG_HANDOFF', payload }, onDone),
    reportNoPatchTask: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_NO_PATCH_TASK', payload }, onDone),
    resumeTasks: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_RESUME_TASKS', payload }, onDone),
    claimHandoff: (cb) => {
      const done = typeof cb === 'function' ? cb : null;
      const fallbackReader = typeof ns.readPendingHandoffIdFallback === 'function'
        ? ns.readPendingHandoffIdFallback
        : (typeof globalScope.readPendingHandoffIdFallback === 'function' ? globalScope.readPendingHandoffIdFallback : null);
      const hid = readExtensionHandoffIdFromHash() || (fallbackReader ? fallbackReader() : '');
      const currentUrl = window.location.href;
      const currentSite = inferExtensionHandoffSiteFromUrl(currentUrl);
      const claimMsg = {
        type: 'AISKEL_TAKE_HANDOFF',
        handoff_id: hid,
        tab_title: document.title || '',
        tab_url: currentUrl,
        source_url: currentUrl,
      };
      if (currentSite) {
        claimMsg.source_site = currentSite;
      }
      try {
        chrome.runtime.sendMessage(
          claimMsg,
          (res) => {
            if (chrome.runtime.lastError || !res) {
              if (done) done({ reachable: false, connected: false, data: {} });
              return;
            }
            if (done) done(res);
          }
        );
      } catch (_err) {
        if (done) done({ reachable: false, connected: false, data: {} });
      }
    },
    ackHandoff: (handoffId, cb) => {
      stripExtensionHandoffHash();
      const done = typeof cb === 'function' ? cb : null;
      try {
        chrome.runtime.sendMessage({ type: 'AISKEL_ACK_HANDOFF', handoff_id: handoffId || '' }, (res) => {
          if (done) done(res || {});
        });
      } catch (_err) {
        if (done) done({});
      }
    },
    openPendingTaskHandoff: (handoffInfo, onDone) => {
      const infoObj = handoffInfo && typeof handoffInfo === 'object' ? handoffInfo : {};
      const enriched = enrichExtensionHandoffPayload(infoObj);
      sendExtensionHandoffMessage(
        Object.assign(
          {},
          enriched,
          {
            type: 'AISKEL_CONSUME_TASK_HANDOFF',
            handoff_id: typeof infoObj.handoff_id === 'string' ? infoObj.handoff_id.trim() : '',
            payload: enriched,
          }
        ),
        onDone
      );
    },
  };

  ns.handoffTransport = handoffTransport;
})(globalThis);
