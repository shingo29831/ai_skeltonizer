  function normalizeExecutionSite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferExecutionSiteFromUrl(urlStr) {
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

  function checkVerifyCommandCallbackAborted(dispatchCtx, commands, forceReverify) {
    if (!isMonitoringActive()) {
      const msg = 'タブの監視が停止したため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      return {
        ok: false,
        status: 'aborted',
        reason: 'monitoring_inactive',
        action: 'commands',
        commands,
        message: msg,
      };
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
    const callbackThreadCompatible = typeof isThreadLocationCompatible === 'function'
      ? isThreadLocationCompatible(dispatchCtx.resolvedUrl || dispatchCtx.url, callbackUrl)
      : callbackUrl === dispatchCtx.url;
    if (callbackInvalidRoute || !callbackThreadCompatible) {
      const msg = '画面またはスレッドが切り替わったため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      return {
        ok: false,
        status: 'aborted',
        reason: 'thread_changed',
        action: 'commands',
        commands,
        message: msg,
      };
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
      const msg = '新しい送信または推論が開始されたため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      return {
        ok: false,
        status: 'aborted',
        reason: inferringNow ? 'inferring' : 'operation_in_flight',
        action: 'commands',
        commands,
        message: msg,
      };
    }
    const callbackThreadIntact = typeof isAutoRunThreadIntact === 'function'
      ? isAutoRunThreadIntact(dispatchCtx)
      : true;
    if (!callbackThreadIntact) {
      const msg = '画面またはスレッドが切り替わったため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      return {
        ok: false,
        status: 'aborted',
        reason: 'thread_changed',
        action: 'commands',
        commands,
        message: msg,
      };
    }
    return null;
  }
