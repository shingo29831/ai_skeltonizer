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
    openOptionsPage: (cb) => {
      const done = typeof cb === 'function' ? cb : null;
      try {
        chrome.runtime.sendMessage({ type: 'AISKEL_OPEN_OPTIONS_PAGE' }, (res) => {
          const lastErr = typeof chrome !== 'undefined' && chrome.runtime ? chrome.runtime.lastError : null;
          if (lastErr || !res || !res.ok) {
            const errMsg = (lastErr && lastErr.message)
              || (res && res.error)
              || '拡張機能バックグラウンドと通信できませんでした';
            if (done) done({ ok: false, error: errMsg });
            return;
          }
          if (done) done({ ok: true, error: '' });
        });
      } catch (err) {
        if (done) done({ ok: false, error: err && err.message ? String(err.message) : '拡張機能バックグラウンドと通信できませんでした' });
      }
    },
    getAppMode: (cb, options) => {
      const msg = { type: 'AISKEL_GET_APP_MODE' };
      if (options && typeof options === 'object') {
        if (options.include_prompt !== undefined) msg.include_prompt = Boolean(options.include_prompt);
        if (typeof options.pattern === 'string' && options.pattern.trim()) msg.pattern = options.pattern.trim();
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    setAppMode: (mode, cb, options) => {
      const msg = { type: 'AISKEL_SET_APP_MODE', mode };
      if (options && typeof options === 'object') {
        if (options.include_prompt !== undefined) msg.include_prompt = Boolean(options.include_prompt);
        if (typeof options.pattern === 'string' && options.pattern.trim()) msg.pattern = options.pattern.trim();
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    cycleAppMode: (stepOrOpts, cb) => {
      const isObj = stepOrOpts && typeof stepOrOpts === 'object' && !Array.isArray(stepOrOpts);
      const callback = typeof stepOrOpts === 'function' ? stepOrOpts : cb;
      const msg = { type: 'AISKEL_CYCLE_APP_MODE' };
      if (isObj) {
        if (typeof stepOrOpts.step === 'number') msg.step = stepOrOpts.step;
        if (typeof stepOrOpts.direction === 'string') msg.direction = stepOrOpts.direction;
        if (stepOrOpts.include_prompt !== undefined) msg.include_prompt = Boolean(stepOrOpts.include_prompt);
      } else if (typeof stepOrOpts === 'number') {
        msg.step = stepOrOpts;
      }
      sendBindingRuntimeMessage(msg, callback);
    },
    getPrompt: (patternOrOpts, cb) => {
      const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
      const msg = {
        type: 'AISKEL_GET_PROMPT',
        pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'),
      };
      if (isObj) {
        if (typeof patternOrOpts.mode === 'string' && patternOrOpts.mode.trim()) {
          msg.mode = patternOrOpts.mode.trim();
        } else if (typeof patternOrOpts.app_mode === 'string' && patternOrOpts.app_mode.trim()) {
          msg.mode = patternOrOpts.app_mode.trim();
        }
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
        if (typeof patternOrOpts.mode === 'string' && patternOrOpts.mode.trim()) {
          msg.mode = patternOrOpts.mode.trim();
        } else if (typeof patternOrOpts.app_mode === 'string' && patternOrOpts.app_mode.trim()) {
          msg.mode = patternOrOpts.app_mode.trim();
        }
        assignOrganizeOptionsToPayload(msg, patternOrOpts);
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    getModePrompt: (patternOrOpts, cb) => {
      const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
      const msg = {
        type: 'AISKEL_GET_MODE_PROMPT',
        pattern: isObj ? (patternOrOpts.pattern || 'default') : (patternOrOpts || 'default'),
      };
      if (isObj) {
        if (patternOrOpts.two_stage !== undefined) msg.two_stage = patternOrOpts.two_stage;
        if (typeof patternOrOpts.mode === 'string' && patternOrOpts.mode.trim()) {
          msg.mode = patternOrOpts.mode.trim();
        } else if (typeof patternOrOpts.app_mode === 'string' && patternOrOpts.app_mode.trim()) {
          msg.mode = patternOrOpts.app_mode.trim();
        }
        assignOrganizeOptionsToPayload(msg, patternOrOpts);
      }
      sendBindingRuntimeMessage(msg, cb);
    },
    getSlidePrompt: (patternOrOpts, cb) => {
      const isObj = patternOrOpts && typeof patternOrOpts === 'object' && !Array.isArray(patternOrOpts);
      const callback = typeof patternOrOpts === 'function' ? patternOrOpts : cb;
      const msg = { type: 'AISKEL_GET_SLIDE_PROMPT', mode: 'slide' };
      if (isObj) {
        assignOrganizeOptionsToPayload(msg, patternOrOpts);
      }
      sendBindingRuntimeMessage(msg, callback);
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
    getOrganizeFiles: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      const normalized = assignOrganizeOptionsToPayload(Object.assign({}, payload), payload);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_ORGANIZE_FILES', payload: normalized }, cb);
    },
    getOrganizeFilePrompt: (payloadOrCb, maybeCb) => {
      const { payload, cb } = normalizeBindingPayloadArgs(payloadOrCb, maybeCb);
      const normalized = assignOrganizeOptionsToPayload(Object.assign({}, payload), payload);
      sendBindingRuntimeMessage({ type: 'AISKEL_GET_ORGANIZE_FILE_PROMPT', payload: normalized }, cb);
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
    onModeUpdate: (handler) => {
      if (typeof handler !== 'function') return;
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.type === 'AISKEL_MODE_UPDATED') {
            const modePayload = (msg.mode_status && typeof msg.mode_status === 'object') ? msg.mode_status : msg;
            const modeVal = modePayload.current_mode || modePayload.mode || '';
            if (modeVal) {
              handler({
                reachable: msg.connected !== false,
                connected: msg.connected !== false,
                status: 200,
                mode: modeVal,
                data: Object.assign({}, modePayload, { current_mode: modeVal, mode: modeVal }),
                error: '',
              });
            }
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
    getLatestIntent: (cb, options) => {
      const opts = options && typeof options === 'object' ? options : {};
      sendBindingRuntimeMessage({
        type: 'AISKEL_GET_LATEST_INTENT',
        refresh: opts.refresh !== false,
      }, cb);
    },
    onIntentUpdate: (handler) => {
      if (typeof handler !== 'function') return;
      try {
        chrome.runtime.onMessage.addListener((msg) => {
          if (msg && msg.type === 'AISKEL_INTENT_UPDATED') {
            const summary = msg.latest_intent || msg.intent_summary || null;
            handler({
              reachable: msg.reachable !== false,
              connected: msg.connected !== false,
              has_latest_intent: Boolean(msg.has_latest_intent && summary),
              latest_intent: summary,
              is_new_intent: Boolean(msg.is_new_intent),
              requires_approval: Boolean(msg.requires_approval),
              open_popup: Boolean(msg.open_popup),
              tab_id: msg.tab_id || '',
            });
          }
        });
      } catch (_err) {}
    },
    onShowIntentPopup: (handler) => registerBindingAsyncListener('AISKEL_SHOW_INTENT_POPUP', handler),
    onToggleIntentPopup: (handler) => registerBindingAsyncListener('AISKEL_TOGGLE_INTENT_POPUP', handler),
    onHideIntentPopup: (handler) => registerBindingAsyncListener('AISKEL_HIDE_INTENT_POPUP', handler),
    onInsertSummaryPrompt: (handler) => registerBindingAsyncListener('AISKEL_INSERT_SUMMARY_PROMPT', handler),
    onStartAutoOrganize: (handler) => registerBindingAsyncListener('AISKEL_START_AUTO_ORGANIZE', handler),
    onInsertAutoOrganizePrompt: (handler) => registerBindingAsyncListener('AISKEL_INSERT_AUTO_ORGANIZE_PROMPT', handler),
    onStartConfigInfer: (handler) => registerBindingAsyncListener('AISKEL_START_CONFIG_INFER', handler),
    onReverify: (handler) => registerBindingAsyncListener('AISKEL_REVERIFY_RESPONSE', handler),
  };

  function resolveBridgePasteInputElement() {
    let fallbackEditable = null;
    const directFinders = [
      typeof findAutoRunPromptInputElement === 'function' ? findAutoRunPromptInputElement : null,
      typeof findPromptInputElement === 'function' ? findPromptInputElement : null,
      typeof findPromptInput === 'function' ? findPromptInput : null,
    ];
    for (const finder of directFinders) {
      if (!finder) continue;
      try {
        const found = finder();
        const resolved = typeof resolvePromptEditableTarget === 'function'
          ? resolvePromptEditableTarget(found)
          : found;
        if (!resolved || !resolved.isConnected) continue;
        if (typeof isElementVisible !== 'function' || isElementVisible(resolved)) {
          return resolved;
        }
        // 非フォーカス・バックグラウンドタブ時のレイアウト未計算に備え接続済み要素を保持
        if (!fallbackEditable) {
          fallbackEditable = resolved;
        }
      } catch (_e) {}
    }
    const excludedSelector = 'ms-chat-turn, model-response, user-query, ms-system-instructions, [data-aiskel-ui="true"]';
    const selectors = [
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      'textarea[aria-label*="prompt" i]:not([disabled]):not([readonly])',
      'textarea[placeholder*="prompt" i]:not([disabled]):not([readonly])',
      'textarea:not([disabled]):not([readonly])',
      '[contenteditable]:not([contenteditable="false"])[role="textbox"]:not(.ql-clipboard)',
    ];
    for (const sel of selectors) {
      try {
        const nodes = document.querySelectorAll(sel);
        for (const node of nodes) {
          if (!node || !node.isConnected) continue;
          if (node.closest && (node.closest('.ql-clipboard') || node.closest(excludedSelector))) continue;
          if (node.disabled || node.readOnly) continue;
          if (node.getAttribute && (node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) continue;
          const resolved = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(node)
            : node;
          if (!resolved || !resolved.isConnected) continue;
          if (typeof isElementVisible !== 'function' || isElementVisible(resolved)) {
            return resolved;
          }
          if (!fallbackEditable) {
            fallbackEditable = resolved;
          }
        }
      } catch (_e) {}
    }
    return fallbackEditable;
  }

  registerBindingAsyncListener('AISKEL_BRIDGE_PASTE', (msg, reply) => {
    const paste = msg && msg.paste && typeof msg.paste === 'object' ? msg.paste : msg;
    const text = paste && typeof paste.text === 'string' ? paste.text : '';
    if (!text) {
      reply({ ok: false, pasted: false, error: '貼り付けテキストが空です' });
      return;
    }
    const maxAttempts = 6;
    let attempt = 0;
    const tryPaste = () => {
      attempt += 1;
      const inputEl = resolveBridgePasteInputElement();
      const pasteFn = typeof pastePromptValue === 'function'
        ? pastePromptValue
        : (typeof pasteTextIntoPromptInput === 'function' ? pasteTextIntoPromptInput : null);
      if (inputEl && pasteFn) {
        // ブリッジ経由の貼り付けは既存autorunと競合しないようDOM反映のみ行い自動送信しない
        const pasted = Boolean(pasteFn(inputEl, text));
        if (pasted) {
          if (typeof pasteEventSeq === 'number') {
            pasteEventSeq += 1;
          }
          reply({ ok: true, pasted: true, paste_id: String((paste && paste.paste_id) || '') });
          return;
        }
      }
      if (attempt < maxAttempts) {
        window.setTimeout(tryPaste, 200);
        return;
      }
      reply({ ok: false, pasted: false, error: 'プロンプト入力欄が見つかりませんでした' });
    };
    tryPaste();
  });
