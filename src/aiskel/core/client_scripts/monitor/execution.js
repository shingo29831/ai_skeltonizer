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
