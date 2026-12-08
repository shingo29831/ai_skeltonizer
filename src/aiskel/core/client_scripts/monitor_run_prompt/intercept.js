  function canContinuePromptAppendFlow(flowSeq, startUrl, startLoc) {
    if (flowSeq !== runPromptAppendSeq) return false;
    if (!isMonitoringActive() || isInferring() || !isSameThreadForPromptAppend(startUrl, startLoc)) {
      return false;
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      return false;
    }
    return true;
  }

  function waitForSendableAndClickRun(runHost, submitBtn, flowSeq, startUrl, startLoc, deadline, onDone) {
    if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
      onDone(false, null, 'aborted');
      return;
    }
    const { activeHost, activeBtn } = resolveActiveRunTargets(runHost, submitBtn);
    const targetBtn = activeBtn || activeHost;
    if (targetBtn && hasRunPromptStopSignal(targetBtn, activeHost)) {
      onDone(false, null, 'aborted');
      return;
    }
    if (!targetBtn || !isTargetSendableForManualBypass(activeHost, activeBtn)) {
      if (Date.now() < deadline) {
        window.setTimeout(() => {
          waitForSendableAndClickRun(runHost, submitBtn, flowSeq, startUrl, startLoc, deadline, onDone);
        }, RUN_PROMPT_ENABLE_POLL_MS);
        return;
      }
      onDone(false, null, 'timeout');
      return;
    }
    onDone(true, targetBtn, '');
  }

  function matchesManualSubmitBypassTarget(rawTarget) {
    if (!pendingManualSubmitTarget) return false;
    const el = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (el === pendingManualSubmitTarget) return true;
    return Boolean(el && typeof pendingManualSubmitTarget.contains === 'function' && pendingManualSubmitTarget.contains(el));
  }

  function triggerManualRunClickBypass(targetBtn) {
    if (!targetBtn) return;
    pendingManualSubmitTarget = targetBtn;
    try {
      targetBtn.click();
    } finally {
      pendingManualSubmitTarget = null;
    }
  }

  function interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl) {
    // 未紐づけ状態で直接呼ばれた場合もプロンプト挿入を抑止
    if (!isTabBoundForRunPrompt()) {
      return;
    }
    if (typeof clearAutoRunTimer === 'function') {
      clearAutoRunTimer();
    }
    const flowSeq = ++runPromptAppendSeq;
    runPromptAppendInFlight = true;
    const startUrl = window.location.href;
    const startLoc = typeof parseThreadLocation === 'function' ? parseThreadLocation(startUrl) : null;
    let settled = false;
    let fetchResolved = false;
    let fetchTimeoutId = null;

    const abortFlow = () => {
      if (settled) return;
      settled = true;
      if (fetchTimeoutId !== null) {
        window.clearTimeout(fetchTimeoutId);
        fetchTimeoutId = null;
      }
      if (flowSeq === runPromptAppendSeq) {
        runPromptAppendInFlight = false;
      }
    };

    const submitNow = (targetBtn) => {
      if (settled) return;
      if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
        abortFlow();
        return;
      }
      settled = true;
      if (fetchTimeoutId !== null) {
        window.clearTimeout(fetchTimeoutId);
        fetchTimeoutId = null;
      }
      if (flowSeq === runPromptAppendSeq) {
        runPromptAppendInFlight = false;
      }
      const { activeBtn, activeHost } = resolveActiveRunTargets(runHost, targetBtn || submitBtn);
      if (!isTargetSendableForManualBypass(activeHost, activeBtn)) {
        showToast('aiskel 送信ボタンが無効状態のため送信できませんでした（もう一度Runを押してください）', true);
        return;
      }
      triggerManualRunClickBypass(activeBtn || activeHost);
    };

    const startSendWait = () => {
      waitForSendableAndClickRun(
        runHost,
        submitBtn,
        flowSeq,
        startUrl,
        startLoc,
        Date.now() + RUN_PROMPT_ENABLE_TIMEOUT_MS,
        (ok, targetBtn, reason) => {
          if (!ok) {
            abortFlow();
            if (reason === 'timeout') {
              showToast('aiskel プロンプト追記後の送信ボタン有効化がタイムアウトしました（もう一度Runを押してください）', true);
            }
            return;
          }
          submitNow(targetBtn);
        }
      );
    };

    const proceedWithSummaryPrompt = (combinedText, promptText, usedFallbackWarning, errDetail, resolvedPattern) => {
      if (settled || fetchResolved) return;
      fetchResolved = true;
      try {
        if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
          abortFlow();
          return;
        }
        const composerRoot = resolveRunPromptComposerRoot(runHost);
        const activeInput = (inputEl && inputEl.isConnected)
          ? normalizeRunPromptInputElement(inputEl)
          : resolveRunPromptInputElement(composerRoot, runHost);
        const curText = readComposerTextForAppend(activeInput);
        const curSnap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || activeInput) : null;
        if ((!curSnap || !curSnap.hasContent) && !curText.trim()) {
          abortFlow();
          return;
        }
        const cleanCombined = String(combinedText || '').trim();
        const cleanPrompt = String(promptText || '').trim();
        if (!cleanCombined || !activeInput) {
          if (usedFallbackWarning) {
            const suffix = errDetail ? (': ' + errDetail) : '';
            showToast('aiskel 要約・プロンプトの取得に失敗したためそのまま送信します' + suffix, true);
          }
          submitNow(submitBtn);
          return;
        }
        // 非同期取得中に切断・未紐づけ化した場合は挿入せず元の送信のみ通す
        if (!isTabBoundForRunPrompt()) {
          submitNow(submitBtn);
          return;
        }
        if (hasAiskelContextInConversation(cleanPrompt, cleanCombined)) {
          submitNow(submitBtn);
          return;
        }
        const isSlideResult = resolvedPattern === 'slide' || (typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide');
        const incomingPolicy = !isSlideResult && typeof extractReorganizePolicySectionFromText === 'function'
          ? extractReorganizePolicySectionFromText(cleanPrompt)
          : '';
        let updatedPolicyOnly = false;
        let textToInsert = '';
        let nextValue = '';
        const hasCustomAutoOrganizeInCur = (
          hasSpecializedAiskelPromptInText(curText) ||
          /^[ \t]*### Auto Organize Options[ \t]*$/m.test(curText)
        );
        if (
          !isSlideResult &&
          !hasCustomAutoOrganizeInCur &&
          incomingPolicy &&
          hasSummaryBundleMarkerInText(curText) &&
          typeof hasReorganizePolicySectionInText === 'function' &&
          hasReorganizePolicySectionInText(curText) &&
          typeof replaceReorganizePolicySectionInText === 'function'
        ) {
          const replacedPolicy = replaceReorganizePolicySectionInText(curText, incomingPolicy);
          if (replacedPolicy.found) {
            if (!replacedPolicy.changed) {
              submitNow(submitBtn);
              return;
            }
            if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
              cancelActivePasteTask();
            }
            updatedPolicyOnly = true;
            textToInsert = incomingPolicy;
            nextValue = typeof pasteTextIntoPromptInput === 'function' && pasteTextIntoPromptInput(activeInput, replacedPolicy.text)
              ? replacedPolicy.text
              : '';
          }
        }
        if (!updatedPolicyOnly) {
          if (hasAiskelPromptOrSummaryInInput(curText, cleanPrompt, cleanCombined)) {
            submitNow(submitBtn);
            return;
          }
          // スライド作成モード時はbaseプロンプト単独ではなくプロジェクト概要込みのcleanCombinedを優先する
          const hasBundleOnly = !isSlideResult && hasSummaryBundleMarkerInText(curText) && cleanPrompt && !isPromptAlreadyPresentInInput(curText, cleanPrompt);
          textToInsert = hasBundleOnly ? cleanPrompt : cleanCombined;
          nextValue = prependSummaryPromptAtTop(activeInput, textToInsert);
        }
        if (!nextValue) {
          showToast('aiskel 要約・プロンプトの挿入に失敗したためそのまま送信します', true);
          submitNow(submitBtn);
          return;
        }
        // ポリシー差し替えのみの場合は既存スレッドの種別（分割/レビュー等）を上書きしない
        if (!updatedPolicyOnly && resolvedPattern && typeof setActiveSummaryPromptPatternForThread === 'function') {
          setActiveSummaryPromptPatternForThread(resolvedPattern);
        }
        // Angular側ControlValueAccessorの入力値反映後にRunクリックを発火する
        window.setTimeout(() => {
          if (settled) return;
          try {
            if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
              abortFlow();
              return;
            }
            const verifyInput = activeInput.isConnected
              ? activeInput
              : resolveRunPromptInputElement(composerRoot, runHost);
            const verifiedNow = verifyInput
              ? (updatedPolicyOnly
                ? (() => {
                    const extracted = extractReorganizePolicySectionFromText(readComposerTextForAppend(verifyInput));
                    if (extracted === textToInsert) return true;
                    return typeof collapseWhitespaceForVerify === 'function'
                      && collapseWhitespaceForVerify(extracted) === collapseWhitespaceForVerify(textToInsert);
                  })()
                : isPromptAlreadyPresentInInput(readComposerTextForAppend(verifyInput), textToInsert))
              : true;
            if (verifyInput && !verifiedNow) {
              if (!pasteTextIntoPromptInput(verifyInput, nextValue)) {
                showToast('aiskel 要約・プロンプトの挿入反映に失敗したため送信を中断しました（もう一度Runを押してください）', true);
                abortFlow();
                return;
              }
              window.setTimeout(() => {
                if (settled) return;
                try {
                  startSendWait();
                } catch (_e) {
                  abortFlow();
                }
              }, RUN_PROMPT_CLICK_DELAY_MS);
              return;
            }
            startSendWait();
          } catch (_e) {
            abortFlow();
          }
        }, RUN_PROMPT_CLICK_DELAY_MS);
      } catch (_e) {
        abortFlow();
      }
    };

    const isSlideModeNow = typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide';
    const proceedWithCachedFallback = (errDetail) => {
      const cached = typeof getCachedSummaryPromptIfValid === 'function' ? getCachedSummaryPromptIfValid() : null;
      if (cached && cached.combinedText) {
        const inferredPattern = isSlideModeNow || cached.appMode === 'slide'
          ? 'slide'
          : (hasSpecializedAiskelPromptInText(cached.promptText || cached.combinedText) ? 'discovery' : 'default');
        proceedWithSummaryPrompt(cached.combinedText, cached.promptText || '', false, '', inferredPattern);
        return;
      }
      proceedWithSummaryPrompt('', '', true, errDetail, '');
    };

    fetchTimeoutId = window.setTimeout(() => {
      fetchTimeoutId = null;
      proceedWithCachedFallback('タイムアウト');
    }, RUN_PROMPT_FETCH_TIMEOUT_MS);

    const submitFetchOptions = typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
      ? { allow_reorganize: bindingState.allowReorganize }
      : undefined;
    const runFullSummaryFetch = () => {
      fetchSummaryPromptForSubmit((ok, combinedText, promptText, errMsg, resolvedPattern) => {
        if (fetchTimeoutId !== null) {
          window.clearTimeout(fetchTimeoutId);
          fetchTimeoutId = null;
        }
        if (ok && combinedText) {
          proceedWithSummaryPrompt(combinedText, promptText, false, '', resolvedPattern || '');
          return;
        }
        proceedWithCachedFallback(errMsg || '');
      }, submitFetchOptions);
    };
    const initComposerText = readComposerTextForAppend(inputEl);
    const hasCustomAutoOrganizeInInit = (
      hasSpecializedAiskelPromptInText(initComposerText) ||
      /^[ \t]*### Auto Organize Options[ \t]*$/m.test(initComposerText)
    );
    const canUsePromptOnlyPolicyFetch = Boolean(
      !isSlideModeNow &&
      !hasCustomAutoOrganizeInInit &&
      hasSummaryBundleMarkerInText(initComposerText) &&
      typeof hasReorganizePolicySectionInText === 'function' &&
      hasReorganizePolicySectionInText(initComposerText) &&
      typeof bindingTransport !== 'undefined' &&
      bindingTransport &&
      typeof bindingTransport.getPrompt === 'function'
    );
    if (canUsePromptOnlyPolicyFetch) {
      const promptOpts = submitFetchOptions
        ? { pattern: 'default', allow_reorganize: submitFetchOptions.allow_reorganize }
        : { pattern: 'default' };
      // バンドルとポリシーが既に入力済みの場合は不要なrun_syncを避けポリシー本文のみ取得
      bindingTransport.getPrompt(promptOpts, (res) => {
        if (settled || fetchResolved) return;
        const data = (res && res.data) || {};
        const promptOnly = res && res.connected && data.ok && typeof data.prompt === 'string' ? data.prompt : '';
        const latestComposerRoot = resolveRunPromptComposerRoot(runHost);
        const latestInput = (inputEl && inputEl.isConnected)
          ? normalizeRunPromptInputElement(inputEl)
          : resolveRunPromptInputElement(latestComposerRoot, runHost);
        const latestText = readComposerTextForAppend(latestInput);
        const canStillReplacePolicy = Boolean(
          promptOnly &&
          typeof extractReorganizePolicySectionFromText === 'function' &&
          extractReorganizePolicySectionFromText(promptOnly) &&
          hasSummaryBundleMarkerInText(latestText) &&
          hasReorganizePolicySectionInText(latestText)
        );
        if (canStillReplacePolicy) {
          if (fetchTimeoutId !== null) {
            window.clearTimeout(fetchTimeoutId);
            fetchTimeoutId = null;
          }
          if (typeof data.allow_reorganize === 'boolean' && typeof bindingState !== 'undefined' && bindingState && bindingState.allowReorganize === null) {
            bindingState.allowReorganize = data.allow_reorganize;
          }
          proceedWithSummaryPrompt(promptOnly, promptOnly, false, '', '');
          return;
        }
        if (res && res.reachable && !res.connected) {
          if (fetchTimeoutId !== null) {
            window.clearTimeout(fetchTimeoutId);
            fetchTimeoutId = null;
          }
          proceedWithCachedFallback(res.error || (data && data.message) || ('HTTP ' + (res.status || '?')));
          return;
        }
        runFullSummaryFetch();
      });
      return;
    }
    runFullSummaryFetch();
  }
