  const AUTO_RUN_NEW_TAB_AUTH_TIMEOUT_MS = 20000;
  const AUTO_RUN_NEW_TAB_AUTH_STABLE_MS = 800;
__CHECKS_TARGET_GEMINI_JS__

  function findFallbackAiStudioRunButton() {
    const selectors = [
      'ms-prompt-box ms-run-button.composer-send-button button',
      'ms-prompt-box ms-run-button button',
      'ms-run-button.composer-send-button button',
      'ms-run-button button',
      'ms-prompt-box ms-run-button.composer-send-button',
      'ms-prompt-box ms-run-button',
      'ms-run-button.composer-send-button',
      'ms-run-button',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (!node || node.nodeType !== 1) continue;
        if (node.closest && node.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
        if (!isAutoRunElementVisible(node)) continue;
        let candidate = node;
        if (candidate.matches && !candidate.matches('button, [role="button"]')) {
          const inner = typeof findSubmitButtonInRunHost === 'function'
            ? findSubmitButtonInRunHost(candidate, null)
            : (candidate.querySelector ? candidate.querySelector('button[type="submit"], button, [role="button"]') : null);
          if (inner && isAutoRunElementVisible(inner)) candidate = inner;
        }
        if (candidate && isAutoRunElementVisible(candidate)) {
          return candidate;
        }
      }
    }
    return null;
  }

  function resolveAutoRunButtonTarget() {
    const isGemini = isGeminiAutoRunContext();
    let runBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
    // Gemini未入力時の音声入力ボタンや非表示残骸を送信ボタンとして誤認しないよう除外する
    if (runBtn && isGemini && (isGeminiMicButtonElement(runBtn) || !isAutoRunElementVisible(runBtn))) {
      runBtn = null;
    }
    if (!runBtn && isGemini) {
      runBtn = findFallbackGeminiSendButton();
    } else if (!runBtn && !isGemini) {
      runBtn = findFallbackAiStudioRunButton();
    }
    if (runBtn && !isGemini && runBtn.matches && !runBtn.matches('button, [role="button"]')) {
      const innerBtn = typeof findSubmitButtonInRunHost === 'function'
        ? findSubmitButtonInRunHost(runBtn, null)
        : (runBtn.querySelector ? runBtn.querySelector('button[type="submit"], button, [role="button"]') : null);
      if (innerBtn && isAutoRunElementVisible(innerBtn)) {
        runBtn = innerBtn;
      }
    }
    if (runBtn && runBtn.closest) {
      const clickable = runBtn.closest('button, [role="button"]');
      if (clickable) {
        if (isGemini && isGeminiMicButtonElement(clickable)) {
          runBtn = null;
        } else {
          runBtn = clickable;
        }
      }
    }
    const runHost = runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button, .composer-send-button') || runBtn)
      : runBtn;
    return { runBtn, runHost, isGemini };
  }

  function isAutoRunButtonDisabled(runBtn, runHost) {
    if (!runBtn || !runHost) return true;
    if (typeof isRunButtonDisabled === 'function') {
      if (isRunButtonDisabled(runHost) || isRunButtonDisabled(runBtn)) return true;
    }
    const ariaDisabled = runBtn.getAttribute
      ? (runBtn.getAttribute('aria-disabled') || '').trim().toLowerCase()
      : '';
    if (runBtn.disabled || (runBtn.hasAttribute && runBtn.hasAttribute('disabled')) || ariaDisabled === 'true') {
      return true;
    }
    // aria-disabled="false"明示時は装飾クラス残存による誤無効化を防止する
    if (
      runBtn.classList &&
      (
        runBtn.classList.contains('disabled') ||
        runBtn.classList.contains('mat-mdc-button-disabled') ||
        runBtn.classList.contains('ms-button-disabled')
      ) &&
      ariaDisabled !== 'false'
    ) {
      return true;
    }
    const sendContainer = runBtn.closest ? runBtn.closest('.send-button-container') : null;
    const containerAriaDisabled = sendContainer && sendContainer.getAttribute
      ? (sendContainer.getAttribute('aria-disabled') || '').trim().toLowerCase()
      : '';
    return containerAriaDisabled === 'true';
  }

  function hasAutoRunStopSignal(runBtn, runHost) {
    if (!runBtn || !runHost) return false;
    // hasRunButtonStopSignalはGeminiの.stopやfonticon="stop"を拾わないため先行検査する
    if (hasGeminiAutoRunStopSignal(runBtn) || (runHost !== runBtn && hasGeminiAutoRunStopSignal(runHost))) {
      return true;
    }
    if (typeof hasRunButtonStopSignal === 'function') {
      return Boolean(hasRunButtonStopSignal(runBtn, runHost));
    }
    return false;
  }

  function isAutoRunButtonSendable(runBtn, runHost, isGemini) {
    if (!runBtn || !runHost) return false;
    if (runBtn.isConnected === false) return false;
    if (!isAutoRunElementVisible(runBtn)) return false;
    if (isGemini && isGeminiMicButtonElement(runBtn)) return false;
    if (hasAutoRunStopSignal(runBtn, runHost)) return false;
    if (isAutoRunButtonDisabled(runBtn, runHost)) return false;
    if (isGemini) {
      const popupAttr = runBtn.getAttribute ? runBtn.getAttribute('aria-haspopup') : '';
      return !popupAttr || popupAttr === 'false';
    }
    if (typeof isSendableRunButton === 'function') {
      return Boolean(isSendableRunButton(runBtn, runHost));
    }
    return true;
  }

  function isAutoRunReadinessReady(readiness, runBtn, runHost, isGemini) {
    if (!readiness) return true;
    if (isReadinessReadyToSubmit(readiness)) return true;
    if (hasBlockingAuthOrInitReadiness(readiness, { allowUnreadyComposer: true })) return false;
    const hasUsableComposerNow = Boolean(findAutoRunPromptInputElement());
    if (readiness.composerReady === false && !hasUsableComposerNow) return false;
    // readiness側がボタンや入力欄を未検出でもフォールバック解決で送信可能ならクリック送信へ繋ぐ
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    const buttonOnlyReasons = [
      'run_button_missing',
      'send_button_missing',
      'run_button_disabled',
      'send_button_disabled',
      'run_button_not_sendable',
      'send_button_not_sendable',
    ];
    const allowedReasons = hasUsableComposerNow
      ? buttonOnlyReasons.concat(['composer_unready'])
      : buttonOnlyReasons;
    const onlyAllowedReason = reasons.length > 0
      ? reasons.every((r) => allowedReasons.includes(r))
      : readiness.ready !== false;
    return Boolean(onlyAllowedReason && runBtn && runHost && isAutoRunButtonSendable(runBtn, runHost, isGemini));
  }

  function normalizeAutoRunPromptInput(el) {
    if (!el || el.nodeType !== 1) return null;
    const resolved = typeof resolvePromptEditableTarget === 'function'
      ? resolvePromptEditableTarget(el)
      : el;
    if (!resolved || resolved.nodeType !== 1) return null;
    if (resolved.matches && (resolved.matches('.ql-clipboard') || (resolved.closest && resolved.closest('.ql-clipboard')))) {
      return null;
    }
    const tagName = (resolved.tagName || '').toUpperCase();
    const isContainerWrapper = Boolean(
      tagName !== 'TEXTAREA' &&
      tagName !== 'INPUT' &&
      !resolved.isContentEditable &&
      resolved.matches &&
      resolved.matches('rich-textarea, .ql-container, input-area-v2, input-container, .input-area-container, .text-input-field, .lm-input-redesign')
    );
    if (isContainerWrapper) {
      const innerSelectors = [
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
        '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[contenteditable="true"]:not(.ql-clipboard)',
        '[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      let firstCandidate = null;
      for (const sel of innerSelectors) {
        const inners = resolved.querySelectorAll ? resolved.querySelectorAll(sel) : [];
        for (const inner of inners) {
          if (!inner || inner.nodeType !== 1) continue;
          if (inner.matches && inner.matches('.ql-clipboard')) continue;
          if (inner.closest && inner.closest('.ql-clipboard')) continue;
          if (inner.matches && inner.matches('rich-textarea') && !inner.isContentEditable) continue;
          if (isUsableAutoRunPromptInput(inner)) return inner;
          if (!firstCandidate) firstCandidate = inner;
        }
      }
      return firstCandidate;
    }
    return resolved;
  }

  function isUsableAutoRunPromptInput(node) {
    if (!node || node.nodeType !== 1 || node.isConnected === false) return false;
    if (node.closest && node.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR + ', .ql-clipboard')) return false;
    if (isAutoRunOutsideComposerChatHistory(node)) return false;
    if (node.matches && node.matches('.ql-clipboard')) return false;
    if (node.matches && node.matches('rich-textarea') && !node.isContentEditable) return false;
    if (node.disabled || node.readOnly) return false;
    if (node.getAttribute && (node.getAttribute('contenteditable') === 'false' || node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) return false;
    return isAutoRunElementVisible(node);
  }

  function findAutoRunPromptInputElement() {
    if (typeof findPromptInputElement === 'function') {
      const el = normalizeAutoRunPromptInput(findPromptInputElement());
      if (isUsableAutoRunPromptInput(el)) return el;
    }
    const selectors = [
      'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.lm-input-redesign rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.lm-input-redesign .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.input-area-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'ms-prompt-box textarea[formcontrolname="promptText"]',
      'ms-prompt-input-wrapper textarea[formcontrolname="promptText"]',
      'textarea[formcontrolname="promptText"]',
      'ms-prompt-box textarea',
      'ms-prompt-input-wrapper textarea',
      'textarea',
      '[contenteditable="true"][role="textbox"]:not(.ql-clipboard)',
      '[contenteditable]:not([contenteditable="false"])[role="textbox"]:not(.ql-clipboard)',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const rawNode of nodes) {
        const node = normalizeAutoRunPromptInput(rawNode);
        if (isUsableAutoRunPromptInput(node)) return node;
      }
    }
    return null;
  }

  function describeReadinessBlockReason(readiness) {
    if (!readiness) return '';
    if (readiness.hasAuthError && readiness.authErrorMessage) {
      return '認証または権限エラーを検出しました: ' + readiness.authErrorMessage;
    }
    const isGemini = isGeminiAutoRunContext();
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    if (reasons.includes('auth_redirect')) return 'Google認証リダイレクトの完了を待機しています';
    if (reasons.includes('sign_in_required')) return 'Googleアカウントへのサインインが必要です';
    if (reasons.includes('authuser_mismatch')) return 'URL指定アカウントとログイン中アカウントが一致しません';
    if (reasons.includes('account_loading') || reasons.includes('account_unconfirmed')) {
      return 'タブのアカウント認証確定を待機しています';
    }
    if (reasons.includes('model_loading') || reasons.includes('model_unready')) {
      return 'モデルの初期化完了を待機しています';
    }
    if (reasons.includes('page_loading') || reasons.includes('document_loading')) {
      return isGemini
        ? 'Geminiのページ初期ロード完了を待機しています'
        : 'Google AI Studioのページ初期ロード完了を待機しています';
    }
    if (reasons.includes('invalid_route')) return 'プロンプト画面への遷移完了を待機しています';
    if (reasons.includes('composer_unready')) return 'プロンプト入力欄の準備完了を待機しています';
    if (reasons.includes('run_button_missing') || reasons.includes('send_button_missing')) {
      return isGemini ? '送信ボタンの表示を待機しています' : 'Runボタンの表示を待機しています';
    }
    if (readiness.inferring) return '推論処理の完了を待機しています';
    if (readiness.attachmentLoading) return '添付メディアの処理完了を待機しています';
    if (!readiness.sendableRunButton) {
      return isGemini ? '送信ボタンが送信可能になるのを待機しています' : 'Runボタンが送信可能になるのを待機しています';
    }
    return 'ページ初期化完了を待機しています';
  }

  function isReadinessReadyToSubmit(readiness) {
    if (!readiness) return true;
    return Boolean(readiness.ready && readiness.canSendNow);
  }

  function hasBlockingAuthOrInitReadiness(readiness, options) {
    if (!readiness) return false;
    const opts = options || {};
    if (readiness.hasAuthError || readiness.pageLoading || readiness.inferring || readiness.attachmentLoading) {
      return true;
    }
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    // Runボタン検出失敗やdisabled時はOS Ctrl+Enterフォールバックで救済するため除外
    const blockingReasons = [
      'document_loading',
      'auth_redirect',
      'invalid_route',
      'sign_in_required',
      'auth_or_permission_error',
      'authuser_mismatch',
      'account_loading',
      'account_unconfirmed',
      'model_loading',
      'model_unready',
      'page_loading',
    ];
    if (!opts.allowUnreadyComposer) {
      blockingReasons.push('composer_unready');
    }
    return reasons.some((r) => blockingReasons.includes(r));
  }
