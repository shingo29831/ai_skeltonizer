  const RUNNING_STATUS_POLL_MS = 1000;
  let commandExecSeq = 0;
  const activeCommandExecutions = new Map();
  let serverCommandState = { running: false, label: '', detail: '', startedAt: 0, count: 0 };
  let lastCommandEndedAt = 0;
  let runningStatusPollTimer = null;
  let runningStatusPollInFlight = false;

  function formatBridgeCommandKindLabel(kind, fallbackCommand) {
    const k = String(kind || '').toLowerCase();
    if (k === 'execute') return 'aiskel c 実行中';
    if (k === 'auto_check') return 'aiskel a --check 実行中';
    if (k === 'auto_apply') return 'aiskel a 実行中';
    if (k === 'run_command') return 'コマンド実行中';
    if (k === 'command_approve') return 'コマンド承認実行中';
    if (k === 'aiskel_patch_handoff') return 'aiskel a / 引き継ぎ中';
    if (k === 'aiskel_split_handoff') return '自動分割引き継ぎ準備中';
    if (k === 'aiskel_organize_handoff') return '階層整理引き継ぎ準備中';
    if (k === 'aiskel_config_handoff') return '設定推論引き継ぎ準備中';
    if (k === 'resume_tasks' || k === 'task_resume') return 'タスク継続処理中';
    return fallbackCommand || 'コマンド実行中';
  }

  function parseServerCommandStartedAt(rawVal, rawElapsedMs, rawElapsedSec) {
    const now = Date.now();
    if (typeof rawElapsedMs === 'number' && Number.isFinite(rawElapsedMs) && rawElapsedMs >= 0) {
      return now - rawElapsedMs;
    }
    if (typeof rawElapsedSec === 'number' && Number.isFinite(rawElapsedSec) && rawElapsedSec >= 0) {
      return now - rawElapsedSec * 1000;
    }
    if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
      if (rawVal >= 1e12) return rawVal;
      if (rawVal >= 1e9) return rawVal * 1000;
    }
    if (typeof rawVal === 'string' && rawVal.trim()) {
      const parsed = Date.parse(rawVal.trim());
      if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    }
    return 0;
  }

  function extractServerCommandExecutionState(connected, data) {
    if (!connected || !data || typeof data !== 'object') {
      return { running: false, label: '', detail: '', startedAt: 0, count: 0 };
    }
    const execObj = data.execution && typeof data.execution === 'object' ? data.execution : null;
    const topListSource = Array.isArray(data.running_commands) && data.running_commands.length
      ? data.running_commands
      : (Array.isArray(data.active_commands) && data.active_commands.length ? data.active_commands : null);
    const cmdObj = execObj || [
      data.active_command,
      data.running_command,
      data.current_command,
      data.command_execution,
      data.execution_state,
      data.command_status,
    ].find((v) => v && typeof v === 'object') || (topListSource && topListSource[0] && typeof topListSource[0] === 'object' ? topListSource[0] : null);
    const nestedList = cmdObj && Array.isArray(cmdObj.commands) && cmdObj.commands.length ? cmdObj.commands : null;
    const listSource = topListSource || nestedList;
    const firstEntry = listSource && listSource[0] && typeof listSource[0] === 'object' ? listSource[0] : null;
    const primary = firstEntry || cmdObj;
    let isRunning = false;
    if (cmdObj) {
      if (typeof cmdObj.running === 'boolean') isRunning = cmdObj.running;
      else if (typeof cmdObj.is_running === 'boolean') isRunning = cmdObj.is_running;
      else if (typeof cmdObj.active === 'boolean') isRunning = cmdObj.active;
      else if (typeof cmdObj.in_progress === 'boolean') isRunning = cmdObj.in_progress;
      else isRunning = Boolean(cmdObj.command || cmdObj.cmd || cmdObj.label || cmdObj.command_name || cmdObj.kind);
    }
    if (!isRunning && !execObj) {
      isRunning = Boolean(
        data.command_running ||
        data.is_command_running ||
        data.executing ||
        data.is_executing ||
        (topListSource && topListSource.length > 0)
      );
    }
    if (!isRunning) {
      return { running: false, label: '', detail: '', startedAt: 0, count: 0 };
    }
    const kind = String((primary && primary.kind) || (cmdObj && cmdObj.kind) || '');
    const rawCmd = String(
      (primary && (primary.command || primary.cmd || primary.label || primary.title || primary.command_name)) ||
      (cmdObj && (cmdObj.command || cmdObj.cmd || cmdObj.label || cmdObj.title || cmdObj.command_name)) ||
      data.active_command_label || data.running_command_name || data.command_label || data.executing_command || ''
    ).trim();
    const label = formatBridgeCommandKindLabel(kind, rawCmd);
    const explicitDetail = String(
      (primary && (primary.detail || primary.phase || primary.stage || primary.description || primary.target)) ||
      (cmdObj && (cmdObj.detail || cmdObj.phase || cmdObj.stage || cmdObj.description || cmdObj.target)) ||
      data.active_command_detail || data.active_command_phase || data.command_phase || ''
    ).trim();
    const detail = explicitDetail || (rawCmd && rawCmd !== label ? rawCmd : '');
    const parsedStart = parseServerCommandStartedAt(
      (primary && (primary.started_at_ms || primary.started_at || primary.start_time || primary.started_ms)) ||
        (cmdObj && (cmdObj.started_at_ms || cmdObj.started_at || cmdObj.start_time || cmdObj.started_ms)) ||
        data.command_started_at || data.active_command_started_at,
      (primary && primary.elapsed_ms) != null
        ? primary.elapsed_ms
        : ((cmdObj && cmdObj.elapsed_ms) != null ? cmdObj.elapsed_ms : data.command_elapsed_ms),
      (primary && (primary.elapsed_sec != null ? primary.elapsed_sec : primary.elapsed_seconds)) != null
        ? (primary.elapsed_sec != null ? primary.elapsed_sec : primary.elapsed_seconds)
        : ((cmdObj && (cmdObj.elapsed_sec != null ? cmdObj.elapsed_sec : cmdObj.elapsed_seconds)) != null
          ? (cmdObj.elapsed_sec != null ? cmdObj.elapsed_sec : cmdObj.elapsed_seconds)
          : (data.command_elapsed_sec != null ? data.command_elapsed_sec : data.command_elapsed_seconds))
    );
    // ポーリングRTT揺らぎで経過秒が前後しないよう同一実行中は開始時刻を安定化
    let startedAt = parsedStart > 0 ? parsedStart : Date.now();
    if (
      serverCommandState.running &&
      serverCommandState.startedAt > 0 &&
      serverCommandState.label === label &&
      serverCommandState.detail === detail
    ) {
      if (parsedStart <= 0 || Math.abs(parsedStart - serverCommandState.startedAt) < 1500) {
        startedAt = serverCommandState.startedAt;
      }
    }
    const count = (cmdObj && typeof cmdObj.count === 'number' && cmdObj.count > 0)
      ? cmdObj.count
      : (listSource ? listSource.length : (typeof data.running_command_count === 'number' && data.running_command_count > 0 ? data.running_command_count : 1));
    return { running: true, label, detail, startedAt, count };
  }

  function getEffectiveCommandExecutionState() {
    const serverCount = serverCommandState.running ? (serverCommandState.count || 1) : 0;
    if (activeCommandExecutions.size > 0) {
      let latestEntry = null;
      let earliestStartedAt = 0;
      for (const entry of activeCommandExecutions.values()) {
        latestEntry = entry;
        if (!earliestStartedAt || (entry.startedAt > 0 && entry.startedAt < earliestStartedAt)) {
          earliestStartedAt = entry.startedAt;
        }
      }
      const serverDetail = serverCommandState.running && serverCommandState.detail ? serverCommandState.detail : '';
      const detail = (latestEntry && latestEntry.detail) || serverDetail || '';
      return {
        commandRunning: true,
        commandLabel: (latestEntry && latestEntry.label) || 'コマンド実行中',
        commandDetail: detail,
        commandStartedAt: (latestEntry && latestEntry.startedAt) || earliestStartedAt || Date.now(),
        commandCount: Math.max(activeCommandExecutions.size, serverCount),
      };
    }
    if (serverCommandState.running) {
      return {
        commandRunning: true,
        commandLabel: serverCommandState.label || 'コマンド実行中',
        commandDetail: serverCommandState.detail || '',
        commandStartedAt: serverCommandState.startedAt || Date.now(),
        commandCount: serverCount || 1,
      };
    }
    return {
      commandRunning: false,
      commandLabel: '',
      commandDetail: '',
      commandStartedAt: 0,
      commandCount: 0,
    };
  }

  function syncRunningStatusPolling() {
    const shouldPoll = Boolean(
      hasBindingTransport &&
      bindingState &&
      bindingState.connected &&
      (activeCommandExecutions.size > 0 || serverCommandState.running)
    );
    if (!shouldPoll) {
      if (runningStatusPollTimer !== null) {
        window.clearTimeout(runningStatusPollTimer);
        runningStatusPollTimer = null;
      }
      return;
    }
    if (runningStatusPollTimer !== null || runningStatusPollInFlight) return;
    runningStatusPollTimer = window.setTimeout(() => {
      runningStatusPollTimer = null;
      if (!hasBindingTransport || runningStatusPollInFlight || typeof refreshBindingStatus !== 'function') {
        return;
      }
      runningStatusPollInFlight = true;
      refreshBindingStatus(() => {
        runningStatusPollInFlight = false;
        syncRunningStatusPolling();
      });
    }, RUNNING_STATUS_POLL_MS);
  }

  function syncCommandExecutionUiState() {
    const execSummary = getEffectiveCommandExecutionState();
    bindingState = Object.assign({}, bindingState, execSummary);
    if (bindingUi && typeof bindingUi.render === 'function') {
      bindingUi.render(bindingState);
    }
    syncRunningStatusPolling();
  }

  function beginTrackedCommand(options) {
    const opts = options || {};
    const id = ++commandExecSeq;
    activeCommandExecutions.set(id, {
      id,
      kind: String(opts.kind || 'command'),
      label: String(opts.label || 'コマンド実行中'),
      detail: String(opts.detail || ''),
      startedAt: Date.now(),
    });
    syncCommandExecutionUiState();
    return id;
  }

  function endTrackedCommand(id) {
    if (!id || !activeCommandExecutions.has(id)) return;
    activeCommandExecutions.delete(id);
    lastCommandEndedAt = Date.now();
    // ポーリングで取得済みだった同一コマンドの実行中表示が完了後も1秒残留するのを防止
    const shouldVerifyServer = activeCommandExecutions.size === 0 && serverCommandState.running;
    if (shouldVerifyServer) {
      serverCommandState = { running: false, label: '', detail: '', startedAt: 0, count: 0 };
    }
    syncCommandExecutionUiState();
    if (shouldVerifyServer && hasBindingTransport && bindingState && bindingState.connected && typeof refreshBindingStatus === 'function') {
      refreshBindingStatus();
    }
  }

  function clearTrackedCommands() {
    let changed = false;
    if (activeCommandExecutions.size > 0) {
      activeCommandExecutions.clear();
      changed = true;
    }
    if (serverCommandState.running) {
      serverCommandState = { running: false, label: '', detail: '', startedAt: 0, count: 0 };
      changed = true;
    }
    lastCommandEndedAt = Date.now();
    if (changed) {
      syncCommandExecutionUiState();
    } else {
      syncRunningStatusPolling();
    }
  }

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
    return { approvalId, command, explanation, reason, allowAllCommands, actions, tabId };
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
    return sendCommandBridgeMessage({
      type: 'AISKEL_APPROVE_COMMAND',
      payload: {
        approval_id: approvalId,
        action: normalizedAction,
        command: info.command || '',
        tab_id: info.tabId || '',
        auto_feedback: true,
      },
    }).then((res) => {
      if (trackId) endTrackedCommand(trackId);
      if (typeof refreshBindingStatus === 'function') {
        refreshBindingStatus();
      }
      return res;
    }).catch((err) => {
      if (trackId) endTrackedCommand(trackId);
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
        'z-index:2147483646',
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
      return handleRunCommandResponse(res, payload);
    }).catch((err) => {
      endTrackedCommand(trackId);
      return { reachable: false, connected: false, status: 0, data: {}, error: String(err) };
    });
  }
