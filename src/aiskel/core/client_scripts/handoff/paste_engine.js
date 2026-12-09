  function cancelActivePasteTask(options) {
    if (activePasteTask && typeof activePasteTask.cancel === 'function') {
      activePasteTask.cancel(options);
    }
    activePasteTask = null;
  }

  function waitAndPasteText(options) {
    const textToPaste = options.textToPaste;
    const priority = options.priority || 'normal';
    if (activePasteTask && activePasteTask.priority === 'handoff' && priority !== 'handoff') {
      return false;
    }
    // 先行タスクのinFlightロックや状態解放を確実にするため中断コールバックを通知する
    cancelActivePasteTask({ notifyAbort: true });
    const taskId = ++pasteTaskSeq;
    const timeoutMs = options.timeoutMs || HANDOFF_PASTE_TIMEOUT_MS;
    const settleMs = options.settleMs !== undefined ? options.settleMs : HANDOFF_HYDRATION_SETTLE_MS;
    const requireEmptyInput = Boolean(options.requireEmptyInput);
    const requireAuthReady = options.requireAuthReady !== undefined
      ? Boolean(options.requireAuthReady)
      : priority === 'handoff';
    const insertPosition = options.insertPosition === 'prepend' ? 'prepend' : 'append';
    const abortIf = options.abortIf || null;
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const SOFT_AUTH_GRACE_MS = 3000;
    let finished = false;
    let observerHandle = null;
    let pollTimer = null;
    let settleTimer = null;
    let verifyTimer = null;
    let settlingPaste = false;
    let waitingForAuthReadiness = false;
    let initialSnapshotCaptured = false;
    let pasteRetries = 0;
    let draftPrefix = '';
    let draftSuffix = '';
    let preInputSnap = null;
    let lastAuthReadiness = null;

    const cleanup = () => {
      if (observerHandle) {
        observerHandle.disconnect();
        observerHandle = null;
      }
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (verifyTimer !== null) {
        window.clearTimeout(verifyTimer);
        verifyTimer = null;
      }
      if (activePasteTask && activePasteTask.id === taskId) {
        activePasteTask = null;
      }
    };

    const isInactive = () => finished || taskId !== pasteTaskSeq;
    const finishWithAbort = () => {
      finished = true;
      cleanup();
      if (options.onAborted) options.onAborted();
    };

    activePasteTask = {
      id: taskId,
      priority,
      cancel: (cancelOpts) => {
        if (finished) return;
        // 未紐づけ解除等による明示中断時は呼び出し元のinFlightロックを確実に解放させる
        if (cancelOpts && cancelOpts.notifyAbort) {
          finishWithAbort();
          return;
        }
        finished = true;
        cleanup();
      },
    };

    const formatPasteAuthBlockReason = (readiness) => {
      if (!readiness) return '';
      if (readiness.hasAuthError && readiness.authErrorMessage) {
        return '認証または権限エラーを検出しました: ' + readiness.authErrorMessage;
      }
      const isGemini = typeof isGeminiReadinessContext === 'function' && isGeminiReadinessContext();
      const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
      if (reasons.includes('auth_redirect')) return 'Google認証リダイレクトの完了を待機しています';
      if (reasons.includes('sign_in_required')) return 'Googleアカウントへのログインが必要です';
      if (reasons.includes('authuser_mismatch')) return 'URL指定アカウントとログイン中アカウントが一致しません';
      if (reasons.includes('account_loading') || reasons.includes('account_unconfirmed')) {
        return 'アカウント認証の完了を待機しています';
      }
      if (reasons.includes('model_loading') || reasons.includes('model_unready')) {
        return 'モデル設定の読み込み完了を待機しています';
      }
      if (reasons.includes('page_loading') || reasons.includes('document_loading')) {
        return isGemini
          ? 'Geminiのページ初期化完了を待機しています'
          : 'Google AI Studioのページ初期化完了を待機しています';
      }
      if (reasons.includes('invalid_route')) return 'プロンプト画面への遷移完了を待機しています';
      if (reasons.includes('composer_unready')) return 'プロンプト入力欄の準備完了を待機しています';
      if (reasons.includes('run_button_missing') || reasons.includes('send_button_missing')) {
        return isGemini ? '送信ボタンの表示を待機しています' : 'Runボタンの表示を待機しています';
      }
      return 'タブの認証・初期化完了を待機しています';
    };

    const isPageReadyForPaste = () => {
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
        lastAuthReadiness = { ready: false, hasAuthError: false, reasons: ['auth_redirect'] };
        return false;
      }
      if (typeof getPageAuthReadinessState !== 'function') {
        lastAuthReadiness = null;
        return true;
      }
      const readiness = getPageAuthReadinessState();
      if (!readiness) {
        lastAuthReadiness = null;
        return true;
      }
      const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
      const hardBlockingReasons = [
        'document_loading',
        'auth_redirect',
        'invalid_route',
        'sign_in_required',
        'auth_or_permission_error',
        'authuser_mismatch',
        'account_loading',
        'model_loading',
        'page_loading',
      ];
      const hardBlocked = Boolean(
        readiness.hasAuthError ||
        readiness.pageLoading ||
        reasons.some((r) => hardBlockingReasons.includes(r))
      );
      if (hardBlocked) {
        lastAuthReadiness = readiness;
        return false;
      }
      const nonPasteBlockingReasons = reasons.filter((r) => (
        r !== 'run_button_missing' && r !== 'send_button_missing'
      ));
      // Gemini新UIは入力後に送信ボタンが出現するため貼付・検証フェーズではrun_button_missing単独で遮断しない
      if (
        typeof isGeminiReadinessContext === 'function' &&
        isGeminiReadinessContext() &&
        readiness.composerReady &&
        reasons.length > 0 &&
        nonPasteBlockingReasons.length === 0
      ) {
        lastAuthReadiness = null;
        return true;
      }
      if (requireAuthReady && !readiness.ready) {
        // UI構造差でaccount_unconfirmed/model_unreadyが解消しない場合でも猶予経過後は貼付を許可する
        const graceExpired = (Date.now() - startedAt) >= SOFT_AUTH_GRACE_MS;
        if (!graceExpired) {
          lastAuthReadiness = readiness;
          return false;
        }
      }
      lastAuthReadiness = null;
      return true;
    };

    const attemptPaste = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (isInactive() || settlingPaste) return;
      if (abortIf && abortIf()) {
        finishWithAbort();
        return;
      }
      if (Date.now() > deadline) {
        finished = true;
        cleanup();
        if (options.onTimeout) {
          const authBlocked = Boolean(lastAuthReadiness && !lastAuthReadiness.ready);
          options.onTimeout({
            reason: authBlocked ? 'auth_not_ready' : 'input_timeout',
            authBlocked,
            diagMessage: authBlocked ? formatPasteAuthBlockReason(lastAuthReadiness) : '',
            readiness: lastAuthReadiness,
          });
        }
        return;
      }
      if (isInferring()) {
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      if (!isPageReadyForPaste()) {
        waitingForAuthReadiness = true;
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      waitingForAuthReadiness = false;
      const inputEl = findPromptInputElement();
      if (!inputEl) {
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      settlingPaste = true;
      // Angular SPAの初期フォームリセットで入力が消されないよう少し待機してから貼り付ける
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        if (isInactive()) return;
        if (abortIf && abortIf()) {
          finishWithAbort();
          return;
        }
        if (isInferring()) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        // 安定化待機中のリダイレクトや再ロードによる未認証貼付・早期ackを防止する
        if (!isPageReadyForPaste()) {
          settlingPaste = false;
          waitingForAuthReadiness = true;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        waitingForAuthReadiness = false;
        const rawReadyEl = findPromptInputElement() || inputEl;
        const readyEl = typeof resolvePromptEditableTarget === 'function'
          ? resolvePromptEditableTarget(rawReadyEl)
          : rawReadyEl;
        // .ql-editor未水和・不可視・.ql-clipboard・編集不可状態で初回スナップショットが固定化されないよう再待機
        if (isInvalidPasteTarget(readyEl)) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        const existing = getEditableInputText(readyEl);
        const existingIsEmptyOrPlaceholder = isTargetPlaceholderOnly(readyEl, existing);
        const collapsedExpected = collapseWhitespaceForVerify(textToPaste);
        const duplicateFound = !existingIsEmptyOrPlaceholder && (
          options.exactDuplicateCheck
            ? Boolean(collapsedExpected) && collapseWhitespaceForVerify(existing).includes(collapsedExpected)
            : isHandoffTextPresent(existing, textToPaste)
        );
        if (duplicateFound) {
          // 既存反映済みでもql-blank残存やGemini送信ボタン未出現なら同期イベントを補完
          if (
            isQuillEditorElement(readyEl) &&
            (
              (readyEl.classList && readyEl.classList.contains('ql-blank')) ||
              isGeminiNewComposerWaitingForSendButton(readyEl)
            )
          ) {
            if (readyEl.classList) {
              readyEl.classList.remove('ql-blank');
            }
            focusEditableTargetSafely(readyEl);
            dispatchQuillSyncEvents(readyEl, existing, 'insertText');
          }
          finished = true;
          cleanup();
          if (options.onSuccess) options.onSuccess(true, false, { preSnap: preInputSnap });
          return;
        }
        // リトライ・認証再待機時は初回貼付の未反映断片が残るため空入力検査と下書き取得は初回のみ実施
        if (!initialSnapshotCaptured) {
          initialSnapshotCaptured = true;
          const snapAnchor = (typeof findPromptRunButton === 'function' ? findPromptRunButton() : null) || readyEl;
          preInputSnap = typeof getPromptInputSnapshot === 'function'
            ? getPromptInputSnapshot(snapAnchor)
            : null;
          const isInputEmptyNow = typeof isPromptInputEmpty === 'function'
            ? isPromptInputEmpty(readyEl)
            : existingIsEmptyOrPlaceholder;
          if (requireEmptyInput && !isInputEmptyNow) {
            finished = true;
            cleanup();
            if (options.onSkippedNonEmpty) options.onSkippedNonEmpty();
            return;
          }
          if (!options.replaceExisting && !requireEmptyInput && !existingIsEmptyOrPlaceholder) {
            if (insertPosition === 'prepend') {
              const cleanExisting = existing.replace(/^(?:[ \t\u200B-\u200F\u2060\uFEFF]*\r?\n)+/, '');
              draftSuffix = '\n\n' + cleanExisting;
            } else {
              draftPrefix = existing + '\n\n';
            }
          }
        }
        const nextValue = draftPrefix + textToPaste + draftSuffix;
        const ok = pastePromptValue(readyEl, nextValue, pasteRetries > 0);
        if (!ok) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        let quillSyncAttempts = 0;
        const runVerifyCheck = () => {
          verifyTimer = null;
          if (isInactive()) return;
          // 貼付直後の手動送信や画面遷移で空になった場合に誤リトライ・誤エラーを出さないよう検証前にも確認
          if (abortIf && abortIf()) {
            finishWithAbort();
            return;
          }
          if (!isPageReadyForPaste()) {
            settlingPaste = false;
            waitingForAuthReadiness = true;
            pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
            return;
          }
          waitingForAuthReadiness = false;
          const rawVerifyEl = findPromptInputElement() || readyEl;
          const verifyEl = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(rawVerifyEl)
            : rawVerifyEl;
          // 再マウントでDOMから切断されたreadyElや不可視/.ql-clipboardの偽陽性を防ぐ
          const verifyInvalidTarget = isInvalidPasteTarget(verifyEl);
          // SPA初期ハイドレーション中の要素差し替えはリトライ回数を消費せず再待機する
          if (verifyInvalidTarget) {
            settlingPaste = false;
            pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
            return;
          }
          const currentVal = getEditableInputText(verifyEl);
          const verifyOnlyPlaceholder = isTargetPlaceholderOnly(verifyEl, currentVal);
          // 既存下書きやプレースホルダーのみ残った場合を弾くため貼付テキスト本体のアンカー一致を検証
          if (verifyOnlyPlaceholder || !isHandoffTextPresent(currentVal, textToPaste)) {
            if (pasteRetries < HANDOFF_MAX_PASTE_RETRIES) {
              pasteRetries += 1;
              settlingPaste = false;
              pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
              return;
            }
            finished = true;
            cleanup();
            if (options.onVerifyFailed) options.onVerifyFailed();
            return;
          }
          // DOM反映後にql-blank残存やGemini送信ボタン未出現なら1回だけ再同期イベントを発火して確認
          const needsQuillResync = Boolean(
            isQuillEditorElement(verifyEl) &&
            quillSyncAttempts < 1 &&
            (
              (verifyEl.classList && verifyEl.classList.contains('ql-blank')) ||
              isGeminiNewComposerWaitingForSendButton(verifyEl)
            )
          );
          if (needsQuillResync) {
            quillSyncAttempts += 1;
            if (verifyEl.classList) {
              verifyEl.classList.remove('ql-blank');
            }
            focusEditableTargetSafely(verifyEl);
            dispatchQuillSyncEvents(verifyEl, currentVal, 'insertText');
            verifyTimer = window.setTimeout(runVerifyCheck, HANDOFF_QUILL_SYNC_DELAY_MS);
            return;
          }
          finished = true;
          cleanup();
          if (options.onSuccess) options.onSuccess(false, Boolean(draftPrefix || draftSuffix), { preSnap: preInputSnap });
        };
        verifyTimer = window.setTimeout(runVerifyCheck, HANDOFF_VERIFY_DELAY_MS);
      }, settleMs);
    };

    observerHandle = new MutationObserver(() => {
      if (!isInactive() && !settlingPaste && !waitingForAuthReadiness && findPromptInputElement()) {
        attemptPaste();
      }
    });
    if (document.body) {
      observerHandle.observe(document.body, { childList: true, subtree: true });
    }
    attemptPaste();
    return true;
  }

  function pasteSummaryAndPromptToChat(combinedText, options) {
    const cleanText = String(combinedText || '').trim();
    const opts = typeof options === 'function' ? { onDone: options } : (options || {});
    const notifyDone = (ok, message) => {
      if (typeof opts.onDone === 'function') opts.onDone(ok, message || '');
    };
    if (!cleanText) {
      showToast('aiskel 挿入する要約・プロンプトが空です', true);
      notifyDone(false, '挿入する要約・プロンプトが空です');
      return false;
    }
    if (isHandoffPendingOrActive()) {
      showToast('aiskel 新規タブ引き継ぎ処理中のため挿入をスキップしました', true);
      notifyDone(false, '新規タブ引き継ぎ処理中のため挿入をスキップしました');
      return false;
    }
    return waitAndPasteText({
      textToPaste: cleanText,
      priority: 'normal',
      timeoutMs: SUMMARY_PROMPT_PASTE_TIMEOUT_MS,
      settleMs: 120,
      requireEmptyInput: false,
      exactDuplicateCheck: true,
      insertPosition: 'prepend',
      abortIf: () => isHandoffPendingOrActive(),
      onAborted: () => {
        notifyDone(false, '挿入が中断されました');
      },
      onSuccess: (alreadyPresent, insertedWithDraft) => {
        const isSlideMode = Boolean(opts.isSlideMode);
        const targetLabel = isSlideMode ? 'スライド作成プロンプトとプロジェクト概要' : 'プロジェクト要約とプロンプト';
        if (alreadyPresent) {
          showToast('aiskel ' + targetLabel + 'は既にチャット欄に入っています', false);
          notifyDone(true, '既にチャット欄に入っています');
        } else {
          showToast(
            insertedWithDraft
              ? ('aiskel 入力途中のチャットの上部に' + targetLabel + 'を挿入しました')
              : ('aiskel ' + targetLabel + 'をチャット欄に挿入しました'),
            false
          );
          notifyDone(true, '');
        }
      },
      onTimeout: () => {
        showToast('aiskel チャット入力欄が見つからず挿入できませんでした', true);
        notifyDone(false, 'チャット入力欄が見つかりませんでした');
      },
      onVerifyFailed: () => {
        showToast('aiskel プロジェクト要約とプロンプトの挿入を確認できませんでした', true);
        notifyDone(false, 'チャット欄への挿入を確認できませんでした');
      },
    });
  }
