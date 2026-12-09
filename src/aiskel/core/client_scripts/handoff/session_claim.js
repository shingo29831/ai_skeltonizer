  const HANDOFF_CLAIM_RETRY_MS = 500;
  const HANDOFF_MAX_CLAIM_RETRIES = 30;
  const HANDOFF_CLAIM_WATCH_MAX_TICKS = 90;
  const EXT_PENDING_HANDOFF_STORAGE_KEY = 'aiskel_ext_pending_handoff_id';
  let handoffClaimInFlight = false;
  let handoffClaimWatchTimer = null;

  function savePendingHandoffIdFallback(handoffId) {
    const clean = String(handoffId || '').trim();
    if (!clean) return;
    try {
      window.sessionStorage.setItem(EXT_PENDING_HANDOFF_STORAGE_KEY, clean);
    } catch (_e) {}
  }

  function readPendingHandoffIdFallback() {
    if (typeof readExtensionHandoffIdFromHash === 'function') {
      const fromHash = readExtensionHandoffIdFromHash();
      if (fromHash) {
        savePendingHandoffIdFallback(fromHash);
        return fromHash;
      }
    }
    try {
      return String(window.sessionStorage.getItem(EXT_PENDING_HANDOFF_STORAGE_KEY) || '').trim();
    } catch (_e) {
      return '';
    }
  }

  function clearPendingHandoffIdFallback() {
    try {
      window.sessionStorage.removeItem(EXT_PENDING_HANDOFF_STORAGE_KEY);
    } catch (_e) {}
  }

  function ensureHandoffClaimWatcher() {
    if (handoffClaimWatchTimer !== null) return;
    let ticks = 0;
    handoffClaimWatchTimer = window.setInterval(() => {
      if (typeof activePasteTask !== 'undefined' && activePasteTask && activePasteTask.priority === 'handoff') {
        return;
      }
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
        return;
      }
      ticks += 1;
      if (ticks > HANDOFF_CLAIM_WATCH_MAX_TICKS) {
        window.clearInterval(handoffClaimWatchTimer);
        handoffClaimWatchTimer = null;
        return;
      }
      const hasMarker = Boolean(readPendingHandoffIdFallback()) || (
        typeof hasActiveHandoffUrlMarker === 'function' && hasActiveHandoffUrlMarker()
      );
      if (hasMarker || (typeof isCurrentTabBoundToApp === 'function' && isCurrentTabBoundToApp())) {
        runPendingHandoffPasteOnLoad(0);
      }
    }, 500);
  }

  function scheduleHandoffAutoRun(handoffId, pasteMeta) {
    if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
      return false;
    }
    const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
    const turnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isNewChatHandoff: true,
      requireAuthReadiness: true,
      handoffId: String(handoffId || ''),
      allowBackgroundDomSubmit: true,
      domPasteVerified: true,
      modelTurnRefs: turnCtx.modelTurns.slice(),
      modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(turnCtx),
      userTurnCountBefore: turnCtx.userTurnCount,
      commandsKey: 'HANDOFF::' + String(handoffId || ''),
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
      auto_run: isAutoRunEffectiveEnabled(),
      auto_run_allowed: autoRunAllowed,
    };
    if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
      return false;
    }
    scheduleAutoRunAfterPaste(dispatchCtx);
    return true;
  }

  function waitAndPasteHandoff(handoffId, textToPaste, remainingAutoTabs, handoffKind, targetFile, options) {
    handoffSessionActive = true;
    const opts = options || {};
    const sourceCommandNotice = String(opts.sourceCommandNotice || '').trim();
    const sourceCommandIsError = Boolean(opts.sourceCommandIsError);
    const handoffSettleMs = Math.max(
      HANDOFF_HYDRATION_SETTLE_MS,
      typeof HANDOFF_AUTH_READY_SETTLE_MS === 'number' ? HANDOFF_AUTH_READY_SETTLE_MS : HANDOFF_HYDRATION_SETTLE_MS
    );
    waitAndPasteText({
      textToPaste,
      priority: 'handoff',
      timeoutMs: HANDOFF_PASTE_TIMEOUT_MS,
      settleMs: handoffSettleMs,
      requireAuthReady: true,
      requireEmptyInput: false,
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        handoffSessionActive = false;
        if (typeof clearActiveSummaryPromptPatternForThread === 'function') {
          clearActiveSummaryPromptPatternForThread();
        }
        clearPendingHandoffIdFallback();
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        handoffTransport.ackHandoff(handoffId, () => {});
        if (sourceCommandNotice) {
          showToast(sourceCommandNotice, sourceCommandIsError);
        }
        const remainNote = typeof remainingAutoTabs === 'number'
          ? '（新規タブ自動作成の残り回数: ' + remainingAutoTabs + '）'
          : '';
        const toastTitle = handoffKind === 'discovery'
          ? 'aiskel スコープ限定バンドル (' + (targetFile || '') + ') と整理済みリクエストを貼り付け、VSCodeと紐づけました'
          : (handoffKind === 'file_split'
            ? 'aiskel 自動分割対象 (' + (targetFile || '') + ') の指示・要約を貼り付け、VSCodeと紐づけました'
            : (handoffKind === 'dir_organize'
              ? 'aiskel 階層整理対象 (' + (targetFile || '') + ') の指示・要約を貼り付け、VSCodeと紐づけました'
              : (handoffKind === 'config_infer'
                ? 'aiskel 設定推論 (' + (targetFile || 'ai_meta/config.json') + ') の指示・要約・設定を貼り付け、VSCodeと紐づけました'
                : 'aiskel レビュー指示・応答・要約を貼り付け、VSCodeと紐づけました')));
        showToast(toastTitle + remainNote, false);
        scheduleHandoffAutoRun(handoffId, pasteMeta);
      },
      onAborted: () => {
        handoffSessionActive = false;
      },
      onTimeout: (timeoutInfo) => {
        handoffSessionActive = false;
        // 終端失敗後のウォッチャー再起動による再claim・手動貼付妨害を防ぐ
        clearPendingHandoffIdFallback();
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        if (timeoutInfo && timeoutInfo.authBlocked && timeoutInfo.diagMessage) {
          const msg = '新規タブの認証・初期化完了を待機中にタイムアウトしました（' + timeoutInfo.diagMessage + '）';
          const canReportPanel = typeof reportBridgeError === 'function' && (
            typeof isMonitoringActive !== 'function' || isMonitoringActive()
          );
          if (canReportPanel) {
            reportBridgeError('aiskel 新規タブ認証待機タイムアウト', msg);
          } else {
            showToast('aiskel ' + msg, true);
          }
          return;
        }
        showToast('aiskel 新規タブの入力欄検出がタイムアウトしました（手動で貼り付けてください）', true);
      },
      onVerifyFailed: () => {
        handoffSessionActive = false;
        // 終端失敗後のウォッチャー再起動による再claim・手動貼付妨害を防ぐ
        clearPendingHandoffIdFallback();
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        showToast('aiskel 自動貼り付けの反映を確認できませんでした（手動で貼り付けてください）', true);
      },
    });
  }

  function runPendingHandoffPasteOnLoad(attempt) {
    if (!hasHandoffTransport || typeof handoffTransport.claimHandoff !== 'function') return;
    if (handoffClaimInFlight) return;
    if (typeof activePasteTask !== 'undefined' && activePasteTask && activePasteTask.priority === 'handoff') {
      return;
    }
    // 認証リダイレクト先ではclaimを消費せず遷移完了後の再読込・復帰に委ねる
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      ensureHandoffClaimWatcher();
      return;
    }
    const retryCount = attempt || 0;
    const pendingHid = readPendingHandoffIdFallback();
    if (pendingHid || hasActiveHandoffUrlMarker()) {
      handoffSessionActive = true;
      ensureHandoffClaimWatcher();
    }
    handoffClaimInFlight = true;
    handoffTransport.claimHandoff((res) => {
      handoffClaimInFlight = false;
      if (!res || !res.reachable) {
        if (retryCount < HANDOFF_MAX_CLAIM_RETRIES) {
          window.setTimeout(() => runPendingHandoffPasteOnLoad(retryCount + 1), HANDOFF_CLAIM_RETRY_MS);
        } else {
          handoffSessionActive = false;
        }
        return;
      }
      if (!res.data || !res.data.found || !res.data.handoff) {
        // 新タブ生成直後のbind競合やSPA遷移中の未登録を吸収するためマーカー保持中はリトライ
        if ((pendingHid || hasActiveHandoffUrlMarker()) && retryCount < HANDOFF_MAX_CLAIM_RETRIES) {
          window.setTimeout(() => runPendingHandoffPasteOnLoad(retryCount + 1), HANDOFF_CLAIM_RETRY_MS);
          return;
        }
        clearPendingHandoffIdFallback();
        handoffSessionActive = false;
        return;
      }
      // 貼付成功・ack完了前のリダイレクトや再試行に備えhandoff_idを保持し続ける
      if (res.data.handoff && res.data.handoff.handoff_id) {
        savePendingHandoffIdFallback(res.data.handoff.handoff_id);
      }
      if (res.data.binding && typeof applyBindingResponse === 'function') {
        const bindingData = Object.assign({}, res.data.binding);
        if (
          !bindingData.current_tab_id &&
          typeof bindingTransport !== 'undefined' &&
          bindingTransport &&
          typeof bindingTransport.getLocalTabId === 'function'
        ) {
          const localId = bindingTransport.getLocalTabId();
          if (localId) {
            bindingData.current_tab_id = localId;
            bindingData.is_current_tab_bound = Boolean(bindingData.bound && bindingData.tab_id === localId);
          }
        }
        applyBindingResponse({
          reachable: true,
          connected: true,
          status: 200,
          data: bindingData,
          error: '',
        });
      }
      const handoff = res.data.handoff;
      const textToPaste = handoff.combined_text || [handoff.response_text, handoff.summary_text].filter(Boolean).join('\n\n');
      if (!textToPaste) {
        clearPendingHandoffIdFallback();
        handoffSessionActive = false;
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        handoffTransport.ackHandoff(handoff.handoff_id, () => {});
        return;
      }
      waitAndPasteHandoff(
        handoff.handoff_id,
        textToPaste,
        handoff.remaining_auto_tabs,
        handoff.handoff_kind,
        handoff.target_file,
        {
          sourceCommandNotice: handoff.source_command_notice,
          sourceCommandIsError: handoff.source_command_is_error,
        }
      );
    });
  }
