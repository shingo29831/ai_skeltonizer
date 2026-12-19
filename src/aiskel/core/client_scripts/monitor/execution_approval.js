  const COMMAND_APPROVAL_OVERLAY_ID = 'aiskel-command-approval-overlay';
  const SHELL_EXPLANATION_LINE_RE = /^#\s*説明\s*[:：]\s*(.+)$/;
  const pendingCommandApprovals = new Map();

  function parseShellCommandBlock(codeText) {
    let explanation = '';
    const commandParts = [];
    let continuation = false;
    const lines = String(codeText || '').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (!line) continue;
      const match = SHELL_EXPLANATION_LINE_RE.exec(line);
      if (match) {
        if (!explanation) explanation = match[1].trim();
        continue;
      }
      if (line.startsWith('#')) continue;
      const endsWithContinuation = line.endsWith('\\') && !line.endsWith('\\\\');
      const segment = endsWithContinuation ? line.slice(0, -1).trimEnd() : line;
      if (continuation && commandParts.length) {
        commandParts[commandParts.length - 1] = `${commandParts[commandParts.length - 1]} ${segment}`.trim();
      } else if (commandParts.length && /(?:&&|\|\||;|\|)$/.test(commandParts[commandParts.length - 1])) {
        commandParts[commandParts.length - 1] = `${commandParts[commandParts.length - 1]} ${segment}`.trim();
      } else if (segment) {
        commandParts.push(segment);
      }
      continuation = endsWithContinuation;
    }
    const command = commandParts.length > 1 ? commandParts.join(' && ') : (commandParts[0] || '');
    return { command, explanation, hasExplanation: Boolean(explanation) };
  }

  function sendCommandBridgeMessage(message) {
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      const hasChromeRuntime = typeof chrome !== 'undefined' && chrome && chrome.runtime && typeof chrome.runtime.sendMessage === 'function';
      const hasBrowserRuntime = typeof browser !== 'undefined' && browser && browser.runtime && typeof browser.runtime.sendMessage === 'function';
      if (!hasChromeRuntime && !hasBrowserRuntime) {
        done({ reachable: false, connected: false, status: 0, data: {}, error: 'Extension runtime unavailable' });
        return;
      }
      try {
        // Firefoxのbrowser.runtimeは第2引数をoptionsと解釈するためPromise経路を分離
        if (!hasChromeRuntime && hasBrowserRuntime) {
          Promise.resolve(browser.runtime.sendMessage(message))
            .then((res) => done(res || { reachable: false, connected: false, status: 0, data: {} }))
            .catch((err) => done({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
          return;
        }
        const maybePromise = chrome.runtime.sendMessage(message, (res) => {
          const lastErr = chrome.runtime.lastError;
          if (lastErr) {
            done({ reachable: false, connected: false, status: 0, data: {}, error: String(lastErr.message || lastErr) });
            return;
          }
          done(res || { reachable: false, connected: false, status: 0, data: {} });
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise
            .then((res) => done(res || { reachable: false, connected: false, status: 0, data: {} }))
            .catch((err) => done({ reachable: false, connected: false, status: 0, data: {}, error: String(err) }));
        }
      } catch (err) {
        done({ reachable: false, connected: false, status: 0, data: {}, error: String(err) });
      }
    });
  }

  function isCommandApprovalRequiredResponse(res) {
    if (!res || typeof res !== 'object') return false;
    const data = res.data && typeof res.data === 'object' ? res.data : res;
    return Boolean(res.status === 202 || data.requires_approval === true);
  }

  function normalizeCommandApprovalPayload(res, fallbackOptions) {
    const opts = fallbackOptions || {};
    const data = (res && res.data && typeof res.data === 'object') ? res.data : (res || {});
    const pending = data.pending_approval && typeof data.pending_approval === 'object' ? data.pending_approval : {};
    const approvalId = String(data.approval_id || pending.approval_id || pending.id || '').trim();
    const command = String(pending.command || data.command || opts.command || '').trim();
    const explanation = String(pending.explanation || data.explanation || opts.explanation || '').trim();
    const reason = String(pending.tier_reason || data.tier_reason || pending.reason || data.reason || '').trim();
    const allowAllCommands = typeof data.allow_all_commands === 'boolean'
      ? data.allow_all_commands
      : (typeof pending.allow_all_commands === 'boolean' ? pending.allow_all_commands : null);
    const actions = Array.isArray(data.approval_actions) && data.approval_actions.length
      ? data.approval_actions.map((a) => String(a))
      : ['approve_once', 'approve_session', 'skip'];
    const tabId = String(data.tab_id || pending.tab_id || opts.tab_id || '').trim();
    const intentSummary = (pending.intent_summary && typeof pending.intent_summary === 'object')
      ? pending.intent_summary
      : ((data.intent_summary && typeof data.intent_summary === 'object')
        ? data.intent_summary
        : ((opts.intent_summary && typeof opts.intent_summary === 'object') ? opts.intent_summary : null));
    return { approvalId, command, explanation, reason, allowAllCommands, actions, tabId, intentSummary };
  }

  function dismissCommandApprovalPrompt(approvalId) {
    const dismissedResult = { reachable: true, connected: true, status: 0, data: { ok: false, dismissed: true }, error: 'Approval prompt dismissed' };
    if (approvalId) {
      const entry = pendingCommandApprovals.get(approvalId);
      pendingCommandApprovals.delete(approvalId);
      if (entry && typeof entry.resolve === 'function') {
        entry.resolve(dismissedResult);
      }
    } else {
      for (const entry of pendingCommandApprovals.values()) {
        if (entry && typeof entry.resolve === 'function') {
          entry.resolve(dismissedResult);
        }
      }
      pendingCommandApprovals.clear();
    }
    const existing = typeof document !== 'undefined' ? document.getElementById(COMMAND_APPROVAL_OVERLAY_ID) : null;
    if (existing && (!approvalId || existing.dataset.approvalId === approvalId)) {
      existing.remove();
    }
  }

  function syncCommandIntentStatus(intentSummary, res, fallbackLabel) {
    if (!intentSummary || typeof updateAiExecutionIntentStatus !== 'function') return;
    if (fallbackLabel) {
      updateAiExecutionIntentStatus(intentSummary, fallbackLabel, { open: false });
      return;
    }
    const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
    const nextLabel = (res && res.connected && data.ok !== false && !data.error)
      ? 'コマンド実行完了'
      : 'コマンド実行エラー';
    updateAiExecutionIntentStatus(intentSummary, nextLabel, { open: false });
  }

  function submitCommandApprovalDecision(approvalId, action, meta) {
    const info = meta || {};
    const normalizedAction = String(action || 'skip');
    const trackId = normalizedAction !== 'skip'
      ? beginTrackedCommand({
        kind: 'command_approve',
        label: 'コマンド承認実行中',
        detail: info.command || '',
      })
      : 0;
    const payload = {
      approval_id: approvalId,
      action: normalizedAction,
      command: info.command || '',
      tab_id: info.tabId || '',
      auto_feedback: true,
    };
    if (info.intentSummary && typeof info.intentSummary === 'object') {
      payload.intent_summary = info.intentSummary;
      if (normalizedAction !== 'skip') {
        syncCommandIntentStatus(info.intentSummary, null, 'コマンド承認実行中');
      }
    }
    return sendCommandBridgeMessage({
      type: 'AISKEL_APPROVE_COMMAND',
      payload,
    }).then((res) => {
      if (trackId) endTrackedCommand(trackId);
      if (info.intentSummary && typeof info.intentSummary === 'object') {
        syncCommandIntentStatus(
          info.intentSummary,
          res,
          normalizedAction === 'skip' ? 'スキップ' : ''
        );
      }
      if (typeof refreshBindingStatus === 'function') {
        refreshBindingStatus();
      }
      return res;
    }).catch((err) => {
      if (trackId) endTrackedCommand(trackId);
      if (info.intentSummary && typeof info.intentSummary === 'object') {
        syncCommandIntentStatus(info.intentSummary, null, 'コマンド実行エラー');
      }
      return { reachable: false, connected: false, status: 0, data: {}, error: String(err) };
    });
  }

  function showCommandApprovalPrompt(approvalInfo) {
    if (!approvalInfo || !approvalInfo.approvalId || typeof document === 'undefined' || !document.body) {
      return Promise.resolve({ reachable: false, connected: false, status: 0, data: {}, error: 'Invalid approval payload' });
    }
    if (pendingCommandApprovals.has(approvalInfo.approvalId)) {
      return pendingCommandApprovals.get(approvalInfo.approvalId).promise;
    }
    dismissCommandApprovalPrompt();
    let resolvePrompt = null;
    const promise = new Promise((resolve) => {
      resolvePrompt = resolve;
      const overlay = document.createElement('div');
      overlay.id = COMMAND_APPROVAL_OVERLAY_ID;
      overlay.dataset.approvalId = approvalInfo.approvalId;
      overlay.setAttribute('role', 'dialog');
      overlay.setAttribute('aria-label', 'コマンド実行の確認');
      overlay.style.cssText = [
        'position:fixed',
        'right:20px',
        'bottom:20px',
        // 中央インテントポップアップ(2147483646)より前面に保ち承認ボタン操作を保証する
        'z-index:2147483647',
        'width:min(440px,calc(100vw - 32px))',
        'background:#1e1f22',
        'color:#f2f3f5',
        'border:1px solid #3f4147',
        'border-radius:12px',
        'box-shadow:0 12px 32px rgba(0,0,0,0.45)',
        'padding:16px',
        'font-family:system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif',
        'font-size:13px',
        'line-height:1.5',
      ].join(';');

      const header = document.createElement('div');
      header.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:10px;';
      const title = document.createElement('strong');
      title.textContent = 'コマンド実行の確認';
      title.style.cssText = 'font-size:14px;color:#ffffff;';
      const badge = document.createElement('span');
      const isArbitraryModeOff = approvalInfo.allowAllCommands === false;
      badge.textContent = isArbitraryModeOff ? '任意実行OFF・要許可' : '確認が必要 (Tier 2)';
      badge.style.cssText = 'font-size:11px;padding:2px 8px;border-radius:999px;background:#4e3a16;color:#ffd27d;font-weight:600;';
      header.appendChild(title);
      header.appendChild(badge);
      overlay.appendChild(header);

      const desc = document.createElement('div');
      const modeNotice = isArbitraryModeOff
        ? '任意コマンド全実行モードがOFFのため、実行前に許可が必要です。'
        : '';
      desc.textContent = approvalInfo.explanation || approvalInfo.reason || modeNotice || 'このコマンドを実行して開発を継続しますか？';
      desc.style.cssText = 'margin-bottom:10px;color:#e3e5e8;';
      overlay.appendChild(desc);

      if (approvalInfo.command) {
        const codeEl = document.createElement('pre');
        codeEl.textContent = approvalInfo.command;
        codeEl.style.cssText = [
          'margin:0 0 12px 0',
          'padding:8px 10px',
          'background:#111214',
          'border:1px solid #2b2d31',
          'border-radius:8px',
          'color:#a6e3a1',
          'font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace',
          'font-size:12px',
          'white-space:pre-wrap',
          'word-break:break-all',
          'max-height:120px',
          'overflow:auto',
        ].join(';');
        overlay.appendChild(codeEl);
      }

      const statusEl = document.createElement('div');
      statusEl.style.cssText = 'font-size:12px;color:#b5bac1;margin-bottom:10px;display:none;';
      overlay.appendChild(statusEl);

      const actionsRow = document.createElement('div');
      actionsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end;';

      const buttonSpecs = [
        { action: 'approve_once', label: '許可して実行', bg: '#248046', color: '#ffffff' },
        { action: 'approve_session', label: 'このセッション中は以降許可', bg: '#4752c4', color: '#ffffff' },
        { action: 'skip', label: '拒否・キャンセル', bg: '#3f4147', color: '#f2f3f5' },
      ];
      const buttons = [];
      let submitted = false;

      const handleDecision = (action) => {
        if (submitted) return;
        submitted = true;
        buttons.forEach((btn) => {
          btn.disabled = true;
          btn.style.opacity = '0.6';
          btn.style.cursor = 'wait';
        });
        statusEl.textContent = action === 'skip' ? '拒否・キャンセルを送信中...' : 'コマンドを実行中...';
        statusEl.style.display = 'block';
        submitCommandApprovalDecision(approvalInfo.approvalId, action, approvalInfo).then((res) => {
          pendingCommandApprovals.delete(approvalInfo.approvalId);
          const existing = document.getElementById(COMMAND_APPROVAL_OVERLAY_ID);
          if (existing && existing.dataset.approvalId === approvalInfo.approvalId) {
            existing.remove();
          }
          resolve(res);
        });
      };

      buttonSpecs.forEach((spec) => {
        if (!approvalInfo.actions.includes(spec.action)) return;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = spec.label;
        btn.dataset.approvalAction = spec.action;
        btn.style.cssText = [
          `background:${spec.bg}`, `color:${spec.color}`,
          'border:none',
          'border-radius:6px',
          'padding:7px 12px',
          'font-size:12px',
          'font-weight:600',
          'cursor:pointer',
        ].join(';');
        btn.addEventListener('click', () => handleDecision(spec.action));
        buttons.push(btn);
        actionsRow.appendChild(btn);
      });

      overlay.appendChild(actionsRow);
      document.body.appendChild(overlay);
    });
    pendingCommandApprovals.set(approvalInfo.approvalId, { promise, resolve: resolvePrompt });
    return promise;
  }

  function handleRunCommandResponse(res, options) {
    if (!isCommandApprovalRequiredResponse(res)) {
      return Promise.resolve(res);
    }
    const approvalInfo = normalizeCommandApprovalPayload(res, options);
    if (!approvalInfo.approvalId) {
      return Promise.resolve(res);
    }
    if (approvalInfo.intentSummary) {
      syncCommandIntentStatus(approvalInfo.intentSummary, null, '承認待ち');
    }
    return showCommandApprovalPrompt(approvalInfo);
  }

  function runShellCommandWithApproval(command, explanation, options) {
    const opts = Object.assign({}, options || {});
    const payload = {
      command: String(command || '').trim(),
      explanation: String(explanation || '').trim(),
      auto_feedback: typeof opts.auto_feedback === 'boolean' ? opts.auto_feedback : true,
    };
    if (opts.tab_id) payload.tab_id = opts.tab_id;
    const hasExplicitIntent = Boolean(opts.intent_summary || opts.intentSummary);
    let extractedIntent = null;
    let bridgeIntentSummary = null;
    if (typeof extractExecutionIntentSummary === 'function' && typeof toBridgeIntentSummaryPayload === 'function') {
      if (hasExplicitIntent || opts.ctx || opts.turns || opts.responseText) {
        extractedIntent = extractExecutionIntentSummary(
          opts.ctx || opts.turns || null,
          opts.responseText || '',
          {
            intentSummary: opts.intentSummary || opts.intent_summary,
            statusLabel: opts.statusLabel || 'コマンド実行中',
          }
        );
        bridgeIntentSummary = toBridgeIntentSummaryPayload(extractedIntent, {
          allowReasonOnly: hasExplicitIntent,
          statusLabel: opts.statusLabel || 'コマンド実行中',
        });
        if (bridgeIntentSummary) {
          payload.intent_summary = bridgeIntentSummary;
          if (
            typeof presentAiExecutionIntent === 'function' &&
            (opts.showIntentPopup === true || bridgeIntentSummary.target_files.length > 0)
          ) {
            presentAiExecutionIntent(extractedIntent, {
              allowReasonOnly: hasExplicitIntent,
              statusLabel: opts.statusLabel || 'コマンド実行中',
            });
          }
        }
      }
    }
    const trackId = beginTrackedCommand({
      kind: 'run_command',
      label: 'コマンド実行中',
      detail: payload.command,
    });
    return sendCommandBridgeMessage({
      type: 'AISKEL_RUN_COMMAND',
      payload,
    }).then((res) => {
      endTrackedCommand(trackId);
      if (extractedIntent && bridgeIntentSummary && !isCommandApprovalRequiredResponse(res)) {
        syncCommandIntentStatus(extractedIntent, res, '');
      }
      return handleRunCommandResponse(res, payload);
    }).catch((err) => {
      endTrackedCommand(trackId);
      if (extractedIntent && bridgeIntentSummary) {
        syncCommandIntentStatus(extractedIntent, null, 'コマンド実行エラー');
      }
      return { reachable: false, connected: false, status: 0, data: {}, error: String(err) };
    });
  }
