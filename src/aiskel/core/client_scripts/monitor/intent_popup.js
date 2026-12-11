  const INTENT_POPUP_CSS = '__INTENT_POPUP_CSS__';
  const INTENT_HINT_BACKDROP = 'Esc または背景クリックで閉じる（自動実行は継続します）';
  const INTENT_HINT_NO_BACKDROP = 'Esc または閉じるボタンで閉じる（自動実行は継続します）';

  let activeIntentHost = null;
  let activeIntentRefs = null;
  let activeIntentOptions = { backdropDismiss: true };
  let lastAiIntentSummary = null;
  let lastShownAiIntentSummary = null;
  let intentKeydownBound = false;
  let intentCopyFeedbackTimer = null;

  function applyIntentPopupShadowCss(shadow, cssText) {
    if (typeof applyShadowCss === 'function') {
      applyShadowCss(shadow, cssText);
      return;
    }
    const styleEl = document.createElement('style');
    styleEl.textContent = cssText;
    shadow.appendChild(styleEl);
  }

  function clearIntentCopyFeedbackTimer() {
    if (intentCopyFeedbackTimer !== null) {
      window.clearTimeout(intentCopyFeedbackTimer);
      intentCopyFeedbackTimer = null;
    }
  }

  function copyIntentSummaryText(text) {
    if (typeof copyTextToClipboard === 'function') {
      return Promise.resolve(copyTextToClipboard(text)).catch(() => false);
    }
    const value = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value).then(() => true).catch(() => false);
    }
    return Promise.resolve(false);
  }

  function onIntentPopupKeyDown(event) {
    if (!activeIntentHost || !activeIntentHost.isConnected) {
      detachIntentKeydownListener();
      return;
    }
    // フォーカス非奪取設計のためIME変換中のEscapeを奪わない
    if (!event || event.isComposing || event.keyCode === 229 || event.which === 229 || event.key === 'Process') {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation();
      }
      hideAiIntentPopup();
    }
  }

  function attachIntentKeydownListener() {
    if (intentKeydownBound) return;
    window.addEventListener('keydown', onIntentPopupKeyDown, true);
    intentKeydownBound = true;
  }

  function detachIntentKeydownListener() {
    if (!intentKeydownBound) return;
    window.removeEventListener('keydown', onIntentPopupKeyDown, true);
    intentKeydownBound = false;
  }

  function ensureIntentPopupHost() {
    const parent = document.body || document.documentElement;
    if (!parent) return null;
    if (activeIntentHost && activeIntentHost.parentElement === parent && activeIntentHost.isConnected && activeIntentRefs) {
      return activeIntentRefs;
    }
    if (activeIntentHost && activeIntentHost.parentElement) {
      activeIntentHost.remove();
    }

    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-intent-popup', 'true');
    const shadow = host.attachShadow({ mode: 'open' });
    applyIntentPopupShadowCss(shadow, INTENT_POPUP_CSS);

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'false');
    dialog.setAttribute('aria-label', 'AIの実行内容');

    const header = document.createElement('div');
    header.className = 'header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'title';
    const statusPill = document.createElement('span');
    statusPill.className = 'status-pill hidden';
    const timePill = document.createElement('span');
    timePill.className = 'time-pill hidden';
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(statusPill);
    titleWrap.appendChild(timePill);

    const headerActions = document.createElement('div');
    headerActions.className = 'header-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.textContent = 'コピー';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-close';
    closeBtn.title = '閉じる (Esc)';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '×';
    headerActions.appendChild(copyBtn);
    headerActions.appendChild(closeBtn);
    header.appendChild(titleWrap);
    header.appendChild(headerActions);

    const body = document.createElement('div');
    body.className = 'body';

    const reasonSection = document.createElement('section');
    reasonSection.className = 'section';
    const reasonHead = document.createElement('div');
    reasonHead.className = 'section-head';
    reasonHead.textContent = '修正理由・内容';
    const reasonBody = document.createElement('div');
    reasonBody.className = 'section-body';
    const reasonContent = document.createElement('div');
    const commitRow = document.createElement('div');
    commitRow.className = 'commit-row hidden';
    const commitLabel = document.createElement('span');
    commitLabel.className = 'commit-label';
    commitLabel.textContent = 'コミット概要:';
    const commitText = document.createElement('span');
    commitText.className = 'commit-text';
    commitRow.appendChild(commitLabel);
    commitRow.appendChild(commitText);
    reasonBody.appendChild(reasonContent);
    reasonBody.appendChild(commitRow);
    reasonSection.appendChild(reasonHead);
    reasonSection.appendChild(reasonBody);

    const filesSection = document.createElement('section');
    filesSection.className = 'section';
    const filesHead = document.createElement('div');
    filesHead.className = 'section-head';
    const filesTitle = document.createElement('span');
    filesTitle.textContent = '修正対象ファイル';
    const filesCount = document.createElement('span');
    filesCount.className = 'count-badge';
    filesCount.textContent = '0件';
    filesHead.appendChild(filesTitle);
    filesHead.appendChild(filesCount);
    const filesBody = document.createElement('div');
    filesBody.className = 'section-body';
    filesSection.appendChild(filesHead);
    filesSection.appendChild(filesBody);

    body.appendChild(reasonSection);
    body.appendChild(filesSection);

    const footer = document.createElement('div');
    footer.className = 'footer';
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = INTENT_HINT_BACKDROP;
    const footerCloseBtn = document.createElement('button');
    footerCloseBtn.type = 'button';
    footerCloseBtn.className = 'btn';
    footerCloseBtn.textContent = '閉じる';
    footer.appendChild(hint);
    footer.appendChild(footerCloseBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    shadow.appendChild(backdrop);

    // 本文ドラッグ選択でマウスが背景側へ抜けた際の誤閉鎖を防止する
    let dialogMouseDown = false;
    dialog.addEventListener('mousedown', () => {
      dialogMouseDown = true;
    });
    dialog.addEventListener('click', () => {
      dialogMouseDown = false;
    });
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) {
        dialogMouseDown = false;
      }
    });
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
        const startedInDialog = dialogMouseDown;
        dialogMouseDown = false;
        if (!startedInDialog && activeIntentOptions.backdropDismiss !== false) {
          hideAiIntentPopup();
        }
      }
    });
    closeBtn.addEventListener('click', () => hideAiIntentPopup());
    footerCloseBtn.addEventListener('click', () => hideAiIntentPopup());
    copyBtn.addEventListener('click', () => {
      const current = lastAiIntentSummary || normalizeAiIntentSummary({});
      const plain = buildIntentCopyPlainText(current);
      if (!plain) return;
      copyIntentSummaryText(plain).then((ok) => {
        if (!activeIntentRefs || activeIntentRefs.copyBtn !== copyBtn) return;
        copyBtn.textContent = ok ? 'コピー完了 ✓' : 'コピー失敗';
        clearIntentCopyFeedbackTimer();
        intentCopyFeedbackTimer = window.setTimeout(() => {
          intentCopyFeedbackTimer = null;
          if (activeIntentRefs && activeIntentRefs.copyBtn === copyBtn) {
            copyBtn.textContent = 'コピー';
          }
        }, 1600);
      });
    });

    parent.appendChild(host);
    activeIntentHost = host;
    activeIntentRefs = {
      host,
      backdrop,
      dialog,
      body,
      titleEl,
      statusPill,
      timePill,
      reasonContent,
      commitRow,
      commitText,
      filesCount,
      filesBody,
      hintEl: hint,
      copyBtn,
    };
    attachIntentKeydownListener();
    return activeIntentRefs;
  }

  function renderAiIntentPopupRefs(refs, summary) {
    const titleText = summary.title || 'AIの実行内容';
    refs.titleEl.textContent = titleText;
    refs.dialog.setAttribute('aria-label', titleText);
    if (summary.statusLabel) {
      refs.statusPill.textContent = summary.statusLabel;
      refs.statusPill.classList.remove('hidden');
    } else {
      refs.statusPill.textContent = '';
      refs.statusPill.classList.add('hidden');
    }

    const formattedTime = formatIntentTimestamp(summary.updatedAt);
    if (formattedTime) {
      refs.timePill.textContent = formattedTime;
      refs.timePill.classList.remove('hidden');
    } else {
      refs.timePill.textContent = '';
      refs.timePill.classList.add('hidden');
    }

    renderIntentReasonBody(refs.reasonContent, summary.reasonText);
    if (summary.commitMessage) {
      refs.commitText.textContent = summary.commitMessage;
      refs.commitRow.classList.remove('hidden');
    } else {
      refs.commitText.textContent = '';
      refs.commitRow.classList.add('hidden');
    }

    renderIntentTargetFiles(refs.filesBody, refs.filesCount, summary.targetFiles);
    refs.hintEl.textContent = activeIntentOptions.backdropDismiss !== false
      ? INTENT_HINT_BACKDROP
      : INTENT_HINT_NO_BACKDROP;
    refs.copyBtn.disabled = !summary.hasContent;
  }

  function isAiIntentPopupOpen() {
    return Boolean(activeIntentHost && activeIntentHost.isConnected);
  }

  function cloneIntentSummaryForState(item) {
    if (!item) return null;
    return {
      reasonText: item.reasonText,
      targetFiles: item.targetFiles.slice(),
      commitMessage: item.commitMessage,
      title: item.title,
      statusLabel: item.statusLabel,
      updatedAt: item.updatedAt,
      hasContent: item.hasContent,
    };
  }

  function getLastAiIntentSummary() {
    return cloneIntentSummaryForState(lastAiIntentSummary);
  }

  function getLastShownAiIntentSummary() {
    return cloneIntentSummaryForState(lastShownAiIntentSummary);
  }

  function hideAiIntentPopup() {
    const wasOpen = isAiIntentPopupOpen();
    clearIntentCopyFeedbackTimer();
    detachIntentKeydownListener();
    if (activeIntentHost && activeIntentHost.parentElement) {
      activeIntentHost.remove();
    }
    activeIntentHost = null;
    activeIntentRefs = null;
    return wasOpen;
  }

  function updateAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeAiIntentSummary(summary);
    if (!normalized.updatedAt && normalized.hasContent) {
      normalized.updatedAt = Date.now();
    }
    lastAiIntentSummary = normalized;
    if (opts.open === true) {
      const opened = showAiIntentPopup(normalized, opts);
      if (!opened && isAiIntentPopupOpen() && activeIntentRefs) {
        renderAiIntentPopupRefs(activeIntentRefs, normalized);
      }
      return getLastAiIntentSummary();
    }
    if (isAiIntentPopupOpen() && activeIntentRefs) {
      renderAiIntentPopupRefs(activeIntentRefs, normalized);
      if (normalized.hasContent) {
        lastShownAiIntentSummary = cloneIntentSummaryForState(normalized);
      }
    }
    return getLastAiIntentSummary();
  }

  function showAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const hasExplicitSummary = summary !== undefined && summary !== null;
    let target = hasExplicitSummary ? normalizeAiIntentSummary(summary) : lastAiIntentSummary;
    if (hasExplicitSummary && !target.updatedAt && target.hasContent) {
      target.updatedAt = Date.now();
    }
    if (!target) {
      target = normalizeAiIntentSummary({});
    }
    if (opts.skipIfEmpty && !target.hasContent) {
      return false;
    }
    if (hasExplicitSummary) {
      lastAiIntentSummary = target;
    }
    activeIntentOptions = {
      backdropDismiss: opts.backdropDismiss !== false,
    };
    const refs = ensureIntentPopupHost();
    if (!refs) return false;
    renderAiIntentPopupRefs(refs, target);
    if (target.hasContent) {
      lastShownAiIntentSummary = cloneIntentSummaryForState(target);
    }
    // 自動実行や入力欄のフォーカスを奪わないため意図的にfocus()は移動しない
    if (refs.body && opts.preserveScroll !== true) {
      refs.body.scrollTop = 0;
    }
    return true;
  }

  function toggleAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (isAiIntentPopupOpen() && (summary === undefined || summary === null || opts.forceClose === true)) {
      hideAiIntentPopup();
      return false;
    }
    return showAiIntentPopup(summary, opts);
  }

  function clearAiIntentPopup() {
    hideAiIntentPopup();
    lastAiIntentSummary = null;
    lastShownAiIntentSummary = null;
  }

  window.__aiskelIntentPopup = {
    show: showAiIntentPopup,
    hide: hideAiIntentPopup,
    update: updateAiIntentPopup,
    toggle: toggleAiIntentPopup,
    clear: clearAiIntentPopup,
    isOpen: isAiIntentPopupOpen,
    getState: getLastAiIntentSummary,
    getLastSummary: getLastAiIntentSummary,
    getLastShownSummary: getLastShownAiIntentSummary,
    normalize: normalizeAiIntentSummary,
  };
