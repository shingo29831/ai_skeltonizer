const USERSCRIPT_HANDOFF_KEY = 'aiskel_userscript_pending_handoff';
const USERSCRIPT_HANDOFF_TTL_MS = 120000;

function readPendingUserscriptHandoffId() {
  const rawHash = (window.location.hash || '').replace(/^#/, '');
  if (rawHash) {
    for (const part of rawHash.split('&')) {
      if (part.startsWith('aiskel_handoff=')) {
        let hid = part.slice('aiskel_handoff='.length);
        try { hid = decodeURIComponent(hid); } catch (_e) {}
        if (hid) {
          try {
            window.sessionStorage.setItem(USERSCRIPT_HANDOFF_KEY, JSON.stringify({ handoff_id: hid, created_at: Date.now() }));
          } catch (_e) {}
          return hid;
        }
      }
    }
  }
  try {
    const raw = window.sessionStorage.getItem(USERSCRIPT_HANDOFF_KEY);
    if (!raw) return '';
    const parsed = JSON.parse(raw);
    if (parsed && parsed.handoff_id && (Date.now() - Number(parsed.created_at || 0)) <= USERSCRIPT_HANDOFF_TTL_MS) {
      return String(parsed.handoff_id);
    }
    window.sessionStorage.removeItem(USERSCRIPT_HANDOFF_KEY);
  } catch (_e) {}
  return '';
}

function clearPendingUserscriptHandoffMarker() {
  try { window.sessionStorage.removeItem(USERSCRIPT_HANDOFF_KEY); } catch (_e) {}
  try {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (!rawHash) return;
    const kept = rawHash.split('&').filter((part) => part && !part.startsWith('aiskel_handoff='));
    const nextHash = kept.length ? '#' + kept.join('&') : '';
    window.history.replaceState(null, '', window.location.pathname + window.location.search + nextHash);
  } catch (_e) {}
}

function appendUserscriptHandoffHash(baseUrl, handoffId) {
  try {
    const u = new URL(baseUrl);
    const raw = (u.hash || '').replace(/^#/, '');
    const kept = raw ? raw.split('&').filter((p) => p && !p.startsWith('aiskel_handoff=')) : [];
    kept.push('aiskel_handoff=' + encodeURIComponent(handoffId));
    u.hash = kept.join('&');
    return u.toString();
  } catch (_e) {
    const sep = baseUrl.indexOf('#') === -1 ? '#' : '&';
    return baseUrl + sep + 'aiskel_handoff=' + encodeURIComponent(handoffId);
  }
}

function sendUserscriptHandoffRequest(apiPath, payload, onDone) {
  const safePayload = payload && typeof payload === 'object' && !Array.isArray(payload) ? payload : {};
  const body = assignOrganizeOptionsToUserscriptPayload(Object.assign({}, safePayload, { tab_id: getUserscriptTabId() }), safePayload);
  gmRequest(apiPath, 'POST', body, (res) => {
    const data = (res && res.data) || {};
    const ok = Boolean(res && res.connected && data.ok);
    const shouldOpenTab = Boolean(
      ok &&
      data.handoff_id &&
      (data.next_task_handoff || (!data.skipped && !data.stop_signal_detected && !(payload && payload.stop_handoff)))
    );
    if (shouldOpenTab) {
      const fallbackNewUrl = typeof buildSameAccountNewChatUrl === 'function'
        ? buildSameAccountNewChatUrl(window.location.href)
        : 'https://aistudio.google.com/prompts/new_chat';
      const baseNewUrl = data.new_chat_url || (payload && payload.new_chat_url) || fallbackNewUrl;
      const targetUrl = appendUserscriptHandoffHash(baseNewUrl, data.handoff_id);
      if (typeof GM_openInTab === 'function') {
        try {
          GM_openInTab(targetUrl, { active: true, insert: true });
        } catch (_e) {
          window.open(targetUrl, '_blank');
        }
      } else {
        window.open(targetUrl, '_blank');
      }
    }
    if (onDone) onDone(res);
  });
}

const handoffTransport = {
  createHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/handoff', payload, onDone),
  createSplitHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/split/handoff', payload, onDone),
  createOrganizeHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/organize/handoff', payload, onDone),
  createConfigHandoff: (payload, onDone) => sendUserscriptHandoffRequest('/api/config/handoff', payload, onDone),
  reportNoPatchTask: (payload, onDone) => sendUserscriptHandoffRequest('/api/tasks/no_patch', payload, onDone),
  resumeTasks: (payload, onDone) => sendUserscriptHandoffRequest('/api/tasks/resume', payload, onDone),
  claimHandoff: (cb) => {
    const handoffId = readPendingUserscriptHandoffId();
    if (!handoffId) {
      cb({ reachable: true, connected: true, data: { ok: true, found: false } });
      return;
    }
    gmRequest('/api/handoff/claim', 'POST', {
      handoff_id: handoffId,
      tab_id: getUserscriptTabId(),
      tab_title: document.title || '',
      tab_url: window.location.href,
    }, (res) => {
      if (res && res.connected && res.data && res.data.binding) {
        const tabId = getUserscriptTabId();
        const b = Object.assign({}, res.data.binding);
        b.current_tab_id = tabId;
        b.is_current_tab_bound = Boolean(b.bound && b.tab_id === tabId);
        res.data.binding = b;
        if (typeof userscriptSyncChannel !== 'undefined' && userscriptSyncChannel && b.bound) {
          try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data.binding }); } catch (_e) {}
        }
      }
      cb(res);
    });
  },
  ackHandoff: (handoffId, cb) => {
    clearPendingUserscriptHandoffMarker();
    gmRequest('/api/handoff/ack', 'POST', {
      handoff_id: handoffId || '',
      tab_id: getUserscriptTabId(),
    }, (res) => { if (cb) cb(res || {}); });
  },
  openPendingTaskHandoff: (_handoffInfo, onDone) => {
    gmRequest('/api/tasks/consume_open', 'POST', { tab_id: getUserscriptTabId() }, (res) => {
      const data = (res && res.data) || {};
      if (res && res.connected && data.ok && data.found && data.handoff_id) {
        const fallbackNewUrl = typeof buildSameAccountNewChatUrl === 'function'
          ? buildSameAccountNewChatUrl(window.location.href)
          : 'https://aistudio.google.com/prompts/new_chat';
        const baseNewUrl = data.new_chat_url || fallbackNewUrl;
        const targetUrl = appendUserscriptHandoffHash(baseNewUrl, data.handoff_id);
        if (typeof GM_openInTab === 'function') {
          try {
            GM_openInTab(targetUrl, { active: true, insert: true });
          } catch (_e) {
            window.open(targetUrl, '_blank');
          }
        } else {
          window.open(targetUrl, '_blank');
        }
      }
      if (onDone) onDone(res);
    });
  },
};
