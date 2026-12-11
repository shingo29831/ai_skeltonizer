  const MAX_INTENT_PAYLOAD_REASON_CHARS = 8000;
  const MAX_INTENT_PAYLOAD_TARGET_FILES = 200;
  const MAX_INTENT_PAYLOAD_COMMIT_CHARS = 500;
  const MAX_INTENT_PAYLOAD_TITLE_CHARS = 200;

  function clampIntentText(value, maxChars) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (typeof maxChars === 'number' && maxChars > 3 && text.length > maxChars) {
      return text.slice(0, maxChars - 3).trimEnd() + '...';
    }
    return text;
  }

  function normalizeFallbackTargetFileEntry(item) {
    if (typeof item === 'string') {
      return item.trim();
    }
    if (!item || typeof item !== 'object') {
      return '';
    }
    const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
    const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
    if (fromPath && toPath) {
      return fromPath + ' -> ' + toPath;
    }
    const p = String(item.path || item.file || item.rel_path || '').trim();
    if (!p) return '';
    const act = String(item.action || '').trim().toLowerCase();
    if (act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') {
      return /\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(p) ? p : (p + ' (削除)');
    }
    if (act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') {
      return /\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(p) ? p : (p + ' (新規)');
    }
    return p;
  }

  function normalizeFallbackUpdatedAt(rawVal) {
    if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
      return Math.trunc(rawVal);
    }
    if (rawVal instanceof Date && Number.isFinite(rawVal.getTime()) && rawVal.getTime() > 0) {
      return Math.trunc(rawVal.getTime());
    }
    if (typeof rawVal === 'string' && rawVal.trim()) {
      const parsed = Date.parse(rawVal);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.trunc(parsed);
      }
    }
    return Date.now();
  }

  function normalizeExecutionIntentSummaryObject(rawSummary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const merged = Object.assign({}, rawSummary && typeof rawSummary === 'object' ? rawSummary : {});
    if (opts.title !== undefined && String(opts.title || '').trim()) {
      merged.title = opts.title;
    }
    if (opts.statusLabel !== undefined) {
      merged.statusLabel = opts.statusLabel;
      // 空文字指定時に旧status_labelへフォールバックしないよう明示除去する
      delete merged.status_label;
    } else if (opts.status_label !== undefined && merged.statusLabel === undefined && merged.status_label === undefined) {
      merged.statusLabel = opts.status_label;
    }
    const optUpdatedAt = opts.updatedAt !== undefined ? opts.updatedAt : opts.updated_at;
    if (optUpdatedAt !== undefined && merged.updatedAt === undefined && merged.updated_at === undefined) {
      merged.updatedAt = optUpdatedAt;
    }
    if (typeof normalizeAiIntentSummary === 'function') {
      const normalized = normalizeAiIntentSummary(merged);
      const safeFiles = Array.isArray(normalized.targetFiles) ? normalized.targetFiles.slice() : [];
      const updatedAt = typeof normalized.updatedAt === 'number' && Number.isFinite(normalized.updatedAt) && normalized.updatedAt > 0
        ? Math.trunc(normalized.updatedAt)
        : Date.now();
      return {
        reasonText: normalized.reasonText,
        targetFiles: safeFiles,
        commitMessage: normalized.commitMessage,
        title: normalized.title,
        statusLabel: normalized.statusLabel,
        updatedAt,
        hasContent: Boolean(normalized.hasContent),
        hasTargetFiles: safeFiles.length > 0,
        hasReason: Boolean(normalized.reasonText),
      };
    }
    const rawReason = typeof merged.reasonText === 'string'
      ? merged.reasonText
      : (typeof merged.reason_text === 'string' ? merged.reason_text : (typeof merged.reason === 'string' ? merged.reason : ''));
    const reasonText = typeof extractReasonTextFromResponse === 'function'
      ? extractReasonTextFromResponse(rawReason)
      : String(rawReason || '').trim();
    const rawFiles = Array.isArray(merged.targetFiles)
      ? merged.targetFiles
      : (Array.isArray(merged.target_files) ? merged.target_files : (Array.isArray(merged.files) ? merged.files : []));
    const seen = new Set();
    const targetFiles = [];
    for (let i = 0; i < rawFiles.length; i += 1) {
      const entry = normalizeFallbackTargetFileEntry(rawFiles[i]);
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      targetFiles.push(entry);
    }
    const rawCommit = typeof merged.commitMessage === 'string'
      ? merged.commitMessage
      : (typeof merged.commit_message === 'string' ? merged.commit_message : '');
    const commitMessage = String(rawCommit || '').trim();
    const title = String(merged.title || '').trim() || 'AIの実行内容';
    const statusLabel = merged.statusLabel !== undefined
      ? String(merged.statusLabel || '').trim()
      : String(merged.status_label || '').trim();
    const updatedAt = normalizeFallbackUpdatedAt(merged.updatedAt !== undefined ? merged.updatedAt : merged.updated_at);
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    return {
      reasonText,
      targetFiles,
      commitMessage,
      title,
      statusLabel,
      updatedAt,
      hasContent,
      hasTargetFiles: targetFiles.length > 0,
      hasReason: Boolean(reasonText),
    };
  }

  function extractExecutionIntentSummary(ctxOrTurns, responseText, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const explicit = (opts.intentSummary && typeof opts.intentSummary === 'object')
      ? opts.intentSummary
      : ((opts.intent_summary && typeof opts.intent_summary === 'object') ? opts.intent_summary : null);
    if (explicit) {
      return normalizeExecutionIntentSummaryObject(explicit, opts);
    }
    const turns = Array.isArray(ctxOrTurns)
      ? ctxOrTurns
      : (ctxOrTurns && Array.isArray(ctxOrTurns.modelTurns) ? ctxOrTurns.modelTurns : []);
    let extracted = { reasonText: '', targetFiles: [], commitMessage: '' };
    let extractedFromTurns = false;
    if (turns.length > 0 && typeof extractAiActionSummaryFromTurns === 'function') {
      try {
        const fromTurns = extractAiActionSummaryFromTurns(turns);
        if (fromTurns && typeof fromTurns === 'object') {
          extracted = {
            reasonText: typeof fromTurns.reasonText === 'string' ? fromTurns.reasonText : '',
            targetFiles: Array.isArray(fromTurns.targetFiles) ? fromTurns.targetFiles.slice() : [],
            commitMessage: typeof fromTurns.commitMessage === 'string' ? fromTurns.commitMessage : '',
          };
          extractedFromTurns = true;
        }
      } catch (_e) {}
    }
    const rawText = typeof responseText === 'string' ? responseText : '';
    const needTextFallback = Boolean(
      rawText &&
      typeof extractAiActionSummaryFromText === 'function' &&
      (!extractedFromTurns || !extracted.targetFiles.length || !extracted.commitMessage)
    );
    if (needTextFallback) {
      try {
        const fromText = extractAiActionSummaryFromText(rawText);
        if (fromText && typeof fromText === 'object') {
          // DOMコード除外済みで空のreasonTextへfullTextのreasonを混入させないよう未成功時のみ補完
          if (!extractedFromTurns) {
            extracted.reasonText = typeof fromText.reasonText === 'string' ? fromText.reasonText : '';
          }
          if (!extracted.targetFiles.length && Array.isArray(fromText.targetFiles)) {
            extracted.targetFiles = fromText.targetFiles.slice();
          }
          if (!extracted.commitMessage && typeof fromText.commitMessage === 'string' && fromText.commitMessage) {
            extracted.commitMessage = fromText.commitMessage;
          }
        }
      } catch (_e) {}
    }
    return normalizeExecutionIntentSummaryObject(extracted, opts);
  }

  function shouldPresentExecutionIntentSummary(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!summary || typeof summary !== 'object') return false;
    const targetFiles = Array.isArray(summary.targetFiles)
      ? summary.targetFiles
      : (Array.isArray(summary.target_files) ? summary.target_files : []);
    const reasonText = typeof summary.reasonText === 'string'
      ? summary.reasonText.trim()
      : (typeof summary.reason_text === 'string' ? summary.reason_text.trim() : '');
    const commitMessage = typeof summary.commitMessage === 'string'
      ? summary.commitMessage.trim()
      : (typeof summary.commit_message === 'string' ? summary.commit_message.trim() : '');
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    if (!hasContent) return false;
    if (targetFiles.length > 0) {
      return true;
    }
    if (opts.hasPatchBlock === true || opts.allowReasonOnly === true) {
      return Boolean(reasonText || commitMessage);
    }
    return false;
  }

  function toBridgeIntentSummaryPayload(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, opts);
    if (!shouldPresentExecutionIntentSummary(normalized, opts)) {
      return null;
    }
    const targetFiles = normalized.targetFiles
      .slice(0, MAX_INTENT_PAYLOAD_TARGET_FILES)
      .map((item) => clampIntentText(item, 500))
      .filter(Boolean);
    const payload = {
      reason_text: clampIntentText(normalized.reasonText, MAX_INTENT_PAYLOAD_REASON_CHARS),
      target_files: targetFiles,
      commit_message: clampIntentText(normalized.commitMessage, MAX_INTENT_PAYLOAD_COMMIT_CHARS),
      status_label: clampIntentText(normalized.statusLabel, 120),
      updated_at: Math.trunc(normalized.updatedAt || Date.now()),
    };
    const customTitle = clampIntentText(normalized.title, MAX_INTENT_PAYLOAD_TITLE_CHARS);
    if (customTitle && customTitle !== 'AIの実行内容') {
      payload.title = customTitle;
    }
    return payload;
  }

  function presentAiExecutionIntent(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, opts);
    if (!shouldPresentExecutionIntentSummary(normalized, opts)) {
      return false;
    }
    const popupSummary = {
      reasonText: normalized.reasonText,
      targetFiles: normalized.targetFiles.slice(),
      commitMessage: normalized.commitMessage,
      title: normalized.title || 'AIの実行内容',
      statusLabel: normalized.statusLabel,
      updatedAt: normalized.updatedAt || Date.now(),
    };
    const showOpts = {
      skipIfEmpty: true,
      backdropDismiss: opts.backdropDismiss !== false,
      preserveScroll: opts.preserveScroll === true,
    };
    if (typeof showAiIntentPopup === 'function') {
      return Boolean(showAiIntentPopup(popupSummary, showOpts));
    }
    if (typeof window !== 'undefined' && window.__aiskelIntentPopup && typeof window.__aiskelIntentPopup.show === 'function') {
      return Boolean(window.__aiskelIntentPopup.show(popupSummary, showOpts));
    }
    return false;
  }

  function updateAiExecutionIntentStatus(summary, statusLabel, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, {
      title: opts.title,
      statusLabel: String(statusLabel || '').trim(),
      updatedAt: Date.now(),
    });
    if (!normalized.hasContent) return null;
    const nextSummary = {
      reasonText: normalized.reasonText,
      targetFiles: normalized.targetFiles.slice(),
      commitMessage: normalized.commitMessage,
      title: normalized.title || 'AIの実行内容',
      statusLabel: normalized.statusLabel,
      updatedAt: Date.now(),
    };
    const updateOpts = {
      open: opts.open === true,
      skipIfEmpty: true,
      backdropDismiss: opts.backdropDismiss !== false,
      preserveScroll: true,
    };
    if (typeof updateAiIntentPopup === 'function') {
      return updateAiIntentPopup(nextSummary, updateOpts);
    }
    if (typeof window !== 'undefined' && window.__aiskelIntentPopup && typeof window.__aiskelIntentPopup.update === 'function') {
      return window.__aiskelIntentPopup.update(nextSummary, updateOpts);
    }
    return null;
  }

  function presentPatchIntentFromTurns(ctx, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const summary = extractExecutionIntentSummary(ctx, opts.responseText || '', opts);
    return presentAiExecutionIntent(summary, {
      hasPatchBlock: opts.hasPatchBlock !== false,
      statusLabel: opts.statusLabel || 'パッチ検知',
      backdropDismiss: opts.backdropDismiss !== false,
    });
  }
