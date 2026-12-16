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

  function buildDispatchSameSiteNewChatUrl(sourceUrl, siteHint) {
    const urlSite = inferDispatchSiteFromUrl(sourceUrl);
    const site = siteHint || urlSite;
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
    const opts = options || {};
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const candidates = [sourceUrl, fallbackUrl, currentUrl]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const effectiveUrl = candidates.find((v) => inferDispatchSiteFromUrl(v)) || candidates[0] || '';
    const sourceSite = inferDispatchSiteFromUrl(effectiveUrl) || hostSite;
    const explicitNewChatUrl = [opts.newChatUrl, opts.new_chat_url]
      .find((v) => typeof v === 'string' && v.trim());
    let newChatUrl = explicitNewChatUrl && (!sourceSite || inferDispatchSiteFromUrl(explicitNewChatUrl) === sourceSite)
      ? explicitNewChatUrl.trim()
      : (typeof buildSameAccountNewChatUrl === 'function' && effectiveUrl
        ? buildSameAccountNewChatUrl(effectiveUrl)
        : '');
    // buildSameAccountNewChatUrl未定義やサイト不一致URL返却時も現在サイトとアカウント情報を維持
    if (sourceSite && (!newChatUrl || inferDispatchSiteFromUrl(newChatUrl) !== sourceSite)) {
      newChatUrl = buildDispatchSameSiteNewChatUrl(effectiveUrl, sourceSite);
    }
    return {
      source_site: sourceSite || undefined,
      source_url: effectiveUrl || undefined,
      tab_url: effectiveUrl || undefined,
      new_chat_url: newChatUrl || undefined,
    };
  }

  function navigateToSameTabNewChatForHandoff(data, dispatchSiteMeta) {
    const handoffId = String((data && data.handoff_id) || '').trim();
    if (handoffId) {
      if (typeof savePendingHandoffIdFallback === 'function') {
        savePendingHandoffIdFallback(handoffId);
      } else {
        try {
          window.sessionStorage.setItem('aiskel_ext_pending_handoff_id', handoffId);
        } catch (_e) {}
      }
    }
    const siteHint = (dispatchSiteMeta && dispatchSiteMeta.source_site) || '';
    const rawTarget = (
      (data && typeof data.new_chat_url === 'string' && data.new_chat_url.trim()) ||
      (dispatchSiteMeta && typeof dispatchSiteMeta.new_chat_url === 'string' && dispatchSiteMeta.new_chat_url.trim()) ||
      buildDispatchSameSiteNewChatUrl(window.location.href, siteHint)
    );
    if (!rawTarget) return false;
    // コールバック完了とトースト表示を待ってから同一タブで新規チャットへ遷移する
    window.setTimeout(() => {
      try {
        if (window.location.href === rawTarget) {
          window.location.reload();
        } else {
          window.location.assign(rawTarget);
        }
      } catch (_e) {}
    }, 150);
    return true;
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

  function triggerNoPatchTask(ctx, finishedRunSeq, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    if (!hasHandoffTransport || typeof handoffTransport.reportNoPatchTask !== 'function') {
      if (onDone) onDone({ ok: false, status: 'error', reason: 'no_handoff_transport', action: 'no_patch', message: '未出力通知機能が利用できません' });
      return;
    }
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      if (onDone) onDone({ ok: false, status: 'aborted', reason: 'monitoring_inactive', action: 'no_patch', message: 'タブの監視が停止しています' });
      return;
    }
    const responseText = extractFullResponseText(ctx.modelTurns);
    const hasCodeBlocks = typeof opts.hasCodeBlock === 'boolean'
      ? opts.hasCodeBlock
      : (typeof hasCodeBlockInTurns === 'function' && hasCodeBlockInTurns(ctx.modelTurns));
    const hasApplyCommandMention = typeof opts.hasApplyCommandMention === 'boolean'
      ? opts.hasApplyCommandMention
      : (typeof hasApplyCommandInTurns === 'function' && hasApplyCommandInTurns(ctx.modelTurns));
    const isDiscoveryCtx = Boolean(opts.discoveryContext);
    const isStopHandoff = Boolean(opts.stopHandoff);
    const baseTurnId = typeof buildBaseTurnIdentifier === 'function'
      ? buildBaseTurnIdentifier(ctx)
      : buildTurnIdentifier(ctx, finishedRunSeq);
    const epoch = typeof manualActionEpoch === 'number' ? manualActionEpoch : 0;
    // runSeq変動による同一応答の再通知を防ぐため基本ターンID・本文ハッシュ・手動操作エポックで識別
    const stableTurnId = baseTurnId + ':c' + hashText(responseText || '') + ':m' + epoch;
    const dedupKey = stableTurnId + '::NO_PATCH';
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      if (onDone) {
        onDone({
          ok: false,
          status: 'skipped',
          reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
          action: 'no_patch',
          message: inFlightKeys.has(dedupKey) ? '同じ応答の通知を送信中です' : 'この応答は既に検証済みです',
        });
      }
      return;
    }
    const dispatchTurnSnapshot = createDispatchThreadSnapshot(ctx);
    const expectedUrl = opts.expectedUrl || dispatchTurnSnapshot.url;
    const dispatchSiteMeta = buildDispatchSiteMetadata(dispatchTurnSnapshot.url, expectedUrl, opts);
    const activeOrganize = typeof getActiveAutoSplitStateForCurrentProject === 'function'
      ? getActiveAutoSplitStateForCurrentProject()
      : null;
    const isOrganizeActive = Boolean(activeOrganize && activeOrganize.mode === 'organize');
    const activeConfigInfer = typeof getActiveConfigInferStateForCurrentProject === 'function'
      ? getActiveConfigInferStateForCurrentProject()
      : null;
    const isConfigInferActive = Boolean(activeConfigInfer && activeConfigInfer.active);
    inFlightKeys.add(dedupKey);
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'no_patch_task',
          label: isDiscoveryCtx ? '探索出力を検証中' : 'タスク状態を更新中',
          detail: 'ローカルブリッジへ結果を送信しています',
        })
      : 0;
    try {
      handoffTransport.reportNoPatchTask(
        {
          turn_id: stableTurnId,
          response_text: responseText || '',
          has_code_blocks: hasCodeBlocks,
          has_apply_command_mention: hasApplyCommandMention,
          no_code_block: !hasCodeBlocks,
          source_site: dispatchSiteMeta.source_site,
          source_url: dispatchSiteMeta.source_url,
          tab_url: dispatchSiteMeta.tab_url,
          new_chat_url: dispatchSiteMeta.new_chat_url,
          stop_handoff: isStopHandoff,
          discovery_mode: isDiscoveryCtx,
          organize_mode: isOrganizeActive,
          allow_rename: isOrganizeActive ? Boolean(activeOrganize.allowRename) : undefined,
          config_infer_mode: isConfigInferActive,
          config_infer_target: isConfigInferActive ? String(activeConfigInfer.targetFile || 'ai_meta/config.json') : undefined,
        },
        (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          inFlightKeys.delete(dedupKey);
          try {
            const abortedRes = checkDispatchCallbackAborted(dispatchTurnSnapshot, 'no_patch', forceReverify);
            if (abortedRes) {
              if (onDone) onDone(abortedRes);
              return;
            }
            const data = (res && res.data) || {};
            if (res && res.connected && data.ok) {
              markExecuted(dedupKey);
              if (data.duplicate_skipped) {
                const dupMsg = String(data.message || 'この応答は既に検証済みです');
                if (forceReverify) {
                  showToast('aiskel 再検証: ' + dupMsg, false);
                }
                if (onDone) {
                  onDone({
                    ok: false,
                    status: 'skipped',
                    reason: 'duplicate_skipped',
                    action: 'no_patch',
                    data,
                    message: dupMsg,
                  });
                }
                return;
              }
              handleNoPatchTaskResult(data, { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              const isSilentNoOp = (
                data.action === 'no_op' &&
                !data.stop_signal_detected &&
                !data.has_apply_command_mention &&
                !data.next_task_handoff &&
                !data.all_tasks_completed &&
                !data.next_task_error &&
                !data.should_retry &&
                !data.discovery_stopped &&
                !data.exhausted
              );
              if (forceReverify && isSilentNoOp) {
                showToast('aiskel 再検証: 適用可能なパッチやコマンドは見つかりませんでした', false);
              }
              if (onDone) {
                const isExhausted = Boolean(data.exhausted && !data.next_task_handoff && !data.all_tasks_completed);
                const hasNextErr = Boolean(data.next_task_error || data.action === 'error');
                onDone({
                  ok: !isSilentNoOp && !isExhausted && !hasNextErr,
                  status: isSilentNoOp ? 'not_found' : ((isExhausted || hasNextErr) ? 'error' : 'dispatched'),
                  reason: isSilentNoOp ? 'no_actionable_target' : (isExhausted ? 'exhausted' : (hasNextErr ? 'next_task_error' : '')),
                  action: 'no_patch',
                  data,
                  message: String(data.next_task_error || data.message || (isSilentNoOp ? '適用可能なパッチやコマンドは見つかりませんでした' : '応答の検証を完了しました')),
                });
              }
              return;
            }
            if (res && res.status === 409) {
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              const msg = data.message || 'タブがVSCodeと紐づけられていません';
              notifySessionDispatchError('aiskel スキップ', msg, msg);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'not_bound', httpStatus: 409, action: 'no_patch', data, message: msg });
              return;
            }
            if (!res || !res.reachable) {
              const unreachableMsg = 'ローカルブリッジに接続できません';
              notifySessionDispatchError('aiskel パッチ未出力通知エラー', unreachableMsg, unreachableMsg);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'unreachable', action: 'no_patch', message: unreachableMsg });
              return;
            }
            const errMsg = data.message || res.error || ('HTTP ' + (res.status || '?'));
            notifySessionDispatchError('aiskel パッチ未出力通知エラー', String(errMsg), String(errMsg));
            if (onDone) onDone({ ok: false, status: 'error', reason: 'http_error', httpStatus: res.status || 0, action: 'no_patch', data, message: String(errMsg) });
          } catch (err) {
            const errText = err && err.message ? err.message : String(err || '内部エラー');
            notifySessionDispatchError('aiskel パッチ未出力通知例外', errText, errText);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'exception', action: 'no_patch', message: errText });
          }
        }
      );
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      inFlightKeys.delete(dedupKey);
      const errText = err && err.message ? err.message : String(err || '送信開始エラー');
      notifySessionDispatchError('aiskel パッチ未出力通知開始エラー', errText, errText);
      if (onDone) onDone({ ok: false, status: 'error', reason: 'dispatch_exception', action: 'no_patch', message: errText });
    }
  }

  function triggerPatchHandoff(ctx, finishedRunSeq, stopRequested, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    const isDiscoveryMode = Boolean(opts.discovery);
    const actionName = isDiscoveryMode ? 'discovery_handoff' : 'patch_handoff';
    if (!hasHandoffTransport || typeof handoffTransport.createHandoff !== 'function') {
      if (onDone) onDone({ ok: false, status: 'error', reason: 'no_handoff_transport', action: actionName, message: '引き継ぎ機能が利用できません' });
      return;
    }
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      if (onDone) onDone({ ok: false, status: 'aborted', reason: 'monitoring_inactive', action: actionName, message: 'タブの監視が停止しています' });
      return;
    }
    const responseText = extractFullResponseText(ctx.modelTurns);
    if (!responseText) {
      if (onDone) onDone({ ok: false, status: 'not_found', reason: 'empty_response', action: actionName, message: '応答テキストを取得できませんでした' });
      return;
    }
    const isStopRequested = !isDiscoveryMode && (Boolean(stopRequested) || (
      typeof hasHandoffStopSignalInTurns === 'function' && hasHandoffStopSignalInTurns(ctx.modelTurns)
    ));
    const baseTurnId = buildTurnIdentifier(ctx, finishedRunSeq);
    const epoch = typeof manualActionEpoch === 'number' ? manualActionEpoch : 0;
    // 手動復旧・再実行エポック更新時は古いturn_id重複を回避し通常時は既存形式を維持
    const turnId = epoch > 0 ? (baseTurnId + ':m' + epoch) : baseTurnId;
    const dedupKey = turnId + (isDiscoveryMode ? '::DISCOVERY::' : '::PATCH::') + hashText(responseText);
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      if (onDone) {
        onDone({
          ok: false,
          status: 'skipped',
          reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
          action: actionName,
          message: inFlightKeys.has(dedupKey) ? '引き継ぎ処理を送信中です' : 'この応答は既に実行済みです',
        });
      }
      return;
    }
    const dispatchTurnSnapshot = createDispatchThreadSnapshot(ctx);
    const expectedUrl = opts.expectedUrl || dispatchTurnSnapshot.url;
    const dispatchSiteMeta = buildDispatchSiteMetadata(dispatchTurnSnapshot.url, expectedUrl, opts);
    const activeOrganize = typeof getActiveAutoSplitStateForCurrentProject === 'function'
      ? getActiveAutoSplitStateForCurrentProject()
      : null;
    const isOrganizeActive = Boolean(activeOrganize && activeOrganize.mode === 'organize');
    const activeConfigInfer = typeof getActiveConfigInferStateForCurrentProject === 'function'
      ? getActiveConfigInferStateForCurrentProject()
      : null;
    const isConfigInferActive = Boolean(activeConfigInfer && activeConfigInfer.active);
    const hasPatchForIntent = !isDiscoveryMode && (
      typeof opts.hasPatchBlock === 'boolean'
        ? opts.hasPatchBlock
        : (typeof hasPatchBlockInTurns === 'function' && hasPatchBlockInTurns(ctx.modelTurns))
    );
    const intentStatusLabel = isOrganizeActive
      ? '階層整理パッチ適用中'
      : (isConfigInferActive
        ? '設定推論パッチ適用中'
        : (isStopRequested ? 'パッチ適用中' : 'パッチ検証・適用中'));
    let executionIntentSummary = null;
    let bridgeIntentSummary = null;
    if (hasPatchForIntent && typeof extractExecutionIntentSummary === 'function' && typeof toBridgeIntentSummaryPayload === 'function') {
      executionIntentSummary = extractExecutionIntentSummary(ctx, responseText, {
        statusLabel: intentStatusLabel,
      });
      bridgeIntentSummary = toBridgeIntentSummaryPayload(executionIntentSummary, {
        hasPatchBlock: true,
        statusLabel: intentStatusLabel,
      });
      if (bridgeIntentSummary && typeof presentAiExecutionIntent === 'function') {
        presentAiExecutionIntent(executionIntentSummary, {
          hasPatchBlock: true,
          statusLabel: intentStatusLabel,
        });
      }
    }
    const syncHandoffIntentStatus = (label) => {
      if (label && executionIntentSummary && bridgeIntentSummary && typeof updateAiExecutionIntentStatus === 'function') {
        updateAiExecutionIntentStatus(executionIntentSummary, label, { open: false });
      }
    };
    inFlightKeys.add(dedupKey);
    const trackLabel = isDiscoveryMode
      ? 'aiskel -g スコープ探索中'
      : (isOrganizeActive
        ? 'aiskel a 実行中 (階層整理)'
        : (isConfigInferActive
          ? 'aiskel a 実行中 (設定推論)'
          : (isStopRequested ? 'aiskel a 実行中' : 'aiskel a --check / 引き継ぎ中')));
    const trackDetail = isDiscoveryMode
      ? '対象ファイルと依存バンドルを生成しています'
      : (isStopRequested
        ? 'パッチの事前検証・適用・テストを実行しています'
        : 'パッチ検証・適用および引き継ぎを実行しています');
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: isDiscoveryMode ? 'discovery_handoff' : 'patch_handoff',
          label: trackLabel,
          detail: trackDetail,
        })
      : 0;
    const explicitOpenNewTab = typeof opts.openNewTab === 'boolean'
      ? opts.openNewTab
      : (typeof opts.patchHandoffOpenNewTab === 'boolean' ? opts.patchHandoffOpenNewTab : undefined);
    const handoffPayload = {
      turn_id: turnId,
      response_text: responseText,
      source_site: dispatchSiteMeta.source_site,
      source_url: dispatchSiteMeta.source_url,
      tab_url: dispatchSiteMeta.tab_url,
      new_chat_url: dispatchSiteMeta.new_chat_url,
      patch_handoff_open_new_tab: explicitOpenNewTab,
      stop_handoff: isStopRequested,
      force: forceReverify,
      discovery_mode: isDiscoveryMode,
      user_prompt_text: isDiscoveryMode ? String(opts.userPromptText || '') : undefined,
      organize_mode: isOrganizeActive,
      allow_rename: isOrganizeActive ? Boolean(activeOrganize.allowRename) : undefined,
      config_infer_mode: isConfigInferActive,
      config_infer_target: isConfigInferActive ? String(activeConfigInfer.targetFile || 'ai_meta/config.json') : undefined,
    };
    if (bridgeIntentSummary) {
      handoffPayload.intent_summary = bridgeIntentSummary;
    }
    try {
      handoffTransport.createHandoff(
        handoffPayload,
        (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          inFlightKeys.delete(dedupKey);
          try {
            const abortedRes = checkDispatchCallbackAborted(dispatchTurnSnapshot, actionName, forceReverify);
            if (abortedRes) {
              syncHandoffIntentStatus('処理中断');
              if (onDone) onDone(abortedRes);
              return;
            }
            const data = (res && res.data) || {};
            if (res && res.connected && data.ok) {
              markExecuted(dedupKey);
              if (data.duplicate_skipped) {
                syncHandoffIntentStatus('処理済み');
                const dupMsg = String(data.message || 'この応答は既に処理済みです');
                if (forceReverify) {
                  showToast('aiskel 再検証: ' + dupMsg, false);
                }
                if (onDone) {
                  onDone({
                    ok: false,
                    status: 'skipped',
                    reason: 'duplicate_skipped',
                    action: actionName,
                    data,
                    message: dupMsg,
                  });
                }
                return;
              }
              if (data.discovery_error) {
                const errDetail = String(data.apply_message || data.message || '指定ディレクトリ・ファイルが見つかりませんでした');
                sendAutoApplyErrorToChat(data, errDetail, 'aiskel 探索パス解決エラー', { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              } else if (data.discovery_stopped) {
                resetAutoApplyErrorRetries();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                showToast(String(data.message || 'aiskel 終了合図を検知したため1度目探索を完了しました'), false);
              } else if (data.discovery_handoff && !data.skipped) {
                resetAutoApplyErrorRetries();
                if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                const totalTasks = Number(data.total_tasks || 1);
                if (totalTasks > 1) {
                  showToast(
                    'aiskel 1度目探索完了 (' + totalTasks + ' タスクに分割) -> タスク 1/' + totalTasks + ' を新タブで開始します',
                    false
                  );
                } else {
                  showToast(
                    'aiskel スコープ限定バンドル (対象 ' + Number(data.scoped_primary_count || 0) +
                    ' + 依存 ' + Number(data.scoped_dependency_count || 0) + '件) を新タブへ引き継ぎます',
                    false
                  );
                }
              } else if (
                data.apply_attempted ||
                data.stop_signal_detected ||
                data.limit_reached ||
                data.next_task_handoff ||
                data.all_tasks_completed ||
                data.next_task_error
              ) {
                const appliedMessage = data.stop_signal_detected
                  ? 'aiskel 欠陥なし合図を検知 -> 最後に検知した置換コードを aiskel a で適用しました'
                  : (data.limit_reached
                    ? 'aiskel 新規タブ上限到達 -> 最後に検知した置換コードを aiskel a で適用しました'
                    : 'aiskel a でパッチを適用しました');
                handleTerminalAutoApplyNotice(data, appliedMessage, () => {
                  if (data.stop_signal_detected) {
                    if (typeof clearErrorPanel === 'function') clearErrorPanel();
                    showToast('aiskel 欠陥なし合図を検知したため新規タブは作成しませんでした', false);
                  }
                }, { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              } else if (!data.skipped) {
                resetAutoApplyErrorRetries();
                if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                const isSameTabNewChat = Boolean(data.same_tab_new_chat || data.open_new_tab === false);
                const remainNote = typeof data.remaining_auto_tabs === 'number'
                  ? (' (検証残り回数: ' + data.remaining_auto_tabs + ')')
                  : '';
                if (isSameTabNewChat) {
                  if (data.check_attempted && !data.check_passed) {
                    showToast(
                      'aiskel a --check エラー検出 -> 同一タブの新規チャットへ引き継ぎます' + remainNote,
                      true
                    );
                  } else {
                    showToast('aiskel パッチを検知 -> 同一タブの新規チャットへ要約とともに引き継ぎます' + remainNote, false);
                  }
                  navigateToSameTabNewChatForHandoff(data, dispatchSiteMeta);
                } else if (data.check_attempted && !data.check_passed) {
                  showToast(
                    'aiskel a --check エラー検出 -> エラー結果を含めて新規タブへ引き継ぎます' + remainNote,
                    true
                  );
                } else {
                  showToast('aiskel パッチを検知 -> 新規タブへ要約とともに引き継ぎます' + remainNote, false);
                }
              }
              const applyFailed = Boolean((data.apply_attempted && !data.applied) || data.next_task_error);
              const skippedOther = Boolean(data.skipped && !data.apply_attempted && !data.stop_signal_detected && !data.limit_reached && !data.next_task_handoff && !data.all_tasks_completed && !data.next_task_error && !data.discovery_stopped);
              if (applyFailed) {
                syncHandoffIntentStatus('パッチ適用エラー');
              } else if (data.apply_attempted && data.applied) {
                syncHandoffIntentStatus(data.test_failed ? 'パッチ適用完了（テスト失敗）' : 'パッチ適用完了');
              } else if (data.check_attempted && !data.check_passed) {
                syncHandoffIntentStatus('事前検証エラー（修正引き継ぎ）');
              } else if (skippedOther || data.skipped) {
                syncHandoffIntentStatus('スキップ');
              } else {
                syncHandoffIntentStatus('引き継ぎ中');
              }
              if (forceReverify && skippedOther) {
                showToast('aiskel 再検証: ' + String(data.apply_message || data.message || '引き継ぎ対象をスキップしました'), false);
              }
              if (onDone) {
                onDone({
                  ok: !applyFailed && !skippedOther,
                  status: applyFailed ? 'error' : (skippedOther ? 'skipped' : 'dispatched'),
                  reason: applyFailed ? (data.next_task_error ? 'next_task_error' : 'apply_failed') : (skippedOther ? 'skipped' : ''),
                  action: actionName,
                  data,
                  message: String(data.apply_message || data.message || '応答の検証を完了しました'),
                });
              }
              return;
            }
            if (res && res.status === 409) {
              syncHandoffIntentStatus('未紐づけのためスキップ');
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              const msg = data.message || 'タブがVSCodeと紐づけられていません';
              showToast('aiskel スキップ: ' + msg, true);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'not_bound', httpStatus: 409, action: actionName, data, message: msg });
              return;
            }
            syncHandoffIntentStatus('実行エラー');
            if (!res || !res.reachable) {
              showToast('aiskel 新規タブ引き継ぎエラー: ローカルブリッジに接続できません', true);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'unreachable', action: actionName, message: 'ローカルブリッジに接続できません' });
              return;
            }
            const errMsg = data.message || res.error || ('HTTP ' + (res.status || '?'));
            showToast('aiskel 新規タブ引き継ぎエラー: ' + errMsg, true);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'http_error', httpStatus: res.status || 0, action: actionName, data, message: String(errMsg) });
          } catch (err) {
            syncHandoffIntentStatus('実行エラー');
            const errText = err && err.message ? err.message : String(err || '内部エラー');
            notifySessionDispatchError('aiskel 引き継ぎ処理例外', errText, errText);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'exception', action: actionName, message: errText });
          }
        }
      );
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      inFlightKeys.delete(dedupKey);
      syncHandoffIntentStatus('実行エラー');
      const errText = err && err.message ? err.message : String(err || '送信開始エラー');
      notifySessionDispatchError('aiskel 引き継ぎ開始エラー', errText, errText);
      if (onDone) onDone({ ok: false, status: 'error', reason: 'dispatch_exception', action: actionName, message: errText });
    }
  }
