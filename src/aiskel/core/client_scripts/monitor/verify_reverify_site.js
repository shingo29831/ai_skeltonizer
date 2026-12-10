  function normalizeReverifySite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferReverifySiteFromUrl(urlStr) {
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

  function isDefaultAiStudioNewChatUrlForReverify(urlStr) {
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

  function isBareGeminiAppUrlForReverify(urlStr) {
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

  function buildReverifySameSiteNewChatUrl(sourceUrl, siteHint) {
    const urlSite = inferReverifySiteFromUrl(sourceUrl);
    const site = normalizeReverifySite(siteHint) || urlSite;
    if (!site) return '';
    if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
      const built = buildSameAccountNewChatUrl(sourceUrl);
      if (inferReverifySiteFromUrl(built) === site) {
        return built;
      }
    }
    const basePath = site === 'gemini' ? '/app' : '/prompts/new_chat';
    const origin = site === 'gemini' ? 'https://gemini.google.com' : 'https://aistudio.google.com';
    if (urlSite === site) {
      try {
        const u = new URL(sourceUrl);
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

  function resolveReverifySiteMetadata(opts) {
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const urlCandidates = [
      opts && opts.sourceUrl,
      opts && opts.source_url,
      opts && opts.tabUrl,
      opts && opts.tab_url,
      opts && opts.expectedUrl,
      currentUrl,
    ]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const effectiveUrl = urlCandidates.find((v) => inferReverifySiteFromUrl(v)) || urlCandidates[0] || '';
    const explicitSite = normalizeReverifySite(opts && (opts.sourceSite || opts.source_site));
    const rawNewChatUrl = (
      [opts && opts.newChatUrl, opts && opts.new_chat_url]
        .find((v) => typeof v === 'string' && v.trim()) || ''
    ).trim();
    // 現在タブのURL/ホスト由来サイトを優先し、既定AI Studio URL等の混入による誤遷移を防ぐ
    const sourceSite = inferReverifySiteFromUrl(effectiveUrl) || hostSite || explicitSite || inferReverifySiteFromUrl(rawNewChatUrl);
    const siteUrlHint = urlCandidates.find((v) => inferReverifySiteFromUrl(v) === sourceSite) || effectiveUrl;
    let newChatUrl = '';
    if (sourceSite) {
      const isBareSameSite = (
        (sourceSite === 'gemini' && isBareGeminiAppUrlForReverify(rawNewChatUrl)) ||
        (sourceSite === 'aistudio' && isDefaultAiStudioNewChatUrlForReverify(rawNewChatUrl))
      );
      if (rawNewChatUrl && inferReverifySiteFromUrl(rawNewChatUrl) === sourceSite && !(isBareSameSite && siteUrlHint)) {
        newChatUrl = rawNewChatUrl;
      } else {
        newChatUrl = buildReverifySameSiteNewChatUrl(siteUrlHint, sourceSite);
      }
    } else if (rawNewChatUrl) {
      newChatUrl = rawNewChatUrl;
    }
    return {
      source_site: sourceSite || '',
      source_url: effectiveUrl || '',
      tab_url: effectiveUrl || '',
      new_chat_url: newChatUrl || '',
    };
  }
