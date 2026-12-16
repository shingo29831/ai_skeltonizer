  function executeResponseVerification(ctx, currentSig, finishedRunSeq, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const rawNotifyResult = typeof opts.onComplete === 'function' ? opts.onComplete : () => {};
    const notifyResult = (result) => {
      try {
        rawNotifyResult(result);
      } finally {
        if (!opts.skipPostCleanup && typeof schedulePostVerificationCleanup === 'function') {
          schedulePostVerificationCleanup(result);
        }
      }
    };
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      const msg = 'タブの監視が停止したため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      notifyResult({ ok: false, status: 'aborted', reason: 'monitoring_inactive', message: msg });
      return;
    }
    const initialUrl = window.location.href;
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const verificationExpectedUrl = opts.expectedUrl || initialUrl;
    const explicitSite = normalizeExecutionSite(opts.sourceSite || opts.source_site);
    const verificationSite = (
      inferExecutionSiteFromUrl(verificationExpectedUrl) ||
      inferExecutionSiteFromUrl(initialUrl) ||
      hostSite ||
      explicitSite
    );
    const initialInvalidRoute = (
      (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(initialUrl)) ||
      (typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(initialUrl) &&
        (() => {
          const loc = parseThreadLocation(initialUrl);
          return !loc || !loc.isPromptRoute;
        })())
    );
    const initialThreadMismatch = Boolean(
      opts.expectedUrl &&
      (typeof isThreadLocationCompatible === 'function'
        ? !isThreadLocationCompatible(opts.expectedUrl, initialUrl)
        : initialUrl !== opts.expectedUrl)
    );
    if (initialInvalidRoute || initialThreadMismatch) {
      const msg = '画面またはスレッドが切り替わったため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      notifyResult({ ok: false, status: 'aborted', reason: 'thread_changed', message: msg });
      return;
    }
    const stopHandoffRequested = (
      typeof hasHandoffStopSignalInTurns === 'function' && hasHandoffStopSignalInTurns(ctx.modelTurns)
    );
    const autoRunEnabledNow = typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled();
    const isDiscoveryCtx = (
      typeof isDiscoveryUserContext === 'function' && isDiscoveryUserContext(ctx)
    );
    const isStrictDiscovery = (
      isDiscoveryCtx &&
      (typeof isStrictDiscoveryTurnContext !== 'function' || isStrictDiscoveryTurnContext(ctx))
    );
    const discoveryDetected = (
      typeof hasDiscoveryDirectiveInTurns === 'function' &&
      hasDiscoveryDirectiveInTurns(ctx.modelTurns, { discoveryContext: isDiscoveryCtx })
    );
    const hasPatchBlock = typeof hasPatchBlockInTurns === 'function' && hasPatchBlockInTurns(ctx.modelTurns);
    const hasCodeBlock = typeof hasCodeBlockInTurns === 'function' && hasCodeBlockInTurns(ctx.modelTurns);
    const hasApplyCommandMention = typeof hasApplyCommandInTurns === 'function' && hasApplyCommandInTurns(ctx.modelTurns);
    const isSecondStageThread = (
      typeof isSecondStageDiscoveryHandoffText === 'function' &&
      typeof extractSingleTurnText === 'function' &&
      Array.isArray(ctx.userTurns) &&
      ctx.userTurns.some((t) => isSecondStageDiscoveryHandoffText(extractSingleTurnText(t)))
    );
    const isSpecializedNonDiscoveryTab = Boolean(
      bindingState &&
      (bindingState.discoveryTaskActive || bindingState.autoSplitActive || bindingState.configInferActive)
    );
    // 1度目Discoveryフェーズではコードブロックではなく<dirs>と終了サインを最優先で検証する
    if (isDiscoveryCtx) {
      if (hasHandoffTransport && discoveryDetected && !stopHandoffRequested && (autoRunEnabledNow || autoRunAllowed || forceReverify)) {
        const userPromptText = typeof extractDiscoveryUserPromptText === 'function' ? extractDiscoveryUserPromptText(ctx) : '';
        triggerPatchHandoff(ctx, finishedRunSeq, false, {
          discovery: true,
          userPromptText,
          forceReverify,
          expectedUrl: verificationExpectedUrl,
          sourceSite: verificationSite || undefined,
          onDone: notifyResult,
        });
        return;
      }
      if (stopHandoffRequested && (!hasPatchBlock || isStrictDiscovery)) {
        if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
          triggerNoPatchTask(ctx, finishedRunSeq, {
            discoveryContext: true,
            stopHandoff: true,
            hasCodeBlock,
            hasApplyCommandMention,
            forceReverify,
            expectedUrl: verificationExpectedUrl,
            sourceSite: verificationSite || undefined,
            onDone: notifyResult,
          });
        } else {
          const stopDedupKey = currentSig + '::m' + manualActionEpoch + '::DISCOVERY_STOP';
          if (forceReverify || !executedKeys.has(stopDedupKey)) {
            markExecuted(stopDedupKey);
            if (typeof clearErrorPanel === 'function') clearErrorPanel();
            showToast('aiskel 終了合図を検知したため1度目探索を完了しました', false);
          }
          notifyResult({
            ok: true,
            status: 'completed',
            action: 'discovery_stop',
            message: 'aiskel 終了合図を検知したため1度目探索を完了しました',
          });
        }
        return;
      }
      if (isStrictDiscovery && !discoveryDetected) {
        if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
          triggerNoPatchTask(ctx, finishedRunSeq, {
            discoveryContext: true,
            hasCodeBlock,
            hasApplyCommandMention,
            forceReverify,
            expectedUrl: verificationExpectedUrl,
            sourceSite: verificationSite || undefined,
            onDone: notifyResult,
          });
        } else if (!autoRunEnabledNow && hasHandoffTransport) {
          const noDirOffKey = currentSig + '::m' + manualActionEpoch + '::NO_DIRS_OFF';
          if (forceReverify || !executedKeys.has(noDirOffKey)) {
            markExecuted(noDirOffKey);
            reportBridgeError(
              'aiskel 探索出力未完了',
              '1度目探索の有効な <dirs>...</dirs> を検出せずに推論が完了しました（意図的に終了する場合は末尾に [AISKEL-DONE] を出力してください）。'
            );
          }
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'missing_discovery_dirs',
            action: 'no_dirs',
            message: '1度目探索の有効な <dirs>...</dirs> を検出できませんでした',
          });
        } else {
          const msg = '1度目探索の有効な <dirs>...</dirs> を検出できませんでした';
          if (forceReverify) showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'missing_discovery_dirs',
            action: 'no_dirs',
            message: msg,
          });
        }
        return;
      }
    } else if (forceReverify && hasHandoffTransport && discoveryDetected && !stopHandoffRequested && !isSecondStageThread && !isSpecializedNonDiscoveryTab) {
      // リロードや仮想スクロールで1度目プロンプト文脈が脱落した状態からの手動再検証を救済
      const userPromptText = typeof extractDiscoveryUserPromptText === 'function' ? extractDiscoveryUserPromptText(ctx) : '';
      triggerPatchHandoff(ctx, finishedRunSeq, false, {
        discovery: true,
        userPromptText,
        forceReverify,
        expectedUrl: verificationExpectedUrl,
        sourceSite: verificationSite || undefined,
        onDone: notifyResult,
      });
      return;
    }
    // 自動送信ON時または手動再検証時は置換コード・終了合図検知で引き継ぎ/適用を起動
    if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && (hasPatchBlock || stopHandoffRequested)) {
      const explicitOpenNewTab = typeof opts.openNewTab === 'boolean'
        ? opts.openNewTab
        : (typeof opts.patchHandoffOpenNewTab === 'boolean' ? opts.patchHandoffOpenNewTab : undefined);
      triggerPatchHandoff(ctx, finishedRunSeq, stopHandoffRequested, {
        hasPatchBlock,
        forceReverify,
        expectedUrl: verificationExpectedUrl,
        sourceSite: verificationSite || undefined,
        newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl.trim() : opts.new_chat_url,
        openNewTab: explicitOpenNewTab,
        onDone: notifyResult,
      });
      return;
    }
    if (hasPatchBlock && typeof presentPatchIntentFromTurns === 'function') {
      const intentDedupKey = currentSig + '::m' + manualActionEpoch + '::PATCH_INTENT';
      if (forceReverify || !executedKeys.has(intentDedupKey)) {
        const shown = presentPatchIntentFromTurns(ctx, {
          hasPatchBlock: true,
          statusLabel: stopHandoffRequested ? 'パッチ検知（完了合図あり）' : 'パッチ検知（確認待ち）',
        });
        if (shown) {
          markExecuted(intentDedupKey);
        }
      }
    }
    if (stopHandoffRequested) {
      const stopDedupKey = currentSig + '::m' + manualActionEpoch + '::HANDOFF_STOP';
      if (forceReverify || !executedKeys.has(stopDedupKey)) {
        markExecuted(stopDedupKey);
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 終了合図を検知したため処理を完了しました', false);
      }
      notifyResult({
        ok: true,
        status: 'completed',
        action: 'handoff_stop',
        message: 'aiskel 終了合図を検知したため処理を完了しました',
      });
      return;
    }
    const commands = extractLatestCommands(ctx.modelTurns);
    if (!commands.length) {
      const isTaskWorkflow = Boolean(
        isDiscoveryCtx ||
        bindingState.isAutoGeneratedTab ||
        bindingState.discoveryTaskActive ||
        bindingState.autoSplitActive ||
        bindingState.configInferActive
      );
      if ((autoRunEnabledNow || (forceReverify && isTaskWorkflow)) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
        triggerNoPatchTask(ctx, finishedRunSeq, {
          discoveryContext: isDiscoveryCtx,
          hasCodeBlock,
          hasApplyCommandMention,
          forceReverify,
          expectedUrl: verificationExpectedUrl,
          sourceSite: verificationSite || undefined,
          onDone: notifyResult,
        });
      } else if (
        !autoRunEnabledNow &&
        hasHandoffTransport &&
        !hasPatchBlock &&
        !stopHandoffRequested &&
        !discoveryDetected &&
        isTaskWorkflow
      ) {
        const noPatchOffKey = currentSig + '::m' + manualActionEpoch + '::NO_PATCH_OFF';
        const errorTitle = isDiscoveryCtx
          ? 'aiskel 探索出力未完了'
          : 'aiskel コードブロック／コマンド未出力完了';
        const reasonDetail = isDiscoveryCtx
          ? '1度目探索の有効な <task> / <dirs> を検出せずに推論が完了しました（自動送信OFFのため次フェーズへの進行を停止しました）。'
          : (hasApplyCommandMention
            ? 'aiskel a は記載されていますが適用可能なパッチがなく、自動送信OFFのため次タスクへの進行を停止しました。'
            : (hasCodeBlock
              ? '適用可能なパッチ・aiskel c コマンドを検出せずに推論が完了しました（自動送信OFFのため次タスクへの進行を停止しました）。'
              : 'コードブロック・パッチ・aiskel c コマンドを検出せずに推論が完了しました（自動送信OFFのため次タスクへの進行を停止しました）。'));
        if (forceReverify || !executedKeys.has(noPatchOffKey)) {
          markExecuted(noPatchOffKey);
          reportBridgeError(errorTitle, reasonDetail);
        }
        notifyResult({
          ok: false,
          status: 'not_found',
          reason: 'no_actionable_target',
          hasCodeBlock,
          hasApplyCommandMention,
          message: reasonDetail,
        });
      } else if (forceReverify) {
        const hasUnclosedPatch = (
          !hasPatchBlock &&
          typeof hasUnclosedPatchStructure === 'function' &&
          typeof extractFullResponseText === 'function' &&
          hasUnclosedPatchStructure(extractFullResponseText(ctx.modelTurns))
        );
        if (hasPatchBlock && !hasHandoffTransport) {
          const msg = 'パッチブロックを検出しましたが引き継ぎ機能が利用できません';
          showToast('aiskel 再検証: ' + msg, true);
          notifyResult({ ok: false, status: 'error', reason: 'no_handoff_transport', hasCodeBlock, message: msg });
        } else if (hasUnclosedPatch) {
          const msg = '未完了のパッチ構文（閉じていない <<<< または <commit>）を検出しました';
          showToast('aiskel 再検証: ' + msg, true);
          notifyResult({ ok: false, status: 'not_found', reason: 'incomplete_patch', hasCodeBlock, message: msg });
        } else {
          const msg = hasApplyCommandMention
            ? 'aiskel a は記載されていますが適用可能なパッチが見つかりませんでした'
            : (hasCodeBlock
              ? 'コードブロックは検出されましたが、実行可能な aiskel c コマンドやパッチが見つかりませんでした'
              : '実行可能なコードブロック・パッチ・aiskel c コマンドが見つかりませんでした');
          showToast('aiskel 再検証: ' + msg, Boolean(hasApplyCommandMention));
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'no_actionable_target',
            hasCodeBlock,
            hasApplyCommandMention,
            message: msg,
          });
        }
      } else {
        notifyResult({
          ok: false,
          status: 'not_found',
          reason: 'no_actionable_target',
          hasCodeBlock,
          hasApplyCommandMention,
          message: '実行対象が見つかりませんでした',
        });
      }
      return;
    }
    const turnId = buildTurnIdentifier(ctx, finishedRunSeq);
    const commandsKey = commands.join('||');
    const dedupKey = turnId + '::' + commandsKey;
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      notifyResult({
        ok: false,
        status: 'skipped',
        reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
        action: 'commands',
        commands,
        message: inFlightKeys.has(dedupKey) ? 'コマンドを送信中です' : 'このコマンドは既に実行済みです',
      });
      return;
    }
    const preRunBtn = findPromptRunButton();
    // Gemini空入力時は送信ボタンが隠れるため入力欄要素フォールバックでスナップショットを取得
    const preInputFallback = !preRunBtn && typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    const preSnap = getPromptInputSnapshot(preRunBtn || preInputFallback);
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isCopyResponseDispatch: true,
      copyResponsePasteToken: 0,
      resetConsecutiveCounter: forceReverify,
      modelTurnRefs: ctx.modelTurns.slice(),
      modelTurnSigs: ctx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(ctx),
      userTurnCountBefore: ctx.userTurnCount,
      commandsKey,
      pasteSeqBefore: pasteEventSeq,
      inputTextBefore: preSnap.text,
      chipCountBefore: preSnap.chipCount,
      chipSignatureBefore: preSnap.chipSignature,
      hadContentBefore: preSnap.hasContent,
      responsePasted: false,
      commandOk: false,
    };
    inFlightKeys.add(dedupKey);
    const dispatchSite = inferExecutionSiteFromUrl(dispatchCtx.url) || verificationSite;
    dispatchCommands(
      {
        turn_id: turnId,
        commands,
        source_site: dispatchSite || undefined,
        source_url: dispatchCtx.url,
        tab_url: dispatchCtx.url,
        tab_title: document.title || '',
        page_focused: document.hasFocus() && document.visibilityState === 'visible',
        force: forceReverify,
        reverify: forceReverify,
      },
      (succeeded, responseData) => {
        inFlightKeys.delete(dedupKey);
        const abortedRes = checkVerifyCommandCallbackAborted(dispatchCtx, commands, forceReverify);
        if (abortedRes) {
          notifyResult(abortedRes);
          return;
        }
        const didPaste = Boolean(responseData && responseData.pasted);
        const serverSkipped = Boolean(succeeded && !didPaste && responseData && responseData.skipped);
        dispatchCtx.responsePasted = didPaste;
        dispatchCtx.commandOk = Boolean(succeeded);
        if (didPaste) {
          recordPendingCopyResponsePaste(dispatchCtx, succeeded);
        }
        if (succeeded || didPaste) {
          markExecuted(dedupKey);
          if (serverSkipped) {
            if (forceReverify) {
              showToast('aiskel 再検証: ' + String(responseData.message || 'このコマンドは既に処理済みです'), false);
            }
          } else if (shouldScheduleAutoRun(responseData, dispatchCtx)) {
            scheduleAutoRunAfterPaste(dispatchCtx);
          }
        }
        const okNow = Boolean((succeeded || didPaste) && !serverSkipped);
        notifyResult({
          ok: okNow,
          status: serverSkipped ? 'skipped' : (okNow ? 'dispatched' : 'error'),
          reason: serverSkipped ? 'duplicate_skipped' : (okNow ? '' : 'command_failed'),
          action: 'commands',
          commands,
          pasted: didPaste,
          data: responseData || null,
          message: serverSkipped
            ? String(responseData.message || 'このコマンドは既に処理済みです')
            : (okNow
              ? ('aiskel c コマンド (' + commands.length + '件) を実行しました')
              : String((responseData && (responseData.error || responseData.message)) || 'コマンド実行に失敗しました')),
        });
      }
    );
  }
