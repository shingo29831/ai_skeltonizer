(function (globalScope) {
  'use strict';

  const ns = globalScope.__AISKEL_CONTENT__ || (globalScope.__AISKEL_CONTENT__ = {});

  function readExtensionHandoffIdFromHash() {
    const rawHash = (window.location.hash || '').replace(/^#/, '');
    if (!rawHash) return '';
    for (const part of rawHash.split('&')) {
      if (part.startsWith('aiskel_handoff=')) {
        try {
          return decodeURIComponent(part.slice('aiskel_handoff='.length));
        } catch (_e) {
          return part.slice('aiskel_handoff='.length);
        }
      }
    }
    return '';
  }

  function stripExtensionHandoffHash() {
    try {
      const rawHash = (window.location.hash || '').replace(/^#/, '');
      if (!rawHash) return;
      const kept = rawHash.split('&').filter((part) => part && !part.startsWith('aiskel_handoff='));
      const nextHash = kept.length ? '#' + kept.join('&') : '';
      window.history.replaceState(null, '', window.location.pathname + window.location.search + nextHash);
    } catch (_e) {}
  }

  function sendExtensionHandoffMessage(message, onDone) {
    const done = typeof onDone === 'function' ? onDone : null;
    try {
      chrome.runtime.sendMessage(message, (res) => {
        if (chrome.runtime.lastError || !res) {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
          return;
        }
        if (done) done(res);
      });
    } catch (_err) {
      if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '' });
    }
  }

  const handoffTransport = {
    createHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_PATCH_HANDOFF', payload }, onDone),
    createSplitHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_SPLIT_HANDOFF', payload }, onDone),
    createOrganizeHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_ORGANIZE_HANDOFF', payload }, onDone),
    createOrganizeFileHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_ORGANIZE_FILE_HANDOFF', payload }, onDone),
    createConfigHandoff: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_CONFIG_HANDOFF', payload }, onDone),
    reportNoPatchTask: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_NO_PATCH_TASK', payload }, onDone),
    resumeTasks: (payload, onDone) => sendExtensionHandoffMessage({ type: 'AISKEL_RESUME_TASKS', payload }, onDone),
    claimHandoff: (cb) => {
      const done = typeof cb === 'function' ? cb : null;
      const fallbackReader = typeof ns.readPendingHandoffIdFallback === 'function'
        ? ns.readPendingHandoffIdFallback
        : (typeof globalScope.readPendingHandoffIdFallback === 'function' ? globalScope.readPendingHandoffIdFallback : null);
      const hid = readExtensionHandoffIdFromHash() || (fallbackReader ? fallbackReader() : '');
      try {
        chrome.runtime.sendMessage(
          {
            type: 'AISKEL_TAKE_HANDOFF',
            handoff_id: hid,
            tab_title: document.title || '',
            tab_url: window.location.href,
          },
          (res) => {
            if (chrome.runtime.lastError || !res) {
              if (done) done({ reachable: false, connected: false, data: {} });
              return;
            }
            if (done) done(res);
          }
        );
      } catch (_err) {
        if (done) done({ reachable: false, connected: false, data: {} });
      }
    },
    ackHandoff: (handoffId, cb) => {
      stripExtensionHandoffHash();
      const done = typeof cb === 'function' ? cb : null;
      try {
        chrome.runtime.sendMessage({ type: 'AISKEL_ACK_HANDOFF', handoff_id: handoffId || '' }, (res) => {
          if (done) done(res || {});
        });
      } catch (_err) {
        if (done) done({});
      }
    },
    openPendingTaskHandoff: (handoffInfo, onDone) => {
      sendExtensionHandoffMessage(
        { type: 'AISKEL_CONSUME_TASK_HANDOFF', handoff_id: (handoffInfo && handoffInfo.handoff_id) || '' },
        onDone
      );
    },
  };

  ns.handoffTransport = handoffTransport;
})(globalThis);
