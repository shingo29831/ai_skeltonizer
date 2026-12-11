const LATEST_INTENT_STORAGE_KEY = 'aiskel_latest_intent_state';
const showIntentPopupBtn = document.getElementById('show-intent-popup-btn');
const intentBtnTextEl = document.getElementById('intent-btn-text');
const intentBtnBadgeEl = document.getElementById('intent-btn-badge');
let currentLatestIntent = null;
let hasLatestIntent = false;
let intentPopupOpening = false;
let intentPopupFeedbackTimer = null;
let lastRenderedIntentSignature = '';
let lastIntentPopupErrorText = '';

function isIntentPopupOpening() {
  return intentPopupOpening;
}

function clearIntentPopupFeedbackTimer() {
  if (intentPopupFeedbackTimer !== null) {
    window.clearTimeout(intentPopupFeedbackTimer);
    intentPopupFeedbackTimer = null;
  }
}

function pickIntentStringField(obj, keys) {
  for (const key of keys) {
    if (obj[key] !== undefined && obj[key] !== null) {
      return String(obj[key]).trim();
    }
  }
  return '';
}

function normalizeIntentTargetFilesList(rawFiles) {
  const list = Array.isArray(rawFiles) ? rawFiles : [];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (item && typeof item === 'object') {
      const fromPath = pickIntentStringField(item, ['from', 'old_path', 'oldPath', 'source']);
      const toPath = pickIntentStringField(item, ['to', 'new_path', 'newPath', 'target', 'dest']);
      if (fromPath && toPath) {
        text = fromPath + ' -> ' + toPath;
      } else {
        const filePath = pickIntentStringField(item, ['path', 'file', 'rel_path']);
        if (filePath) {
          const act = String(item.action || '').trim().toLowerCase();
          if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !/\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(filePath)) {
            text = filePath + ' (削除)';
          } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !/\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(filePath)) {
            text = filePath + ' (新規)';
          } else {
            text = filePath;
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

function normalizeLatestIntentPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const explicitFlag = typeof raw.has_latest_intent === 'boolean'
    ? raw.has_latest_intent
    : (typeof raw.hasLatestIntent === 'boolean' ? raw.hasLatestIntent : null);
  if (explicitFlag === false) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const hasDirectIntentFields = raw.reason_text != null
    || raw.reasonText != null
    || raw.reason != null
    || Array.isArray(raw.target_files)
    || Array.isArray(raw.targetFiles)
    || Array.isArray(raw.files)
    || raw.commit_message != null
    || raw.commitMessage != null;
  const candidate = (raw.latest_intent && typeof raw.latest_intent === 'object' && !Array.isArray(raw.latest_intent))
    ? raw.latest_intent
    : ((raw.intent_summary && typeof raw.intent_summary === 'object' && !Array.isArray(raw.intent_summary))
      ? raw.intent_summary
      : (hasDirectIntentFields ? raw : null));
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  const reasonText = pickIntentStringField(candidate, ['reason_text', 'reasonText', 'reason']);
  const rawFiles = Array.isArray(candidate.target_files)
    ? candidate.target_files
    : (Array.isArray(candidate.targetFiles) ? candidate.targetFiles : (Array.isArray(candidate.files) ? candidate.files : []));
  const targetFiles = normalizeIntentTargetFilesList(rawFiles);
  const commitMessage = pickIntentStringField(candidate, ['commit_message', 'commitMessage']);
  if (!reasonText && targetFiles.length === 0 && !commitMessage) {
    return { hasLatestIntent: false, latestIntent: null };
  }
  return {
    hasLatestIntent: true,
    latestIntent: Object.assign({}, candidate, {
      reason_text: reasonText,
      target_files: targetFiles,
      commit_message: commitMessage,
    }),
  };
}

function buildPopupIntentSignature(intent) {
  if (!intent) return '';
  return JSON.stringify({
    t: intent.title || '',
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    s: intent.status_label || '',
    u: intent.updated_at || 0,
  });
}

function readStoredLatestIntentState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ hasLatestIntent: false, latestIntent: null });
        return;
      }
      chrome.storage.local.get([LATEST_INTENT_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ hasLatestIntent: false, latestIntent: null });
          return;
        }
        resolve(normalizeLatestIntentPayload(items && items[LATEST_INTENT_STORAGE_KEY]));
      });
    } catch (_err) {
      resolve({ hasLatestIntent: false, latestIntent: null });
    }
  });
}

function renderLatestIntentState(nextState) {
  if (!showIntentPopupBtn) return;
  if (nextState !== undefined) {
    const normalized = normalizeLatestIntentPayload(nextState);
    const nextSig = normalized.hasLatestIntent ? buildPopupIntentSignature(normalized.latestIntent) : '';
    if (nextSig !== lastRenderedIntentSignature) {
      clearIntentPopupFeedbackTimer();
      lastRenderedIntentSignature = nextSig;
    }
    hasLatestIntent = normalized.hasLatestIntent;
    currentLatestIntent = normalized.latestIntent;
  }
  if (intentPopupOpening) {
    showIntentPopupBtn.disabled = true;
    showIntentPopupBtn.className = 'btn-intent is-ready';
    if (intentBtnTextEl) intentBtnTextEl.textContent = '中央ポップアップを表示中...';
    if (intentBtnBadgeEl) intentBtnBadgeEl.hidden = true;
    return;
  }
  if (!hasLatestIntent || !currentLatestIntent) {
    clearIntentPopupFeedbackTimer();
    lastRenderedIntentSignature = '';
    showIntentPopupBtn.disabled = true;
    showIntentPopupBtn.className = 'btn-intent is-empty';
    showIntentPopupBtn.title = 'AIの最新応答から変更理由・対象ファイルが取得されると有効になります';
    if (intentBtnTextEl) intentBtnTextEl.textContent = 'AIの変更内容: 未取得';
    if (intentBtnBadgeEl) {
      intentBtnBadgeEl.hidden = true;
      intentBtnBadgeEl.textContent = '';
    }
    return;
  }
  const fileCount = Array.isArray(currentLatestIntent.target_files)
    ? currentLatestIntent.target_files.length
    : 0;
  const statusLabel = String(currentLatestIntent.status_label || '').trim();
  const isApproval = /承認待ち|要承認/.test(statusLabel);
  showIntentPopupBtn.disabled = false;
  showIntentPopupBtn.className = isApproval ? 'btn-intent is-ready is-approval' : 'btn-intent is-ready';
  const titleLine = String(currentLatestIntent.title || '').trim();
  showIntentPopupBtn.title = titleLine
    ? (titleLine + ' — クリックして対象ページの画面中央に表示')
    : 'クリックして対象ページの画面中央にAIの変更内容を表示';
  if (intentBtnTextEl) {
    intentBtnTextEl.textContent = 'AIの変更内容を表示（' + fileCount + '件）';
  }
  if (intentBtnBadgeEl) {
    intentBtnBadgeEl.hidden = false;
    // クリック直後の表示済フィードバック期間中に定期再描画でバッジが上書きされるのを防ぐ
    if (intentPopupFeedbackTimer === null) {
      intentBtnBadgeEl.textContent = statusLabel || '詳細';
    }
  }
}

async function openLatestIntentPopup() {
  if (intentPopupOpening || !hasLatestIntent || !currentLatestIntent) return;
  clearIntentPopupFeedbackTimer();
  intentPopupOpening = true;
  renderLatestIntentState();
  let res = null;
  try {
    const msg = {
      type: 'AISKEL_SHOW_INTENT_POPUP',
      refresh: popupConnected,
      backdrop_dismiss: true,
    };
    // 接続中はバックグラウンドで最新同期し、未接続時のみポップアップ保持内容を渡す
    if (!popupConnected) {
      msg.intent_summary = currentLatestIntent;
    }
    res = await sendRuntimeMessage(msg);
  } catch (err) {
    res = { ok: false, error: String((err && err.message) || err || '表示に失敗しました') };
  } finally {
    intentPopupOpening = false;
  }
  if (res && (typeof res.has_latest_intent === 'boolean' || res.latest_intent !== undefined)) {
    renderLatestIntentState(res);
  } else {
    renderLatestIntentState();
  }
  if (res && res.ok) {
    const hadOwnError = Boolean(lastIntentPopupErrorText && errorBox && errorBox.textContent === lastIntentPopupErrorText);
    lastIntentPopupErrorText = '';
    if (popupConnected) {
      errorBox.hidden = true;
    } else if (hadOwnError && typeof refresh === 'function') {
      refresh();
    }
    if (intentBtnBadgeEl) {
      intentBtnBadgeEl.hidden = false;
      intentBtnBadgeEl.textContent = '表示済 ✓';
    }
    intentPopupFeedbackTimer = window.setTimeout(() => {
      intentPopupFeedbackTimer = null;
      renderLatestIntentState();
    }, 1500);
    return;
  }
  const errMsg = String(
    (res && (res.error || res.message)) || '対象タブにAIの変更内容ポップアップを表示できませんでした'
  );
  lastIntentPopupErrorText = errMsg;
  errorBox.hidden = false;
  errorBox.textContent = errMsg;
}

async function syncRefreshLatestIntentState(res, connected, mySeq, getLatestSeq) {
  if (intentPopupOpening) return;
  if (res && (typeof res.has_latest_intent === 'boolean' || res.latest_intent !== undefined)) {
    if (!connected && !res.has_latest_intent && res.stored_latest_intent) {
      renderLatestIntentState({ has_latest_intent: true, latest_intent: res.stored_latest_intent });
    } else {
      renderLatestIntentState({
        has_latest_intent: res.has_latest_intent,
        latest_intent: res.latest_intent,
      });
    }
    return;
  }
  if (!connected && res && res.stored_latest_intent) {
    renderLatestIntentState({ has_latest_intent: true, latest_intent: res.stored_latest_intent });
    return;
  }
  if (connected) {
    const intentRes = await sendRuntimeMessage({ type: 'AISKEL_GET_LATEST_INTENT', refresh: true });
    if (mySeq !== getLatestSeq()) return;
    const intentData = (intentRes && intentRes.data && typeof intentRes.data === 'object') ? intentRes.data : intentRes;
    renderLatestIntentState(intentData || { has_latest_intent: false, latest_intent: null });
    return;
  }
  const fallbackIntent = await readStoredLatestIntentState();
  if (mySeq !== getLatestSeq()) return;
  renderLatestIntentState(fallbackIntent);
}
