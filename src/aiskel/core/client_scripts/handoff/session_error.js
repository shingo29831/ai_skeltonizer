  const MAX_AUTO_APPLY_ERROR_RETRIES = 2;
  const autoApplyErrorRetriesByThread = new Map();
  let lastAutoApplyErrorThreadKey = '';

  function getAutoApplyThreadKey() {
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.threadKey) return loc.threadKey;
    }
    return window.location.pathname || '__NEW_CHAT__';
  }

  function resetAutoApplyErrorRetries() {
    autoApplyErrorRetriesByThread.delete(getAutoApplyThreadKey());
    autoApplyErrorRetriesByThread.delete('__NEW_CHAT__');
    lastAutoApplyErrorThreadKey = '';
  }

  function reportHandoffSessionError(errorTitle, detail, errorReport, options) {
    const opts = options || {};
    const title = String(errorTitle || 'aiskel セッションエラー');
    const msg = String(detail || '処理中にエラーが発生しました');
    const report = String(errorReport || msg);
    const canPanel = typeof reportBridgeError === 'function' && (
      typeof isMonitoringActive !== 'function' || isMonitoringActive()
    );
    if (canPanel) {
      reportBridgeError(title, msg, report);
      if (opts.alsoToast && typeof showToast === 'function') {
        showToast(title + ': ' + msg, true);
      }
    } else if (typeof showToast === 'function') {
      showToast(title + ': ' + msg, true);
    }
  }

  function sendAutoApplyErrorToChat(data, detail, errorTitle, options) {
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
    const opts = options || {};
    const useServerRetryBudget = Boolean(opts.useServerRetryBudget);
    const errorReport = String(data.apply_error_report || detail || 'パッチの適用に失敗しました');
    const autoRunActive = typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled();
    if (!autoRunActive || typeof waitAndPasteText !== 'function') {
      reportHandoffSessionError(errorTitle, detail, errorReport);
      return;
    }
    const threadKey = getAutoApplyThreadKey();
    // 新規チャット送信後に/prompts/<id>へURL昇格した場合でも連続失敗回数を引き継ぐ
    if (
      threadKey !== '__NEW_CHAT__' &&
      lastAutoApplyErrorThreadKey === '__NEW_CHAT__' &&
      !autoApplyErrorRetriesByThread.has(threadKey) &&
      autoApplyErrorRetriesByThread.has('__NEW_CHAT__')
    ) {
      autoApplyErrorRetriesByThread.set(threadKey, autoApplyErrorRetriesByThread.get('__NEW_CHAT__'));
      autoApplyErrorRetriesByThread.delete('__NEW_CHAT__');
    }
    let nextRetry = 0;
    let maxRetryLimit = MAX_AUTO_APPLY_ERROR_RETRIES;
    if (useServerRetryBudget) {
      const rawRetry = opts.retryCount != null ? Number(opts.retryCount) : (data.retry_count != null ? Number(data.retry_count) : 1);
      const rawMax = opts.maxRetries != null ? Number(opts.maxRetries) : (data.max_retries != null ? Number(data.max_retries) : MAX_AUTO_APPLY_ERROR_RETRIES);
      nextRetry = Number.isFinite(rawRetry) ? rawRetry : 1;
      maxRetryLimit = Number.isFinite(rawMax) ? rawMax : MAX_AUTO_APPLY_ERROR_RETRIES;
      if (maxRetryLimit >= 0 && nextRetry > maxRetryLimit) {
        reportHandoffSessionError(errorTitle + ' (連続エラー停止)', detail, errorReport, { alsoToast: true });
        return;
      }
    } else {
      nextRetry = Number(autoApplyErrorRetriesByThread.get(threadKey) || 0) + 1;
      if (nextRetry > MAX_AUTO_APPLY_ERROR_RETRIES) {
        reportHandoffSessionError(errorTitle + ' (連続エラー停止)', detail, errorReport, { alsoToast: true });
        return;
      }
      autoApplyErrorRetriesByThread.set(threadKey, nextRetry);
      lastAutoApplyErrorThreadKey = threadKey;
    }
    const showFallbackError = (prefix) => {
      const msg = prefix ? (prefix + '\n' + detail) : detail;
      reportHandoffSessionError(errorTitle, msg, errorReport, { alsoToast: true });
    };
    const sourceUrl = window.location.href;
    const expectedUrl = opts.expectedUrl || sourceUrl;
    const initialTurnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [] };
    const startUserTurnCount = initialTurnCtx.userTurnCount || 0;
    const isThreadOrRouteInvalidForErrorPaste = () => {
      const curUrl = window.location.href;
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(curUrl)) return true;
      if (
        typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(curUrl)
      ) {
        const loc = parseThreadLocation(curUrl);
        if (!loc || !loc.isPromptRoute) return true;
      }
      if (typeof isThreadLocationCompatible === 'function') {
        return !isThreadLocationCompatible(expectedUrl, curUrl);
      }
      return curUrl !== expectedUrl;
    };
    const isBusyOrTurnAdvancedForErrorPaste = () => {
      if (typeof isInferring === 'function' && isInferring()) return true;
      if (
        (typeof pendingSubmitCtx !== 'undefined' && pendingSubmitCtx !== null) ||
        (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) ||
        (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)
      ) {
        return true;
      }
      if (typeof getTurnContext === 'function') {
        const curCtx = getTurnContext();
        if (curCtx && curCtx.userTurnCount > startUserTurnCount) return true;
      }
      return false;
    };
    if (isThreadOrRouteInvalidForErrorPaste()) return;
    if (isBusyOrTurnAdvancedForErrorPaste()) {
      showFallbackError('別の送信または推論が進行中のためエラー自動送信をスキップしました:');
      return;
    }
    const shouldAbortErrorPaste = () => (
      (typeof isMonitoringActive === 'function' && !isMonitoringActive()) ||
      isThreadOrRouteInvalidForErrorPaste() ||
      isBusyOrTurnAdvancedForErrorPaste()
    );
    showToast(errorTitle + ': ' + detail, true);
    showToast('aiskel エラー内容をチャットへ送信します (' + nextRetry + '/' + maxRetryLimit + ')', true);
    const started = waitAndPasteText({
      textToPaste: errorReport,
      priority: 'normal',
      timeoutMs: typeof SUMMARY_PROMPT_PASTE_TIMEOUT_MS === 'number' ? SUMMARY_PROMPT_PASTE_TIMEOUT_MS : 10000,
      settleMs: 120,
      requireEmptyInput: false,
      replaceExisting: false,
      exactDuplicateCheck: false,
      abortIf: shouldAbortErrorPaste,
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        if (shouldAbortErrorPaste()) return;
        if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
          showFallbackError('自動送信機能が利用できないためエラー文を貼り付けました:');
          return;
        }
        const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
        const turnCtx = typeof getTurnContext === 'function'
          ? getTurnContext()
          : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
        const dispatchCtx = {
          url: window.location.href,
          resolvedUrl: window.location.href,
          allowBackgroundDomSubmit: true,
          domPasteVerified: true,
          resetConsecutiveCounter: true,
          modelTurnRefs: turnCtx.modelTurns.slice(),
          modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
          modelContentSig: buildModelContentSignature(turnCtx),
          userTurnCountBefore: turnCtx.userTurnCount,
          commandsKey: 'APPLY_ERR::' + threadKey + '::' + nextRetry + '::' + Date.now(),
          pasteSeqBefore: pasteEventSeq,
          inputTextBefore: preSnap ? preSnap.text : '',
          chipCountBefore: preSnap ? preSnap.chipCount : 0,
          chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
          hadContentBefore: preSnap ? preSnap.hasContent : false,
          responsePasted: true,
          commandOk: true,
        };
        const syntheticResponse = {
          pasted: true,
          auto_run: typeof isAutoRunEffectiveEnabled === 'function' ? isAutoRunEffectiveEnabled() : false,
          auto_run_allowed: typeof autoRunAllowed !== 'undefined' ? Boolean(autoRunAllowed) : false,
        };
        if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
          showFallbackError('自動送信をスケジュールできませんでした:');
          return;
        }
        try {
          scheduleAutoRunAfterPaste(dispatchCtx);
        } catch (err) {
          showFallbackError('自動送信の開始中にエラーが発生しました: ' + (err && err.message ? err.message : String(err)));
        }
      },
      onAborted: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット欄へのエラー貼付が中断されました:');
      },
      onTimeout: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット入力欄が見つからずエラーを送信できませんでした:');
      },
      onVerifyFailed: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット欄へのエラー反映を確認できませんでした:');
      },
    });
    if (!started) {
      showFallbackError('チャット貼付タスクを開始できませんでした:');
    }
  }

  function formatAppliedCommandNotice(data, fallbackMessage) {
    const rawDetail = String((data && data.apply_message) || '').trim();
    if (!rawDetail) return fallbackMessage;
    if (!fallbackMessage || rawDetail === fallbackMessage) return rawDetail;
    if (data && data.stop_signal_detected) {
      return 'aiskel 欠陥なし合図を検知 -> ' + rawDetail;
    }
    if (data && data.limit_reached) {
      return 'aiskel 新規タブ上限到達 -> ' + rawDetail;
    }
    return rawDetail;
  }

  function handleTerminalAutoApplyNotice(data, appliedMessage, skippedFallback, options) {
    const opts = options || {};
    if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
    if (typeof handleConfigInferTerminalApplyResult === 'function' && handleConfigInferTerminalApplyResult(data)) {
      return;
    }
    if (typeof handleAutoSplitTerminalApplyResult === 'function' && handleAutoSplitTerminalApplyResult(data)) {
      return;
    }
    if (data.apply_attempted) {
      if (data.applied) {
        resetAutoApplyErrorRetries();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast(formatAppliedCommandNotice(data, appliedMessage), Boolean(data.apply_test_failed));
        if (data.next_task_handoff) {
          showToast(
            'aiskel 分割タスク (' + (data.task_index || '?') + '/' + (data.total_tasks || '?') + ') を新タブで開始します',
            false
          );
        } else if (data.all_tasks_completed) {
          showToast(
            'aiskel 分割タスク: 全 ' + (data.total_tasks || 0) + ' 件の実装・適用が完了しました！',
            false
          );
          if (typeof showTaskCompletionPopup === 'function') {
            showTaskCompletionPopup(data);
          }
        } else if (data.next_task_error) {
          reportHandoffSessionError('aiskel 次タスク引き継ぎエラー', String(data.next_task_error), String(data.next_task_error), { alsoToast: true });
        }
      } else {
        const detail = data.apply_message || 'パッチの自動適用に失敗しました';
        const errorTitle = data.apply_phase === 'check'
          ? 'aiskel 置換検証エラー (aiskel check)'
          : 'aiskel 自動適用エラー (aiskel a)';
        sendAutoApplyErrorToChat(data, detail, errorTitle, { expectedUrl: opts.expectedUrl });
      }
      return;
    }
    if (data.next_task_handoff) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      const prefix = data.task_skipped ? 'aiskel タスクスキップ' : 'aiskel 変更なし完了';
      showToast(
        prefix + ' -> 分割タスク (' + (data.task_index || '?') + '/' + (data.total_tasks || '?') + ') を新タブで開始します',
        false
      );
      return;
    }
    if (data.all_tasks_completed) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast(
        'aiskel 分割タスク: 全 ' + (data.total_tasks || 0) + ' 件が完了しました！',
        false
      );
      if (typeof showTaskCompletionPopup === 'function') {
        showTaskCompletionPopup(data);
      }
      return;
    }
    if (data.next_task_error) {
      reportHandoffSessionError('aiskel 次タスク引き継ぎエラー', String(data.next_task_error), String(data.next_task_error), { alsoToast: true });
      return;
    }
    skippedFallback();
  }

  function handleNoPatchTaskResult(data, options) {
    const opts = options || {};
    if (!data || data.duplicate_skipped) return;
    if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
    if (data.should_retry) {
      const retryTitle = data.discovery_mode
        ? 'aiskel 探索出力不備（<task>/<dirs> 再出力要求）'
        : 'aiskel パッチ未出力（再出力要求）';
      const retryFallback = data.discovery_mode
        ? '有効な <task> / <dirs> が出力されませんでした'
        : 'コードブロック・パッチが出力されませんでした';
      const retryDetail = String(data.message || retryFallback);
      const retryReport = data.apply_error_report || data.retry_prompt || retryDetail;
      const retryPayload = data.apply_error_report ? data : Object.assign({}, data, { apply_error_report: retryReport });
      sendAutoApplyErrorToChat(
        retryPayload,
        retryDetail,
        retryTitle,
        {
          useServerRetryBudget: true,
          retryCount: data.retry_count,
          maxRetries: data.max_retries,
          expectedUrl: opts.expectedUrl,
        }
      );
      return;
    }
    if (data.continue_auto_organize || data.action === 'organize_task_completed') {
      const fallbackMsg = data.message || '変更不要のため1件完了として次へ進みます';
      handleTerminalAutoApplyNotice(
        data,
        fallbackMsg,
        () => {
          resetAutoApplyErrorRetries();
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast(fallbackMsg, false);
        },
        { expectedUrl: opts.expectedUrl }
      );
      return;
    }
    if (data.next_task_handoff || data.all_tasks_completed || data.next_task_error) {
      handleTerminalAutoApplyNotice(data, data.message || 'タスクを進行しました', () => {}, { expectedUrl: opts.expectedUrl });
      return;
    }
    if (data.discovery_stopped || data.action === 'discovery_stopped') {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast('aiskel 終了合図を検知したため1度目探索を完了しました', false);
      return;
    }
    if (data.action === 'no_op' && data.stop_signal_detected) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast('aiskel 完了合図を検知しました（適用対象の置換コードがないためスキップしました）', false);
      return;
    }
    if (data.exhausted) {
      if (typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
        if (typeof clearAutoSplitState === 'function') clearAutoSplitState();
        if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
      }
      if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
        if (typeof clearConfigInferState === 'function') clearConfigInferState();
        if (typeof syncConfigInferUiState === 'function') syncConfigInferUiState();
      }
      const stopTitle = data.discovery_mode
        ? 'aiskel 探索出力未検知停止'
        : 'aiskel パッチ未出力停止';
      const defaultMsg = data.discovery_mode
        ? '1度目探索の <task>/<dirs> 未出力が連続したため停止しました'
        : 'コードブロック・パッチ未出力が連続したため停止しました';
      const msg = String(data.message || defaultMsg);
      reportHandoffSessionError(stopTitle, msg, msg);
      return;
    }
    if (data.action === 'no_op' && data.has_apply_command_mention) {
      showToast('aiskel a が検出されましたが適用可能なパッチが見つかりませんでした', false);
      return;
    }
  }
