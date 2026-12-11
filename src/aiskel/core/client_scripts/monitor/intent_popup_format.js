  const INTENT_INVISIBLE_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const INTENT_STOP_SIGNAL_RE = /^[ \t]*\[AISKEL-(?:NO-DEFECTS|DONE)\][ \t]*$/i;
  // パッチ適用時のコミットタグ誤抽出を防ぐため開始/終了タグ文字列を分割構築する
  const INTENT_COMMIT_OPEN_RE = new RegExp('^[ \\t]*<' + 'commit(?:\\s[^>]*)?>', 'i');
  const INTENT_INLINE_COMMIT_RE = new RegExp('<' + 'commit(?:\\s[^>]*)?>[\\s\\S]*?</' + 'commit>', 'gi');
  const INTENT_META_TAG_OPEN_RE = new RegExp('^[ \\t]*<(task_handoff|aiskel_handoff|' + 'commit)(?:\\s[^>]*)?>', 'i');
  const INTENT_DELETE_SUFFIX_RE = /\s*[\(（]\s*(?:削除|delete|deleted|remove|removed)\s*[\)）]\s*$/i;
  const INTENT_CREATE_SUFFIX_RE = /\s*[\(（]\s*(?:新規作成|新規|create|created|new|added)\s*[\)）]\s*$/i;
  const INTENT_MOVE_SEP_RE = /\s+(?:->|=>)\s+/;

  function isIntentOffsetInsideBackticks(str, offset) {
    const lineStart = offset > 0 ? (str.lastIndexOf('\n', offset - 1) + 1) : 0;
    let openLen = 0;
    let i = lineStart;
    while (i < offset) {
      if (str[i] === '`') {
        let run = 1;
        while (i + run < offset && str[i + run] === '`') run += 1;
        if (openLen === 0) {
          openLen = run;
        } else if (run === openLen) {
          openLen = 0;
        }
        i += run;
        continue;
      }
      i += 1;
    }
    return openLen > 0;
  }

  function isIntentClosingFenceLine(trimmed, fenceChar, fenceLen) {
    if (trimmed.length < fenceLen) return false;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] !== fenceChar) return false;
    }
    return true;
  }

  function sanitizeIntentReasonText(rawText) {
    const src = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';
    if (typeof extractReasonTextFromResponse === 'function') {
      return extractReasonTextFromResponse(src);
    }
    const lines = src.split('\n');
    const kept = [];
    let fenceChar = '';
    let fenceLen = 0;
    let inPatchBlock = false;
    let inMetaTag = '';

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const cleaned = line.replace(INTENT_INVISIBLE_CHARS_RE, '');
      const trimmed = cleaned.trim();

      if (inMetaTag) {
        if (trimmed.toLowerCase().includes('</' + inMetaTag + '>')) {
          inMetaTag = '';
        }
        continue;
      }

      if (fenceChar) {
        if (isIntentClosingFenceLine(trimmed, fenceChar, fenceLen)) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }

      const fenceMatch = cleaned.match(/^[ \t]*([`~]{3,})(.*)$/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const info = fenceMatch[2] || '';
        // CommonMark準拠: バッククォートフェンスのinfo部に`を含むインライン記法を誤認しない
        if (marker[0] === '~' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          continue;
        }
      }

      if (inPatchBlock) {
        if (/^[ \t]*>{4,}\s*$/.test(cleaned)) {
          inPatchBlock = false;
          continue;
        }
        if (!INTENT_COMMIT_OPEN_RE.test(cleaned)) {
          continue;
        }
        inPatchBlock = false;
      }

      if (/^[ \t]*<{4,}\s*$/.test(cleaned)) {
        inPatchBlock = true;
        continue;
      }

      const metaMatch = INTENT_META_TAG_OPEN_RE.exec(cleaned);
      if (metaMatch) {
        const tag = metaMatch[1].toLowerCase();
        if (!trimmed.toLowerCase().includes('</' + tag + '>')) {
          inMetaTag = tag;
        }
        continue;
      }

      if (INTENT_STOP_SIGNAL_RE.test(cleaned)) {
        continue;
      }

      kept.push(line);
    }

    const joined = kept.join('\n');
    const withoutInlineCommit = joined.replace(INTENT_INLINE_COMMIT_RE, (match, offset) => (
      isIntentOffsetInsideBackticks(joined, offset) ? match : ''
    ));
    return withoutInlineCommit.replace(/\n{3,}/g, '\n\n').trim();
  }

  function normalizeIntentTargetFiles(rawFiles) {
    const list = Array.isArray(rawFiles) ? rawFiles : [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      let text = '';
      if (typeof item === 'string') {
        text = item.trim();
      } else if (item && typeof item === 'object') {
        const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
        const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
        const act = String(item.action || '').trim().toLowerCase();
        if (fromPath && toPath) {
          text = fromPath + ' -> ' + toPath;
        } else {
          const p = String(item.path || item.file || item.rel_path || '').trim();
          if (p) {
            if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !INTENT_DELETE_SUFFIX_RE.test(p)) {
              text = p + ' (削除)';
            } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !INTENT_CREATE_SUFFIX_RE.test(p)) {
              text = p + ' (新規)';
            } else {
              text = p;
            }
          }
        }
      }
      if (!text || seen.has(text)) continue;
      seen.add(text);
      out.push(text);
    }
    return out;
  }

  function parseTargetFileEntry(entry) {
    const raw = String(entry || '').trim();
    if (INTENT_DELETE_SUFFIX_RE.test(raw)) {
      return {
        action: 'delete',
        badge: '削除',
        label: raw.replace(INTENT_DELETE_SUFFIX_RE, '').trim() || raw,
        raw,
      };
    }
    if (INTENT_CREATE_SUFFIX_RE.test(raw)) {
      return {
        action: 'create',
        badge: '新規',
        label: raw.replace(INTENT_CREATE_SUFFIX_RE, '').trim() || raw,
        raw,
      };
    }
    const moveMatch = INTENT_MOVE_SEP_RE.exec(raw);
    if (moveMatch && moveMatch.index > 0 && raw.slice(moveMatch.index + moveMatch[0].length).trim()) {
      return {
        action: 'move',
        badge: '移動',
        label: raw,
        raw,
      };
    }
    return {
      action: 'modify',
      badge: '変更',
      label: raw,
      raw,
    };
  }

  function normalizeAiIntentSummary(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawReason = typeof src.reasonText === 'string'
      ? src.reasonText
      : (typeof src.reason_text === 'string'
        ? src.reason_text
        : (typeof src.reason === 'string' ? src.reason : ''));
    const reasonText = sanitizeIntentReasonText(rawReason);
    const rawFiles = Array.isArray(src.targetFiles)
      ? src.targetFiles
      : (Array.isArray(src.target_files)
        ? src.target_files
        : (Array.isArray(src.files) ? src.files : []));
    const targetFiles = normalizeIntentTargetFiles(rawFiles);
    const rawCommit = typeof src.commitMessage === 'string'
      ? src.commitMessage
      : (typeof src.commit_message === 'string' ? src.commit_message : '');
    const commitMessage = String(rawCommit || '').trim();
    const title = String(src.title || '').trim() || 'AIの実行内容';
    const statusLabel = String(src.statusLabel || src.status_label || '').trim();
    const updatedAtRaw = src.updatedAt !== undefined ? src.updatedAt : src.updated_at;
    let updatedAt = 0;
    if (typeof updatedAtRaw === 'number' && Number.isFinite(updatedAtRaw) && updatedAtRaw > 0) {
      updatedAt = updatedAtRaw;
    } else if (updatedAtRaw instanceof Date && Number.isFinite(updatedAtRaw.getTime()) && updatedAtRaw.getTime() > 0) {
      updatedAt = updatedAtRaw.getTime();
    } else if (typeof updatedAtRaw === 'string' && updatedAtRaw.trim()) {
      const parsed = Date.parse(updatedAtRaw);
      if (Number.isFinite(parsed) && parsed > 0) updatedAt = parsed;
    }
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    return {
      reasonText,
      targetFiles,
      commitMessage,
      title,
      statusLabel,
      updatedAt,
      hasContent,
    };
  }

  function formatIntentTimestamp(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    try {
      const d = new Date(epochMs);
      if (Number.isNaN(d.getTime())) return '';
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return hh + ':' + mm + ':' + ss;
    } catch (_e) {
      return '';
    }
  }

  function appendInlineCodeTokens(parent, text) {
    const value = String(text || '');
    const codeRe = /`[^`\n]+`/g;
    let cursor = 0;
    let match = codeRe.exec(value);
    while (match) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(value.slice(cursor, match.index)));
      }
      const token = match[0];
      const codeEl = document.createElement('code');
      codeEl.className = 'inline-code';
      codeEl.textContent = token.slice(1, -1);
      parent.appendChild(codeEl);
      cursor = match.index + token.length;
      match = codeRe.exec(value);
    }
    if (cursor < value.length) {
      parent.appendChild(document.createTextNode(value.slice(cursor)));
    }
  }

  function appendFormattedInlineText(parent, text) {
    const value = String(text || '');
    const tokenRe = /(`[^`\n]+`|\*\*(?:[^*\n]|\*(?!\*))+\*\*)/g;
    let cursor = 0;
    let match = tokenRe.exec(value);
    while (match) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(value.slice(cursor, match.index)));
      }
      const token = match[0];
      if (token.startsWith('`') && token.endsWith('`') && token.length >= 3) {
        const codeEl = document.createElement('code');
        codeEl.className = 'inline-code';
        codeEl.textContent = token.slice(1, -1);
        parent.appendChild(codeEl);
      } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 5) {
        const strongEl = document.createElement('strong');
        strongEl.className = 'inline-strong';
        appendInlineCodeTokens(strongEl, token.slice(2, -2));
        parent.appendChild(strongEl);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      cursor = match.index + token.length;
      match = tokenRe.exec(value);
    }
    if (cursor < value.length) {
      parent.appendChild(document.createTextNode(value.slice(cursor)));
    }
  }

  function renderIntentReasonBody(container, reasonText) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    if (!reasonText) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-note';
      emptyEl.textContent = '修正理由の記載はありません。';
      container.appendChild(emptyEl);
      return;
    }

    const lines = reasonText.split('\n');
    let currentList = null;
    let currentListTag = '';

    const flushList = () => {
      currentList = null;
      currentListTag = '';
    };

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        flushList();
        continue;
      }

      const bulletMatch = trimmed.match(/^(?:[-*•]\s+|・\s*)(.+)$/);
      if (bulletMatch) {
        if (currentListTag !== 'ul') {
          currentList = document.createElement('ul');
          currentList.className = 'reason-list';
          container.appendChild(currentList);
          currentListTag = 'ul';
        }
        const li = document.createElement('li');
        li.className = 'reason-item';
        appendFormattedInlineText(li, bulletMatch[1]);
        currentList.appendChild(li);
        continue;
      }

      const orderedMatch = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
      if (orderedMatch) {
        const itemNum = parseInt(orderedMatch[1], 10);
        if (currentListTag !== 'ol') {
          currentList = document.createElement('ol');
          currentList.className = 'reason-list reason-ol';
          if (Number.isFinite(itemNum) && itemNum > 0) {
            currentList.start = itemNum;
          }
          container.appendChild(currentList);
          currentListTag = 'ol';
        }
        const li = document.createElement('li');
        li.className = 'reason-item';
        if (Number.isFinite(itemNum) && itemNum > 0) {
          li.value = itemNum;
        }
        appendFormattedInlineText(li, orderedMatch[2]);
        currentList.appendChild(li);
        continue;
      }

      flushList();
      const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
      if (headingMatch) {
        const h = document.createElement('div');
        h.className = 'reason-heading';
        appendFormattedInlineText(h, headingMatch[1]);
        container.appendChild(h);
        continue;
      }

      const para = document.createElement('p');
      para.className = 'reason-para';
      appendFormattedInlineText(para, trimmed);
      container.appendChild(para);
    }
  }

  function renderIntentTargetFiles(container, countEl, targetFiles) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    const files = Array.isArray(targetFiles) ? targetFiles : [];
    countEl.textContent = files.length + '件';
    if (files.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-note';
      emptyEl.textContent = '修正対象ファイルは検出されていません。';
      container.appendChild(emptyEl);
      return;
    }

    const ul = document.createElement('ul');
    ul.className = 'file-list';
    for (let i = 0; i < files.length; i += 1) {
      const parsed = parseTargetFileEntry(files[i]);
      const li = document.createElement('li');
      li.className = 'file-item';

      const badge = document.createElement('span');
      badge.className = 'file-badge file-badge-' + parsed.action;
      badge.textContent = parsed.badge;

      const pathEl = document.createElement('span');
      pathEl.className = 'file-path';
      pathEl.textContent = parsed.label;

      li.appendChild(badge);
      li.appendChild(pathEl);
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  function buildIntentCopyPlainText(summary) {
    const parts = [];
    if (summary.reasonText) {
      parts.push('[修正理由・内容]\n' + summary.reasonText);
    }
    if (summary.targetFiles.length > 0) {
      parts.push(
        '[修正対象ファイル (' + summary.targetFiles.length + '件)]\n'
        + summary.targetFiles.map((f) => '- ' + f).join('\n')
      );
    }
    if (summary.commitMessage) {
      parts.push('[コミット概要]\n' + summary.commitMessage);
    }
    return parts.join('\n\n').trim();
  }
