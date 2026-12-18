  function stripAutoRunInvisibleChars(text) {
    if (typeof stripInvisiblePromptChars === 'function') {
      return stripInvisiblePromptChars(text);
    }
    return String(text || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '').trim();
  }

  function isAutoRunQuillEditorElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && (el.matches('.ql-clipboard') || (el.closest && el.closest('.ql-clipboard')))) {
      return false;
    }
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') return false;
    if (tag === 'RICH-TEXTAREA' && !el.isContentEditable) return false;
    return Boolean(
      (el.classList && el.classList.contains('ql-editor')) ||
      (el.closest && el.closest('rich-textarea'))
    );
  }

  function getAutoRunQuillEditorText(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.matches && (el.matches('.ql-clipboard') || (el.closest && el.closest('.ql-clipboard')))) {
      return '';
    }
    const raw = typeof getEditableInputText === 'function'
      ? getEditableInputText(el)
      : (typeof el.innerText === 'string' && el.innerText.length > 0 ? el.innerText : (el.textContent || ''));
    return stripAutoRunInvisibleChars(raw);
  }

  function isAutoRunQuillPlaceholderOnly(el, cleanText) {
    if (!el || (el.nodeType !== undefined && el.nodeType !== 1)) return !cleanText;
    if (!cleanText) return true;
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, cleanText);
    }
__STANDALONE_PLACEHOLDER_MATCH_JS__
  }

  function getAutoRunPromptInputSnapshot(runBtn) {
    const inputEl = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    const primaryAnchor = runBtn || inputEl;
    let snap = typeof getPromptInputSnapshot === 'function'
      ? getPromptInputSnapshot(primaryAnchor)
      : null;
    // runBtn起点でコンテナまたは内容を特定できない新UI配置では入力要素起点で補完する
    if (runBtn && inputEl && inputEl !== runBtn && typeof getPromptInputSnapshot === 'function' && (!snap || !snap.hasContainer || !snap.hasContent)) {
      const inputSnap = getPromptInputSnapshot(inputEl);
      if (inputSnap && (inputSnap.hasContainer || inputSnap.hasContent)) {
        snap = inputSnap;
      }
    }
    const isQuill = isAutoRunQuillEditorElement(inputEl);
    if (!snap) {
      if (!inputEl) {
        return {
          hasContainer: false,
          hasContent: false,
          hasText: false,
          hasChips: false,
          text: '',
          chipCount: 0,
          chipSignature: '0::',
          isAttachmentLoading: false,
        };
      }
      const cleanInputText = isQuill
        ? getAutoRunQuillEditorText(inputEl)
        : stripAutoRunInvisibleChars(typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const hasInputText = isQuill
        ? !isAutoRunQuillPlaceholderOnly(inputEl, cleanInputText)
        : cleanInputText.length > 0;
      return {
        hasContainer: true,
        hasContent: hasInputText,
        hasText: hasInputText,
        hasChips: false,
        text: hasInputText ? cleanInputText : '',
        chipCount: 0,
        chipSignature: '0::',
        isAttachmentLoading: false,
      };
    }
    let effectiveSnap = snap;
    const chipCount = typeof effectiveSnap.chipCount === 'number' ? effectiveSnap.chipCount : 0;
    const cleanSnapText = typeof effectiveSnap.text === 'string' ? stripAutoRunInvisibleChars(effectiveSnap.text) : '';
    if (effectiveSnap.hasContent && typeof effectiveSnap.text === 'string' && !cleanSnapText && chipCount === 0) {
      effectiveSnap = Object.assign({}, effectiveSnap, { hasContent: false, hasText: false, text: '' });
    }
    if (isQuill) {
      const quillCleanText = getAutoRunQuillEditorText(inputEl);
      const quillEmpty = isAutoRunQuillPlaceholderOnly(inputEl, quillCleanText);
      // .lm-input-redesign配下で送信後に空欄化した場合もhasContainerを維持する
      if (!effectiveSnap.hasContainer) {
        effectiveSnap = Object.assign({}, effectiveSnap, { hasContainer: true });
      }
      if (!quillEmpty && (!effectiveSnap.hasContent || !cleanSnapText)) {
        return Object.assign({}, effectiveSnap, {
          hasContainer: true,
          hasContent: true,
          hasText: true,
          text: quillCleanText,
        });
      }
      if (effectiveSnap.hasContent && chipCount === 0 && cleanSnapText) {
        const snapMatchesPlaceholder = isAutoRunQuillPlaceholderOnly(inputEl, cleanSnapText);
        let snapFromClipboardHelper = false;
        if (quillEmpty && inputEl.parentElement) {
          const scope = (inputEl.closest && inputEl.closest('rich-textarea, .ql-container, input-area-v2, input-container, .input-area-container, .lm-input-redesign')) || inputEl.parentElement;
          const clipEl = scope && scope.querySelector ? scope.querySelector('.ql-clipboard') : null;
          if (clipEl) {
            const clipClean = stripAutoRunInvisibleChars(clipEl.textContent || '');
            if (clipClean && clipClean === cleanSnapText) {
              snapFromClipboardHelper = true;
            }
          }
        }
        if (snapMatchesPlaceholder || snapFromClipboardHelper) {
          return Object.assign({}, effectiveSnap, { hasContent: false, hasText: false, text: '' });
        }
      }
      return effectiveSnap;
    }
    if (inputEl) {
      const rawInputText = typeof getEditableInputText === 'function'
        ? getEditableInputText(inputEl)
        : (typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const cleanInputText = stripAutoRunInvisibleChars(rawInputText);
      const hasInputText = cleanInputText.length > 0 && !isAutoRunQuillPlaceholderOnly(inputEl, cleanInputText);
      // getPromptInputSnapshotが最新textarea内の入力値を拾えない場合も直接補完する
      if (!effectiveSnap.hasContainer || (hasInputText && (!effectiveSnap.hasContent || !cleanSnapText))) {
        return Object.assign({}, effectiveSnap, {
          hasContainer: true,
          hasContent: hasInputText || chipCount > 0,
          hasText: hasInputText,
          text: hasInputText ? cleanInputText : (cleanSnapText || ''),
        });
      }
    }
    return effectiveSnap;
  }

  function nudgeGeminiComposerForSendButton(ctxSnapshot) {
    if (!ctxSnapshot) return false;
    const nudgeCount = ctxSnapshot.geminiSendButtonNudgeCount || 0;
    if (nudgeCount >= 3) return false;
    const inputEl = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    if (!isAutoRunQuillEditorElement(inputEl)) return false;
    const cleanText = getAutoRunQuillEditorText(inputEl);
    if (isAutoRunQuillPlaceholderOnly(inputEl, cleanText)) return false;
    ctxSnapshot.geminiMissingSendButtonPolls = (ctxSnapshot.geminiMissingSendButtonPolls || 0) + 1;
    const hasStaleBlankClass = Boolean(inputEl.classList && inputEl.classList.contains('ql-blank'));
    const requiredPolls = nudgeCount === 0 ? 2 : 3;
    if (!hasStaleBlankClass && ctxSnapshot.geminiMissingSendButtonPolls < requiredPolls) return false;
    ctxSnapshot.geminiMissingSendButtonPolls = 0;
    ctxSnapshot.geminiSendButtonNudgeCount = nudgeCount + 1;
    ctxSnapshot.geminiSendButtonNudged = true;
    // 初回ハイドレーション遅延で送信ボタン未描画・無効のままの場合に入力同期を段階補完する
    if (hasStaleBlankClass) {
      inputEl.classList.remove('ql-blank');
    }
    try {
      if (typeof inputEl.focus === 'function') {
        inputEl.focus({ preventScroll: true });
      }
    } catch (_e) {}
    try {
      inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, composed: true, inputType: 'insertText', data: null }));
    } catch (_e) {
      try {
        inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      } catch (_e2) {}
    }
    try {
      inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch (_e) {}
    return true;
  }

  function nudgeAiStudioComposerForRunButton(ctxSnapshot) {
    if (!ctxSnapshot) return false;
    const nudgeCount = ctxSnapshot.aiStudioRunButtonNudgeCount || 0;
    if (nudgeCount >= 3) return false;
    const inputEl = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    if (!inputEl || isAutoRunQuillEditorElement(inputEl)) return false;
    const cleanText = stripAutoRunInvisibleChars(typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
    if (!cleanText) return false;
    ctxSnapshot.aiStudioDisabledRunButtonPolls = (ctxSnapshot.aiStudioDisabledRunButtonPolls || 0) + 1;
    const requiredPolls = nudgeCount === 0 ? 1 : 2;
    if (ctxSnapshot.aiStudioDisabledRunButtonPolls < requiredPolls) return false;
    ctxSnapshot.aiStudioDisabledRunButtonPolls = 0;
    ctxSnapshot.aiStudioRunButtonNudgeCount = nudgeCount + 1;
    // Angular変更検知漏れでRunボタンがdisabledのまま固まるケースをfocusとinput/change再送で解消する
    try {
      if (typeof inputEl.focus === 'function') {
        inputEl.focus({ preventScroll: true });
      }
    } catch (_e) {}
    try {
      inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, composed: true, inputType: 'insertText', data: null }));
    } catch (_e) {
      try {
        inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      } catch (_e2) {}
    }
    try {
      inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch (_e) {}
    return true;
  }

  function clearAutoRunTimer() {
    if (autoRunTimer !== null) {
      window.clearTimeout(autoRunTimer);
      autoRunTimer = null;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
      osTriggerRunInFlight = false;
    }
    autoRunDeadline = 0;
    pendingAutoRunContext = null;
    lastAutoRunDiagReason = '';
  }

  function hasAiskelContextOutputInText(cleanText) {
    if (!cleanText || cleanText.length < 16) return false;
    return (
      cleanText.indexOf('ファイルパス:') !== -1 ||
      cleanText.indexOf('<ai_architecture_bundle') !== -1 ||
      cleanText.indexOf('=== 前タスクからの引き継ぎ情報 ===') !== -1 ||
      cleanText.indexOf('--- START OF FILE') !== -1 ||
      /^File:\s+\S+/m.test(cleanText)
    );
  }

  function isPasteReflectedForContext(ctxSnapshot, snap) {
    if (!ctxSnapshot || !snap || !snap.hasContent) return false;
    const cleanSnapText = stripAutoRunInvisibleChars(snap.text);
    const chipCount = typeof snap.chipCount === 'number' ? snap.chipCount : 0;
    const hasTextContent = cleanSnapText.length > 0;
    const hasChipContent = chipCount > 0;
    if (typeof snap.text === 'string' && !hasTextContent && !hasChipContent) return false;
    // waitAndPasteText側でDOM挿入後の内容一致を検証済みの場合、置換前後長差に依存せず反映済とする
    if (ctxSnapshot.domPasteVerified) return true;
    const pasteDetected = pasteEventSeq > ctxSnapshot.pasteSeqBefore;
    const cleanBeforeText = stripAutoRunInvisibleChars(ctxSnapshot.inputTextBefore);
    const chipCountBefore = typeof ctxSnapshot.chipCountBefore === 'number' ? ctxSnapshot.chipCountBefore : 0;
    const textUpdated = cleanSnapText !== cleanBeforeText && hasTextContent;
    const chipUpdated = snap.chipSignature !== ctxSnapshot.chipSignatureBefore && (chipCount > chipCountBefore || hasChipContent);
    if (pasteDetected && (textUpdated || chipUpdated)) return true;
    const stablePolls = typeof ctxSnapshot.stableContentPolls === 'number' ? ctxSnapshot.stableContentPolls : 0;
    // 既存aiskel c出力または貼り付け前からのテキスト変化が連続確認できた場合は未反映扱いにしない
    if (hasTextContent && (hasAiskelContextOutputInText(cleanSnapText) || textUpdated) && stablePolls >= 2) {
      return true;
    }
    // 短文貼付・上書き貼付・同一テキスト再貼付も確実に自動送信へ繋ぐ
    if (ctxSnapshot.responsePasted) {
      if (pasteDetected && (hasTextContent || hasChipContent)) return true;
      const hasExplicitZeroChipsBefore = typeof ctxSnapshot.chipCountBefore === 'number' && ctxSnapshot.chipCountBefore === 0;
      const wasEmptyBefore = !ctxSnapshot.hadContentBefore || (!cleanBeforeText && hasExplicitZeroChipsBefore);
      if (wasEmptyBefore && (hasTextContent || hasChipContent)) return true;
      if (chipUpdated || textUpdated) return true;
      // 貼付済みフラグがあり複数回連続で入力内容が安定存在すれば同一テキスト再貼付でも反映済とする
      if (stablePolls >= 2 && (hasTextContent || hasChipContent)) return true;
    }
    return false;
  }

  function hasRunStartedForContext(ctxSnapshot) {
    if (isInferring() || wasInferring) return true;
    if (isGeminiAutoRunContext() && typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal()) {
      return true;
    }
    const curTurn = getTurnContext();
    if (curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore) return true;
    const { runBtn, runHost } = resolveAutoRunButtonTarget();
    if (runBtn && runHost && hasAutoRunStopSignal(runBtn, runHost)) return true;
    const curSnap = getAutoRunPromptInputSnapshot(runBtn);
    if (curSnap.hasContainer && !curSnap.hasContent) return true;
    return false;
  }

  function hasMatchingRefWithIntactContent(ctxSnapshot, el) {
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    const idx = refs.indexOf(el);
    if (idx === -1) return false;
    // AngularによるDOM要素再利用での誤昇格を防ぐため内容署名も突合する
    return buildModelTurnsContentSignature([el]) === (sigs[idx] || '');
  }

  function hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn) {
    if (!curTurn) return false;
    // 新規チャット引き継ぎ時はAI応答ターン0件の初期状態も同一スレッドとして扱う
    if (
      ctxSnapshot.isNewChatHandoff &&
      !(ctxSnapshot.modelTurnRefs || []).length &&
      ctxSnapshot.userTurnCountBefore === 0
    ) {
      return !curTurn.modelTurns.length && curTurn.userTurnCount === 0;
    }
    // クリーンアップでThought等のモデルターンが全削除されたスレッドを誤中断させない
    if (ctxSnapshot.allowEmptyModelTurnsAfterCleanup && !(ctxSnapshot.modelTurnRefs || []).length) {
      return !curTurn.modelTurns.length && curTurn.userTurnCount <= ctxSnapshot.userTurnCountBefore;
    }
    if (!curTurn.modelTurns.length) return false;
    if (curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore) return false;
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    // 仮想スクロールで先頭ターンが欠落しても残存ターンの内容一致なら同一と判定
    if (refs.length > 0 && curTurn.modelTurns.every((el) => hasMatchingRefWithIntactContent(ctxSnapshot, el))) {
      if (curTurn.modelTurns.some((el) => Boolean(sigs[refs.indexOf(el)]))) {
        return true;
      }
    }
    return Boolean(ctxSnapshot.modelContentSig) && buildModelContentSignature(curTurn) === ctxSnapshot.modelContentSig;
  }

  function isThreadUrlCompatibleForSnapshot(ctxSnapshot, canPromote) {
    const beforeLoc = parseThreadLocation(ctxSnapshot.resolvedUrl || ctxSnapshot.url);
    const currentLoc = parseThreadLocation(window.location.href);
    if (!beforeLoc || !currentLoc) {
      return window.location.href === ctxSnapshot.url;
    }
    if (beforeLoc.origin !== currentLoc.origin || !currentLoc.isPromptRoute) {
      return false;
    }
    const isUnresolvedNewChatAccount = Boolean(
      ctxSnapshot &&
      ctxSnapshot.isNewChatHandoff &&
      beforeLoc.isNewChat &&
      !beforeLoc.accountPrefix
    );
    const accountPrefixChanged = beforeLoc.accountPrefix !== currentLoc.accountPrefix;
    if (accountPrefixChanged) {
      // 新タブで/prompts/new_chatから/u/<n>/prompts/new_chat等へアカウント解決された初回遷移のみ追従する
      const canAdoptResolvedAccount = isUnresolvedNewChatAccount && Boolean(currentLoc.accountPrefix) && (currentLoc.isNewChat || canPromote);
      if (!canAdoptResolvedAccount) {
        return false;
      }
    }
    const authUserChanged = Boolean(beforeLoc.authUser && currentLoc.authUser && beforeLoc.authUser !== currentLoc.authUser);
    if (authUserChanged) {
      const bothEmailAuthUsers = beforeLoc.authUser.indexOf('@') !== -1 && currentLoc.authUser.indexOf('@') !== -1;
      const canAdoptNumericAuthSwitch = !bothEmailAuthUsers && isUnresolvedNewChatAccount && Boolean(currentLoc.accountPrefix) && (currentLoc.isNewChat || canPromote);
      if (!canAdoptNumericAuthSwitch) {
        return false;
      }
    }
    if (!beforeLoc.isNewChat) {
      return currentLoc.threadKey === beforeLoc.threadKey;
    }
    if (currentLoc.isNewChat) {
      if (accountPrefixChanged || authUserChanged) {
        ctxSnapshot.resolvedUrl = window.location.href;
      }
      return true;
    }
    // 新規チャット自動保存による/prompts/<id>昇格のみ許可し以後はロック
    if (canPromote) {
      ctxSnapshot.resolvedUrl = window.location.href;
      return true;
    }
    return false;
  }

  function isAutoRunThreadIntact(ctxSnapshot) {
    const curTurn = getTurnContext();
    const sameTurn = hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn);
    if (!sameTurn) return false;
    return isThreadUrlCompatibleForSnapshot(ctxSnapshot, sameTurn);
  }

  function hasAnyConversationTurnInDom(curTurn) {
    if (curTurn && (curTurn.userTurnCount > 0 || (curTurn.modelTurns && curTurn.modelTurns.length > 0))) {
      return true;
    }
    if (typeof getAllCleanupConversationTurns === 'function') {
      return getAllCleanupConversationTurns().length > 0;
    }
    if (document.querySelector('ms-chat-turn')) return true;
    return Array.from(document.querySelectorAll('user-query, model-response')).some(
      (el) => !(el.closest && el.closest('[data-aiskel-ui="true"]'))
    );
  }

  function isAutoRunPostSubmitThreadIntact(ctxSnapshot) {
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    const curTurn = getTurnContext();
    if (
      (ctxSnapshot.isNewChatHandoff && !refs.length && ctxSnapshot.userTurnCountBefore === 0) ||
      (ctxSnapshot.allowEmptyModelTurnsAfterCleanup && !refs.length)
    ) {
      const hasNewChatActivity =
        curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore || isInferring() || wasInferring || !curTurn.modelTurns.length;
      if (!isThreadUrlCompatibleForSnapshot(ctxSnapshot, hasNewChatActivity)) {
        return false;
      }
      return hasNewChatActivity || hasAnyConversationTurnInDom(curTurn);
    }
    const hasConnectedIntactRef = refs.some((el, idx) => (
      el && el.isConnected && Boolean(sigs[idx]) && buildModelTurnsContentSignature([el]) === sigs[idx]
    ));
    const hasMatchingTurn = hasConnectedIntactRef || hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn);
    if (!isThreadUrlCompatibleForSnapshot(ctxSnapshot, hasMatchingTurn)) {
      return false;
    }
    if (hasMatchingTurn) return true;
    return hasAnyConversationTurnInDom(curTurn);
  }
