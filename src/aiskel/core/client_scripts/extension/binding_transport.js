  function sendBindingRuntimeMessage(message, cb) {
    const done = typeof cb === 'function' ? cb : null;
    try {
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError || !res) {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
          return;
        }
        if (done) done({
          reachable: Boolean(res.reachable),
          connected: Boolean(res.connected),
          status: res.status || 0,
          data: res.data || {},
          error: res.error || '',
        });
      });
    } catch (_err) {
      if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
    }
  }
  function normalizeBindingPayloadArgs(payloadOrCb, maybeCb) {
    const hasPayload = typeof payloadOrCb !== 'function';
    const payload = hasPayload && payloadOrCb && typeof payloadOrCb === 'object' && !Array.isArray(payloadOrCb)
      ? payloadOrCb
      : {};
    const cb = hasPayload ? maybeCb : payloadOrCb;
    return { payload, cb: typeof cb === 'function' ? cb : null };
  }
  function assignOrganizeOptionsToPayload(target, source) {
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
  function registerBindingAsyncListener(messageType, handler) {
    if (typeof handler !== 'function') return;
    try {
      chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
        if (msg && msg.type === messageType) {
          let replied = false;
          const reply = (payload) => {
            if (replied) return;
            replied = true;
            try { sendResponse(payload); } catch (_e) {}
          };
          handler(msg, reply);
          return true;
        }
        return false;
      });
    } catch (_err) {}
  }
  const bindingTransport = {
    getLocalTabId: () => '',
    notifyState: () => {},
    getStatus: (cb, options) => {
      const msg = { type: 'AISKEL_GET_STATUS' };
      if (options && options.isInitial) {
        msg.client_boot = true;
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    bindTab: (cb, options) => {
      const autoBind = Boolean(options && options.autoBind);
      const msg = {
        type: 'AISKEL_BIND_TAB',
        tab_title: document.title || '',
        tab_url: window.location.href,
        auto_bind: autoBind,
      };
      if (options && typeof options.allowReorganize === 'boolean') {
        msg.allow_reorganize = options.allowReorganize;
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    unbindTab: (cb) => sendBindingRuntimeMessage({ type: 'AISKEL_UNBIND_TAB', explicit: true }, cb),
    getPrompt: (patternOrOpts, cb) => {
      const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
      const msg = {
        type: 'AISKEL_GET_PROMPT',
        pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'),
      };
      if (isObj) {
        assignOrganizeOptionsToPayload(msg, patternOrOpts);
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    getSummaryPrompt: (patternOrOpts, cb) => {
      const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
      const msg = {
        type: 'AISKEL_GET_SUMMARY_PROMPT',
        pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'),
      };
      if (isObj && patternOrOpts.two_stage !== undefined) {
        msg.two_stage = patternOrOpts.two_stage;
      }
      if (isObj) {
        assignOrganizeOptionsToPayload(msg, patternOrOpts);
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    getAutoOrganizePrompt: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      const normalized = assignOrganizeOptionsToPayload(Object.assign({}, payload), payload);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_AUTO_ORGANIZE_PROMPT', payload: normalized }, cb);
    },
    getAllowReorganize: (cb) => sendBindingRuntimeMessage({ type: 'AISKEL_GET_REORGANIZE_OPTION' }, cb),
    setAllowReorganize: (allowReorganize, cb) => {
      sendBindingRuntimeMessage({ type: 'AISKEL_SET_REORGANIZE_OPTION', allow_reorganize: allowReorganize }, cb);
    },
    setPatchHandoffMaxTabs: (maxTabs, cb) => {
      sendBindingRuntimeMessage({ type: 'AISKEL_SET_HANDOFF_MAX_TABS', patch_handoff_max_tabs: maxTabs }, cb);
    },
    getBloatTargets: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_BLOAT_TARGETS', payload }, cb);
    },
    getSplitPrompt: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      const normalized = assignOrganizeOptionsToPayload(Object.assign({}, payload), payload);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_SPLIT_PROMPT', payload: normalized }, cb);
    },
    getOrganizeTargets: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_ORGANIZE_TARGETS', payload }, cb);
    },
    getOrganizePrompt: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      const normalized = assignOrganizeOptionsToPayload(Object.assign({}, payload), payload);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_ORGANIZE_PROMPT', payload: normalized }, cb);
    },
    getConfigPrompt: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_CONFIG_PROMPT', payload }, cb);
    },
    runCommand: (command, cb) => {
      sendBindingRuntimeMessage({ type: 'AISKEL_RUN_COMMAND', payload: { command: String(command || '') } }, cb);
    },
    getExecutionStatus: (cb) => {
      const done = typeof cb === 'function' ? cb : null;
      try {
        chrome.runtime.sendMessage({ type: 'AISKEL_GET_EXECUTION_STATUS' }, (res) => {
          if (chrome.runtime.lastError || !res) {
            if (done) done({ reachable: false, connected: false, status: 0, execution: { running: false, commands: [] }, data: {}, error: '' });
            return;
          }
          if (done) done({
            reachable: Boolean(res.reachable),
            connected: Boolean(res.connected),
            status: res.status || 0,
            execution: res.execution || (res.data && res.data.execution) || { running: false, commands: [] },
            data: res.data || {},
            error: res.error || '',
          });
        });
      } catch (_err) {
        if (done) done({ reachable: false, connected: false, status: 0, execution: { running: false, commands: [] }, data: {}, error: '' });
      }
    },
    onUpdate: (handler) => {
      if (typeof handler !== 'function') return;
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.type === 'AISKEL_BINDING_UPDATED' && msg.binding) {
            const payload = Object.assign({}, msg.binding);
            if (msg.tab_id) {
              payload.current_tab_id = msg.tab_id;
              payload.is_current_tab_bound = Boolean(payload.bound && payload.tab_id === msg.tab_id);
            }
            handler({ reachable: true, connected: true, status: 200, data: payload, error: '' });
          }
        });
      } catch (_err) {}
    },
    onExecutionUpdate: (handler) => {
      if (typeof handler !== 'function') return;
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.type === 'AISKEL_EXECUTION_UPDATED' && msg.execution) {
            handler({
              reachable: true,
              connected: true,
              status: 200,
              execution: msg.execution,
              tab_id: msg.tab_id || '',
              error: '',
            });
          }
        });
      } catch (_err) {}
    },
    onInsertSummaryPrompt: (handler) => registerBindingAsyncListener('AISKEL_INSERT_SUMMARY_PROMPT', handler),
    onStartAutoOrganize: (handler) => registerBindingAsyncListener('AISKEL_START_AUTO_ORGANIZE', handler),
    onInsertAutoOrganizePrompt: (handler) => registerBindingAsyncListener('AISKEL_INSERT_AUTO_ORGANIZE_PROMPT', handler),
    onStartConfigInfer: (handler) => registerBindingAsyncListener('AISKEL_START_CONFIG_INFER', handler),
    onReverify: (handler) => registerBindingAsyncListener('AISKEL_REVERIFY_RESPONSE', handler),
  };
