  const COMPLETION_HINT_BACKDROP = 'Esc または背景クリックで閉じる';
  const COMPLETION_HINT_NO_BACKDROP = 'Esc または閉じるボタンで閉じる';

  let activeCompletionHost = null;
  let activeCompletionRefs = null;
  let activeCompletionOptions = { backdropDismiss: true };
  let lastTaskCompletionReport = null;
  let completionKeydownBound = false;
  let completionCopyFeedbackTimer = null;

  function clearCompletionCopyFeedbackTimer() {
    if (completionCopyFeedbackTimer !== null) {
      window.clearTimeout(completionCopyFeedbackTimer);
      completionCopyFeedbackTimer = null;
    }
  }

  function formatCompletionOutcomeMeta(outcome) {
    const key = String(outcome || '').trim().toLowerCase();
    if (key === 'no_change') {
      return { key: 'no_change', label: '変更なし完了', className: 'completion-outcome-no-change' };
    }
    if (key === 'skipped') {
      return { key: 'skipped', label: 'スキップ', className: 'completion-outcome-skipped' };
    }
    return { key: 'completed', label: '完了', className: 'completion-outcome-completed' };
  }

  function normalizeTaskCompletionReport(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawItems = Array.isArray(src.completion_summary)
      ? src.completion_summary
      : (Array.isArray(src.items) ? src.items : []);
    const items = [];
    for (let i = 0; i < rawItems.length; i += 1) {
      const entry = rawItems[i];
      if (!entry || typeof entry !== 'object') continue;
      let taskNumber = i + 1;
      if (typeof entry.task_number === 'number' && Number.isFinite(entry.task_number) && entry.task_number >= 1) {
        taskNumber = Math.floor(entry.task_number);
      } else if (typeof entry.task_index === 'number' && Number.isFinite(entry.task_index) && entry.task_index >= 0) {
        taskNumber = Math.floor(entry.task_index) + 1;
      }
      const title = String(entry.title || '').trim() || ('タスク ' + taskNumber);
      const outcome = String(entry.outcome || 'completed').trim().toLowerCase();
      const resolution = String(entry.resolution || '').trim();
      const rawFiles = Array.isArray(entry.changed_files)
        ? entry.changed_files
        : (Array.isArray(entry.changedFiles) ? entry.changedFiles : []);
      const changedFiles = typeof normalizeIntentTargetFiles === 'function'
        ? normalizeIntentTargetFiles(rawFiles)
        : rawFiles.map((f) => String(f || '').trim()).filter(Boolean);
      items.push({
        taskNumber,
        title,
        outcome,
        resolution,
        changedFiles,
      });
    }
    const rawTotal = src.total_tasks !== undefined ? src.total_tasks : src.totalTasks;
    const totalTasks = (typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal > 0)
      ? Math.floor(rawTotal)
      : items.length;
    const updatedAt = Date.now();
    return {
      title: String(src.popup_title || src.title || '').trim() || '全タスク完了レポート',
      totalTasks,
      items,
      updatedAt,
    };
  }

  function buildCompletionCopyPlainText(report) {
    if (!report) return '';
    const lines = [];
    const countLabel = report.totalTasks > 0 ? (' (全 ' + report.totalTasks + ' 件)') : '';
    lines.push(report.title + countLabel);
    const denom = Math.max(report.totalTasks, report.items.length);
    for (let i = 0; i < report.items.length; i += 1) {
      const item = report.items[i];
      const meta = formatCompletionOutcomeMeta(item.outcome);
      lines.push('');
      lines.push('[' + item.taskNumber + '/' + denom + '] ' + item.title + ' (' + meta.label + ')');
      if (item.resolution) {
        lines.push('解決内容: ' + item.resolution);
      }
      if (item.changedFiles.length > 0) {
        lines.push('変更ファイル:');
        for (let j = 0; j < item.changedFiles.length; j += 1) {
          lines.push('- ' + item.changedFiles[j]);
        }
      }
    }
    return lines.join('\n').trim();
  }

  function onCompletionPopupKeyDown(event) {
    if (!activeCompletionHost || !activeCompletionHost.isConnected) {
      detachCompletionKeydownListener();
      return;
    }
    // IME変換中のEscapeを奪わない
    if (!event || event.isComposing || event.keyCode === 229 || event.which === 229 || event.key === 'Process') {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation();
      }
      hideTaskCompletionPopup();
    }
  }

  function attachCompletionKeydownListener() {
    if (completionKeydownBound) return;
    window.addEventListener('keydown', onCompletionPopupKeyDown, true);
    completionKeydownBound = true;
  }

  function detachCompletionKeydownListener() {
    if (!completionKeydownBound) return;
    window.removeEventListener('keydown', onCompletionPopupKeyDown, true);
    completionKeydownBound = false;
  }

  function ensureCompletionPopupHost() {
    const parent = document.body || document.documentElement;
    if (!parent) return null;
    if (activeCompletionHost && activeCompletionHost.parentElement === parent && activeCompletionHost.isConnected && activeCompletionRefs) {
      return activeCompletionRefs;
    }
    if (activeCompletionHost && activeCompletionHost.parentElement) {
      activeCompletionHost.remove();
    }

    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-completion-popup', 'true');
    const shadow = host.attachShadow({ mode: 'open' });
    applyIntentPopupShadowCss(shadow, INTENT_POPUP_CSS);

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'false');
    dialog.setAttribute('aria-label', '全タスク完了レポート');

    const header = document.createElement('div');
    header.className = 'header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'title';
    const statusPill = document.createElement('span');
    statusPill.className = 'status-pill status-pill-success';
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
    const listContainer = document.createElement('div');
    listContainer.className = 'completion-list';
    body.appendChild(listContainer);

    const footer = document.createElement('div');
    footer.className = 'footer';
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = COMPLETION_HINT_BACKDROP;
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
        if (!startedInDialog && activeCompletionOptions.backdropDismiss !== false) {
          hideTaskCompletionPopup();
        }
      }
    });
    closeBtn.addEventListener('click', () => hideTaskCompletionPopup());
    footerCloseBtn.addEventListener('click', () => hideTaskCompletionPopup());
    copyBtn.addEventListener('click', () => {
      const plain = buildCompletionCopyPlainText(lastTaskCompletionReport);
      if (!plain || typeof copyIntentSummaryText !== 'function') return;
      copyIntentSummaryText(plain).then((ok) => {
        if (!activeCompletionRefs || activeCompletionRefs.copyBtn !== copyBtn) return;
        copyBtn.textContent = ok ? 'コピー完了 ✓' : 'コピー失敗';
        clearCompletionCopyFeedbackTimer();
        completionCopyFeedbackTimer = window.setTimeout(() => {
          completionCopyFeedbackTimer = null;
          if (activeCompletionRefs && activeCompletionRefs.copyBtn === copyBtn) {
            copyBtn.textContent = 'コピー';
          }
        }, 1600);
      });
    });

    parent.appendChild(host);
    activeCompletionHost = host;
    activeCompletionRefs = {
      host,
      backdrop,
      dialog,
      body,
      titleEl,
      statusPill,
      timePill,
      listContainer,
      hintEl: hint,
      copyBtn,
    };
    attachCompletionKeydownListener();
    return activeCompletionRefs;
  }

  function renderTaskCompletionPopupRefs(refs, report) {
    refs.titleEl.textContent = report.title;
    refs.dialog.setAttribute('aria-label', report.title);
    refs.statusPill.textContent = report.totalTasks > 0
      ? ('全 ' + report.totalTasks + ' 件完了')
      : '完了';

    const formattedTime = typeof formatIntentTimestamp === 'function'
      ? formatIntentTimestamp(report.updatedAt)
      : '';
    if (formattedTime) {
      refs.timePill.textContent = formattedTime;
      refs.timePill.classList.remove('hidden');
    } else {
      refs.timePill.textContent = '';
      refs.timePill.classList.add('hidden');
    }

    while (refs.listContainer.firstChild) {
      refs.listContainer.removeChild(refs.listContainer.firstChild);
    }

    if (!report.items.length) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-note';
      emptyEl.textContent = 'すべてのタスクが完了しました。';
      refs.listContainer.appendChild(emptyEl);
    } else {
      const denom = Math.max(report.totalTasks, report.items.length);
      for (let i = 0; i < report.items.length; i += 1) {
        const item = report.items[i];
        const outcomeMeta = formatCompletionOutcomeMeta(item.outcome);

        const card = document.createElement('section');
        card.className = 'completion-card';

        const cardHead = document.createElement('div');
        cardHead.className = 'completion-card-head';

        const cardTitleWrap = document.createElement('div');
        cardTitleWrap.className = 'completion-card-title-wrap';
        const indexBadge = document.createElement('span');
        indexBadge.className = 'completion-task-index';
        indexBadge.textContent = item.taskNumber + '/' + denom;
        const taskTitleEl = document.createElement('span');
        taskTitleEl.className = 'completion-task-title';
        taskTitleEl.textContent = item.title;
        cardTitleWrap.appendChild(indexBadge);
        cardTitleWrap.appendChild(taskTitleEl);

        const outcomeBadge = document.createElement('span');
        outcomeBadge.className = 'completion-outcome ' + outcomeMeta.className;
        outcomeBadge.textContent = outcomeMeta.label;

        cardHead.appendChild(cardTitleWrap);
        cardHead.appendChild(outcomeBadge);

        const cardBody = document.createElement('div');
        cardBody.className = 'completion-card-body';

        const resWrap = document.createElement('div');
        const resLabel = document.createElement('div');
        resLabel.className = 'completion-sub-label';
        resLabel.textContent = '解決内容';
        const resBody = document.createElement('div');
        if (item.resolution && typeof renderIntentReasonBody === 'function') {
          renderIntentReasonBody(resBody, item.resolution);
        } else {
          const emptyRes = document.createElement('div');
          emptyRes.className = 'empty-note';
          emptyRes.textContent = item.resolution || '解決内容の記録はありません。';
          resBody.appendChild(emptyRes);
        }
        resWrap.appendChild(resLabel);
        resWrap.appendChild(resBody);
        cardBody.appendChild(resWrap);

        if (item.changedFiles.length > 0) {
          const filesWrap = document.createElement('div');
          const filesLabel = document.createElement('div');
          filesLabel.className = 'completion-sub-label';
          filesLabel.textContent = '変更ファイル (' + item.changedFiles.length + '件)';
          const filesBody = document.createElement('div');
          const dummyCount = document.createElement('span');
          if (typeof renderIntentTargetFiles === 'function') {
            renderIntentTargetFiles(filesBody, dummyCount, item.changedFiles);
          } else {
            const ul = document.createElement('ul');
            ul.className = 'file-list';
            for (let j = 0; j < item.changedFiles.length; j += 1) {
              const li = document.createElement('li');
              li.className = 'file-item';
              const pathEl = document.createElement('span');
              pathEl.className = 'file-path';
              pathEl.textContent = item.changedFiles[j];
              li.appendChild(pathEl);
              ul.appendChild(li);
            }
            filesBody.appendChild(ul);
          }
          filesWrap.appendChild(filesLabel);
          filesWrap.appendChild(filesBody);
          cardBody.appendChild(filesWrap);
        }

        card.appendChild(cardHead);
        card.appendChild(cardBody);
        refs.listContainer.appendChild(card);
      }
    }

    refs.hintEl.textContent = activeCompletionOptions.backdropDismiss !== false
      ? COMPLETION_HINT_BACKDROP
      : COMPLETION_HINT_NO_BACKDROP;
    refs.copyBtn.disabled = report.items.length === 0;
  }

  function isTaskCompletionPopupOpen() {
    return Boolean(activeCompletionHost && activeCompletionHost.isConnected);
  }

  function hideTaskCompletionPopup() {
    const wasOpen = isTaskCompletionPopupOpen();
    clearCompletionCopyFeedbackTimer();
    detachCompletionKeydownListener();
    if (activeCompletionHost && activeCompletionHost.parentElement) {
      activeCompletionHost.remove();
    }
    activeCompletionHost = null;
    activeCompletionRefs = null;
    return wasOpen;
  }

  function showTaskCompletionPopup(payload, options) {
    const opts = options && typeof options === 'object' ? options : {};
    // 同一z-index・Escapeキー競合を防ぐため既存のインテントポップアップを閉じる
    if (typeof hideAiIntentPopup === 'function') {
      hideAiIntentPopup();
    }
    const report = normalizeTaskCompletionReport(payload);
    lastTaskCompletionReport = report;
    activeCompletionOptions = {
      backdropDismiss: opts.backdropDismiss !== false,
    };
    const refs = ensureCompletionPopupHost();
    if (!refs) return false;
    renderTaskCompletionPopupRefs(refs, report);
    if (refs.body && opts.preserveScroll !== true) {
      refs.body.scrollTop = 0;
    }
    return true;
  }

  window.__aiskelCompletionPopup = {
    show: showTaskCompletionPopup,
    hide: hideTaskCompletionPopup,
    isOpen: isTaskCompletionPopupOpen,
    getLastReport: () => lastTaskCompletionReport,
  };
