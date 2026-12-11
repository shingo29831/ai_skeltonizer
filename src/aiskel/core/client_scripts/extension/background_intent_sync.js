const LATEST_INTENT_STORAGE_KEY = 'aiskel_latest_intent_state';
const MAX_BG_INTENT_REASON_CHARS = 8000;
const MAX_BG_INTENT_FILES = 200;
const MAX_BG_INTENT_TITLE_CHARS = 200;
const MAX_BG_INTENT_COMMIT_CHARS = 500;
const MAX_BG_INTENT_STATUS_CHARS = 120;

let bridgeLatestIntentState = {
  has_latest_intent: false,
  latest_intent: null,
  updated_at: 0,
};
let bridgeLatestIntentHydrated = false;
let lastBroadcastIntentSignature = '';
let lastAutoPopupIntentSignature = '';
let lastKnownBoundTabId = '';

function clampBgIntentText(value, maxChars) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (typeof maxChars === 'number' && maxChars > 3 && text.length > maxChars) {
    return text.slice(0, maxChars - 3).trimEnd() + '...';
  }
  return text;
}

function normalizeValidIntentTabId(rawTabId) {
  const num = parseChromeTabId(rawTabId);
  return num !== null ? formatTabId(num) : '';
}

function isSupportedAiTabUrl(urlStr) {
  return Boolean(
    typeof urlStr === 'string' &&
    (isAiStudioUrl(urlStr) || isGeminiUrl(urlStr))
  );
}

function normalizeBgIntentTimestamp(rawVal) {
  if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
    return rawVal < 1e12 ? Math.round(rawVal * 1000) : Math.trunc(rawVal);
  }
  if (typeof rawVal === 'string' && rawVal.trim()) {
    const trimmed = rawVal.trim();
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      const num = Number(trimmed);
      if (Number.isFinite(num) && num > 0) {
        return num < 1e12 ? Math.round(num * 1000) : Math.trunc(num);
      }
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.trunc(parsed);
    }
  }
  return 0;
}

function normalizeBgIntentTargetFiles(rawFiles) {
  const list = Array.isArray(rawFiles) ? rawFiles : [];
  const seen = new Set();
  const out = [];
  for (let i = 0; i < list.length && out.length < MAX_BG_INTENT_FILES; i += 1) {
    const item = list[i];
    let text = '';
    if (typeof item === 'string') {
      text = item.trim();
    } else if (item && typeof item === 'object') {
      const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
      const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
      if (fromPath && toPath) {
        text = fromPath + ' -> ' + toPath;
      } else {
        const p = String(item.path || item.file || item.rel_path || '').trim();
        if (p) {
          const act = String(item.action || '').trim().toLowerCase();
          if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !/\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(p)) {
            text = p + ' (削除)';
          } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !/\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(p)) {
            text = p + ' (新規)';
          } else {
            text = p;
          }
        }
      }
    }
    const bounded = clampBgIntentText(text, 500);
    if (!bounded || seen.has(bounded)) continue;
    seen.add(bounded);
    out.push(bounded);
  }
  return out;
}

function normalizeLatestIntentSummary(rawIntent, fallbackMeta) {
  if (!rawIntent || typeof rawIntent !== 'object' || Array.isArray(rawIntent)) {
    return null;
  }
  const fb = fallbackMeta && typeof fallbackMeta === 'object' ? fallbackMeta : {};
  const reasonText = clampBgIntentText(
    rawIntent.reason_text !== undefined
      ? rawIntent.reason_text
      : (rawIntent.reasonText !== undefined ? rawIntent.reasonText : rawIntent.reason),
    MAX_BG_INTENT_REASON_CHARS
  );
  const targetFiles = normalizeBgIntentTargetFiles(
    Array.isArray(rawIntent.target_files)
      ? rawIntent.target_files
      : (Array.isArray(rawIntent.targetFiles) ? rawIntent.targetFiles : rawIntent.files)
  );
  const commitMessage = clampBgIntentText(
    rawIntent.commit_message !== undefined ? rawIntent.commit_message : rawIntent.commitMessage,
    MAX_BG_INTENT_COMMIT_CHARS
  );
  if (!reasonText && targetFiles.length === 0 && !commitMessage) {
    return null;
  }
  const title = clampBgIntentText(rawIntent.title || fb.title || 'AIの実行内容', MAX_BG_INTENT_TITLE_CHARS) || 'AIの実行内容';
  const statusLabel = clampBgIntentText(
    rawIntent.status_label !== undefined
      ? rawIntent.status_label
      : (rawIntent.statusLabel !== undefined ? rawIntent.statusLabel : (fb.status_label || '')),
    MAX_BG_INTENT_STATUS_CHARS
  );
  const updatedAt = normalizeBgIntentTimestamp(
    rawIntent.updated_at !== undefined ? rawIntent.updated_at : rawIntent.updatedAt
  ) || normalizeBgIntentTimestamp(fb.updated_at) || Date.now();
  const tabId = clampBgIntentText(
    rawIntent.tab_id !== undefined ? rawIntent.tab_id : (rawIntent.tabId !== undefined ? rawIntent.tabId : fb.tab_id),
    120
  );
  const source = clampBgIntentText(rawIntent.source || fb.source || '', 120);
  const normalized = {
    title,
    reason_text: reasonText,
    target_files: targetFiles,
    commit_message: commitMessage,
    status_label: statusLabel,
    updated_at: updatedAt,
  };
  if (tabId) normalized.tab_id = tabId;
  if (source) normalized.source = source;
  return normalized;
}

function cloneIntentSummary(intent) {
  const norm = normalizeLatestIntentSummary(intent);
  if (!norm) return null;
  return Object.assign({}, norm, { target_files: norm.target_files.slice() });
}

function getLatestIntentState() {
  const copied = cloneIntentSummary(bridgeLatestIntentState && bridgeLatestIntentState.latest_intent);
  return {
    has_latest_intent: Boolean(copied),
    latest_intent: copied,
    updated_at: (bridgeLatestIntentState && bridgeLatestIntentState.updated_at) || 0,
  };
}

function applyLatestIntentFieldsToData(data) {
  const copy = Object.assign({}, data || {});
  const hasExplicit = Object.prototype.hasOwnProperty.call(copy, 'has_latest_intent')
    || Object.prototype.hasOwnProperty.call(copy, 'latest_intent');
  if (hasExplicit) {
    const norm = normalizeLatestIntentSummary(copy.latest_intent);
    copy.has_latest_intent = Boolean(copy.has_latest_intent && norm);
    copy.latest_intent = norm;
    return copy;
  }
  const current = getLatestIntentState();
  copy.has_latest_intent = current.has_latest_intent;
  copy.latest_intent = current.latest_intent;
  return copy;
}

function buildIntentFullKey(intent) {
  if (!intent) return 'none';
  return JSON.stringify({
    t: intent.title || '',
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    s: intent.status_label || '',
    u: intent.updated_at || 0,
    tid: intent.tab_id || '',
  });
}

function buildIntentAutoOpenKey(intent, requiresApproval) {
  if (!intent) return '';
  return JSON.stringify({
    r: intent.reason_text || '',
    f: Array.isArray(intent.target_files) ? intent.target_files : [],
    c: intent.commit_message || '',
    u: intent.updated_at || 0,
    a: Boolean(requiresApproval),
  });
}

function readStoredLatestIntentState() {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
        return;
      }
      chrome.storage.local.get([LATEST_INTENT_STORAGE_KEY], (items) => {
        if (chrome.runtime && chrome.runtime.lastError) {
          resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
          return;
        }
        const saved = items && items[LATEST_INTENT_STORAGE_KEY];
        const norm = saved && typeof saved === 'object' && saved.has_latest_intent !== false
          ? normalizeLatestIntentSummary(saved.latest_intent || saved)
          : null;
        const state = {
          has_latest_intent: Boolean(norm),
          latest_intent: norm,
          updated_at: (saved && typeof saved.updated_at === 'number' ? saved.updated_at : 0) || (norm ? norm.updated_at : 0),
        };
        if (!bridgeLatestIntentHydrated && !bridgeLatestIntentState.has_latest_intent && state.has_latest_intent) {
          bridgeLatestIntentState = state;
        }
        bridgeLatestIntentHydrated = true;
        resolve(state);
      });
    } catch (_err) {
      resolve({ has_latest_intent: false, latest_intent: null, updated_at: 0 });
    }
  });
}

function writeStoredLatestIntentState(state) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) {
        resolve(false);
        return;
      }
      const norm = state && state.has_latest_intent ? cloneIntentSummary(state.latest_intent) : null;
      const payload = {};
      payload[LATEST_INTENT_STORAGE_KEY] = {
        has_latest_intent: Boolean(norm),
        latest_intent: norm,
        updated_at: (state && state.updated_at) || Date.now(),
      };
      chrome.storage.local.set(payload, () => {
        resolve(!(chrome.runtime && chrome.runtime.lastError));
      });
    } catch (_err) {
      resolve(false);
    }
  });
}

function sendRuntimeMessageSafe(msgPayload) {
  try {
    if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
      const maybePromise = chrome.runtime.sendMessage(msgPayload, () => {
        if (typeof chrome !== 'undefined' && chrome.runtime) {
          void chrome.runtime.lastError;
        }
      });
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
      return;
    }
    if (typeof browser !== 'undefined' && browser.runtime && typeof browser.runtime.sendMessage === 'function') {
      Promise.resolve(browser.runtime.sendMessage(msgPayload)).catch(() => {});
    }
  } catch (_e) {}
}

function sendMessageToTabSafe(numericTabId, message) {
  return new Promise((resolve) => {
    if (typeof numericTabId !== 'number' || !Number.isInteger(numericTabId) || numericTabId < 0) {
      resolve({ ok: false, error: '有効なタブIDを指定してください' });
      return;
    }
    const formatTabSendError = (rawErr) => {
      const detail = String(rawErr || '対象タブへ送信できませんでした');
      return '対象タブへ送信できませんでした。ページを再読み込みしてからお試しください (' + detail + ')';
    };
    const dispatchToTab = () => {
      let settled = false;
      const finish = (res) => {
        if (settled) return;
        settled = true;
        resolve(res);
      };
      try {
        const hasChromeTabs = typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function';
        const hasBrowserTabs = typeof browser !== 'undefined' && browser.tabs && typeof browser.tabs.sendMessage === 'function';
        if (!hasChromeTabs && hasBrowserTabs) {
          Promise.resolve(browser.tabs.sendMessage(numericTabId, message))
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
          return;
        }
        if (!hasChromeTabs) {
          finish({ ok: false, error: 'tabs.sendMessage API が利用できません' });
          return;
        }
        const maybePromise = chrome.tabs.sendMessage(numericTabId, message, (resp) => {
          const lastErr = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.lastError : null;
          if (lastErr) {
            finish({ ok: false, unreachable_tab: true, error: formatTabSendError(lastErr.message) });
            return;
          }
          if (resp && typeof resp === 'object') {
            finish(Object.assign({ ok: resp.ok !== false }, resp));
            return;
          }
          finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise
            .then((resp) => {
              if (resp && typeof resp === 'object') {
                finish(Object.assign({ ok: resp.ok !== false }, resp));
                return;
              }
              finish({ ok: false, error: '対象タブのコンテンツスクリプトから応答がありませんでした' });
            })
            .catch((err) => {
              finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
            });
        }
      } catch (err) {
        finish({ ok: false, unreachable_tab: true, error: formatTabSendError(err && err.message ? err.message : err) });
      }
    };
    if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.get === 'function') {
      getTabStatusSafe(numericTabId)
        .then((tab) => {
          if (!tab) {
            resolve({ ok: false, tab_missing: true, error: '対象タブが見つかりません（閉じられた可能性があります）' });
            return;
          }
          dispatchToTab();
        })
        .catch(() => dispatchToTab());
      return;
    }
    dispatchToTab();
  });
}

function queryAiTabsSafe(extraQuery) {
  return new Promise((resolve) => {
    try {
      if (typeof chrome === 'undefined' || !chrome.tabs || typeof chrome.tabs.query !== 'function') {
        resolve([]);
        return;
      }
      const queryInfo = Object.assign({ url: AISTUDIO_TAB_PATTERNS }, extraQuery || {});
      chrome.tabs.query(queryInfo, (tabs) => {
        if ((chrome.runtime && chrome.runtime.lastError) || !Array.isArray(tabs)) {
          resolve([]);
          return;
        }
        resolve(tabs.filter((t) => t && t.id != null));
      });
    } catch (_e) {
      resolve([]);
    }
  });
}

async function resolveIntentTargetTab(explicitTabId, intentObj) {
  const hasExplicit = explicitTabId !== undefined && explicitTabId !== null && String(explicitTabId).trim() !== '';
  const hasTabsGet = typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.get === 'function';
  if (hasExplicit) {
    const numericId = parseChromeTabId(explicitTabId);
    if (numericId === null) {
      return { ok: false, numericTabId: null, tabId: '', error: '対象タブIDが不正です' };
    }
    if (hasTabsGet) {
      const tab = await getTabStatusSafe(numericId);
      if (!tab) {
        return { ok: false, numericTabId: null, tabId: formatTabId(numericId), error: '指定されたタブが見つかりません（閉じられた可能性があります）' };
      }
    }
    return { ok: true, numericTabId: numericId, tabId: formatTabId(numericId) };
  }

  const checkLiveAiTab = async (candId) => {
    const num = parseChromeTabId(candId);
    if (num === null) return null;
    if (hasTabsGet) {
      const tab = await getTabStatusSafe(num);
      if (!tab) return null;
      const tabUrl = tab.url || tab.pendingUrl || '';
      if (tabUrl && !isSupportedAiTabUrl(tabUrl)) {
        return null;
      }
    }
    return { ok: true, numericTabId: num, tabId: formatTabId(num) };
  };

  if (lastKnownBoundTabId) {
    const boundTarget = await checkLiveAiTab(lastKnownBoundTabId);
    if (boundTarget) return boundTarget;
  }

  try {
    const bindRes = await bridgeRequest('/api/binding', 'GET');
    if (bindRes && bindRes.connected && bindRes.data && bindRes.data.bound && bindRes.data.tab_id) {
      const validBound = normalizeValidIntentTabId(bindRes.data.tab_id);
      if (validBound) {
        lastKnownBoundTabId = validBound;
        const liveBound = await checkLiveAiTab(validBound);
        if (liveBound) return liveBound;
      }
    }
  } catch (_e) {}

  if (intentObj && typeof intentObj.tab_id === 'string' && intentObj.tab_id.trim()) {
    const intentTarget = await checkLiveAiTab(intentObj.tab_id.trim());
    if (intentTarget) return intentTarget;
  }

  const aiTabs = await queryAiTabsSafe();
  if (aiTabs.length > 0) {
    const activeTab = aiTabs.find((t) => Boolean(t.active)) || aiTabs[0];
    return { ok: true, numericTabId: activeTab.id, tabId: formatTabId(activeTab.id) };
  }
  return { ok: false, numericTabId: null, tabId: '', error: '表示対象の Google AI Studio / Gemini タブが見つかりません' };
}

function broadcastIntentUpdated(state, options) {
  const current = state ? {
    has_latest_intent: Boolean(state.has_latest_intent && state.latest_intent),
    latest_intent: state.has_latest_intent && state.latest_intent ? cloneIntentSummary(state.latest_intent) : null,
    updated_at: state.updated_at || Date.now(),
  } : getLatestIntentState();
  const opts = options && typeof options === 'object' ? options : {};
  const targetTabId = normalizeValidIntentTabId(opts.targetTabId);
  const basePayload = {
    type: 'AISKEL_INTENT_UPDATED',
    has_latest_intent: current.has_latest_intent,
    latest_intent: current.latest_intent,
    intent_summary: current.latest_intent,
    is_new_intent: Boolean(opts.isNewIntent),
    requires_approval: Boolean(opts.requiresApproval),
    open_popup: false,
    updated_at: current.updated_at,
  };
  sendRuntimeMessageSafe(basePayload);
  queryAiTabsSafe().then((tabs) => {
    const hasMatchingTarget = Boolean(targetTabId && tabs.some((t) => formatTabId(t.id) === targetTabId));
    for (const tab of tabs) {
      const tabIdStr = formatTabId(tab.id);
      const shouldOpenTab = Boolean(
        opts.autoOpen &&
        current.has_latest_intent &&
        (hasMatchingTarget ? tabIdStr === targetTabId : Boolean(tab.active))
      );
      try {
        const tabMsg = Object.assign({}, basePayload, {
          tab_id: tabIdStr,
          open_popup: shouldOpenTab,
        });
        if (typeof chrome !== 'undefined' && chrome.tabs && typeof chrome.tabs.sendMessage === 'function') {
          const maybePromise = chrome.tabs.sendMessage(tab.id, tabMsg, () => {
            if (typeof chrome !== 'undefined' && chrome.runtime) {
              void chrome.runtime.lastError;
            }
          });
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        }
      } catch (_e) {}
    }
  }).catch(() => {});
}

function extractIntentPayloadFromBridgeData(data, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!data || typeof data !== 'object') {
    return { hasField: false, intent: null, requiresApproval: false, sourceTabId: '' };
  }
  if (data.bound === true && typeof data.tab_id === 'string' && data.tab_id.trim()) {
    const validBound = normalizeValidIntentTabId(data.tab_id);
    if (validBound) {
      lastKnownBoundTabId = validBound;
    }
  } else if (data.bound === false) {
    lastKnownBoundTabId = '';
  }
  const pendingApproval = data.pending_approval && typeof data.pending_approval === 'object'
    ? data.pending_approval
    : null;
  const requiresApproval = Boolean(
    opts.status === 202 ||
    data.requires_approval === true ||
    pendingApproval
  );
  const approvalIntent = pendingApproval && pendingApproval.intent_summary && typeof pendingApproval.intent_summary === 'object'
    ? pendingApproval.intent_summary
    : null;
  const directIntentSummary = data.intent_summary && typeof data.intent_summary === 'object'
    ? data.intent_summary
    : null;
  const bindingIntent = data.binding && typeof data.binding === 'object' && data.binding.latest_intent && typeof data.binding.latest_intent === 'object'
    ? data.binding.latest_intent
    : null;
  const hasLatestField = Object.prototype.hasOwnProperty.call(data, 'has_latest_intent')
    || Object.prototype.hasOwnProperty.call(data, 'latest_intent');
  const rawCandidate = approvalIntent || directIntentSummary || (hasLatestField ? data.latest_intent : null) || bindingIntent;
  if (!hasLatestField && !approvalIntent && !directIntentSummary && !bindingIntent) {
    return { hasField: false, intent: null, requiresApproval, sourceTabId: '' };
  }
  const fallbackTabId = [
    opts.tabId,
    pendingApproval && pendingApproval.tab_id,
    data.tab_id,
    lastKnownBoundTabId,
  ].map(normalizeValidIntentTabId).find(Boolean) || '';
  const normalized = normalizeLatestIntentSummary(rawCandidate, {
    status_label: requiresApproval ? '承認待ち' : '',
    tab_id: fallbackTabId,
  });
  if (normalized && requiresApproval && !normalized.status_label) {
    normalized.status_label = '承認待ち';
  }
  const resolvedSourceTabId = normalizeValidIntentTabId(normalized && normalized.tab_id) || fallbackTabId;
  return {
    hasField: true,
    intent: normalized,
    requiresApproval,
    sourceTabId: resolvedSourceTabId,
  };
}

async function syncLatestIntentFromBridgeData(reachable, data, options) {
  const opts = options && typeof options === 'object' ? options : {};
  if (!reachable || !data) {
    if (!bridgeLatestIntentHydrated) {
      await readStoredLatestIntentState();
    }
    return getLatestIntentState();
  }
  const extracted = extractIntentPayloadFromBridgeData(data, opts);
  if (!extracted.hasField) {
    if (!bridgeLatestIntentHydrated) {
      await readStoredLatestIntentState();
    }
    return getLatestIntentState();
  }
  const nextIntent = extracted.intent;
  const nextState = {
    has_latest_intent: Boolean(nextIntent),
    latest_intent: nextIntent,
    updated_at: nextIntent ? nextIntent.updated_at : Date.now(),
  };
  const nextFullKey = buildIntentFullKey(nextIntent);
  const nextAutoOpenKey = buildIntentAutoOpenKey(nextIntent, extracted.requiresApproval);
  const changed = nextFullKey !== lastBroadcastIntentSignature;

  // await前にメモリ状態と重複抑止キーを更新し、並行ポーリングやストレージ読込による上書きを防止
  bridgeLatestIntentState = nextState;
  bridgeLatestIntentHydrated = true;

  if (opts.isStartupSync) {
    lastBroadcastIntentSignature = nextFullKey;
    if (nextAutoOpenKey) {
      lastAutoPopupIntentSignature = nextAutoOpenKey;
    }
    await writeStoredLatestIntentState(nextState);
    return getLatestIntentState();
  }

  let shouldAutoOpen = false;
  if (nextIntent && !opts.skipAutoOpen && nextAutoOpenKey && nextAutoOpenKey !== lastAutoPopupIntentSignature) {
    if (extracted.requiresApproval || opts.autoOpenOnNew) {
      shouldAutoOpen = true;
      lastAutoPopupIntentSignature = nextAutoOpenKey;
    }
  }
  if (changed || shouldAutoOpen) {
    lastBroadcastIntentSignature = nextFullKey;
  }

  await writeStoredLatestIntentState(nextState);

  if (changed || shouldAutoOpen) {
    broadcastIntentUpdated(nextState, {
      isNewIntent: Boolean(nextIntent && changed),
      requiresApproval: extracted.requiresApproval,
      autoOpen: shouldAutoOpen,
      targetTabId: extracted.sourceTabId || lastKnownBoundTabId || '',
    });
  }
  return getLatestIntentState();
}

async function fetchLatestIntentFromBridge(options) {
  const opts = options && typeof options === 'object' ? options : {};
  let res = await bridgeRequest('/api/intent', 'GET');
  if (res && res.reachable && res.status === 404) {
    res = await bridgeRequest('/api/binding', 'GET');
  }
  if (res && res.reachable && res.connected && res.data) {
    const state = await syncLatestIntentFromBridgeData(true, res.data, {
      skipAutoOpen: opts.skipAutoOpen !== false,
    });
    return { res, state };
  }
  const stored = await readStoredLatestIntentState();
  return { res, state: stored };
}
