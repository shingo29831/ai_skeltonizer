  function notifySessionDispatchError(title, message, detail) {
    if (typeof reportHandoffSessionError === 'function') {
      reportHandoffSessionError(title, message, detail || message, { alsoToast: true });
      return;
    }
    if (typeof showToast === 'function') {
      showToast(title + ': ' + message, true);
    }
    if (typeof reportBridgeError === 'function') {
      reportBridgeError(title, message, detail || message);
    }
  }

  function normalizeDispatchSite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferDispatchSiteFromUrl(urlStr) {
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

  function isDefaultAiStudioNewChatUrlForDispatch(urlStr) {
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

  function isBareGeminiAppUrlForDispatch(urlStr) {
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

  function buildDispatchSameSiteNewChatUrl(sourceUrl, siteHint) {
    const urlSite = inferDispatchSiteFromUrl(sourceUrl);
    const site = normalizeDispatchSite(siteHint) || urlSite;
    if (!site) return '';
    if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
      const built = buildSameAccountNewChatUrl(sourceUrl);
      if (inferDispatchSiteFromUrl(built) === site) {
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

  function buildDispatchSiteMetadata(sourceUrl, fallbackUrl, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const candidates = [sourceUrl, fallbackUrl, opts.sourceUrl, opts.source_url, opts.tabUrl, opts.tab_url, currentUrl]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const effectiveUrl = candidates.find((v) => inferDispatchSiteFromUrl(v)) || candidates[0] || '';
    const explicitSite = normalizeDispatchSite(opts.sourceSite || opts.source_site);
    const rawNewChatUrl = typeof (opts.newChatUrl || opts.new_chat_url) === 'string'
      ? String(opts.newChatUrl || opts.new_chat_url).trim()
      : '';
    const sourceSite = inferDispatchSiteFromUrl(effectiveUrl) || hostSite || explicitSite || inferDispatchSiteFromUrl(rawNewChatUrl);
    const siteUrlHint = candidates.find((v) => inferDispatchSiteFromUrl(v) === sourceSite) || effectiveUrl;
    let newChatUrl = '';
    if (sourceSite) {
      const isBareSameSite = (
        (sourceSite === 'gemini' && isBareGeminiAppUrlForDispatch(rawNewChatUrl)) ||
        (sourceSite === 'aistudio' && isDefaultAiStudioNewChatUrlForDispatch(rawNewChatUrl))
      );
      if (rawNewChatUrl && inferDispatchSiteFromUrl(rawNewChatUrl) === sourceSite && !(isBareSameSite && siteUrlHint)) {
        newChatUrl = rawNewChatUrl;
      } else {
        newChatUrl = typeof buildSameAccountNewChatUrl === 'function' && siteUrlHint && inferDispatchSiteFromUrl(siteUrlHint) === sourceSite
          ? buildSameAccountNewChatUrl(siteUrlHint)
          : '';
        // buildSameAccountNewChatUrl未定義やサイト不一致URL返却時も現在サイトとアカウント情報を維持
        if (!newChatUrl || inferDispatchSiteFromUrl(newChatUrl) !== sourceSite) {
          newChatUrl = buildDispatchSameSiteNewChatUrl(siteUrlHint, sourceSite);
        }
      }
    } else if (rawNewChatUrl) {
      newChatUrl = rawNewChatUrl;
    }
    return {
      source_site: sourceSite || undefined,
      source_url: effectiveUrl || undefined,
      tab_url: effectiveUrl || undefined,
      new_chat_url: newChatUrl || undefined,
    };
  }

  function createDispatchThreadSnapshot(ctx) {
    const sourceUrl = window.location.href;
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    return {
      url: sourceUrl,
      resolvedUrl: sourceUrl,
      sourceSite: inferDispatchSiteFromUrl(sourceUrl) || hostSite,
      modelTurnRefs: Array.isArray(ctx && ctx.modelTurns) ? ctx.modelTurns.slice() : [],
      modelTurnSigs: (Array.isArray(ctx && ctx.modelTurns) && typeof buildModelTurnsContentSignature === 'function')
        ? ctx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn]))
        : [],
      modelContentSig: (ctx && typeof buildModelContentSignature === 'function') ? buildModelContentSignature(ctx) : '',
      userTurnCountBefore: ctx && typeof ctx.userTurnCount === 'number' ? ctx.userTurnCount : 0,
    };
  }

  function checkDispatchCallbackAborted(dispatchTurnSnapshot, actionName, forceReverify) {
    const notifyAbortToast = (msg) => {
      if (forceReverify && typeof showToast === 'function') {
        showToast('aiskel 再検証: ' + msg, true);
      }
    };
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      const msg = 'タブの監視が停止しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'monitoring_inactive', action: actionName, message: msg };
    }
    const callbackUrl = window.location.href;
    const callbackInvalidRoute = (
      (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(callbackUrl)) ||
      (typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(callbackUrl) &&
        (() => {
          const loc = parseThreadLocation(callbackUrl);
          return !loc || !loc.isPromptRoute;
        })())
    );
    const refUrl = dispatchTurnSnapshot.resolvedUrl || dispatchTurnSnapshot.url;
    const callbackThreadCompatible = typeof isThreadLocationCompatible === 'function'
      ? isThreadLocationCompatible(refUrl, callbackUrl)
      : callbackUrl === refUrl;
    if (callbackInvalidRoute || !callbackThreadCompatible) {
      const msg = '画面またはスレッドが切り替わったため処理を中断しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'thread_changed', action: actionName, message: msg };
    }
    const inferringNow = typeof isInferring === 'function' && isInferring();
    const resubmitWindowMs = typeof RESUBMIT_WINDOW_MS === 'number' ? RESUBMIT_WINDOW_MS : 2500;
    const hasRecentResubmit = typeof resubmitRequestedAt === 'number' && resubmitRequestedAt > 0 && (Date.now() - resubmitRequestedAt) <= resubmitWindowMs;
    const manualFlowActive = Boolean(
      hasRecentResubmit ||
      (typeof pendingSubmitCtx !== 'undefined' && pendingSubmitCtx !== null) ||
      (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) ||
      (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
      (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
      (typeof osTriggerRunInFlight !== 'undefined' && osTriggerRunInFlight) ||
      (typeof autoRunTimer !== 'undefined' && autoRunTimer !== null) ||
      (typeof autoRunVerifyTimer !== 'undefined' && autoRunVerifyTimer !== null) ||
      (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive())
    );
    if (inferringNow || manualFlowActive) {
      const msg = '新しい送信または推論が開始されたため処理を中断しました';
      notifyAbortToast(msg);
      return {
        ok: false,
        status: 'aborted',
        reason: inferringNow ? 'inferring' : 'operation_in_flight',
        action: actionName,
        message: msg,
      };
    }
    const callbackThreadIntact = typeof isAutoRunThreadIntact === 'function'
      ? isAutoRunThreadIntact(dispatchTurnSnapshot)
      : true;
    if (!callbackThreadIntact) {
      const msg = '画面またはスレッドが切り替わったため処理を中断しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'thread_changed', action: actionName, message: msg };
    }
    return null;
  }
