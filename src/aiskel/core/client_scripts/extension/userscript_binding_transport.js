const BRIDGE_BASE_URL = __BRIDGE_BASE_URL__;
const BRIDGE_TOKEN = __BRIDGE_TOKEN__;
let userscriptTabBound = false;
let userscriptUnbindSent = false;

function getUserscriptTabId() {
  const KEY = 'aiskel_userscript_tab_id';
  try {
    let existing = window.sessionStorage.getItem(KEY);
    if (!existing) {
      existing = 'us-tab-' + (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2));
      window.sessionStorage.setItem(KEY, existing);
    }
    return existing;
  } catch (_e) {
    return 'us-tab-fallback';
  }
}

function normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb) {
  const hasPayload = typeof payloadOrCb !== 'function';
  const payload = hasPayload && payloadOrCb && typeof payloadOrCb === 'object' && !Array.isArray(payloadOrCb)
    ? payloadOrCb
    : {};
  const cb = hasPayload ? maybeCb : payloadOrCb;
  return { payload, cb: typeof cb === 'function' ? cb : null };
}

function assignOrganizeOptionsToUserscriptPayload(target, source) {
  if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return target;
  const rawOpts = source.organize_options !== undefined ? source.organize_options : source.organizeOptions;
  if (rawOpts && typeof rawOpts === 'object' && !Array.isArray(rawOpts)) {
    const cleanOpts = {};
    for (const [snake, camel] of [['allow_split', 'allowSplit'], ['allow_rename', 'allowRename'], ['allow_move', 'allowMove']]) {
      if (typeof rawOpts[snake] === 'boolean') {
        cleanOpts[snake] = rawOpts[snake];
      } else if (typeof rawOpts[camel] === 'boolean') {
        cleanOpts[snake] = rawOpts[camel];
      }
    }
    if (Object.keys(cleanOpts).length > 0) {
      target.organize_options = cleanOpts;
    }
  }
  for (const [snake, camel] of [['allow_split', 'allowSplit'], ['allow_rename', 'allowRename'], ['allow_move', 'allowMove'], ['allow_reorganize', 'allowReorganize']]) {
    if (target[snake] === undefined) {
      if (typeof source[snake] === 'boolean') {
        target[snake] = source[snake];
      } else if (typeof source[camel] === 'boolean') {
        target[snake] = source[camel];
      }
    }
    if (snake !== camel && camel in target) {
      delete target[camel];
    }
  }
  delete target.organizeOptions;
  return target;
}

function gmRequest(path, method, bodyObj, cb) {
  const done = typeof cb === 'function' ? cb : null;
  if (typeof GM_xmlhttpRequest !== 'function') {
    if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: 'GM_xmlhttpRequest unavailable' });
    return;
  }
  const headers = { 'Content-Type': 'application/json' };
  if (BRIDGE_TOKEN) headers['X-Aiskel-Token'] = BRIDGE_TOKEN;
  try {
    GM_xmlhttpRequest({
      method,
      url: BRIDGE_BASE_URL + path,
      headers,
      data: bodyObj ? JSON.stringify(bodyObj) : undefined,
      onload: (resp) => {
        let data = {};
        try {
          data = JSON.parse(resp.responseText || '{}');
        } catch (_e) {
          data = {};
        }
        const apiOk = resp.status >= 200 && resp.status < 300 && Boolean(data && data.ok === true);
        const tabId = getUserscriptTabId();
        data.current_tab_id = tabId;
        data.is_current_tab_bound = Boolean(apiOk && data.bound && data.tab_id === tabId);
        if (done) {
          done({
            reachable: true,
            connected: apiOk,
            status: resp.status,
            data,
            error: apiOk ? '' : String((data && data.message) || ('HTTP ' + resp.status)),
          });
        }
      },
      onerror: () => { if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' }); },
      ontimeout: () => { if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' }); },
      onabort: () => { if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' }); },
    });
  } catch (_e) {
    if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
  }
}

function handleUserscriptLeave(ev) {
  if (ev && ev.persisted) return;
  // 新規タブ引き継ぎのリダイレクト中は紐づけ維持のためunbindを送らない
  if (typeof readPendingUserscriptHandoffId === 'function' && readPendingUserscriptHandoffId()) return;
  if (!userscriptTabBound || userscriptUnbindSent) return;
  userscriptUnbindSent = true;
  gmRequest('/api/unbind', 'POST', { tab_id: getUserscriptTabId() }, () => {});
}

window.addEventListener('pagehide', handleUserscriptLeave);
window.addEventListener('beforeunload', handleUserscriptLeave);
window.addEventListener('pageshow', () => { userscriptUnbindSent = false; });

const userscriptSyncChannel = typeof BroadcastChannel === 'function'
  ? new BroadcastChannel('aiskel_userscript_binding_sync')
  : null;
let userscriptUpdateHandler = null;
if (userscriptSyncChannel) {
  userscriptSyncChannel.onmessage = (ev) => {
    const msg = ev && ev.data;
    if (!msg || typeof userscriptUpdateHandler !== 'function') return;
    const localTabId = getUserscriptTabId();
    const binding = msg.binding || {};
    const isCurrentBound = Boolean(binding.bound && binding.tab_id === localTabId);
    if (msg.type === 'explicit_unbind') {
      const isStillBound = Boolean(binding.bound);
      const payload = Object.assign({}, binding, {
        current_tab_id: localTabId,
        is_current_tab_bound: isCurrentBound,
        explicit_unbind: !isStillBound,
      });
      userscriptUpdateHandler({ reachable: true, connected: true, status: 200, data: payload, error: '' });
    } else if (msg.type === 'explicit_bind') {
      const payload = Object.assign({}, binding, {
        current_tab_id: localTabId,
        is_current_tab_bound: isCurrentBound,
        auto_bind_suppressed: false,
      });
      userscriptUpdateHandler({ reachable: true, connected: true, status: 200, data: payload, error: '' });
    } else if (msg.type === 'binding_updated') {
      const payload = Object.assign({}, binding, {
        current_tab_id: localTabId,
        is_current_tab_bound: isCurrentBound,
      });
      userscriptUpdateHandler({ reachable: true, connected: true, status: 200, data: payload, error: '' });
    }
  };
}

const bindingTransport = {
  getLocalTabId: getUserscriptTabId,
  notifyState: (st) => {
    userscriptTabBound = Boolean(st && st.isCurrentTabBound);
    if (userscriptTabBound) userscriptUnbindSent = false;
  },
  getStatus: (cb) => gmRequest('/api/binding', 'GET', null, cb),
  bindTab: (cb, options) => {
    const autoBind = Boolean(options && options.autoBind);
    const localTabId = getUserscriptTabId();
    const body = { tab_id: localTabId, tab_title: document.title || '', tab_url: window.location.href };
    if (autoBind) {
      body.only_if_unbound = true;
    }
    if (options && typeof options.allowReorganize === 'boolean') {
      body.allow_reorganize = options.allowReorganize;
    }
    gmRequest('/api/bind', 'POST', body, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data && res.data.bound) {
        const msgType = !autoBind ? 'explicit_bind' : (res.data.tab_id === localTabId ? 'binding_updated' : '');
        if (msgType) {
          try { userscriptSyncChannel.postMessage({ type: msgType, binding: res.data }); } catch (_e) {}
        }
      }
      cb(res);
    });
  },
  unbindTab: (cb) => {
    gmRequest('/api/unbind', 'POST', { tab_id: getUserscriptTabId() }, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data && !res.data.bound) {
        try { userscriptSyncChannel.postMessage({ type: 'explicit_unbind', binding: res.data }); } catch (_e) {}
      }
      cb(res);
    });
  },
  getAppMode: (cb, options) => {
    let path = '/api/mode';
    if (options && options.include_prompt) {
      path += '?include_prompt=true';
      if (typeof options.pattern === 'string' && options.pattern.trim()) {
        path += '&pattern=' + encodeURIComponent(options.pattern.trim());
      }
    }
    gmRequest(path, 'GET', null, cb);
  },
  setAppMode: (mode, cb, options) => {
    const body = { mode, include_prompt: options && options.include_prompt !== undefined ? Boolean(options.include_prompt) : true };
    if (options && typeof options.pattern === 'string' && options.pattern.trim()) body.pattern = options.pattern.trim();
    gmRequest('/api/mode', 'POST', body, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data) {
        try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data }); } catch (_e) {}
      }
      cb(res);
    });
  },
  cycleAppMode: (stepOrOpts, cb) => {
    const isObj = stepOrOpts && typeof stepOrOpts === 'object' && !Array.isArray(stepOrOpts);
    const callback = typeof stepOrOpts === 'function' ? stepOrOpts : cb;
    const body = { include_prompt: isObj && stepOrOpts.include_prompt !== undefined ? Boolean(stepOrOpts.include_prompt) : true };
    if (isObj && typeof stepOrOpts.step === 'number') body.step = stepOrOpts.step;
    else if (typeof stepOrOpts === 'number') body.step = stepOrOpts;
    if (isObj && typeof stepOrOpts.direction === 'string') body.direction = stepOrOpts.direction;
    gmRequest('/api/mode/cycle', 'POST', body, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data) {
        try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data }); } catch (_e) {}
      }
      if (callback) callback(res);
    });
  },
  getPrompt: (patternOrOpts, cb) => {
    const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
    let path = '/api/prompt?pattern=' + encodeURIComponent(isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'));
    if (isObj) {
      const rawMode = typeof patternOrOpts.mode === 'string' ? patternOrOpts.mode.trim() : (typeof patternOrOpts.app_mode === 'string' ? patternOrOpts.app_mode.trim() : '');
      if (rawMode) path += '&mode=' + encodeURIComponent(rawMode);
      const normalized = assignOrganizeOptionsToUserscriptPayload({}, patternOrOpts);
      const optsObj = normalized.organize_options && typeof normalized.organize_options === 'object' ? normalized.organize_options : null;
      for (const key of ['allow_reorganize', 'allow_split', 'allow_rename', 'allow_move']) {
        const val = typeof normalized[key] === 'boolean' ? normalized[key] : (optsObj && typeof optsObj[key] === 'boolean' ? optsObj[key] : undefined);
        if (typeof val === 'boolean') {
          path += '&' + key + '=' + encodeURIComponent(String(val));
        }
      }
    }
    gmRequest(path, 'GET', null, cb);
  },
  getSummaryPrompt: (patternOrOpts, cb) => {
    const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
    const body = { pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'), tab_id: getUserscriptTabId() };
    if (isObj && patternOrOpts.two_stage !== undefined) {
      body.two_stage = patternOrOpts.two_stage;
    }
    if (isObj) {
      const rawMode = typeof patternOrOpts.mode === 'string' ? patternOrOpts.mode.trim() : (typeof patternOrOpts.app_mode === 'string' ? patternOrOpts.app_mode.trim() : '');
      if (rawMode) body.mode = rawMode;
      assignOrganizeOptionsToUserscriptPayload(body, patternOrOpts);
    }
    gmRequest('/api/summary_prompt', 'POST', body, cb);
  },
  getModePrompt: (patternOrOpts, cb) => {
    const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
    const body = { pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'), tab_id: getUserscriptTabId() };
    if (isObj && patternOrOpts.two_stage !== undefined) body.two_stage = patternOrOpts.two_stage;
    if (isObj) {
      const rawMode = typeof patternOrOpts.mode === 'string' ? patternOrOpts.mode.trim() : (typeof patternOrOpts.app_mode === 'string' ? patternOrOpts.app_mode.trim() : '');
      if (rawMode) body.mode = rawMode;
      assignOrganizeOptionsToUserscriptPayload(body, patternOrOpts);
    }
    gmRequest('/api/mode/prompt', 'POST', body, cb);
  },
  getSlidePrompt: (patternOrOpts, cb) => {
    const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
    const callback = typeof patternOrOpts === 'function' ? patternOrOpts : cb;
    const body = assignOrganizeOptionsToUserscriptPayload({ mode: 'slide', tab_id: getUserscriptTabId() }, isObj ? patternOrOpts : {});
    gmRequest('/api/slide/prompt', 'POST', body, callback);
  },
  getAutoOrganizePrompt: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    const body = assignOrganizeOptionsToUserscriptPayload(Object.assign({}, payload, { tab_id: getUserscriptTabId() }), payload);
    gmRequest('/api/auto_organize/prompt', 'POST', body, cb);
  },
  getAllowReorganize: (cb) => gmRequest('/api/reorganize', 'GET', null, cb),
  setAllowReorganize: (allowReorganize, cb) => {
    gmRequest('/api/reorganize', 'POST', { allow_reorganize: allowReorganize, tab_id: getUserscriptTabId() }, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data) {
        try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data }); } catch (_e) {}
      }
      cb(res);
    });
  },
  setPatchHandoffMaxTabs: (maxTabs, cb) => {
    gmRequest('/api/handoff/max_tabs', 'POST', { patch_handoff_max_tabs: maxTabs, tab_id: getUserscriptTabId() }, (res) => {
      if (userscriptSyncChannel && res && res.connected && res.data) {
        try { userscriptSyncChannel.postMessage({ type: 'binding_updated', binding: res.data }); } catch (_e) {}
      }
      cb(res);
    });
  },
  getBloatTargets: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    gmRequest('/api/bloat/targets', 'POST', Object.assign({}, payload, { tab_id: getUserscriptTabId() }), cb);
  },
  getSplitPrompt: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    const body = assignOrganizeOptionsToUserscriptPayload(Object.assign({}, payload, { tab_id: getUserscriptTabId() }), payload);
    gmRequest('/api/split/prompt', 'POST', body, cb);
  },
  getOrganizeTargets: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    gmRequest('/api/organize/targets', 'POST', Object.assign({}, payload, { tab_id: getUserscriptTabId() }), cb);
  },
  getOrganizePrompt: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    const body = assignOrganizeOptionsToUserscriptPayload(Object.assign({}, payload, { tab_id: getUserscriptTabId() }), payload);
    gmRequest('/api/organize/prompt', 'POST', body, cb);
  },
  getConfigPrompt: (payloadOrCb, maybeCb) => {
    const { payload, cb } = normalizeUserscriptPayloadArgs(payloadOrCb, maybeCb);
    gmRequest('/api/config/prompt', 'POST', Object.assign({}, payload, { tab_id: getUserscriptTabId() }), cb);
  },
  runCommand: (command, cb) => gmRequest('/api/run_command', 'POST', { command: String(command || ''), tab_id: getUserscriptTabId() }, cb),
  onUpdate: (handler) => { userscriptUpdateHandler = handler; },
};
