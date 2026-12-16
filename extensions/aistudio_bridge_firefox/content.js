(function () {
  'use strict';
  if (window.__aiskelBridgeMonitorInstalled) {
    return;
  }
  window.__aiskelBridgeMonitorInstalled = true;

  const SETTLE_STEP_MS = 400;
  const REQUIRED_STABLE_CHECKS = 2;
  const REQUIRED_INCOMPLETE_PATCH_STABLE_CHECKS = 6;
  const CHECK_THROTTLE_MS = 100;
  const ACTIVE_POLL_MS = 250;
  const BINDING_POLL_MS = 4000;
  const CANCEL_EXPIRY_MS = 3000;
  const RESUBMIT_WINDOW_MS = 2500;
  const AUTO_RUN_INITIAL_DELAY_MS = 80;
  const AUTO_RUN_POLL_MS = 100;
  const AUTO_RUN_TIMEOUT_MS = 12000;
  const AUTO_RUN_VERIFY_DELAY_MS = 450;
  const MAX_CONSECUTIVE_AUTO_RUNS = 5;
  const REVERIFY_SCROLL_SETTLE_MS = 80;
  const REVERIFY_TIMEOUT_MS = 45000;
  const COMMAND_PREFIX_RE = /^(?:aiskel|skelify)\s+(?:c|copy|cp|-c|--copy)(?:\s+|$)/i;
  const ALLOWED_BOOL_FLAGS = new Set(['-d', '--deps', '--dependencies', '--no-focus', '--no-paste', '--no-error-clipboard']);
  const PATCH_START_RE = /^[ \t]*<{4,}\s*$/;
  const PATCH_MID_RE = /^[ \t]*={4,}\s*$/;
  const PATCH_END_RE = /^[ \t]*>{4,}\s*$/;
  const RESPONSE_CONTENT_SELECTOR = 'ms-text-chunk, .markdown.markdown-main-panel, message-content, structured-content-container.model-response-text, model-response-content, response-container, ms-code-block pre, ms-code-block code, code-block pre, code-block code, pre, code, .inline-code';
  const RESPONSE_CONTAINER_SELECTOR = 'ms-text-chunk, .markdown.markdown-main-panel, message-content, structured-content-container.model-response-text, model-response-content, response-container, ms-code-block, code-block, pre, code, .inline-code';
  const IGNORED_SUBTREE_SELECTOR = [
    '[data-aiskel-ui="true"]',
    'ms-thought-chunk',
    'model-thoughts',
    '.thoughts-container',
    '.response-footer',
    '.response-container-header',
    'bard-avatar',
    'tts-control',
    'message-actions',
    '.model-response-disclaimer',
    'ms-chat-loading-indicator',
    '.thinking-progress-icon',
    'button',
    '[role="button"]',
    'mat-icon',
    '.material-symbols-outlined',
    'svg',
    'ms-code-block-header',
    '.code-block-header',
    '.code-block-decoration',
    '.actions-container',
    '.avatar_spinner_animation',
    'mat-spinner',
    'mat-progress-spinner',
    '[role="progressbar"]',
    'ms-turn-actions',
    '.turn-footer',
    '.katex-mathml',
    '.sr-only',
    '.visually-hidden',
    '.cdk-visually-hidden',
    'style',
    'script',
  ].join(', ');

  let wasInferring = false;
  let userCancelledRun = false;
  let userCancelRequestedAt = 0;
  let resubmitRequestedAt = 0;
  let pendingSubmitCtx = null;
  let manualActionEpoch = 0;
  let settleTimer = null;
  let throttleTimer = null;
  let activePollTimer = null;
  let autoRunTimer = null;
  let autoRunVerifyTimer = null;
  let autoRunDeadline = 0;
  let pendingAutoRunContext = null;
  let lastAutoRunDiagReason = '';
  let osTriggerRunInFlight = false;
  let runPromptAppendInFlight = false;
  let reverifyInFlight = false;
  let cleanupTurnsInFlight = false;
  let cleanupScheduledTimer = null;
  let autoRunCleanupInFlight = false;
  let copyResponsePasteSeq = 0;
  let pendingCopyResponsePaste = null;
  let pendingCopyResponseSubmit = null;
  let runPromptAppendSeq = 0;
  let pendingManualSubmitTarget = null;
  let cachedSummaryPromptText = '';
  let cachedSummaryPromptBaseText = '';
  let cachedSummaryPromptProjectRoot = '';
  let cachedSummaryPromptTwoStageMode = '';
  let cachedSummaryPromptAllowReorganize = null;
  let cachedSummaryPromptAppMode = '';
  let pasteEventSeq = 0;
  let autoRunServerDefault = false;
  let autoRunAllowed = false;
  let autoRunUserOverride = null;
  let consecutiveAutoRuns = 0;
  let lastAutoRunCommandKey = '';
  let stableChecks = 0;
  let lastStableSignature = '';
  let settleScrollTriggered = false;
  let settleScrollAdjustments = 0;
  let preInferenceSignature = '';
  let preInferenceModelTurns = [];
  let sawModelMutationDuringRun = false;
  let sawSignatureChangeDuringRun = false;
  let activeInferenceUrl = '';
  let lastLifecycleLocationUrl = '';
  let runSeq = 0;
  let currentRunSeq = 0;
  const executedKeys = new Set();
  const inFlightKeys = new Set();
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

  const MAX_INTENT_PAYLOAD_REASON_CHARS = 8000;
  const MAX_INTENT_PAYLOAD_TARGET_FILES = 200;
  const MAX_INTENT_PAYLOAD_COMMIT_CHARS = 500;
  const MAX_INTENT_PAYLOAD_TITLE_CHARS = 200;

  function clampIntentText(value, maxChars) {
    const text = String(value || '').trim();
    if (!text) return '';
    if (typeof maxChars === 'number' && maxChars > 3 && text.length > maxChars) {
      return text.slice(0, maxChars - 3).trimEnd() + '...';
    }
    return text;
  }

  function normalizeFallbackTargetFileEntry(item) {
    if (typeof item === 'string') {
      return item.trim();
    }
    if (!item || typeof item !== 'object') {
      return '';
    }
    const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
    const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
    if (fromPath && toPath) {
      return fromPath + ' -> ' + toPath;
    }
    const p = String(item.path || item.file || item.rel_path || '').trim();
    if (!p) return '';
    const act = String(item.action || '').trim().toLowerCase();
    if (act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') {
      return /\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$/i.test(p) ? p : (p + ' (削除)');
    }
    if (act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') {
      return /\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$/i.test(p) ? p : (p + ' (新規)');
    }
    return p;
  }

  function normalizeFallbackUpdatedAt(rawVal) {
    if (typeof rawVal === 'number' && Number.isFinite(rawVal) && rawVal > 0) {
      return Math.trunc(rawVal);
    }
    if (rawVal instanceof Date && Number.isFinite(rawVal.getTime()) && rawVal.getTime() > 0) {
      return Math.trunc(rawVal.getTime());
    }
    if (typeof rawVal === 'string' && rawVal.trim()) {
      const parsed = Date.parse(rawVal);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.trunc(parsed);
      }
    }
    return Date.now();
  }

  function normalizeExecutionIntentSummaryObject(rawSummary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const merged = Object.assign({}, rawSummary && typeof rawSummary === 'object' ? rawSummary : {});
    if (opts.title !== undefined && String(opts.title || '').trim()) {
      merged.title = opts.title;
    }
    if (opts.statusLabel !== undefined) {
      merged.statusLabel = opts.statusLabel;
      // 空文字指定時に旧status_labelへフォールバックしないよう明示除去する
      delete merged.status_label;
    } else if (opts.status_label !== undefined && merged.statusLabel === undefined && merged.status_label === undefined) {
      merged.statusLabel = opts.status_label;
    }
    const optUpdatedAt = opts.updatedAt !== undefined ? opts.updatedAt : opts.updated_at;
    if (optUpdatedAt !== undefined && merged.updatedAt === undefined && merged.updated_at === undefined) {
      merged.updatedAt = optUpdatedAt;
    }
    if (typeof normalizeAiIntentSummary === 'function') {
      const normalized = normalizeAiIntentSummary(merged);
      const safeFiles = Array.isArray(normalized.targetFiles) ? normalized.targetFiles.slice() : [];
      const updatedAt = typeof normalized.updatedAt === 'number' && Number.isFinite(normalized.updatedAt) && normalized.updatedAt > 0
        ? Math.trunc(normalized.updatedAt)
        : Date.now();
      return {
        reasonText: normalized.reasonText,
        targetFiles: safeFiles,
        commitMessage: normalized.commitMessage,
        title: normalized.title,
        statusLabel: normalized.statusLabel,
        updatedAt,
        hasContent: Boolean(normalized.hasContent),
        hasTargetFiles: safeFiles.length > 0,
        hasReason: Boolean(normalized.reasonText),
      };
    }
    const rawReason = typeof merged.reasonText === 'string'
      ? merged.reasonText
      : (typeof merged.reason_text === 'string' ? merged.reason_text : (typeof merged.reason === 'string' ? merged.reason : ''));
    const reasonText = typeof extractReasonTextFromResponse === 'function'
      ? extractReasonTextFromResponse(rawReason)
      : String(rawReason || '').trim();
    const rawFiles = Array.isArray(merged.targetFiles)
      ? merged.targetFiles
      : (Array.isArray(merged.target_files) ? merged.target_files : (Array.isArray(merged.files) ? merged.files : []));
    const seen = new Set();
    const targetFiles = [];
    for (let i = 0; i < rawFiles.length; i += 1) {
      const entry = normalizeFallbackTargetFileEntry(rawFiles[i]);
      if (!entry || seen.has(entry)) continue;
      seen.add(entry);
      targetFiles.push(entry);
    }
    const rawCommit = typeof merged.commitMessage === 'string'
      ? merged.commitMessage
      : (typeof merged.commit_message === 'string' ? merged.commit_message : '');
    const commitMessage = String(rawCommit || '').trim();
    const title = String(merged.title || '').trim() || 'AIの実行内容';
    const statusLabel = merged.statusLabel !== undefined
      ? String(merged.statusLabel || '').trim()
      : String(merged.status_label || '').trim();
    const updatedAt = normalizeFallbackUpdatedAt(merged.updatedAt !== undefined ? merged.updatedAt : merged.updated_at);
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    return {
      reasonText,
      targetFiles,
      commitMessage,
      title,
      statusLabel,
      updatedAt,
      hasContent,
      hasTargetFiles: targetFiles.length > 0,
      hasReason: Boolean(reasonText),
    };
  }

  function extractExecutionIntentSummary(ctxOrTurns, responseText, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const explicit = (opts.intentSummary && typeof opts.intentSummary === 'object')
      ? opts.intentSummary
      : ((opts.intent_summary && typeof opts.intent_summary === 'object') ? opts.intent_summary : null);
    if (explicit) {
      return normalizeExecutionIntentSummaryObject(explicit, opts);
    }
    const turns = Array.isArray(ctxOrTurns)
      ? ctxOrTurns
      : (ctxOrTurns && Array.isArray(ctxOrTurns.modelTurns) ? ctxOrTurns.modelTurns : []);
    let extracted = { reasonText: '', targetFiles: [], commitMessage: '' };
    let extractedFromTurns = false;
    if (turns.length > 0 && typeof extractAiActionSummaryFromTurns === 'function') {
      try {
        const fromTurns = extractAiActionSummaryFromTurns(turns);
        if (fromTurns && typeof fromTurns === 'object') {
          extracted = {
            reasonText: typeof fromTurns.reasonText === 'string' ? fromTurns.reasonText : '',
            targetFiles: Array.isArray(fromTurns.targetFiles) ? fromTurns.targetFiles.slice() : [],
            commitMessage: typeof fromTurns.commitMessage === 'string' ? fromTurns.commitMessage : '',
          };
          extractedFromTurns = true;
        }
      } catch (_e) {}
    }
    const rawText = typeof responseText === 'string' ? responseText : '';
    const needTextFallback = Boolean(
      rawText &&
      typeof extractAiActionSummaryFromText === 'function' &&
      (!extractedFromTurns || !extracted.targetFiles.length || !extracted.commitMessage)
    );
    if (needTextFallback) {
      try {
        const fromText = extractAiActionSummaryFromText(rawText);
        if (fromText && typeof fromText === 'object') {
          // DOMコード除外済みで空のreasonTextへfullTextのreasonを混入させないよう未成功時のみ補完
          if (!extractedFromTurns) {
            extracted.reasonText = typeof fromText.reasonText === 'string' ? fromText.reasonText : '';
          }
          if (!extracted.targetFiles.length && Array.isArray(fromText.targetFiles)) {
            extracted.targetFiles = fromText.targetFiles.slice();
          }
          if (!extracted.commitMessage && typeof fromText.commitMessage === 'string' && fromText.commitMessage) {
            extracted.commitMessage = fromText.commitMessage;
          }
        }
      } catch (_e) {}
    }
    return normalizeExecutionIntentSummaryObject(extracted, opts);
  }

  function shouldPresentExecutionIntentSummary(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (!summary || typeof summary !== 'object') return false;
    const targetFiles = Array.isArray(summary.targetFiles)
      ? summary.targetFiles
      : (Array.isArray(summary.target_files) ? summary.target_files : []);
    const reasonText = typeof summary.reasonText === 'string'
      ? summary.reasonText.trim()
      : (typeof summary.reason_text === 'string' ? summary.reason_text.trim() : '');
    const commitMessage = typeof summary.commitMessage === 'string'
      ? summary.commitMessage.trim()
      : (typeof summary.commit_message === 'string' ? summary.commit_message.trim() : '');
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    if (!hasContent) return false;
    if (targetFiles.length > 0) {
      return true;
    }
    if (opts.hasPatchBlock === true || opts.allowReasonOnly === true) {
      return Boolean(reasonText || commitMessage);
    }
    return false;
  }

  function toBridgeIntentSummaryPayload(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, opts);
    if (!shouldPresentExecutionIntentSummary(normalized, opts)) {
      return null;
    }
    const targetFiles = normalized.targetFiles
      .slice(0, MAX_INTENT_PAYLOAD_TARGET_FILES)
      .map((item) => clampIntentText(item, 500))
      .filter(Boolean);
    const payload = {
      reason_text: clampIntentText(normalized.reasonText, MAX_INTENT_PAYLOAD_REASON_CHARS),
      target_files: targetFiles,
      commit_message: clampIntentText(normalized.commitMessage, MAX_INTENT_PAYLOAD_COMMIT_CHARS),
      status_label: clampIntentText(normalized.statusLabel, 120),
      updated_at: Math.trunc(normalized.updatedAt || Date.now()),
    };
    const customTitle = clampIntentText(normalized.title, MAX_INTENT_PAYLOAD_TITLE_CHARS);
    if (customTitle && customTitle !== 'AIの実行内容') {
      payload.title = customTitle;
    }
    return payload;
  }

  function presentAiExecutionIntent(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, opts);
    if (!shouldPresentExecutionIntentSummary(normalized, opts)) {
      return false;
    }
    const popupSummary = {
      reasonText: normalized.reasonText,
      targetFiles: normalized.targetFiles.slice(),
      commitMessage: normalized.commitMessage,
      title: normalized.title || 'AIの実行内容',
      statusLabel: normalized.statusLabel,
      updatedAt: normalized.updatedAt || Date.now(),
    };
    const showOpts = {
      skipIfEmpty: true,
      backdropDismiss: opts.backdropDismiss !== false,
      preserveScroll: opts.preserveScroll === true,
    };
    if (typeof showAiIntentPopup === 'function') {
      return Boolean(showAiIntentPopup(popupSummary, showOpts));
    }
    if (typeof window !== 'undefined' && window.__aiskelIntentPopup && typeof window.__aiskelIntentPopup.show === 'function') {
      return Boolean(window.__aiskelIntentPopup.show(popupSummary, showOpts));
    }
    return false;
  }

  function updateAiExecutionIntentStatus(summary, statusLabel, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeExecutionIntentSummaryObject(summary, {
      title: opts.title,
      statusLabel: String(statusLabel || '').trim(),
      updatedAt: Date.now(),
    });
    if (!normalized.hasContent) return null;
    const nextSummary = {
      reasonText: normalized.reasonText,
      targetFiles: normalized.targetFiles.slice(),
      commitMessage: normalized.commitMessage,
      title: normalized.title || 'AIの実行内容',
      statusLabel: normalized.statusLabel,
      updatedAt: Date.now(),
    };
    const updateOpts = {
      open: opts.open === true,
      skipIfEmpty: true,
      backdropDismiss: opts.backdropDismiss !== false,
      preserveScroll: true,
    };
    if (typeof updateAiIntentPopup === 'function') {
      return updateAiIntentPopup(nextSummary, updateOpts);
    }
    if (typeof window !== 'undefined' && window.__aiskelIntentPopup && typeof window.__aiskelIntentPopup.update === 'function') {
      return window.__aiskelIntentPopup.update(nextSummary, updateOpts);
    }
    return null;
  }

  function presentPatchIntentFromTurns(ctx, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const summary = extractExecutionIntentSummary(ctx, opts.responseText || '', opts);
    return presentAiExecutionIntent(summary, {
      hasPatchBlock: opts.hasPatchBlock !== false,
      statusLabel: opts.statusLabel || 'パッチ検知',
      backdropDismiss: opts.backdropDismiss !== false,
    });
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
    const actions = Array.isArray(data.approval_actions) && data.approval_actions.length
      ? data.approval_actions.map((a) => String(a))
      : ['approve_once', 'approve_session', 'skip'];
    const tabId = String(data.tab_id || pending.tab_id || opts.tab_id || '').trim();
    const intentSummary = (pending.intent_summary && typeof pending.intent_summary === 'object')
      ? pending.intent_summary
      : ((data.intent_summary && typeof data.intent_summary === 'object')
        ? data.intent_summary
        : ((opts.intent_summary && typeof opts.intent_summary === 'object') ? opts.intent_summary : null));
    return { approvalId, command, explanation, reason, actions, tabId, intentSummary };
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
      badge.textContent = '確認が必要 (Tier 2)';
      badge.style.cssText = 'font-size:11px;padding:2px 8px;border-radius:999px;background:#4e3a16;color:#ffd27d;font-weight:600;';
      header.appendChild(title);
      header.appendChild(badge);
      overlay.appendChild(header);

      const desc = document.createElement('div');
      desc.textContent = approvalInfo.explanation || approvalInfo.reason || 'このコマンドを実行して開発を継続しますか？';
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
        { action: 'approve_once', label: '実行する', bg: '#248046', color: '#ffffff' },
        { action: 'approve_session', label: 'このセッション中は以降許可', bg: '#4752c4', color: '#ffffff' },
        { action: 'skip', label: 'スキップ', bg: '#3f4147', color: '#f2f3f5' },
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
        statusEl.textContent = action === 'skip' ? 'スキップを送信中...' : 'コマンドを実行中...';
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
        if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
          return resolved;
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
          if (typeof isElementVisible === 'function' && !isElementVisible(node)) continue;
          const resolved = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(node)
            : node;
          if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
            return resolved;
          }
        }
      } catch (_e) {}
    }
    return null;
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

  function normalizeExtensionHandoffSite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferExtensionHandoffSiteFromUrl(urlStr) {
    if (typeof urlStr !== 'string') return '';
    const trimmed = urlStr.trim();
    if (!trimmed) return '';
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' && u.hostname === 'gemini.google.com') return 'gemini';
      if (u.protocol === 'https:' && u.hostname === 'aistudio.google.com') return 'aistudio';
    } catch (_e) {
      if (/^https:\/\/gemini\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'gemini';
      if (/^https:\/\/aistudio\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'aistudio';
    }
    return '';
  }

  function isExtensionDefaultAiStudioNewChatUrl(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'aistudio.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/prompts/new_chat';
    } catch (_e) {
      return /^https:\/\/aistudio\.google\.com(?:\/(?:prompts\/new_chat)?)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function isExtensionBareGeminiAppUrl(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'gemini.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/app';
    } catch (_e) {
      return /^https:\/\/gemini\.google\.com(?:\/app)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function resolveExtensionSameSiteNewChatUrl(urlStr, siteHint) {
    const urlSite = inferExtensionHandoffSiteFromUrl(urlStr);
    const site = normalizeExtensionHandoffSite(siteHint) || urlSite;
    if (!site) return '';
    if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
      const built = buildSameAccountNewChatUrl(urlStr);
      if (inferExtensionHandoffSiteFromUrl(built) === site) {
        return built;
      }
    }
    const basePath = site === 'gemini' ? '/app' : '/prompts/new_chat';
    const origin = site === 'gemini' ? 'https://gemini.google.com' : 'https://aistudio.google.com';
    if (urlSite === site) {
      try {
        const u = new URL(urlStr);
        const match = (u.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
        const target = new URL(origin + (match ? match[1] : '') + basePath);
        const authuser = u.searchParams.get('authuser');
        if (authuser) {
          target.searchParams.set('authuser', authuser);
        } else if (!match && typeof detectLoggedInAccountEmail === 'function') {
          const email = detectLoggedInAccountEmail();
          if (email) {
            target.searchParams.set('authuser', email);
          }
        }
        return target.toString();
      } catch (_e) {}
    }
    return origin + basePath;
  }

  function enrichExtensionHandoffPayload(payload) {
    const out = payload && typeof payload === 'object' && !Array.isArray(payload)
      ? Object.assign({}, payload)
      : {};
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const currentUrlSite = inferExtensionHandoffSiteFromUrl(currentUrl);
    const currentSite = currentUrlSite || hostSite;
    for (const [snake, camel] of [
      ['source_site', 'sourceSite'],
      ['source_url', 'sourceUrl'],
      ['tab_url', 'tabUrl'],
      ['new_chat_url', 'newChatUrl'],
    ]) {
      const curVal = typeof out[snake] === 'string' ? out[snake].trim() : '';
      if (!curVal && typeof out[camel] === 'string' && out[camel].trim()) {
        out[snake] = out[camel].trim();
      }
      delete out[camel];
    }
    if (currentUrlSite && currentUrl) {
      if (typeof out.source_url !== 'string' || !out.source_url.trim()) out.source_url = currentUrl;
      if (typeof out.tab_url !== 'string' || !out.tab_url.trim()) out.tab_url = currentUrl;
    } else if (currentUrl && hostSite && (typeof out.tab_url !== 'string' || !out.tab_url.trim())) {
      out.tab_url = currentUrl;
    }
    const explicitSite = normalizeExtensionHandoffSite(out.source_site);
    const rawUrlCandidates = [out.source_url, out.tab_url, out.url, currentUrl]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const urlCandidate = rawUrlCandidates.find((v) => inferExtensionHandoffSiteFromUrl(v)) || rawUrlCandidates[0] || '';
    const rawNewUrl = typeof out.new_chat_url === 'string' ? out.new_chat_url.trim() : '';
    const nonDefaultNewSite = rawNewUrl && !isExtensionDefaultAiStudioNewChatUrl(rawNewUrl)
      ? inferExtensionHandoffSiteFromUrl(rawNewUrl)
      : '';
    const resolvedSite = explicitSite || nonDefaultNewSite || inferExtensionHandoffSiteFromUrl(urlCandidate) || currentSite;
    if (resolvedSite) {
      out.source_site = resolvedSite;
    } else {
      delete out.source_site;
    }
    const siteUrlHint = rawUrlCandidates.concat(rawNewUrl ? [rawNewUrl] : [])
      .find((v) => inferExtensionHandoffSiteFromUrl(v) === resolvedSite) || '';
    if (resolvedSite === 'gemini') {
      // 他サイトURLや既定AI Studio URLが混入してもGemini側URLとアカウント情報を維持する
      if (!rawNewUrl || inferExtensionHandoffSiteFromUrl(rawNewUrl) !== 'gemini' || (isExtensionBareGeminiAppUrl(rawNewUrl) && siteUrlHint)) {
        out.new_chat_url = resolveExtensionSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'gemini');
      }
    } else if (resolvedSite === 'aistudio') {
      if (!rawNewUrl || inferExtensionHandoffSiteFromUrl(rawNewUrl) !== 'aistudio' || (isExtensionDefaultAiStudioNewChatUrl(rawNewUrl) && siteUrlHint)) {
        out.new_chat_url = resolveExtensionSameSiteNewChatUrl(siteUrlHint || rawNewUrl, 'aistudio');
      }
    }
    return out;
  }

  function sendExtensionHandoffMessage(message, onDone) {
    const done = typeof onDone === 'function' ? onDone : null;
    const outboundMessage = (message && typeof message === 'object' && Object.prototype.hasOwnProperty.call(message, 'payload'))
      ? Object.assign({}, message, { payload: enrichExtensionHandoffPayload(message.payload) })
      : message;
    try {
      chrome.runtime.sendMessage(outboundMessage, (res) => {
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
      const hid = readExtensionHandoffIdFromHash() || (
        typeof readPendingHandoffIdFallback === 'function' ? readPendingHandoffIdFallback() : ''
      );
      const currentUrl = window.location.href;
      const currentSite = inferExtensionHandoffSiteFromUrl(currentUrl);
      const claimMsg = {
        type: 'AISKEL_TAKE_HANDOFF',
        handoff_id: hid,
        tab_title: document.title || '',
        tab_url: currentUrl,
        source_url: currentUrl,
      };
      if (currentSite) {
        claimMsg.source_site = currentSite;
      }
      try {
        chrome.runtime.sendMessage(
          claimMsg,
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
      const infoObj = handoffInfo && typeof handoffInfo === 'object' ? handoffInfo : {};
      const enriched = enrichExtensionHandoffPayload(infoObj);
      sendExtensionHandoffMessage(
        Object.assign(
          {},
          enriched,
          {
            type: 'AISKEL_CONSUME_TASK_HANDOFF',
            handoff_id: typeof infoObj.handoff_id === 'string' ? infoObj.handoff_id.trim() : '',
            payload: enriched,
          }
        ),
        onDone
      );
    },
  };
  const hasBindingTransport = typeof bindingTransport !== 'undefined' && bindingTransport !== null;
  let monitoringBound = !hasBindingTransport;
  let bindingState = {
    reachable: !hasBindingTransport,
    connected: !hasBindingTransport,
    status: 0,
    errorMessage: '',
    bound: !hasBindingTransport,
    isCurrentTabBound: !hasBindingTransport,
    projectName: '',
    projectRoot: '',
    commandCwd: '',
    boundTabTitle: '',
    boundTabId: '',
    currentTabId: '',
    autoRunDefault: false,
    autoRunAllowed: false,
    autoRunEnabled: false,
    twoStageMode: 'auto',
    twoStageEnabled: true,
    twoStageMinTokens: 4000,
    currentMode: 'coding',
    modeLabel: 'コーディング',
    supportedModes: ['coding', 'slide'],
    allowReorganize: null,
    patchHandoffMaxTabs: null,
    remainingAutoTabs: null,
    isAutoGeneratedTab: false,
    autoSplitActive: false,
    autoOrganizeMode: 'split',
    autoOrganizeAllowRename: false,
    autoOrganizeCurrentFileCount: 0,
    autoOrganizeTotalFileCount: 0,
    autoOrganizeBatchIndex: 0,
    autoSplitCurrentIndex: 0,
    autoSplitTotalCount: 0,
    autoSplitCurrentFile: '',
    configInferActive: false,
    configInferTargetFile: '',
    commandRunning: false,
    commandLabel: '',
    commandDetail: '',
    commandStartedAt: 0,
    commandCount: 0,
  };
  let bindingUi = null;
  let summaryPromptInsertInFlight = false;
  let autoBindSuppressed = false;
  let autoBindInFlight = false;
  let wasBridgeConnected = false;
  let bindingSyncSeq = 0;
  let latestBindingSyncSeq = 0;
  let unreachableStreak = 0;

  function isMonitoringActive() {
    return !hasBindingTransport || monitoringBound;
  }

  function isAutoRunEffectiveEnabled() {
    if (!autoRunAllowed) return false;
    return autoRunUserOverride !== null ? autoRunUserOverride : autoRunServerDefault;
  }

  const HANDOFF_STOP_SIGNAL = "[AISKEL-NO-DEFECTS]";
  const HANDOFF_STOP_SIGNALS = ["[AISKEL-NO-DEFECTS]", "[AISKEL-DONE]"];
  const HANDOFF_STOP_SIGNAL_ALT = HANDOFF_STOP_SIGNALS
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const HANDOFF_STOP_SIGNAL_LINE_RE = new RegExp(
    '^[ \\t]*(?:[-*•][ \\t]+)?\\**`?(?:' + HANDOFF_STOP_SIGNAL_ALT + ')`?\\**[ \\t。.]*$'
  );
  const HANDOFF_STOP_SIGNAL_TRAILING_RE = new RegExp(
    '(?:^|\\s)\\**(?:' + HANDOFF_STOP_SIGNAL_ALT + ')\\**[ \\t。.]*$'
  );
  const HANDOFF_STOP_EXAMPLE_HINT_RE = /(?:出力してください|出力せよ|記述せよ|ではなく|例[:：])/;
  const HANDOFF_FENCE_OPEN_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
  const PATCH_START_WITH_FLAG_RE = /^[ \t]*<{4,}(?:[ \t]+(-{0,2}(?:[rdwapb]|replace|del(?:ete)?|write|new|create|append|prepend|block)))?[ \t]*$/i;
  const PATCH_INVISIBLE_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const SINGLE_SECTION_PATCH_FLAGS = new Set([
    'd', 'del', 'delete',
    'w', 'write', 'new', 'create',
    'a', 'append',
    'p', 'prepend',
    'b', 'block',
  ]);

  function matchPatchStartLine(line) {
    if (!line) return null;
    const cleaned = String(line).replace(PATCH_INVISIBLE_CHARS_RE, '');
    const m = PATCH_START_WITH_FLAG_RE.exec(cleaned);
    if (!m) return null;
    const flag = m[1] ? m[1].replace(/^-+/, '').toLowerCase() : '';
    return {
      flag,
      allowSingleSection: SINGLE_SECTION_PATCH_FLAGS.has(flag),
    };
  }

  function findValidPatchLineIndices(lines) {
    const excluded = new Set();
    let i = 0;
    while (i < lines.length) {
      const startInfo = matchPatchStartLine(lines[i]);
      if (startInfo) {
        let hasMid = false;
        let endIdx = -1;
        for (let j = i + 1; j < lines.length; j += 1) {
          if (matchPatchStartLine(lines[j])) break;
          const cleanedLine = lines[j] ? String(lines[j]).replace(PATCH_INVISIBLE_CHARS_RE, '') : '';
          if (PATCH_MID_RE.test(cleanedLine)) {
            hasMid = true;
            continue;
          }
          if (PATCH_END_RE.test(cleanedLine)) {
            if (hasMid || startInfo.allowSingleSection) endIdx = j;
            break;
          }
        }
        if (endIdx !== -1) {
          for (let k = i; k <= endIdx; k += 1) excluded.add(k);
          i = endIdx + 1;
          continue;
        }
      }
      i += 1;
    }
    return excluded;
  }

  function stripTaskHandoffXmlOutsidePatches(text) {
    if (!text) return '';
    const raw = String(text);
    if (!/task_handoff|aiskel_handoff/i.test(raw)) return raw;
    const lines = raw.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const handoffTagRe = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
    if (patchIndices.size === 0) {
      return raw.replace(handoffTagRe, '');
    }
    const out = [];
    let buf = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (patchIndices.has(i)) {
        if (buf.length) {
          out.push(buf.join('\n').replace(handoffTagRe, ''));
          buf = [];
        }
        out.push(lines[i]);
      } else {
        buf.push(lines[i]);
      }
    }
    if (buf.length) {
      out.push(buf.join('\n').replace(handoffTagRe, ''));
    }
    return out.join('\n');
  }

  function extractTaskHandoffXmlOutsidePatches(text) {
    if (!text) return '';
    const raw = String(text);
    if (!/task_handoff|aiskel_handoff/i.test(raw)) return '';
    const lines = raw.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const segments = [];
    if (patchIndices.size === 0) {
      segments.push(raw);
    } else {
      let buf = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (patchIndices.has(i)) {
          if (buf.length) {
            segments.push(buf.join('\n'));
            buf = [];
          }
        } else {
          buf.push(lines[i]);
        }
      }
      if (buf.length) segments.push(buf.join('\n'));
    }
    const bodies = [];
    const seen = new Set();
    const handoffTagRe = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    for (const seg of segments) {
      let m = null;
      handoffTagRe.lastIndex = 0;
      while ((m = handoffTagRe.exec(seg)) !== null) {
        const body = String(m[2] || '').trim();
        if (body && !seen.has(body)) {
          seen.add(body);
          bodies.push(body);
        }
      }
    }
    if (!bodies.length) return '';
    return '<task_handoff>\n' + bodies.join('\n\n') + '\n</task_handoff>';
  }

  function hasPatchBlockInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const commitTagPattern = '(?:^|\\n)[ \\t]*<' + 'commit>[ \\t]*(?:\\n|$)';
    const structureHintRe = new RegExp(
      '(?:^|\\n)[ \\t]*(?:ファイルパス|File(?:\\s+path)?|Path|削除|移動|名前変更|リネーム|ファイル移動|move|mv|rename)[ \\t]*[:：]|' + commitTagPattern,
      'i'
    );
    const moveOnlyLineRe = /^[ \t]*(?:移動|名前変更|リネーム|ファイル移動|move|mv|rename)[ \t]*[:：][ \t]*.+?[ \t]*(?:->|=>)[ \t]*.+?[ \t]*$/im;
    const deleteOnlyLineRe = /^[ \t]*(?:(?:削除|delete|remove)[ \t]*:[ \t]*`?[A-Za-z0-9_\/.\-:\\]+`?(?:[ \t]*[\(\[]?(?:delete|remove|削除)[\)\]]?)?|(?:ファイルパス|File|ファイル)[ \t]*:[ \t]*`?[A-Za-z0-9_\/.\-:\\]+`?(?:[ \t]*[\(\[][ \t]*(?:delete|remove|削除)[ \t]*[\)\]]|[ \t]+(?:delete|remove|削除)))[ \t]*$/im;
    const { codeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const rawSrc of codeTexts.concat(bodyTexts)) {
      const src = stripTaskHandoffXmlOutsidePatches(rawSrc);
      if (!src || !structureHintRe.test(src)) continue;
      const lines = src.split(/\r?\n/);
      if (findValidPatchLineIndices(lines).size > 0) return true;
    }
    for (const rawSrc of codeTexts) {
      const src = stripTaskHandoffXmlOutsidePatches(rawSrc);
      if (src && (moveOnlyLineRe.test(src) || deleteOnlyLineRe.test(src))) return true;
    }
    const fullText = stripTaskHandoffXmlOutsidePatches(extractFullResponseText(turns));
    if (!fullText || !structureHintRe.test(fullText)) return false;
    if (findValidPatchLineIndices(fullText.split(/\r?\n/)).size > 0) return true;
    return new RegExp(commitTagPattern, 'i').test(fullText) && (moveOnlyLineRe.test(fullText) || deleteOnlyLineRe.test(fullText));
  }

  function hasUnclosedPatchStructure(text) {
    if (!text) return false;
    const lines = text.split(/\r?\n/);
    let inPatchBlock = false;
    for (const line of lines) {
      const cleaned = line ? String(line).replace(PATCH_INVISIBLE_CHARS_RE, '') : '';
      if (matchPatchStartLine(cleaned)) {
        inPatchBlock = true;
      } else if (PATCH_END_RE.test(cleaned)) {
        inPatchBlock = false;
      }
    }
    if (inPatchBlock) return true;
    const openCommitRe = new RegExp('(?:^|\\n)[ \\t]*<' + 'commit>(?:\\s|$)', 'i');
    const closeCommitRe = new RegExp('</' + 'commit>', 'i');
    if (openCommitRe.test(text) && !closeCommitRe.test(text)) {
      return true;
    }
    return false;
  }

  function hasIncompletePatchInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    if (!hasPatchBlockInTurns(turns)) return false;
    const { codeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const src of codeTexts.concat(bodyTexts)) {
      if (hasUnclosedPatchStructure(src)) return true;
    }
    return hasUnclosedPatchStructure(extractFullResponseText(turns));
  }

  function findExcludedStopSignalLineIndices(lines) {
    // パッチ内自己言及やコードブロック内例示による誤停止を防ぐため対象範囲を除外
    const excluded = findValidPatchLineIndices(lines);
    let fenceChar = '';
    let fenceLen = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (fenceChar) {
        excluded.add(i);
        const trimmed = line.trim();
        if (trimmed.length >= fenceLen) {
          let allSame = true;
          for (let k = 0; k < trimmed.length; k += 1) {
            if (trimmed[k] !== fenceChar) {
              allSame = false;
              break;
            }
          }
          if (allSame) {
            fenceChar = '';
            fenceLen = 0;
          }
        }
        continue;
      }
      const m = HANDOFF_FENCE_OPEN_RE.exec(line);
      if (m) {
        const marker = m[1];
        const info = m[2] || '';
        if (marker[0] === '~' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          excluded.add(i);
        }
      }
    }
    return excluded;
  }

  function hasHandoffStopSignalInText(text) {
    if (!text) return false;
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    if (!HANDOFF_STOP_SIGNALS.some((sig) => raw.includes(sig))) return false;
    const lines = raw.split(/\r?\n/);
    const excludedIndices = findExcludedStopSignalLineIndices(lines);
    let lastNonEmptyLine = '';
    for (let i = 0; i < lines.length; i += 1) {
      if (excludedIndices.has(i)) continue;
      if (HANDOFF_STOP_SIGNAL_LINE_RE.test(lines[i])) return true;
      if (lines[i].trim()) lastNonEmptyLine = lines[i];
    }
    if (
      lastNonEmptyLine &&
      HANDOFF_STOP_SIGNAL_TRAILING_RE.test(lastNonEmptyLine) &&
      !HANDOFF_STOP_EXAMPLE_HINT_RE.test(lastNonEmptyLine)
    ) {
      return true;
    }
    return false;
  }

  function hasHandoffStopSignalInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const { bodyTexts } = collectResponseTexts(turns);
    for (const src of bodyTexts) {
      if (hasHandoffStopSignalInText(src)) return true;
    }
    return hasHandoffStopSignalInText(extractFullResponseText(turns));
  }

  function hasCodeBlockInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const { codeTexts } = collectResponseTexts(turns);
    if (codeTexts.length > 0) return true;
    const fullText = extractFullResponseText(turns);
    return /^[ \t]*(?:`{3,}|~{3,})/m.test(fullText);
  }

  const PATCH_COMMIT_TAG_RE = new RegExp(
    '<' + 'commit(?:\\s[^>]*)?>([\\s\\S]*?)</' + 'commit>',
    'gi'
  );
  const PATCH_COMMIT_OPEN_LINE_RE = new RegExp('^[ \\t]*<' + 'commit(?:\\s[^>]*)?>', 'i');
  const PATCH_COMMIT_CLOSE_RE = new RegExp('</' + 'commit>', 'i');
  const UNCLOSED_HANDOFF_OPEN_LINE_RE = /^[ \t]*<(?:task_handoff|aiskel_handoff)(?:\s[^>]*)?>/i;
  const UNCLOSED_HANDOFF_CLOSE_RE = /<\/(?:task_handoff|aiskel_handoff)>/i;
  const INVISIBLE_DELIMITER_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const PATCH_MOVE_DIRECTIVE_RE = /^[ \t]*(?:移動|名前変更|リネーム|ファイル移動|move|mv|rename|ファイルパス|ファイル|File(?:[ \t]+path)?|Path)[ \t]*[:：][ \t]*(.+?)[ \t]*(?:->|=>)[ \t]*(.+?)[ \t]*$/i;
  const PATCH_DELETE_DIRECTIVE_RE = /^[ \t]*(?:削除|delete|remove)[ \t]*[:：][ \t]*(.+?)[ \t]*$/i;
  const PATCH_FILE_DIRECTIVE_RE = /^[ \t]*(?:ファイルパス|ファイル|File(?:[ \t]+path)?|Path)[ \t]*[:：][ \t]*(.+?)[ \t]*$/i;
  const PATCH_DELETE_SUFFIX_RE = /(?:[ \t]*[\(\[（【][ \t]*(?:delete|remove|削除)[ \t]*[\)\]）】]|[ \t]+(?:delete|remove|削除))[ \t]*$/i;
  const PATCH_CREATE_SUFFIX_RE = /[ \t]*[\(\[（【][ \t]*(?:新規作成|新規|作成|new|create|created)[ \t]*[\)\]）】][ \t]*$/i;
  const PATCH_TARGET_NODE_PAREN_SUFFIX_RE = /[ \t]*\([A-Za-z_][A-Za-z0-9_.]*\)[ \t]*$/;
  const PATCH_TARGET_NODE_COLON_SUFFIX_RE = /(\.[A-Za-z0-9_+-]{1,16}):[A-Za-z_][A-Za-z0-9_.]*$/;
  const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
    'makefile', 'dockerfile', 'jenkinsfile', 'procfile', 'rakefile', 'gemfile',
    'vagrantfile', 'justfile', 'brewfile', 'podfile', 'cartfile', 'fastfile',
    'license', 'licence', 'readme', 'changelog', 'authors', 'notice', 'copying',
    'codeowners', 'cname', 'build', 'workspace', 'todo', 'cmakelists',
  ]);
  const DISALLOWED_TARGET_LITERALS = new Set([
    'true', 'false', 'null', 'none', 'nil', 'undefined', 'yes', 'no', 'n/a', 'na',
    'なし', '不要', '未定', '完了',
  ]);

  function cleanPatchLineForScan(line) {
    return line ? String(line).replace(INVISIBLE_DELIMITER_CHARS_RE, '') : '';
  }

  function findNormalizedValidPatchLineIndices(lines) {
    const cleaned = lines.map(cleanPatchLineForScan);
    return findValidPatchLineIndices(cleaned);
  }

  function findFencedBlockRanges(lines, skipIndices) {
    const ranges = [];
    let fenceChar = '';
    let fenceLen = 0;
    let startIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (fenceChar) {
        const trimmed = line.trim();
        if (trimmed.length >= fenceLen) {
          let allSame = true;
          for (let k = 0; k < trimmed.length; k += 1) {
            if (trimmed[k] !== fenceChar) {
              allSame = false;
              break;
            }
          }
          if (allSame) {
            ranges.push({ start: startIdx, end: i, closed: true });
            fenceChar = '';
            fenceLen = 0;
            startIdx = -1;
          }
        }
        continue;
      }
      const m = HANDOFF_FENCE_OPEN_RE.exec(line);
      if (m) {
        const marker = m[1];
        const info = m[2] || '';
        if (marker[0] === '~' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          startIdx = i;
        }
      }
    }
    if (fenceChar && startIdx !== -1) {
      ranges.push({ start: startIdx, end: lines.length - 1, closed: false });
    }
    return ranges;
  }

  function findPatchBodyLineIndices(lines, fencedRanges, precomputedValid) {
    // 未閉じパッチは包含フェンス終端と<commit>前で打ち切り、後続本文の巻き込み消失を防ぐ
    const excluded = precomputedValid ? new Set(precomputedValid) : findNormalizedValidPatchLineIndices(lines);
    const getEnclosingFenceEnd = (lineIdx) => {
      if (!Array.isArray(fencedRanges) || !fencedRanges.length) return lines.length;
      for (const r of fencedRanges) {
        if (lineIdx > r.start && lineIdx < (r.closed ? r.end : lines.length)) {
          return r.closed ? r.end : lines.length;
        }
      }
      return lines.length;
    };
    let inUnclosed = false;
    let unclosedLimit = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      if (excluded.has(i)) {
        inUnclosed = false;
        continue;
      }
      const cleaned = cleanPatchLineForScan(lines[i]);
      if (inUnclosed) {
        if (i >= unclosedLimit || PATCH_COMMIT_OPEN_LINE_RE.test(cleaned)) {
          inUnclosed = false;
          continue;
        }
        excluded.add(i);
        if (PATCH_END_RE.test(cleaned)) {
          inUnclosed = false;
        }
        continue;
      }
      if (matchPatchStartLine(cleaned)) {
        inUnclosed = true;
        unclosedLimit = getEnclosingFenceEnd(i);
        excluded.add(i);
      }
    }
    return excluded;
  }

  function findCommitBlockLineIndices(lines, skipIndices) {
    const indices = new Set();
    let inCommit = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (inCommit) {
        indices.add(i);
        if (PATCH_COMMIT_CLOSE_RE.test(line)) {
          inCommit = false;
        }
        continue;
      }
      if (PATCH_COMMIT_OPEN_LINE_RE.test(line)) {
        indices.add(i);
        if (!PATCH_COMMIT_CLOSE_RE.test(line)) {
          inCommit = true;
        }
      }
    }
    return indices;
  }

  function findUnclosedHandoffLineIndices(lines, skipIndices) {
    const indices = new Set();
    let inHandoff = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (inHandoff) {
        indices.add(i);
        if (UNCLOSED_HANDOFF_CLOSE_RE.test(line)) {
          inHandoff = false;
        }
        continue;
      }
      if (UNCLOSED_HANDOFF_OPEN_LINE_RE.test(line)) {
        indices.add(i);
        if (!UNCLOSED_HANDOFF_CLOSE_RE.test(line)) {
          inHandoff = true;
        }
      }
    }
    return indices;
  }

  function isOffsetInsideInlineBackticks(str, offset) {
    const lineStart = offset > 0 ? (str.lastIndexOf('\n', offset - 1) + 1) : 0;
    let openLen = 0;
    let i = lineStart;
    while (i < offset) {
      if (str[i] === '`') {
        let run = 1;
        while (i + run < offset && str[i + run] === '`') run += 1;
        if (openLen === 0) {
          openLen = run;
        } else if (run === openLen) {
          openLen = 0;
        }
        i += run;
        continue;
      }
      i += 1;
    }
    return openLen > 0;
  }

  function cleanExtractedTargetPath(rawPath, options) {
    if (!rawPath) return '';
    const allowTrailingSlash = Boolean(options && options.allowTrailingSlash);
    const trimmedRaw = cleanPatchLineForScan(rawPath).trim();
    const wasQuoted =
      (trimmedRaw.startsWith('`') && trimmedRaw.endsWith('`')) ||
      (trimmedRaw.startsWith('"') && trimmedRaw.endsWith('"')) ||
      (trimmedRaw.startsWith("'") && trimmedRaw.endsWith("'"));
    let p = trimmedRaw
      .replace(/^`+/, '').replace(/`+$/, '').trim()
      .replace(/^["']/, '').replace(/["']$/, '').trim();
    if (!p || p.length > 300) return '';
    if (/[\r\n<>|*?。、！？「」『』（）【】；]/.test(p)) return '';
    if (p.includes('://')) return '';
    if (DISALLOWED_TARGET_LITERALS.has(p.toLowerCase())) return '';
    // 自然文やYAML/JSリテラルをファイルパスとして誤抽出しないようパス構造を検証する
    if (!wasQuoted && /\s/.test(p)) {
      if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(p) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(p) && !(allowTrailingSlash && /[\/\\]$/.test(p))) {
        return '';
      }
      if (!/[\/\\]/.test(p) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(p)) {
        return '';
      }
    }
    const normalized = p.replace(/\\/g, '/');
    const hasSlash = normalized.includes('/');
    const endsWithSlash = normalized.endsWith('/');
    if (endsWithSlash && !allowTrailingSlash) return '';
    const checkTarget = endsWithSlash ? normalized.replace(/\/+$/, '') : normalized;
    if (!checkTarget) return '';
    const baseName = checkTarget.split('/').pop() || '';
    if (!baseName) return '';
    if (!hasSlash) {
      const isDotfile = /^\.[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(baseName);
      const hasExt = /\.[A-Za-z0-9_+-]{1,16}$/.test(baseName) && baseName.indexOf('.') > 0;
      const isKnown = KNOWN_EXTENSIONLESS_FILENAMES.has(baseName.toLowerCase());
      if (!isDotfile && !hasExt && !isKnown) return '';
    } else if (!endsWithSlash && !wasQuoted && /\s/.test(baseName) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(baseName)) {
      return '';
    }
    return p;
  }

  function stripTargetNodeSuffix(rawPath) {
    if (!rawPath) return '';
    return String(rawPath)
      .replace(PATCH_TARGET_NODE_PAREN_SUFFIX_RE, '')
      .replace(PATCH_TARGET_NODE_COLON_SUFFIX_RE, '$1');
  }

  function parsePatchFileDirectiveLine(line) {
    if (!line) return null;
    const cleanedLine = cleanPatchLineForScan(line);
    const moveMatch = PATCH_MOVE_DIRECTIVE_RE.exec(cleanedLine);
    if (moveMatch) {
      const fromPath = cleanExtractedTargetPath(moveMatch[1]);
      const toPath = cleanExtractedTargetPath(moveMatch[2], { allowTrailingSlash: true });
      if (fromPath && toPath) {
        return { label: fromPath + ' -> ' + toPath, isMoveOrDelete: true };
      }
      return null;
    }
    const delMatch = PATCH_DELETE_DIRECTIVE_RE.exec(cleanedLine);
    if (delMatch) {
      const raw = stripTargetNodeSuffix(String(delMatch[1] || '').replace(PATCH_DELETE_SUFFIX_RE, ''));
      const delPath = cleanExtractedTargetPath(raw);
      if (delPath) {
        return { label: delPath + ' (削除)', isMoveOrDelete: true };
      }
      return null;
    }
    const fileMatch = PATCH_FILE_DIRECTIVE_RE.exec(cleanedLine);
    if (fileMatch) {
      const rawVal = String(fileMatch[1] || '');
      const isDelete = PATCH_DELETE_SUFFIX_RE.test(rawVal);
      const stripped = stripTargetNodeSuffix(
        rawVal
          .replace(PATCH_DELETE_SUFFIX_RE, '')
          .replace(PATCH_CREATE_SUFFIX_RE, '')
      );
      const filePath = cleanExtractedTargetPath(stripped);
      if (!filePath) return null;
      return {
        label: isDelete ? (filePath + ' (削除)') : filePath,
        isMoveOrDelete: isDelete,
      };
    }
    return null;
  }

  function extractPatchCommitMessage(text) {
    if (!text) return '';
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const commitHintRe = new RegExp('<' + 'commit(?:\\s|>)', 'i');
    if (!commitHintRe.test(raw)) return '';
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchIndices = findPatchBodyLineIndices(lines, ranges, validPatchLines);
    const segments = [];
    if (patchIndices.size === 0) {
      segments.push(raw);
    } else {
      let buf = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (patchIndices.has(i)) {
          if (buf.length) {
            segments.push(buf.join('\n'));
            buf = [];
          }
        } else {
          buf.push(lines[i]);
        }
      }
      if (buf.length) segments.push(buf.join('\n'));
    }
    let lastMsg = '';
    for (const seg of segments) {
      let m = null;
      PATCH_COMMIT_TAG_RE.lastIndex = 0;
      while ((m = PATCH_COMMIT_TAG_RE.exec(seg)) !== null) {
        if (isOffsetInsideInlineBackticks(seg, m.index)) continue;
        const body = String(m[1] || '').trim();
        if (body) lastMsg = body;
      }
    }
    return lastMsg;
  }

  function extractPatchTargetFiles(text) {
    if (!text) return [];
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchBodyLines = findPatchBodyLineIndices(lines, ranges, validPatchLines);
    const commitLines = findCommitBlockLineIndices(lines, patchBodyLines);
    const outFiles = [];
    const seen = new Set();

    const scanLineIndices = (indices) => {
      let hasPatchBody = false;
      let hasCommit = false;
      let hasMoveOrDelete = false;
      const found = [];
      for (const idx of indices) {
        if (patchBodyLines.has(idx)) {
          hasPatchBody = true;
          continue;
        }
        if (commitLines.has(idx)) {
          hasCommit = true;
          continue;
        }
        const directive = parsePatchFileDirectiveLine(lines[idx]);
        if (directive) {
          if (directive.isMoveOrDelete) hasMoveOrDelete = true;
          found.push(directive.label);
        }
      }
      if (hasPatchBody || hasCommit || hasMoveOrDelete) {
        for (const label of found) {
          if (!seen.has(label)) {
            seen.add(label);
            outFiles.push(label);
          }
        }
      }
    };

    if (ranges.length > 0) {
      const fencedSet = new Set();
      for (const r of ranges) {
        for (let i = r.start; i <= r.end; i += 1) fencedSet.add(i);
        const innerStart = r.start + 1;
        const innerEnd = r.closed ? (r.end - 1) : r.end;
        const innerIndices = [];
        for (let i = innerStart; i <= innerEnd; i += 1) innerIndices.push(i);
        scanLineIndices(innerIndices);
      }
      const outsideIndices = [];
      let hasOutsideEvidence = false;
      for (let i = 0; i < lines.length; i += 1) {
        if (fencedSet.has(i)) continue;
        outsideIndices.push(i);
        if (patchBodyLines.has(i) || commitLines.has(i)) hasOutsideEvidence = true;
      }
      if (hasOutsideEvidence) {
        scanLineIndices(outsideIndices);
      }
    } else {
      const allIndices = [];
      for (let i = 0; i < lines.length; i += 1) allIndices.push(i);
      scanLineIndices(allIndices);
    }
    return outFiles;
  }

  function extractReasonTextFromResponse(text) {
    if (!text) return '';
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchBodyLines = findPatchBodyLineIndices(lines, ranges, validPatchLines);
    const commitLines = findCommitBlockLineIndices(lines, patchBodyLines);
    const fencedLines = new Set();
    for (const r of ranges) {
      for (let i = r.start; i <= r.end; i += 1) fencedLines.add(i);
    }
    const skipForUnclosedHandoff = new Set([...patchBodyLines, ...fencedLines]);
    const unclosedHandoffLines = findUnclosedHandoffLineIndices(lines, skipForUnclosedHandoff);
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (patchBodyLines.has(i) || commitLines.has(i) || fencedLines.has(i) || unclosedHandoffLines.has(i)) {
        continue;
      }
      const line = lines[i];
      if (HANDOFF_STOP_SIGNAL_LINE_RE.test(cleanPatchLineForScan(line))) continue;
      if (parsePatchFileDirectiveLine(line)) continue;
      kept.push(line);
    }
    const joined = kept.join('\n');
    const withoutInlineCommit = joined.replace(PATCH_COMMIT_TAG_RE, (match, _body, offset) => (
      isOffsetInsideInlineBackticks(joined, offset) ? match : ''
    ));
    return withoutInlineCommit
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractAiActionSummaryFromText(text) {
    if (!text) {
      return { reasonText: '', targetFiles: [], commitMessage: '' };
    }
    const raw = String(text);
    return {
      reasonText: extractReasonTextFromResponse(raw),
      targetFiles: extractPatchTargetFiles(raw),
      commitMessage: extractPatchCommitMessage(raw),
    };
  }

  function extractAiActionSummaryFromTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) {
      return { reasonText: '', targetFiles: [], commitMessage: '' };
    }
    const hasNonCodeExtractor = typeof extractNonCodeResponseText === 'function';
    const nonCodeText = hasNonCodeExtractor ? extractNonCodeResponseText(turns) : '';
    let reasonText = extractReasonTextFromResponse(nonCodeText);
    const { codeTexts } = collectResponseTexts(turns);
    const targetFiles = [];
    const seenFiles = new Set();
    let commitMessage = '';
    for (const src of codeTexts) {
      const files = extractPatchTargetFiles(src);
      for (const fileLabel of files) {
        if (!seenFiles.has(fileLabel)) {
          seenFiles.add(fileLabel);
          targetFiles.push(fileLabel);
        }
      }
      const msg = extractPatchCommitMessage(src);
      if (msg) commitMessage = msg;
    }
    // DOMコード除外済みで空の応答をfullTextへフォールバックすると裸<pre>のコードが漏洩するため抑止する
    const needReasonFallback = !hasNonCodeExtractor && !reasonText;
    if (needReasonFallback || !targetFiles.length || !commitMessage) {
      const fullText = extractFullResponseText(turns);
      if (needReasonFallback) {
        reasonText = extractReasonTextFromResponse(fullText);
      }
      if (!targetFiles.length) {
        for (const fileLabel of extractPatchTargetFiles(fullText)) {
          if (!seenFiles.has(fileLabel)) {
            seenFiles.add(fileLabel);
            targetFiles.push(fileLabel);
          }
        }
      }
      if (!commitMessage) {
        commitMessage = extractPatchCommitMessage(fullText);
      }
    }
    return { reasonText, targetFiles, commitMessage };
  }

  const MONITOR_COPY_SUBCOMMANDS = ["c", "copy", "cp", "-c", "--copy"];
  const MONITOR_EXPLORE_SUBCOMMANDS = ["deps", "find", "refs", "outline"];
  const MONITOR_COPY_SUBCOMMAND_SET = new Set(MONITOR_COPY_SUBCOMMANDS.map((s) => String(s).toLowerCase()));
  const MONITOR_EXPLORE_SUBCOMMAND_SET = new Set(MONITOR_EXPLORE_SUBCOMMANDS.map((s) => String(s).toLowerCase()));
  const MONITOR_ALLOWED_SUBCOMMANDS_ALT = MONITOR_COPY_SUBCOMMANDS
    .concat(MONITOR_EXPLORE_SUBCOMMANDS)
    .map((s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const MONITOR_COMMAND_PREFIX_RE = new RegExp(
    '^(?:aiskel|skelify)\\s+(?:' + MONITOR_ALLOWED_SUBCOMMANDS_ALT + ')(?:\\s+|$)',
    'i'
  );
  const MONITOR_FORBIDDEN_SHELL_META_RE = /[;&|`$<>\r\n]/;
  const MONITOR_FENCE_BOUNDARY_RE = /^(?:`{3,}|~{3,})/;
  const MONITOR_TASK_HANDOFF_INLINE_RE = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
  const MONITOR_PROSE_PUNCT_RE = /[。、！？「」『』（）]/;
  const MONITOR_HIRAGANA_RE = /[\u3040-\u309f]/;
  const MONITOR_PATH_HINT_RE = /[/\\:.]/;
  const MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW = {
    "copy": ["--dependencies", "--deps", "--no-error-clipboard", "--no-focus", "--no-paste", "-d"],
    "deps": ["--both", "--external", "--no-error-clipboard", "--no-focus", "--no-paste", "--reverse", "-b", "-e", "-r"],
    "find": ["--case-sensitive", "--no-error-clipboard", "--no-focus", "--no-paste", "--regex", "-E", "-r", "-s"],
    "refs": ["--no-error-clipboard", "--no-focus", "--no-paste"],
    "outline": ["--all", "--compact", "--force", "--include-private", "--no-cache", "--no-compact", "--no-error-clipboard", "--no-focus", "--no-paste", "--private", "-a"]
  };
  const MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW = {
    "copy": ["--max-chars"],
    "deps": ["--depth", "--max-chars", "-d"],
    "find": ["--limit", "--max-chars", "--max-results", "--max-snippet-chars", "--path", "-n", "-p"],
    "refs": ["--limit", "--max-chars", "--max-results", "--max-snippet-chars", "--path", "-n", "-p"],
    "outline": ["--limit", "--max-chars", "--max-files", "-n"]
  };
  const MONITOR_SUBCOMMAND_BOOL_FLAGS = {};
  const MONITOR_SUBCOMMAND_VALUE_FLAGS = {};
  Object.keys(MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW).forEach((kind) => {
    MONITOR_SUBCOMMAND_BOOL_FLAGS[kind] = new Set(MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW[kind] || []);
  });
  Object.keys(MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW).forEach((kind) => {
    MONITOR_SUBCOMMAND_VALUE_FLAGS[kind] = new Set(MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW[kind] || []);
  });

  function normalizeSubcommandKind(rawSubcmd) {
    const lowered = String(rawSubcmd || '').toLowerCase();
    if (MONITOR_COPY_SUBCOMMAND_SET.has(lowered)) return 'copy';
    if (MONITOR_EXPLORE_SUBCOMMAND_SET.has(lowered)) return lowered;
    return null;
  }

  function unwrapSingleOuterBacktick(token) {
    const s = String(token || '');
    if (s.length >= 2 && s.startsWith('`') && s.endsWith('`') && !s.slice(1, -1).includes('`')) {
      return s.slice(1, -1);
    }
    return s;
  }

  function unwrapInlineBacktickLine(line) {
    const trimmed = String(line || '').trim();
    const wrappedTicks = /^`+([^`\r\n]+)`+$/.exec(trimmed);
    return wrappedTicks ? wrappedTicks[1].trim() : trimmed;
  }

  function isPlaceholderOrEllipsis(token) {
    const s = unwrapSingleOuterBacktick(token).trim();
    if (!s) return true;
    if (s === '...' || s === '…') {
      return true;
    }
    if ((s.startsWith('<') && s.includes('>')) || /:<[^<>\s]+>/.test(s)) {
      return true;
    }
    return false;
  }

  function isProseToken(token) {
    const s = unwrapSingleOuterBacktick(token).trim();
    // 日本語パスやオプション記号を誤除外しないようPython側(_is_prose_token)と基準を統一
    if (!s || s.startsWith('-') || MONITOR_PATH_HINT_RE.test(s) || /^[\x00-\x7f]+$/.test(s)) {
      return false;
    }
    return MONITOR_PROSE_PUNCT_RE.test(s) || MONITOR_HIRAGANA_RE.test(s);
  }

  function scanCommandTokenEntries(line) {
    const src = String(line || '');
    if (src.includes('\r') || src.includes('\n')) return [];
    const entries = [];
    let buf = '';
    let rawBuf = '';
    let tokenStarted = false;
    let quoted = false;
    let inQuote = null;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inQuote !== null) {
        rawBuf += ch;
        if (ch === inQuote) {
          inQuote = null;
        } else {
          buf += ch;
        }
        continue;
      }
      if (ch === '\'' || ch === '"') {
        inQuote = ch;
        tokenStarted = true;
        quoted = true;
        rawBuf += ch;
        continue;
      }
      if (/\s/.test(ch)) {
        if (tokenStarted) {
          entries.push({ value: buf, quoted, raw: rawBuf });
          buf = '';
          rawBuf = '';
          tokenStarted = false;
          quoted = false;
        }
        continue;
      }
      if (ch === '#' && !tokenStarted) {
        break;
      }
      buf += ch;
      rawBuf += ch;
      tokenStarted = true;
    }
    if (tokenStarted) {
      entries.push({ value: buf, quoted, raw: rawBuf });
    }
    return entries;
  }

  function scanCommandTokens(line) {
    return scanCommandTokenEntries(line).map((entry) => entry.value);
  }

  function hasUnquotedForbiddenShellMeta(commandLine) {
    const src = String(commandLine || '');
    let inQuote = null;
    let prevIsSpace = true;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inQuote !== null) {
        if (ch === inQuote) inQuote = null;
        prevIsSpace = false;
        continue;
      }
      if (ch === '\'' || ch === '"') {
        inQuote = ch;
        prevIsSpace = false;
        continue;
      }
      if (ch === '#' && prevIsSpace) {
        break;
      }
      if (MONITOR_FORBIDDEN_SHELL_META_RE.test(ch)) {
        return true;
      }
      prevIsSpace = /\s/.test(ch);
    }
    return false;
  }

  function trimTrailingProseFromCommand(commandLine) {
    if (hasUnquotedForbiddenShellMeta(commandLine)) {
      return commandLine;
    }
    const entries = scanCommandTokenEntries(commandLine);
    if (entries.length < 3) return commandLine;
    const first = entries[0].value.toLowerCase();
    if (first !== 'aiskel' && first !== 'skelify') return commandLine;
    const cmdKind = normalizeSubcommandKind(entries[1].value);
    if (!cmdKind) return commandLine;
    const valueFlags = MONITOR_SUBCOMMAND_VALUE_FLAGS[cmdKind] || new Set();
    let endIdx = entries.length;
    while (endIdx > 2) {
      const cand = entries[endIdx - 1];
      if (endIdx - 2 >= 2 && valueFlags.has(entries[endIdx - 2].value)) {
        break;
      }
      if (isProseToken(cand.value) && !cand.quoted) {
        endIdx -= 1;
        continue;
      }
      break;
    }
    if (endIdx === entries.length) return commandLine;
    if (endIdx <= 2) return '';
    return entries.slice(0, endIdx).map((entry) => entry.raw).join(' ');
  }

  function hasValidCommandArguments(line, options) {
    if (!MONITOR_COMMAND_PREFIX_RE.test(line)) return false;
    const entries = scanCommandTokenEntries(line);
    if (entries.length < 2) return false;
    const first = entries[0].value.toLowerCase();
    if (first !== 'aiskel' && first !== 'skelify') return false;
    const cmdKind = normalizeSubcommandKind(entries[1].value);
    if (!cmdKind) return false;

    const allowBareOutline = !(options && options.allowBareOutline === false);
    const boolFlags = MONITOR_SUBCOMMAND_BOOL_FLAGS[cmdKind] || new Set();
    const valueFlags = MONITOR_SUBCOMMAND_VALUE_FLAGS[cmdKind] || new Set();
    const valueFlagPrefixes = [];
    valueFlags.forEach((flag) => {
      if (flag.startsWith('--')) valueFlagPrefixes.push(flag + '=');
    });
    const matchesValueFlagPrefix = (tok) => valueFlagPrefixes.some((prefix) => tok.startsWith(prefix));

    if (cmdKind === 'outline') {
      if (entries.length === 2) return allowBareOutline;
      let i = 2;
      while (i < entries.length) {
        const entry = entries[i];
        const tok = unwrapSingleOuterBacktick(entry.value);
        if (!tok) {
          i += 1;
          continue;
        }
        if (boolFlags.has(tok)) {
          i += 1;
          continue;
        }
        if (matchesValueFlagPrefix(tok)) {
          const eqVal = unwrapSingleOuterBacktick(tok.slice(tok.indexOf('=') + 1).trim());
          if (isPlaceholderOrEllipsis(eqVal)) return false;
          i += 1;
          continue;
        }
        if (valueFlags.has(tok)) {
          if (i + 1 < entries.length && isPlaceholderOrEllipsis(unwrapSingleOuterBacktick(entries[i + 1].value))) {
            return false;
          }
          i += 2;
          continue;
        }
        if (tok.startsWith('-')) {
          i += 1;
          continue;
        }
        if (isPlaceholderOrEllipsis(tok) || (isProseToken(tok) && !entry.quoted)) {
          return false;
        }
        i += 1;
      }
      return true;
    }

    if (entries.length < 3) return false;

    let queryCapturedAfterDash = false;
    let hasTarget = false;
    let i = 2;
    while (i < entries.length) {
      const entry = entries[i];
      const tok = unwrapSingleOuterBacktick(entry.value);
      if (!tok) {
        i += 1;
        continue;
      }
      // findで--直後に検索クエリを1つ取得した後は後続オプションも通常解析へ戻す
      if (tok === '--' && cmdKind === 'find' && !queryCapturedAfterDash) {
        if (i + 1 >= entries.length) return false;
        const qTok = unwrapSingleOuterBacktick(entries[i + 1].value);
        if (!qTok || isPlaceholderOrEllipsis(qTok)) return false;
        queryCapturedAfterDash = true;
        i += 2;
        continue;
      }
      if (boolFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (matchesValueFlagPrefix(tok)) {
        const eqVal = unwrapSingleOuterBacktick(tok.slice(tok.indexOf('=') + 1).trim());
        if (isPlaceholderOrEllipsis(eqVal)) return false;
        i += 1;
        continue;
      }
      if (valueFlags.has(tok)) {
        if (i + 1 < entries.length && isPlaceholderOrEllipsis(unwrapSingleOuterBacktick(entries[i + 1].value))) {
          return false;
        }
        i += 2;
        continue;
      }
      if (tok.startsWith('-')) {
        i += 1;
        continue;
      }
      if (isPlaceholderOrEllipsis(tok)) {
        i += 1;
        continue;
      }
      if (isProseToken(tok) && !(cmdKind === 'find' && entry.quoted)) {
        i += 1;
        continue;
      }
      hasTarget = true;
      i += 1;
    }
    return hasTarget || queryCapturedAfterDash;
  }

  function hasCopyTargetArgument(line) {
    return hasValidCommandArguments(line);
  }

  function extractCommandsFromBlock(blockText, options) {
    if (!blockText) return [];
    const cleanedBlock = stripTaskHandoffXmlOutsidePatches(blockText);
    const lines = cleanedBlock.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const found = [];
    let i = 0;
    while (i < lines.length) {
      if (patchIndices.has(i)) {
        i += 1;
        continue;
      }
      const lineWithoutInlineXml = lines[i].replace(MONITOR_TASK_HANDOFF_INLINE_RE, '');
      let line = unwrapInlineBacktickLine(lineWithoutInlineXml.replace(/^\s*(?:[$>]\s+)?/, ''));
      if (!line || line.startsWith('#')) {
        i += 1;
        continue;
      }
      // 末尾バックスラッシュ継続行を安全に1行へ結合して途中途切れを防止
      if (MONITOR_COMMAND_PREFIX_RE.test(line)) {
        while (line.endsWith(' \\') && (i + 1) < lines.length) {
          const nextIdx = i + 1;
          if (patchIndices.has(nextIdx)) break;
          const nextRaw = lines[nextIdx].replace(MONITOR_TASK_HANDOFF_INLINE_RE, '').trim();
          if (
            !nextRaw ||
            nextRaw.startsWith('#') ||
            MONITOR_FENCE_BOUNDARY_RE.test(nextRaw) ||
            MONITOR_COMMAND_PREFIX_RE.test(nextRaw)
          ) {
            break;
          }
          line = line.slice(0, -1).trimEnd() + ' ' + nextRaw;
          i = nextIdx;
        }
        line = trimTrailingProseFromCommand(line);
      }
      if (line && hasValidCommandArguments(line, options)) {
        found.push(line);
      }
      i += 1;
    }
    return found;
  }

  function extractLatestCommands(turns) {
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    const unique = [];
    const seen = new Set();
    const collectFrom = (sources, options) => {
      for (const src of sources) {
        for (const cmd of extractCommandsFromBlock(src, options)) {
          if (!seen.has(cmd)) {
            seen.add(cmd);
            unique.push(cmd);
          }
        }
      }
    };
    collectFrom(codeTexts);
    // 文中の説明言及(`aiskel outline`)での誤検知を防ぎつつ引数付きインラインコマンドは維持する
    collectFrom(inlineCodeTexts, { allowBareOutline: false });
    collectFrom(bodyTexts);
    return unique;
  }

  function hasApplyCommandInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const applyLineRe = /^(?:aiskel|skelify)\s+(?:a|apply)(?:\s+(?:-[A-Za-z]|--[A-Za-z0-9-]+))*\s*$/i;
    const applyInlineRe = /(?:^|\s|`)(?:aiskel|skelify)\s+(?:a|apply)(?:\s+(?:-[A-Za-z]|--[A-Za-z0-9-]+))*(?:\s|$|`|[。.,、])/i;
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const src of inlineCodeTexts) {
      const cleanedInline = String(src || '').replace(/^\s*(?:[$>]\s+)?/, '').trim();
      if (cleanedInline && applyLineRe.test(cleanedInline)) return true;
    }
    for (const src of codeTexts.concat(bodyTexts)) {
      if (!src) continue;
      const lines = src.split(/\r?\n/);
      const patchIndices = findValidPatchLineIndices(lines);
      for (let i = 0; i < lines.length; i += 1) {
        if (patchIndices.has(i)) continue;
        const cleaned = lines[i].replace(/^\s*(?:[$>]\s+)?/, '').trim();
        if (!cleaned || cleaned.startsWith('#')) continue;
        if (applyInlineRe.test(cleaned)) return true;
      }
    }
    return false;
  }

  function _parseDiscoveryDirsMatchList(sourceText) {
    const re = /<dirs>\s*([\s\S]*?)\s*<\/dirs>/gi;
    const dummySet = new Set(['...', '…', 'path/to/dir1', 'path/to/dir2', 'path/to/dir', 'path/to/file.py']);
    let match = null;
    let lastValid = [];
    while ((match = re.exec(sourceText)) !== null) {
      const items = [];
      const lines = (match[1] || '').split(/\r?\n/);
      for (const line of lines) {
        for (const part of line.split(',')) {
          const cleaned = part
            .replace(/^[ \t`'"\-•*]+/, '')
            .replace(/[ \t`'"]+$/, '')
            .trim();
          if (!cleaned || dummySet.has(cleaned.toLowerCase())) continue;
          if (cleaned.startsWith('<') && cleaned.endsWith('>')) continue;
          if (!items.includes(cleaned)) items.push(cleaned);
        }
      }
      if (items.length) lastValid = items;
    }
    return lastValid;
  }

  function extractDiscoveryDirsFromText(text) {
    if (!text) return [];
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const scrubbed = raw.replace(/<task>\s*[\s\S]*?\s*<\/task>/gi, '');
    const outerValid = _parseDiscoveryDirsMatchList(scrubbed);
    if (outerValid.length) return outerValid;
    return _parseDiscoveryDirsMatchList(raw);
  }

  function hasDiscoveryDirectiveInTurns(turns, options) {
    if (!Array.isArray(turns) || !turns.length) return false;
    if (hasHandoffStopSignalInTurns(turns)) return false;
    const isDiscoveryCtx = Boolean(options && options.discoveryContext);
    const fullText = extractFullResponseText(turns);
    // 1度目探索では<task>内の例示より<dirs>存在を優先検証し、パッチブロック誤爆を防ぐ
    if (!isDiscoveryCtx) {
      if (hasPatchBlockInTurns(turns)) return false;
      if (extractLatestCommands(turns).length > 0) return false;
    } else {
      const outsideTaskText = String(fullText || '').replace(/<task>\s*[\s\S]*?\s*<\/task>/gi, '');
      const hasOuterPatch = findValidPatchLineIndices(outsideTaskText.split(/\r?\n/)).size > 0;
      if (hasOuterPatch) return false;
    }
    return extractDiscoveryDirsFromText(fullText).length > 0;
  }

  function extractSingleTurnText(turn) {
    if (!turn) return '';
    const tagSelector = 'task_handoff, aiskel_handoff, task, dirs, ai_directory_index, ai_architecture_bundle, ms-code-block, code-block, pre, h1, h2, h3, h4, h5, h6';
    const chunks = Array.from(turn.querySelectorAll('ms-text-chunk'));
    if (chunks.length) {
      const parts = [];
      for (const chunk of chunks) {
        let txt = '';
        // XMLタグ・Markdown見出し・コードブロックを復元しマーカー誤検知を防止
        if (typeof serializeResponseNode === 'function' && chunk.querySelector(tagSelector)) {
          txt = serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim();
        } else {
          txt = (chunk.innerText || chunk.textContent || '').trim();
        }
        if (txt) parts.push(txt);
      }
      if (parts.length) return parts.join('\n\n');
    }
    if (turn.matches && turn.matches('user-query')) {
      const queryRoot = turn.querySelector('.query-text') || turn.querySelector('user-query-content') || turn;
      if (typeof serializeResponseNode === 'function') {
        const serialized = serializeResponseNode(queryRoot).replace(/\n{3,}/g, '\n\n').trim();
        if (serialized) return serialized;
      }
      return (queryRoot.innerText || queryRoot.textContent || '').trim();
    }
    if (typeof getGeminiTopResponseChunks === 'function' && turn.matches && turn.matches('model-response')) {
      const geminiChunks = getGeminiTopResponseChunks(turn);
      if (geminiChunks.length) {
        const parts = [];
        for (const chunk of geminiChunks) {
          const txt = typeof serializeResponseNode === 'function'
            ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
            : (chunk.innerText || chunk.textContent || '').trim();
          if (txt) parts.push(txt);
        }
        if (parts.length) return parts.join('\n\n');
      }
      if (typeof extractFallbackModelTurnText === 'function') {
        return extractFallbackModelTurnText(turn);
      }
    }
    if (typeof serializeResponseNode === 'function' && turn.querySelector(tagSelector)) {
      const serialized = serializeResponseNode(turn).replace(/\n{3,}/g, '\n\n').trim();
      if (serialized) return serialized;
    }
    return (turn.innerText || turn.textContent || '').trim();
  }

  function stripFencedCodeForMarker(text) {
    const lines = String(text || '').split(/\r?\n/);
    const excluded = findExcludedStopSignalLineIndices(lines);
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (!excluded.has(i)) kept.push(lines[i]);
    }
    return kept.join('\n');
  }

  function hasSlidePromptMarker(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    if (/^[ \t]*===[ \t]*スライドデータJSON（[^）\r\n]+）出力・更新ルール[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*Role:[ \t]*エキスパート・プレゼンテーションデザイナー/m.test(nonCode) && /^[ \t]*===[ \t]*プロジェクト概要[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    return false;
  }

  function hasDiscoveryPromptMarker(text) {
    if (!text) return false;
    // aiskel c 等でコードブロック内に貼られた自己言及文字列での誤発火を防ぐ
    const nonCode = stripFencedCodeForMarker(text);
    // AI Studioの単一改行段落結合で [AISKEL-DISCOVERY] Role: ... と連結された場合も確実に検知
    if (/^[ \t]*\[AISKEL-DISCOVERY\](?=$|\s)/m.test(nonCode)) return true;
    // スライドプロンプト埋め込みのディレクトリインデックスを2段階探索と誤認しない
    if (hasSlidePromptMarker(text)) return false;
    if (/<ai_directory_index>/i.test(nonCode)) return true;
    if (/^[ \t]*# Directory Index\b/m.test(nonCode) && /^[ \t]*## Directories\b/m.test(nonCode)) return true;
    if (/Role:[ \t]*エキスパートソフトウェアエンジニア（調査・設計フェーズ）/.test(nonCode) && /=== 厳守事項 ===/.test(nonCode)) return true;
    return false;
  }

  function hasDiscoveryRetryErrorMarker(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    return /^[ \t]*=== (?:指定ディレクトリ解決エラー|探索出力フォーマットエラー（<task> \/ <dirs> 未出力）) ===/m.test(nonCode);
  }

  function extractDiscoveryUserPromptText(ctx) {
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return '';
    const texts = ctx.userTurns.map((t) => extractSingleTurnText(t));
    let startIdx = -1;
    for (let i = texts.length - 1; i >= 0; i -= 1) {
      if (hasDiscoveryPromptMarker(texts[i])) {
        startIdx = i;
        break;
      }
    }
    if (startIdx === -1) {
      return texts[texts.length - 1] || '';
    }
    // エラー再送ターンを除き元の探索要求とユーザー追記のみを保持する
    const kept = [];
    for (let i = startIdx; i < texts.length; i += 1) {
      const t = texts[i];
      if (!t) continue;
      if (i > startIdx && hasDiscoveryRetryErrorMarker(t)) continue;
      kept.push(t);
    }
    return kept.join('\n\n').trim();
  }

  function isSecondStageDiscoveryHandoffText(text) {
    if (!text) return false;
    const nonCode = stripFencedCodeForMarker(text);
    return /^[ \t]*=== (?:ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?) ===[ \t]*$/m.test(nonCode);
  }

  function isDiscoveryUserContext(ctx) {
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return false;
    if (ctx.userTurns.some((t) => isSecondStageDiscoveryHandoffText(extractSingleTurnText(t)))) {
      return false;
    }
    if (ctx.userTurns.some((t) => hasSlidePromptMarker(extractSingleTurnText(t)))) {
      return false;
    }
    if (ctx.userTurns.some((t) => hasDiscoveryPromptMarker(extractSingleTurnText(t)))) {
      return true;
    }
    if (typeof getActiveSummaryPromptPatternForThread === 'function') {
      return getActiveSummaryPromptPatternForThread() === 'discovery';
    }
    return false;
  }

  function isStrictDiscoveryTurnContext(ctx) {
    if (!isDiscoveryUserContext(ctx)) return false;
    if (ctx.userTurns.length <= 1) return true;
    const lastUserText = extractSingleTurnText(ctx.userTurns[ctx.userTurns.length - 1]);
    return hasDiscoveryPromptMarker(lastUserText) || hasDiscoveryRetryErrorMarker(lastUserText);
  }

  const ZERO_CLIP_RE = /^rect\(\s*0(?:px)?(?:,\s*|\s+)0(?:px)?(?:,\s*|\s+)0(?:px)?(?:,\s*|\s+)0(?:px)?\s*\)$/i;
  const HIDDEN_CLIP_PATH_RE = /^inset\(\s*(?:50|100)%(?:\s+(?:50|100)%){0,3}\s*\)$/i;

  function isStyleOpacityOrClipHidden(style) {
    if (!style || style.display === 'contents') return false;
    const op = (style.opacity === '' || style.opacity == null) ? 1 : parseFloat(style.opacity);
    if (!Number.isNaN(op) && op <= 0.01) return true;
    if (style.clip && ZERO_CLIP_RE.test(String(style.clip).trim())) return true;
    if (style.clipPath && HIDDEN_CLIP_PATH_RE.test(String(style.clipPath).trim())) return true;
    return false;
  }

  function hasVisuallyHiddenAncestor(el) {
    // 非継承のopacity:0やclipで親側が隠すUI要素を可視扱いしない
    let anc = el && el.parentElement;
    while (anc && anc.nodeType === 1 && anc !== document.documentElement) {
      const ancStyle = window.getComputedStyle(anc);
      if (ancStyle && (ancStyle.display === 'none' || isStyleOpacityOrClipHidden(ancStyle))) {
        return true;
      }
      anc = anc.parentElement;
    }
    return false;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    // スクリーンリーダー用隠し領域・ライブアナウンサー・Quillクリップボードを不可視扱い
    if (el.closest('[hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element, .sr-only, .visually-hidden, .ql-clipboard')) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    if (isStyleOpacityOrClipHidden(style) || hasVisuallyHiddenAncestor(el)) return false;
    // display:contents/inlineは自身Rectが0でも子要素・子テキストで可視性を判定
    if (style.display === 'contents') {
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1 && isElementVisible(child)) return true;
        if (child.nodeType === 3 && (child.nodeValue || '').trim() && typeof document.createRange === 'function') {
          try {
            const range = document.createRange();
            range.selectNodeContents(child);
            const textRect = range.getBoundingClientRect();
            if (textRect.width > 0 && textRect.height > 0) return true;
          } catch (_e) {}
        }
      }
      return false;
    }
    const rects = el.getClientRects();
    if (rects && rects.length > 0) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    if (style.display === 'inline') {
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        if (isElementVisible(child)) return true;
      }
    }
    return false;
  }

  function isIconElementVisible(icon, stopAtEl) {
    if (!icon || !icon.isConnected) return false;
    // mat-icon等はaria-hidden="true"を標準付与するため装飾アイコン自体のaria-hiddenのみ除外
    const isDecorativeIcon = Boolean(
      icon.matches &&
      icon.matches('mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols')
    );
    if (!isDecorativeIcon) {
      return isElementVisible(icon);
    }
    let cur = icon;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return false;
      if (cur !== icon && cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return false;
      if (cur.matches && cur.matches('.cdk-visually-hidden, .cdk-live-announcer-element, .sr-only, .visually-hidden, .ql-clipboard')) {
        return false;
      }
      const st = window.getComputedStyle(cur);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || isStyleOpacityOrClipHidden(st)) {
        return false;
      }
      if (cur === stopAtEl) break;
      cur = cur.parentElement;
    }
    return true;
  }

  function isRunButtonDisabled(runButton) {
    if (!runButton || !isElementVisible(runButton)) return true;
    if (runButton.disabled || runButton.hasAttribute('disabled') || runButton.getAttribute('aria-disabled') === 'true') {
      return true;
    }
    const innerBtn = runButton.querySelector('button');
    if (innerBtn && (innerBtn.disabled || innerBtn.hasAttribute('disabled') || innerBtn.getAttribute('aria-disabled') === 'true')) {
      return true;
    }
    return false;
  }

  function parseThreadLocation(rawUrl) {
    try {
      const u = new URL(rawUrl || window.location.href);
      const isGeminiHost = (u.hostname || '').toLowerCase() === 'gemini.google.com';
      let rawPath = (u.pathname || '/').replace(/\/+$/, '') || '/';
      let accountPrefix = '';
      const uMatch = /^\/u\/(\d+)(?=\/|$)/.exec(rawPath);
      if (uMatch) {
        accountPrefix = '/u/' + uMatch[1];
        rawPath = rawPath.slice(accountPrefix.length) || '/';
      }
      const preAppPath = rawPath;
      rawPath = rawPath.replace(/^\/app(?=\/|$)/, '') || '/';
      const authUser = (u.searchParams.get('authuser') || '').trim().toLowerCase();
      const isNewChat = isGeminiHost
        ? (preAppPath === '/' || preAppPath === '/app')
        : (rawPath === '/' || rawPath === '/prompts' || rawPath === '/prompts/new_chat');
      const isPromptRoute = isNewChat || (
        isGeminiHost
          ? (preAppPath.startsWith('/app/') || preAppPath.startsWith('/gem/'))
          : rawPath.startsWith('/prompts/')
      );
      return {
        origin: u.origin,
        accountPrefix,
        authUser,
        normalizedPath: rawPath,
        isNewChat,
        isPromptRoute,
        threadKey: isNewChat ? '__NEW_CHAT__' : rawPath,
      };
    } catch (_e) {
      return null;
    }
  }

  function isNewChatUrl(rawUrl) {
    const loc = parseThreadLocation(rawUrl);
    return Boolean(loc && loc.isNewChat);
  }

  function isChatConversationEmpty() {
    // 既存スレッドのSPA履歴描画完了前に空チャットと誤判定するのを防ぐためURLパスも検証
    if (!isNewChatUrl(window.location.href)) return false;
    if (isInferring()) return false;
    const loaders = document.querySelectorAll('ms-chat-loading-indicator, .thinking-progress-icon');
    for (const loader of loaders) {
      if (isElementVisible(loader)) return false;
    }
    const allTurns = document.querySelectorAll('ms-chat-turn');
    for (const turn of allTurns) {
      if (turn.querySelector('[data-turn-role="User"], [data-turn-role="Model"]')) {
        return false;
      }
      if ((turn.textContent || '').trim()) {
        return false;
      }
    }
    const geminiRoot = getGeminiChatHistoryRoot();
    const geminiTurns = geminiRoot.querySelectorAll('user-query, model-response');
    for (const turn of geminiTurns) {
      if (turn.closest('[data-aiskel-ui="true"]')) continue;
      if ((turn.textContent || '').trim() || turn.querySelector('.markdown-main-panel, message-content, .query-text')) {
        return false;
      }
    }
    if (geminiRoot !== document) {
      const historySpinners = geminiRoot.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"]');
      for (const sp of historySpinners) {
        if (sp.closest('input-area-v2, .input-area-container, input-container, [data-aiskel-ui="true"]')) continue;
        if (isElementVisible(sp)) return false;
      }
    }
    return true;
  }

  const STOP_BUTTON_LABEL_RE = /(?:^|\b)(?:stop|cancel|abort|interrupt)(?:\b|$)|停止|中止|中断|キャンセル/i;

  function isSvgStopOrSpinnerIcon(svgEl, allowRectStop = true) {
    if (!svgEl || !isElementVisible(svgEl)) return false;
    const cls = typeof svgEl.className === 'string'
      ? svgEl.className
      : ((svgEl.className && svgEl.className.baseVal) || '');
    if (/\b(?:spin|spinner|loading|progress)\b/i.test(cls)) {
      return true;
    }
    if (!allowRectStop) return false;
    // 送信矢印SVGとの誤認を防ぐためpath等を含まない純粋な四角形のみStopアイコンと判定
    const hasRect = Boolean(svgEl.querySelector('rect'));
    const hasArrowShape = Boolean(svgEl.querySelector('path, polygon, polyline, line'));
    return hasRect && !hasArrowShape;
  }

  function hasRunButtonStopSignal(runBtn, runHost) {
    const host = runHost || (runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button') || runBtn)
      : null);
    if (!host || !isElementVisible(host)) return false;
    const targets = [];
    if (runBtn && isElementVisible(runBtn)) targets.push(runBtn);
    if (host !== runBtn) targets.push(host);
    for (const el of targets) {
      if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) {
        return true;
      }
      const attrs = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        el.getAttribute('mattooltip') || '',
        el.getAttribute('data-tooltip') || '',
      ];
      for (const val of attrs) {
        if (val && STOP_BUTTON_LABEL_RE.test(val)) return true;
      }
    }
    const stopIcons = host.querySelectorAll('.stop-icon');
    for (const stopIcon of stopIcons) {
      if (isIconElementVisible(stopIcon, host)) return true;
    }
    const icons = host.querySelectorAll('span.material-symbols-outlined, mat-icon');
    for (const icon of icons) {
      if (!isIconElementVisible(icon, host)) continue;
      const iconText = (icon.textContent || '').trim().toLowerCase();
      const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
      if (
        iconText === 'progress_activity' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'cancel' ||
        fontIcon === 'progress_activity' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'cancel'
      ) {
        return true;
      }
    }
    const progressNodes = host.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"], .thinking-progress-icon.in-progress');
    for (const node of progressNodes) {
      if (isElementVisible(node)) return true;
    }
    if (runBtn && isElementVisible(runBtn)) {
      const btnText = (runBtn.textContent || '').trim();
      if (btnText && STOP_BUTTON_LABEL_RE.test(btnText)) return true;
    }
    // Run/送信ラベルが明示されている場合、ショートカット枠線等の<rect>SVGによるStop誤認のみ抑止しスピナーは維持
    const explicitRunLabel = targets.some((el) => {
      const lbl = [el.getAttribute('aria-label') || '', el.getAttribute('title') || '', el.textContent || ''].join(' ');
      return /(?:^|\b)(?:run|send|submit)(?:\b|$)|送信|実行/i.test(lbl);
    });
    const svgs = host.querySelectorAll('svg');
    for (const svg of svgs) {
      if (isSvgStopOrSpinnerIcon(svg, !explicitRunLabel)) return true;
    }
    return false;
  }

  function isSendableRunButton(runBtn, runHost) {
    if (!runBtn || !runHost) return false;
    if (isRunButtonDisabled(runHost) || isRunButtonDisabled(runBtn)) return false;
    return !hasRunButtonStopSignal(runBtn, runHost);
  }

  function getTurnContext() {
    const msTurns = Array.from(document.querySelectorAll('ms-chat-turn'));
    if (msTurns.length) {
      let userTurnCount = 0;
      let lastUserIndex = -1;
      const userTurns = [];
      for (let i = 0; i < msTurns.length; i += 1) {
        if (msTurns[i].querySelector('[data-turn-role="User"]')) {
          userTurnCount += 1;
          lastUserIndex = i;
          userTurns.push(msTurns[i]);
        }
      }
      const modelTurns = [];
      const modelIndices = [];
      for (let i = lastUserIndex + 1; i < msTurns.length; i += 1) {
        if (msTurns[i].querySelector('[data-turn-role="Model"]')) {
          modelTurns.push(msTurns[i]);
          modelIndices.push(i);
        }
      }
      return { userTurnCount, userTurns, modelTurns, modelIndices };
    }
    const historyRoot = getGeminiChatHistoryRoot();
    const geminiTurns = Array.from(historyRoot.querySelectorAll('user-query, model-response'))
      .filter((el) => !el.closest('[data-aiskel-ui="true"]') && !(el.parentElement && el.parentElement.closest('user-query, model-response')));
    let userTurnCount = 0;
    let lastUserIndex = -1;
    const userTurns = [];
    for (let i = 0; i < geminiTurns.length; i += 1) {
      if (geminiTurns[i].matches('user-query')) {
        userTurnCount += 1;
        lastUserIndex = i;
        userTurns.push(geminiTurns[i]);
      }
    }
    const modelTurns = [];
    const modelIndices = [];
    for (let i = lastUserIndex + 1; i < geminiTurns.length; i += 1) {
      if (geminiTurns[i].matches('model-response')) {
        modelTurns.push(geminiTurns[i]);
        modelIndices.push(i);
      }
    }
    return { userTurnCount, userTurns, modelTurns, modelIndices };
  }

  function isInferring(options) {
    // ファイル添付等の他スピナー誤検知を防ぐためms-run-button配下の停止/スピナー表示に限定して判定
    const runHosts = document.querySelectorAll('ms-run-button');
    for (const host of runHosts) {
      if (!isElementVisible(host)) continue;
      const innerBtn = host.querySelector('button, [role="button"]');
      if (hasRunButtonStopSignal(innerBtn || host, host)) {
        return true;
      }
    }
    // 思考フェーズから本応答への遷移途切れで早期確定しないよう進行中思考・プログレスも継続扱い
    const ctx = getTurnContext();
    for (const turn of ctx.modelTurns) {
      if (!turn.matches || !turn.matches('ms-chat-turn')) continue;
      const thinkingNodes = turn.querySelectorAll(
        '.thinking-progress-icon.in-progress, ms-chat-loading-indicator, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"]'
      );
      for (const el of thinkingNodes) {
        if (isElementVisible(el) && !el.closest('[data-aiskel-ui="true"]')) return true;
      }
    }
    return isGeminiModelTurnInferring(ctx, options);
  }

  const CHAT_SCROLL_EXCLUDED_SELECTOR = [
    'ms-chat-turn',
    'user-query',
    'model-response',
    'model-thoughts',
    'ms-thought-chunk',
    'ms-code-block',
    'code-block',
    'pre',
    'code',
    'ms-system-instructions',
    'ms-run-settings',
    'ms-prompt-options',
    'ms-model-selector',
    'ms-header',
    'ms-toolbar',
    'footer',
    'ms-prompt-box',
    'ms-prompt-input-wrapper',
    'rich-textarea',
    'textarea',
    'input',
    '[contenteditable]',
    'header',
    'nav',
    'aside',
    '[role="dialog"]',
    '[role="toolbar"]',
    '[data-aiskel-ui="true"]',
  ].join(', ');

  function isVerticalScrollContainer(el) {
    if (!el || el.nodeType !== 1 || !el.isConnected) return false;
    if (el === document.documentElement) return false;
    if (el.closest && el.closest(CHAT_SCROLL_EXCLUDED_SELECTOR)) return false;
    if (el.clientHeight <= 0 || el.scrollHeight <= el.clientHeight + 2) return false;
    const style = window.getComputedStyle(el);
    if (!style) return false;
    if (style.display === 'none' || style.visibility === 'hidden') return false;
    const overflowY = (style.overflowY || '').toLowerCase();
    return overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';
  }

  function collectChatScrollContainers(allTurns) {
    const containers = [];
    const firstTurn = allTurns.length > 0 ? allTurns[0] : null;
    const lastTurn = allTurns.length > 0 ? allTurns[allTurns.length - 1] : null;
    const containsChatTurn = (el) => {
      if (!lastTurn) return true;
      return typeof el.contains === 'function' && (el.contains(lastTurn) || (firstTurn && el.contains(firstTurn)));
    };
    const addIfScrollable = (el) => {
      if (isVerticalScrollContainer(el) && containsChatTurn(el) && !containers.includes(el)) {
        containers.push(el);
      }
    };
    const walkAncestors = (startEl) => {
      let cur = startEl;
      while (cur && cur.nodeType === 1) {
        addIfScrollable(cur);
        cur = cur.parentElement;
      }
    };
    if (lastTurn) {
      walkAncestors(lastTurn.parentElement);
      if (firstTurn && firstTurn !== lastTurn) {
        walkAncestors(firstTurn.parentElement);
      }
    }
    const chatRootSelectors = 'ms-autoscroll-container, infinite-scroller[data-test-id="chat-history-container"], .chat-container, .turns-container, .chat-turns-container, cdk-virtual-scroll-viewport, ms-chat-session, ms-chunk-editor, ms-prompt-renderer';
    const rootSelectors = lastTurn ? (chatRootSelectors + ', .layout-main, ms-app, main') : chatRootSelectors;
    const descSelectors = 'ms-autoscroll-container, infinite-scroller[data-test-id="chat-history-container"], .chat-container, .turns-container, .chat-turns-container, cdk-virtual-scroll-viewport, [class*="chat-container"], [class*="autoscroll"], [class*="scroll-container"]';
    const roots = document.querySelectorAll(rootSelectors);
    for (const root of roots) {
      if (root.closest && root.closest(CHAT_SCROLL_EXCLUDED_SELECTOR)) continue;
      addIfScrollable(root);
      walkAncestors(root.parentElement);
      const descs = root.querySelectorAll(descSelectors);
      for (const desc of descs) {
        addIfScrollable(desc);
      }
    }
    if (!containers.length && lastTurn) {
      for (const root of roots) {
        if (root.closest && root.closest(CHAT_SCROLL_EXCLUDED_SELECTOR)) continue;
        const fallbacks = root.querySelectorAll('div, section');
        for (const el of fallbacks) {
          addIfScrollable(el);
        }
      }
    }
    return containers;
  }

  function scrollContainerToBottom(el) {
    const targetTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const prevTop = el.scrollTop || 0;
    if (targetTop - prevTop <= 2) return false;
    if (typeof el.scrollTo === 'function') {
      // CSS scroll-behavior: smooth 環境でも即座に最下部へ到達させるため instant を優先する
      try {
        el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      } catch (_e) {
        try {
          el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
        } catch (_e2) {
          el.scrollTop = el.scrollHeight;
        }
      }
    } else {
      el.scrollTop = el.scrollHeight;
    }
    if (Math.abs((el.scrollTop || 0) - prevTop) <= 2) {
      el.scrollTop = el.scrollHeight;
    }
    return Math.abs((el.scrollTop || 0) - prevTop) > 2;
  }

  function scrollChatToBottom() {
    const msTurns = Array.from(document.querySelectorAll('ms-chat-turn'));
    const allTurns = msTurns.length
      ? msTurns
      : Array.from(getGeminiChatHistoryRoot().querySelectorAll('user-query, model-response'));
    const containers = collectChatScrollContainers(allTurns);
    let moved = false;
    for (const container of containers) {
      if (scrollContainerToBottom(container)) {
        moved = true;
      }
    }
    const docEl = document.scrollingElement || document.documentElement || document.body;
    if (docEl) {
      const viewportH = window.innerHeight || docEl.clientHeight || 0;
      const docMaxTop = Math.max(0, (docEl.scrollHeight || 0) - viewportH);
      const prevWinY = window.scrollY || window.pageYOffset || docEl.scrollTop || 0;
      if (viewportH > 0 && docMaxTop - prevWinY > 2) {
        try {
          window.scrollTo({ top: docEl.scrollHeight, behavior: 'instant' });
        } catch (_e) {
          try {
            window.scrollTo({ top: docEl.scrollHeight, behavior: 'auto' });
          } catch (_e2) {
            window.scrollTo(0, docEl.scrollHeight);
          }
        }
        if ((docEl.scrollTop || 0) < docMaxTop - 2) {
          docEl.scrollTop = docEl.scrollHeight;
        }
        const nextWinY = window.scrollY || window.pageYOffset || docEl.scrollTop || 0;
        if (Math.abs(nextWinY - prevWinY) > 2) {
          moved = true;
        }
      }
    }
    if (!moved && !containers.length && allTurns.length > 0) {
      const lastTurn = allTurns[allTurns.length - 1];
      const rect = typeof lastTurn.getBoundingClientRect === 'function' ? lastTurn.getBoundingClientRect() : null;
      const viewportH = window.innerHeight || (docEl && docEl.clientHeight) || 0;
      if (rect && viewportH > 0 && rect.bottom > viewportH + 2 && typeof lastTurn.scrollIntoView === 'function') {
        try {
          lastTurn.scrollIntoView({ block: 'end', behavior: 'instant' });
        } catch (_e) {
          try {
            lastTurn.scrollIntoView({ block: 'end', behavior: 'auto' });
          } catch (_e2) {
            lastTurn.scrollIntoView(false);
          }
        }
        const nextRect = lastTurn.getBoundingClientRect();
        if (Math.abs(nextRect.top - rect.top) > 2) {
          moved = true;
        }
      }
    }
    return moved;
  }

  function detectLoggedInAccountEmail() {
    const selectors = [
      'ms-account-switcher [data-email*="@"]',
      'ms-account-switcher a[aria-label*="@"]',
      'ms-account-switcher button[aria-label*="@"]',
      'ms-account-switcher [aria-label*="@"]',
      'ms-account-switcher [title*="@"]',
      'header a[aria-label*="@"]',
      'header button[aria-label*="@"]',
      'ms-header a[aria-label*="@"]',
      'ms-header button[aria-label*="@"]',
      '[role="banner"] a[aria-label*="@"]',
      '[role="banner"] button[aria-label*="@"]',
      '[role="banner"] [role="button"][aria-label*="@"]',
      'top-bar-actions [aria-label*="@"]',
      '#gb [aria-label*="@"]',
      'a[href*="accounts.google.com"][aria-label*="@"]',
      'a[href*="SignOutOptions"][aria-label*="@"]',
      'button[aria-label*="Google"][aria-label*="@"]',
      'a[aria-label*="Google"][aria-label*="@"]',
      'top-bar-actions [data-email*="@"]',
      '#gb [data-email*="@"]',
      '[data-email*="@"]',
    ];
    const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const matchEmailFromList = (values) => {
      for (const raw of values) {
        if (!raw) continue;
        const m = emailRe.exec(String(raw));
        if (m) return m[0];
      }
      return '';
    };
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]')) continue;
        const found = matchEmailFromList([
          node.getAttribute('data-email'),
          node.getAttribute('aria-label'),
          node.getAttribute('title'),
        ]);
        if (found) return found;
      }
    }
    const switchers = document.querySelectorAll('ms-account-switcher');
    for (const sw of switchers) {
      if (sw.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      const found = matchEmailFromList([sw.getAttribute('aria-label'), sw.textContent]);
      if (found) return found;
    }
    return '';
  }

  function buildSameAccountNewChatUrl(currentUrl) {
    try {
      const parsed = new URL(currentUrl || window.location.href);
      const uMatch = /^\/u\/(\d+)(?:\/|$)/.exec(parsed.pathname || '');
      const isGeminiHost = (parsed.hostname || '').toLowerCase() === 'gemini.google.com';
      const baseNewPath = isGeminiHost ? '/app' : '/prompts/new_chat';
      const targetPath = uMatch ? ('/u/' + uMatch[1] + baseNewPath) : baseNewPath;
      const target = new URL(parsed.origin + targetPath);
      const authuser = parsed.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      } else if (!uMatch) {
        const email = detectLoggedInAccountEmail();
        if (email) {
          target.searchParams.set('authuser', email);
        }
      }
      return target.toString();
    } catch (_e) {
      const fallbackHost = (typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string')
        ? window.location.hostname.toLowerCase()
        : '';
      return fallbackHost === 'gemini.google.com'
        ? 'https://gemini.google.com/app'
        : 'https://aistudio.google.com/prompts/new_chat';
    }
  }

  const GEMINI_RESPONSE_STABILITY_MS = 1800;
  const GEMINI_RESPONSE_TRACKER_MAX_HISTORY = 32;
  const GEMINI_NON_RESPONSE_UI_SELECTOR = [
    'model-thoughts',
    '.thoughts-container',
    '.response-footer',
    '.response-container-header',
    'bard-avatar',
    'tts-control',
    'message-actions',
    '.model-response-disclaimer',
    '.code-block-decoration',
    'button',
    '[role="button"]',
    'mat-icon',
    '.material-symbols-outlined',
    'svg',
    '.sr-only',
    '.visually-hidden',
    '.cdk-visually-hidden',
    '[data-aiskel-ui="true"]',
    'style',
    'script',
  ].join(', ');
  const _geminiResponseTracker = new WeakMap();
  let _geminiWaitingBaseline = null;

  function getGeminiChatHistoryRoot() {
    return (
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') ||
      document.querySelector('#chat-history') ||
      document
    );
  }

  function hasGeminiDomElements() {
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box, ms-chat-turn, ms-run-button')) {
      return false;
    }
    return Boolean(document.querySelector('infinite-scroller[data-test-id="chat-history-container"], #chat-history, user-query, model-response, input-area-v2, input-container, fieldset.input-area-fieldset, [data-test-id="send-button-container"], simplified-input-menu, chat-app, bard-sidenav'));
  }

  function getGeminiFilteredTextLength(node) {
    if (!node) return 0;
    if (node.nodeType === 3) return (node.nodeValue || '').length;
    if (node.nodeType !== 1) return 0;
    if (
      node.matches(GEMINI_NON_RESPONSE_UI_SELECTOR) ||
      (node.matches('[aria-hidden="true"]') && !node.closest('.katex'))
    ) {
      return 0;
    }
    let total = 0;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      total += getGeminiFilteredTextLength(child);
    }
    return total;
  }

  function getGeminiResponseCharCount(turn) {
    if (!turn) return 0;
    const contentSelectors = [
      '.markdown.markdown-main-panel',
      'message-content',
      'structured-content-container.model-response-text',
      'model-response-content',
      'response-container',
    ];
    let hasContentContainer = false;
    for (const sel of contentSelectors) {
      const nodes = Array.from(turn.querySelectorAll(sel)).filter((el) => (
        !el.closest('model-thoughts, .thoughts-container, .response-footer, [data-aiskel-ui="true"]') &&
        !(el.parentElement && el.parentElement.closest(sel))
      ));
      if (nodes.length) {
        hasContentContainer = true;
        let len = 0;
        for (const n of nodes) len += getGeminiFilteredTextLength(n);
        if (len > 0) return len;
      }
    }
    // 空の本文コンテナ存在時は思考中クロム文字列による誤カウントを防ぐ
    if (hasContentContainer) return 0;
    return getGeminiFilteredTextLength(turn);
  }

  function getGeminiThoughtCharCount(turn) {
    if (!turn) return 0;
    const nodes = Array.from(turn.querySelectorAll('model-thoughts, .thoughts-container')).filter((el) => (
      !el.closest('[data-aiskel-ui="true"]') &&
      !(el.parentElement && el.parentElement.closest('model-thoughts, .thoughts-container'))
    ));
    let total = 0;
    for (const n of nodes) {
      total += (n.textContent || '').length;
    }
    return total;
  }

  function isGeminiResponseComplete(turn) {
    if (!turn) return false;
    const footers = turn.querySelectorAll('.response-footer.complete');
    for (const footer of footers) {
      if (footer.closest('[hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element')) continue;
      const style = window.getComputedStyle(footer);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      return true;
    }
    return false;
  }

  function hasGeminiExplicitNotBusyResponse(turn, mainLen) {
    if (!turn || mainLen <= 0) return false;
    if (turn.getAttribute && turn.getAttribute('aria-busy') === 'true') return false;
    const busyNodes = turn.querySelectorAll('[aria-busy="true"], [data-streaming="true"], .thinking-progress-icon.in-progress');
    for (const node of busyNodes) {
      if (isElementVisible(node) && !node.closest('[data-aiskel-ui="true"]')) return false;
    }
    if (turn.getAttribute && turn.getAttribute('aria-busy') === 'false') return true;
    const notBusyNodes = turn.querySelectorAll(
      '.markdown.markdown-main-panel[aria-busy="false"], message-content[aria-busy="false"], structured-content-container.model-response-text[aria-busy="false"], model-response-content[aria-busy="false"], response-container[aria-busy="false"]'
    );
    for (const node of notBusyNodes) {
      if (node.closest('model-thoughts, .thoughts-container, .response-footer, [hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element, [data-aiskel-ui="true"]')) {
        continue;
      }
      const style = window.getComputedStyle(node);
      if (style && (style.display === 'none' || style.visibility === 'hidden')) continue;
      return true;
    }
    return false;
  }

  function getGeminiResponseTrackerEntry(turn) {
    return turn ? (_geminiResponseTracker.get(turn) || null) : null;
  }

  function hasGeminiComposerStopSignal() {
    const stopCandidates = document.querySelectorAll(
      [
        '[data-test-id="send-button-container"] button',
        '[data-test-id="send-button-container"] [role="button"]',
        '.send-button-container button',
        '.send-button-container [role="button"]',
        'button.send-button',
        'button.stop',
        'button.stop-button',
        '[data-test-id="send-button"]',
        '[data-test-id="stop-button"]',
        'input-area-v2 [data-test-id*="stop"]',
        'input-container [data-test-id*="stop"]',
        '.input-area-container [data-test-id*="stop"]',
        '.input-area-fieldset [data-test-id*="stop"]',
        'input-area-v2 button[aria-label*="停止"]',
        'input-container button[aria-label*="停止"]',
        '.input-area-fieldset button[aria-label*="停止"]',
        'input-area-v2 button[aria-label*="Stop" i]',
        'input-container button[aria-label*="Stop" i]',
        '.input-area-fieldset button[aria-label*="Stop" i]',
      ].join(', ')
    );
    const isStopIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const isStopIconElement = (icon) => {
      if (!icon) return false;
      if (icon.matches && icon.matches('.stop-icon, mat-icon[fonticon="stop"], mat-icon[fonticon="stop_circle"], mat-icon[data-mat-icon-name="stop"], mat-icon[data-mat-icon-name="stop_circle"]')) {
        return true;
      }
      const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || icon.textContent || '').trim().toLowerCase();
      return name === 'stop' || name === 'stop_circle';
    };
    const isSendIconElement = (icon) => {
      if (!icon) return false;
      const name = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || icon.textContent || '').trim().toLowerCase();
      return name === 'send' || name === 'arrow_upward';
    };
    // 送信ボタンコンテナ自体にpersistent-micが付く新UIを誤除外しないようマイク専用要素のみ除外
    const excludedAncestorSelector = 'ms-chat-turn, user-query, model-response, speech-dictation-mic-button, .mic-button-container, [data-aiskel-ui="true"]';
    const isExplicitMicControl = (el) => {
      if (!el || el.nodeType !== 1) return true;
      if (el.closest(excludedAncestorSelector)) return true;
      if (el.matches('button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) return true;
      if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(el)) return true;
      return false;
    };
    for (const btn of stopCandidates) {
      if (isExplicitMicControl(btn)) continue;
      if (!isElementVisible(btn)) continue;
      const icons = Array.from(btn.querySelectorAll('.stop-icon, mat-icon, .google-symbols, .material-symbols-outlined, .material-icons, .material-icons-outlined'));
      // 非表示のままDOMに常駐するstop-iconによる誤検知を防ぐため可視アイコンのみ判定
      const hasVisibleStopIcon = icons.some((icon) => isStopIconElement(icon) && isStopIconVisible(icon, btn));
      const hasVisibleSendIcon = !hasVisibleStopIcon && icons.some((icon) => isSendIconElement(icon) && isStopIconVisible(icon, btn));
      const hasStopHostClass = !hasVisibleSendIcon && (
        btn.matches('.stop, .stop-button, [data-test-id*="stop"]') ||
        Boolean(btn.closest('gem-icon-button.stop, .send-button.stop'))
      );
      if (hasStopHostClass || hasVisibleStopIcon) {
        return true;
      }
      const lbl = (btn.getAttribute('aria-label') || '') + ' ' + (btn.getAttribute('title') || '');
      if (lbl && STOP_BUTTON_LABEL_RE.test(lbl)) return true;
      if (!isRunButtonDisabled(btn) && hasRunButtonStopSignal(btn, btn)) return true;
    }
    const composerStopIcons = document.querySelectorAll(
      [
        '[data-test-id="send-button-container"] .stop-icon',
        '[data-test-id="send-button-container"] mat-icon[fonticon="stop"]',
        '[data-test-id="send-button-container"] mat-icon[fonticon="stop_circle"]',
        '[data-test-id="send-button-container"] mat-icon[data-mat-icon-name="stop"]',
        '[data-test-id="send-button-container"] mat-icon[data-mat-icon-name="stop_circle"]',
        '.send-button-container .stop-icon',
        '.send-button-container mat-icon[fonticon="stop"]',
        '.send-button-container mat-icon[fonticon="stop_circle"]',
        '.send-button-container mat-icon[data-mat-icon-name="stop"]',
        '.send-button-container mat-icon[data-mat-icon-name="stop_circle"]',
        '.input-area-fieldset .stop-icon',
        '.input-area-fieldset mat-icon[fonticon="stop"]',
        '.input-area-fieldset mat-icon[fonticon="stop_circle"]',
        '.input-area-fieldset mat-icon[data-mat-icon-name="stop"]',
        '.input-area-fieldset mat-icon[data-mat-icon-name="stop_circle"]',
        'input-area-v2 .stop-icon',
        'input-area-v2 mat-icon[fonticon="stop"]',
        'input-area-v2 mat-icon[fonticon="stop_circle"]',
        'input-area-v2 mat-icon[data-mat-icon-name="stop"]',
        'input-area-v2 mat-icon[data-mat-icon-name="stop_circle"]',
        'input-container .stop-icon',
        'input-container mat-icon[fonticon="stop"]',
        'input-container mat-icon[fonticon="stop_circle"]',
        'input-container mat-icon[data-mat-icon-name="stop"]',
        'input-container mat-icon[data-mat-icon-name="stop_circle"]',
        '.input-area-container .stop-icon',
        '.input-area-container mat-icon[fonticon="stop"]',
        '.input-area-container mat-icon[fonticon="stop_circle"]',
        '.input-area-container mat-icon[data-mat-icon-name="stop"]',
        '.input-area-container mat-icon[data-mat-icon-name="stop_circle"]',
      ].join(', ')
    );
    for (const icon of composerStopIcons) {
      if (icon.closest(excludedAncestorSelector)) continue;
      const hostBtn = icon.closest('button, [role="button"], gem-icon-button');
      if (hostBtn) {
        if (isExplicitMicControl(hostBtn)) continue;
        if (!isElementVisible(hostBtn)) continue;
        if (!isStopIconVisible(icon, hostBtn)) continue;
      } else {
        if (!isStopIconVisible(icon)) continue;
        const st = window.getComputedStyle(icon);
        if (st && st.display !== 'contents') {
          const r = icon.getBoundingClientRect();
          if (!r || r.width <= 0 || r.height <= 0) continue;
        }
      }
      return true;
    }
    return false;
  }

  function isGeminiModelTurnInferring(ctx, options) {
    const nowMs = options && typeof options.nowMs === 'number' ? options.nowMs : Date.now();
    const stabilityMs = options && typeof options.stabilityMs === 'number' ? options.stabilityMs : GEMINI_RESPONSE_STABILITY_MS;
    const loc = parseThreadLocation(window.location.href);
    const threadKey = loc ? loc.threadKey : '';
    const geminiTurns = (ctx && Array.isArray(ctx.modelTurns))
      ? ctx.modelTurns.filter((t) => t && t.matches && t.matches('model-response'))
      : [];
    const isGeminiContext = Boolean((loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) || hasGeminiDomElements());
    if (!geminiTurns.length) {
      if (isGeminiContext) {
        if (ctx && ctx.userTurnCount > 0) {
          _geminiWaitingBaseline = { threadKey, userTurnCount: ctx.userTurnCount };
        }
        if (hasGeminiComposerStopSignal()) return true;
      }
      return false;
    }
    const latestTurn = geminiTurns[geminiTurns.length - 1];
    const isComplete = isGeminiResponseComplete(latestTurn);
    const mainLen = getGeminiResponseCharCount(latestTurn);
    const thoughtLen = getGeminiThoughtCharCount(latestTurn);
    let entry = _geminiResponseTracker.get(latestTurn);
    if (!entry) {
      const matchedWaiting = Boolean(
        _geminiWaitingBaseline &&
        _geminiWaitingBaseline.threadKey === threadKey &&
        ctx &&
        _geminiWaitingBaseline.userTurnCount === ctx.userTurnCount
      );
      const matchedPendingSubmit = Boolean(
        typeof pendingSubmitCtx !== 'undefined' &&
        pendingSubmitCtx &&
        ctx &&
        ctx.userTurnCount > pendingSubmitCtx.userTurnCount
      );
      if (matchedWaiting) _geminiWaitingBaseline = null;
      if ((matchedWaiting || matchedPendingSubmit) && !isComplete && (mainLen > 0 || thoughtLen > 0)) {
        entry = {
          lastLength: 0,
          lastThoughtLength: 0,
          lastIncreaseAt: nowMs,
          lastCheckedAt: nowMs,
          history: [{ length: 0, at: nowMs }],
        };
      } else {
        entry = {
          lastLength: mainLen,
          lastThoughtLength: thoughtLen,
          lastIncreaseAt: null,
          lastCheckedAt: nowMs,
          history: [{ length: mainLen, at: nowMs }],
        };
      }
      _geminiResponseTracker.set(latestTurn, entry);
    }
    const increased = mainLen > entry.lastLength || thoughtLen > entry.lastThoughtLength;
    if (mainLen !== entry.lastLength) {
      entry.history.push({ length: mainLen, at: nowMs });
      if (entry.history.length > GEMINI_RESPONSE_TRACKER_MAX_HISTORY) {
        entry.history.shift();
      }
    }
    entry.lastLength = mainLen;
    entry.lastThoughtLength = thoughtLen;
    entry.lastCheckedAt = nowMs;
    if (increased) {
      entry.lastIncreaseAt = nowMs;
    }
    // 停止アイコン可視時は完了マーカー先行出現時も推論中として監視を継続する
    if (hasGeminiComposerStopSignal()) {
      return true;
    }
    // 完了マーカー(.response-footer.complete)存在時は安定待ち残余で生成中と誤認しない
    if (isComplete) {
      entry.lastIncreaseAt = null;
      return false;
    }
    if (increased) {
      return true;
    }
    if (entry.lastIncreaseAt !== null && (nowMs - entry.lastIncreaseAt) < stabilityMs) {
      return true;
    }
    // 応答完了済みのaria-busy="false"状態で残存するprocessing-state-visibleやアバタースピナーを無視
    if (hasGeminiExplicitNotBusyResponse(latestTurn, mainLen)) {
      return false;
    }
    const activeNodes = latestTurn.querySelectorAll(
      '.thinking-progress-icon.in-progress, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"], .avatar_spinner_animation'
    );
    for (const el of activeNodes) {
      if (
        isElementVisible(el) &&
        !el.closest('.cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')
      ) {
        return true;
      }
    }
    return false;
  }

  const ZERO_WIDTH_PROMPT_CHARS_RE = /[\u00AD\u200B-\u200F\u2060\uFEFF]/g;
  const PROMPT_WHITESPACE_RUN_RE = /[\s\u00A0\u3000]+/g;
  const NON_ASCII_TO_ASCII_SPACE_RE = /([^\x00-\x7F])\s+([A-Za-z0-9])/g;
  const ASCII_TO_NON_ASCII_SPACE_RE = /([A-Za-z0-9])\s+([^\x00-\x7F])/g;
  const KNOWN_GEMINI_PROMPT_PLACEHOLDERS = ["Gemini に相談", "Geminiに相談", "Ask Gemini", "Gemini へのプロンプトを入力", "Enter a prompt here"];

  function stripInvisiblePromptChars(text) {
    return String(text || '').replace(ZERO_WIDTH_PROMPT_CHARS_RE, '').trim();
  }

  function normalizePromptPlaceholderText(text) {
    return String(text || '')
      .replace(ZERO_WIDTH_PROMPT_CHARS_RE, '')
      .replace(PROMPT_WHITESPACE_RUN_RE, ' ')
      .trim()
      .toLowerCase();
  }

  function normalizePromptPlaceholderKey(text) {
    const norm = normalizePromptPlaceholderText(text);
    if (!norm) return '';
    return norm
      .replace(NON_ASCII_TO_ASCII_SPACE_RE, '$1$2')
      .replace(ASCII_TO_NON_ASCII_SPACE_RE, '$1$2');
  }

  function isPromptElementLike(node) {
    return Boolean(
      node &&
      (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function'))
    );
  }

  function isGeminiQuillPromptContext(el) {
    if (!isPromptElementLike(el)) return false;
    if (el.classList && (el.classList.contains('ql-editor') || el.classList.contains('ql-blank'))) {
      return true;
    }
    if (typeof el.matches === 'function' && el.matches('rich-textarea')) {
      return true;
    }
    return Boolean(
      typeof el.closest === 'function' &&
      el.closest('rich-textarea, input-area-v2, .input-area-container, input-container')
    );
  }

  function collectPromptPlaceholderCandidates(el, target) {
    const candidates = [];
    const pushAttr = (node, attr) => {
      if (!node || typeof node.getAttribute !== 'function') return;
      const val = node.getAttribute(attr);
      if (val) candidates.push(val);
    };
    const isBlankQuill = Boolean(target && target.classList && target.classList.contains('ql-blank'));
    const isGeminiContext = isGeminiQuillPromptContext(target) || isGeminiQuillPromptContext(el);
    const nodes = [target];
    if (el && el !== target) nodes.push(el);
    const richHost = target && typeof target.closest === 'function' ? target.closest('rich-textarea') : null;
    if (richHost && !nodes.includes(richHost)) nodes.push(richHost);
    for (const node of nodes) {
      pushAttr(node, 'placeholder');
      pushAttr(node, 'data-placeholder');
      pushAttr(node, 'aria-placeholder');
      if (isBlankQuill || isGeminiContext) {
        pushAttr(node, 'aria-label');
      }
    }
    // GeminiのQuill入力欄に限定して既知プレースホルダを許容しAI Studio側への影響を防ぐ
    if (isBlankQuill || isGeminiContext) {
      for (const ph of KNOWN_GEMINI_PROMPT_PLACEHOLDERS) {
        candidates.push(ph);
      }
    }
    return candidates;
  }

  function resolvePromptEditableTarget(el) {
    if (!el || el.nodeType !== 1) return el;
    // .ql-editorやcontenteditable内の<p>等へフォーカスが当たった場合も編集ルートへ正規化
    if (
      typeof el.closest === 'function' &&
      !(el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard')))
    ) {
      const hostEditor = el.closest(
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)'
      );
      if (hostEditor) return hostEditor;
      const tag = (el.tagName || '').toUpperCase();
      if (
        tag !== 'TEXTAREA' &&
        tag !== 'INPUT' &&
        !el.hasAttribute('contenteditable') &&
        el.getAttribute('role') !== 'textbox' &&
        el.parentElement &&
        typeof el.parentElement.closest === 'function'
      ) {
        const parentEditable = el.parentElement.closest(
          '[contenteditable="true"]:not(.ql-clipboard), [contenteditable=""]:not(.ql-clipboard), [contenteditable="plaintext-only"]:not(.ql-clipboard)'
        );
        if (parentEditable) return parentEditable;
      }
    }
    if (el.matches && el.matches('rich-textarea') && !el.isContentEditable) {
      const qlSelectors = [
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
        '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      for (const sel of qlSelectors) {
        const found = el.querySelector(sel);
        if (found) return found;
      }
      const genericSelectors = [
        '[contenteditable="true"]:not(.ql-clipboard)',
        '[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      for (const sel of genericSelectors) {
        const found = el.querySelector(sel);
        if (found) return found;
      }
      return el;
    }
    return el;
  }

  function extractBlockAwareEditableText(el) {
    if (!el) return '';
    if (el.nodeType === 3) return el.nodeValue || '';
    if (el.nodeType !== 1) return '';
    if (el.classList && el.classList.contains('ql-clipboard')) return '';
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    const parts = [];
    let lastChild = null;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      parts.push(extractBlockAwareEditableText(child));
      lastChild = child;
    }
    const inner = parts.join('');
    if (tag === 'P' || tag === 'DIV' || tag === 'LI') {
      // <p><br></p>や行末<br>はブロック改行と重複するため追加の\nを付けない
      if (lastChild && lastChild.nodeType === 1 && (lastChild.tagName || '').toUpperCase() === 'BR') {
        return inner;
      }
      return inner + '\n';
    }
    return inner;
  }

  function extractBlockAwareChildrenText(el) {
    if (!el) return '';
    const parts = [];
    for (let child = el.firstChild; child; child = child.nextSibling) {
      parts.push(extractBlockAwareEditableText(child));
    }
    return parts.join('');
  }

  function getEditableInputText(el) {
    const target = resolvePromptEditableTarget(el);
    if (!target || target.nodeType !== 1) return '';
    if (target.matches && (target.matches('.ql-clipboard') || target.closest('.ql-clipboard'))) return '';
    const tag = (target.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      return target.value || '';
    }
    // .ql-editor未解決のrich-textareaは子要素から.ql-clipboardを除外して抽出
    if (tag === 'RICH-TEXTAREA' && !target.isContentEditable) {
      const extracted = extractBlockAwareChildrenText(target).replace(/\n$/, '');
      if (!stripInvisiblePromptChars(extracted) || isPlaceholderOnlyInputText(el, extracted)) {
        return '';
      }
      return extracted;
    }
    const rawTextContent = target.textContent || '';
    // <p><br></p>・ゼロ幅文字のみ・プレースホルダのみの空状態と::before混入を防ぐ
    if (!stripInvisiblePromptChars(rawTextContent) || isPlaceholderOnlyInputText(el, rawTextContent)) {
      return '';
    }
    // contenteditableはtextContentだと<br>/<p>改行が脱落するためinnerTextを優先
    if (typeof target.innerText === 'string' && target.innerText) {
      if (!stripInvisiblePromptChars(target.innerText) || isPlaceholderOnlyInputText(el, target.innerText)) {
        return '';
      }
      return target.innerText;
    }
    if (target.querySelector && target.querySelector('p, div, br, li')) {
      const extracted = extractBlockAwareChildrenText(target).replace(/\n$/, '');
      if (!stripInvisiblePromptChars(extracted) || isPlaceholderOnlyInputText(el, extracted)) {
        return '';
      }
      return extracted;
    }
    return rawTextContent;
  }

  function getPromptAttachmentChips(promptBox) {
    if (!promptBox) return [];
    const STRICT_CHUNK_SELECTOR = [
      'ms-file-chunk',
      'ms-image-chunk',
      'ms-audio-chunk',
      'ms-video-chunk',
      'ms-drive-chunk',
      'ms-youtube-chunk',
      'ms-webpage-chunk',
      'ms-code-chunk',
      'ms-pasted-text-chunk',
      'ms-chunk-attachment',
      'ms-attachment',
      'ms-paste-chip',
      'ms-file-chip',
      'uploader-file-preview',
      'uploader-image-preview',
      'file-preview',
      'file-chip',
    ].join(', ');
    const CLASS_CHUNK_SELECTOR = [
      'ms-chunk-preview',
      'ms-prompt-media',
      '.file-chunk-container',
      '[data-test-id="prompt-media-container"]',
      '.prompt-media-item-container',
      '[data-test-id="file-preview"]',
      '.file-preview-container',
      '.file-preview-chip',
      '.image-preview-container',
      '[class*="file-chunk"]',
      '[class*="chunk-chip"]',
      '[class*="attachment-chip"]',
      '[class*="media-chip"]',
      '[class*="paste-chip"]',
    ].join(', ');
    const GENERIC_CHIP_SELECTOR = [
      'ms-prompt-chip',
      'mat-chip',
      'mat-chip-row',
      '[class*="file-chip"]',
      '[class*="prompt-chip"]',
    ].join(', ');
    const DEDICATED_CHUNK_SELECTOR = STRICT_CHUNK_SELECTOR + ', ' + CLASS_CHUNK_SELECTOR;
    const chipNodes = promptBox.querySelectorAll(DEDICATED_CHUNK_SELECTOR + ', ' + GENERIC_CHIP_SELECTOR);
    const chips = [];
    const acceptedNodes = [];
    for (const chip of chipNodes) {
      if (!isElementVisible(chip)) continue;
      if (chip.closest('ms-run-button, ms-add-media-button, mat-menu, ms-model-selector, mat-select, bard-mode-switcher, model-picker, .model-picker-container, .send-button-container, .toolbox-drawer-container, toolbox-drawer, toolbox-drawer-item, speech-dictation-mic-button, .mic-button-container, .persistent-mic, .suggestion-chips, suggestion-chips, zero-state-suggestions, rich-textarea, .ql-clipboard, ms-chat-turn, ms-system-instructions, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (chip.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !chip.closest('input-area-v2, .input-area-container, input-container')) continue;
      const isStrictChunk = chip.matches(STRICT_CHUNK_SELECTOR);
      const isDedicatedChunk = isStrictChunk || chip.matches(CLASS_CHUNK_SELECTOR);
      if (!isDedicatedChunk && chip.closest('.leading-actions-wrapper, .trailing-actions-wrapper, .input-buttons-wrapper-bottom, .input-buttons-wrapper-top')) continue;
      if (!isDedicatedChunk && !chip.closest('ms-prompt-box, ms-prompt-input-wrapper, footer, input-area-v2, .input-area-container, input-container')) continue;
      const chipClass = typeof chip.className === 'string' ? chip.className : '';
      const chipTestId = chip.getAttribute('data-test-id') || '';
      const isContainerClass = /(?:^|[\s_-])(?:container|list|wrapper|group)s?(?:$|[\s_-])/i.test(chipClass + ' ' + chipTestId);
      // 複数チャンクを束ねる親ラッパーとメディア親要素を除外し個別要素を数える
      if (
        !isStrictChunk &&
        (chip.querySelector(STRICT_CHUNK_SELECTOR) ||
          ((isContainerClass || chip.matches('ms-prompt-media')) &&
            chip.querySelector(DEDICATED_CHUNK_SELECTOR + ', ' + GENERIC_CHIP_SELECTOR)))
      ) {
        continue;
      }
      if (isDedicatedChunk) {
        if (chip.closest('button')) continue;
      } else if (chip.closest('button, [role="button"]')) {
        continue;
      }
      if (acceptedNodes.some((acc) => acc.contains(chip))) continue;
      const clone = chip.cloneNode(true);
      if (clone && typeof clone.querySelectorAll === 'function') {
        const removeSelector = isDedicatedChunk
          ? 'mat-icon, .material-symbols-outlined, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], button[aria-label*="remove" i], button[aria-label*="delete" i], button[aria-label*="close" i], button[aria-label*="dismiss" i], button[aria-label*="clear" i], button[aria-label*="削除"], button[aria-label*="閉じる"], [role="button"][aria-label*="remove" i], [role="button"][aria-label*="delete" i], [role="button"][aria-label*="close" i], [role="button"][aria-label*="dismiss" i], [role="button"][aria-label*="clear" i], [role="button"][aria-label*="削除"], [role="button"][aria-label*="閉じる"]'
          : 'button, [role="button"], mat-icon, .material-symbols-outlined, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"]';
        const uiNodes = clone.querySelectorAll(removeSelector);
        for (const uiNode of uiNodes) {
          uiNode.remove();
        }
      }
      let label = ((clone && clone.textContent) || '').trim();
      if (!label && (isStrictChunk || (isDedicatedChunk && !isContainerClass))) {
        label = (chip.getAttribute('aria-label') || chip.getAttribute('title') || '').trim();
      }
      if (label) {
        acceptedNodes.push(chip);
        chips.push(label);
      } else if (chip.querySelector('img, video, audio, canvas')) {
        acceptedNodes.push(chip);
        chips.push('[media]');
      } else if (isStrictChunk) {
        acceptedNodes.push(chip);
        chips.push('[attachment]');
      }
    }
    return chips;
  }

  function isPlaceholderOnlyInputText(el, rawText) {
    const norm = normalizePromptPlaceholderText(rawText);
    if (!norm) return true;
    const target = resolvePromptEditableTarget(el);
    if (!isPromptElementLike(target)) return false;
    const key = normalizePromptPlaceholderKey(norm);
    const placeholders = collectPromptPlaceholderCandidates(el, target);
    return placeholders.some((ph) => {
      const phNorm = normalizePromptPlaceholderText(ph);
      if (!phNorm) return false;
      if (norm === phNorm) return true;
      const phKey = normalizePromptPlaceholderKey(phNorm);
      return Boolean(phKey && key === phKey);
    });
  }

  function isPromptInputEmpty(el) {
    const target = resolvePromptEditableTarget(el);
    if (!target || !target.isConnected) return false;
    if (target.matches && (target.matches('.ql-clipboard') || target.closest('.ql-clipboard'))) return false;
    const existing = getEditableInputText(target);
    if (!isPlaceholderOnlyInputText(target, existing)) {
      return false;
    }
    const promptBox = findOutermostPromptComposer(target);
    if (promptBox && getPromptAttachmentChips(promptBox).length > 0) {
      return false;
    }
    return true;
  }

  function isPromptAttachmentLoading(promptBox) {
    if (!promptBox) return false;
    const containers = promptBox.querySelectorAll(
      '.composer-attachments-shelf, .multi-media-row, ms-prompt-media, [data-test-id="prompt-media-container"], .prompt-media-item-container, uploader-file-preview, uploader-image-preview, file-preview, .file-preview-container, [data-test-id="file-preview"], .attachments-container'
    );
    for (const container of containers) {
      // 過去ターン等のスピナー誤検知を防ぐためコンポーザ外領域を除外
      if (container.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(container)) continue;
      const spinners = container.querySelectorAll('mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"]');
      for (const sp of spinners) {
        if (isElementVisible(sp)) return true;
      }
    }
    return false;
  }

  function collectMergedAttachmentChips(containers) {
    if (!containers.length) return [];
    // 親子関係にあるコンテナ間で添付チップが重複計上されるのを防ぐ
    const outerOnly = containers.filter((box) => !containers.some((other) => other !== box && other.contains(box)));
    const targetContainers = outerOnly.length ? outerOnly : containers;
    const chips = [];
    for (const box of targetContainers) {
      for (const label of getPromptAttachmentChips(box)) {
        chips.push(label);
      }
    }
    return chips;
  }

  function getPromptInputSnapshot(runBtn) {
    const { containers, inputEl } = collectPromptContainers(runBtn);
    if (!containers.length && !isComposerInputCandidate(inputEl)) {
      return { text: '', chipCount: 0, chipSignature: '0::', hasContent: false, hasText: false, hasChips: false, hasContainer: false, isAttachmentLoading: false };
    }
    const inputs = collectPromptInputElements(containers, inputEl);
    const textParts = [];
    for (const el of inputs) {
      const val = getEditableInputText(el);
      if (!isPlaceholderOnlyInputText(el, val)) {
        textParts.push(val);
      }
    }
    const chipParts = collectMergedAttachmentChips(containers);
    const combinedText = textParts.join('\n');
    const chipSignature = chipParts.length + '::' + chipParts.join('|');
    const hasText = stripInvisiblePromptChars(combinedText).length > 0;
    const hasChips = chipParts.length > 0;
    const hasContent = hasText || hasChips;
    const isAttachmentLoading = containers.some((box) => isPromptAttachmentLoading(box));
    return {
      text: combinedText,
      chipCount: chipParts.length,
      chipSignature,
      hasContent,
      hasText,
      hasChips,
      hasContainer: true,
      isAttachmentLoading,
    };
  }

  const COMPOSER_EXCLUDED_SELECTOR = 'ms-chat-turn, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, user-query, model-response, bard-sidenav, header, nav, aside, [role="dialog"], [role="toolbar"], [data-aiskel-ui="true"]';

  function isNonMenuActionButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    const popupAttr = btn.getAttribute('aria-haspopup');
    return !popupAttr || popupAttr === 'false';
  }

  function isGeminiMicActionButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    if (btn.closest && btn.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) return true;
    if (btn.matches && btn.matches('button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) return true;
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, btn)
        : isElementVisible(icon)
    );
    // .persistent-mic配下の送信・停止ボタンが親クラスだけで誤除外されないよう先に確定する
    if (btn.matches && btn.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) {
      return false;
    }
    let hasVisibleMicIcon = false;
    if (btn.querySelectorAll) {
      const icons = btn.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches && icon.matches('.send-button-icon, .send-icon, .stop-icon')) return false;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'arrow_upward' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'send' || iconText === 'arrow_upward' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return false;
        }
        if (
          fontIcon === 'mic' || fontIcon === 'mic_none' || fontIcon === 'settings_voice' || fontIcon === 'keyboard_voice' ||
          iconText === 'mic' || iconText === 'mic_none' || iconText === 'settings_voice' || iconText === 'keyboard_voice'
        ) {
          hasVisibleMicIcon = true;
        }
      }
    }
    if (hasVisibleMicIcon) return true;
    const lbl = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('mattooltip') || '',
      btn.getAttribute('data-tooltip') || '',
    ].join(' ').trim();
    const isMicLabel = Boolean(lbl && /(?:^|\b)(?:mic|microphone|dictat\w*|voice\s*(?:input|search|chat)?)(?:\b|$)|マイク|音声(?:入力)?/i.test(lbl));
    const hasSendOrStop = Boolean(lbl && /(?:^|\b)(?:send|submit|run|stop|cancel)(?:\b|$)|送信|実行|停止|中止/i.test(lbl));
    if (isMicLabel && !/(?:^|\b)(?:send|submit)(?:\b|$)|送信/i.test(lbl)) return true;
    if (hasSendOrStop) return false;
    if (btn.matches && btn.matches('.persistent-mic')) return true;
    if (btn.closest && btn.closest('.persistent-mic')) return true;
    return false;
  }

  function findSubmitButtonInRunHost(runHost, eventTarget) {
    if (!runHost || runHost.nodeType !== 1) return null;
    const targetEl = eventTarget && eventTarget.nodeType === 3 ? eventTarget.parentElement : eventTarget;
    if (targetEl && typeof targetEl.closest === 'function') {
      const clickedBtn = targetEl.closest('button, [role="button"]');
      if (clickedBtn && runHost.contains(clickedBtn) && isElementVisible(clickedBtn)) {
        return clickedBtn;
      }
    }
    // querySelectorAllのDOM出現順でaria-haspopupメニューボタンを誤選択しないよう段階探索
    const prioritySelectors = [
      'button.ctrl-enter-submits',
      'button:not([aria-haspopup]), [role="button"]:not([aria-haspopup])',
      'button[aria-haspopup="false"], [role="button"][aria-haspopup="false"]',
      'button, [role="button"]',
    ];
    for (const sel of prioritySelectors) {
      const candidates = runHost.querySelectorAll(sel);
      for (const cand of candidates) {
        if (isElementVisible(cand)) return cand;
      }
    }
    return runHost;
  }

  function findPromptRunButton() {
    const selectors = [
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button.ctrl-enter-submits',
      'ms-prompt-box ms-run-button.composer-send-button button.ctrl-enter-submits',
      'ms-run-button.composer-send-button button.ctrl-enter-submits',
      'ms-run-button button.ctrl-enter-submits',
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button, ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-renderer ms-chunk-editor footer ms-run-button button, ms-prompt-renderer ms-chunk-editor footer ms-run-button [role="button"]',
      'ms-prompt-renderer ms-prompt-box ms-run-button button, ms-prompt-renderer ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-input-wrapper ms-run-button button, ms-prompt-input-wrapper ms-run-button [role="button"]',
      'ms-prompt-box ms-run-button button, ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-renderer ms-run-button button, ms-chunk-editor ms-run-button button, ms-run-button button, ms-run-button [role="button"]',
      'ms-prompt-box button[type="submit"], ms-prompt-input-wrapper button[type="submit"], ms-chunk-editor button[type="submit"]',
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-area-v2 button.send-button, input-area-v2 button.stop, input-area-v2 button.stop-button',
      'input-area-v2 [data-test-id="send-button"], input-area-v2 [data-test-id="stop-button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      'input-container button.send-button, input-container button.stop, input-container button.stop-button',
      'input-container [data-test-id="send-button"], input-container [data-test-id="stop-button"]',
      '.input-area-container .send-button-container button, .input-area-container button.send-button',
      '.send-button-container button.send-button, .send-button-container button, .send-button-container [role="button"]',
      'button.send-button',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-area-v2 button[aria-label*="送信"], input-area-v2 button[aria-label*="Send message" i], input-area-v2 button[aria-label*="Send prompt" i], input-area-v2 button[aria-label="Send" i], input-container button[aria-label*="プロンプトを送信"], input-container button[aria-label*="送信"], input-container button[aria-label*="Send message" i], input-container button[aria-label*="Send prompt" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="送信"], .input-area-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label="Send" i]',
    ];
    for (const sel of selectors) {
      const buttons = document.querySelectorAll(sel);
      let fallbackBtn = null;
      for (const btn of buttons) {
        if (btn.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(btn) || isGeminiMicActionButton(btn)) continue;
        if (isNonMenuActionButton(btn)) {
          return btn;
        }
        if (!fallbackBtn) fallbackBtn = btn;
      }
      if (fallbackBtn) return fallbackBtn;
    }
    const isIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"]');
    for (const btn of composerBtns) {
      if (btn.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(btn) || isGeminiMicActionButton(btn) || !isNonMenuActionButton(btn)) continue;
      const sendIcon = btn.querySelector('mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .send-button-icon');
      if (sendIcon && isIconVisible(sendIcon, btn)) return btn;
    }
    return null;
  }

  function findOutermostPromptComposer(el) {
    if (!el || typeof el.closest !== 'function') return null;
    // footerやラッパー兄弟の添付を取りこぼさないよう最外コンポーザを取得
    let best = null;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.matches && cur.matches('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav, #chat-history, infinite-scroller[data-test-id="chat-history-container"]')) break;
      if (
        cur.matches &&
        cur.matches('footer, ms-prompt-input-wrapper, ms-prompt-box, input-container, input-area-v2, .input-area-container, .text-input-field, rich-textarea') &&
        isElementVisible(cur)
      ) {
        best = cur;
      }
      cur = cur.parentElement;
    }
    if (best) return best;
    const fallback = el.closest('form, ms-chunk-editor, ms-prompt-renderer');
    if (
      fallback &&
      !fallback.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav') &&
      (!fallback.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || fallback.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(fallback)
    ) {
      return fallback;
    }
    return null;
  }

  function collectPromptContainers(runBtn) {
    const containers = [];
    const addContainer = (node) => {
      if (!node || node.nodeType !== 1 || !isElementVisible(node)) return;
      if (!containers.includes(node)) {
        containers.push(node);
      }
    };
    const fromRun = findOutermostPromptComposer(runBtn);
    addContainer(fromRun);
    const inputEl = findPromptInputElement();
    if (inputEl) {
      const fromInput = findOutermostPromptComposer(inputEl);
      addContainer(fromInput || inputEl.parentElement || inputEl);
    }
    // Runボタンと入力欄が別コンテナへ分離したUIでも両方を検査できるよう上位コンポーザを補完
    const anchor = runBtn || inputEl;
    if (anchor && typeof anchor.closest === 'function') {
      const sharedComposer = anchor.closest('form, ms-chunk-editor, ms-prompt-renderer, input-container, input-area-v2');
      if (
        sharedComposer &&
        !sharedComposer.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav') &&
        (!sharedComposer.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || sharedComposer.matches('input-container, input-area-v2, .input-area-container') || sharedComposer.closest('input-container, input-area-v2, .input-area-container'))
      ) {
        addContainer(sharedComposer);
      }
    }
    return { containers, inputEl };
  }

  function resolvePromptContainer(runBtn) {
    const { containers } = collectPromptContainers(runBtn);
    return containers.length ? containers[0] : null;
  }

  function isComposerInputCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest(COMPOSER_EXCLUDED_SELECTOR)) {
      return false;
    }
    if (el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !el.closest('input-area-v2, .input-area-container, input-container')) {
      return false;
    }
    // Quillの非表示クリップボード用補助要素をプロンプト入力欄と誤認しない
    if (el.matches('.ql-clipboard') || el.closest('.ql-clipboard')) {
      return false;
    }
    // .ql-editor内の<p>等(親継承でisContentEditable)を独立入力欄と誤認しない
    const parentEditable = el.parentElement && typeof el.parentElement.closest === 'function'
      ? el.parentElement.closest('.ql-editor, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')
      : null;
    if (parentEditable && !el.hasAttribute('contenteditable') && el.getAttribute('role') !== 'textbox') {
      return false;
    }
    return isElementVisible(el) && isEditableInputElement(el);
  }

  function collectPromptInputElements(containers, directInputEl) {
    const rawCandidates = [];
    const addCandidate = (el) => {
      const normalized = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
      if (isComposerInputCandidate(normalized) && !rawCandidates.includes(normalized)) {
        rawCandidates.push(normalized);
      }
    };
    addCandidate(directInputEl);
    // OSペースト先のactiveElementが別ラッパー下にあってもテキストを捕捉する
    if (document.activeElement && document.activeElement.nodeType === 1) {
      addCandidate(document.activeElement);
    }
    for (const box of containers) {
      const found = box.querySelectorAll('textarea, input, [contenteditable], [role="textbox"]');
      for (const el of found) {
        addCandidate(el);
      }
    }
    // 親ラッパーと内側入力要素の二重カウントを防ぐため最内側の要素のみ残す
    return rawCandidates.filter((el) => !rawCandidates.some((other) => other !== el && el.contains(other)));
  }

  function isEditableInputElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true') {
      return false;
    }
    if (el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard'))) {
      return false;
    }
    if (
      el.getAttribute('tabindex') === '-1' &&
      el.getAttribute('role') !== 'textbox' &&
      !(el.classList && el.classList.contains('ql-editor')) &&
      el.closest &&
      el.closest('rich-textarea')
    ) {
      return false;
    }
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    const ceAttr = el.getAttribute('contenteditable');
    const ce = typeof ceAttr === 'string' ? ceAttr.trim().toLowerCase() : null;
    if (ce === 'false') return false;
    if (el.isContentEditable || ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    return el.getAttribute('role') === 'textbox';
  }

  function canTriggerKeyboardSubmit(ev) {
    const target = ev.target && ev.target.nodeType === 1 ? ev.target : document.activeElement;
    if (!isEditableInputElement(target)) return false;
    const visibleButtons = Array.from(document.querySelectorAll('ms-run-button')).filter((el) => isElementVisible(el));
    if (visibleButtons.length > 0 && visibleButtons.every((btn) => isRunButtonDisabled(btn))) {
      return false;
    }
    if (!visibleButtons.length) {
      const geminiButtons = Array.from(
        document.querySelectorAll('input-area-v2 .send-button-container button, input-container .send-button-container button, .input-area-container .send-button-container button, .send-button-container button.send-button, button.send-button, [data-test-id="send-button"], [data-test-id="stop-button"]')
      ).filter((el) => isElementVisible(el) && !isGeminiMicActionButton(el));
      if (geminiButtons.length > 0 && geminiButtons.every((btn) => isRunButtonDisabled(btn))) {
        return false;
      }
    }
    return true;
  }

  function pickComposerInputFromBox(box) {
    if (!box || box.nodeType !== 1) return null;
    // DOM出現順で親ラッパーのrole="textbox"より内側.ql-editorを優先するため段階探索
    const preferredSelectors = [
      'textarea[formcontrolname="promptText"]',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard), rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      'rich-textarea [contenteditable="true"]:not(.ql-clipboard), rich-textarea [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea [role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
    ];
    for (const sel of preferredSelectors) {
      const preferred = box.querySelectorAll(sel);
      for (const el of preferred) {
        if (isComposerInputCandidate(el)) return el;
      }
    }
    const inputs = box.querySelectorAll('textarea, [contenteditable="true"]:not(.ql-clipboard), [contenteditable=""]:not(.ql-clipboard), [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [role="textbox"]:not(.ql-clipboard)');
    for (const el of inputs) {
      if (isComposerInputCandidate(el)) return el;
    }
    if (isComposerInputCandidate(box)) return box;
    return null;
  }

  function findPromptInputElement(preferredRoot) {
    if (
      preferredRoot &&
      preferredRoot.nodeType === 1 &&
      !preferredRoot.closest(COMPOSER_EXCLUDED_SELECTOR) &&
      (!preferredRoot.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || preferredRoot.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(preferredRoot)
    ) {
      const direct = pickComposerInputFromBox(preferredRoot);
      if (direct) return direct;
    }
    // querySelectorAllのDOM出現順ではなく具象セレクタの優先順位で探索
    const boxSelectors = [
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box',
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-input-wrapper',
      'ms-prompt-renderer ms-prompt-box',
      'ms-prompt-input-wrapper',
      'ms-prompt-box',
      'ms-autosize-textarea',
      'input-area-v2 .input-area-container rich-textarea',
      'input-area-v2 .text-input-field rich-textarea',
      'input-area-v2 rich-textarea',
      'input-area-v2 .input-area-container',
      'input-area-v2',
      'input-container rich-textarea',
      'input-container',
      '.input-area-container.is-zero-state',
      '.input-area-container',
      '.text-input-field rich-textarea',
      '.text-input-field',
      'rich-textarea',
      'footer',
      'ms-chunk-editor',
      'ms-prompt-renderer',
      'form',
    ];
    for (const boxSel of boxSelectors) {
      const boxes = document.querySelectorAll(boxSel);
      for (const box of boxes) {
        if (box.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(box)) continue;
        if (box.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !box.closest('input-area-v2, .input-area-container, input-container')) continue;
        const found = pickComposerInputFromBox(box);
        if (found) return found;
      }
    }
    if (document.activeElement && document.activeElement.nodeType === 1) {
      const activeCandidate = typeof resolvePromptEditableTarget === 'function'
        ? resolvePromptEditableTarget(document.activeElement)
        : document.activeElement;
      if (isComposerInputCandidate(activeCandidate)) {
        return activeCandidate;
      }
    }
    const preferredFallbacks = document.querySelectorAll(
      'textarea[formcontrolname="promptText"], rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard), rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)'
    );
    for (const el of preferredFallbacks) {
      if (isComposerInputCandidate(el)) return el;
    }
    const fallbackInputs = document.querySelectorAll('footer textarea, textarea, [role="textbox"], [contenteditable]');
    for (const el of fallbackInputs) {
      if (isComposerInputCandidate(el)) {
        return el;
      }
    }
    return null;
  }

  function pasteTextIntoPromptInput(el, text) {
    const resolved = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    const targetEl = (
      resolved &&
      resolved.nodeType === 1 &&
      resolved.matches &&
      resolved.matches('rich-textarea') &&
      resolved.querySelector('.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)')
    ) || resolved;
    if (!targetEl || !targetEl.isConnected) return false;
    if (targetEl.matches && (targetEl.matches('.ql-clipboard') || targetEl.closest('.ql-clipboard'))) return false;
    if (targetEl.disabled || targetEl.readOnly) return false;
    if (targetEl.getAttribute && (targetEl.getAttribute('contenteditable') === 'false' || targetEl.getAttribute('aria-readonly') === 'true' || targetEl.getAttribute('aria-disabled') === 'true')) return false;
    const tag = (targetEl.tagName || '').toUpperCase();
    // .ql-editor未解決のrich-textareaホスト自体をDOM操作で破壊しない
    if (tag === 'RICH-TEXTAREA' && !targetEl.isContentEditable) return false;
    try {
      targetEl.focus({ preventScroll: true });
    } catch (_e) {
      try { targetEl.focus(); } catch (_e2) {}
    }
    const isWindowUnfocused = typeof document.hasFocus === 'function' && !document.hasFocus();
    // 非フォーカス時にDOM貼り付けしてもフレームワーク側が活性化するようfocus/focusinを補完
    if (isWindowUnfocused) {
      try {
        targetEl.dispatchEvent(new FocusEvent('focus', { bubbles: false, composed: true }));
      } catch (_e) {}
      try {
        targetEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      } catch (_e) {}
    }
    const rawText = String(text == null ? '' : text);
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const proto = tag === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') {
        desc.set.call(targetEl, rawText);
      } else {
        targetEl.value = rawText;
      }
      const evData = rawText.length <= 256 ? rawText : null;
      try {
        targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: 'insertFromPaste', data: evData }));
      } catch (_e) {
        targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      try {
        if (typeof targetEl.setSelectionRange === 'function') {
          targetEl.setSelectionRange(rawText.length, rawText.length);
        }
        targetEl.scrollTop = targetEl.scrollHeight;
      } catch (_e) {}
      return true;
    }
    const isQuillEditor = Boolean(
      (targetEl.classList && targetEl.classList.contains('ql-editor')) ||
      (targetEl.closest && targetEl.closest('rich-textarea'))
    );
    const hasVisiblePromptText = (val) => (
      typeof stripInvisiblePromptChars === 'function'
        ? Boolean(stripInvisiblePromptChars(val))
        : Boolean(String(val || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').trim())
    );
    const expectedNonEmpty = hasVisiblePromptText(rawText);
    const applyFallbackNodes = () => {
      let dt = null;
      if (expectedNonEmpty && typeof DataTransfer === 'function') {
        try {
          dt = new DataTransfer();
          dt.setData('text/plain', rawText);
        } catch (_e) {
          dt = null;
        }
      }
      try {
        targetEl.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: expectedNonEmpty ? 'insertFromPaste' : 'deleteContentBackward',
          data: null,
          dataTransfer: dt,
        }));
      } catch (_e) {}
      const frag = document.createDocumentFragment();
      const lines = rawText.split(/\r?\n/);
      if (isQuillEditor) {
        // Quillの行構造(<p>ブロック)を維持してAngular側の入力検知と同期する
        for (let i = 0; i < lines.length; i += 1) {
          const p = document.createElement('p');
          if (lines[i]) {
            p.appendChild(document.createTextNode(lines[i]));
          } else {
            p.appendChild(document.createElement('br'));
          }
          frag.appendChild(p);
        }
        while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
        targetEl.appendChild(frag);
        if (targetEl.classList) {
          targetEl.classList.toggle('ql-blank', !expectedNonEmpty);
        }
        return;
      }
      for (let i = 0; i < lines.length; i += 1) {
        if (i > 0) frag.appendChild(document.createElement('br'));
        if (lines[i]) frag.appendChild(document.createTextNode(lines[i]));
      }
      while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
      targetEl.appendChild(frag);
    };
    const normLines = (val) => {
      const cleaned = typeof stripInvisiblePromptChars === 'function'
        ? stripInvisiblePromptChars(val)
        : String(val || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
      // contenteditableが半角空白をNBSPへ変換する環境差で有効なexecCommand結果を破棄しない
      return cleaned.replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n').replace(/\n+/g, '\n').trim();
    };
    const readEditableText = (node) => (
      typeof getEditableInputText === 'function' ? getEditableInputText(node) : (node.textContent || '')
    );
    let usedFallback = false;
    // 非フォーカス時はexecCommandが不安定なためDOM直接反映パスへ直行する
    if (isWindowUnfocused) {
      applyFallbackNodes();
      usedFallback = true;
    } else {
      try {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(targetEl);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        const inserted = Boolean(
          document.execCommand && (
            expectedNonEmpty
              ? document.execCommand('insertText', false, rawText)
              : (document.execCommand('delete', false) || document.execCommand('insertText', false, ''))
          )
        );
        const afterInsertText = readEditableText(targetEl);
        const onlyPlaceholder = typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, afterInsertText);
        // execCommandの部分挿入・置換失敗・空クリア無視を検知してDOMフォールバックへ切替
        const failedClear = !expectedNonEmpty && hasVisiblePromptText(afterInsertText) && !onlyPlaceholder;
        const failedInsertOrReplace = Boolean(
          expectedNonEmpty &&
          normLines(afterInsertText) !== normLines(rawText)
        );
        if (!inserted || failedClear || failedInsertOrReplace || (expectedNonEmpty && (!hasVisiblePromptText(afterInsertText) || onlyPlaceholder))) {
          applyFallbackNodes();
          usedFallback = true;
        }
      } catch (_e) {
        applyFallbackNodes();
        usedFallback = true;
      }
    }
    if (isQuillEditor && targetEl.classList) {
      const currentText = readEditableText(targetEl);
      const isEmptyNow = !hasVisiblePromptText(currentText) || (typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, currentText));
      targetEl.classList.toggle('ql-blank', isEmptyNow);
    }
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        const lastChild = targetEl.lastChild;
        // 末尾の<br>等void要素内部へキャレットが配置されるのを防止
        const anchorNode = (
          lastChild &&
          (lastChild.nodeType === 3 || (lastChild.nodeType === 1 && lastChild.tagName !== 'BR'))
        ) ? lastChild : targetEl;
        range.selectNodeContents(anchorNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_e) {}
    const syncInputType = !expectedNonEmpty
      ? 'deleteContentBackward'
      : (usedFallback && isQuillEditor ? 'insertText' : 'insertFromPaste');
    const syncData = syncInputType === 'insertText' && rawText.length <= 256 ? rawText : null;
    try {
      targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: syncInputType, data: syncData }));
    } catch (_e) {
      targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  }

  const SIGN_IN_CTA_RE = /^(?:sign[\s-]*in|log[\s-]*in|ログイン|サインイン)(?:\b|$)/i;
  const AUTH_ERROR_TEXT_RE = /\b(?:unauthenticated|not\s+authenticated|authentication\s+(?:failed|required|error)|session\s+expired|sign\s*in\s+(?:required|to\s+continue)|log\s*in\s+(?:required|to\s+continue)|please\s+(?:sign|log)\s*in|failed\s+to\s+authenticate)\b|未認証|認証(?:に失敗|エラー|が必要)|セッションが(?:切れ|無効)|(?:サインイン|ログイン)が必要|再(?:ログイン|サインイン)/i;
  const PERMISSION_ERROR_TEXT_RE = /\b(?:permission\s+denied|do\s+not\s+have\s+(?:permission|access)|don'?t\s+have\s+(?:permission|access)|insufficient\s+permissions?|access\s+denied|unauthorized|forbidden|not\s+authorized|failed\s+to\s+load|unable\s+to\s+load|region\s+is\s+not\s+supported|not\s+available\s+in\s+your\s+(?:country|region))\b|(?:error|status|code|http)\s*[:#]?\s*(?:401|403)\b|\b(?:401|403)\s+(?:unauthorized|forbidden|error)\b|権限がありません|アクセス権がありません|アクセスが拒否|許可されていません|利用権限|読み込みに失敗|読み込めませんでした|お住まいの地域/i;
  const TOS_ERROR_TEXT_RE = /\bterms\s+of\s+service\b|\baccept\s+(?:the\s+)?terms\b|利用規約/i;
  const MODEL_PLACEHOLDER_RE = /^(?:select\s+(?:a\s+)?model|choose\s+(?:a\s+)?model|no\s+models?(?:\s+available)?|loading(?:\s+models?)?\.{0,3}|モデルを選択|モデルを読み込み中\.{0,3}|読み込み中\.{0,3}|-+)$/i;

  function isGeminiReadinessContext() {
    const loc = parseThreadLocation(window.location.href);
    if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
      return true;
    }
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box')) {
      return false;
    }
    return Boolean(
      document.querySelector(
        'input-area-v2, infinite-scroller[data-test-id="chat-history-container"], #chat-history, user-query, model-response, bard-mode-switcher, bard-sidenav, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, input-container'
      )
    );
  }

  function isAuthRedirectLocation(rawUrl) {
    try {
      const u = new URL(rawUrl || window.location.href);
      const host = (u.hostname || '').toLowerCase();
      if (
        host === 'accounts.google.com' ||
        host.endsWith('.accounts.google.com') ||
        host === 'consent.google.com'
      ) {
        return true;
      }
      const path = (u.pathname || '').toLowerCase();
      return /\/(?:servicelogin|accountchooser|signin|v3\/signin|checkcookie|interactivelogin|oauth|logout)(?:\/|$)/i.test(path);
    } catch (_e) {
      return false;
    }
  }

  function extractVisibleLabelWithoutIcons(el) {
    if (!el || typeof el.cloneNode !== 'function') return '';
    const clone = el.cloneNode(true);
    if (clone && typeof clone.querySelectorAll === 'function') {
      const stripNodes = clone.querySelectorAll(
        'mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [data-aiskel-ui="true"]'
      );
      for (const n of stripNodes) {
        n.remove();
      }
    }
    return ((clone && clone.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function hasVisibleLoadingIndicator(root) {
    if (!root || !root.isConnected) return false;
    if (root.getAttribute && root.getAttribute('aria-busy') === 'true' && isElementVisible(root)) return true;
    const nodes = root.querySelectorAll(
      'mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [aria-busy="true"], [class*="skeleton"], [class*="shimmer"]'
    );
    for (const node of nodes) {
      if (node.closest('[data-aiskel-ui="true"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden')) continue;
      if (isElementVisible(node)) return true;
    }
    return false;
  }

  function detectAuthOrPermissionError() {
    const signInLinks = document.querySelectorAll(
      'a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/AccountChooser"], a[href*="accounts.google.com/v3/signin"], a[href*="accounts.google.com/signin"]'
    );
    for (const link of signInLinks) {
      if (link.closest('ms-chat-turn, ms-prompt-box, user-query, model-response, input-area-v2, input-container, #chat-history, infinite-scroller[data-test-id="chat-history-container"], [data-aiskel-ui="true"]')) continue;
      if (isElementVisible(link)) {
        const msg = extractVisibleLabelWithoutIcons(link) || (link.getAttribute('aria-label') || 'Sign in').trim();
        return { hasError: true, kind: 'sign_in_required', message: msg };
      }
    }
    const ctaCandidates = document.querySelectorAll(
      'ms-account-switcher button, ms-account-switcher a, header button, header a, ms-header button, ms-header a, top-bar-actions button, top-bar-actions a, #gb a, #gb button, [role="banner"] button, [role="banner"] a, [role="dialog"] button, [role="dialog"] a'
    );
    for (const cta of ctaCandidates) {
      if (cta.closest('ms-chat-turn, ms-prompt-box, user-query, model-response, input-area-v2, input-container, #chat-history, infinite-scroller[data-test-id="chat-history-container"], [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(cta)) continue;
      // Material Icon名(login等)の誤検知を防ぐためアイコン要素を除いた文言で判定
      const labels = [
        (cta.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
        (cta.getAttribute('title') || '').replace(/\s+/g, ' ').trim(),
        extractVisibleLabelWithoutIcons(cta),
      ];
      for (const label of labels) {
        if (label && SIGN_IN_CTA_RE.test(label)) {
          return { hasError: true, kind: 'sign_in_required', message: label };
        }
      }
    }
    // 会話履歴やプロンプト入力中の文字列を誤検知しないようUI通知領域のみ検査
    const overlaySelector = 'mat-snack-bar-container, .mat-mdc-snack-bar-container, simple-snack-bar, [role="alert"], [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"]';
    const bannerSelector = 'ms-error-banner, ms-banner, [class*="error-banner"], [class*="permission-error"], [class*="auth-error"], [data-test-id*="error"], .error-message, .error-state';
    const overlays = document.querySelectorAll(overlaySelector);
    for (const el of overlays) {
      if (el.closest('ms-chat-turn, ms-prompt-box, ms-prompt-input-wrapper, user-query, model-response, input-area-v2, input-container, rich-textarea, #chat-history, infinite-scroller[data-test-id="chat-history-container"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (AUTH_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'auth_error', message: text.slice(0, 240) };
      }
      if (PERMISSION_ERROR_TEXT_RE.test(text) || TOS_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'permission_error', message: text.slice(0, 240) };
      }
    }
    const banners = document.querySelectorAll(bannerSelector);
    for (const el of banners) {
      if (el.closest('ms-chat-turn, ms-prompt-box, ms-prompt-input-wrapper, user-query, model-response, input-area-v2, input-container, rich-textarea, #chat-history, infinite-scroller[data-test-id="chat-history-container"], textarea, input, [contenteditable], ms-system-instructions, ms-code-block, pre, code, nav, aside, [role="navigation"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (AUTH_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'auth_error', message: text.slice(0, 240) };
      }
      const isExplicitErrorBanner = !el.matches('ms-banner') || el.matches('[class*="error"], [data-test-id*="error"]');
      if (PERMISSION_ERROR_TEXT_RE.test(text) || (isExplicitErrorBanner && TOS_ERROR_TEXT_RE.test(text))) {
        return { hasError: true, kind: 'permission_error', message: text.slice(0, 240) };
      }
    }
    return { hasError: false, kind: '', message: '' };
  }

  function getAccountAuthState() {
    const loc = parseThreadLocation(window.location.href);
    const isGeminiContext = isGeminiReadinessContext();
    const email = detectLoggedInAccountEmail();
    const allSwitchers = Array.from(document.querySelectorAll('ms-account-switcher')).filter(
      (el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')
    );
    const visibleSwitchers = allSwitchers.filter((el) => isElementVisible(el));
    let isLoading = false;
    let signInRequired = false;
    let hasIdentityUi = false;
    for (const sw of visibleSwitchers) {
      if (hasVisibleLoadingIndicator(sw)) {
        isLoading = true;
      }
      const ctas = sw.querySelectorAll('a[href*="ServiceLogin"], a[href*="AccountChooser"], button, a, [role="button"]');
      for (const cta of ctas) {
        if (!isElementVisible(cta)) continue;
        const visibleText = extractVisibleLabelWithoutIcons(cta);
        const attrLabel = (cta.getAttribute('aria-label') || cta.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        const labelCandidates = [attrLabel, visibleText];
        if (
          cta.matches('a[href*="ServiceLogin"], a[href*="AccountChooser"], a[href*="v3/signin"]') ||
          labelCandidates.some((lbl) => lbl && SIGN_IN_CTA_RE.test(lbl))
        ) {
          signInRequired = true;
          continue;
        }
        const hasEmailAttr = Boolean(cta.getAttribute('data-email')) || labelCandidates.some((lbl) => /@/.test(lbl));
        const hasAccountLabel = labelCandidates.some((lbl) => /(?:google|account|アカウント|profile|プロフィール)/i.test(lbl));
        const avatarImg = cta.querySelector('img[src]');
        const hasAvatar = Boolean(avatarImg && isElementVisible(avatarImg) && avatarImg.complete !== false);
        if (hasEmailAttr || (hasAccountLabel && (hasAvatar || visibleText.length > 0 || attrLabel.length > 0)) || hasAvatar) {
          hasIdentityUi = true;
        }
      }
    }
    let hasHeaderIdentity = false;
    if (!visibleSwitchers.length) {
      const headerNodes = document.querySelectorAll(
        'header [aria-label*="@"], ms-header [aria-label*="@"], [role="banner"] [aria-label*="@"], top-bar-actions [aria-label*="@"], #gb [aria-label*="@"], a[href*="SignOutOptions"][aria-label*="@"], a[href*="accounts.google.com"][aria-label*="@"], button[aria-label*="Google"][aria-label*="@"], a[aria-label*="Google"][aria-label*="@"], header [data-email*="@"], ms-header [data-email*="@"], top-bar-actions [data-email*="@"], #gb [data-email*="@"]'
      );
      for (const node of headerNodes) {
        if (!node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]') && isElementVisible(node)) {
          hasHeaderIdentity = true;
          break;
        }
      }
      if (!hasHeaderIdentity && isGeminiContext) {
        // 未ログイン時の「Googleアプリ」ボタン誤認を防ぐためアカウントUIに限定して検査
        const geminiAccountNodes = document.querySelectorAll(
          'a[href*="SignOutOptions"], button[aria-label*="Google アカウント"], a[aria-label*="Google アカウント"], [role="button"][aria-label*="Google アカウント"], button[aria-label*="Google Account"], a[aria-label*="Google Account"], [role="button"][aria-label*="Google Account"], #gb img[src*="googleusercontent.com"], top-bar-actions img[src*="googleusercontent.com"], header img[src*="googleusercontent.com"], [role="banner"] img[src*="googleusercontent.com"], #gb img[src*="lh3.google.com"], top-bar-actions img[src*="lh3.google.com"], header img[src*="lh3.google.com"], [role="banner"] img[src*="lh3.google.com"]'
        );
        for (const node of geminiAccountNodes) {
          if (node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]') || !isElementVisible(node)) continue;
          if (node.matches && node.matches('a[href*="ServiceLogin"], a[href*="AccountChooser"], a[href*="v3/signin"]')) continue;
          if (node.tagName === 'IMG' && node.complete === false) continue;
          const lbl = (node.getAttribute('aria-label') || node.getAttribute('title') || extractVisibleLabelWithoutIcons(node) || '').trim();
          if (lbl && (SIGN_IN_CTA_RE.test(lbl) || /(?:sign[\s-]*in|log[\s-]*in|ログイン|サインイン)/i.test(lbl))) continue;
          hasHeaderIdentity = true;
          break;
        }
      }
    }
    let confirmed = false;
    if (!signInRequired && !isLoading) {
      confirmed = visibleSwitchers.length > 0
        ? (Boolean(email) || hasIdentityUi)
        : (hasHeaderIdentity || (isGeminiContext && Boolean(email)));
    }
    let authUserMismatch = false;
    // スイッチャー読込完了前にemail空文字でauthuser不一致と誤認するのを防止
    if (!isLoading && loc && loc.authUser) {
      if (loc.authUser.indexOf('@') !== -1) {
        if (email && email.toLowerCase() !== loc.authUser) {
          authUserMismatch = true;
          confirmed = false;
        }
      } else if (/^\d+$/.test(loc.authUser) && loc.accountPrefix) {
        if (loc.accountPrefix !== ('/u/' + loc.authUser)) {
          authUserMismatch = true;
          confirmed = false;
        }
      }
    }
    return {
      hasSwitcher: allSwitchers.length > 0,
      hasVisibleSwitcher: visibleSwitchers.length > 0,
      email,
      isLoading,
      signInRequired,
      authUserMismatch,
      confirmed,
    };
  }

  function extractModelSelectorLabel(el) {
    let label = extractVisibleLabelWithoutIcons(el);
    if (!label && el && typeof el.querySelector === 'function') {
      const trigger = el.querySelector('[data-test-id="bard-mode-menu-button"][aria-label], button[aria-label], [role="button"][aria-label], [role="combobox"][aria-label], mat-select[aria-label]');
      if (trigger) {
        label = (trigger.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      }
    }
    if (!label && el && typeof el.getAttribute === 'function') {
      label = (el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    }
    return label;
  }

  function isControlDisabled(el) {
    if (!el) return false;
    if (el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
      return true;
    }
    const inner = el.querySelector('button, [role="button"], [role="combobox"], mat-select');
    if (inner && (inner.disabled || inner.hasAttribute('disabled') || inner.getAttribute('aria-disabled') === 'true')) {
      return true;
    }
    return false;
  }

  function getModelSelectorState() {
    const allSelectors = Array.from(document.querySelectorAll('ms-model-selector')).filter(
      (el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')
    );
    const visibleSelectors = allSelectors.filter((el) => isElementVisible(el));
    const target = visibleSelectors[0] || allSelectors[0] || null;
    if (target) {
      const loadingNode = target.querySelector(
        'mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [aria-busy="true"], [class*="skeleton"], [class*="shimmer"]'
      );
      const isLoading = target.getAttribute('aria-busy') === 'true' || Boolean(
        loadingNode && (visibleSelectors.length ? isElementVisible(loadingNode) : loadingNode.isConnected)
      );
      const isDisabled = isControlDisabled(target);
      const modelName = extractModelSelectorLabel(target);
      const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
      const isReady = !isLoading && !isDisabled && !isPlaceholder;
      return {
        hasSelector: true,
        isVisible: visibleSelectors.length > 0,
        isLoading,
        isDisabled,
        modelName: isPlaceholder ? '' : modelName,
        isReady,
      };
    }
    const settingsHosts = document.querySelectorAll('ms-run-settings, ms-prompt-options');
    for (const host of settingsHosts) {
      if (host.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (hasVisibleLoadingIndicator(host)) {
        return { hasSelector: false, isVisible: false, isLoading: true, isDisabled: false, modelName: '', isReady: false };
      }
    }
    const geminiSelectors = Array.from(
      document.querySelectorAll(
        'bard-mode-switcher, [data-test-id="bard-mode-menu-button"], model-picker, .model-picker-container'
      )
    ).filter((el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]'));
    const visibleGeminiSelectors = geminiSelectors.filter((el) => isElementVisible(el));
    if (visibleGeminiSelectors.length) {
      // ラベルなしの外側ラッパーでブロックしないよう準備済み・ラベル有りの候補を優先
      let chosenState = null;
      for (const cand of visibleGeminiSelectors) {
        const ancestorLoading = visibleGeminiSelectors.some(
          (other) => other !== cand && other.contains(cand) && (other.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(other))
        );
        const isLoading = ancestorLoading || cand.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(cand);
        const isDisabled = isControlDisabled(cand);
        const modelName = extractModelSelectorLabel(cand);
        const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
        const state = {
          hasSelector: true,
          isVisible: true,
          isLoading,
          isDisabled,
          modelName: isPlaceholder ? '' : modelName,
          isReady: !isLoading && !isDisabled && !isPlaceholder,
        };
        if (state.isReady) return state;
        if (!chosenState || (state.modelName && !chosenState.modelName) || (state.isLoading && !chosenState.isLoading)) {
          chosenState = state;
        }
      }
      if (chosenState) return chosenState;
    }
    if (geminiSelectors.some((el) => el.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(el))) {
      return { hasSelector: true, isVisible: false, isLoading: true, isDisabled: false, modelName: '', isReady: false };
    }
    const fallbackChips = document.querySelectorAll(
      '[data-test-id*="model-selector"], button[class*="model-selector"], ms-run-settings ms-model-card, ms-prompt-options ms-model-card, ms-header ms-model-card, ms-toolbar ms-model-card'
    );
    for (const chip of fallbackChips) {
      if (chip.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]') || !isElementVisible(chip)) continue;
      const isLoading = hasVisibleLoadingIndicator(chip);
      const isDisabled = isControlDisabled(chip);
      const modelName = extractModelSelectorLabel(chip);
      const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
      return {
        hasSelector: true,
        isVisible: true,
        isLoading,
        isDisabled,
        modelName: isPlaceholder ? '' : modelName,
        isReady: !isLoading && !isDisabled && !isPlaceholder,
      };
    }
    return { hasSelector: false, isVisible: false, isLoading: false, isDisabled: false, modelName: '', isReady: false };
  }

  function hasPageInitializationLoader() {
    if (document.readyState === 'loading') return true;
    const dedicatedLoaders = document.querySelectorAll(
      'ms-chat-loading-indicator, ms-loading-spinner, ms-page-loader, .app-loading, .splash-screen, .loading-overlay'
    );
    for (const loader of dedicatedLoaders) {
      if (loader.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (isElementVisible(loader)) return true;
    }
    const shellContainers = document.querySelectorAll(
      'ms-app, ms-header, ms-navbar, ms-account-switcher, ms-model-selector, ms-run-settings, ms-chunk-editor, ms-prompt-renderer, ms-chat-session, chat-app, bard-sidenav, chat-window, input-area-v2, main'
    );
    for (const container of shellContainers) {
      if (container.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (container.getAttribute('aria-busy') === 'true' && isElementVisible(container)) return true;
      const spinners = container.querySelectorAll('mat-progress-bar, mat-spinner, mat-progress-spinner, [role="progressbar"], [aria-busy="true"]');
      for (const sp of spinners) {
        // 推論中のRunボタン・添付処理・完了後残存クラスやライブアナウンサーをページ初期ロードと誤認しない
        if (sp.closest('ms-chat-turn, user-query, model-response, response-container, model-thoughts, .processing-state-container, .processing-state-visible, bard-avatar, speech-dictation-mic-button, .mic-button-container, .persistent-mic, .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, ms-run-button, .send-button-container, .composer-attachments-shelf, .multi-media-row, ms-prompt-media, [data-test-id="prompt-media-container"], .prompt-media-item-container, uploader-file-preview, uploader-image-preview, file-preview, .file-preview-container, [data-test-id="file-preview"], [data-aiskel-ui="true"]')) continue;
        if (isElementVisible(sp)) return true;
      }
    }
    return false;
  }

  function resolveFallbackPromptInput() {
    const selectors = [
      'ms-prompt-box textarea[formcontrolname="promptText"]',
      'ms-prompt-box textarea',
      'ms-prompt-input-wrapper textarea',
      'ms-prompt-box [contenteditable="true"], ms-prompt-box [role="textbox"]',
      'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-area-v2 .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.input-area-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-area-v2 [contenteditable="true"]:not(.ql-clipboard), input-area-v2 [role="textbox"]:not(.ql-clipboard)',
      'input-container [contenteditable="true"]:not(.ql-clipboard), input-container [role="textbox"]:not(.ql-clipboard)',
      '.input-area-container [contenteditable="true"]:not(.ql-clipboard), .input-area-container [role="textbox"]:not(.ql-clipboard)',
      'input-area-v2 textarea, input-container textarea, .input-area-container textarea',
      'footer textarea, textarea[formcontrolname="promptText"]',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const el of nodes) {
        if (el.closest('ms-chat-turn, ms-system-instructions, ms-model-selector, user-query, model-response, .ql-clipboard, .cdk-visually-hidden, .cdk-live-announcer-element, [data-aiskel-ui="true"]')) continue;
        if (el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !el.closest('input-area-v2, .input-area-container, input-container')) continue;
        if (
          isElementVisible(el) &&
          !el.disabled &&
          !el.readOnly &&
          el.getAttribute('aria-disabled') !== 'true' &&
          el.getAttribute('aria-readonly') !== 'true' &&
          el.getAttribute('contenteditable') !== 'false'
        ) {
          return el;
        }
      }
    }
    return null;
  }

  function resolveFallbackPromptRunButton() {
    const selectors = [
      'ms-prompt-box ms-run-button button.ctrl-enter-submits',
      'ms-run-button button.ctrl-enter-submits',
      'ms-prompt-box ms-run-button button, ms-prompt-box ms-run-button [role="button"]',
      'ms-run-button button, ms-run-button [role="button"]',
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.send-button-container button.send-button, .send-button-container button, .send-button-container [role="button"]',
      'input-area-v2 button.send-button, input-container button.send-button, button.send-button',
      'input-area-v2 [data-test-id="send-button"], input-area-v2 [data-test-id="stop-button"], input-container [data-test-id="send-button"], input-container [data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-area-v2 button[aria-label*="送信"], input-area-v2 button[aria-label*="Send message" i], input-area-v2 button[aria-label*="Send prompt" i], input-area-v2 button[aria-label="Send" i], input-container button[aria-label*="プロンプトを送信"], input-container button[aria-label*="送信"], input-container button[aria-label*="Send message" i], input-container button[aria-label*="Send prompt" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="送信"], .input-area-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label="Send" i]',
    ];
    const isMenuFree = (btn) => (!btn.getAttribute('aria-haspopup') || btn.getAttribute('aria-haspopup') === 'false');
    const isIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      let fallbackBtn = null;
      for (const btn of nodes) {
        if (btn.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, speech-dictation-mic-button, .mic-button-container, [data-aiskel-ui="true"]')) continue;
        if (btn.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !btn.closest('input-area-v2, .input-area-container, input-container')) continue;
        if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(btn)) continue;
        if (
          btn.matches('button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]') ||
          Array.from(btn.querySelectorAll('mat-icon[fonticon="mic"], mat-icon[fonticon="mic_none"], mat-icon[fonticon="settings_voice"], mat-icon[fonticon="keyboard_voice"], mat-icon[data-mat-icon-name="mic"], mat-icon[data-mat-icon-name="mic_none"], mat-icon[data-mat-icon-name="settings_voice"], mat-icon[data-mat-icon-name="keyboard_voice"]')).some((icon) => isIconVisible(icon, btn))
        ) continue;
        if (!isElementVisible(btn)) continue;
        if (isMenuFree(btn)) return btn;
        if (!fallbackBtn) fallbackBtn = btn;
      }
      if (fallbackBtn) return fallbackBtn;
    }
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"]');
    for (const btn of composerBtns) {
      if (btn.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, speech-dictation-mic-button, .mic-button-container, [data-aiskel-ui="true"]')) continue;
      if (typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(btn)) continue;
      if (!isElementVisible(btn) || !isMenuFree(btn)) continue;
      const actionIcon = btn.querySelector('mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .send-button-icon');
      if (actionIcon && isIconVisible(actionIcon, btn)) return btn;
    }
    return null;
  }

  function isFallbackPromptInputEmpty(el) {
    if (!el || !el.isConnected) return false;
    if (el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard'))) return false;
    const tag = (el.tagName || '').toUpperCase();
    const rawText = (tag === 'TEXTAREA' || tag === 'INPUT') ? (el.value || '') : (el.textContent || '');
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, rawText);
    }
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      return !String(rawText).replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').trim();
    }
    const _phClean = (val) => String(val || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
    const _phNorm = (val) => _phClean(val).replace(/[\s\u00A0\u3000]+/g, ' ').trim().toLowerCase();
    const _phKey = (val) => _phNorm(val).replace(/([^\x00-\x7F])\s+([A-Za-z0-9])/g, '$1$2').replace(/([A-Za-z0-9])\s+([^\x00-\x7F])/g, '$1$2');
    const _normText = _phNorm(rawText);
    if (!_normText) return true;
    const _target = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    const _isElemLike = (node) => Boolean(node && (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function')));
    if (!_isElemLike(_target)) return false;
    const _isGeminiNode = (node) => Boolean(
      _isElemLike(node) && (
        (node.classList && (node.classList.contains('ql-editor') || node.classList.contains('ql-blank'))) ||
        (typeof node.matches === 'function' && node.matches('rich-textarea')) ||
        (typeof node.closest === 'function' && node.closest('rich-textarea, input-area-v2, .input-area-container, input-container'))
      )
    );
    const _isBlankQuill = Boolean(_target.classList && _target.classList.contains('ql-blank'));
    const _isGeminiCtx = _isGeminiNode(_target) || _isGeminiNode(el);
    const _candidates = [];
    const _pushAttr = (node, attr) => {
      if (!node || typeof node.getAttribute !== 'function') return;
      const val = node.getAttribute(attr);
      if (val) _candidates.push(val);
    };
    const _nodes = [_target];
    if (el && el !== _target) _nodes.push(el);
    const _richHost = typeof _target.closest === 'function' ? _target.closest('rich-textarea') : null;
    if (_richHost && !_nodes.includes(_richHost)) _nodes.push(_richHost);
    for (const _node of _nodes) {
      _pushAttr(_node, 'placeholder');
      _pushAttr(_node, 'data-placeholder');
      _pushAttr(_node, 'aria-placeholder');
      if (_isBlankQuill || _isGeminiCtx) _pushAttr(_node, 'aria-label');
    }
    if (_isBlankQuill || _isGeminiCtx) {
      for (const _ph of ["Gemini に相談", "Geminiに相談", "Ask Gemini", "Gemini へのプロンプトを入力", "Enter a prompt here"]) _candidates.push(_ph);
    }
    const _textKey = _phKey(_normText);
    return _candidates.some((_ph) => {
      const _candNorm = _phNorm(_ph);
      if (!_candNorm) return false;
      if (_normText === _candNorm) return true;
      const _candKey = _phKey(_candNorm);
      return Boolean(_candKey && _textKey === _candKey);
    });
  }

  function getPageAuthReadinessState() {
    const reasons = [];
    if (document.readyState === 'loading') {
      reasons.push('document_loading');
    }
    const loc = parseThreadLocation(window.location.href);
    if (isAuthRedirectLocation(window.location.href)) {
      reasons.push('auth_redirect');
    } else if (!loc || !loc.isPromptRoute) {
      reasons.push('invalid_route');
    }
    const authError = detectAuthOrPermissionError();
    if (authError.hasError) {
      reasons.push(authError.kind === 'sign_in_required' ? 'sign_in_required' : 'auth_or_permission_error');
    }
    const account = getAccountAuthState();
    if (account.signInRequired) {
      if (!reasons.includes('sign_in_required')) reasons.push('sign_in_required');
    } else if (account.isLoading) {
      reasons.push('account_loading');
    } else if (account.authUserMismatch) {
      reasons.push('authuser_mismatch');
    } else if (!account.confirmed) {
      reasons.push('account_unconfirmed');
    }
    const isGeminiContext = isGeminiReadinessContext();
    const model = getModelSelectorState();
    const pageLoading = hasPageInitializationLoader();
    const inputEl = typeof findPromptInputElement === 'function'
      ? findPromptInputElement()
      : resolveFallbackPromptInput();
    const runBtn = typeof findPromptRunButton === 'function'
      ? findPromptRunButton()
      : resolveFallbackPromptRunButton();
    const runHost = runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button') || runBtn)
      : null;
    const composerReady = Boolean(inputEl && isElementVisible(inputEl));
    const modelReadyEffective = Boolean(
      model.isReady || (isGeminiContext && !model.hasSelector && !model.isLoading && composerReady)
    );
    if (model.isLoading) {
      reasons.push('model_loading');
    } else if (!modelReadyEffective) {
      reasons.push('model_unready');
    }
    if (pageLoading) {
      reasons.push('page_loading');
    }
    const runButtonPresent = Boolean(runBtn && isElementVisible(runBtn));
    const hasVisibleMicButton = Array.from(
      document.querySelectorAll('speech-dictation-mic-button, .mic-button-container, .persistent-mic, button.speech_dictation_mic_button, button.mic-button, input-area-v2 .input-buttons-wrapper-bottom, input-area-v2 .trailing-actions-wrapper, input-container .input-buttons-wrapper-bottom, input-container .trailing-actions-wrapper, .input-area-container .input-buttons-wrapper-bottom, .input-area-container .trailing-actions-wrapper')
    ).some((el) => (
      !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]') &&
      (!el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || el.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(el)
    ));
    const inputEmpty = composerReady
      ? (typeof isPromptInputEmpty === 'function' ? isPromptInputEmpty(inputEl) : isFallbackPromptInputEmpty(inputEl))
      : false;
    // Geminiは空入力時に送信ボタンを隠しpersistent-mic等のみ表示するため空入力待機中はreadyを許容
    const isGeminiEmptyComposer = Boolean(
      isGeminiContext &&
      composerReady &&
      inputEmpty &&
      (
        (inputEl.closest && inputEl.closest('input-area-v2, .input-area-container, input-container, rich-textarea, .text-input-field')) ||
        hasVisibleMicButton
      )
    );
    if (!composerReady) {
      reasons.push('composer_unready');
    }
    if (!runButtonPresent && !isGeminiEmptyComposer) {
      reasons.push('run_button_missing');
    }
    const ready = reasons.length === 0;
    const inferring = isInferring();
    const attachmentLoading = (typeof getPromptInputSnapshot === 'function' && (runBtn || inputEl))
      ? Boolean(getPromptInputSnapshot(runBtn || inputEl).isAttachmentLoading)
      : false;
    const isStopIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const geminiStopBtn = Boolean(
      runBtn &&
      (
        (runBtn.matches && runBtn.matches('.stop, .stop-button, [data-test-id*="stop"]')) ||
        (runBtn.querySelectorAll && Array.from(runBtn.querySelectorAll('.stop-icon, mat-icon[fonticon="stop"], mat-icon[fonticon="stop_circle"], mat-icon[data-mat-icon-name="stop"], mat-icon[data-mat-icon-name="stop_circle"]')).some((icon) => isStopIconVisible(icon, runBtn)))
      )
    );
    const sendableRunButton = Boolean(runBtn && runHost && !geminiStopBtn && isSendableRunButton(runBtn, runHost));
    const canSendNow = ready && !inferring && !attachmentLoading && sendableRunButton;
    return {
      ready,
      canSendNow,
      reasons,
      accountEmail: account.email,
      accountConfirmed: account.confirmed,
      modelName: model.modelName,
      modelReady: modelReadyEffective,
      hasAuthError: authError.hasError,
      authErrorKind: authError.kind,
      authErrorMessage: authError.message,
      pageLoading,
      composerReady,
      runButtonPresent,
      sendableRunButton,
      inferring,
      attachmentLoading,
      location: loc,
    };
  }

  function isPageAuthAndUiReady() {
    return getPageAuthReadinessState().ready;
  }

  function isPageReadyToSend() {
    return getPageAuthReadinessState().canSendNow;
  }

  function hashText(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i += 1) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16);
  }

  function isInsideThoughtChunk(el) {
    return Boolean(el && el.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
  }

  function getGeminiTopResponseChunks(turn) {
    if (!turn) return [];
    const panelSelector = '.markdown.markdown-main-panel, code-block';
    const panelMatches = Array.from(turn.querySelectorAll(panelSelector)).filter((el) => {
      if (isInsideThoughtChunk(el)) return false;
      if (el.closest('.response-footer, [data-aiskel-ui="true"]')) return false;
      let p = el.parentElement;
      while (p && p !== turn) {
        if (p.matches && p.matches(panelSelector)) return false;
        p = p.parentElement;
      }
      return true;
    });
    if (panelMatches.length) return panelMatches;
    const fallbackSelectors = [
      'message-content',
      'structured-content-container.model-response-text',
      'model-response-content',
      'response-container',
    ];
    for (const sel of fallbackSelectors) {
      const matches = Array.from(turn.querySelectorAll(sel)).filter((el) => {
        if (isInsideThoughtChunk(el)) return false;
        if (el.closest('.response-footer, [data-aiskel-ui="true"]')) return false;
        let p = el.parentElement;
        while (p && p !== turn) {
          if (p.matches && p.matches(sel)) return false;
          p = p.parentElement;
        }
        return true;
      });
      if (matches.length) return matches;
    }
    return [];
  }

  function findFirstModelContentRoot(turn) {
    if (!turn) return null;
    const selectors = [
      '[data-turn-role="Model"] .turn-content',
      '[data-turn-role="Model"]',
      'structured-content-container.model-response-text',
      'message-content',
      '.markdown.markdown-main-panel',
      'model-response-content',
      'response-container',
    ];
    for (const sel of selectors) {
      const nodes = turn.querySelectorAll(sel);
      for (const node of nodes) {
        if (!isInsideThoughtChunk(node) && !node.closest('.response-footer, [data-aiskel-ui="true"]')) {
          return node;
        }
      }
    }
    return null;
  }

  function normalizeKatexArtifacts(text) {
    if (!text) return '';
    // KaTeXのTeX展開で混入した\vert表記を元のパイプ記号へ復元する
    return String(text)
      .replace(/\\vert\{\}\\vert\{\}/g, '||')
      .replace(/\\vert\{\}/g, '|');
  }

  function extractKatexElementText(node) {
    if (!node) return '';
    const dataMath = node.getAttribute ? (node.getAttribute('data-math') || '') : '';
    if (dataMath) return normalizeKatexArtifacts(dataMath);
    const katexHtml = node.querySelector ? node.querySelector('.katex-html') : null;
    if (katexHtml) return normalizeKatexArtifacts(katexHtml.textContent || '');
    return normalizeKatexArtifacts(node.textContent || '');
  }

  function extractCodeElementText(el) {
    if (!el) return '';
    const complexSelector =
      'br, div, p, li, tr, .katex, [data-math], .katex-mathml, [aria-hidden="true"], ' +
      '.sr-only, .visually-hidden, .cdk-visually-hidden, ' +
      'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script';
    if (!el.querySelector || !el.querySelector(complexSelector)) {
      return normalizeKatexArtifacts(el.textContent || '');
    }
    const skipSelector =
      '.katex-mathml, .sr-only, .visually-hidden, .cdk-visually-hidden, ' +
      'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script';
    const parts = [];
    const walk = (node) => {
      if (!node) return;
      if (node.nodeType === 3) {
        parts.push(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.matches && (node.matches(skipSelector) || (node.matches('[aria-hidden="true"]') && !node.closest('.katex')))) {
        return;
      }
      if (node.matches && node.matches('.katex, [data-math]')) {
        parts.push(extractKatexElementText(node));
        return;
      }
      const tag = (node.tagName || '').toUpperCase();
      if (tag === 'BR') {
        parts.push('\n');
        return;
      }
      const isLineBlock = tag === 'DIV' || tag === 'P' || tag === 'LI' || tag === 'TR';
      if (isLineBlock && parts.length) {
        const last = parts[parts.length - 1];
        if (last && !last.endsWith('\n')) parts.push('\n');
      }
      for (let child = node.firstChild; child; child = child.nextSibling) {
        walk(child);
      }
      if (isLineBlock && parts.length) {
        const last = parts[parts.length - 1];
        if (last && !last.endsWith('\n')) parts.push('\n');
      }
    };
    walk(el);
    return normalizeKatexArtifacts(parts.join(''));
  }

  function extractFallbackModelTurnText(turn, options) {
    if (!turn) return '';
    const modelRoot = findFirstModelContentRoot(turn) || turn;
    if (typeof serializeResponseNode === 'function') {
      return serializeResponseNode(modelRoot, options).replace(/\n{3,}/g, '\n\n').trim();
    }
    if (options && options.excludeCodeBlocks) return '';
    return normalizeKatexArtifacts(modelRoot.innerText || modelRoot.textContent || '').trim();
  }

  function collectResponseTexts(turns) {
    const codeTexts = [];
    const inlineCodeTexts = [];
    const bodyTexts = [];
    for (const turn of turns) {
      let turnHasBody = false;
      let turnHasCodeBlock = false;
      const codeBlockHosts = turn.querySelectorAll('ms-code-block, code-block');
      for (const host of codeBlockHosts) {
        if (isInsideThoughtChunk(host)) continue;
        if (host.parentElement && host.parentElement.closest('ms-code-block, code-block')) continue;
        const codeNodes = host.querySelectorAll('pre code');
        const targets = codeNodes.length ? codeNodes : host.querySelectorAll('pre');
        for (const el of targets) {
          const txt = extractCodeElementText(el).trim();
          if (txt) {
            codeTexts.push(txt);
            turnHasCodeBlock = true;
          }
        }
      }
      const standalonePres = turn.querySelectorAll('pre');
      for (const preEl of standalonePres) {
        if (isInsideThoughtChunk(preEl) || preEl.closest('ms-code-block, code-block, [data-aiskel-ui="true"]')) continue;
        const txt = extractCodeElementText(preEl).trim();
        if (txt) codeTexts.push(txt);
      }
      const inlineCodes = turn.querySelectorAll('code, .inline-code');
      for (const el of inlineCodes) {
        if (isInsideThoughtChunk(el) || el.closest('ms-code-block, code-block, pre')) continue;
        const txt = extractCodeElementText(el).trim();
        if (txt) inlineCodeTexts.push(txt);
      }
      const textChunks = turn.querySelectorAll('ms-text-chunk');
      for (const chunk of textChunks) {
        if (isInsideThoughtChunk(chunk)) continue;
        const txt = typeof serializeResponseNode === 'function'
          ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
          : normalizeKatexArtifacts(chunk.innerText || chunk.textContent || '').trim();
        if (txt) {
          bodyTexts.push(txt);
          turnHasBody = true;
        }
      }
      if (!textChunks.length) {
        const geminiChunks = getGeminiTopResponseChunks(turn);
        for (const chunk of geminiChunks) {
          const txt = typeof serializeResponseNode === 'function'
            ? serializeResponseNode(chunk).replace(/\n{3,}/g, '\n\n').trim()
            : normalizeKatexArtifacts(chunk.innerText || chunk.textContent || '').trim();
          if (txt) {
            bodyTexts.push(txt);
            turnHasBody = true;
          }
        }
      }
      // ms-text-chunk未使用のエラー・単文応答を取りこぼさないためのフォールバック
      if (!turnHasBody && !turnHasCodeBlock) {
        const fallbackTxt = extractFallbackModelTurnText(turn);
        if (fallbackTxt) bodyTexts.push(fallbackTxt);
      }
    }
    return { codeTexts, inlineCodeTexts, bodyTexts };
  }

  function buildBaseTurnIdentifier(ctx) {
    const explicitIds = ctx.modelTurns.map((t) => (t.id || '').trim()).filter(Boolean);
    const indexPart = 'u' + ctx.userTurnCount + ':idx' + ctx.modelIndices.join(',');
    return explicitIds.length ? indexPart + ':' + explicitIds.join(',') : indexPart;
  }

  function buildTurnIdentifier(ctx, seq) {
    return buildBaseTurnIdentifier(ctx) + ':r' + seq;
  }

  function buildModelTurnsContentSignature(turns) {
    if (!Array.isArray(turns) || !turns.length) return '';
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    if (!bodyTexts.length && !codeTexts.length && !inlineCodeTexts.length) {
      return '';
    }
    // 別コンテナのコードブロック遅延更新を見逃さないよう全テキスト群を署名対象化
    const combined = [
      bodyTexts.join('\n'),
      codeTexts.join('\n'),
      inlineCodeTexts.join('\n'),
    ].join('\n---\n');
    return (
      'b' + bodyTexts.length + ':c' + codeTexts.length + ':i' + inlineCodeTexts.length +
      '::' + combined.length + '::' + hashText(combined)
    );
  }

  function buildModelContentSignature(ctx) {
    if (!ctx || !ctx.modelTurns.length) return '';
    return buildModelTurnsContentSignature(ctx.modelTurns);
  }

  function buildModelSignature(ctx) {
    if (!ctx.modelTurns.length) return 'u' + ctx.userTurnCount + ':empty';
    return buildBaseTurnIdentifier(ctx) + '::' + (buildModelContentSignature(ctx) || 'empty');
  }

  function buildSettleSignature(ctx) {
    const baseSig = buildModelSignature(ctx);
    if (!ctx.modelTurns.length) return baseSig;
    // 思考ブロック更新中の本応答静止区間で早期確定しないよう思考テキストも安定監視に含める
    const thoughtTexts = [];
    for (const turn of ctx.modelTurns) {
      const thoughts = turn.querySelectorAll('ms-thought-chunk, model-thoughts, .thoughts-container');
      for (const th of thoughts) {
        if (th.parentElement && th.parentElement.closest('ms-thought-chunk, model-thoughts, .thoughts-container')) continue;
        const txt = (th.innerText || th.textContent || '').trim();
        if (txt) thoughtTexts.push(txt);
      }
    }
    const joined = thoughtTexts.join('\n');
    return baseSig + '::t' + thoughtTexts.length + ':' + joined.length + ':' + hashText(joined);
  }

  function extractCodeBlockFenceLang(codeBlockEl) {
    if (!codeBlockEl) return '';
    const codeEl = (codeBlockEl.matches && codeBlockEl.matches('pre'))
      ? codeBlockEl.querySelector('code')
      : codeBlockEl.querySelector('pre code, code');
    if (codeEl && codeEl.className) {
      const m = /(?:^|\s)language-([A-Za-z0-9_+-]+)/.exec(codeEl.className);
      if (m) return m[1];
    }
    const header = codeBlockEl.querySelector('ms-code-block-header, .code-block-header, .code-block-decoration');
    if (header) {
      const ignored = new Set(['content_copy', 'download', 'code', 'copy', 'コピー', 'check', 'done']);
      const spans = header.querySelectorAll('span, div');
      for (const sp of spans) {
        if (sp.closest('button, [role="button"], mat-icon, .material-symbols-outlined')) continue;
        if (sp.querySelector('button, [role="button"], mat-icon, .material-symbols-outlined')) continue;
        const txt = (sp.textContent || '').trim();
        if (txt && !ignored.has(txt.toLowerCase()) && /^[A-Za-z0-9_+-]{1,24}$/.test(txt)) {
          return txt;
        }
      }
    }
    return '';
  }

  function formatCodeBlockMarkdown(codeBlockEl) {
    const codeEl = (codeBlockEl.matches && codeBlockEl.matches('pre'))
      ? (codeBlockEl.querySelector('code') || codeBlockEl)
      : (codeBlockEl.querySelector('pre code') || codeBlockEl.querySelector('pre'));
    const rawCode = codeEl ? extractCodeElementText(codeEl).replace(/^\n+|\n+$/g, '') : '';
    if (!rawCode) return '';
    const lang = extractCodeBlockFenceLang(codeBlockEl);
    let maxTicks = 2;
    const tickRuns = rawCode.match(/`+/g) || [];
    for (const run of tickRuns) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
    const fence = '`'.repeat(Math.max(3, maxTicks + 1));
    return '\n' + fence + lang + '\n' + rawCode + '\n' + fence + '\n';
  }

  function wrapInlineCode(text) {
    if (!text) return '';
    let maxTicks = 0;
    const tickRuns = text.match(/`+/g) || [];
    for (const run of tickRuns) {
      if (run.length > maxTicks) maxTicks = run.length;
    }
    const fence = '`'.repeat(maxTicks + 1);
    const pad = maxTicks > 0 ? ' ' : '';
    return fence + pad + text + pad + fence;
  }

  function serializeResponseNode(node, options) {
    if (!node) return '';
    if (node.nodeType === 3) {
      return node.nodeValue || '';
    }
    if (node.nodeType !== 1) return '';
    const excludeCodeBlocks = Boolean(options && options.excludeCodeBlocks);
    if (
      node.matches(
        'ms-thought-chunk, model-thoughts, .thoughts-container, ms-chat-loading-indicator, .thinking-progress-icon, [data-aiskel-ui="true"], ' +
        'ms-code-block-header, .code-block-header, .code-block-decoration, .actions-container, ms-turn-actions, .turn-footer, ' +
        '.response-footer, .response-container-header, bard-avatar, tts-control, message-actions, .model-response-disclaimer, ' +
        'button, [role="button"], mat-icon, .material-symbols-outlined, svg, style, script, ' +
        '.katex-mathml, .sr-only, .visually-hidden, .cdk-visually-hidden'
      ) ||
      (node.matches('[aria-hidden="true"]') && !node.closest('.katex'))
    ) {
      return '';
    }
    if (node.matches('ms-code-block, code-block')) {
      return excludeCodeBlocks ? '' : formatCodeBlockMarkdown(node);
    }
    if (node.matches('.katex, [data-math]')) {
      return extractKatexElementText(node);
    }
    const tag = (node.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    if (tag === 'HR') return '\n---\n';
    if (tag === 'PRE') {
      if (excludeCodeBlocks) return '';
      if (!node.closest('ms-code-block, code-block') && node.querySelector('code[class*="language-"]')) {
        return formatCodeBlockMarkdown(node);
      }
      const preText = extractCodeElementText(node).replace(/^\n+|\n+$/g, '');
      return preText ? '\n' + preText + '\n' : '';
    }
    if (tag === 'CODE' && !node.closest('ms-code-block, code-block, pre')) {
      const codeText = extractCodeElementText(node).trim();
      return codeText ? wrapInlineCode(codeText) : '';
    }
    if (tag === 'TR') {
      const cells = [];
      for (let child = node.firstChild; child; child = child.nextSibling) {
        if (child.nodeType !== 1) continue;
        const cTag = (child.tagName || '').toUpperCase();
        if (cTag === 'TD' || cTag === 'TH') {
          cells.push(serializeResponseNode(child, options).replace(/\s+/g, ' ').trim());
        }
      }
      if (cells.length) {
        if (excludeCodeBlocks && !cells.some(Boolean)) return '';
        return '\n| ' + cells.join(' | ') + ' |\n';
      }
    }
    const parts = [];
    for (let child = node.firstChild; child; child = child.nextSibling) {
      parts.push(serializeResponseNode(child, options));
    }
    const inner = parts.join('');
    if (tag === ('COM' + 'MIT')) {
      const cleaned = inner.trim();
      return cleaned ? '\n<' + 'commit>\n' + cleaned + '\n</' + 'commit>\n' : '';
    }
    if (tag === 'AI_ARCHITECTURE_BUNDLE') {
      const cleaned = inner.trim();
      if (!cleaned) return '';
      const scopeAttr = node.getAttribute ? (node.getAttribute('scope') || '').trim().replace(/"/g, '&quot;') : '';
      const openTag = scopeAttr ? ('<ai_architecture_bundle scope="' + scopeAttr + '">') : '<ai_architecture_bundle>';
      return '\n' + openTag + '\n' + cleaned + '\n</ai_architecture_bundle>\n';
    }
    if (tag === 'EM' || tag === 'I') {
      // Markdownの_装飾によるファイルパス・識別子内のアンダースコア欠損を復元する
      if (node.closest && node.closest('task_handoff, aiskel_handoff, dirs') && /^[A-Za-z0-9_./:,-]+$/.test(inner)) {
        return '_' + inner + '_';
      }
      return inner;
    }
    if (tag === 'STRONG' || tag === 'B') {
      if (node.closest && node.closest('task_handoff, aiskel_handoff, dirs') && /^[A-Za-z0-9_./:,-]+$/.test(inner)) {
        return '__' + inner + '__';
      }
      return inner;
    }
    if (tag === 'TASK_HANDOFF' || tag === 'AISKEL_HANDOFF' || tag === 'TASK' || tag === 'DIRS' || tag === 'AI_DIRECTORY_INDEX' || tag === 'POLICY' || tag === 'PROJECT_ROOT_FILES' || tag === 'DIRECTORIES' || tag === 'PROJECT_TREE' || tag === 'ROLE_ARCHITECTURE_MAP' || tag === 'DEPENDENCY_GRAPH' || tag === 'SCOPED_NON_CODE_FILES') {
      const lower = tag.toLowerCase();
      const cleaned = inner.trim();
      return cleaned ? '\n<' + lower + '>\n' + cleaned + '\n</' + lower + '>\n' : '';
    }
    if (tag === 'TD' || tag === 'TH') {
      return inner.trim() ? ' ' + inner.trim() + ' ' : '';
    }
    if (tag === 'P' || tag === 'DIV' || tag === 'BLOCKQUOTE' || tag === 'SECTION' || tag === 'ARTICLE') {
      return inner.trim() ? '\n' + inner.trim() + '\n' : '';
    }
    if (/^H[1-6]$/.test(tag)) {
      const level = parseInt(tag.slice(1), 10) || 1;
      const cleaned = inner.trim();
      return cleaned ? '\n' + '#'.repeat(level) + ' ' + cleaned + '\n' : '';
    }
    if (tag === 'LI') {
      const cleaned = inner.trim();
      return cleaned ? '\n- ' + cleaned : '';
    }
    if (tag === 'UL' || tag === 'OL') {
      return inner ? '\n' + inner + '\n' : '';
    }
    return inner;
  }

  function extractResponseTextFromTurns(turns, options) {
    if (!Array.isArray(turns) || !turns.length) return '';
    const excludeCodeBlocks = Boolean(options && options.excludeCodeBlocks);
    const turnOutputs = [];
    for (const turn of turns) {
      if (!turn || typeof turn.querySelectorAll !== 'function') continue;
      const candidates = Array.from(turn.querySelectorAll('ms-text-chunk, ms-code-block'));
      const topChunks = candidates.filter((el) => {
        if (isInsideThoughtChunk(el)) return false;
        let parent = el.parentElement;
        while (parent && parent !== turn) {
          if (parent.matches && parent.matches('ms-text-chunk, ms-code-block')) {
            return false;
          }
          parent = parent.parentElement;
        }
        return true;
      });
      if (topChunks.length) {
        const chunkTexts = [];
        for (const chunk of topChunks) {
          if (chunk.matches('ms-code-block')) {
            if (excludeCodeBlocks) continue;
            const rendered = formatCodeBlockMarkdown(chunk).replace(/\n{3,}/g, '\n\n').trim();
            if (rendered) chunkTexts.push(rendered);
            continue;
          }
          const cleaned = serializeResponseNode(chunk, options).replace(/\n{3,}/g, '\n\n').trim();
          if (cleaned) chunkTexts.push(cleaned);
        }
        if (chunkTexts.length) {
          turnOutputs.push(chunkTexts.join('\n\n'));
          continue;
        }
        // コードブロックのみのターンでフォールバック走査へ落ちないようここで打ち切る
        if (excludeCodeBlocks) continue;
      }
      const geminiChunks = getGeminiTopResponseChunks(turn);
      if (geminiChunks.length) {
        const geminiTexts = [];
        for (const chunk of geminiChunks) {
          if (chunk.matches('code-block')) {
            if (excludeCodeBlocks) continue;
            const rendered = formatCodeBlockMarkdown(chunk).replace(/\n{3,}/g, '\n\n').trim();
            if (rendered) geminiTexts.push(rendered);
            continue;
          }
          const cleaned = serializeResponseNode(chunk, options).replace(/\n{3,}/g, '\n\n').trim();
          if (cleaned) geminiTexts.push(cleaned);
        }
        if (geminiTexts.length) {
          turnOutputs.push(geminiTexts.join('\n\n'));
          continue;
        }
        if (excludeCodeBlocks) continue;
      }
      const fallbackTxt = extractFallbackModelTurnText(turn, options);
      if (fallbackTxt) turnOutputs.push(fallbackTxt);
    }
    return turnOutputs.join('\n\n').trim();
  }

  function extractFullResponseText(turns) {
    return extractResponseTextFromTurns(turns);
  }

  function extractNonCodeResponseText(turns) {
    return extractResponseTextFromTurns(turns, { excludeCodeBlocks: true });
  }

  const TURN_COPY_RESPONSE_ATTR = 'data-aiskel-copy-response';
  const TURN_KIND_ATTR = 'data-aiskel-turn-kind';
  const TURN_KIND_COPY_RESPONSE = 'copy-response';
  const CLEANUP_IGNORED_UI_SELECTOR = [
    '[data-aiskel-ui="true"]',
    'ms-chat-turn-options',
    'ms-turn-actions',
    '.actions-container',
    '.turn-footer',
    '.response-footer',
    '.response-container-header',
    'bard-avatar',
    'tts-control',
    'message-actions',
    '.model-response-disclaimer',
    '.code-block-decoration',
    'user-query-actions',
    '.query-actions',
  ].join(', ');

  function isAiStudioChatTurn(turn) {
    return Boolean(turn && turn.nodeType === 1 && turn.matches && turn.matches('ms-chat-turn'));
  }

  function isGeminiChatTurn(turn) {
    if (!turn || turn.nodeType !== 1 || !turn.matches) return false;
    if (!turn.matches('user-query, model-response')) return false;
    return !(turn.closest && turn.closest('[data-aiskel-ui="true"]'));
  }

  function isSupportedChatTurn(turn) {
    return isAiStudioChatTurn(turn) || isGeminiChatTurn(turn);
  }

  function isGeminiCleanupContext() {
    if (document.querySelector('ms-chat-turn')) return false;
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box')) {
      return false;
    }
    if (typeof hasGeminiDomElements === 'function') {
      return Boolean(hasGeminiDomElements());
    }
    return Boolean(
      document.querySelector('infinite-scroller[data-test-id="chat-history-container"], user-query, model-response')
    );
  }

  function isTurnMenuDeletionSupported(turn) {
    // Geminiには個別ターンのメニュー削除機能が存在しないためms-chat-turnのみ許可する
    return isAiStudioChatTurn(turn);
  }

  function getAllCleanupConversationTurns() {
    const msTurns = Array.from(document.querySelectorAll('ms-chat-turn'));
    if (msTurns.length) return msTurns;
    const historyRoot = typeof getGeminiChatHistoryRoot === 'function'
      ? getGeminiChatHistoryRoot()
      : (document.querySelector('infinite-scroller[data-test-id="chat-history-container"]') || document);
    return Array.from(historyRoot.querySelectorAll('user-query, model-response')).filter(
      (el) => !el.closest('[data-aiskel-ui="true"]') && !(el.parentElement && el.parentElement.closest('user-query, model-response'))
    );
  }

  function isUserChatTurn(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (turn.closest && turn.closest('[data-aiskel-ui="true"]')) return false;
    if (turn.matches && turn.matches('model-response')) return false;
    if (turn.matches && turn.matches('user-query')) return true;
    if (turn.getAttribute && turn.getAttribute('data-turn-role') === 'User') return true;
    return Boolean(turn.querySelector && turn.querySelector('[data-turn-role="User"]'));
  }

  function isModelChatTurn(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (turn.closest && turn.closest('[data-aiskel-ui="true"]')) return false;
    if (isUserChatTurn(turn)) return false;
    if (turn.matches && turn.matches('model-response')) return true;
    if (turn.getAttribute && turn.getAttribute('data-turn-role') === 'Model') return true;
    if (turn.matches && turn.matches('.thought-activity-host')) return true;
    return Boolean(
      turn.querySelector &&
      turn.querySelector('[data-turn-role="Model"], .thought-activity-host, ms-thought-chunk')
    );
  }

  function isChatTurnStreaming(turn) {
    if (!turn || !turn.isConnected) return false;
    if (turn.getAttribute && turn.getAttribute('data-streaming') === 'true') return true;
    const nodes = turn.querySelectorAll(
      '.thinking-progress-icon.in-progress, ms-chat-loading-indicator, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"], .avatar_spinner_animation'
    );
    for (const el of nodes) {
      if (el.closest('[data-aiskel-ui="true"]')) continue;
      if (typeof isElementVisible !== 'function' || isElementVisible(el)) {
        return true;
      }
    }
    return false;
  }

  function extractCleanNodeTextForCleanup(root, excludeThoughts) {
    if (!root || root.nodeType !== 1) return '';
    const clone = typeof root.cloneNode === 'function' ? root.cloneNode(true) : null;
    if (!clone) return '';
    if (typeof clone.querySelectorAll === 'function') {
      const ignoredChromeSel = CLEANUP_IGNORED_UI_SELECTOR +
        ', button, [role="button"], mat-icon, .material-symbols-outlined, .google-symbols, svg, .sr-only, .visually-hidden, .cdk-visually-hidden, .katex-mathml, style, script';
      const removeSel = excludeThoughts
        ? 'ms-thought-chunk, model-thoughts, .thoughts-container, ' + ignoredChromeSel
        : ignoredChromeSel;
      for (const el of clone.querySelectorAll(removeSel)) el.remove();
    }
    if (typeof serializeResponseNode === 'function') {
      return serializeResponseNode(clone).replace(/\n{3,}/g, '\n\n').trim();
    }
    return (clone.textContent || '').trim();
  }

  function hasNonThoughtModelContent(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    const contentNodes = turn.querySelectorAll(
      'ms-text-chunk, ms-code-block, code-block, pre, .markdown.markdown-main-panel, message-content, structured-content-container.model-response-text, model-response-content'
    );
    for (const node of contentNodes) {
      const insideThought = typeof isInsideThoughtChunk === 'function'
        ? isInsideThoughtChunk(node)
        : Boolean(node.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
      if (insideThought || node.closest(CLEANUP_IGNORED_UI_SELECTOR)) continue;
      if (extractCleanNodeTextForCleanup(node, true)) return true;
    }
    const mediaNodes = turn.querySelectorAll(
      'ms-image-chunk, ms-audio-chunk, ms-video-chunk, ms-file-chunk, ms-grounding-sources, img, video, audio, canvas'
    );
    for (const media of mediaNodes) {
      const insideThought = typeof isInsideThoughtChunk === 'function'
        ? isInsideThoughtChunk(media)
        : Boolean(media.closest('ms-thought-chunk, model-thoughts, .thoughts-container'));
      if (insideThought || media.closest(CLEANUP_IGNORED_UI_SELECTOR + ', button, [role="button"]')) continue;
      return true;
    }
    return false;
  }

  function extractTurnNonThoughtFallbackText(turn, excludeThoughts) {
    if (!turn || turn.nodeType !== 1) return '';
    // Geminiや個別ノード抽出時はquerySelector先頭一致で思考側や分割チャンクを取りこぼさないよう要素全体を使う
    const root = isAiStudioChatTurn(turn)
      ? (turn.querySelector('[data-turn-role] .turn-content, [data-turn-role]') || turn)
      : turn;
    return extractCleanNodeTextForCleanup(root, excludeThoughts);
  }

  function isThoughtTurn(turn) {
    if (!isAiStudioChatTurn(turn)) {
      return false;
    }
    if (isUserChatTurn(turn)) return false;
    const hasThoughtHost =
      turn.matches('.thought-activity-host') ||
      Boolean(turn.querySelector('.thought-activity-host'));
    const hasThoughtChunk = Boolean(turn.querySelector('ms-thought-chunk'));
    if (!hasThoughtHost && !hasThoughtChunk) return false;
    if (hasNonThoughtModelContent(turn)) return false;
    if (!hasThoughtHost && extractTurnNonThoughtFallbackText(turn, true)) {
      // 複合ターンでms-text-chunk未使用の通常応答本文を誤削除しないよう残余テキストを検証
      return false;
    }
    return true;
  }

  function markCopyResponseUserTurn(turn) {
    if (!isSupportedChatTurn(turn)) {
      return false;
    }
    if (!isUserChatTurn(turn)) return false;
    turn.setAttribute(TURN_COPY_RESPONSE_ATTR, 'true');
    turn.setAttribute(TURN_KIND_ATTR, TURN_KIND_COPY_RESPONSE);
    return true;
  }

  function extractUserTurnTextForCleanup(turn) {
    if (!turn || turn.nodeType !== 1) return '';
    if (turn.querySelector && turn.querySelector('ms-text-chunk') && typeof extractSingleTurnText === 'function') {
      return extractSingleTurnText(turn);
    }
    if (isGeminiChatTurn(turn) && turn.querySelectorAll) {
      const queryNodes = Array.from(turn.querySelectorAll('.query-text')).filter(
        (el) => !el.closest(CLEANUP_IGNORED_UI_SELECTOR) && !(el.parentElement && el.parentElement.closest('.query-text'))
      );
      if (queryNodes.length) {
        const parts = queryNodes.map((n) => extractCleanNodeTextForCleanup(n, false)).filter(Boolean);
        if (parts.length) return parts.join('\n').trim();
      }
    }
    return extractTurnNonThoughtFallbackText(turn, false);
  }

  function isProtectedInstructionTurnText(text) {
    if (!text) return false;
    if (typeof hasDiscoveryPromptMarker === 'function' && hasDiscoveryPromptMarker(text)) return true;
    if (typeof isSecondStageDiscoveryHandoffText === 'function' && isSecondStageDiscoveryHandoffText(text)) return true;
    if (typeof hasDiscoveryRetryErrorMarker === 'function' && hasDiscoveryRetryErrorMarker(text)) return true;
    if (typeof hasSpecializedAiskelPromptInText === 'function' && hasSpecializedAiskelPromptInText(text)) return true;
    const nonCode = typeof stripFencedCodeForMarker === 'function'
      ? stripFencedCodeForMarker(text)
      : String(text);
    if (/^[ \t]*Role:[ \t]*エキスパートソフトウェアエンジニア/m.test(nonCode)) return true;
    if (/^[ \t]*【(?:依頼タスク|自動分割モード|階層整理モード|設定推論モード):/m.test(nonCode)) return true;
    if (/^[ \t]*<proposed_implementation(?:_\d+)?>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*=== (?:ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?|前提条件[^=\r\n]*|検証観点[^=\r\n]*|検証手順と出力方針|基本規約[^=\r\n]*|事前検証結果[^=\r\n]*|自動分割モードの実行ルール|段階的階層整理モードの実行ルール|設定推論モードの実行ルール|厳守事項|タスク) ===/m.test(nonCode)) {
      return true;
    }
    return /^[ \t]*提示されたパッチの適用(?:後に行われた静的コード解析)?に失敗したため、|^[ \t]*提示されたパッチの適用に失敗しました \(/m.test(nonCode);
  }

  function isMinimalAutomatedRemainder(text) {
    // 任意の手動指示・質問文を含むターンを誤削除しないよう空または区切り記号のみ許可
    const cleaned = String(text || '').replace(/[-_=*\s]/g, '');
    return cleaned.length === 0;
  }

  function hasAiskelCopyPayloadStructure(text, turn) {
    const raw = String(text || '');
    const nonCode = typeof stripFencedCodeForMarker === 'function'
      ? stripFencedCodeForMarker(raw)
      : raw;
    if (/^[ \t]*\[AISKEL-COPY-RESPONSE\](?=$|\s)/m.test(nonCode)) return true;
    if (/^[ \t]*<!--\s*aiskel-copy-response\s*-->/im.test(nonCode)) return true;
    if (/<ai_architecture_bundle\b/i.test(raw)) return false;
    const withoutStartEndMarkers = (s) => String(s || '')
      .replace(/^[ \t]*---[ \t]*(?:START|END) OF FILE[^\r\n]*---[ \t]*$/gim, '')
      .replace(/^[ \t]*\[(?:AISKEL-COPY-RESPONSE)\][ \t]*$/gim, '')
      .replace(/^[ \t]*(?:aiskel|skelify)[ \t]+(?:c|copy)\b[^\r\n]*$/gim, '');
    const fileHeaderRe = /^[ \t]*(?:ファイルパス|File(?:[ \t]+path)?|Path)[ \t]*:[ \t]*\S+[^\r\n]*$/gim;
    const headerMatches = nonCode.match(fileHeaderRe) || [];
    const hasCodeFence = /^[ \t]*(?:`{3,}|~{3,})/m.test(raw) ||
      Boolean(turn && turn.querySelector && turn.querySelector('ms-code-block, code-block, pre'));
    const hasStartOfFileBanner = /^[ \t]*---[ \t]*START OF FILE\b/im.test(nonCode);
    const hasUnescapedPatchBlock = /^[ \t]*<<<<[ \t]*$/m.test(nonCode) && /^[ \t]*====[ \t]*$/m.test(nonCode);
    if (headerMatches.length >= 1 && !hasUnescapedPatchBlock && (hasCodeFence || hasStartOfFileBanner)) {
      const remainder = withoutStartEndMarkers(nonCode.replace(fileHeaderRe, ''));
      if (isMinimalAutomatedRemainder(remainder)) return true;
    }
    if (turn && turn.querySelectorAll) {
      const chunkNodes = turn.querySelectorAll(
        'ms-file-chunk, ms-pasted-text-chunk, ms-code-chunk, ms-chunk-attachment, ms-attachment, ms-paste-chip, ms-file-chip, .file-chunk-container, [class*="file-chunk"], [class*="paste-chip"]'
      );
      for (const chunk of chunkNodes) {
        if (chunk.closest('ms-image-chunk, ms-audio-chunk, ms-video-chunk, ms-chat-turn-options, [data-aiskel-ui="true"]')) {
          continue;
        }
        const chunkInfo = [
          chunk.getAttribute ? (chunk.getAttribute('aria-label') || '') : '',
          chunk.getAttribute ? (chunk.getAttribute('title') || '') : '',
          chunk.textContent || '',
        ].join('\n');
        if (/<ai_architecture_bundle\b/i.test(chunkInfo)) continue;
        const matchesChunkPayload =
          /\baiskel[-_]?(?:c|copy|context|output|snippet)\b/i.test(chunkInfo) ||
          (/(?:ファイルパス|File(?:[ \t]+path)?|Path)[ \t]*:|---[ \t]*START OF FILE\b/i.test(chunkInfo) &&
            !isProtectedInstructionTurnText(chunkInfo));
        if (matchesChunkPayload) {
          const textChunks = Array.from(turn.querySelectorAll('ms-text-chunk'));
          const outerBody = textChunks
            .filter((el) => !chunk.contains(el))
            .map((el) => (el.innerText || el.textContent || '').trim())
            .join('\n');
          if (isMinimalAutomatedRemainder(withoutStartEndMarkers(outerBody))) return true;
        }
      }
    }
    return false;
  }

  function isCopyResponseUserTurn(turn) {
    if (!isSupportedChatTurn(turn)) {
      return false;
    }
    if (!isUserChatTurn(turn)) return false;
    if (
      turn.getAttribute(TURN_COPY_RESPONSE_ATTR) === 'true' ||
      turn.getAttribute(TURN_KIND_ATTR) === TURN_KIND_COPY_RESPONSE
    ) {
      return true;
    }
    const turnText = extractUserTurnTextForCleanup(turn);
    if (isProtectedInstructionTurnText(turnText)) return false;
    return hasAiskelCopyPayloadStructure(turnText, turn);
  }

  function isCopyResponseTurnConsumed(turn, allTurns) {
    if (!turn || !turn.isConnected) return false;
    const turns = Array.isArray(allTurns) ? allTurns : getAllCleanupConversationTurns();
    const idx = turns.indexOf(turn);
    if (idx === -1) return false;
    let lastUserIdx = -1;
    for (let i = 0; i < turns.length; i += 1) {
      if (isUserChatTurn(turns[i])) lastUserIdx = i;
    }
    const inferring = typeof isInferring === 'function' ? isInferring() : false;
    if (inferring && idx >= lastUserIdx) return false;
    for (let i = idx + 1; i < turns.length; i += 1) {
      const laterTurn = turns[i];
      if (!laterTurn || !laterTurn.isConnected) continue;
      if (isUserChatTurn(laterTurn)) return true;
      if (isModelChatTurn(laterTurn) && !isChatTurnStreaming(laterTurn) && !isThoughtTurn(laterTurn)) {
        if (
          isGeminiChatTurn(laterTurn) &&
          inferring &&
          typeof isGeminiResponseComplete === 'function' &&
          !isGeminiResponseComplete(laterTurn)
        ) {
          continue;
        }
        // 空のモデルターン(生成直後や異常終了)で誤消費判定しないよう実コンテンツ有無を確認
        if (hasNonThoughtModelContent(laterTurn) || Boolean(extractTurnNonThoughtFallbackText(laterTurn, true))) {
          return true;
        }
      }
    }
    return false;
  }

  function collectDeletableTurnEntries(options) {
    const opts = options || {};
    const includeThoughts = opts.includeThoughts !== false;
    const includeCopyResponses = opts.includeCopyResponses !== false;
    const onlyConsumedCopyResponses = opts.onlyConsumedCopyResponses !== false;
    const skipWhileInferring = opts.skipWhileInferring !== false;
    if (skipWhileInferring && typeof isInferring === 'function' && isInferring()) {
      return [];
    }
    const allTurns = getAllCleanupConversationTurns();
    const entries = [];
    for (let i = 0; i < allTurns.length; i += 1) {
      const turn = allTurns[i];
      if (!turn || !turn.isConnected || !isTurnMenuDeletionSupported(turn)) continue;
      if (includeThoughts && isThoughtTurn(turn) && !isChatTurnStreaming(turn)) {
        entries.push({ turn, kind: 'thought', index: i });
        continue;
      }
      if (includeCopyResponses && isCopyResponseUserTurn(turn)) {
        if (!onlyConsumedCopyResponses || isCopyResponseTurnConsumed(turn, allTurns)) {
          entries.push({ turn, kind: 'copy-response', index: i });
        }
      }
    }
    return entries;
  }

  function collectDeletableTurns(options) {
    return collectDeletableTurnEntries(options).map((entry) => entry.turn);
  }

  function sleepCleanupMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms || 0)));
  }

  function hasOpenCdkDialog() {
    const container = document.querySelector('.cdk-overlay-container');
    if (!container) return false;
    const dialogs = container.querySelectorAll('[role="dialog"], [role="alertdialog"]');
    for (const dlg of dialogs) {
      if (!dlg.isConnected) continue;
      const style = window.getComputedStyle(dlg);
      if (style && style.display !== 'none' && style.visibility !== 'hidden') {
        return true;
      }
    }
    return false;
  }

  function dispatchTurnHoverEvents(turn) {
    if (!turn || !turn.isConnected || !turn.matches || !turn.matches('ms-chat-turn')) return;
    const targets = [turn];
    const roleNode = turn.querySelector('[data-turn-role], .chat-turn-container, .turn-content');
    if (roleNode && !targets.includes(roleNode)) targets.push(roleNode);
    const optsHost = turn.querySelector('ms-chat-turn-options');
    if (optsHost && !targets.includes(optsHost)) targets.push(optsHost);
    for (const target of targets) {
      for (const type of ['pointerover', 'mouseover', 'mousemove']) {
        try {
          target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window }));
        } catch (_e) {}
      }
      for (const type of ['pointerenter', 'mouseenter']) {
        try {
          target.dispatchEvent(new MouseEvent(type, { bubbles: false, cancelable: false, view: window }));
        } catch (_e) {}
      }
    }
  }

  function isButtonEnabledForAction(btn) {
    if (!btn || !btn.isConnected) return false;
    if (btn.disabled || btn.hasAttribute('disabled') || btn.getAttribute('aria-disabled') === 'true') {
      return false;
    }
    if (btn.closest('[hidden], [aria-hidden="true"]')) return false;
    const style = window.getComputedStyle(btn);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    const rects = btn.getClientRects ? btn.getClientRects() : null;
    return Boolean(rects && rects.length > 0);
  }

  function isNonTurnOptionsButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    if (btn.closest && btn.closest('ms-chat-turn-options')) return false;
    const icon = btn.querySelector && btn.querySelector('mat-icon, .material-symbols-outlined, .google-symbols');
    if (icon) {
      const name = (icon.getAttribute('fonticon') || icon.textContent || '').trim().toLowerCase();
      if (name === 'edit' || name === 'mode_edit' || name === 'content_copy' || name === 'thumb_up' || name === 'thumb_down' || name === 'share' || name === 'volume_up') {
        return true;
      }
    }
    return false;
  }

  function findTurnOptionsButton(turn, allowHiddenOpacity) {
    if (!turn || !turn.isConnected || !turn.matches || !turn.matches('ms-chat-turn')) return null;
    const selectors = [
      'ms-chat-turn-options button[aria-label="Open options"]',
      'ms-chat-turn-options button[aria-haspopup="menu"]',
      'ms-chat-turn-options button[aria-label*="options" i], ms-chat-turn-options button[aria-label*="オプション"]',
      'ms-chat-turn-options button',
      'button[aria-label="Open options"], button[aria-label*="options" i], button[aria-label*="オプション"], button[aria-haspopup="menu"]',
    ];
    let hiddenFallback = null;
    for (const sel of selectors) {
      const candidates = turn.querySelectorAll(sel);
      for (const btn of candidates) {
        if (btn.closest('ms-chat-turn') !== turn) continue;
        if (btn.closest('[data-aiskel-ui="true"]')) continue;
        if (isNonTurnOptionsButton(btn)) continue;
        if (!isButtonEnabledForAction(btn)) continue;
        if (typeof isElementVisible !== 'function' || isElementVisible(btn)) {
          return btn;
        }
        if (allowHiddenOpacity && !hiddenFallback) {
          hiddenFallback = btn;
        }
      }
    }
    return hiddenFallback;
  }

  function getOpenCdkMenuPanels() {
    const container = document.querySelector('.cdk-overlay-container');
    if (!container) return [];
    const raw = container.querySelectorAll(
      'div[role="menu"].mat-mdc-menu-panel, [role="menu"].mat-mdc-menu-panel, [role="menu"]'
    );
    const visiblePanels = [];
    for (const panel of raw) {
      if (!panel.isConnected) continue;
      const style = window.getComputedStyle(panel);
      if (!style || style.display === 'none' || style.visibility === 'hidden') continue;
      if (!visiblePanels.includes(panel)) visiblePanels.push(panel);
    }
    return visiblePanels;
  }

  async function closeOpenCdkMenus(timeoutMs) {
    const limit = typeof timeoutMs === 'number' ? timeoutMs : 800;
    const deadline = Date.now() + limit;
    let lastAttemptAt = 0;
    while (Date.now() < deadline) {
      if (hasOpenCdkDialog()) return false;
      const panels = getOpenCdkMenuPanels();
      if (!panels.length) return true;
      if (Date.now() - lastAttemptAt >= 160) {
        lastAttemptAt = Date.now();
        const escTargets = [document.activeElement || document, ...panels];
        for (const target of escTargets) {
          try {
            target.dispatchEvent(
              new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true })
            );
          } catch (_e) {}
        }
        const backdrops = Array.from(document.querySelectorAll('.cdk-overlay-container .cdk-overlay-backdrop'));
        const topBackdrop = backdrops.reverse().find((b) => {
          const st = window.getComputedStyle(b);
          return b.isConnected && st && st.display !== 'none' && st.visibility !== 'hidden';
        });
        if (topBackdrop && typeof topBackdrop.click === 'function') {
          try { topBackdrop.click(); } catch (_e) {}
        }
      }
      await sleepCleanupMs(40);
    }
    return getOpenCdkMenuPanels().length === 0;
  }

  function extractMenuItemLabelWithoutIcons(item) {
    if (!item || typeof item.cloneNode !== 'function') return '';
    const clone = item.cloneNode(true);
    if (clone && typeof clone.querySelectorAll === 'function') {
      const icons = clone.querySelectorAll('mat-icon, .material-symbols-outlined, .google-symbols, svg');
      for (const icon of icons) icon.remove();
    }
    return ((clone && clone.textContent) || '').trim();
  }

  function findDeleteMenuItemInPanel(panel) {
    if (!panel || !panel.isConnected) return null;
    const allowJslogFallback = typeof isGeminiCleanupContext !== 'function' || !isGeminiCleanupContext();
    const items = panel.querySelectorAll('button[role="menuitem"], [role="menuitem"]');
    let jslogFallback = null;
    for (const item of items) {
      if (!item.isConnected || item.closest('[data-aiskel-ui="true"]')) continue;
      if (item.disabled || item.hasAttribute('disabled') || item.getAttribute('aria-disabled') === 'true') {
        continue;
      }
      const icons = item.querySelectorAll('mat-icon, .material-symbols-outlined, .google-symbols');
      for (const icon of icons) {
        const iconName = (icon.getAttribute('fonticon') || icon.textContent || '').trim().toLowerCase();
        if (iconName === 'delete' || iconName === 'delete_outline' || iconName === 'delete_forever') {
          return item;
        }
      }
      const labelText = extractMenuItemLabelWithoutIcons(item);
      const ariaLabel = (item.getAttribute('aria-label') || '').trim();
      if (/^(?:delete|削除)$/i.test(labelText) || /^(?:delete|削除)$/i.test(ariaLabel)) {
        return item;
      }
      if (allowJslogFallback) {
        const jslog = (item.getAttribute('jslog') || '').trim();
        if (!jslogFallback && /^282202(?:[;:]|$)/.test(jslog) && !labelText && !ariaLabel) {
          jslogFallback = item;
        }
      }
    }
    return jslogFallback;
  }

  function scrollTurnIntoViewportIfNeeded(turn) {
    if (!turn || !turn.isConnected || typeof turn.getBoundingClientRect !== 'function') return;
    const rect = turn.getBoundingClientRect();
    const viewportH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 0;
    if (viewportH > 0 && (rect.bottom < 0 || rect.top > viewportH)) {
      if (typeof turn.scrollIntoView === 'function') {
        try {
          turn.scrollIntoView({ block: 'nearest', behavior: 'instant' });
        } catch (_e) {
          turn.scrollIntoView(false);
        }
      }
    }
  }

  async function waitForTurnOptionsButton(turn, hoverTimeoutMs) {
    if (!turn || !turn.isConnected || !turn.matches || !turn.matches('ms-chat-turn')) return null;
    const deadline = Date.now() + hoverTimeoutMs;
    const cssHoverFallbackAt = Date.now() + Math.min(200, Math.floor(hoverTimeoutMs / 2));
    while (Date.now() < deadline) {
      if (!turn.isConnected) return null;
      dispatchTurnHoverEvents(turn);
      const visibleBtn = findTurnOptionsButton(turn, false);
      if (visibleBtn) return visibleBtn;
      // 純CSS :hover 環境では合成mouseenterでopacity:0が解除されないため猶予経過後にDOM上のボタンを許可
      if (Date.now() >= cssHoverFallbackAt) {
        const fallbackBtn = findTurnOptionsButton(turn, true);
        if (fallbackBtn) return fallbackBtn;
      }
      await sleepCleanupMs(40);
    }
    return findTurnOptionsButton(turn, true);
  }

  async function waitForOpenedTurnMenuPanel(optionsBtn, beforePanels, menuTimeoutMs) {
    const deadline = Date.now() + menuTimeoutMs;
    while (Date.now() < deadline) {
      if (!optionsBtn || !optionsBtn.isConnected) return null;
      const targetId = (
        optionsBtn.getAttribute('aria-controls') ||
        optionsBtn.getAttribute('aria-owns') ||
        ''
      ).trim();
      const panels = getOpenCdkMenuPanels();
      if (targetId) {
        const exactPanel = panels.find((p) => p.id === targetId);
        if (exactPanel) return exactPanel;
      } else {
        const addedPanel = panels.find((p) => !beforePanels.has(p));
        if (addedPanel) return addedPanel;
      }
      await sleepCleanupMs(40);
    }
    return null;
  }

  let activeTurnDeleteInFlight = false;
  let activeBatchDeleteInFlight = false;

  function getCleanupThreadKey() {
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc) return (loc.origin || '') + '|' + (loc.accountPrefix || '') + '|' + (loc.threadKey || '');
    }
    return window.location.pathname || '';
  }

  function isTurnDeleteInFlight() {
    return Boolean(activeTurnDeleteInFlight || activeBatchDeleteInFlight);
  }

  async function _executeSingleTurnDeleteViaMenu(turn, opts) {
    if (!isTurnMenuDeletionSupported(turn)) {
      if (isGeminiChatTurn(turn)) {
        return { ok: true, deleted: false, skipped: true, reason: 'unsupported_gemini_turn' };
      }
      return { ok: false, deleted: false, reason: 'invalid_turn' };
    }
    const skipWhileInferring = opts.skipWhileInferring !== false;
    const expectedThreadKey = opts.expectedThreadKey || '';
    const hoverTimeoutMs = typeof opts.hoverTimeoutMs === 'number' ? opts.hoverTimeoutMs : 600;
    const menuTimeoutMs = typeof opts.menuTimeoutMs === 'number' ? opts.menuTimeoutMs : 2000;
    const removeTimeoutMs = typeof opts.removeTimeoutMs === 'number' ? opts.removeTimeoutMs : 3000;
    const closeWaitMs = typeof opts.closeWaitMs === 'number' ? opts.closeWaitMs : 600;
    const shouldAbortNow = () => {
      if (hasOpenCdkDialog()) return 'dialog_open';
      if (skipWhileInferring && typeof isInferring === 'function' && isInferring()) return 'inferring';
      if (expectedThreadKey && getCleanupThreadKey() !== expectedThreadKey) return 'thread_changed';
      return '';
    };
    const preAbort = shouldAbortNow();
    if (preAbort) return { ok: false, deleted: false, reason: preAbort };
    activeTurnDeleteInFlight = true;
    try {
      const clearedBefore = await closeOpenCdkMenus(closeWaitMs);
      if (!clearedBefore) {
        return { ok: false, deleted: false, reason: hasOpenCdkDialog() ? 'dialog_open' : 'stale_menu_open' };
      }
      const midAbort = shouldAbortNow();
      if (midAbort) return { ok: false, deleted: false, reason: midAbort };
      scrollTurnIntoViewportIfNeeded(turn);
      const optionsBtn = await waitForTurnOptionsButton(turn, hoverTimeoutMs);
      if (!turn.isConnected) {
        return { ok: true, deleted: false, alreadyRemoved: true };
      }
      if (!optionsBtn) {
        return { ok: false, deleted: false, reason: 'options_button_not_found' };
      }
      const beforeClickAbort = shouldAbortNow();
      if (beforeClickAbort) return { ok: false, deleted: false, reason: beforeClickAbort };
      const beforePanels = new Set(getOpenCdkMenuPanels());
      try {
        optionsBtn.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false, cancelable: false, view: window }));
        optionsBtn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, cancelable: true, view: window }));
      } catch (_e) {}
      optionsBtn.click();
      const menuPanel = await waitForOpenedTurnMenuPanel(optionsBtn, beforePanels, menuTimeoutMs);
      if (!menuPanel) {
        await closeOpenCdkMenus(closeWaitMs);
        return { ok: false, deleted: false, reason: 'menu_open_timeout' };
      }
      const deleteItem = findDeleteMenuItemInPanel(menuPanel);
      if (!deleteItem) {
        await closeOpenCdkMenus(closeWaitMs);
        return { ok: false, deleted: false, reason: 'delete_menuitem_not_found' };
      }
      const boundPanelId = (optionsBtn.getAttribute('aria-controls') || optionsBtn.getAttribute('aria-owns') || '').trim();
      if (!turn.isConnected || !menuPanel.isConnected || (boundPanelId && menuPanel.id !== boundPanelId)) {
        await closeOpenCdkMenus(closeWaitMs);
        return { ok: false, deleted: false, reason: 'menu_target_mismatch' };
      }
      const beforeDeleteAbort = shouldAbortNow();
      if (beforeDeleteAbort) {
        await closeOpenCdkMenus(closeWaitMs);
        return { ok: false, deleted: false, reason: beforeDeleteAbort };
      }
      deleteItem.click();
      const removeDeadline = Date.now() + removeTimeoutMs;
      while (Date.now() < removeDeadline) {
        if (!turn.isConnected) {
          await closeOpenCdkMenus(closeWaitMs);
          return { ok: true, deleted: true };
        }
        await sleepCleanupMs(40);
      }
      await closeOpenCdkMenus(closeWaitMs);
      return { ok: false, deleted: false, reason: 'remove_timeout' };
    } finally {
      activeTurnDeleteInFlight = false;
    }
  }

  async function deleteChatTurnViaMenu(turn, options) {
    if (!turn || turn.nodeType !== 1 || !isSupportedChatTurn(turn)) {
      return { ok: false, deleted: false, reason: 'invalid_turn' };
    }
    if (!turn.isConnected) {
      return { ok: true, deleted: false, alreadyRemoved: true };
    }
    if (!isTurnMenuDeletionSupported(turn)) {
      return { ok: true, deleted: false, skipped: true, reason: 'unsupported_gemini_turn' };
    }
    if (activeTurnDeleteInFlight || activeBatchDeleteInFlight) {
      return { ok: false, deleted: false, reason: 'busy' };
    }
    const opts = Object.assign({ expectedThreadKey: getCleanupThreadKey() }, options || {});
    return _executeSingleTurnDeleteViaMenu(turn, opts);
  }

  async function deleteChatTurnsSequentially(turns, options) {
    if (activeBatchDeleteInFlight || activeTurnDeleteInFlight) {
      return { ok: false, reason: 'busy', deletedCount: 0, failedCount: 0, skippedCount: 0, results: [] };
    }
    const opts = options || {};
    const interTurnDelayMs = typeof opts.interTurnDelayMs === 'number' ? opts.interTurnDelayMs : 50;
    const stopOnError = Boolean(opts.stopOnError);
    const skipWhileInferring = opts.skipWhileInferring !== false;
    const expectedThreadKey = opts.expectedThreadKey || getCleanupThreadKey();
    const uniqueTurns = [];
    const list = Array.isArray(turns) ? turns : [];
    for (const t of list) {
      if (t && t.nodeType === 1 && !uniqueTurns.includes(t)) uniqueTurns.push(t);
    }
    activeBatchDeleteInFlight = true;
    const results = [];
    let deletedCount = 0;
    let failedCount = 0;
    let skippedCount = 0;
    let abortReason = '';
    try {
      for (let i = 0; i < uniqueTurns.length; i += 1) {
        if (hasOpenCdkDialog()) {
          abortReason = 'dialog_open';
          break;
        }
        if (skipWhileInferring && typeof isInferring === 'function' && isInferring()) {
          abortReason = 'inferring';
          break;
        }
        if (expectedThreadKey && getCleanupThreadKey() !== expectedThreadKey) {
          abortReason = 'thread_changed';
          break;
        }
        const turn = uniqueTurns[i];
        if (!turn || !turn.isConnected) {
          skippedCount += 1;
          results.push({ ok: true, deleted: false, alreadyRemoved: true });
          continue;
        }
        if (!isTurnMenuDeletionSupported(turn)) {
          if (isGeminiChatTurn(turn)) {
            skippedCount += 1;
            results.push({ ok: true, deleted: false, skipped: true, reason: 'unsupported_gemini_turn' });
            continue;
          }
          failedCount += 1;
          results.push({ ok: false, deleted: false, reason: 'invalid_turn' });
          if (stopOnError) break;
          continue;
        }
        const res = await _executeSingleTurnDeleteViaMenu(turn, { ...opts, expectedThreadKey });
        results.push(res);
        if (res.deleted) {
          deletedCount += 1;
        } else if (!res.ok) {
          failedCount += 1;
          if (res.reason === 'inferring' || res.reason === 'thread_changed' || res.reason === 'dialog_open') {
            abortReason = res.reason;
            break;
          }
          if (stopOnError) break;
        } else {
          skippedCount += 1;
        }
        if (i + 1 < uniqueTurns.length && interTurnDelayMs > 0) {
          await sleepCleanupMs(interTurnDelayMs);
        }
      }
      return {
        ok: failedCount === 0 && !abortReason,
        reason: abortReason || undefined,
        deletedCount,
        failedCount,
        skippedCount,
        results,
      };
    } finally {
      activeBatchDeleteInFlight = false;
    }
  }

  async function cleanupUnusedChatTurns(options) {
    const entries = collectDeletableTurnEntries(options);
    if (!entries.length) {
      const isGemini = isGeminiCleanupContext();
      return {
        ok: true,
        candidatesCount: 0,
        deletedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        kinds: [],
        results: [],
        ...(isGemini ? { platform: 'gemini', cleanupSupported: false } : {}),
      };
    }
    const res = await deleteChatTurnsSequentially(entries.map((e) => e.turn), options);
    return {
      ...res,
      candidatesCount: entries.length,
      kinds: entries.map((e) => e.kind),
    };
  }

  const HANDOFF_PASTE_TIMEOUT_MS = 25000;
  const HANDOFF_PASTE_POLL_MS = 250;
  const HANDOFF_HYDRATION_SETTLE_MS = 400;
  const HANDOFF_AUTH_READY_SETTLE_MS = 600;
  const HANDOFF_VERIFY_DELAY_MS = 350;
  const HANDOFF_QUILL_SYNC_DELAY_MS = 220;
  const HANDOFF_MAX_PASTE_RETRIES = 2;
  const SUMMARY_PROMPT_PASTE_TIMEOUT_MS = 10000;
  let activePasteTask = null;
  let pasteTaskSeq = 0;
  let handoffSessionActive = false;

  function hasActiveHandoffUrlMarker() {
    if (typeof readExtensionHandoffIdFromHash === 'function' && readExtensionHandoffIdFromHash()) {
      return true;
    }
    if (typeof readPendingUserscriptHandoffId === 'function' && readPendingUserscriptHandoffId()) {
      return true;
    }
    return false;
  }

  function isHandoffPendingOrActive() {
    if (handoffSessionActive || hasActiveHandoffUrlMarker()) return true;
    return Boolean(activePasteTask && activePasteTask.priority === 'handoff');
  }

  function stripVerifyInvisibleChars(text) {
    return String(text || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
  }

  function normalizeVerifyText(text) {
    return stripVerifyInvisibleChars(text).replace(/\r\n/g, '\n').trim();
  }

  function collapseWhitespaceForVerify(text) {
    return stripVerifyInvisibleChars(text).replace(/\s+/g, ' ').trim();
  }

  function matchAnchoredText(haystack, needle) {
    if (!haystack || !needle) return false;
    if (needle.length <= 120) {
      return haystack.includes(needle);
    }
    return haystack.includes(needle.slice(0, 60)) && haystack.includes(needle.slice(-60));
  }

  function isHandoffTextPresent(currentVal, expectedText) {
    const normCurrent = normalizeVerifyText(currentVal);
    const normExpected = normalizeVerifyText(expectedText);
    if (!normCurrent || !normExpected) return false;
    if (matchAnchoredText(normCurrent, normExpected)) return true;
    // contenteditableでの連続改行/空白のDOM正規化差異を許容するため空白縮約でも照合
    return matchAnchoredText(
      collapseWhitespaceForVerify(currentVal),
      collapseWhitespaceForVerify(expectedText)
    );
  }

  function isClipboardHelperElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.classList && el.classList.contains('ql-clipboard')) return true;
    const selfMatch = typeof el.matches === 'function' && el.matches('.ql-clipboard');
    const ancestorMatch = typeof el.closest === 'function' && Boolean(el.closest('.ql-clipboard'));
    return selfMatch || ancestorMatch;
  }

  function isQuillEditorElement(el) {
    if (!el || el.nodeType !== 1 || isClipboardHelperElement(el)) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') return false;
    if (tag === 'RICH-TEXTAREA' && !el.isContentEditable) return false;
    return Boolean(
      (el.classList && el.classList.contains('ql-editor')) ||
      (typeof el.closest === 'function' && el.closest('rich-textarea'))
    );
  }

  function isInvalidPasteTarget(el) {
    if (!el || !el.isConnected || isClipboardHelperElement(el)) return true;
    if (typeof isElementVisible === 'function' && !isElementVisible(el)) return true;
    return Boolean(
      (typeof el.matches === 'function' && el.matches('rich-textarea') && !el.isContentEditable) ||
      el.disabled ||
      el.readOnly ||
      (typeof el.getAttribute === 'function' && (
        el.getAttribute('contenteditable') === 'false' ||
        el.getAttribute('aria-disabled') === 'true' ||
        el.getAttribute('aria-readonly') === 'true'
      ))
    );
  }

  function isTargetPlaceholderOnly(el, rawText) {
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, rawText);
    }
    const _phClean = (val) => String(val || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
    const _phNorm = (val) => _phClean(val).replace(/[\s\u00A0\u3000]+/g, ' ').trim().toLowerCase();
    const _phKey = (val) => _phNorm(val).replace(/([^\x00-\x7F])\s+([A-Za-z0-9])/g, '$1$2').replace(/([A-Za-z0-9])\s+([^\x00-\x7F])/g, '$1$2');
    const _normText = _phNorm(rawText);
    if (!_normText) return true;
    const _target = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    const _isElemLike = (node) => Boolean(node && (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function')));
    if (!_isElemLike(_target)) return false;
    const _isGeminiNode = (node) => Boolean(
      _isElemLike(node) && (
        (node.classList && (node.classList.contains('ql-editor') || node.classList.contains('ql-blank'))) ||
        (typeof node.matches === 'function' && node.matches('rich-textarea')) ||
        (typeof node.closest === 'function' && node.closest('rich-textarea, input-area-v2, .input-area-container, input-container'))
      )
    );
    const _isBlankQuill = Boolean(_target.classList && _target.classList.contains('ql-blank'));
    const _isGeminiCtx = _isGeminiNode(_target) || _isGeminiNode(el);
    const _candidates = [];
    const _pushAttr = (node, attr) => {
      if (!node || typeof node.getAttribute !== 'function') return;
      const val = node.getAttribute(attr);
      if (val) _candidates.push(val);
    };
    const _nodes = [_target];
    if (el && el !== _target) _nodes.push(el);
    const _richHost = typeof _target.closest === 'function' ? _target.closest('rich-textarea') : null;
    if (_richHost && !_nodes.includes(_richHost)) _nodes.push(_richHost);
    for (const _node of _nodes) {
      _pushAttr(_node, 'placeholder');
      _pushAttr(_node, 'data-placeholder');
      _pushAttr(_node, 'aria-placeholder');
      if (_isBlankQuill || _isGeminiCtx) _pushAttr(_node, 'aria-label');
    }
    if (_isBlankQuill || _isGeminiCtx) {
      for (const _ph of ["Gemini に相談", "Geminiに相談", "Ask Gemini", "Gemini へのプロンプトを入力", "Enter a prompt here"]) _candidates.push(_ph);
    }
    const _textKey = _phKey(_normText);
    return _candidates.some((_ph) => {
      const _candNorm = _phNorm(_ph);
      if (!_candNorm) return false;
      if (_normText === _candNorm) return true;
      const _candKey = _phKey(_candNorm);
      return Boolean(_candKey && _textKey === _candKey);
    });
  }

  function focusEditableTargetSafely(targetEl) {
    if (!targetEl || typeof targetEl.focus !== 'function') return;
    try {
      targetEl.focus({ preventScroll: true });
    } catch (_e) {
      try {
        targetEl.focus();
      } catch (_e2) {}
    }
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      try {
        targetEl.dispatchEvent(new FocusEvent('focus', { bubbles: false, composed: true }));
      } catch (_e) {}
      try {
        targetEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      } catch (_e) {}
    }
  }

  function dispatchQuillSyncEvents(targetEl, text, inputType) {
    if (!targetEl || !targetEl.isConnected) return;
    const evType = inputType || 'insertFromPaste';
    // insertFromPaste時は巨大文字列のdata指定を避けAngular/Quillのイベント処理互換を保つ
    const evData = evType === 'insertFromPaste'
      ? null
      : (typeof text === 'string' && text.length <= 256 ? text : null);
    try {
      targetEl.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: evType,
        data: evData,
      }));
    } catch (_e) {
      targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function applyQuillParagraphNodes(targetEl, text) {
    if (isInvalidPasteTarget(targetEl) || !isQuillEditorElement(targetEl)) return false;
    const rawText = String(text || '');
    const isEmpty = !stripVerifyInvisibleChars(rawText).trim();
    focusEditableTargetSafely(targetEl);
    try {
      targetEl.dispatchEvent(new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: 'insertFromPaste',
        data: null,
      }));
    } catch (_e) {}
    const frag = document.createDocumentFragment();
    const lines = rawText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const p = document.createElement('p');
      if (lines[i]) {
        p.appendChild(document.createTextNode(lines[i]));
      } else {
        p.appendChild(document.createElement('br'));
      }
      frag.appendChild(p);
    }
    while (targetEl.firstChild) {
      targetEl.removeChild(targetEl.firstChild);
    }
    targetEl.appendChild(frag);
    if (targetEl.classList) {
      targetEl.classList.toggle('ql-blank', isEmpty);
    }
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        const lastNode = targetEl.lastChild || targetEl;
        range.selectNodeContents(lastNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_e) {}
    dispatchQuillSyncEvents(targetEl, rawText, 'insertFromPaste');
    return true;
  }

  function pastePromptValue(targetEl, nextValue, forceQuillFallback) {
    const resolved = typeof resolvePromptEditableTarget === 'function'
      ? resolvePromptEditableTarget(targetEl)
      : targetEl;
    if (isInvalidPasteTarget(resolved)) return false;
    const isQuill = isQuillEditorElement(resolved);
    if (isQuill && forceQuillFallback) {
      return applyQuillParagraphNodes(resolved, nextValue);
    }
    const ok = pasteTextIntoPromptInput(resolved, nextValue);
    if (!isQuill) return ok;
    const afterText = getEditableInputText(resolved);
    const expectedNonEmpty = Boolean(stripVerifyInvisibleChars(nextValue).trim());
    const onlyPlaceholder = isTargetPlaceholderOnly(resolved, afterText);
    const collapsedAfter = collapseWhitespaceForVerify(afterText);
    const collapsedExpected = collapseWhitespaceForVerify(nextValue);
    // アンカー一致のみでは中間脱落を見落とすため縮約長も併せて確認
    const lengthSufficient = !expectedNonEmpty ||
      collapsedAfter.length >= Math.floor(collapsedExpected.length * 0.9);
    const reflected = !expectedNonEmpty ||
      (!onlyPlaceholder && lengthSufficient && isHandoffTextPresent(afterText, nextValue));
    // execCommandの部分挿入や失敗時はQuill標準の<p>構造で一括構築しAngular側へ同期する
    if (!ok || !reflected) {
      return applyQuillParagraphNodes(resolved, nextValue);
    }
    if (expectedNonEmpty && resolved.classList && resolved.classList.contains('ql-blank')) {
      resolved.classList.remove('ql-blank');
      dispatchQuillSyncEvents(resolved, nextValue, 'insertText');
    }
    return true;
  }

  function isGeminiNewComposerWaitingForSendButton(el) {
    if (!isQuillEditorElement(el) || typeof el.closest !== 'function') return false;
    if (typeof isInferring === 'function' && isInferring()) return false;
    const composer = el.closest('input-area-v2, .input-area-container, input-container') ||
      (typeof findOutermostPromptComposer === 'function' ? findOutermostPromptComposer(el) : null) ||
      el.closest('.text-input-field');
    if (!composer) return false;
    const runBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
    if (runBtn && (typeof isElementVisible !== 'function' || isElementVisible(runBtn))) {
      // 送信ボタンが可視でもAngular未同期でdisabledのままなら再同期対象とする
      if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(runBtn)) {
        return true;
      }
      return false;
    }
    const micNodes = composer.querySelectorAll(
      'speech-dictation-mic-button, .mic-button-container, .persistent-mic, button.speech_dictation_mic_button, button.mic-button'
    );
    for (const node of micNodes) {
      if (typeof isElementVisible !== 'function' || isElementVisible(node)) {
        return true;
      }
    }
    return Boolean(typeof isGeminiReadinessContext === 'function' && isGeminiReadinessContext());
  }

  function cancelActivePasteTask(options) {
    if (activePasteTask && typeof activePasteTask.cancel === 'function') {
      activePasteTask.cancel(options);
    }
    activePasteTask = null;
  }

  function waitAndPasteText(options) {
    const textToPaste = options.textToPaste;
    const priority = options.priority || 'normal';
    if (activePasteTask && activePasteTask.priority === 'handoff' && priority !== 'handoff') {
      return false;
    }
    // 先行タスクのinFlightロックや状態解放を確実にするため中断コールバックを通知する
    cancelActivePasteTask({ notifyAbort: true });
    const taskId = ++pasteTaskSeq;
    const timeoutMs = options.timeoutMs || HANDOFF_PASTE_TIMEOUT_MS;
    const settleMs = options.settleMs !== undefined ? options.settleMs : HANDOFF_HYDRATION_SETTLE_MS;
    const requireEmptyInput = Boolean(options.requireEmptyInput);
    const requireAuthReady = options.requireAuthReady !== undefined
      ? Boolean(options.requireAuthReady)
      : priority === 'handoff';
    const insertPosition = options.insertPosition === 'prepend' ? 'prepend' : 'append';
    const abortIf = options.abortIf || null;
    const startedAt = Date.now();
    const deadline = startedAt + timeoutMs;
    const SOFT_AUTH_GRACE_MS = 3000;
    let finished = false;
    let observerHandle = null;
    let pollTimer = null;
    let settleTimer = null;
    let verifyTimer = null;
    let settlingPaste = false;
    let waitingForAuthReadiness = false;
    let initialSnapshotCaptured = false;
    let pasteRetries = 0;
    let draftPrefix = '';
    let draftSuffix = '';
    let preInputSnap = null;
    let lastAuthReadiness = null;

    const cleanup = () => {
      if (observerHandle) {
        observerHandle.disconnect();
        observerHandle = null;
      }
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (settleTimer !== null) {
        window.clearTimeout(settleTimer);
        settleTimer = null;
      }
      if (verifyTimer !== null) {
        window.clearTimeout(verifyTimer);
        verifyTimer = null;
      }
      if (activePasteTask && activePasteTask.id === taskId) {
        activePasteTask = null;
      }
    };

    const isInactive = () => finished || taskId !== pasteTaskSeq;
    const finishWithAbort = () => {
      finished = true;
      cleanup();
      if (options.onAborted) options.onAborted();
    };

    activePasteTask = {
      id: taskId,
      priority,
      cancel: (cancelOpts) => {
        if (finished) return;
        // 未紐づけ解除等による明示中断時は呼び出し元のinFlightロックを確実に解放させる
        if (cancelOpts && cancelOpts.notifyAbort) {
          finishWithAbort();
          return;
        }
        finished = true;
        cleanup();
      },
    };

    const formatPasteAuthBlockReason = (readiness) => {
      if (!readiness) return '';
      if (readiness.hasAuthError && readiness.authErrorMessage) {
        return '認証または権限エラーを検出しました: ' + readiness.authErrorMessage;
      }
      const isGemini = typeof isGeminiReadinessContext === 'function' && isGeminiReadinessContext();
      const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
      if (reasons.includes('auth_redirect')) return 'Google認証リダイレクトの完了を待機しています';
      if (reasons.includes('sign_in_required')) return 'Googleアカウントへのログインが必要です';
      if (reasons.includes('authuser_mismatch')) return 'URL指定アカウントとログイン中アカウントが一致しません';
      if (reasons.includes('account_loading') || reasons.includes('account_unconfirmed')) {
        return 'アカウント認証の完了を待機しています';
      }
      if (reasons.includes('model_loading') || reasons.includes('model_unready')) {
        return 'モデル設定の読み込み完了を待機しています';
      }
      if (reasons.includes('page_loading') || reasons.includes('document_loading')) {
        return isGemini
          ? 'Geminiのページ初期化完了を待機しています'
          : 'Google AI Studioのページ初期化完了を待機しています';
      }
      if (reasons.includes('invalid_route')) return 'プロンプト画面への遷移完了を待機しています';
      if (reasons.includes('composer_unready')) return 'プロンプト入力欄の準備完了を待機しています';
      if (reasons.includes('run_button_missing') || reasons.includes('send_button_missing')) {
        return isGemini ? '送信ボタンの表示を待機しています' : 'Runボタンの表示を待機しています';
      }
      return 'タブの認証・初期化完了を待機しています';
    };

    const isPageReadyForPaste = () => {
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
        lastAuthReadiness = { ready: false, hasAuthError: false, reasons: ['auth_redirect'] };
        return false;
      }
      if (typeof getPageAuthReadinessState !== 'function') {
        lastAuthReadiness = null;
        return true;
      }
      const readiness = getPageAuthReadinessState();
      if (!readiness) {
        lastAuthReadiness = null;
        return true;
      }
      const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
      const hardBlockingReasons = [
        'document_loading',
        'auth_redirect',
        'invalid_route',
        'sign_in_required',
        'auth_or_permission_error',
        'authuser_mismatch',
        'account_loading',
        'model_loading',
        'page_loading',
      ];
      const hardBlocked = Boolean(
        readiness.hasAuthError ||
        readiness.pageLoading ||
        reasons.some((r) => hardBlockingReasons.includes(r))
      );
      if (hardBlocked) {
        lastAuthReadiness = readiness;
        return false;
      }
      const nonPasteBlockingReasons = reasons.filter((r) => (
        r !== 'run_button_missing' && r !== 'send_button_missing'
      ));
      // Gemini新UIは入力後に送信ボタンが出現するため貼付・検証フェーズではrun_button_missing単独で遮断しない
      if (
        typeof isGeminiReadinessContext === 'function' &&
        isGeminiReadinessContext() &&
        readiness.composerReady &&
        reasons.length > 0 &&
        nonPasteBlockingReasons.length === 0
      ) {
        lastAuthReadiness = null;
        return true;
      }
      if (requireAuthReady && !readiness.ready) {
        // UI構造差でaccount_unconfirmed/model_unreadyが解消しない場合でも猶予経過後は貼付を許可する
        const graceExpired = (Date.now() - startedAt) >= SOFT_AUTH_GRACE_MS;
        if (!graceExpired) {
          lastAuthReadiness = readiness;
          return false;
        }
      }
      lastAuthReadiness = null;
      return true;
    };

    const attemptPaste = () => {
      if (pollTimer !== null) {
        window.clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (isInactive() || settlingPaste) return;
      if (abortIf && abortIf()) {
        finishWithAbort();
        return;
      }
      if (Date.now() > deadline) {
        finished = true;
        cleanup();
        if (options.onTimeout) {
          const authBlocked = Boolean(lastAuthReadiness && !lastAuthReadiness.ready);
          options.onTimeout({
            reason: authBlocked ? 'auth_not_ready' : 'input_timeout',
            authBlocked,
            diagMessage: authBlocked ? formatPasteAuthBlockReason(lastAuthReadiness) : '',
            readiness: lastAuthReadiness,
          });
        }
        return;
      }
      if (isInferring()) {
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      if (!isPageReadyForPaste()) {
        waitingForAuthReadiness = true;
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      waitingForAuthReadiness = false;
      const inputEl = findPromptInputElement();
      if (!inputEl) {
        pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
        return;
      }
      settlingPaste = true;
      // Angular SPAの初期フォームリセットで入力が消されないよう少し待機してから貼り付ける
      settleTimer = window.setTimeout(() => {
        settleTimer = null;
        if (isInactive()) return;
        if (abortIf && abortIf()) {
          finishWithAbort();
          return;
        }
        if (isInferring()) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        // 安定化待機中のリダイレクトや再ロードによる未認証貼付・早期ackを防止する
        if (!isPageReadyForPaste()) {
          settlingPaste = false;
          waitingForAuthReadiness = true;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        waitingForAuthReadiness = false;
        const rawReadyEl = findPromptInputElement() || inputEl;
        const readyEl = typeof resolvePromptEditableTarget === 'function'
          ? resolvePromptEditableTarget(rawReadyEl)
          : rawReadyEl;
        // .ql-editor未水和・不可視・.ql-clipboard・編集不可状態で初回スナップショットが固定化されないよう再待機
        if (isInvalidPasteTarget(readyEl)) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        const existing = getEditableInputText(readyEl);
        const existingIsEmptyOrPlaceholder = isTargetPlaceholderOnly(readyEl, existing);
        const collapsedExpected = collapseWhitespaceForVerify(textToPaste);
        const duplicateFound = !existingIsEmptyOrPlaceholder && (
          options.exactDuplicateCheck
            ? Boolean(collapsedExpected) && collapseWhitespaceForVerify(existing).includes(collapsedExpected)
            : isHandoffTextPresent(existing, textToPaste)
        );
        if (duplicateFound) {
          // 既存反映済みでもql-blank残存やGemini送信ボタン未出現なら同期イベントを補完
          if (
            isQuillEditorElement(readyEl) &&
            (
              (readyEl.classList && readyEl.classList.contains('ql-blank')) ||
              isGeminiNewComposerWaitingForSendButton(readyEl)
            )
          ) {
            if (readyEl.classList) {
              readyEl.classList.remove('ql-blank');
            }
            focusEditableTargetSafely(readyEl);
            dispatchQuillSyncEvents(readyEl, existing, 'insertText');
          }
          finished = true;
          cleanup();
          if (options.onSuccess) options.onSuccess(true, false, { preSnap: preInputSnap });
          return;
        }
        // リトライ・認証再待機時は初回貼付の未反映断片が残るため空入力検査と下書き取得は初回のみ実施
        if (!initialSnapshotCaptured) {
          initialSnapshotCaptured = true;
          const snapAnchor = (typeof findPromptRunButton === 'function' ? findPromptRunButton() : null) || readyEl;
          preInputSnap = typeof getPromptInputSnapshot === 'function'
            ? getPromptInputSnapshot(snapAnchor)
            : null;
          const isInputEmptyNow = typeof isPromptInputEmpty === 'function'
            ? isPromptInputEmpty(readyEl)
            : existingIsEmptyOrPlaceholder;
          if (requireEmptyInput && !isInputEmptyNow) {
            finished = true;
            cleanup();
            if (options.onSkippedNonEmpty) options.onSkippedNonEmpty();
            return;
          }
          if (!options.replaceExisting && !requireEmptyInput && !existingIsEmptyOrPlaceholder) {
            if (insertPosition === 'prepend') {
              const cleanExisting = existing.replace(/^(?:[ \t\u200B-\u200F\u2060\uFEFF]*\r?\n)+/, '');
              draftSuffix = '\n\n' + cleanExisting;
            } else {
              draftPrefix = existing + '\n\n';
            }
          }
        }
        const nextValue = draftPrefix + textToPaste + draftSuffix;
        const ok = pastePromptValue(readyEl, nextValue, pasteRetries > 0);
        if (!ok) {
          settlingPaste = false;
          pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
          return;
        }
        let quillSyncAttempts = 0;
        const runVerifyCheck = () => {
          verifyTimer = null;
          if (isInactive()) return;
          // 貼付直後の手動送信や画面遷移で空になった場合に誤リトライ・誤エラーを出さないよう検証前にも確認
          if (abortIf && abortIf()) {
            finishWithAbort();
            return;
          }
          if (!isPageReadyForPaste()) {
            settlingPaste = false;
            waitingForAuthReadiness = true;
            pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
            return;
          }
          waitingForAuthReadiness = false;
          const rawVerifyEl = findPromptInputElement() || readyEl;
          const verifyEl = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(rawVerifyEl)
            : rawVerifyEl;
          // 再マウントでDOMから切断されたreadyElや不可視/.ql-clipboardの偽陽性を防ぐ
          const verifyInvalidTarget = isInvalidPasteTarget(verifyEl);
          const currentVal = !verifyInvalidTarget ? getEditableInputText(verifyEl) : '';
          const verifyOnlyPlaceholder = verifyInvalidTarget || isTargetPlaceholderOnly(verifyEl, currentVal);
          // 既存下書きやプレースホルダーのみ残った場合を弾くため貼付テキスト本体のアンカー一致を検証
          if (verifyInvalidTarget || verifyOnlyPlaceholder || !isHandoffTextPresent(currentVal, textToPaste)) {
            if (pasteRetries < HANDOFF_MAX_PASTE_RETRIES) {
              pasteRetries += 1;
              settlingPaste = false;
              pollTimer = window.setTimeout(attemptPaste, HANDOFF_PASTE_POLL_MS);
              return;
            }
            finished = true;
            cleanup();
            if (options.onVerifyFailed) options.onVerifyFailed();
            return;
          }
          // DOM反映後にql-blank残存やGemini送信ボタン未出現なら1回だけ再同期イベントを発火して確認
          const needsQuillResync = Boolean(
            isQuillEditorElement(verifyEl) &&
            quillSyncAttempts < 1 &&
            (
              (verifyEl.classList && verifyEl.classList.contains('ql-blank')) ||
              isGeminiNewComposerWaitingForSendButton(verifyEl)
            )
          );
          if (needsQuillResync) {
            quillSyncAttempts += 1;
            if (verifyEl.classList) {
              verifyEl.classList.remove('ql-blank');
            }
            focusEditableTargetSafely(verifyEl);
            dispatchQuillSyncEvents(verifyEl, currentVal, 'insertText');
            verifyTimer = window.setTimeout(runVerifyCheck, HANDOFF_QUILL_SYNC_DELAY_MS);
            return;
          }
          finished = true;
          cleanup();
          if (options.onSuccess) options.onSuccess(false, Boolean(draftPrefix || draftSuffix), { preSnap: preInputSnap });
        };
        verifyTimer = window.setTimeout(runVerifyCheck, HANDOFF_VERIFY_DELAY_MS);
      }, settleMs);
    };

    observerHandle = new MutationObserver(() => {
      if (!isInactive() && !settlingPaste && !waitingForAuthReadiness && findPromptInputElement()) {
        attemptPaste();
      }
    });
    if (document.body) {
      observerHandle.observe(document.body, { childList: true, subtree: true });
    }
    attemptPaste();
    return true;
  }

  function pasteSummaryAndPromptToChat(combinedText, options) {
    const cleanText = String(combinedText || '').trim();
    const opts = typeof options === 'function' ? { onDone: options } : (options || {});
    const notifyDone = (ok, message) => {
      if (typeof opts.onDone === 'function') opts.onDone(ok, message || '');
    };
    if (!cleanText) {
      showToast('aiskel 挿入する要約・プロンプトが空です', true);
      notifyDone(false, '挿入する要約・プロンプトが空です');
      return false;
    }
    if (isHandoffPendingOrActive()) {
      showToast('aiskel 新規タブ引き継ぎ処理中のため挿入をスキップしました', true);
      notifyDone(false, '新規タブ引き継ぎ処理中のため挿入をスキップしました');
      return false;
    }
    return waitAndPasteText({
      textToPaste: cleanText,
      priority: 'normal',
      timeoutMs: SUMMARY_PROMPT_PASTE_TIMEOUT_MS,
      settleMs: 120,
      requireEmptyInput: false,
      exactDuplicateCheck: true,
      insertPosition: 'prepend',
      abortIf: () => isHandoffPendingOrActive(),
      onAborted: () => {
        notifyDone(false, '挿入が中断されました');
      },
      onSuccess: (alreadyPresent, insertedWithDraft) => {
        const isSlideMode = Boolean(opts.isSlideMode);
        const targetLabel = isSlideMode ? 'スライド作成プロンプトとプロジェクト概要' : 'プロジェクト要約とプロンプト';
        if (alreadyPresent) {
          showToast('aiskel ' + targetLabel + 'は既にチャット欄に入っています', false);
          notifyDone(true, '既にチャット欄に入っています');
        } else {
          showToast(
            insertedWithDraft
              ? ('aiskel 入力途中のチャットの上部に' + targetLabel + 'を挿入しました')
              : ('aiskel ' + targetLabel + 'をチャット欄に挿入しました'),
            false
          );
          notifyDone(true, '');
        }
      },
      onTimeout: () => {
        showToast('aiskel チャット入力欄が見つからず挿入できませんでした', true);
        notifyDone(false, 'チャット入力欄が見つかりませんでした');
      },
      onVerifyFailed: () => {
        showToast('aiskel プロジェクト要約とプロンプトの挿入を確認できませんでした', true);
        notifyDone(false, 'チャット欄への挿入を確認できませんでした');
      },
    });
  }

  const hasHandoffTransport = typeof handoffTransport !== 'undefined' && handoffTransport !== null;
  const MAX_AUTO_APPLY_ERROR_RETRIES = 2;
  const autoApplyErrorRetriesByThread = new Map();
  let lastAutoApplyErrorThreadKey = '';

  function getAutoApplyThreadKey() {
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.threadKey) return loc.threadKey;
    }
    return window.location.pathname || '__NEW_CHAT__';
  }

  function resetAutoApplyErrorRetries() {
    autoApplyErrorRetriesByThread.delete(getAutoApplyThreadKey());
    autoApplyErrorRetriesByThread.delete('__NEW_CHAT__');
    lastAutoApplyErrorThreadKey = '';
  }

  function reportHandoffSessionError(errorTitle, detail, errorReport, options) {
    const opts = options || {};
    const title = String(errorTitle || 'aiskel セッションエラー');
    const msg = String(detail || '処理中にエラーが発生しました');
    const report = String(errorReport || msg);
    const canPanel = typeof reportBridgeError === 'function' && (
      typeof isMonitoringActive !== 'function' || isMonitoringActive()
    );
    if (canPanel) {
      reportBridgeError(title, msg, report);
      if (opts.alsoToast && typeof showToast === 'function') {
        showToast(title + ': ' + msg, true);
      }
    } else if (typeof showToast === 'function') {
      showToast(title + ': ' + msg, true);
    }
  }

  function sendAutoApplyErrorToChat(data, detail, errorTitle, options) {
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
    const opts = options || {};
    const useServerRetryBudget = Boolean(opts.useServerRetryBudget);
    const errorReport = String(data.apply_error_report || detail || 'パッチの適用に失敗しました');
    const autoRunActive = typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled();
    if (!autoRunActive || typeof waitAndPasteText !== 'function') {
      reportHandoffSessionError(errorTitle, detail, errorReport);
      return;
    }
    const threadKey = getAutoApplyThreadKey();
    // 新規チャット送信後に/prompts/<id>へURL昇格した場合でも連続失敗回数を引き継ぐ
    if (
      threadKey !== '__NEW_CHAT__' &&
      lastAutoApplyErrorThreadKey === '__NEW_CHAT__' &&
      !autoApplyErrorRetriesByThread.has(threadKey) &&
      autoApplyErrorRetriesByThread.has('__NEW_CHAT__')
    ) {
      autoApplyErrorRetriesByThread.set(threadKey, autoApplyErrorRetriesByThread.get('__NEW_CHAT__'));
      autoApplyErrorRetriesByThread.delete('__NEW_CHAT__');
    }
    let nextRetry = 0;
    let maxRetryLimit = MAX_AUTO_APPLY_ERROR_RETRIES;
    if (useServerRetryBudget) {
      const rawRetry = opts.retryCount != null ? Number(opts.retryCount) : (data.retry_count != null ? Number(data.retry_count) : 1);
      const rawMax = opts.maxRetries != null ? Number(opts.maxRetries) : (data.max_retries != null ? Number(data.max_retries) : MAX_AUTO_APPLY_ERROR_RETRIES);
      nextRetry = Number.isFinite(rawRetry) ? rawRetry : 1;
      maxRetryLimit = Number.isFinite(rawMax) ? rawMax : MAX_AUTO_APPLY_ERROR_RETRIES;
      if (maxRetryLimit >= 0 && nextRetry > maxRetryLimit) {
        reportHandoffSessionError(errorTitle + ' (連続エラー停止)', detail, errorReport, { alsoToast: true });
        return;
      }
    } else {
      nextRetry = Number(autoApplyErrorRetriesByThread.get(threadKey) || 0) + 1;
      if (nextRetry > MAX_AUTO_APPLY_ERROR_RETRIES) {
        reportHandoffSessionError(errorTitle + ' (連続エラー停止)', detail, errorReport, { alsoToast: true });
        return;
      }
      autoApplyErrorRetriesByThread.set(threadKey, nextRetry);
      lastAutoApplyErrorThreadKey = threadKey;
    }
    const showFallbackError = (prefix) => {
      const msg = prefix ? (prefix + '\n' + detail) : detail;
      reportHandoffSessionError(errorTitle, msg, errorReport, { alsoToast: true });
    };
    const sourceUrl = window.location.href;
    const expectedUrl = opts.expectedUrl || sourceUrl;
    const initialTurnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [] };
    const startUserTurnCount = initialTurnCtx.userTurnCount || 0;
    const isThreadOrRouteInvalidForErrorPaste = () => {
      const curUrl = window.location.href;
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(curUrl)) return true;
      if (
        typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(curUrl)
      ) {
        const loc = parseThreadLocation(curUrl);
        if (!loc || !loc.isPromptRoute) return true;
      }
      if (typeof isThreadLocationCompatible === 'function') {
        return !isThreadLocationCompatible(expectedUrl, curUrl);
      }
      return curUrl !== expectedUrl;
    };
    const isBusyOrTurnAdvancedForErrorPaste = () => {
      if (typeof isInferring === 'function' && isInferring()) return true;
      if (
        (typeof pendingSubmitCtx !== 'undefined' && pendingSubmitCtx !== null) ||
        (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) ||
        (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)
      ) {
        return true;
      }
      if (typeof getTurnContext === 'function') {
        const curCtx = getTurnContext();
        if (curCtx && curCtx.userTurnCount > startUserTurnCount) return true;
      }
      return false;
    };
    if (isThreadOrRouteInvalidForErrorPaste()) return;
    if (isBusyOrTurnAdvancedForErrorPaste()) {
      showFallbackError('別の送信または推論が進行中のためエラー自動送信をスキップしました:');
      return;
    }
    const shouldAbortErrorPaste = () => (
      (typeof isMonitoringActive === 'function' && !isMonitoringActive()) ||
      isThreadOrRouteInvalidForErrorPaste() ||
      isBusyOrTurnAdvancedForErrorPaste()
    );
    showToast(errorTitle + ': ' + detail, true);
    showToast('aiskel エラー内容をチャットへ送信します (' + nextRetry + '/' + maxRetryLimit + ')', true);
    const started = waitAndPasteText({
      textToPaste: errorReport,
      priority: 'normal',
      timeoutMs: typeof SUMMARY_PROMPT_PASTE_TIMEOUT_MS === 'number' ? SUMMARY_PROMPT_PASTE_TIMEOUT_MS : 10000,
      settleMs: 120,
      requireEmptyInput: false,
      replaceExisting: false,
      exactDuplicateCheck: false,
      abortIf: shouldAbortErrorPaste,
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        if (shouldAbortErrorPaste()) return;
        if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
          showFallbackError('自動送信機能が利用できないためエラー文を貼り付けました:');
          return;
        }
        const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
        const turnCtx = typeof getTurnContext === 'function'
          ? getTurnContext()
          : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
        const dispatchCtx = {
          url: window.location.href,
          resolvedUrl: window.location.href,
          allowBackgroundDomSubmit: true,
          domPasteVerified: true,
          resetConsecutiveCounter: true,
          modelTurnRefs: turnCtx.modelTurns.slice(),
          modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
          modelContentSig: buildModelContentSignature(turnCtx),
          userTurnCountBefore: turnCtx.userTurnCount,
          commandsKey: 'APPLY_ERR::' + threadKey + '::' + nextRetry + '::' + Date.now(),
          pasteSeqBefore: pasteEventSeq,
          inputTextBefore: preSnap ? preSnap.text : '',
          chipCountBefore: preSnap ? preSnap.chipCount : 0,
          chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
          hadContentBefore: preSnap ? preSnap.hasContent : false,
          responsePasted: true,
          commandOk: true,
        };
        const syntheticResponse = {
          pasted: true,
          auto_run: typeof isAutoRunEffectiveEnabled === 'function' ? isAutoRunEffectiveEnabled() : false,
          auto_run_allowed: typeof autoRunAllowed !== 'undefined' ? Boolean(autoRunAllowed) : false,
        };
        if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
          showFallbackError('自動送信をスケジュールできませんでした:');
          return;
        }
        try {
          scheduleAutoRunAfterPaste(dispatchCtx);
        } catch (err) {
          showFallbackError('自動送信の開始中にエラーが発生しました: ' + (err && err.message ? err.message : String(err)));
        }
      },
      onAborted: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット欄へのエラー貼付が中断されました:');
      },
      onTimeout: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット入力欄が見つからずエラーを送信できませんでした:');
      },
      onVerifyFailed: () => {
        if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) return;
        showFallbackError('チャット欄へのエラー反映を確認できませんでした:');
      },
    });
    if (!started) {
      showFallbackError('チャット貼付タスクを開始できませんでした:');
    }
  }

  function formatAppliedCommandNotice(data, fallbackMessage) {
    const rawDetail = String((data && data.apply_message) || '').trim();
    if (!rawDetail) return fallbackMessage;
    if (!fallbackMessage || rawDetail === fallbackMessage) return rawDetail;
    if (data && data.stop_signal_detected) {
      return 'aiskel 欠陥なし合図を検知 -> ' + rawDetail;
    }
    if (data && data.limit_reached) {
      return 'aiskel 新規タブ上限到達 -> ' + rawDetail;
    }
    return rawDetail;
  }

  function handleTerminalAutoApplyNotice(data, appliedMessage, skippedFallback, options) {
    const opts = options || {};
    if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
    if (typeof handleConfigInferTerminalApplyResult === 'function' && handleConfigInferTerminalApplyResult(data)) {
      return;
    }
    if (typeof handleAutoSplitTerminalApplyResult === 'function' && handleAutoSplitTerminalApplyResult(data)) {
      return;
    }
    if (data.apply_attempted) {
      if (data.applied) {
        resetAutoApplyErrorRetries();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast(formatAppliedCommandNotice(data, appliedMessage), Boolean(data.apply_test_failed));
        if (data.next_task_handoff) {
          showToast(
            'aiskel 分割タスク (' + (data.task_index || '?') + '/' + (data.total_tasks || '?') + ') を新タブで開始します',
            false
          );
        } else if (data.all_tasks_completed) {
          showToast(
            'aiskel 分割タスク: 全 ' + (data.total_tasks || 0) + ' 件の実装・適用が完了しました！',
            false
          );
        } else if (data.next_task_error) {
          reportHandoffSessionError('aiskel 次タスク引き継ぎエラー', String(data.next_task_error), String(data.next_task_error), { alsoToast: true });
        }
      } else {
        const detail = data.apply_message || 'パッチの自動適用に失敗しました';
        const errorTitle = data.apply_phase === 'check'
          ? 'aiskel 置換検証エラー (aiskel check)'
          : 'aiskel 自動適用エラー (aiskel a)';
        sendAutoApplyErrorToChat(data, detail, errorTitle, { expectedUrl: opts.expectedUrl });
      }
      return;
    }
    if (data.next_task_handoff) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      const prefix = data.task_skipped ? 'aiskel タスクスキップ' : 'aiskel 変更なし完了';
      showToast(
        prefix + ' -> 分割タスク (' + (data.task_index || '?') + '/' + (data.total_tasks || '?') + ') を新タブで開始します',
        false
      );
      return;
    }
    if (data.all_tasks_completed) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast(
        'aiskel 分割タスク: 全 ' + (data.total_tasks || 0) + ' 件が完了しました！',
        false
      );
      return;
    }
    if (data.next_task_error) {
      reportHandoffSessionError('aiskel 次タスク引き継ぎエラー', String(data.next_task_error), String(data.next_task_error), { alsoToast: true });
      return;
    }
    skippedFallback();
  }

  function handleNoPatchTaskResult(data, options) {
    const opts = options || {};
    if (!data || data.duplicate_skipped) return;
    if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
    if (data.should_retry) {
      const retryTitle = data.discovery_mode
        ? 'aiskel 探索出力不備（<task>/<dirs> 再出力要求）'
        : 'aiskel パッチ未出力（再出力要求）';
      const retryFallback = data.discovery_mode
        ? '有効な <task> / <dirs> が出力されませんでした'
        : 'コードブロック・パッチが出力されませんでした';
      const retryDetail = String(data.message || retryFallback);
      const retryReport = data.apply_error_report || data.retry_prompt || retryDetail;
      const retryPayload = data.apply_error_report ? data : Object.assign({}, data, { apply_error_report: retryReport });
      sendAutoApplyErrorToChat(
        retryPayload,
        retryDetail,
        retryTitle,
        {
          useServerRetryBudget: true,
          retryCount: data.retry_count,
          maxRetries: data.max_retries,
          expectedUrl: opts.expectedUrl,
        }
      );
      return;
    }
    if (data.continue_auto_organize || data.action === 'organize_task_completed') {
      const fallbackMsg = data.message || '変更不要のため1件完了として次へ進みます';
      handleTerminalAutoApplyNotice(
        data,
        fallbackMsg,
        () => {
          resetAutoApplyErrorRetries();
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast(fallbackMsg, false);
        },
        { expectedUrl: opts.expectedUrl }
      );
      return;
    }
    if (data.next_task_handoff || data.all_tasks_completed || data.next_task_error) {
      handleTerminalAutoApplyNotice(data, data.message || 'タスクを進行しました', () => {}, { expectedUrl: opts.expectedUrl });
      return;
    }
    if (data.discovery_stopped || data.action === 'discovery_stopped') {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast('aiskel 終了合図を検知したため1度目探索を完了しました', false);
      return;
    }
    if (data.action === 'no_op' && data.stop_signal_detected) {
      resetAutoApplyErrorRetries();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      showToast('aiskel 完了合図を検知しました（適用対象の置換コードがないためスキップしました）', false);
      return;
    }
    if (data.exhausted) {
      if (typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
        if (typeof clearAutoSplitState === 'function') clearAutoSplitState();
        if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
      }
      if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
        if (typeof clearConfigInferState === 'function') clearConfigInferState();
        if (typeof syncConfigInferUiState === 'function') syncConfigInferUiState();
      }
      const stopTitle = data.discovery_mode
        ? 'aiskel 探索出力未検知停止'
        : 'aiskel パッチ未出力停止';
      const defaultMsg = data.discovery_mode
        ? '1度目探索の <task>/<dirs> 未出力が連続したため停止しました'
        : 'コードブロック・パッチ未出力が連続したため停止しました';
      const msg = String(data.message || defaultMsg);
      reportHandoffSessionError(stopTitle, msg, msg);
      return;
    }
    if (data.action === 'no_op' && data.has_apply_command_mention) {
      showToast('aiskel a が検出されましたが適用可能なパッチが見つかりませんでした', false);
      return;
    }
  }

  function notifySessionDispatchError(title, message, detail) {
    if (typeof reportHandoffSessionError === 'function') {
      reportHandoffSessionError(title, message, detail || message, { alsoToast: true });
      return;
    }
    if (typeof showToast === 'function') {
      showToast(title + ': ' + message, true);
    }
    if (typeof reportBridgeError === 'function') {
      reportBridgeError(title, message, detail || message);
    }
  }

  function normalizeDispatchSite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferDispatchSiteFromUrl(urlStr) {
    if (typeof urlStr !== 'string') return '';
    const trimmed = urlStr.trim();
    if (!trimmed) return '';
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' && u.hostname === 'gemini.google.com') return 'gemini';
      if (u.protocol === 'https:' && u.hostname === 'aistudio.google.com') return 'aistudio';
    } catch (_e) {
      if (/^https:\/\/gemini\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'gemini';
      if (/^https:\/\/aistudio\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'aistudio';
    }
    return '';
  }

  function isDefaultAiStudioNewChatUrlForDispatch(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'aistudio.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/prompts/new_chat';
    } catch (_e) {
      return /^https:\/\/aistudio\.google\.com(?:\/(?:prompts\/new_chat)?)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function isBareGeminiAppUrlForDispatch(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'gemini.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/app';
    } catch (_e) {
      return /^https:\/\/gemini\.google\.com(?:\/app)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function buildDispatchSameSiteNewChatUrl(sourceUrl, siteHint) {
    const urlSite = inferDispatchSiteFromUrl(sourceUrl);
    const site = normalizeDispatchSite(siteHint) || urlSite;
    if (!site) return '';
    if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
      const built = buildSameAccountNewChatUrl(sourceUrl);
      if (inferDispatchSiteFromUrl(built) === site) {
        return built;
      }
    }
    const basePath = site === 'gemini' ? '/app' : '/prompts/new_chat';
    const origin = site === 'gemini' ? 'https://gemini.google.com' : 'https://aistudio.google.com';
    if (urlSite === site) {
      try {
        const u = new URL(sourceUrl);
        const match = (u.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
        const target = new URL(origin + (match ? match[1] : '') + basePath);
        const authuser = u.searchParams.get('authuser');
        if (authuser) {
          target.searchParams.set('authuser', authuser);
        } else if (!match && typeof detectLoggedInAccountEmail === 'function') {
          const email = detectLoggedInAccountEmail();
          if (email) {
            target.searchParams.set('authuser', email);
          }
        }
        return target.toString();
      } catch (_e) {}
    }
    return origin + basePath;
  }

  function buildDispatchSiteMetadata(sourceUrl, fallbackUrl, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const candidates = [sourceUrl, fallbackUrl, opts.sourceUrl, opts.source_url, opts.tabUrl, opts.tab_url, currentUrl]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const effectiveUrl = candidates.find((v) => inferDispatchSiteFromUrl(v)) || candidates[0] || '';
    const explicitSite = normalizeDispatchSite(opts.sourceSite || opts.source_site);
    const rawNewChatUrl = typeof (opts.newChatUrl || opts.new_chat_url) === 'string'
      ? String(opts.newChatUrl || opts.new_chat_url).trim()
      : '';
    const sourceSite = inferDispatchSiteFromUrl(effectiveUrl) || hostSite || explicitSite || inferDispatchSiteFromUrl(rawNewChatUrl);
    const siteUrlHint = candidates.find((v) => inferDispatchSiteFromUrl(v) === sourceSite) || effectiveUrl;
    let newChatUrl = '';
    if (sourceSite) {
      const isBareSameSite = (
        (sourceSite === 'gemini' && isBareGeminiAppUrlForDispatch(rawNewChatUrl)) ||
        (sourceSite === 'aistudio' && isDefaultAiStudioNewChatUrlForDispatch(rawNewChatUrl))
      );
      if (rawNewChatUrl && inferDispatchSiteFromUrl(rawNewChatUrl) === sourceSite && !(isBareSameSite && siteUrlHint)) {
        newChatUrl = rawNewChatUrl;
      } else {
        newChatUrl = typeof buildSameAccountNewChatUrl === 'function' && siteUrlHint && inferDispatchSiteFromUrl(siteUrlHint) === sourceSite
          ? buildSameAccountNewChatUrl(siteUrlHint)
          : '';
        // buildSameAccountNewChatUrl未定義やサイト不一致URL返却時も現在サイトとアカウント情報を維持
        if (!newChatUrl || inferDispatchSiteFromUrl(newChatUrl) !== sourceSite) {
          newChatUrl = buildDispatchSameSiteNewChatUrl(siteUrlHint, sourceSite);
        }
      }
    } else if (rawNewChatUrl) {
      newChatUrl = rawNewChatUrl;
    }
    return {
      source_site: sourceSite || undefined,
      source_url: effectiveUrl || undefined,
      tab_url: effectiveUrl || undefined,
      new_chat_url: newChatUrl || undefined,
    };
  }

  function createDispatchThreadSnapshot(ctx) {
    const sourceUrl = window.location.href;
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    return {
      url: sourceUrl,
      resolvedUrl: sourceUrl,
      sourceSite: inferDispatchSiteFromUrl(sourceUrl) || hostSite,
      modelTurnRefs: Array.isArray(ctx && ctx.modelTurns) ? ctx.modelTurns.slice() : [],
      modelTurnSigs: (Array.isArray(ctx && ctx.modelTurns) && typeof buildModelTurnsContentSignature === 'function')
        ? ctx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn]))
        : [],
      modelContentSig: (ctx && typeof buildModelContentSignature === 'function') ? buildModelContentSignature(ctx) : '',
      userTurnCountBefore: ctx && typeof ctx.userTurnCount === 'number' ? ctx.userTurnCount : 0,
    };
  }

  function checkDispatchCallbackAborted(dispatchTurnSnapshot, actionName, forceReverify) {
    const notifyAbortToast = (msg) => {
      if (forceReverify && typeof showToast === 'function') {
        showToast('aiskel 再検証: ' + msg, true);
      }
    };
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      const msg = 'タブの監視が停止しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'monitoring_inactive', action: actionName, message: msg };
    }
    const callbackUrl = window.location.href;
    const callbackInvalidRoute = (
      (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(callbackUrl)) ||
      (typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(callbackUrl) &&
        (() => {
          const loc = parseThreadLocation(callbackUrl);
          return !loc || !loc.isPromptRoute;
        })())
    );
    const refUrl = dispatchTurnSnapshot.resolvedUrl || dispatchTurnSnapshot.url;
    const callbackThreadCompatible = typeof isThreadLocationCompatible === 'function'
      ? isThreadLocationCompatible(refUrl, callbackUrl)
      : callbackUrl === refUrl;
    if (callbackInvalidRoute || !callbackThreadCompatible) {
      const msg = '画面またはスレッドが切り替わったため処理を中断しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'thread_changed', action: actionName, message: msg };
    }
    const inferringNow = typeof isInferring === 'function' && isInferring();
    const resubmitWindowMs = typeof RESUBMIT_WINDOW_MS === 'number' ? RESUBMIT_WINDOW_MS : 2500;
    const hasRecentResubmit = typeof resubmitRequestedAt === 'number' && resubmitRequestedAt > 0 && (Date.now() - resubmitRequestedAt) <= resubmitWindowMs;
    const manualFlowActive = Boolean(
      hasRecentResubmit ||
      (typeof pendingSubmitCtx !== 'undefined' && pendingSubmitCtx !== null) ||
      (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) ||
      (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
      (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
      (typeof osTriggerRunInFlight !== 'undefined' && osTriggerRunInFlight) ||
      (typeof autoRunTimer !== 'undefined' && autoRunTimer !== null) ||
      (typeof autoRunVerifyTimer !== 'undefined' && autoRunVerifyTimer !== null) ||
      (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive())
    );
    if (inferringNow || manualFlowActive) {
      const msg = '新しい送信または推論が開始されたため処理を中断しました';
      notifyAbortToast(msg);
      return {
        ok: false,
        status: 'aborted',
        reason: inferringNow ? 'inferring' : 'operation_in_flight',
        action: actionName,
        message: msg,
      };
    }
    const callbackThreadIntact = typeof isAutoRunThreadIntact === 'function'
      ? isAutoRunThreadIntact(dispatchTurnSnapshot)
      : true;
    if (!callbackThreadIntact) {
      const msg = '画面またはスレッドが切り替わったため処理を中断しました';
      notifyAbortToast(msg);
      return { ok: false, status: 'aborted', reason: 'thread_changed', action: actionName, message: msg };
    }
    return null;
  }

  function triggerNoPatchTask(ctx, finishedRunSeq, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    if (!hasHandoffTransport || typeof handoffTransport.reportNoPatchTask !== 'function') {
      if (onDone) onDone({ ok: false, status: 'error', reason: 'no_handoff_transport', action: 'no_patch', message: '未出力通知機能が利用できません' });
      return;
    }
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      if (onDone) onDone({ ok: false, status: 'aborted', reason: 'monitoring_inactive', action: 'no_patch', message: 'タブの監視が停止しています' });
      return;
    }
    const responseText = extractFullResponseText(ctx.modelTurns);
    const hasCodeBlocks = typeof opts.hasCodeBlock === 'boolean'
      ? opts.hasCodeBlock
      : (typeof hasCodeBlockInTurns === 'function' && hasCodeBlockInTurns(ctx.modelTurns));
    const hasApplyCommandMention = typeof opts.hasApplyCommandMention === 'boolean'
      ? opts.hasApplyCommandMention
      : (typeof hasApplyCommandInTurns === 'function' && hasApplyCommandInTurns(ctx.modelTurns));
    const isDiscoveryCtx = Boolean(opts.discoveryContext);
    const isStopHandoff = Boolean(opts.stopHandoff);
    const baseTurnId = typeof buildBaseTurnIdentifier === 'function'
      ? buildBaseTurnIdentifier(ctx)
      : buildTurnIdentifier(ctx, finishedRunSeq);
    const epoch = typeof manualActionEpoch === 'number' ? manualActionEpoch : 0;
    // runSeq変動による同一応答の再通知を防ぐため基本ターンID・本文ハッシュ・手動操作エポックで識別
    const stableTurnId = baseTurnId + ':c' + hashText(responseText || '') + ':m' + epoch;
    const dedupKey = stableTurnId + '::NO_PATCH';
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      if (onDone) {
        onDone({
          ok: false,
          status: 'skipped',
          reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
          action: 'no_patch',
          message: inFlightKeys.has(dedupKey) ? '同じ応答の通知を送信中です' : 'この応答は既に検証済みです',
        });
      }
      return;
    }
    const dispatchTurnSnapshot = createDispatchThreadSnapshot(ctx);
    const expectedUrl = opts.expectedUrl || dispatchTurnSnapshot.url;
    const dispatchSiteMeta = buildDispatchSiteMetadata(dispatchTurnSnapshot.url, expectedUrl, opts);
    const activeOrganize = typeof getActiveAutoSplitStateForCurrentProject === 'function'
      ? getActiveAutoSplitStateForCurrentProject()
      : null;
    const isOrganizeActive = Boolean(activeOrganize && activeOrganize.mode === 'organize');
    const activeConfigInfer = typeof getActiveConfigInferStateForCurrentProject === 'function'
      ? getActiveConfigInferStateForCurrentProject()
      : null;
    const isConfigInferActive = Boolean(activeConfigInfer && activeConfigInfer.active);
    inFlightKeys.add(dedupKey);
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'no_patch_task',
          label: isDiscoveryCtx ? '探索出力を検証中' : 'タスク状態を更新中',
          detail: 'ローカルブリッジへ結果を送信しています',
        })
      : 0;
    try {
      handoffTransport.reportNoPatchTask(
        {
          turn_id: stableTurnId,
          response_text: responseText || '',
          has_code_blocks: hasCodeBlocks,
          has_apply_command_mention: hasApplyCommandMention,
          no_code_block: !hasCodeBlocks,
          source_site: dispatchSiteMeta.source_site,
          source_url: dispatchSiteMeta.source_url,
          tab_url: dispatchSiteMeta.tab_url,
          new_chat_url: dispatchSiteMeta.new_chat_url,
          stop_handoff: isStopHandoff,
          discovery_mode: isDiscoveryCtx,
          organize_mode: isOrganizeActive,
          allow_rename: isOrganizeActive ? Boolean(activeOrganize.allowRename) : undefined,
          config_infer_mode: isConfigInferActive,
          config_infer_target: isConfigInferActive ? String(activeConfigInfer.targetFile || 'ai_meta/config.json') : undefined,
        },
        (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          inFlightKeys.delete(dedupKey);
          try {
            const abortedRes = checkDispatchCallbackAborted(dispatchTurnSnapshot, 'no_patch', forceReverify);
            if (abortedRes) {
              if (onDone) onDone(abortedRes);
              return;
            }
            const data = (res && res.data) || {};
            if (res && res.connected && data.ok) {
              markExecuted(dedupKey);
              if (data.duplicate_skipped) {
                const dupMsg = String(data.message || 'この応答は既に検証済みです');
                if (forceReverify) {
                  showToast('aiskel 再検証: ' + dupMsg, false);
                }
                if (onDone) {
                  onDone({
                    ok: false,
                    status: 'skipped',
                    reason: 'duplicate_skipped',
                    action: 'no_patch',
                    data,
                    message: dupMsg,
                  });
                }
                return;
              }
              handleNoPatchTaskResult(data, { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              const isSilentNoOp = (
                data.action === 'no_op' &&
                !data.stop_signal_detected &&
                !data.has_apply_command_mention &&
                !data.next_task_handoff &&
                !data.all_tasks_completed &&
                !data.next_task_error &&
                !data.should_retry &&
                !data.discovery_stopped &&
                !data.exhausted
              );
              if (forceReverify && isSilentNoOp) {
                showToast('aiskel 再検証: 適用可能なパッチやコマンドは見つかりませんでした', false);
              }
              if (onDone) {
                const isExhausted = Boolean(data.exhausted && !data.next_task_handoff && !data.all_tasks_completed);
                const hasNextErr = Boolean(data.next_task_error || data.action === 'error');
                onDone({
                  ok: !isSilentNoOp && !isExhausted && !hasNextErr,
                  status: isSilentNoOp ? 'not_found' : ((isExhausted || hasNextErr) ? 'error' : 'dispatched'),
                  reason: isSilentNoOp ? 'no_actionable_target' : (isExhausted ? 'exhausted' : (hasNextErr ? 'next_task_error' : '')),
                  action: 'no_patch',
                  data,
                  message: String(data.next_task_error || data.message || (isSilentNoOp ? '適用可能なパッチやコマンドは見つかりませんでした' : '応答の検証を完了しました')),
                });
              }
              return;
            }
            if (res && res.status === 409) {
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              const msg = data.message || 'タブがVSCodeと紐づけられていません';
              notifySessionDispatchError('aiskel スキップ', msg, msg);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'not_bound', httpStatus: 409, action: 'no_patch', data, message: msg });
              return;
            }
            if (!res || !res.reachable) {
              const unreachableMsg = 'ローカルブリッジに接続できません';
              notifySessionDispatchError('aiskel パッチ未出力通知エラー', unreachableMsg, unreachableMsg);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'unreachable', action: 'no_patch', message: unreachableMsg });
              return;
            }
            const errMsg = data.message || res.error || ('HTTP ' + (res.status || '?'));
            notifySessionDispatchError('aiskel パッチ未出力通知エラー', String(errMsg), String(errMsg));
            if (onDone) onDone({ ok: false, status: 'error', reason: 'http_error', httpStatus: res.status || 0, action: 'no_patch', data, message: String(errMsg) });
          } catch (err) {
            const errText = err && err.message ? err.message : String(err || '内部エラー');
            notifySessionDispatchError('aiskel パッチ未出力通知例外', errText, errText);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'exception', action: 'no_patch', message: errText });
          }
        }
      );
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      inFlightKeys.delete(dedupKey);
      const errText = err && err.message ? err.message : String(err || '送信開始エラー');
      notifySessionDispatchError('aiskel パッチ未出力通知開始エラー', errText, errText);
      if (onDone) onDone({ ok: false, status: 'error', reason: 'dispatch_exception', action: 'no_patch', message: errText });
    }
  }

  function triggerPatchHandoff(ctx, finishedRunSeq, stopRequested, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    const isDiscoveryMode = Boolean(opts.discovery);
    const actionName = isDiscoveryMode ? 'discovery_handoff' : 'patch_handoff';
    if (!hasHandoffTransport || typeof handoffTransport.createHandoff !== 'function') {
      if (onDone) onDone({ ok: false, status: 'error', reason: 'no_handoff_transport', action: actionName, message: '引き継ぎ機能が利用できません' });
      return;
    }
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      if (onDone) onDone({ ok: false, status: 'aborted', reason: 'monitoring_inactive', action: actionName, message: 'タブの監視が停止しています' });
      return;
    }
    const responseText = extractFullResponseText(ctx.modelTurns);
    if (!responseText) {
      if (onDone) onDone({ ok: false, status: 'not_found', reason: 'empty_response', action: actionName, message: '応答テキストを取得できませんでした' });
      return;
    }
    const isStopRequested = !isDiscoveryMode && (Boolean(stopRequested) || (
      typeof hasHandoffStopSignalInTurns === 'function' && hasHandoffStopSignalInTurns(ctx.modelTurns)
    ));
    const baseTurnId = buildTurnIdentifier(ctx, finishedRunSeq);
    const epoch = typeof manualActionEpoch === 'number' ? manualActionEpoch : 0;
    // 手動復旧・再実行エポック更新時は古いturn_id重複を回避し通常時は既存形式を維持
    const turnId = epoch > 0 ? (baseTurnId + ':m' + epoch) : baseTurnId;
    const dedupKey = turnId + (isDiscoveryMode ? '::DISCOVERY::' : '::PATCH::') + hashText(responseText);
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      if (onDone) {
        onDone({
          ok: false,
          status: 'skipped',
          reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
          action: actionName,
          message: inFlightKeys.has(dedupKey) ? '引き継ぎ処理を送信中です' : 'この応答は既に実行済みです',
        });
      }
      return;
    }
    const dispatchTurnSnapshot = createDispatchThreadSnapshot(ctx);
    const expectedUrl = opts.expectedUrl || dispatchTurnSnapshot.url;
    const dispatchSiteMeta = buildDispatchSiteMetadata(dispatchTurnSnapshot.url, expectedUrl, opts);
    const activeOrganize = typeof getActiveAutoSplitStateForCurrentProject === 'function'
      ? getActiveAutoSplitStateForCurrentProject()
      : null;
    const isOrganizeActive = Boolean(activeOrganize && activeOrganize.mode === 'organize');
    const activeConfigInfer = typeof getActiveConfigInferStateForCurrentProject === 'function'
      ? getActiveConfigInferStateForCurrentProject()
      : null;
    const isConfigInferActive = Boolean(activeConfigInfer && activeConfigInfer.active);
    const hasPatchForIntent = !isDiscoveryMode && (
      typeof opts.hasPatchBlock === 'boolean'
        ? opts.hasPatchBlock
        : (typeof hasPatchBlockInTurns === 'function' && hasPatchBlockInTurns(ctx.modelTurns))
    );
    const intentStatusLabel = isOrganizeActive
      ? '階層整理パッチ適用中'
      : (isConfigInferActive
        ? '設定推論パッチ適用中'
        : (isStopRequested ? 'パッチ適用中' : 'パッチ検証・適用中'));
    let executionIntentSummary = null;
    let bridgeIntentSummary = null;
    if (hasPatchForIntent && typeof extractExecutionIntentSummary === 'function' && typeof toBridgeIntentSummaryPayload === 'function') {
      executionIntentSummary = extractExecutionIntentSummary(ctx, responseText, {
        statusLabel: intentStatusLabel,
      });
      bridgeIntentSummary = toBridgeIntentSummaryPayload(executionIntentSummary, {
        hasPatchBlock: true,
        statusLabel: intentStatusLabel,
      });
      if (bridgeIntentSummary && typeof presentAiExecutionIntent === 'function') {
        presentAiExecutionIntent(executionIntentSummary, {
          hasPatchBlock: true,
          statusLabel: intentStatusLabel,
        });
      }
    }
    const syncHandoffIntentStatus = (label) => {
      if (label && executionIntentSummary && bridgeIntentSummary && typeof updateAiExecutionIntentStatus === 'function') {
        updateAiExecutionIntentStatus(executionIntentSummary, label, { open: false });
      }
    };
    inFlightKeys.add(dedupKey);
    const trackLabel = isDiscoveryMode
      ? 'aiskel -g スコープ探索中'
      : (isOrganizeActive
        ? 'aiskel a 実行中 (階層整理)'
        : (isConfigInferActive
          ? 'aiskel a 実行中 (設定推論)'
          : (isStopRequested ? 'aiskel a 実行中' : 'aiskel a --check / 引き継ぎ中')));
    const trackDetail = isDiscoveryMode
      ? '対象ファイルと依存バンドルを生成しています'
      : (isStopRequested
        ? 'パッチの事前検証・適用・テストを実行しています'
        : 'パッチ検証・適用および引き継ぎを実行しています');
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: isDiscoveryMode ? 'discovery_handoff' : 'patch_handoff',
          label: trackLabel,
          detail: trackDetail,
        })
      : 0;
    const handoffPayload = {
      turn_id: turnId,
      response_text: responseText,
      source_site: dispatchSiteMeta.source_site,
      source_url: dispatchSiteMeta.source_url,
      tab_url: dispatchSiteMeta.tab_url,
      new_chat_url: dispatchSiteMeta.new_chat_url,
      stop_handoff: isStopRequested,
      force: forceReverify,
      discovery_mode: isDiscoveryMode,
      user_prompt_text: isDiscoveryMode ? String(opts.userPromptText || '') : undefined,
      organize_mode: isOrganizeActive,
      allow_rename: isOrganizeActive ? Boolean(activeOrganize.allowRename) : undefined,
      config_infer_mode: isConfigInferActive,
      config_infer_target: isConfigInferActive ? String(activeConfigInfer.targetFile || 'ai_meta/config.json') : undefined,
    };
    if (bridgeIntentSummary) {
      handoffPayload.intent_summary = bridgeIntentSummary;
    }
    try {
      handoffTransport.createHandoff(
        handoffPayload,
        (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          inFlightKeys.delete(dedupKey);
          try {
            const abortedRes = checkDispatchCallbackAborted(dispatchTurnSnapshot, actionName, forceReverify);
            if (abortedRes) {
              syncHandoffIntentStatus('処理中断');
              if (onDone) onDone(abortedRes);
              return;
            }
            const data = (res && res.data) || {};
            if (res && res.connected && data.ok) {
              markExecuted(dedupKey);
              if (data.duplicate_skipped) {
                syncHandoffIntentStatus('処理済み');
                const dupMsg = String(data.message || 'この応答は既に処理済みです');
                if (forceReverify) {
                  showToast('aiskel 再検証: ' + dupMsg, false);
                }
                if (onDone) {
                  onDone({
                    ok: false,
                    status: 'skipped',
                    reason: 'duplicate_skipped',
                    action: actionName,
                    data,
                    message: dupMsg,
                  });
                }
                return;
              }
              if (data.discovery_error) {
                const errDetail = String(data.apply_message || data.message || '指定ディレクトリ・ファイルが見つかりませんでした');
                sendAutoApplyErrorToChat(data, errDetail, 'aiskel 探索パス解決エラー', { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              } else if (data.discovery_stopped) {
                resetAutoApplyErrorRetries();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                showToast(String(data.message || 'aiskel 終了合図を検知したため1度目探索を完了しました'), false);
              } else if (data.discovery_handoff && !data.skipped) {
                resetAutoApplyErrorRetries();
                if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                const totalTasks = Number(data.total_tasks || 1);
                if (totalTasks > 1) {
                  showToast(
                    'aiskel 1度目探索完了 (' + totalTasks + ' タスクに分割) -> タスク 1/' + totalTasks + ' を新タブで開始します',
                    false
                  );
                } else {
                  showToast(
                    'aiskel スコープ限定バンドル (対象 ' + Number(data.scoped_primary_count || 0) +
                    ' + 依存 ' + Number(data.scoped_dependency_count || 0) + '件) を新タブへ引き継ぎます',
                    false
                  );
                }
              } else if (
                data.apply_attempted ||
                data.stop_signal_detected ||
                data.limit_reached ||
                data.next_task_handoff ||
                data.all_tasks_completed ||
                data.next_task_error
              ) {
                const appliedMessage = data.stop_signal_detected
                  ? 'aiskel 欠陥なし合図を検知 -> 最後に検知した置換コードを aiskel a で適用しました'
                  : (data.limit_reached
                    ? 'aiskel 新規タブ上限到達 -> 最後に検知した置換コードを aiskel a で適用しました'
                    : 'aiskel a でパッチを適用しました');
                handleTerminalAutoApplyNotice(data, appliedMessage, () => {
                  if (data.stop_signal_detected) {
                    if (typeof clearErrorPanel === 'function') clearErrorPanel();
                    showToast('aiskel 欠陥なし合図を検知したため新規タブは作成しませんでした', false);
                  }
                }, { expectedUrl: dispatchTurnSnapshot.resolvedUrl || expectedUrl });
              } else if (!data.skipped) {
                resetAutoApplyErrorRetries();
                if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
                if (typeof clearErrorPanel === 'function') clearErrorPanel();
                const remainNote = typeof data.remaining_auto_tabs === 'number'
                  ? (' (新規タブ残り回数: ' + data.remaining_auto_tabs + ')')
                  : '';
                if (data.check_attempted && !data.check_passed) {
                  showToast(
                    'aiskel a --check エラー検出 -> エラー結果を含めて新規タブへ引き継ぎます' + remainNote,
                    true
                  );
                } else {
                  showToast('aiskel パッチを検知 -> 新規タブへ要約とともに引き継ぎます' + remainNote, false);
                }
              }
              const applyFailed = Boolean((data.apply_attempted && !data.applied) || data.next_task_error);
              const skippedOther = Boolean(data.skipped && !data.apply_attempted && !data.stop_signal_detected && !data.limit_reached && !data.next_task_handoff && !data.all_tasks_completed && !data.next_task_error && !data.discovery_stopped);
              if (applyFailed) {
                syncHandoffIntentStatus('パッチ適用エラー');
              } else if (data.apply_attempted && data.applied) {
                syncHandoffIntentStatus(data.test_failed ? 'パッチ適用完了（テスト失敗）' : 'パッチ適用完了');
              } else if (data.check_attempted && !data.check_passed) {
                syncHandoffIntentStatus('事前検証エラー（修正引き継ぎ）');
              } else if (skippedOther || data.skipped) {
                syncHandoffIntentStatus('スキップ');
              } else {
                syncHandoffIntentStatus('引き継ぎ中');
              }
              if (forceReverify && skippedOther) {
                showToast('aiskel 再検証: ' + String(data.apply_message || data.message || '引き継ぎ対象をスキップしました'), false);
              }
              if (onDone) {
                onDone({
                  ok: !applyFailed && !skippedOther,
                  status: applyFailed ? 'error' : (skippedOther ? 'skipped' : 'dispatched'),
                  reason: applyFailed ? (data.next_task_error ? 'next_task_error' : 'apply_failed') : (skippedOther ? 'skipped' : ''),
                  action: actionName,
                  data,
                  message: String(data.apply_message || data.message || '応答の検証を完了しました'),
                });
              }
              return;
            }
            if (res && res.status === 409) {
              syncHandoffIntentStatus('未紐づけのためスキップ');
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              const msg = data.message || 'タブがVSCodeと紐づけられていません';
              showToast('aiskel スキップ: ' + msg, true);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'not_bound', httpStatus: 409, action: actionName, data, message: msg });
              return;
            }
            syncHandoffIntentStatus('実行エラー');
            if (!res || !res.reachable) {
              showToast('aiskel 新規タブ引き継ぎエラー: ローカルブリッジに接続できません', true);
              if (onDone) onDone({ ok: false, status: 'error', reason: 'unreachable', action: actionName, message: 'ローカルブリッジに接続できません' });
              return;
            }
            const errMsg = data.message || res.error || ('HTTP ' + (res.status || '?'));
            showToast('aiskel 新規タブ引き継ぎエラー: ' + errMsg, true);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'http_error', httpStatus: res.status || 0, action: actionName, data, message: String(errMsg) });
          } catch (err) {
            syncHandoffIntentStatus('実行エラー');
            const errText = err && err.message ? err.message : String(err || '内部エラー');
            notifySessionDispatchError('aiskel 引き継ぎ処理例外', errText, errText);
            if (onDone) onDone({ ok: false, status: 'error', reason: 'exception', action: actionName, message: errText });
          }
        }
      );
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      inFlightKeys.delete(dedupKey);
      syncHandoffIntentStatus('実行エラー');
      const errText = err && err.message ? err.message : String(err || '送信開始エラー');
      notifySessionDispatchError('aiskel 引き継ぎ開始エラー', errText, errText);
      if (onDone) onDone({ ok: false, status: 'error', reason: 'dispatch_exception', action: actionName, message: errText });
    }
  }

  const HANDOFF_CLAIM_RETRY_MS = 400;
  const HANDOFF_MAX_CLAIM_RETRIES = 12;
  const EXT_PENDING_HANDOFF_STORAGE_KEY = 'aiskel_ext_pending_handoff_id';
  let handoffClaimInFlight = false;
  let handoffClaimWatchTimer = null;

  function savePendingHandoffIdFallback(handoffId) {
    const clean = String(handoffId || '').trim();
    if (!clean) return;
    try {
      window.sessionStorage.setItem(EXT_PENDING_HANDOFF_STORAGE_KEY, clean);
    } catch (_e) {}
  }

  function readPendingHandoffIdFallback() {
    if (typeof readExtensionHandoffIdFromHash === 'function') {
      const fromHash = readExtensionHandoffIdFromHash();
      if (fromHash) {
        savePendingHandoffIdFallback(fromHash);
        return fromHash;
      }
    }
    try {
      return String(window.sessionStorage.getItem(EXT_PENDING_HANDOFF_STORAGE_KEY) || '').trim();
    } catch (_e) {
      return '';
    }
  }

  function clearPendingHandoffIdFallback() {
    try {
      window.sessionStorage.removeItem(EXT_PENDING_HANDOFF_STORAGE_KEY);
    } catch (_e) {}
  }

  function ensureHandoffClaimWatcher() {
    if (handoffClaimWatchTimer !== null) return;
    let ticks = 0;
    handoffClaimWatchTimer = window.setInterval(() => {
      ticks += 1;
      if (ticks > 30) {
        window.clearInterval(handoffClaimWatchTimer);
        handoffClaimWatchTimer = null;
        return;
      }
      if (typeof activePasteTask !== 'undefined' && activePasteTask && activePasteTask.priority === 'handoff') {
        return;
      }
      if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
        return;
      }
      const hasMarker = Boolean(readPendingHandoffIdFallback()) || (
        typeof hasActiveHandoffUrlMarker === 'function' && hasActiveHandoffUrlMarker()
      );
      if (hasMarker || (typeof isCurrentTabBoundToApp === 'function' && isCurrentTabBoundToApp())) {
        runPendingHandoffPasteOnLoad(0);
      }
    }, 500);
  }

  function scheduleHandoffAutoRun(handoffId, pasteMeta) {
    if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
      return false;
    }
    const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
    const turnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isNewChatHandoff: true,
      requireAuthReadiness: true,
      handoffId: String(handoffId || ''),
      allowBackgroundDomSubmit: true,
      domPasteVerified: true,
      modelTurnRefs: turnCtx.modelTurns.slice(),
      modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(turnCtx),
      userTurnCountBefore: turnCtx.userTurnCount,
      commandsKey: 'HANDOFF::' + String(handoffId || ''),
      pasteSeqBefore: pasteEventSeq,
      inputTextBefore: preSnap ? preSnap.text : '',
      chipCountBefore: preSnap ? preSnap.chipCount : 0,
      chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
      hadContentBefore: preSnap ? preSnap.hasContent : false,
      responsePasted: true,
      commandOk: true,
    };
    const syntheticResponse = {
      pasted: true,
      auto_run: isAutoRunEffectiveEnabled(),
      auto_run_allowed: autoRunAllowed,
    };
    if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
      return false;
    }
    scheduleAutoRunAfterPaste(dispatchCtx);
    return true;
  }

  function waitAndPasteHandoff(handoffId, textToPaste, remainingAutoTabs, handoffKind, targetFile, options) {
    handoffSessionActive = true;
    const opts = options || {};
    const sourceCommandNotice = String(opts.sourceCommandNotice || '').trim();
    const sourceCommandIsError = Boolean(opts.sourceCommandIsError);
    const handoffSettleMs = Math.max(
      HANDOFF_HYDRATION_SETTLE_MS,
      typeof HANDOFF_AUTH_READY_SETTLE_MS === 'number' ? HANDOFF_AUTH_READY_SETTLE_MS : HANDOFF_HYDRATION_SETTLE_MS
    );
    waitAndPasteText({
      textToPaste,
      priority: 'handoff',
      timeoutMs: HANDOFF_PASTE_TIMEOUT_MS,
      settleMs: handoffSettleMs,
      requireAuthReady: true,
      requireEmptyInput: false,
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        handoffSessionActive = false;
        if (typeof clearActiveSummaryPromptPatternForThread === 'function') {
          clearActiveSummaryPromptPatternForThread();
        }
        clearPendingHandoffIdFallback();
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        handoffTransport.ackHandoff(handoffId, () => {});
        if (sourceCommandNotice) {
          showToast(sourceCommandNotice, sourceCommandIsError);
        }
        const remainNote = typeof remainingAutoTabs === 'number'
          ? '（新規タブ自動作成の残り回数: ' + remainingAutoTabs + '）'
          : '';
        const toastTitle = handoffKind === 'discovery'
          ? 'aiskel スコープ限定バンドル (' + (targetFile || '') + ') と整理済みリクエストを貼り付け、VSCodeと紐づけました'
          : (handoffKind === 'file_split'
            ? 'aiskel 自動分割対象 (' + (targetFile || '') + ') の指示・要約を貼り付け、VSCodeと紐づけました'
            : (handoffKind === 'dir_organize'
              ? 'aiskel 階層整理対象 (' + (targetFile || '') + ') の指示・要約を貼り付け、VSCodeと紐づけました'
              : (handoffKind === 'config_infer'
                ? 'aiskel 設定推論 (' + (targetFile || 'ai_meta/config.json') + ') の指示・要約・設定を貼り付け、VSCodeと紐づけました'
                : 'aiskel レビュー指示・応答・要約を貼り付け、VSCodeと紐づけました')));
        showToast(toastTitle + remainNote, false);
        scheduleHandoffAutoRun(handoffId, pasteMeta);
      },
      onAborted: () => {
        handoffSessionActive = false;
      },
      onTimeout: (timeoutInfo) => {
        handoffSessionActive = false;
        if (timeoutInfo && timeoutInfo.authBlocked && timeoutInfo.diagMessage) {
          const msg = '新規タブの認証・初期化完了を待機中にタイムアウトしました（' + timeoutInfo.diagMessage + '）';
          const canReportPanel = typeof reportBridgeError === 'function' && (
            typeof isMonitoringActive !== 'function' || isMonitoringActive()
          );
          if (canReportPanel) {
            reportBridgeError('aiskel 新規タブ認証待機タイムアウト', msg);
          } else {
            showToast('aiskel ' + msg, true);
          }
          return;
        }
        showToast('aiskel 新規タブの入力欄検出がタイムアウトしました（手動で貼り付けてください）', true);
      },
      onVerifyFailed: () => {
        handoffSessionActive = false;
        showToast('aiskel 自動貼り付けの反映を確認できませんでした（手動で貼り付けてください）', true);
      },
    });
  }

  function runPendingHandoffPasteOnLoad(attempt) {
    if (!hasHandoffTransport || typeof handoffTransport.claimHandoff !== 'function') return;
    if (handoffClaimInFlight) return;
    if (typeof activePasteTask !== 'undefined' && activePasteTask && activePasteTask.priority === 'handoff') {
      return;
    }
    // 認証リダイレクト先ではclaimを消費せず遷移完了後の再読込・復帰に委ねる
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      ensureHandoffClaimWatcher();
      return;
    }
    const retryCount = attempt || 0;
    const pendingHid = readPendingHandoffIdFallback();
    if (pendingHid || hasActiveHandoffUrlMarker()) {
      handoffSessionActive = true;
      ensureHandoffClaimWatcher();
    }
    handoffClaimInFlight = true;
    handoffTransport.claimHandoff((res) => {
      handoffClaimInFlight = false;
      if (!res || !res.reachable) {
        if (retryCount < HANDOFF_MAX_CLAIM_RETRIES) {
          window.setTimeout(() => runPendingHandoffPasteOnLoad(retryCount + 1), HANDOFF_CLAIM_RETRY_MS);
        } else {
          handoffSessionActive = false;
        }
        return;
      }
      if (!res.data || !res.data.found || !res.data.handoff) {
        // 新タブ生成直後のbind競合やSPA遷移中の未登録を吸収するためマーカー保持中はリトライ
        if ((pendingHid || hasActiveHandoffUrlMarker()) && retryCount < HANDOFF_MAX_CLAIM_RETRIES) {
          window.setTimeout(() => runPendingHandoffPasteOnLoad(retryCount + 1), HANDOFF_CLAIM_RETRY_MS);
          return;
        }
        clearPendingHandoffIdFallback();
        handoffSessionActive = false;
        return;
      }
      clearPendingHandoffIdFallback();
      if (res.data.binding && typeof applyBindingResponse === 'function') {
        const bindingData = Object.assign({}, res.data.binding);
        if (
          !bindingData.current_tab_id &&
          typeof bindingTransport !== 'undefined' &&
          bindingTransport &&
          typeof bindingTransport.getLocalTabId === 'function'
        ) {
          const localId = bindingTransport.getLocalTabId();
          if (localId) {
            bindingData.current_tab_id = localId;
            bindingData.is_current_tab_bound = Boolean(bindingData.bound && bindingData.tab_id === localId);
          }
        }
        applyBindingResponse({
          reachable: true,
          connected: true,
          status: 200,
          data: bindingData,
          error: '',
        });
      }
      const handoff = res.data.handoff;
      const textToPaste = handoff.combined_text || [handoff.response_text, handoff.summary_text].filter(Boolean).join('\n\n');
      if (!textToPaste) {
        handoffSessionActive = false;
        if (handoffClaimWatchTimer !== null) {
          window.clearInterval(handoffClaimWatchTimer);
          handoffClaimWatchTimer = null;
        }
        handoffTransport.ackHandoff(handoff.handoff_id, () => {});
        return;
      }
      waitAndPasteHandoff(
        handoff.handoff_id,
        textToPaste,
        handoff.remaining_auto_tabs,
        handoff.handoff_kind,
        handoff.target_file,
        {
          sourceCommandNotice: handoff.source_command_notice,
          sourceCommandIsError: handoff.source_command_is_error,
        }
      );
    });
  }

  function hasTurnDomChanged(ctx) {
    if (ctx.modelTurns.length !== preInferenceModelTurns.length) return true;
    for (let i = 0; i < ctx.modelTurns.length; i += 1) {
      if (ctx.modelTurns[i] !== preInferenceModelTurns[i]) return true;
    }
    return false;
  }

  function markExecuted(dedupKey) {
    executedKeys.add(dedupKey);
    if (executedKeys.size > 100) {
      const first = executedKeys.values().next().value;
      executedKeys.delete(first);
    }
  }

  function applyShadowCss(shadow, cssText) {
    let sheetApplied = false;
    try {
      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
        const sheet = new CSSStyleSheet();
        if (typeof sheet.replaceSync === 'function') {
          sheet.replaceSync(cssText);
          shadow.adoptedStyleSheets = [sheet];
          if (shadow.adoptedStyleSheets && shadow.adoptedStyleSheets.length > 0) {
            sheetApplied = true;
          }
        }
      }
    } catch (_e) {}
    if (!sheetApplied) {
      const styleEl = document.createElement('style');
      styleEl.textContent = cssText;
      shadow.appendChild(styleEl);
    }
  }

  function getBindingUiBottomOffsetPx(extraGap) {
    const gap = typeof extraGap === 'number' ? extraGap : 12;
    if (!hasBindingTransport) return 20;
    const uiHost = document.querySelector('[data-aiskel-binding-ui="true"]');
    if (!uiHost) return 84;
    const rect = uiHost.getBoundingClientRect();
    if (!rect || rect.height <= 0) return 84;
    // 縦型カードの展開/最小化高さに応じてトーストとエラーパネルの重なりを防止
    const maxBottom = Math.max(20, window.innerHeight - 120);
    return Math.max(20, Math.min(Math.ceil(window.innerHeight - rect.top) + gap, maxBottom));
  }

  let activeToastHost = null;
  let activeToastStack = null;
  function ensureToastStackContainer() {
    const toastParent = document.body || document.documentElement;
    if (!toastParent) return null;
    if (activeToastHost && activeToastHost.parentElement === toastParent && activeToastStack) {
      activeToastHost.style.setProperty('bottom', getBindingUiBottomOffsetPx(10) + 'px', 'important');
      return activeToastStack;
    }
    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-toast-container', 'true');
    const bottomOffset = getBindingUiBottomOffsetPx(10) + 'px';
    const shadow = host.attachShadow({ mode: 'open' });
    applyShadowCss(shadow, [
      ':host{all:initial !important;position:fixed !important;top:auto !important;left:auto !important;right:16px !important;bottom:' + bottomOffset + ' !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;width:auto !important;height:auto !important;margin:0 !important;padding:0 !important;border:0 !important;background:transparent !important;transform:none !important;pointer-events:none !important;font-family:system-ui,-apple-system,sans-serif !important;}',
      '.toast-stack{display:flex;flex-direction:column;align-items:flex-end;gap:6px;}',
      '.toast{padding:10px 14px;border-radius:8px;font-size:13px;line-height:1.35;box-shadow:0 4px 14px rgba(0,0,0,0.35);color:#fff;background:#1e293b;max-width:min(420px,calc(100vw - 32px));white-space:pre-wrap;word-break:break-word;}',
      '.toast-error{background:#b91c1c;}',
    ].join(''));
    const stack = document.createElement('div');
    stack.className = 'toast-stack';
    shadow.appendChild(stack);
    toastParent.appendChild(host);
    activeToastHost = host;
    activeToastStack = stack;
    return stack;
  }

  function showToast(message, isError, durationMs) {
    const stack = ensureToastStackContainer();
    if (!stack) return;
    while (stack.children.length >= 5) {
      stack.removeChild(stack.firstChild);
    }
    const text = String(message || '');
    const displayMsg = text.length > 360 ? (text.slice(0, 357) + '...') : text;
    const box = document.createElement('div');
    box.className = isError ? 'toast toast-error' : 'toast';
    box.textContent = displayMsg;
    stack.appendChild(box);
    const timeout = typeof durationMs === 'number' && durationMs > 0 ? durationMs : (isError ? 5200 : 4000);
    window.setTimeout(() => {
      if (box.parentElement === stack) {
        stack.removeChild(box);
      }
      if (stack.children.length === 0 && activeToastHost && activeToastHost.parentElement) {
        activeToastHost.remove();
        activeToastHost = null;
        activeToastStack = null;
      }
    }, timeout);
  }

  let activeErrorHost = null;
  function copyTextToClipboard(text) {
    const value = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value).then(() => true).catch(() => fallbackCopyText(value));
    }
    return Promise.resolve(fallbackCopyText(value));
  }

  function fallbackCopyText(text) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', 'true');
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      (document.body || document.documentElement).appendChild(ta);
      ta.select();
      const ok = Boolean(document.execCommand && document.execCommand('copy'));
      ta.remove();
      return ok;
    } catch (_e) {
      return false;
    }
  }

  function clearErrorPanel() {
    if (activeErrorHost && activeErrorHost.parentElement) {
      activeErrorHost.remove();
    }
    activeErrorHost = null;
  }

  function showErrorPanel(title, detail, copyText) {
    const parent = document.body || document.documentElement;
    if (!parent) return;
    clearErrorPanel();
    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    const bottomOffset = (typeof getBindingUiBottomOffsetPx === 'function' ? getBindingUiBottomOffsetPx(12) : (hasBindingTransport ? 84 : 20)) + 'px';
    const shadow = host.attachShadow({ mode: 'open' });
    applyShadowCss(shadow, [
      ':host{all:initial !important;position:fixed !important;top:auto !important;left:auto !important;right:16px !important;bottom:' + bottomOffset + ' !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;width:auto !important;height:auto !important;margin:0 !important;padding:0 !important;border:0 !important;background:transparent !important;transform:none !important;pointer-events:auto !important;font-family:system-ui,-apple-system,sans-serif !important;}',
      '.err-card{width:min(420px,calc(100vw - 32px));border-radius:10px;background:rgba(30,15,20,0.96);color:#fef2f2;border:1px solid rgba(248,113,113,0.55);box-shadow:0 10px 28px rgba(0,0,0,0.45);overflow:hidden;backdrop-filter:blur(8px);}',
      '.err-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;background:rgba(185,28,28,0.85);font-size:12px;font-weight:700;}',
      '.err-title{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
      '.err-actions{display:flex;align-items:center;gap:6px;flex-shrink:0;}',
      '.err-btn{border:none;border-radius:5px;padding:4px 8px;font-size:11px;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.18);color:#fff;}',
      '.err-btn:hover{background:rgba(255,255,255,0.28);}',
      '.err-btn-copy{background:#f8fafc;color:#7f1d1d;}',
      '.err-btn-copy:hover{background:#e2e8f0;}',
      '.err-body{padding:10px 12px;font-size:12px;line-height:1.45;max-height:180px;overflow-y:auto;white-space:pre-wrap;word-break:break-word;user-select:text;-webkit-user-select:text;color:#fee2e2;}',
    ].join(''));
    const card = document.createElement('div');
    card.className = 'err-card';
    const head = document.createElement('div');
    head.className = 'err-head';
    const titleEl = document.createElement('span');
    titleEl.className = 'err-title';
    titleEl.textContent = String(title || 'aiskel エラー');
    const actions = document.createElement('div');
    actions.className = 'err-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'err-btn err-btn-copy';
    copyBtn.textContent = 'コピー';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'err-btn';
    closeBtn.title = '閉じる';
    closeBtn.textContent = '×';
    actions.appendChild(copyBtn);
    actions.appendChild(closeBtn);
    head.appendChild(titleEl);
    head.appendChild(actions);
    const body = document.createElement('div');
    body.className = 'err-body';
    const detailStr = String(detail || '');
    body.textContent = detailStr;
    card.appendChild(head);
    card.appendChild(body);
    shadow.appendChild(card);
    const fullCopy = String(copyText || (String(title || '') + '\n' + detailStr)).trim();
    copyBtn.addEventListener('click', () => {
      copyTextToClipboard(fullCopy).then((ok) => {
        copyBtn.textContent = ok ? 'コピー完了 ✓' : 'コピー失敗';
        window.setTimeout(() => { copyBtn.textContent = 'コピー'; }, 1800);
      });
    });
    closeBtn.addEventListener('click', () => clearErrorPanel());
    parent.appendChild(host);
    activeErrorHost = host;
  }

  const INTENT_INVISIBLE_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const INTENT_STOP_SIGNAL_RE = /^[ \t]*\[AISKEL-(?:NO-DEFECTS|DONE)\][ \t]*$/i;
  // パッチ適用時のコミットタグ誤抽出を防ぐため開始/終了タグ文字列を分割構築する
  const INTENT_COMMIT_OPEN_RE = new RegExp('^[ \\t]*<' + 'commit(?:\\s[^>]*)?>', 'i');
  const INTENT_INLINE_COMMIT_RE = new RegExp('<' + 'commit(?:\\s[^>]*)?>[\\s\\S]*?</' + 'commit>', 'gi');
  const INTENT_META_TAG_OPEN_RE = new RegExp('^[ \\t]*<(task_handoff|aiskel_handoff|' + 'commit)(?:\\s[^>]*)?>', 'i');
  const INTENT_DELETE_SUFFIX_RE = /\s*[\(（]\s*(?:削除|delete|deleted|remove|removed)\s*[\)）]\s*$/i;
  const INTENT_CREATE_SUFFIX_RE = /\s*[\(（]\s*(?:新規作成|新規|create|created|new|added)\s*[\)）]\s*$/i;
  const INTENT_MOVE_SEP_RE = /\s+(?:->|=>)\s+/;

  function isIntentOffsetInsideBackticks(str, offset) {
    const lineStart = offset > 0 ? (str.lastIndexOf('\n', offset - 1) + 1) : 0;
    let openLen = 0;
    let i = lineStart;
    while (i < offset) {
      if (str[i] === '`') {
        let run = 1;
        while (i + run < offset && str[i + run] === '`') run += 1;
        if (openLen === 0) {
          openLen = run;
        } else if (run === openLen) {
          openLen = 0;
        }
        i += run;
        continue;
      }
      i += 1;
    }
    return openLen > 0;
  }

  function isIntentClosingFenceLine(trimmed, fenceChar, fenceLen) {
    if (trimmed.length < fenceLen) return false;
    for (let i = 0; i < trimmed.length; i += 1) {
      if (trimmed[i] !== fenceChar) return false;
    }
    return true;
  }

  function sanitizeIntentReasonText(rawText) {
    const src = String(rawText || '').replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';
    if (typeof extractReasonTextFromResponse === 'function') {
      return extractReasonTextFromResponse(src);
    }
    const lines = src.split('\n');
    const kept = [];
    let fenceChar = '';
    let fenceLen = 0;
    let inPatchBlock = false;
    let inMetaTag = '';

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const cleaned = line.replace(INTENT_INVISIBLE_CHARS_RE, '');
      const trimmed = cleaned.trim();

      if (inMetaTag) {
        if (trimmed.toLowerCase().includes('</' + inMetaTag + '>')) {
          inMetaTag = '';
        }
        continue;
      }

      if (fenceChar) {
        if (isIntentClosingFenceLine(trimmed, fenceChar, fenceLen)) {
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }

      const fenceMatch = cleaned.match(/^[ \t]*([`~]{3,})(.*)$/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        const info = fenceMatch[2] || '';
        // CommonMark準拠: バッククォートフェンスのinfo部に`を含むインライン記法を誤認しない
        if (marker[0] === '~' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          continue;
        }
      }

      if (inPatchBlock) {
        if (/^[ \t]*>{4,}\s*$/.test(cleaned)) {
          inPatchBlock = false;
          continue;
        }
        if (!INTENT_COMMIT_OPEN_RE.test(cleaned)) {
          continue;
        }
        inPatchBlock = false;
      }

      if (/^[ \t]*<{4,}\s*$/.test(cleaned)) {
        inPatchBlock = true;
        continue;
      }

      const metaMatch = INTENT_META_TAG_OPEN_RE.exec(cleaned);
      if (metaMatch) {
        const tag = metaMatch[1].toLowerCase();
        if (!trimmed.toLowerCase().includes('</' + tag + '>')) {
          inMetaTag = tag;
        }
        continue;
      }

      if (INTENT_STOP_SIGNAL_RE.test(cleaned)) {
        continue;
      }

      kept.push(line);
    }

    const joined = kept.join('\n');
    const withoutInlineCommit = joined.replace(INTENT_INLINE_COMMIT_RE, (match, offset) => (
      isIntentOffsetInsideBackticks(joined, offset) ? match : ''
    ));
    return withoutInlineCommit.replace(/\n{3,}/g, '\n\n').trim();
  }

  function normalizeIntentTargetFiles(rawFiles) {
    const list = Array.isArray(rawFiles) ? rawFiles : [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      let text = '';
      if (typeof item === 'string') {
        text = item.trim();
      } else if (item && typeof item === 'object') {
        const fromPath = String(item.from || item.old_path || item.oldPath || item.source || '').trim();
        const toPath = String(item.to || item.new_path || item.newPath || item.target || item.dest || '').trim();
        const act = String(item.action || '').trim().toLowerCase();
        if (fromPath && toPath) {
          text = fromPath + ' -> ' + toPath;
        } else {
          const p = String(item.path || item.file || item.rel_path || '').trim();
          if (p) {
            if ((act === 'delete' || act === 'deleted' || act === 'remove' || act === 'removed') && !INTENT_DELETE_SUFFIX_RE.test(p)) {
              text = p + ' (削除)';
            } else if ((act === 'create' || act === 'created' || act === 'new' || act === 'add' || act === 'added') && !INTENT_CREATE_SUFFIX_RE.test(p)) {
              text = p + ' (新規)';
            } else {
              text = p;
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

  function parseTargetFileEntry(entry) {
    const raw = String(entry || '').trim();
    if (INTENT_DELETE_SUFFIX_RE.test(raw)) {
      return {
        action: 'delete',
        badge: '削除',
        label: raw.replace(INTENT_DELETE_SUFFIX_RE, '').trim() || raw,
        raw,
      };
    }
    if (INTENT_CREATE_SUFFIX_RE.test(raw)) {
      return {
        action: 'create',
        badge: '新規',
        label: raw.replace(INTENT_CREATE_SUFFIX_RE, '').trim() || raw,
        raw,
      };
    }
    const moveMatch = INTENT_MOVE_SEP_RE.exec(raw);
    if (moveMatch && moveMatch.index > 0 && raw.slice(moveMatch.index + moveMatch[0].length).trim()) {
      return {
        action: 'move',
        badge: '移動',
        label: raw,
        raw,
      };
    }
    return {
      action: 'modify',
      badge: '変更',
      label: raw,
      raw,
    };
  }

  function normalizeAiIntentSummary(raw) {
    const src = raw && typeof raw === 'object' ? raw : {};
    const rawReason = typeof src.reasonText === 'string'
      ? src.reasonText
      : (typeof src.reason_text === 'string'
        ? src.reason_text
        : (typeof src.reason === 'string' ? src.reason : ''));
    const reasonText = sanitizeIntentReasonText(rawReason);
    const rawFiles = Array.isArray(src.targetFiles)
      ? src.targetFiles
      : (Array.isArray(src.target_files)
        ? src.target_files
        : (Array.isArray(src.files) ? src.files : []));
    const targetFiles = normalizeIntentTargetFiles(rawFiles);
    const rawCommit = typeof src.commitMessage === 'string'
      ? src.commitMessage
      : (typeof src.commit_message === 'string' ? src.commit_message : '');
    const commitMessage = String(rawCommit || '').trim();
    const title = String(src.title || '').trim() || 'AIの実行内容';
    const statusLabel = String(src.statusLabel || src.status_label || '').trim();
    const updatedAtRaw = src.updatedAt !== undefined ? src.updatedAt : src.updated_at;
    let updatedAt = 0;
    if (typeof updatedAtRaw === 'number' && Number.isFinite(updatedAtRaw) && updatedAtRaw > 0) {
      updatedAt = updatedAtRaw;
    } else if (updatedAtRaw instanceof Date && Number.isFinite(updatedAtRaw.getTime()) && updatedAtRaw.getTime() > 0) {
      updatedAt = updatedAtRaw.getTime();
    } else if (typeof updatedAtRaw === 'string' && updatedAtRaw.trim()) {
      const parsed = Date.parse(updatedAtRaw);
      if (Number.isFinite(parsed) && parsed > 0) updatedAt = parsed;
    }
    const hasContent = Boolean(reasonText || targetFiles.length > 0 || commitMessage);
    return {
      reasonText,
      targetFiles,
      commitMessage,
      title,
      statusLabel,
      updatedAt,
      hasContent,
    };
  }

  function formatIntentTimestamp(epochMs) {
    if (!epochMs || !Number.isFinite(epochMs)) return '';
    try {
      const d = new Date(epochMs);
      if (Number.isNaN(d.getTime())) return '';
      const hh = String(d.getHours()).padStart(2, '0');
      const mm = String(d.getMinutes()).padStart(2, '0');
      const ss = String(d.getSeconds()).padStart(2, '0');
      return hh + ':' + mm + ':' + ss;
    } catch (_e) {
      return '';
    }
  }

  function appendInlineCodeTokens(parent, text) {
    const value = String(text || '');
    const codeRe = /`[^`\n]+`/g;
    let cursor = 0;
    let match = codeRe.exec(value);
    while (match) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(value.slice(cursor, match.index)));
      }
      const token = match[0];
      const codeEl = document.createElement('code');
      codeEl.className = 'inline-code';
      codeEl.textContent = token.slice(1, -1);
      parent.appendChild(codeEl);
      cursor = match.index + token.length;
      match = codeRe.exec(value);
    }
    if (cursor < value.length) {
      parent.appendChild(document.createTextNode(value.slice(cursor)));
    }
  }

  function appendFormattedInlineText(parent, text) {
    const value = String(text || '');
    const tokenRe = /(`[^`\n]+`|\*\*(?:[^*\n]|\*(?!\*))+\*\*)/g;
    let cursor = 0;
    let match = tokenRe.exec(value);
    while (match) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(value.slice(cursor, match.index)));
      }
      const token = match[0];
      if (token.startsWith('`') && token.endsWith('`') && token.length >= 3) {
        const codeEl = document.createElement('code');
        codeEl.className = 'inline-code';
        codeEl.textContent = token.slice(1, -1);
        parent.appendChild(codeEl);
      } else if (token.startsWith('**') && token.endsWith('**') && token.length >= 5) {
        const strongEl = document.createElement('strong');
        strongEl.className = 'inline-strong';
        appendInlineCodeTokens(strongEl, token.slice(2, -2));
        parent.appendChild(strongEl);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      cursor = match.index + token.length;
      match = tokenRe.exec(value);
    }
    if (cursor < value.length) {
      parent.appendChild(document.createTextNode(value.slice(cursor)));
    }
  }

  function renderIntentReasonBody(container, reasonText) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    if (!reasonText) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-note';
      emptyEl.textContent = '修正理由の記載はありません。';
      container.appendChild(emptyEl);
      return;
    }

    const lines = reasonText.split('\n');
    let currentList = null;
    let currentListTag = '';

    const flushList = () => {
      currentList = null;
      currentListTag = '';
    };

    for (let i = 0; i < lines.length; i += 1) {
      const trimmed = lines[i].trim();
      if (!trimmed) {
        flushList();
        continue;
      }

      const bulletMatch = trimmed.match(/^(?:[-*•]\s+|・\s*)(.+)$/);
      if (bulletMatch) {
        if (currentListTag !== 'ul') {
          currentList = document.createElement('ul');
          currentList.className = 'reason-list';
          container.appendChild(currentList);
          currentListTag = 'ul';
        }
        const li = document.createElement('li');
        li.className = 'reason-item';
        appendFormattedInlineText(li, bulletMatch[1]);
        currentList.appendChild(li);
        continue;
      }

      const orderedMatch = trimmed.match(/^(\d+)[.)]\s+(.*)$/);
      if (orderedMatch) {
        const itemNum = parseInt(orderedMatch[1], 10);
        if (currentListTag !== 'ol') {
          currentList = document.createElement('ol');
          currentList.className = 'reason-list reason-ol';
          if (Number.isFinite(itemNum) && itemNum > 0) {
            currentList.start = itemNum;
          }
          container.appendChild(currentList);
          currentListTag = 'ol';
        }
        const li = document.createElement('li');
        li.className = 'reason-item';
        if (Number.isFinite(itemNum) && itemNum > 0) {
          li.value = itemNum;
        }
        appendFormattedInlineText(li, orderedMatch[2]);
        currentList.appendChild(li);
        continue;
      }

      flushList();
      const headingMatch = trimmed.match(/^#{1,6}\s+(.*)$/);
      if (headingMatch) {
        const h = document.createElement('div');
        h.className = 'reason-heading';
        appendFormattedInlineText(h, headingMatch[1]);
        container.appendChild(h);
        continue;
      }

      const para = document.createElement('p');
      para.className = 'reason-para';
      appendFormattedInlineText(para, trimmed);
      container.appendChild(para);
    }
  }

  function renderIntentTargetFiles(container, countEl, targetFiles) {
    while (container.firstChild) {
      container.removeChild(container.firstChild);
    }
    const files = Array.isArray(targetFiles) ? targetFiles : [];
    countEl.textContent = files.length + '件';
    if (files.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'empty-note';
      emptyEl.textContent = '修正対象ファイルは検出されていません。';
      container.appendChild(emptyEl);
      return;
    }

    const ul = document.createElement('ul');
    ul.className = 'file-list';
    for (let i = 0; i < files.length; i += 1) {
      const parsed = parseTargetFileEntry(files[i]);
      const li = document.createElement('li');
      li.className = 'file-item';

      const badge = document.createElement('span');
      badge.className = 'file-badge file-badge-' + parsed.action;
      badge.textContent = parsed.badge;

      const pathEl = document.createElement('span');
      pathEl.className = 'file-path';
      pathEl.textContent = parsed.label;

      li.appendChild(badge);
      li.appendChild(pathEl);
      ul.appendChild(li);
    }
    container.appendChild(ul);
  }

  function buildIntentCopyPlainText(summary) {
    const parts = [];
    if (summary.reasonText) {
      parts.push('[修正理由・内容]\n' + summary.reasonText);
    }
    if (summary.targetFiles.length > 0) {
      parts.push(
        '[修正対象ファイル (' + summary.targetFiles.length + '件)]\n'
        + summary.targetFiles.map((f) => '- ' + f).join('\n')
      );
    }
    if (summary.commitMessage) {
      parts.push('[コミット概要]\n' + summary.commitMessage);
    }
    return parts.join('\n\n').trim();
  }

  const INTENT_POPUP_CSS = ":host {\n  all: initial !important;\n  position: fixed !important;\n  inset: 0 !important;\n  z-index: 2147483646 !important;\n  display: block !important;\n  visibility: visible !important;\n  opacity: 1 !important;\n  margin: 0 !important;\n  padding: 0 !important;\n  border: 0 !important;\n  background: transparent !important;\n  pointer-events: auto !important;\n  font-family: system-ui, -apple-system, BlinkMacSystemFont, \"Segoe UI\", sans-serif !important;\n}\n* { box-sizing: border-box; }\n.backdrop {\n  position: fixed;\n  inset: 0;\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  padding: 20px;\n  background: rgba(2, 6, 23, 0.48);\n  backdrop-filter: blur(2px);\n  animation: aiskelIntentFade 120ms ease-out;\n}\n@keyframes aiskelIntentFade {\n  from { opacity: 0; }\n  to { opacity: 1; }\n}\n@media (prefers-reduced-motion: reduce) {\n  .backdrop { animation: none; }\n}\n.dialog {\n  width: min(660px, calc(100vw - 32px));\n  max-height: min(82vh, 740px);\n  display: flex;\n  flex-direction: column;\n  border-radius: 14px;\n  background: rgba(15, 23, 42, 0.97);\n  color: #f8fafc;\n  border: 1px solid rgba(148, 163, 184, 0.34);\n  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.58);\n  overflow: hidden;\n}\n.header {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 12px 16px;\n  background: linear-gradient(135deg, rgba(30, 41, 59, 0.98), rgba(15, 23, 42, 0.98));\n  border-bottom: 1px solid rgba(148, 163, 184, 0.22);\n  flex-shrink: 0;\n}\n.title-wrap { display: flex; align-items: center; gap: 8px; min-width: 0; flex: 1; }\n.title { font-size: 14px; font-weight: 700; color: #f8fafc; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }\n.status-pill {\n  display: inline-flex;\n  align-items: center;\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 600;\n  background: rgba(56, 189, 248, 0.18);\n  color: #bae6fd;\n  border: 1px solid rgba(56, 189, 248, 0.38);\n  white-space: nowrap;\n  flex-shrink: 0;\n}\n.time-pill { font-size: 11px; color: #94a3b8; white-space: nowrap; flex-shrink: 0; }\n.header-actions { display: flex; align-items: center; gap: 6px; flex-shrink: 0; }\n.btn {\n  border: 1px solid rgba(148, 163, 184, 0.3);\n  border-radius: 6px;\n  padding: 5px 10px;\n  font-size: 12px;\n  font-weight: 600;\n  cursor: pointer;\n  background: rgba(51, 65, 85, 0.75);\n  color: #f1f5f9;\n  line-height: 1.2;\n}\n.btn:hover:not(:disabled) { background: rgba(71, 85, 105, 0.92); }\n.btn:disabled { opacity: 0.45; cursor: not-allowed; }\n.btn-close { width: 28px; height: 28px; padding: 0; display: inline-flex; align-items: center; justify-content: center; font-size: 15px; }\n.body {\n  flex: 1 1 auto;\n  min-height: 0;\n  overflow-y: auto;\n  overscroll-behavior: contain;\n  padding: 14px 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  user-select: text;\n  -webkit-user-select: text;\n}\n.section { border: 1px solid rgba(148, 163, 184, 0.2); border-radius: 10px; background: rgba(30, 41, 59, 0.58); overflow: hidden; }\n.section-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 8px 12px;\n  background: rgba(15, 23, 42, 0.55);\n  border-bottom: 1px solid rgba(148, 163, 184, 0.16);\n  font-size: 12px;\n  font-weight: 700;\n  color: #cbd5e1;\n}\n.count-badge {\n  display: inline-flex;\n  align-items: center;\n  padding: 1px 8px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 700;\n  background: rgba(99, 102, 241, 0.24);\n  color: #c7d2fe;\n  border: 1px solid rgba(129, 140, 248, 0.4);\n}\n.section-body { padding: 11px 13px; font-size: 13px; line-height: 1.6; color: #e2e8f0; word-break: break-word; }\n.reason-para { margin: 0 0 8px 0; }\n.reason-para:last-child { margin-bottom: 0; }\n.reason-heading { margin: 6px 0; font-size: 13px; font-weight: 700; color: #f8fafc; }\n.reason-list { margin: 0 0 8px 0; padding-left: 20px; }\n.reason-list:last-child { margin-bottom: 0; }\n.reason-item { margin: 3px 0; }\n.inline-code {\n  padding: 1px 5px;\n  border-radius: 4px;\n  background: rgba(15, 23, 42, 0.85);\n  border: 1px solid rgba(148, 163, 184, 0.25);\n  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\n  font-size: 12px;\n  color: #93c5fd;\n}\n.inline-strong { font-weight: 700; color: #ffffff; }\n.commit-row {\n  display: flex;\n  align-items: baseline;\n  gap: 8px;\n  margin-top: 10px;\n  padding-top: 9px;\n  border-top: 1px dashed rgba(148, 163, 184, 0.24);\n  font-size: 12px;\n  color: #cbd5e1;\n}\n.commit-label { font-weight: 700; color: #94a3b8; flex-shrink: 0; }\n.commit-text { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: #fde68a; word-break: break-word; }\n.file-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }\n.file-item {\n  display: flex;\n  align-items: flex-start;\n  gap: 8px;\n  padding: 6px 8px;\n  border-radius: 7px;\n  background: rgba(15, 23, 42, 0.62);\n  border: 1px solid rgba(148, 163, 184, 0.16);\n}\n.file-badge {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 34px;\n  padding: 1px 6px;\n  border-radius: 4px;\n  font-size: 10px;\n  font-weight: 700;\n  flex-shrink: 0;\n  margin-top: 1px;\n}\n.file-badge-modify { background: rgba(56, 189, 248, 0.18); color: #7dd3fc; border: 1px solid rgba(56, 189, 248, 0.35); }\n.file-badge-create { background: rgba(52, 211, 153, 0.2); color: #6ee7b7; border: 1px solid rgba(52, 211, 153, 0.4); }\n.file-badge-delete { background: rgba(248, 113, 113, 0.2); color: #fca5a5; border: 1px solid rgba(248, 113, 113, 0.4); }\n.file-badge-move { background: rgba(251, 191, 36, 0.2); color: #fcd34d; border: 1px solid rgba(251, 191, 36, 0.4); }\n.file-path { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.45; color: #f1f5f9; word-break: break-all; }\n.empty-note { font-size: 12px; color: #94a3b8; font-style: italic; }\n.footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 9px 16px;\n  background: rgba(15, 23, 42, 0.88);\n  border-top: 1px solid rgba(148, 163, 184, 0.18);\n  flex-shrink: 0;\n}\n.hint { font-size: 11px; color: #94a3b8; }\n.hidden { display: none !important; }\n";
  const INTENT_HINT_BACKDROP = 'Esc または背景クリックで閉じる（自動実行は継続します）';
  const INTENT_HINT_NO_BACKDROP = 'Esc または閉じるボタンで閉じる（自動実行は継続します）';

  let activeIntentHost = null;
  let activeIntentRefs = null;
  let activeIntentOptions = { backdropDismiss: true };
  let lastAiIntentSummary = null;
  let lastShownAiIntentSummary = null;
  let intentKeydownBound = false;
  let intentCopyFeedbackTimer = null;

  function applyIntentPopupShadowCss(shadow, cssText) {
    if (typeof applyShadowCss === 'function') {
      applyShadowCss(shadow, cssText);
      return;
    }
    const styleEl = document.createElement('style');
    styleEl.textContent = cssText;
    shadow.appendChild(styleEl);
  }

  function clearIntentCopyFeedbackTimer() {
    if (intentCopyFeedbackTimer !== null) {
      window.clearTimeout(intentCopyFeedbackTimer);
      intentCopyFeedbackTimer = null;
    }
  }

  function copyIntentSummaryText(text) {
    if (typeof copyTextToClipboard === 'function') {
      return Promise.resolve(copyTextToClipboard(text)).catch(() => false);
    }
    const value = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(value).then(() => true).catch(() => false);
    }
    return Promise.resolve(false);
  }

  function onIntentPopupKeyDown(event) {
    if (!activeIntentHost || !activeIntentHost.isConnected) {
      detachIntentKeydownListener();
      return;
    }
    // フォーカス非奪取設計のためIME変換中のEscapeを奪わない
    if (!event || event.isComposing || event.keyCode === 229 || event.which === 229 || event.key === 'Process') {
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (typeof event.stopImmediatePropagation === 'function') {
        event.stopImmediatePropagation();
      }
      hideAiIntentPopup();
    }
  }

  function attachIntentKeydownListener() {
    if (intentKeydownBound) return;
    window.addEventListener('keydown', onIntentPopupKeyDown, true);
    intentKeydownBound = true;
  }

  function detachIntentKeydownListener() {
    if (!intentKeydownBound) return;
    window.removeEventListener('keydown', onIntentPopupKeyDown, true);
    intentKeydownBound = false;
  }

  function ensureIntentPopupHost() {
    const parent = document.body || document.documentElement;
    if (!parent) return null;
    if (activeIntentHost && activeIntentHost.parentElement === parent && activeIntentHost.isConnected && activeIntentRefs) {
      return activeIntentRefs;
    }
    if (activeIntentHost && activeIntentHost.parentElement) {
      activeIntentHost.remove();
    }

    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-intent-popup', 'true');
    const shadow = host.attachShadow({ mode: 'open' });
    applyIntentPopupShadowCss(shadow, INTENT_POPUP_CSS);

    const backdrop = document.createElement('div');
    backdrop.className = 'backdrop';

    const dialog = document.createElement('div');
    dialog.className = 'dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'false');
    dialog.setAttribute('aria-label', 'AIの実行内容');

    const header = document.createElement('div');
    header.className = 'header';
    const titleWrap = document.createElement('div');
    titleWrap.className = 'title-wrap';
    const titleEl = document.createElement('span');
    titleEl.className = 'title';
    const statusPill = document.createElement('span');
    statusPill.className = 'status-pill hidden';
    const timePill = document.createElement('span');
    timePill.className = 'time-pill hidden';
    titleWrap.appendChild(titleEl);
    titleWrap.appendChild(statusPill);
    titleWrap.appendChild(timePill);

    const headerActions = document.createElement('div');
    headerActions.className = 'header-actions';
    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'btn';
    copyBtn.textContent = 'コピー';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'btn btn-close';
    closeBtn.title = '閉じる (Esc)';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '×';
    headerActions.appendChild(copyBtn);
    headerActions.appendChild(closeBtn);
    header.appendChild(titleWrap);
    header.appendChild(headerActions);

    const body = document.createElement('div');
    body.className = 'body';

    const reasonSection = document.createElement('section');
    reasonSection.className = 'section';
    const reasonHead = document.createElement('div');
    reasonHead.className = 'section-head';
    reasonHead.textContent = '修正理由・内容';
    const reasonBody = document.createElement('div');
    reasonBody.className = 'section-body';
    const reasonContent = document.createElement('div');
    const commitRow = document.createElement('div');
    commitRow.className = 'commit-row hidden';
    const commitLabel = document.createElement('span');
    commitLabel.className = 'commit-label';
    commitLabel.textContent = 'コミット概要:';
    const commitText = document.createElement('span');
    commitText.className = 'commit-text';
    commitRow.appendChild(commitLabel);
    commitRow.appendChild(commitText);
    reasonBody.appendChild(reasonContent);
    reasonBody.appendChild(commitRow);
    reasonSection.appendChild(reasonHead);
    reasonSection.appendChild(reasonBody);

    const filesSection = document.createElement('section');
    filesSection.className = 'section';
    const filesHead = document.createElement('div');
    filesHead.className = 'section-head';
    const filesTitle = document.createElement('span');
    filesTitle.textContent = '修正対象ファイル';
    const filesCount = document.createElement('span');
    filesCount.className = 'count-badge';
    filesCount.textContent = '0件';
    filesHead.appendChild(filesTitle);
    filesHead.appendChild(filesCount);
    const filesBody = document.createElement('div');
    filesBody.className = 'section-body';
    filesSection.appendChild(filesHead);
    filesSection.appendChild(filesBody);

    body.appendChild(reasonSection);
    body.appendChild(filesSection);

    const footer = document.createElement('div');
    footer.className = 'footer';
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.textContent = INTENT_HINT_BACKDROP;
    const footerCloseBtn = document.createElement('button');
    footerCloseBtn.type = 'button';
    footerCloseBtn.className = 'btn';
    footerCloseBtn.textContent = '閉じる';
    footer.appendChild(hint);
    footer.appendChild(footerCloseBtn);

    dialog.appendChild(header);
    dialog.appendChild(body);
    dialog.appendChild(footer);
    backdrop.appendChild(dialog);
    shadow.appendChild(backdrop);

    // 本文ドラッグ選択でマウスが背景側へ抜けた際の誤閉鎖を防止する
    let dialogMouseDown = false;
    dialog.addEventListener('mousedown', () => {
      dialogMouseDown = true;
    });
    dialog.addEventListener('click', () => {
      dialogMouseDown = false;
    });
    backdrop.addEventListener('mousedown', (event) => {
      if (event.target === backdrop) {
        dialogMouseDown = false;
      }
    });
    backdrop.addEventListener('click', (event) => {
      if (event.target === backdrop) {
        const startedInDialog = dialogMouseDown;
        dialogMouseDown = false;
        if (!startedInDialog && activeIntentOptions.backdropDismiss !== false) {
          hideAiIntentPopup();
        }
      }
    });
    closeBtn.addEventListener('click', () => hideAiIntentPopup());
    footerCloseBtn.addEventListener('click', () => hideAiIntentPopup());
    copyBtn.addEventListener('click', () => {
      const current = lastAiIntentSummary || normalizeAiIntentSummary({});
      const plain = buildIntentCopyPlainText(current);
      if (!plain) return;
      copyIntentSummaryText(plain).then((ok) => {
        if (!activeIntentRefs || activeIntentRefs.copyBtn !== copyBtn) return;
        copyBtn.textContent = ok ? 'コピー完了 ✓' : 'コピー失敗';
        clearIntentCopyFeedbackTimer();
        intentCopyFeedbackTimer = window.setTimeout(() => {
          intentCopyFeedbackTimer = null;
          if (activeIntentRefs && activeIntentRefs.copyBtn === copyBtn) {
            copyBtn.textContent = 'コピー';
          }
        }, 1600);
      });
    });

    parent.appendChild(host);
    activeIntentHost = host;
    activeIntentRefs = {
      host,
      backdrop,
      dialog,
      body,
      titleEl,
      statusPill,
      timePill,
      reasonContent,
      commitRow,
      commitText,
      filesCount,
      filesBody,
      hintEl: hint,
      copyBtn,
    };
    attachIntentKeydownListener();
    return activeIntentRefs;
  }

  function renderAiIntentPopupRefs(refs, summary) {
    const titleText = summary.title || 'AIの実行内容';
    refs.titleEl.textContent = titleText;
    refs.dialog.setAttribute('aria-label', titleText);
    if (summary.statusLabel) {
      refs.statusPill.textContent = summary.statusLabel;
      refs.statusPill.classList.remove('hidden');
    } else {
      refs.statusPill.textContent = '';
      refs.statusPill.classList.add('hidden');
    }

    const formattedTime = formatIntentTimestamp(summary.updatedAt);
    if (formattedTime) {
      refs.timePill.textContent = formattedTime;
      refs.timePill.classList.remove('hidden');
    } else {
      refs.timePill.textContent = '';
      refs.timePill.classList.add('hidden');
    }

    renderIntentReasonBody(refs.reasonContent, summary.reasonText);
    if (summary.commitMessage) {
      refs.commitText.textContent = summary.commitMessage;
      refs.commitRow.classList.remove('hidden');
    } else {
      refs.commitText.textContent = '';
      refs.commitRow.classList.add('hidden');
    }

    renderIntentTargetFiles(refs.filesBody, refs.filesCount, summary.targetFiles);
    refs.hintEl.textContent = activeIntentOptions.backdropDismiss !== false
      ? INTENT_HINT_BACKDROP
      : INTENT_HINT_NO_BACKDROP;
    refs.copyBtn.disabled = !summary.hasContent;
  }

  function isAiIntentPopupOpen() {
    return Boolean(activeIntentHost && activeIntentHost.isConnected);
  }

  function cloneIntentSummaryForState(item) {
    if (!item) return null;
    return {
      reasonText: item.reasonText,
      targetFiles: item.targetFiles.slice(),
      commitMessage: item.commitMessage,
      title: item.title,
      statusLabel: item.statusLabel,
      updatedAt: item.updatedAt,
      hasContent: item.hasContent,
    };
  }

  function getLastAiIntentSummary() {
    return cloneIntentSummaryForState(lastAiIntentSummary);
  }

  function getLastShownAiIntentSummary() {
    return cloneIntentSummaryForState(lastShownAiIntentSummary);
  }

  function hideAiIntentPopup() {
    const wasOpen = isAiIntentPopupOpen();
    clearIntentCopyFeedbackTimer();
    detachIntentKeydownListener();
    if (activeIntentHost && activeIntentHost.parentElement) {
      activeIntentHost.remove();
    }
    activeIntentHost = null;
    activeIntentRefs = null;
    return wasOpen;
  }

  function updateAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const normalized = normalizeAiIntentSummary(summary);
    if (!normalized.updatedAt && normalized.hasContent) {
      normalized.updatedAt = Date.now();
    }
    lastAiIntentSummary = normalized;
    if (opts.open === true) {
      const opened = showAiIntentPopup(normalized, opts);
      if (!opened && isAiIntentPopupOpen() && activeIntentRefs) {
        renderAiIntentPopupRefs(activeIntentRefs, normalized);
      }
      return getLastAiIntentSummary();
    }
    if (isAiIntentPopupOpen() && activeIntentRefs) {
      renderAiIntentPopupRefs(activeIntentRefs, normalized);
      if (normalized.hasContent) {
        lastShownAiIntentSummary = cloneIntentSummaryForState(normalized);
      }
    }
    return getLastAiIntentSummary();
  }

  function showAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    const hasExplicitSummary = summary !== undefined && summary !== null;
    let target = hasExplicitSummary ? normalizeAiIntentSummary(summary) : lastAiIntentSummary;
    if (hasExplicitSummary && !target.updatedAt && target.hasContent) {
      target.updatedAt = Date.now();
    }
    if (!target) {
      target = normalizeAiIntentSummary({});
    }
    if (opts.skipIfEmpty && !target.hasContent) {
      return false;
    }
    if (hasExplicitSummary) {
      lastAiIntentSummary = target;
    }
    activeIntentOptions = {
      backdropDismiss: opts.backdropDismiss !== false,
    };
    const refs = ensureIntentPopupHost();
    if (!refs) return false;
    renderAiIntentPopupRefs(refs, target);
    if (target.hasContent) {
      lastShownAiIntentSummary = cloneIntentSummaryForState(target);
    }
    // 自動実行や入力欄のフォーカスを奪わないため意図的にfocus()は移動しない
    if (refs.body && opts.preserveScroll !== true) {
      refs.body.scrollTop = 0;
    }
    return true;
  }

  function toggleAiIntentPopup(summary, options) {
    const opts = options && typeof options === 'object' ? options : {};
    if (isAiIntentPopupOpen() && (summary === undefined || summary === null || opts.forceClose === true)) {
      hideAiIntentPopup();
      return false;
    }
    return showAiIntentPopup(summary, opts);
  }

  function clearAiIntentPopup() {
    hideAiIntentPopup();
    lastAiIntentSummary = null;
    lastShownAiIntentSummary = null;
  }

  window.__aiskelIntentPopup = {
    show: showAiIntentPopup,
    hide: hideAiIntentPopup,
    update: updateAiIntentPopup,
    toggle: toggleAiIntentPopup,
    clear: clearAiIntentPopup,
    isOpen: isAiIntentPopupOpen,
    getState: getLastAiIntentSummary,
    getLastSummary: getLastAiIntentSummary,
    getLastShownSummary: getLastShownAiIntentSummary,
    normalize: normalizeAiIntentSummary,
  };

  function reportBridgeError(title, detail, copyText) {
    if (!isMonitoringActive()) return;
    showErrorPanel(title, detail, copyText);
  }

  function dispatchCommands(payload, userOnDone) {
    if (!isMonitoringActive()) {
      if (userOnDone) userOnDone(false, null);
      return;
    }
    if (hasBindingTransport && typeof bindingTransport.getLocalTabId === 'function') {
      const localTabId = bindingTransport.getLocalTabId();
      if (localTabId && !payload.tab_id) {
        payload.tab_id = localTabId;
      }
    }
    const cmds = Array.isArray(payload && payload.commands) ? payload.commands : [];
    const cmdLabel = cmds.length > 1 ? ('aiskel c 実行中 (' + cmds.length + '件)') : 'aiskel c 実行中';
    const trackId = beginTrackedCommand({
      kind: 'dispatch_commands',
      label: cmdLabel,
      detail: cmds.join(' ; '),
    });
    // send_snippet側のsettled変数と衝突しないよう別名フラグで完了通知を1回に制限
    let dispatchSettled = false;
    const onDone = (succeeded, responseData) => {
      if (dispatchSettled) return;
      dispatchSettled = true;
      endTrackedCommand(trackId);
      if (userOnDone) userOnDone(succeeded, responseData);
    };
    try {
    let settled = false;
    const finish = (ok, data) => {
      if (settled) return;
      settled = true;
      if (onDone) onDone(ok, data || null);
    };
    const resolveExecuteFallbackInputElement = () => {
      const finders = [
        typeof findAutoRunPromptInputElement === 'function' ? findAutoRunPromptInputElement : null,
        typeof findPromptInputElement === 'function' ? findPromptInputElement : null,
        typeof findPromptInput === 'function' ? findPromptInput : null,
      ];
      for (const finder of finders) {
        if (!finder) continue;
        try {
          const found = finder();
          const resolved = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(found)
            : found;
          if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
            return resolved;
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
            if (typeof isElementVisible === 'function' && !isElementVisible(node)) continue;
            const resolved = typeof resolvePromptEditableTarget === 'function'
              ? resolvePromptEditableTarget(node)
              : node;
            if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
              return resolved;
            }
          }
        } catch (_e) {}
      }
      return null;
    };
    const isExecuteFallbackTargetEmpty = (inputEl) => {
      if (typeof isPromptInputEmpty === 'function') {
        return isPromptInputEmpty(inputEl);
      }
      const curText = typeof getEditableInputText === 'function'
        ? getEditableInputText(inputEl)
        : (typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const onlyPh = typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(inputEl, curText);
      return !String(curText || '').trim() || onlyPh;
    };
    const tryExecuteFallbackDomPaste = (pasteText) => {
      if (typeof isInferring === 'function' && isInferring()) return false;
      if (
        typeof isThreadLocationCompatible === 'function' &&
        payload &&
        payload.source_url &&
        !isThreadLocationCompatible(payload.source_url, window.location.href)
      ) {
        return false;
      }
      const inputEl = resolveExecuteFallbackInputElement();
      const pasteFn = typeof pastePromptValue === 'function'
        ? pastePromptValue
        : (typeof pasteTextIntoPromptInput === 'function' ? pasteTextIntoPromptInput : null);
      if (!inputEl || !pasteFn) return false;
      // 既存の下書きや添付チップを上書き破壊しないよう空欄時のみDOM貼り付けを行う
      if (!isExecuteFallbackTargetEmpty(inputEl)) return false;
      try {
        if (!pasteFn(inputEl, pasteText)) return false;
        if (typeof isHandoffTextPresent === 'function') {
          const afterText = typeof getEditableInputText === 'function'
            ? getEditableInputText(inputEl)
            : (typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
          return isHandoffTextPresent(afterText, pasteText);
        }
        return true;
      } catch (_e) {
        return false;
      }
    };
    const tryExecuteFallbackClipboardCopy = (pasteText) => {
      const execCopyFallback = () => {
        try {
          if (!document.body || typeof document.execCommand !== 'function') return;
          const prevFocus = document.activeElement;
          const ta = document.createElement('textarea');
          ta.value = pasteText;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
          document.body.appendChild(ta);
          ta.select();
          try {
            document.execCommand('copy');
          } catch (_e) {}
          ta.remove();
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus({ preventScroll: true }); } catch (_e) {}
          }
        } catch (_e) {}
      };
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(pasteText).catch(execCopyFallback);
          return;
        }
      } catch (_e) {}
      execCopyFallback();
    };
    try {
      chrome.runtime.sendMessage({ type: 'AISKEL_EXECUTE', payload }, (res) => {
        if (!isMonitoringActive()) {
          finish(false, null);
          return;
        }
        if (chrome.runtime.lastError || !res || !res.reachable) {
          const errDetail = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'ローカルブリッジへ接続できませんでした';
          reportBridgeError('aiskel ブリッジ接続エラー', errDetail + '\nコマンド: ' + (payload.commands || []).join(' ; '));
          finish(false, null);
          return;
        }
        const data = res.data || {};
        const succeeded = Boolean(data.ok);
        const canFallbackPaste = Boolean(
          !data.pasted &&
          !data.skipped &&
          !data.no_paste &&
          !data.paste_disabled &&
          res.status !== 409 &&
          typeof data.paste_text === 'string' &&
          data.paste_text.length > 0
        );
        if (canFallbackPaste) {
          // macOS等でOS側貼り付けがスキップ・失敗した場合にブラウザDOM直接貼付へフォールバック
          if (tryExecuteFallbackDomPaste(data.paste_text)) {
            if (typeof pasteEventSeq === 'number') pasteEventSeq += 1;
            data.pasted = true;
            data.dom_pasted = true;
            if (!data.paste_method) data.paste_method = 'dom_fallback';
            // OS貼付失敗時はサーバー応答のauto_run系フラグがfalse固定のためクライアント同期状態から補完
            const allowFallbackAutoRun = Boolean(
              data.auto_run_allowed || (typeof autoRunAllowed === 'boolean' && autoRunAllowed)
            );
            if (allowFallbackAutoRun) {
              data.auto_run_allowed = true;
              const isAutoTabNow = Boolean(
                typeof bindingState === 'object' && bindingState && bindingState.isAutoGeneratedTab
              );
              const serverDefaultNow = Boolean(
                typeof autoRunServerDefault === 'boolean' && autoRunServerDefault
              );
              data.auto_run = Boolean(data.auto_run || serverDefaultNow || isAutoTabNow);
            }
          } else if (!data.ok && document.hasFocus()) {
            tryExecuteFallbackClipboardCopy(data.paste_text);
          }
        }
        finish(succeeded, data);
        if (data.ok && data.skipped) return;
        const copyFallbackText = typeof data.paste_text === 'string' && data.paste_text.length > 0 ? data.paste_text : '';
        if (data.ok) {
          if (data.pasted) {
            clearErrorPanel();
            showToast(
              (data.dom_pasted ? 'aiskel 自動実行完了 (ブラウザ貼付): ' : 'aiskel 自動実行完了: ') + (data.command || ''),
              false
            );
          } else if (data.paste_reason) {
            reportBridgeError(
              'aiskel 自動貼り付けスキップ',
              data.paste_reason + '\nコマンド: ' + (data.command || ''),
              copyFallbackText
            );
          } else {
            showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
          }
        } else if (res.status === 409) {
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          reportBridgeError('aiskel タブ紐づけエラー', data.message || 'タブがVSCodeと紐づけられていません');
        } else if (data.pasted) {
          reportBridgeError(
            'aiskel 実行失敗 (エラー内容を貼付済)',
            (data.message || res.error || String(res.status)) + '\nコマンド: ' + (data.command || '')
          );
        } else {
          const reasonParts = [data.message || res.error || ('HTTP ' + res.status)];
          if (data.paste_reason) reasonParts.push('貼付失敗: ' + data.paste_reason);
          if (data.command) reasonParts.push('コマンド: ' + data.command);
          reportBridgeError('aiskel 実行エラー', reasonParts.join('\n'), copyFallbackText);
        }
      });
    } catch (err) {
      // 拡張機能リロード後の未リロードタブでの同期例外を捕捉しinFlight残存を防止
      console.debug('[aiskel] 拡張機能コンテキストが無効化されました。タブを再読み込みしてください:', err);
      reportBridgeError('aiskel 拡張機能エラー', '拡張機能コンテキストが無効化されました。タブを再読み込みしてください: ' + String(err));
      finish(false, null);
    }
    } catch (err) {
      onDone(false, { error: err && err.message ? String(err.message) : 'コマンド送信に失敗しました' });
    }
  }

  const hasTriggerRunTransport = true;
  function dispatchTriggerRun(payload, onDone) {
    if (!isMonitoringActive()) {
      if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
      return;
    }
    if (!hasTriggerRunTransport) {
      if (onDone) onDone(false, 'OSショートカット送信機能が利用できません');
      return;
    }
    if (hasBindingTransport && typeof bindingTransport.getLocalTabId === 'function') {
      const localTabId = bindingTransport.getLocalTabId();
      if (localTabId && !payload.tab_id) {
        payload.tab_id = localTabId;
      }
    }
    const tryDomShortcutSubmitFallback = (errMsg) => {
      if (!isMonitoringActive() || (typeof isInferring === 'function' && isInferring())) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        if (onDone) onDone(false, errMsg);
        return;
      }
      const activeFallback = (
        document.activeElement &&
        typeof isEditableInputElement === 'function' &&
        isEditableInputElement(document.activeElement)
      ) ? document.activeElement : null;
      const rawEl = (
        (typeof findAutoRunPromptInputElement === 'function' && findAutoRunPromptInputElement()) ||
        (typeof findPromptInputElement === 'function' && findPromptInputElement()) ||
        activeFallback
      );
      const inputEl = typeof resolvePromptEditableTarget === 'function'
        ? resolvePromptEditableTarget(rawEl)
        : rawEl;
      if (
        !inputEl ||
        !inputEl.isConnected ||
        (inputEl.closest && inputEl.closest('[data-aiskel-ui="true"]')) ||
        (typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl))
      ) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      const preUserTurnCount = typeof getTurnContext === 'function' ? getTurnContext().userTurnCount : 0;
      const navPlatform = (typeof navigator !== 'undefined' && ((navigator.userAgentData && navigator.userAgentData.platform) || navigator.platform || navigator.userAgent)) || '';
      const isMac = /mac/i.test(navPlatform);
      const isGemini = typeof isGeminiAutoRunContext === 'function'
        ? isGeminiAutoRunContext()
        : (typeof isGeminiRunPromptContext === 'function' && isGeminiRunPromptContext());
      const keyInit = {
        key: 'Enter',
        code: 'Enter',
        keyCode: 13,
        which: 13,
        charCode: 13,
        view: typeof window !== 'undefined' ? window : undefined,
        bubbles: true,
        cancelable: true,
        composed: true,
      };
      if (!isGemini) {
        const prefersCtrlOnMac = isMac &&
          !document.querySelector('ms-run-button button.cmd-enter-submits, ms-run-button button.meta-enter-submits') &&
          Boolean(document.querySelector('ms-run-button button.ctrl-enter-submits'));
        if (isMac && !prefersCtrlOnMac) keyInit.metaKey = true;
        else keyInit.ctrlKey = true;
      }
      try {
        if (typeof inputEl.focus === 'function') {
          try { inputEl.focus({ preventScroll: true }); } catch (_e) { inputEl.focus(); }
        }
        const downNotCanceled = inputEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
        if (downNotCanceled) {
          inputEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
        }
        inputEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
      } catch (_e) {
        if (onDone) onDone(false, errMsg);
        return;
      }
      window.setTimeout(() => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
          return;
        }
        const runBtnNow = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
        const started = Boolean(
          (typeof isInferring === 'function' && isInferring()) ||
          (isGemini && typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal()) ||
          (runBtnNow && typeof hasRunButtonStopSignal === 'function' && hasRunButtonStopSignal(runBtnNow)) ||
          (typeof getTurnContext === 'function' && getTurnContext().userTurnCount > preUserTurnCount) ||
          (inputEl.isConnected && typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl))
        );
        if (started) {
          if (onDone) onDone(true, 'ブラウザショートカット送信を実行しました');
          return;
        }
        if (onDone) onDone(false, errMsg);
      }, 350);
    };
    try {
      chrome.runtime.sendMessage({ type: 'AISKEL_TRIGGER_RUN', payload }, (res) => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブが未紐づけのため送信を中止しました');
          return;
        }
        if (chrome.runtime.lastError || !res || !res.reachable) {
          const errMsg = (chrome.runtime.lastError && chrome.runtime.lastError.message) || 'ブリッジ通信失敗';
          tryDomShortcutSubmitFallback(errMsg);
          return;
        }
        const data = res.data || {};
        if (data.ok) {
          if (onDone) onDone(true, String(data.message || ''));
          return;
        }
        const errMsg = String(data.message || res.error || '');
        if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 409) {
          if (onDone) onDone(false, errMsg);
          return;
        }
        // macOSのOS権限不足等で/api/trigger_runが失敗した場合にプラットフォーム別DOMショートカットを試行
        tryDomShortcutSubmitFallback(errMsg);
      });
    } catch (err) {
      if (onDone) onDone(false, String(err));
    }
  }

  function resetSettleState() {
    if (settleTimer !== null) {
      window.clearTimeout(settleTimer);
      settleTimer = null;
    }
    stableChecks = 0;
    lastStableSignature = '';
    settleScrollTriggered = false;
    settleScrollAdjustments = 0;
  }

  const AUTO_SPLIT_STORAGE_KEY = 'aiskel_auto_split_state_v1';
  const MAX_AUTO_SPLIT_APPLY_RETRIES = 2;
  const AUTO_SPLIT_STALE_MS = 12 * 60 * 60 * 1000;
  const BUNDLE_ONLY_INPUT_RE = /^<ai_architecture_bundle>[\s\S]*<\/ai_architecture_bundle>$/;
  let autoSplitStartInFlight = false;
  let autoSplitAdvanceInFlight = false;

  function readRawAutoSplitState() {
    try {
      const raw = window.localStorage.getItem(AUTO_SPLIT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.active) return null;
      if (!Array.isArray(parsed.files) || !parsed.files.length) return null;
      const idx = Number(parsed.currentIndex);
      if (!Number.isInteger(idx) || idx < 0 || idx >= parsed.files.length) return null;
      const curItem = parsed.files[idx];
      if (!curItem || typeof curItem !== 'object' || typeof curItem.rel_path !== 'string' || !curItem.rel_path) return null;
      const updatedAt = Number(parsed.updatedAt || 0);
      if (!updatedAt || (Date.now() - updatedAt) > AUTO_SPLIT_STALE_MS) {
        window.localStorage.removeItem(AUTO_SPLIT_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (_e) {
      return null;
    }
  }

  function saveAutoSplitState(state) {
    try {
      window.localStorage.setItem(AUTO_SPLIT_STORAGE_KEY, JSON.stringify(state));
    } catch (_e) {}
  }

  function clearAutoSplitState() {
    try {
      window.localStorage.removeItem(AUTO_SPLIT_STORAGE_KEY);
    } catch (_e) {}
  }

  function notifyAutoSplitError(title, message, detail) {
    if (typeof reportBridgeError === 'function') {
      reportBridgeError(title, message, detail || message);
    } else if (typeof showToast === 'function') {
      showToast(title + ': ' + message, true);
    }
  }

  function getActiveAutoSplitStateForCurrentProject() {
    const state = readRawAutoSplitState();
    if (!state) return null;
    if (!bindingState || !bindingState.connected || !bindingState.projectRoot) return null;
    if (state.projectRoot !== bindingState.projectRoot) return null;
    return state;
  }

  function isAutoSplitActiveForCurrentProject() {
    return Boolean(getActiveAutoSplitStateForCurrentProject());
  }

  function isOrganizeModeState(state) {
    return Boolean(state && state.mode === 'organize');
  }

  function resolveCurrentAllowReorganize(fallbackState) {
    if (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean') {
      return bindingState.allowReorganize;
    }
    if (fallbackState && typeof fallbackState.allowReorganize === 'boolean') {
      return fallbackState.allowReorganize;
    }
    return null;
  }

  function getAutoSplitSummaryForUi() {
    const state = getActiveAutoSplitStateForCurrentProject();
    if (!state) {
      return {
        autoSplitActive: false,
        autoOrganizeMode: 'split',
        autoOrganizeAllowRename: false,
        autoOrganizeCurrentFileCount: 0,
        autoOrganizeTotalFileCount: 0,
        autoOrganizeBatchIndex: 0,
        autoSplitCurrentIndex: 0,
        autoSplitTotalCount: 0,
        autoSplitCurrentFile: '',
      };
    }
    const cur = state.files[state.currentIndex] || {};
    const organizeMode = isOrganizeModeState(state);
    return {
      autoSplitActive: true,
      autoOrganizeMode: organizeMode ? 'organize' : 'split',
      autoOrganizeAllowRename: Boolean(state.allowRename),
      autoOrganizeCurrentFileCount: organizeMode ? Number(cur.file_count || 0) : 0,
      autoOrganizeTotalFileCount: organizeMode ? Number(state.totalTargetFiles || 0) : 0,
      autoOrganizeBatchIndex: organizeMode ? Number(state.batchIndexInDir || 1) : 0,
      autoSplitCurrentIndex: state.currentIndex,
      autoSplitTotalCount: state.files.length,
      autoSplitCurrentFile: String(cur.rel_path || ''),
    };
  }

  function syncAutoSplitUiState() {
    const summary = getAutoSplitSummaryForUi();
    bindingState = Object.assign({}, bindingState, summary, {
      autoRunEnabled: isAutoRunEffectiveEnabled(),
    });
    if (bindingUi && typeof bindingUi.render === 'function') {
      bindingUi.render(bindingState);
    }
  }

  function canReuseCurrentTabForSplitStart() {
    if (typeof isChatConversationEmpty !== 'function' || !isChatConversationEmpty()) return false;
    if (typeof findPromptInputElement !== 'function') return false;
    const inputEl = findPromptInputElement();
    if (!inputEl) return false;
    if (typeof isPromptInputEmpty === 'function' && isPromptInputEmpty(inputEl)) return true;
    const trimmed = typeof getEditableInputText === 'function' ? getEditableInputText(inputEl).trim() : '';
    return BUNDLE_ONLY_INPUT_RE.test(trimmed);
  }

  function scheduleAutoSplitRun(commandsKey, pasteMeta, options) {
    if (typeof scheduleAutoRunAfterPaste !== 'function' || typeof shouldScheduleAutoRun !== 'function') {
      return false;
    }
    const preSnap = pasteMeta && pasteMeta.preSnap ? pasteMeta.preSnap : null;
    const turnCtx = typeof getTurnContext === 'function'
      ? getTurnContext()
      : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isNewChatHandoff: Boolean(options && options.isEmptyChat),
      allowBackgroundDomSubmit: true,
      domPasteVerified: true,
      resetConsecutiveCounter: Boolean(options && options.resetConsecutiveCounter),
      modelTurnRefs: turnCtx.modelTurns.slice(),
      modelTurnSigs: turnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(turnCtx),
      userTurnCountBefore: turnCtx.userTurnCount,
      commandsKey: String(commandsKey || ('SPLIT::' + Date.now())),
      pasteSeqBefore: pasteEventSeq,
      inputTextBefore: preSnap ? preSnap.text : '',
      chipCountBefore: preSnap ? preSnap.chipCount : 0,
      chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
      hadContentBefore: preSnap ? preSnap.hasContent : false,
      responsePasted: true,
      commandOk: true,
    };
    const syntheticResponse = {
      pasted: true,
      auto_run: isAutoRunEffectiveEnabled(),
      auto_run_allowed: autoRunAllowed,
    };
    if (typeof isInferring === 'function' && isInferring()) {
      return false;
    }
    if (!shouldScheduleAutoRun(syntheticResponse, dispatchCtx)) {
      return false;
    }
    scheduleAutoRunAfterPaste(dispatchCtx);
    return true;
  }

  function pasteSplitTextAndAutoRun(textToPaste, commandsKey, options) {
    const opts = options || {};
    const onDone = typeof opts.onDone === 'function' ? opts.onDone : null;
    const customAbortIf = typeof opts.abortIf === 'function' ? opts.abortIf : null;
    if (typeof waitAndPasteText !== 'function') {
      return false;
    }
    return waitAndPasteText({
      textToPaste,
      priority: 'normal',
      timeoutMs: SUMMARY_PROMPT_PASTE_TIMEOUT_MS,
      settleMs: 120,
      requireEmptyInput: false,
      replaceExisting: Boolean(opts.replaceExisting),
      exactDuplicateCheck: true,
      abortIf: () => !isMonitoringActive() || Boolean(customAbortIf && customAbortIf()),
      onAborted: () => {
        if (onDone) onDone(false, '挿入が中断されました');
      },
      onSuccess: (_alreadyPresent, _insertedWithDraft, pasteMeta) => {
        if (!isMonitoringActive()) {
          if (onDone) onDone(false, 'タブの紐づけが解除されました');
          return;
        }
        if (customAbortIf && customAbortIf()) {
          if (onDone) onDone(false, '挿入が中断されました');
          return;
        }
        const scheduled = scheduleAutoSplitRun(commandsKey, pasteMeta, {
          isEmptyChat: Boolean(opts.isEmptyChat),
          resetConsecutiveCounter: Boolean(opts.resetConsecutiveCounter),
        });
        if (!scheduled) {
          const autoRunDisabled = (typeof autoRunAllowed !== 'undefined' && !autoRunAllowed)
            || (typeof isAutoRunEffectiveEnabled === 'function' && !isAutoRunEffectiveEnabled());
          const inferringNow = typeof isInferring === 'function' && isInferring();
          const reason = inferringNow
            ? '別の推論が進行中のため自動送信をスケジュールできませんでした'
            : (autoRunDisabled
              ? '自動送信が無効化されているため自動送信をスケジュールできませんでした'
              : '自動送信のスケジュールに失敗しました');
          if (onDone) onDone(false, reason);
          return;
        }
        if (onDone) onDone(true, '');
      },
      onTimeout: (timeoutInfo) => {
        const label = String(opts.modeLabel || '自動分割');
        const diag = (timeoutInfo && timeoutInfo.diagMessage) ? String(timeoutInfo.diagMessage) : 'チャット入力欄が見つかりませんでした';
        showToast('aiskel ' + label + 'の貼付がタイムアウトしました: ' + diag, true);
        if (onDone) onDone(false, diag);
      },
      onVerifyFailed: () => {
        const label = String(opts.modeLabel || '自動分割');
        showToast('aiskel ' + label + 'プロンプトの挿入を確認できませんでした', true);
        if (onDone) onDone(false, 'チャット欄への挿入を確認できませんでした');
      },
    });
  }

  function buildSplitTargetRequestPayload(splitState) {
    const target = splitState.files[splitState.currentIndex];
    const currentAllowReorg = resolveCurrentAllowReorganize(splitState);
    const attachOrganizeOptions = (payload) => {
      if (splitState.organizeOptions && typeof splitState.organizeOptions === 'object') {
        payload.organize_options = Object.assign({}, splitState.organizeOptions);
      }
      if (typeof splitState.allowSplit === 'boolean') {
        payload.allow_split = splitState.allowSplit;
      }
      if (typeof splitState.allowMove === 'boolean') {
        payload.allow_move = splitState.allowMove;
      }
      return payload;
    };
    if (isOrganizeModeState(splitState)) {
      const payload = {
        target_dir: target.rel_path,
        file_count: target.file_count,
        max_files: splitState.maxFiles,
        dir_index: splitState.currentIndex + 1,
        total_dirs: splitState.files.length,
        total_target_files: splitState.totalTargetFiles,
        batch_index: Number(splitState.batchIndexInDir || 1),
        allow_rename: Boolean(splitState.allowRename),
      };
      if (typeof currentAllowReorg === 'boolean') {
        payload.allow_reorganize = currentAllowReorg;
      }
      attachOrganizeOptions(payload);
      if (Array.isArray(splitState.selectedDirs) && splitState.selectedDirs.length) {
        payload.selected_dirs = splitState.selectedDirs;
      }
      return payload;
    }
    const payload = {
      target_file: target.rel_path,
      lines: target.lines,
      chars: target.chars,
      max_lines: splitState.maxLines,
      max_chars: splitState.maxChars,
      file_index: splitState.currentIndex + 1,
      total_files: splitState.files.length,
    };
    if (typeof currentAllowReorg === 'boolean') {
      payload.allow_reorganize = currentAllowReorg;
    }
    if (typeof splitState.allowRename === 'boolean') {
      payload.allow_rename = splitState.allowRename;
    }
    attachOrganizeOptions(payload);
    if (Array.isArray(splitState.selectedFiles) && splitState.selectedFiles.length) {
      payload.selected_files = splitState.selectedFiles;
    }
    return payload;
  }

  function advancePastEmptyOrganizeTarget(splitState, options, done) {
    const nextIdx = splitState.currentIndex + 1;
    if (nextIdx >= splitState.files.length) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 全対象ディレクトリの整理が完了しました！', false);
      done(true, '');
      return;
    }
    const nextState = Object.assign({}, splitState, {
      currentIndex: nextIdx,
      batchIndexInDir: 1,
      stagnationCount: 0,
      applyRetryCount: 0,
      updatedAt: Date.now(),
    });
    saveAutoSplitState(nextState);
    syncAutoSplitUiState();
    dispatchCurrentSplitFile(nextState, options, done);
  }

  function dispatchCurrentSplitFile(splitState, options, done) {
    const finish = (ok, message) => {
      if (typeof done === 'function') done(ok, message || '');
    };
    const isOrganize = isOrganizeModeState(splitState);
    const modeLabel = isOrganize ? '階層整理' : '自動分割';
    if (isOrganize && resolveCurrentAllowReorganize(splitState) === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF のため停止しました', true);
      finish(false, '階層構造・ファイル名変更の許可が OFF のため停止しました');
      return;
    }
    const target = splitState && Array.isArray(splitState.files) ? splitState.files[splitState.currentIndex] : null;
    if (!target || !target.rel_path) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel ' + modeLabel + '停止', '分割対象ファイル情報が不正です', '分割対象ファイル情報が不正です');
      finish(false, '分割対象ファイル情報が不正です');
      return;
    }
    const isStateStillCurrent = () => {
      const raw = readRawAutoSplitState();
      return Boolean(raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot);
    };
    const reqPayload = buildSplitTargetRequestPayload(splitState);
    const useCurrentTab = Boolean(options && options.allowCurrentEmptyTab) && canReuseCurrentTabForSplitStart();
    if (useCurrentTab) {
      const promptFn = isOrganize ? bindingTransport.getOrganizePrompt : bindingTransport.getSplitPrompt;
      if (!hasBindingTransport || typeof promptFn !== 'function') {
        const msg = modeLabel + 'プロンプト取得機能が利用できません';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', msg, msg);
        finish(false, msg);
        return;
      }
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: isOrganize ? 'organize_prompt' : 'split_prompt',
            label: modeLabel + 'プロンプト生成 (aiskel)',
            detail: String(target.rel_path || ''),
          })
        : 0;
      const handlePromptResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          if (isStateStillCurrent()) {
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel ' + modeLabel + '停止', 'タブ監視が無効になったためプロンプト取得を中断しました');
          }
          finish(false, '');
          return;
        }
        if (!isStateStillCurrent()) {
          syncAutoSplitUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (isOrganize && res && res.connected && data.ok && data.skipped_empty) {
          advancePastEmptyOrganizeTarget(splitState, options, finish);
          return;
        }
        if (!res || !res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || (res && res.error) || (modeLabel + 'プロンプトの取得に失敗しました');
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const prevOverride = autoRunUserOverride;
        autoRunUserOverride = true;
        syncAutoSplitUiState();
        const batchNum = isOrganize ? Number(splitState.batchIndexInDir || 1) : 0;
        const stepTag = isOrganize ? (' · ステップ' + batchNum) : '';
        const detailTag = isOrganize ? (' (' + (data.file_count || target.file_count || 0) + 'ファイル)') : '';
        showToast(
          'aiskel ' + modeLabel + '開始 (' + (splitState.currentIndex + 1) + '/' + splitState.files.length + stepTag + '): ' + target.rel_path + detailTag,
          false
        );
        const started = pasteSplitTextAndAutoRun(
          data.combined_text,
          (isOrganize ? 'ORGANIZE_START::' : 'SPLIT_START::') + target.rel_path + '::' + Date.now(),
          {
            modeLabel,
            replaceExisting: true,
            isEmptyChat: true,
            resetConsecutiveCounter: true,
            abortIf: () => !isAutoSplitActiveForCurrentProject(),
            onDone: (ok, message) => {
              if (!ok) {
                autoRunUserOverride = prevOverride;
                if (!isStateStillCurrent()) {
                  syncAutoSplitUiState();
                  finish(false, message || '');
                  return;
                }
                const errMsg = message || (modeLabel + 'プロンプトの送信に失敗しました');
                clearAutoSplitState();
                syncAutoSplitUiState();
                notifyAutoSplitError('aiskel ' + modeLabel + '停止', errMsg, errMsg);
              }
              finish(ok, message);
            },
          }
        );
        if (!started) {
          autoRunUserOverride = prevOverride;
          if (isStateStillCurrent()) {
            clearAutoSplitState();
            syncAutoSplitUiState();
            notifyAutoSplitError('aiskel ' + modeLabel + '停止', '貼付タスクの開始に失敗しました', '貼付タスクの開始に失敗しました');
          }
          finish(false, '貼付タスクの開始に失敗しました');
        }
      };
      try {
        promptFn(reqPayload, handlePromptResponse);
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        const errMsg = (err && err.message) ? String(err.message) : (modeLabel + 'プロンプトの取得に失敗しました');
        if (isStateStillCurrent()) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + 'エラー', errMsg, errMsg);
        }
        finish(false, errMsg);
      }
      return;
    }
    const handoffFn = isOrganize ? handoffTransport.createOrganizeHandoff : handoffTransport.createSplitHandoff;
    if (!hasHandoffTransport || typeof handoffFn !== 'function') {
      const msg = '新規タブ引き継ぎ機能が利用できません';
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', msg, msg);
      finish(false, msg);
      return;
    }
    const dispatchSiteMeta = buildDispatchSiteMetadata(window.location.href);
    const handoffPayload = Object.assign({}, reqPayload, {
      source_site: dispatchSiteMeta.source_site,
      source_url: dispatchSiteMeta.source_url,
      tab_url: dispatchSiteMeta.tab_url,
      new_chat_url: dispatchSiteMeta.new_chat_url,
      source_command_notice: options && options.prevApplyNotice ? String(options.prevApplyNotice) : '',
      source_command_is_error: Boolean(options && options.prevApplyIsError),
    });
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: isOrganize ? 'organize_handoff' : 'split_handoff',
          label: modeLabel + '引き継ぎ準備 (aiskel)',
          detail: String(target.rel_path || ''),
        })
      : 0;
    const handleHandoffResponse = (res) => {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      if (!isMonitoringActive()) {
        if (isStateStillCurrent()) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel ' + modeLabel + '停止', 'タブ監視が無効になったため次対象への引き継ぎを中断しました');
        }
        finish(false, 'タブ監視が無効になったため引き継ぎを中断しました');
        return;
      }
      if (!isStateStillCurrent()) {
        syncAutoSplitUiState();
        finish(false, '');
        return;
      }
      const data = (res && res.data) || {};
      if (isOrganize && res && res.connected && data.ok && data.skipped_empty) {
        advancePastEmptyOrganizeTarget(splitState, options, finish);
        return;
      }
      if (!res || !res.connected || !data.ok) {
        const errMsg = (data && data.message) || (res && res.error) || '次対象の新規タブ引き継ぎに失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
        finish(false, errMsg);
        return;
      }
      if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
      const batchNum = isOrganize ? Number(splitState.batchIndexInDir || 1) : 0;
      const stepTag = isOrganize ? (' · ステップ' + batchNum) : '';
      showToast(
        'aiskel ' + modeLabel + ' (' + (splitState.currentIndex + 1) + '/' + splitState.files.length + stepTag + '): ' + target.rel_path + ' を新タブで開始します',
        false
      );
      finish(true, '');
    };
    try {
      handoffFn(handoffPayload, handleHandoffResponse);
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '次対象の新規タブ引き継ぎに失敗しました';
      if (isStateStillCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
      }
      finish(false, errMsg);
    }
  }

  function startAutoSplitMode(optionsOrDone, maybeDone) {
    const hasOptions = typeof optionsOrDone === 'object' && optionsOrDone !== null;
    const opts = hasOptions ? optionsOrDone : {};
    const done = hasOptions ? maybeDone : optionsOrDone;
    const finish = () => {
      autoSplitStartInFlight = false;
      if (typeof done === 'function') done();
    };
    if (autoSplitStartInFlight || (typeof autoOrganizePromptInFlight !== 'undefined' && autoOrganizePromptInFlight)) {
      if (typeof done === 'function') done();
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ自動分割を実行できます', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため自動分割モードを開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は自動分割を開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!hasBindingTransport || typeof bindingTransport.getBloatTargets !== 'function') {
      showToast('aiskel b 対象取得機能が利用できません', true);
      if (typeof done === 'function') done();
      return;
    }
    const hasSelectedFiles = Array.isArray(opts.selectedFiles);
    const selectedFiles = hasSelectedFiles
      ? opts.selectedFiles.map((p) => String(p || '')).filter((p) => p.length > 0)
      : null;
    if (hasSelectedFiles && selectedFiles.length === 0) {
      showToast('実行対象ファイルが1件も選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    autoSplitStartInFlight = true;
    const beginBloatTargetsFetch = (resolvedAllowReorg) => {
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'bloat_targets',
            label: 'aiskel b 実行中',
            detail: '肥大化ファイルを検出しています',
          })
        : 0;
      const handleTargetsResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish();
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.reachable) {
          showToast('VSCodeブリッジへ接続できませんでした', true);
          finish();
          return;
        }
        if (!res.connected || !data.ok) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          showToast('aiskel b 取得エラー: ' + errMsg, true);
          finish();
          return;
        }
        const files = Array.isArray(data.files) ? data.files : [];
        if (!files.length) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('aiskel b: 肥大化ファイルは検出されませんでした', false);
          finish();
          return;
        }
        const topRel = files[0] && files[0].rel_path ? String(files[0].rel_path) : '';
        showToast(
          'aiskel b 完了: 肥大化ファイル ' + files.length + '件を検出' + (topRel ? ' (最大: ' + topRel + ')' : ''),
          false
        );
        const liveAllowReorg = typeof bindingState.allowReorganize === 'boolean'
          ? bindingState.allowReorganize
          : (typeof resolvedAllowReorg === 'boolean' ? resolvedAllowReorg : null);
        const nextState = {
          version: 1,
          mode: 'split',
          allowReorganize: liveAllowReorg,
          projectRoot: String(data.project_root || bindingState.projectRoot || ''),
          active: true,
          files,
          selectedFiles: hasSelectedFiles ? files.map((f) => String(f.rel_path || '')).filter((p) => p.length > 0) : null,
          currentIndex: 0,
          maxLines: Number(data.max_lines || 500),
          maxChars: Number(data.max_chars || 25000),
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveAutoSplitState(nextState);
        syncAutoSplitUiState();
        dispatchCurrentSplitFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
          if (!ok) {
            clearAutoSplitState();
            syncAutoSplitUiState();
          }
          finish();
        });
      };
      try {
        if (hasSelectedFiles) {
          bindingTransport.getBloatTargets({ selected_files: selectedFiles }, handleTargetsResponse);
        } else {
          bindingTransport.getBloatTargets(handleTargetsResponse);
        }
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        notifyAutoSplitError('aiskel 自動分割エラー', (err && err.message) ? String(err.message) : '肥大化対象の取得に失敗しました');
        finish();
      }
    };
    try {
      if (typeof bindingState.allowReorganize === 'boolean') {
        beginBloatTargetsFetch(bindingState.allowReorganize);
      } else if (typeof bindingTransport.getAllowReorganize === 'function') {
        bindingTransport.getAllowReorganize((reorgRes) => {
          if (!isMonitoringActive()) {
            finish();
            return;
          }
          const reorgData = (reorgRes && reorgRes.data) || {};
          const connectedAllow = reorgRes && reorgRes.connected && typeof reorgData.allow_reorganize === 'boolean'
            ? reorgData.allow_reorganize
            : null;
          if (connectedAllow !== null && bindingState) {
            bindingState.allowReorganize = connectedAllow;
          }
          beginBloatTargetsFetch(connectedAllow);
        });
      } else {
        beginBloatTargetsFetch(null);
      }
    } catch (err) {
      notifyAutoSplitError('aiskel 自動分割エラー', (err && err.message) ? String(err.message) : '自動分割の開始に失敗しました');
      finish();
    }
  }

  function stopAutoSplitMode(done) {
    const prev = getActiveAutoSplitStateForCurrentProject();
    const modeLabel = isOrganizeModeState(prev) ? '階層整理' : '自動分割';
    autoSplitAdvanceInFlight = false;
    autoSplitStartInFlight = false;
    clearAutoSplitState();
    clearAutoRunTimer();
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask({ notifyAbort: true });
    }
    syncAutoSplitUiState();
    showToast('aiskel ' + modeLabel + 'モードを停止しました', false);
    if (typeof done === 'function') done();
  }

  function handleAutoSplitTerminalApplyResult(data) {
    const splitState = getActiveAutoSplitStateForCurrentProject();
    if (!splitState || !data) return false;
    const isOrganize = isOrganizeModeState(splitState);
    const isOrganizeFiles = isOrganize && splitState.organizeTargetKind === 'files';
    const modeLabel = isOrganizeFiles ? '自動整理' : (isOrganize ? '階層整理' : '自動分割');
    const targetPrefix = (isOrganize && !isOrganizeFiles) ? '対象ディレクトリ: ' : '対象ファイル: ';
    if (!data.apply_attempted) {
      // 自動整理モードでは変更不要の完了合図を1件完了として次対象へ進行させる
      if (isOrganize && (data.continue_auto_organize || data.action === 'organize_task_completed' || data.stop_signal_detected)) {
        if (autoSplitAdvanceInFlight) return true;
        const curTarget = splitState.files[splitState.currentIndex] || { rel_path: '' };
        const baseMsg = String(data.message || (data.task_skipped ? 'スキップして次へ進みます' : '変更不要のため完了として次へ進みます'));
        const notice = curTarget.rel_path ? (baseMsg + ' [' + curTarget.rel_path + ']') : baseMsg;
        if (typeof resetAutoApplyErrorRetries === 'function') resetAutoApplyErrorRetries();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast(notice, false);
        if (typeof advanceOrganizeAfterApply === 'function') {
          advanceOrganizeAfterApply(splitState, notice, false, { markCurrentDirCompleted: true });
          return true;
        }
        clearAutoSplitState();
        syncAutoSplitUiState();
        return true;
      }
      if (data.stop_signal_detected) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止', '適用対象のパッチが見つからないまま完了合図を受信したため停止しました');
        return true;
      }
      return false;
    }
    if (autoSplitAdvanceInFlight) return true;
    const curFile = splitState.files[splitState.currentIndex] || { rel_path: '' };
    if (data.applied) {
      const applyMsgBase = String(data.apply_message || 'aiskel a でパッチを適用しました');
      const applyNotice = curFile.rel_path ? (applyMsgBase + ' [' + curFile.rel_path + ']') : applyMsgBase;
      const applyHasWarn = Boolean(data.apply_test_failed);
      showToast(applyNotice, applyHasWarn);
      if (isOrganize && typeof advanceOrganizeAfterApply === 'function') {
        advanceOrganizeAfterApply(splitState, applyNotice, applyHasWarn);
        return true;
      }
      const nextIndex = splitState.currentIndex + 1;
      if (nextIndex >= splitState.files.length) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 自動分割: 全 ' + splitState.files.length + ' 件の分割・適用が完了しました！', false);
        return true;
      }
      autoSplitAdvanceInFlight = true;
      const nextAllowReorg = resolveCurrentAllowReorganize(splitState);
      const nextState = Object.assign({}, splitState, {
        currentIndex: nextIndex,
        allowReorganize: typeof nextAllowReorg === 'boolean' ? nextAllowReorg : splitState.allowReorganize,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      try {
        dispatchCurrentSplitFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: applyNotice,
            prevApplyIsError: applyHasWarn,
          },
          () => {
            autoSplitAdvanceInFlight = false;
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次対象の引き継ぎ開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '引き継ぎエラー', errMsg, errMsg);
      }
      return true;
    }
    const nextRetry = Number(splitState.applyRetryCount || 0) + 1;
    const detail = data.apply_message || 'パッチの自動適用に失敗しました';
    const errorReport = String(data.apply_error_report || detail);
    const phaseCmd = data.apply_phase === 'organize_policy'
      ? '階層整理ポリシー検証'
      : (data.apply_phase === 'check' ? 'aiskel check' : 'aiskel a');
    if (nextRetry > MAX_AUTO_SPLIT_APPLY_RETRIES) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel ' + modeLabel + '停止 (' + phaseCmd + ' 連続失敗)',
          targetPrefix + curFile.rel_path + '\n' + detail,
          errorReport
        );
      } else {
        showToast('aiskel ' + modeLabel + '停止: ' + detail, true);
      }
      return true;
    }
    const currentAllowReorg = resolveCurrentAllowReorganize(splitState);
    if (isOrganize && !splitState.organizeOptions && currentAllowReorg === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel 階層整理停止 (許可設定 OFF)',
          (curFile.rel_path ? '対象ディレクトリ: ' + curFile.rel_path + '\n' : '') + detail,
          errorReport
        );
      } else {
        showToast('aiskel 階層整理停止: 階層構造・ファイル名変更の許可が OFF です', true);
      }
      return true;
    }
    const nextState = Object.assign({}, splitState, {
      allowReorganize: typeof currentAllowReorg === 'boolean' ? currentAllowReorg : splitState.allowReorganize,
      applyRetryCount: nextRetry,
      updatedAt: Date.now(),
    });
    saveAutoSplitState(nextState);
    syncAutoSplitUiState();
    const orgOpts = isOrganize && splitState.organizeOptions && typeof splitState.organizeOptions === 'object' ? splitState.organizeOptions : null;
    const orgPolicyLines = [];
    if (isOrganize && orgOpts) {
      if (orgOpts.allow_rename === false) orgPolicyLines.push('ファイル名変更（basename変更）は禁止です。');
      if (orgOpts.allow_move === false) orgPolicyLines.push('別ディレクトリへのファイル移動は禁止です。');
      if (orgOpts.allow_split === false) orgPolicyLines.push('不要なファイル分割は行わないでください。');
    }
    const policyLine = isOrganize
      ? (orgOpts
        ? (orgPolicyLines.length ? '制約: ' + orgPolicyLines.join('') : '')
        : (!splitState.allowRename ? '制約: ファイル名変更は不許可です。各ファイルのbasenameは変更せずディレクトリ移動のみを行ってください。' : ''))
      : (currentAllowReorg === false
        ? '制約: 階層移動・ファイル名変更は禁止（RESTRICTED）です。既存ファイルの移動・リネームは行わず、既存構造内で分割を完結させてください。'
        : (splitState.allowReorganize === false && currentAllowReorg === true
          ? '制約更新: 階層移動・ファイル名変更は許可（ALLOWED）に変更されました。必要に応じて責務別サブパッケージ化・移動・リネームを行って構いません。'
          : ''));
    const retryPrompt = [
      '【' + modeLabel + 'モード: ' + phaseCmd + ' エラー修正依頼 (' + nextRetry + '/' + MAX_AUTO_SPLIT_APPLY_RETRIES + ')】',
      targetPrefix + curFile.rel_path,
      policyLine,
      'エラー内容:',
      errorReport,
      '',
      '上記エラーを解消し、未適用の現行コードベースに対して単体でそのまま aiskel a 適用できる完全版パッチ（aiskel a 準拠形式）を再出力してください。',
      '調査が必要な場合は aiskel c -d ...（1行ワンライナー）で該当ファイルを取得してください。',
    ].filter(Boolean).join('\n');
    const fileTag = curFile.rel_path ? (' (' + curFile.rel_path + ')') : '';
    showToast(phaseCmd + ' 失敗' + fileTag + ': ' + detail, true);
    showToast(phaseCmd + ' 失敗のため修正依頼を自動送信します (' + nextRetry + '/' + MAX_AUTO_SPLIT_APPLY_RETRIES + ')', true);
    autoSplitAdvanceInFlight = true;
    const isRetryStateCurrent = () => {
      const raw = readRawAutoSplitState();
      return Boolean(raw && raw.updatedAt === nextState.updatedAt && raw.projectRoot === nextState.projectRoot);
    };
    let retryStarted = false;
    try {
      retryStarted = pasteSplitTextAndAutoRun(
        retryPrompt,
        'SPLIT_RETRY::' + curFile.rel_path + '::' + nextRetry + '::' + Date.now(),
        {
          modeLabel,
          replaceExisting: false,
          isEmptyChat: false,
          resetConsecutiveCounter: true,
          abortIf: () => !isAutoSplitActiveForCurrentProject(),
          onDone: (ok, msg) => {
            autoSplitAdvanceInFlight = false;
            if (!ok) {
              if (!isRetryStateCurrent()) {
                syncAutoSplitUiState();
                return;
              }
              clearAutoSplitState();
              syncAutoSplitUiState();
              notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ送信失敗)', msg || detail, errorReport);
            }
          },
        }
      );
    } catch (err) {
      autoSplitAdvanceInFlight = false;
      const errMsg = (err && err.message) ? String(err.message) : detail;
      if (isRetryStateCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ送信エラー)', errMsg, errorReport);
      }
      return true;
    }
    if (!retryStarted) {
      autoSplitAdvanceInFlight = false;
      if (isRetryStateCurrent()) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel ' + modeLabel + '停止 (リトライ開始失敗)', '修正依頼の貼付タスクを開始できませんでした', errorReport);
      }
    }
    return true;
  }

  window.addEventListener('storage', (ev) => {
    if (!ev || ev.key === AUTO_SPLIT_STORAGE_KEY || ev.key === null) {
      syncAutoSplitUiState();
    }
  });

  function startAutoOrganizeMode(options, done) {
    const finish = () => {
      autoSplitStartInFlight = false;
      if (typeof done === 'function') done();
    };
    if (autoSplitStartInFlight || autoOrganizePromptInFlight) {
      if (typeof done === 'function') done();
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ階層整理を実行できます', true);
      if (typeof done === 'function') done();
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため階層整理モードを開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は階層整理を開始できません', true);
      if (typeof done === 'function') done();
      return;
    }
    const rawSelectedFiles = options && (
      Array.isArray(options.selectedFiles) ? options.selectedFiles
        : (Array.isArray(options.selected_files) ? options.selected_files
          : (Array.isArray(options.targetFiles) ? options.targetFiles
            : (Array.isArray(options.target_files) ? options.target_files : null)))
    );
    const hasSelectedFiles = Array.isArray(rawSelectedFiles);
    const selectedFiles = hasSelectedFiles
      ? rawSelectedFiles
          .map((f) => String((f && typeof f === 'object' ? f.rel_path : f) || '').trim())
          .filter((f) => f.length > 0)
      : null;
    if (!hasSelectedFiles && (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function')) {
      showToast('階層整理対象取得機能が利用できません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (hasSelectedFiles) {
      const canPrompt = hasBindingTransport && typeof bindingTransport.getOrganizeFilePrompt === 'function';
      const canHandoff = (typeof hasHandoffTransport !== 'undefined' && hasHandoffTransport && typeof handoffTransport.createOrganizeFileHandoff === 'function')
        || (hasBindingTransport && typeof bindingTransport.requestOrganizeFileHandoff === 'function');
      if (!canPrompt && !canHandoff) {
        showToast('単一ファイル自動整理機能が利用できません', true);
        if (typeof done === 'function') done();
        return;
      }
    }
    const optNested = options && ((options.organize_options && typeof options.organize_options === 'object' && options.organize_options) || (options.organizeOptions && typeof options.organizeOptions === 'object' && options.organizeOptions)) || null;
    const normOpts = typeof normalizeAutoOrganizeOptions === 'function'
      ? normalizeAutoOrganizeOptions(options)
      : {};
    const rawAllowRename = normOpts.allowRename;
    const rawAllowSplit = normOpts.allowSplit;
    const rawAllowMove = normOpts.allowMove;
    const hasNestedOptions = Boolean(
      optNested && (
        typeof optNested.allow_split === 'boolean' || typeof optNested.allowSplit === 'boolean'
        || typeof optNested.code_split === 'boolean' || typeof optNested.codeSplit === 'boolean'
        || typeof optNested.allow_rename === 'boolean' || typeof optNested.allowRename === 'boolean'
        || typeof optNested.rename_file === 'boolean' || typeof optNested.renameFile === 'boolean'
        || typeof optNested.allow_move === 'boolean' || typeof optNested.allowMove === 'boolean'
        || typeof optNested.change_hierarchy === 'boolean' || typeof optNested.changeHierarchy === 'boolean'
      )
    );
    const hasExplicitOptions = (typeof rawAllowSplit === 'boolean')
      || (typeof rawAllowMove === 'boolean')
      || hasNestedOptions
      || (hasSelectedFiles && typeof rawAllowRename === 'boolean');
    const effAllowSplit = typeof rawAllowSplit === 'boolean' ? rawAllowSplit : false;
    const effAllowRename = typeof rawAllowRename === 'boolean' ? rawAllowRename : false;
    const effAllowMove = typeof rawAllowMove === 'boolean' ? rawAllowMove : false;
    if ((hasExplicitOptions || hasSelectedFiles) && !effAllowSplit && !effAllowRename && !effAllowMove) {
      showToast('自動整理の実行オプションが1つも選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    if (hasSelectedFiles) {
      if (!selectedFiles.length) {
        showToast('実行対象のファイルが1件も選択されていません', true);
        if (typeof done === 'function') done();
        return;
      }
      autoSplitStartInFlight = true;
      const mappedFiles = selectedFiles.map((relPath) => ({ rel_path: relPath }));
      const organizeOptions = {
        allow_split: effAllowSplit,
        allow_rename: effAllowRename,
        allow_move: effAllowMove,
      };
      const nextState = {
        version: 1,
        mode: 'organize',
        organizeTargetKind: 'files',
        allowReorganize: Boolean(effAllowRename || effAllowMove),
        allowRename: effAllowRename,
        allowSplit: effAllowSplit,
        allowMove: effAllowMove,
        organizeOptions,
        projectRoot: String((bindingState && bindingState.projectRoot) || ''),
        active: true,
        files: mappedFiles,
        selectedFiles: selectedFiles.slice(),
        selectedDirs: null,
        currentIndex: 0,
        batchIndexInDir: 1,
        stagnationCount: 0,
        completedDirs: [],
        maxFiles: mappedFiles.length,
        totalTargetFiles: mappedFiles.length,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      };
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      showToast('自動整理を開始します: 選択ファイル ' + mappedFiles.length + '件を1ファイルずつ処理します', false);
      dispatchCurrentOrganizeFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
        if (!ok) {
          clearAutoSplitState();
          syncAutoSplitUiState();
        }
        finish();
      });
      return;
    }
    if (!hasExplicitOptions && bindingState.allowReorganize === false) {
      showToast('階層構造・ファイル名変更の許可が OFF のため階層整理を開始できません（拡張機能の設定で許可してください）', true);
      if (typeof done === 'function') done();
      return;
    }
    const hasSelectedDirs = Boolean(options && Array.isArray(options.selectedDirs));
    const selectedDirs = hasSelectedDirs
      ? options.selectedDirs.map((d) => String(d || '')).filter((d) => d.length > 0)
      : null;
    if (hasSelectedDirs && selectedDirs.length === 0) {
      showToast('実行対象の整理候補が1件も選択されていません', true);
      if (typeof done === 'function') done();
      return;
    }
    autoSplitStartInFlight = true;
    const beginOrganizeScan = (resolvedAllowReorg) => {
      if (!hasExplicitOptions && resolvedAllowReorg !== true) {
        showToast('階層構造・ファイル名変更の許可が OFF のため階層整理を開始できません（拡張機能の設定で許可してください）', true);
        finish();
        return;
      }
      const allowRename = hasExplicitOptions ? effAllowRename : (Boolean(rawAllowRename) && resolvedAllowReorg);
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'organize_targets',
            label: '階層整理スキャン中',
            detail: '過密ディレクトリを解析しています',
          })
        : 0;
      const handleOrganizeTargetsResponse = (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish();
          return;
        }
        if (!hasExplicitOptions && bindingState && bindingState.allowReorganize === false) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('階層構造・ファイル名変更の許可が OFF になったため階層整理を中止しました', true);
          finish();
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.reachable) {
          showToast('VSCodeブリッジへ接続できませんでした', true);
          finish();
          return;
        }
        if (!res.connected || !data.ok) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          showToast('階層整理対象取得エラー: ' + errMsg, true);
          finish();
          return;
        }
        const dirs = Array.isArray(data.dirs) ? data.dirs : [];
        if (!dirs.length) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          showToast('階層整理: 閾値 (' + (data.max_files || 10) + 'ファイル以上) の過密ディレクトリは検出されませんでした', false);
          finish();
          return;
        }
        const totalTargetFiles = Number(
          data.total_target_files || dirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0)
        );
        const topDir = dirs[0] && dirs[0].rel_dir ? String(dirs[0].rel_dir) : '';
        const topCount = dirs[0] && typeof dirs[0].file_count === 'number' ? dirs[0].file_count : 0;
        const renameLabel = allowRename ? 'リネーム許可' : 'リネーム禁止';
        showToast(
          '階層整理対象抽出: 対象ファイル ' + totalTargetFiles + '件 (' + dirs.length + '階層'
            + (topDir ? ' / 最多: ' + topDir + ' ' + topCount + '件' : '') + ' · ' + renameLabel + ')',
          false
        );
        const mappedFiles = dirs.map((d) => ({
          rel_path: String(d.rel_dir || ''),
          file_count: Number(d.file_count || 0),
          total_lines: Number(d.total_lines || 0),
          total_chars: Number(d.total_chars || 0),
        }));
        const nextState = {
          version: 1,
          mode: 'organize',
          allowReorganize: hasExplicitOptions ? Boolean(effAllowRename || effAllowMove) : true,
          allowRename,
          allowSplit: hasExplicitOptions ? effAllowSplit : undefined,
          allowMove: hasExplicitOptions ? effAllowMove : undefined,
          organizeOptions: hasExplicitOptions
            ? { allow_split: effAllowSplit, allow_rename: effAllowRename, allow_move: effAllowMove }
            : undefined,
          projectRoot: String(data.project_root || bindingState.projectRoot || ''),
          active: true,
          files: mappedFiles,
          selectedDirs: hasSelectedDirs ? mappedFiles.map((d) => d.rel_path).filter((d) => d.length > 0) : null,
          currentIndex: 0,
          batchIndexInDir: 1,
          stagnationCount: 0,
          completedDirs: [],
          maxFiles: Number(data.max_files || 10),
          totalTargetFiles,
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveAutoSplitState(nextState);
        syncAutoSplitUiState();
        dispatchCurrentSplitFile(nextState, { allowCurrentEmptyTab: true }, (ok) => {
          if (!ok) {
            clearAutoSplitState();
            syncAutoSplitUiState();
          }
          finish();
        });
      };
      try {
        if (hasSelectedDirs) {
          bindingTransport.getOrganizeTargets({ selected_dirs: selectedDirs }, handleOrganizeTargetsResponse);
        } else {
          bindingTransport.getOrganizeTargets(handleOrganizeTargetsResponse);
        }
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        notifyAutoSplitError('aiskel 階層整理エラー', (err && err.message) ? String(err.message) : '階層整理対象の取得に失敗しました');
        finish();
      }
    };
    try {
      if (hasExplicitOptions) {
        beginOrganizeScan(Boolean(effAllowRename || effAllowMove));
      } else if (typeof bindingState.allowReorganize === 'boolean') {
        beginOrganizeScan(bindingState.allowReorganize);
      } else if (typeof bindingTransport.getAllowReorganize === 'function') {
        bindingTransport.getAllowReorganize((reorgRes) => {
          if (!isMonitoringActive()) {
            finish();
            return;
          }
          if (!reorgRes || !reorgRes.reachable) {
            showToast('VSCodeブリッジへ接続できませんでした', true);
            finish();
            return;
          }
          const reorgData = (reorgRes && reorgRes.data) || {};
          if (!reorgRes.connected) {
            const errMsg = (reorgData && reorgData.message) || reorgRes.error || ('HTTP ' + (reorgRes.status || '?'));
            showToast('階層整理許可設定の取得エラー: ' + errMsg, true);
            finish();
            return;
          }
          const fetchedAllow = typeof reorgData.allow_reorganize === 'boolean'
            ? reorgData.allow_reorganize
            : null;
          if (typeof fetchedAllow === 'boolean' && bindingState) {
            bindingState.allowReorganize = fetchedAllow;
          }
          beginOrganizeScan(fetchedAllow);
        });
      } else {
        beginOrganizeScan(false);
      }
    } catch (err) {
      notifyAutoSplitError('aiskel 階層整理エラー', (err && err.message) ? String(err.message) : '階層整理の開始に失敗しました');
      finish();
    }
  }

  function startAutoOrganizeFileMode(options, done) {
    startAutoOrganizeMode(options, done);
  }

  function advanceOrganizeAfterApply(splitState, applyNotice, applyHasWarn, options) {
    const markCurrentDirCompleted = Boolean(options && options.markCurrentDirCompleted);
    if (splitState && splitState.organizeTargetKind === 'files') {
      const files = Array.isArray(splitState.files) ? splitState.files : [];
      const nextIndex = Math.max(0, Math.floor(Number(splitState.currentIndex || 0))) + 1;
      if (nextIndex >= files.length) {
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 自動整理: 選択された全 ' + files.length + ' ファイルの整理・適用が完了しました！', false);
        return;
      }
      autoSplitAdvanceInFlight = true;
      const nextState = Object.assign({}, splitState, {
        currentIndex: nextIndex,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      try {
        dispatchCurrentOrganizeFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: applyNotice || '',
            prevApplyIsError: Boolean(applyHasWarn),
          },
          (ok) => {
            autoSplitAdvanceInFlight = false;
            if (!ok) {
              clearAutoSplitState();
              syncAutoSplitUiState();
            }
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次ファイルの自動整理開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
      }
      return;
    }
    const curFile = splitState.files[splitState.currentIndex] || { rel_path: '', file_count: 0 };
    const curRelDir = String(curFile.rel_path || '');
    const prevFileCount = Number(curFile.file_count || 0);
    const completedDirs = Array.isArray(splitState.completedDirs) ? splitState.completedDirs.slice() : [];
    const prevBatchIndex = Number(splitState.batchIndexInDir || 1);
    const prevStagnation = Number(splitState.stagnationCount || 0);

    const curAllowReorg = typeof resolveCurrentAllowReorganize === 'function'
      ? resolveCurrentAllowReorganize(splitState)
      : (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
        ? bindingState.allowReorganize
        : null);
    if (!splitState.organizeOptions && curAllowReorg === false) {
      clearAutoSplitState();
      syncAutoSplitUiState();
      showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF になったため停止しました', true);
      return;
    }

    if (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function') {
      clearAutoSplitState();
      syncAutoSplitUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError('aiskel 階層整理停止', '階層整理対象の取得機能が利用できません');
      }
      return;
    }

    autoSplitAdvanceInFlight = true;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'organize_targets',
          label: '階層整理の次ステップ確認中',
          detail: curRelDir || 'ディレクトリ構成を再スキャンしています',
        })
      : 0;
    const hasSelectedDirs = Array.isArray(splitState.selectedDirs);
    if (hasSelectedDirs && splitState.selectedDirs.length === 0) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      autoSplitAdvanceInFlight = false;
      clearAutoSplitState();
      syncAutoSplitUiState();
      return;
    }
    const handleNextOrganizeTargets = (res) => {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      if (!isMonitoringActive()) {
        autoSplitAdvanceInFlight = false;
        const raw = readRawAutoSplitState();
        if (raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot) {
          clearAutoSplitState();
          syncAutoSplitUiState();
          notifyAutoSplitError('aiskel 階層整理停止', 'タブ監視が無効になったため次ステップの確認を中断しました');
        }
        return;
      }
      const activeNow = getActiveAutoSplitStateForCurrentProject();
      if (!activeNow || activeNow.updatedAt !== splitState.updatedAt || !isOrganizeModeState(activeNow)) {
        autoSplitAdvanceInFlight = false;
        return;
      }
      const liveAllowReorg = typeof resolveCurrentAllowReorganize === 'function'
        ? resolveCurrentAllowReorganize(activeNow)
        : (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
          ? bindingState.allowReorganize
          : null);
      if (!activeNow.organizeOptions && liveAllowReorg === false) {
        autoSplitAdvanceInFlight = false;
        clearAutoSplitState();
        syncAutoSplitUiState();
        showToast('aiskel 階層整理: 階層構造・ファイル名変更の許可が OFF になったため停止しました', true);
        return;
      }
      const data = (res && res.data) || {};
      if (!res || !res.connected || !data.ok) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (data && data.message) || (res && res.error) || '次ステップの階層整理対象取得に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (typeof reportBridgeError === 'function') {
          reportBridgeError('aiskel 階層整理エラー', errMsg, errMsg);
        } else {
          showToast('aiskel 階層整理エラー: ' + errMsg, true);
        }
        return;
      }

      const latestDirs = (Array.isArray(data.dirs) ? data.dirs : []).map((d) => ({
        rel_path: String(d.rel_dir || ''),
        file_count: Number(d.file_count || 0),
        total_lines: Number(d.total_lines || 0),
        total_chars: Number(d.total_chars || 0),
      }));

      const sameDirEntry = latestDirs.find((d) => d.rel_path === curRelDir);
      const nextCompletedDirs = completedDirs.slice();
      let nextBatchIndex = 1;
      let nextStagnation = 0;
      let stagnationNotice = '';

      if (markCurrentDirCompleted && curRelDir && !nextCompletedDirs.includes(curRelDir)) {
        // 変更不要完了時は停滞扱いにせず現在ディレクトリを即座に完了済みとする
        nextCompletedDirs.push(curRelDir);
      } else if (sameDirEntry && !nextCompletedDirs.includes(curRelDir)) {
        if (prevFileCount > 0 && sameDirEntry.file_count >= prevFileCount) {
          nextStagnation = prevStagnation + 1;
          if (nextStagnation >= 2) {
            // 直下ファイル数が連続して減らない場合の無限ループを防止
            nextCompletedDirs.push(curRelDir);
            stagnationNotice = '⚠ ' + curRelDir + ' の直下ファイル数が減少しないため次の階層へ進みます';
            showToast(stagnationNotice, true);
          } else {
            nextBatchIndex = prevBatchIndex + 1;
          }
        } else {
          nextBatchIndex = prevBatchIndex + 1;
          nextStagnation = 0;
        }
      } else if (curRelDir && !nextCompletedDirs.includes(curRelDir)) {
        nextCompletedDirs.push(curRelDir);
      }

      let remainingDirs = latestDirs.filter((d) => !nextCompletedDirs.includes(d.rel_path));
      if (!remainingDirs.length) {
        autoSplitAdvanceInFlight = false;
        clearAutoSplitState();
        syncAutoSplitUiState();
        if (stagnationNotice) {
          showToast('aiskel 階層整理: 停滞スキップにより残りの対象ディレクトリがなくなったため終了しました', true);
        } else {
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          showToast('aiskel 階層整理: 全対象ディレクトリの整理・適用が完了しました！', false);
        }
        return;
      }

      if (sameDirEntry && !nextCompletedDirs.includes(curRelDir)) {
        remainingDirs = [sameDirEntry].concat(remainingDirs.filter((d) => d.rel_path !== curRelDir));
      } else {
        nextBatchIndex = 1;
        nextStagnation = 0;
      }

      const totalTargetFiles = remainingDirs.reduce((acc, d) => acc + Number(d.file_count || 0), 0);
      const nextState = Object.assign({}, splitState, {
        files: remainingDirs,
        currentIndex: 0,
        batchIndexInDir: nextBatchIndex,
        stagnationCount: nextStagnation,
        completedDirs: nextCompletedDirs,
        maxFiles: Number(data.max_files || splitState.maxFiles || 10),
        totalTargetFiles,
        applyRetryCount: 0,
        updatedAt: Date.now(),
      });
      saveAutoSplitState(nextState);
      syncAutoSplitUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();

      const combinedNotice = [applyNotice, stagnationNotice].filter(Boolean).join('\n');
      try {
        dispatchCurrentSplitFile(
          nextState,
          {
            allowCurrentEmptyTab: false,
            prevApplyNotice: combinedNotice,
            prevApplyIsError: applyHasWarn || Boolean(stagnationNotice),
          },
          () => {
            autoSplitAdvanceInFlight = false;
          }
        );
      } catch (err) {
        autoSplitAdvanceInFlight = false;
        const errMsg = (err && err.message) ? String(err.message) : '次ステップの引き継ぎ開始に失敗しました';
        clearAutoSplitState();
        syncAutoSplitUiState();
        notifyAutoSplitError('aiskel 階層整理引き継ぎエラー', errMsg, errMsg);
      }
    };
    try {
      if (hasSelectedDirs) {
        bindingTransport.getOrganizeTargets({ selected_dirs: splitState.selectedDirs }, handleNextOrganizeTargets);
      } else {
        bindingTransport.getOrganizeTargets(handleNextOrganizeTargets);
      }
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      autoSplitAdvanceInFlight = false;
      const errMsg = (err && err.message) ? String(err.message) : '次ステップの階層整理対象取得に失敗しました';
      clearAutoSplitState();
      syncAutoSplitUiState();
      notifyAutoSplitError('aiskel 階層整理エラー', errMsg, errMsg);
    }
  }

  let autoOrganizePromptInFlight = false;

  function normalizeAutoOrganizeOptions(rawOptions) {
    const src = rawOptions && typeof rawOptions === 'object' && !Array.isArray(rawOptions) ? rawOptions : {};
    const nested = src.organize_options && typeof src.organize_options === 'object' && !Array.isArray(src.organize_options)
      ? src.organize_options
      : (src.organizeOptions && typeof src.organizeOptions === 'object' && !Array.isArray(src.organizeOptions) ? src.organizeOptions : null);
    const pickBool = (keys) => {
      for (let i = 0; i < keys.length; i += 1) {
        const k = keys[i];
        if (typeof src[k] === 'boolean') return src[k];
      }
      if (nested) {
        for (let i = 0; i < keys.length; i += 1) {
          const k = keys[i];
          if (typeof nested[k] === 'boolean') return nested[k];
        }
      }
      return undefined;
    };
    const allowSplit = pickBool(['allow_split', 'allowSplit', 'code_split', 'codeSplit']);
    const allowRename = pickBool(['allow_rename', 'allowRename', 'rename_file', 'renameFile']);
    const allowMove = pickBool(['allow_move', 'allowMove', 'change_hierarchy', 'changeHierarchy']);
    const allowReorg = pickBool(['allow_reorganize', 'allowReorganize']);
    return { allowSplit, allowRename, allowMove, allowReorg };
  }

  function buildAutoOrganizePromptRequestPayload(options) {
    const src = options && typeof options === 'object' && !Array.isArray(options) ? options : {};
    const norm = normalizeAutoOrganizeOptions(src);
    const payload = {};
    if (typeof norm.allowSplit === 'boolean') payload.allow_split = norm.allowSplit;
    if (typeof norm.allowRename === 'boolean') payload.allow_rename = norm.allowRename;
    if (typeof norm.allowMove === 'boolean') payload.allow_move = norm.allowMove;
    if (typeof norm.allowSplit === 'boolean' && typeof norm.allowRename === 'boolean' && typeof norm.allowMove === 'boolean') {
      payload.organize_options = {
        allow_split: norm.allowSplit,
        allow_rename: norm.allowRename,
        allow_move: norm.allowMove,
      };
    }
    if (typeof norm.allowReorg === 'boolean') {
      payload.allow_reorganize = norm.allowReorg;
    } else if (payload.organize_options) {
      payload.allow_reorganize = Boolean(norm.allowRename || norm.allowMove);
    } else if (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean') {
      payload.allow_reorganize = bindingState.allowReorganize;
    }
    const targetFile = src.target_file || src.targetFile;
    if (typeof targetFile === 'string' && targetFile.trim()) {
      payload.target_file = targetFile.trim();
    }
    const rawSelected = src.selected_files || src.selectedFiles || src.target_files || src.targetFiles;
    if (Array.isArray(rawSelected)) {
      payload.selected_files = rawSelected.map((f) => String(f || '').trim()).filter((f) => f.length > 0);
    }
    const rawIndex = typeof src.file_index === 'number' ? src.file_index : src.fileIndex;
    if (typeof rawIndex === 'number' && Number.isFinite(rawIndex) && rawIndex >= 1) {
      payload.file_index = Math.floor(rawIndex);
    }
    const rawTotal = typeof src.total_files === 'number' ? src.total_files : src.totalFiles;
    if (typeof rawTotal === 'number' && Number.isFinite(rawTotal) && rawTotal >= 1) {
      payload.total_files = Math.floor(rawTotal);
    }
    return payload;
  }

  function dispatchCurrentOrganizeFile(splitState, opts, done) {
    const finish = (ok, message) => {
      if (typeof done === 'function') done(Boolean(ok), message || '');
    };
    if (!splitState || !Array.isArray(splitState.files) || !splitState.files.length) {
      finish(false, '自動整理対象ファイル情報が不正です');
      return;
    }
    const fileIndex = Math.max(0, Math.floor(Number(splitState.currentIndex || 0)));
    const curEntry = splitState.files[fileIndex];
    const targetFile = String((curEntry && typeof curEntry === 'object' ? curEntry.rel_path : curEntry) || '').trim();
    if (!targetFile) {
      finish(false, '自動整理対象ファイルパスが不正です');
      return;
    }
    const isStateStillCurrent = () => {
      const raw = typeof readRawAutoSplitState === 'function' ? readRawAutoSplitState() : null;
      return Boolean(raw && raw.updatedAt === splitState.updatedAt && raw.projectRoot === splitState.projectRoot);
    };
    const selectedFiles = splitState.files
      .map((f) => String((f && typeof f === 'object' ? f.rel_path : f) || '').trim())
      .filter((f) => f.length > 0);
    const totalFiles = selectedFiles.length || splitState.files.length;
    const rawOrgOpts = splitState.organizeOptions || {
      allow_split: Boolean(splitState.allowSplit),
      allow_rename: Boolean(splitState.allowRename),
      allow_move: Boolean(splitState.allowMove),
    };
    const reqPayload = buildAutoOrganizePromptRequestPayload({
      organize_options: rawOrgOpts,
      target_file: targetFile,
      selected_files: selectedFiles,
      file_index: fileIndex + 1,
      total_files: totalFiles,
    });
    const canReuse = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
    const useCurrentTab = Boolean(opts && opts.allowCurrentEmptyTab) && canReuse;
    if (useCurrentTab) {
      if (!hasBindingTransport || typeof bindingTransport.getOrganizeFilePrompt !== 'function') {
        const msg = '単一ファイル自動整理プロンプト取得機能が利用できません';
        notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
        finish(false, msg);
        return;
      }
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'organize_file_prompt',
            label: '自動整理 (' + (fileIndex + 1) + '/' + totalFiles + ')',
            detail: targetFile + ' の整理プロンプトを生成しています',
          })
        : 0;
      try {
        bindingTransport.getOrganizeFilePrompt(reqPayload, (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          if (!isMonitoringActive()) {
            if (isStateStillCurrent()) {
              notifyAutoSplitError('aiskel 自動整理停止', 'タブ監視が無効になったためプロンプト取得を中断しました');
            }
            finish(false, '');
            return;
          }
          if (!isStateStillCurrent()) {
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            finish(false, '');
            return;
          }
          const data = (res && res.data) || {};
          if (!res || !res.reachable || !res.connected || !data.ok || !data.combined_text) {
            const errMsg = (data && data.message) || (res && res.error) || '単一ファイル自動整理プロンプトの取得に失敗しました';
            notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
            finish(false, errMsg);
            return;
          }
          if (typeof pasteSplitTextAndAutoRun !== 'function') {
            const msg = 'チャット欄への自動送信機能が利用できません';
            notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
            finish(false, msg);
            return;
          }
          const prevOverride = autoRunUserOverride;
          autoRunUserOverride = true;
          if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          const started = pasteSplitTextAndAutoRun(
            data.combined_text,
            'ORGANIZE_FILE::' + fileIndex + '::' + targetFile + '::' + Date.now(),
            {
              modeLabel: '自動整理 (' + (fileIndex + 1) + '/' + totalFiles + ')',
              replaceExisting: true,
              isEmptyChat: true,
              resetConsecutiveCounter: fileIndex === 0,
              abortIf: () => typeof isAutoSplitActiveForCurrentProject === 'function' && !isAutoSplitActiveForCurrentProject(),
              onDone: (ok, msg) => {
                if (!ok) {
                  autoRunUserOverride = prevOverride;
                  if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
                  if (isStateStillCurrent() && msg) {
                    notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
                  }
                } else {
                  showToast('aiskel 自動整理 (' + (fileIndex + 1) + '/' + totalFiles + '): ' + targetFile + ' を送信しました', false);
                }
                finish(ok, msg);
              },
            }
          );
          if (!started) {
            autoRunUserOverride = prevOverride;
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            const msg = 'チャット欄への自動整理プロンプト送信を開始できませんでした';
            notifyAutoSplitError('aiskel 自動整理エラー', msg, msg);
            finish(false, msg);
          }
        });
      } catch (err) {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        const errMsg = (err && err.message) ? String(err.message) : '単一ファイル自動整理プロンプトの取得に失敗しました';
        notifyAutoSplitError('aiskel 自動整理エラー', errMsg, errMsg);
        finish(false, errMsg);
      }
      return;
    }
    const handoffFn = (typeof hasHandoffTransport !== 'undefined' && hasHandoffTransport && typeof handoffTransport.createOrganizeFileHandoff === 'function')
      ? handoffTransport.createOrganizeFileHandoff
      : ((hasBindingTransport && typeof bindingTransport.requestOrganizeFileHandoff === 'function') ? bindingTransport.requestOrganizeFileHandoff : null);
    if (typeof handoffFn !== 'function') {
      const msg = '単一ファイル自動整理の新規タブ引き継ぎ機能が利用できません';
      notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', msg, msg);
      finish(false, msg);
      return;
    }
    const dispatchSiteMeta = buildDispatchSiteMetadata(window.location.href);
    const handoffPayload = Object.assign({}, reqPayload, {
      source_site: dispatchSiteMeta.source_site,
      source_url: dispatchSiteMeta.source_url,
      tab_url: dispatchSiteMeta.tab_url,
      new_chat_url: dispatchSiteMeta.new_chat_url,
      source_command_notice: opts && opts.prevApplyNotice ? String(opts.prevApplyNotice) : '',
      source_command_is_error: Boolean(opts && opts.prevApplyIsError),
    });
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'organize_file_handoff',
          label: '自動整理 (' + (fileIndex + 1) + '/' + totalFiles + ')',
          detail: targetFile + ' の次タブ引き継ぎを準備しています',
        })
      : 0;
    try {
      handoffFn(handoffPayload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          if (isStateStillCurrent()) {
            notifyAutoSplitError('aiskel 自動整理停止', 'タブ監視が無効になったため次ファイルへの引き継ぎを中断しました');
          }
          finish(false, 'タブ監視が無効になったため引き継ぎを中断しました');
          return;
        }
        if (!isStateStillCurrent()) {
          if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok) {
          const errMsg = (data && data.message) || (res && res.error) || '次ファイルの自動整理引き継ぎに失敗しました';
          notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel 自動整理 (' + (fileIndex + 1) + '/' + totalFiles + '): ' + targetFile + ' を新タブで開始します', false);
        finish(true, '');
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '次ファイルの自動整理引き継ぎに失敗しました';
      notifyAutoSplitError('aiskel 自動整理引き継ぎエラー', errMsg, errMsg);
      finish(false, errMsg);
    }
  }

  function runAutoOrganizePromptRequest(optionsOrDone, maybeDone, modeConfig) {
    const hasOptions = typeof optionsOrDone === 'object' && optionsOrDone !== null;
    const opts = hasOptions ? optionsOrDone : {};
    const done = hasOptions ? maybeDone : optionsOrDone;
    const insertOnly = Boolean(modeConfig && modeConfig.insertOnly);
    let settled = false;
    const finish = (ok, message, releaseLock, data) => {
      if (settled) return;
      settled = true;
      if (releaseLock) {
        autoOrganizePromptInFlight = false;
      }
      if (typeof done === 'function') done(Boolean(ok), message || '', data || null);
    };
    if (autoOrganizePromptInFlight || autoSplitStartInFlight) {
      finish(false, '自動整理を実行中です', false, null);
      return;
    }
    if (!bindingState || !bindingState.connected) {
      showToast('VSCodeブリッジへ接続されていないため自動整理を実行できません', true);
      finish(false, 'VSCodeブリッジへ接続されていません', false, null);
      return;
    }
    if (!insertOnly && !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ自動整理を実行できます', true);
      finish(false, 'VSCodeと紐づけ中のタブでのみ実行できます', false, null);
      return;
    }
    if (!hasBindingTransport || typeof bindingTransport.getAutoOrganizePrompt !== 'function') {
      showToast('自動整理プロンプト取得機能が利用できません', true);
      finish(false, '自動整理プロンプト取得機能が利用できません', false, null);
      return;
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      showToast('aiskel 新規タブ引き継ぎ処理中のため開始をスキップしました', true);
      finish(false, '新規タブ引き継ぎ処理中のためスキップしました', false, null);
      return;
    }
    if (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) {
      finish(false, '送信前の挿入処理を実行中です', false, null);
      return;
    }
    if (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) {
      finish(false, '要約とプロンプトを挿入中です', false, null);
      return;
    }
    if (!insertOnly && typeof isConfigInferActiveForCurrentProject === 'function' && isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードの実行中は自動整理を開始できません', true);
      finish(false, '設定推論モードの実行中です', false, null);
      return;
    }
    if (!insertOnly && typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
      showToast('別の自動整理モードがすでに実行中です', true);
      finish(false, '別の自動整理モードが実行中です', false, null);
      return;
    }
    const reqPayload = buildAutoOrganizePromptRequestPayload(opts);
    autoOrganizePromptInFlight = true;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'auto_organize_prompt',
          label: '自動整理プロンプト生成 (aiskel)',
          detail: 'オプションに応じた整理プロンプトを準備しています',
        })
      : 0;
    try {
      bindingTransport.getAutoOrganizePrompt(reqPayload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        // 未紐づけタブでも挿入専用(insertOnly)は許可し、開始(start)のみ監視有効を必須とする
        if (!insertOnly && !isMonitoringActive()) {
          finish(false, 'タブ監視が無効になったため中断しました', true, null);
          return;
        }
        if (insertOnly && (!bindingState || !bindingState.connected)) {
          finish(false, 'VSCodeブリッジへの接続が切断されました', true, null);
          return;
        }
        if (!res || !res.reachable) {
          showToast('VSCodeブリッジへ接続できませんでした', true);
          finish(false, 'VSCodeブリッジへ接続できませんでした', true, null);
          return;
        }
        const data = res.data || {};
        if (!res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          showToast('自動整理プロンプト取得エラー: ' + errMsg, true);
          finish(false, errMsg, true, data);
          return;
        }
        const forceAutoRun = opts.autoRun === true || opts.auto_run === true;
        const disableAutoRun = insertOnly || opts.autoRun === false || opts.auto_run === false;
        const canAutoRun = !disableAutoRun
          && typeof pasteSplitTextAndAutoRun === 'function'
          && typeof autoRunAllowed !== 'undefined' && autoRunAllowed
          && (forceAutoRun || (typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled()));
        if (canAutoRun) {
          const prevOverride = autoRunUserOverride;
          if (forceAutoRun) {
            autoRunUserOverride = true;
            if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
          }
          const isEmptyChat = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
          const started = pasteSplitTextAndAutoRun(
            data.combined_text,
            'AUTO_ORGANIZE::' + Date.now(),
            {
              modeLabel: '自動整理',
              replaceExisting: Boolean(opts.replaceExisting || isEmptyChat),
              isEmptyChat,
              resetConsecutiveCounter: true,
              onDone: (ok, msg) => {
                if (!ok && forceAutoRun) {
                  autoRunUserOverride = prevOverride;
                  if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
                }
                if (ok) {
                  showToast('aiskel 自動整理プロンプトを送信しました', false);
                } else if (msg) {
                  showToast('aiskel 自動整理: ' + msg, true);
                }
                finish(ok, msg, true, data);
              },
            }
          );
          if (!started) {
            if (forceAutoRun) {
              autoRunUserOverride = prevOverride;
              if (typeof syncAutoSplitUiState === 'function') syncAutoSplitUiState();
            }
            finish(false, 'チャット欄への自動整理プロンプト送信を開始できませんでした', true, data);
          }
          return;
        }
        if (typeof pasteSummaryAndPromptToChat !== 'function') {
          showToast('チャット欄への挿入処理を実行できませんでした', true);
          finish(false, 'チャット欄への挿入処理を実行できませんでした', true, data);
          return;
        }
        const pasted = pasteSummaryAndPromptToChat(data.combined_text, {
          onDone: (ok, msg) => {
            finish(ok, msg, true, data);
          },
        });
        if (!pasted) {
          finish(false, 'チャット欄への挿入を開始できませんでした', true, data);
        }
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
      const errMsg = (err && err.message) ? String(err.message) : '自動整理プロンプトの取得に失敗しました';
      showToast('自動整理エラー: ' + errMsg, true);
      finish(false, errMsg, true, null);
    }
  }

  function insertAutoOrganizePrompt(optionsOrDone, maybeDone) {
    runAutoOrganizePromptRequest(optionsOrDone, maybeDone, { insertOnly: true });
  }

  function startAutoOrganizePromptMode(optionsOrDone, maybeDone) {
    runAutoOrganizePromptRequest(optionsOrDone, maybeDone, { insertOnly: false });
  }

  const CONFIG_INFER_STORAGE_KEY = 'aiskel_config_infer_state_v1';
  const MAX_CONFIG_INFER_APPLY_RETRIES = 2;
  const CONFIG_INFER_STALE_MS = 12 * 60 * 60 * 1000;
  let configInferStartInFlight = false;

  function readRawConfigInferState() {
    try {
      const raw = window.localStorage.getItem(CONFIG_INFER_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || parsed.version !== 1 || !parsed.active) return null;
      const updatedAt = Number(parsed.updatedAt || 0);
      if (!updatedAt || (Date.now() - updatedAt) > CONFIG_INFER_STALE_MS) {
        window.localStorage.removeItem(CONFIG_INFER_STORAGE_KEY);
        return null;
      }
      return parsed;
    } catch (_e) {
      return null;
    }
  }

  function saveConfigInferState(state) {
    try {
      window.localStorage.setItem(CONFIG_INFER_STORAGE_KEY, JSON.stringify(state));
    } catch (_e) {}
  }

  function clearConfigInferState() {
    try {
      window.localStorage.removeItem(CONFIG_INFER_STORAGE_KEY);
    } catch (_e) {}
  }

  function getActiveConfigInferStateForCurrentProject() {
    const state = readRawConfigInferState();
    if (!state) return null;
    if (!bindingState || !bindingState.connected || !bindingState.projectRoot) return null;
    if (state.projectRoot !== bindingState.projectRoot) return null;
    return state;
  }

  function isConfigInferActiveForCurrentProject() {
    return Boolean(getActiveConfigInferStateForCurrentProject());
  }

  function getConfigInferSummaryForUi() {
    const state = getActiveConfigInferStateForCurrentProject();
    if (!state) {
      return {
        configInferActive: false,
        configInferTargetFile: '',
      };
    }
    return {
      configInferActive: true,
      configInferTargetFile: String(state.targetFile || 'ai_meta/config.json'),
    };
  }

  function syncConfigInferUiState() {
    const summary = getConfigInferSummaryForUi();
    bindingState = Object.assign({}, bindingState, summary, {
      autoRunEnabled: isAutoRunEffectiveEnabled(),
    });
    if (bindingUi && typeof bindingUi.render === 'function') {
      bindingUi.render(bindingState);
    }
  }

  function startConfigInferMode(done) {
    const finish = (ok, message) => {
      configInferStartInFlight = false;
      if (typeof done === 'function') done(Boolean(ok), message || '');
    };
    if (configInferStartInFlight) {
      if (typeof done === 'function') done(false, '設定推論を開始中です');
      return;
    }
    if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
      showToast('VSCodeと紐づけ中のタブでのみ設定推論を実行できます', true);
      if (typeof done === 'function') done(false, 'VSCodeと紐づけ中のタブでのみ実行できます');
      return;
    }
    if (!autoRunAllowed) {
      showToast('自動送信が無効化されているため設定推論を開始できません', true);
      if (typeof done === 'function') done(false, '自動送信が無効化されています');
      return;
    }
    if (isConfigInferActiveForCurrentProject()) {
      showToast('設定推論モードはすでに実行中です', true);
      if (typeof done === 'function') done(false, '設定推論モードはすでに実行中です');
      return;
    }
    if (typeof isAutoSplitActiveForCurrentProject === 'function' && isAutoSplitActiveForCurrentProject()) {
      showToast('自動整理モードの実行中は設定推論を開始できません', true);
      if (typeof done === 'function') done(false, '自動整理モードの実行中です');
      return;
    }
    const useCurrentTab = typeof canReuseCurrentTabForSplitStart === 'function' && canReuseCurrentTabForSplitStart();
    if (useCurrentTab) {
      if (!hasBindingTransport || typeof bindingTransport.getConfigPrompt !== 'function') {
        showToast('設定推論プロンプト取得機能が利用できません', true);
        if (typeof done === 'function') done(false, '設定推論プロンプト取得機能が利用できません');
        return;
      }
      configInferStartInFlight = true;
      showToast('aiskel を実行して要約と ai_meta/config.json を準備しています...', false);
      const trackId = typeof beginTrackedCommand === 'function'
        ? beginTrackedCommand({
            kind: 'config_prompt',
            label: 'aiskel 設定推論準備中',
            detail: 'ai_meta/config.json',
          })
        : 0;
      bindingTransport.getConfigPrompt({}, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok || !data.combined_text) {
          const errMsg = (data && data.message) || (res && res.error) || '設定推論プロンプトの取得に失敗しました';
          reportBridgeError('aiskel 設定推論エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const targetFile = String(data.target_file || 'ai_meta/config.json');
        const nextState = {
          version: 1,
          projectRoot: String(bindingState.projectRoot || ''),
          active: true,
          targetFile,
          applyRetryCount: 0,
          updatedAt: Date.now(),
        };
        saveConfigInferState(nextState);
        const prevOverride = autoRunUserOverride;
        autoRunUserOverride = true;
        syncConfigInferUiState();
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel 設定推論を開始します: ' + targetFile, false);
        const started = pasteSplitTextAndAutoRun(
          data.combined_text,
          'CONFIG_INFER_START::' + targetFile + '::' + Date.now(),
          {
            replaceExisting: true,
            isEmptyChat: true,
            resetConsecutiveCounter: true,
            modeLabel: '設定推論',
            abortIf: () => !isConfigInferActiveForCurrentProject(),
            onDone: (ok, message) => {
              if (!ok) {
                autoRunUserOverride = prevOverride;
                clearConfigInferState();
                syncConfigInferUiState();
              }
              finish(ok, message);
            },
          }
        );
        if (!started) {
          autoRunUserOverride = prevOverride;
          clearConfigInferState();
          syncConfigInferUiState();
          finish(false, '貼付タスクの開始に失敗しました');
        }
      });
      return;
    }
    if (!hasHandoffTransport || typeof handoffTransport.createConfigHandoff !== 'function') {
      showToast('新規タブでの設定推論引き継ぎ機能が利用できません', true);
      if (typeof done === 'function') done(false, '新規タブ引き継ぎ機能が利用できません');
      return;
    }
    configInferStartInFlight = true;
    showToast('aiskel を実行して要約と ai_meta/config.json を準備しています...', false);
    const nextState = {
      version: 1,
      projectRoot: String(bindingState.projectRoot || ''),
      active: true,
      targetFile: 'ai_meta/config.json',
      applyRetryCount: 0,
      updatedAt: Date.now(),
    };
    saveConfigInferState(nextState);
    syncConfigInferUiState();
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'config_handoff',
          label: 'aiskel 設定推論引き継ぎ中',
          detail: 'ai_meta/config.json',
        })
      : 0;
    const dispatchSiteMeta = buildDispatchSiteMetadata(window.location.href);
    handoffTransport.createConfigHandoff(
      {
        source_site: dispatchSiteMeta.source_site,
        source_url: dispatchSiteMeta.source_url,
        tab_url: dispatchSiteMeta.tab_url,
        new_chat_url: dispatchSiteMeta.new_chat_url,
      },
      (res) => {
        if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
        if (!isMonitoringActive()) {
          clearConfigInferState();
          syncConfigInferUiState();
          finish(false, '');
          return;
        }
        const data = (res && res.data) || {};
        if (!res || !res.connected || !data.ok) {
          const errMsg = (data && data.message) || (res && res.error) || '新規タブでの設定推論開始に失敗しました';
          clearConfigInferState();
          syncConfigInferUiState();
          reportBridgeError('aiskel 設定推論エラー', errMsg, errMsg);
          finish(false, errMsg);
          return;
        }
        const saved = readRawConfigInferState();
        if (saved && data.target_file) {
          saved.targetFile = String(data.target_file);
          saved.updatedAt = Date.now();
          saveConfigInferState(saved);
          syncConfigInferUiState();
        }
        if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
        showToast('aiskel 設定推論 (' + String(data.target_file || 'ai_meta/config.json') + ') を新タブで開始します', false);
        finish(true, '');
      }
    );
  }

  function stopConfigInferMode(done) {
    configInferStartInFlight = false;
    clearConfigInferState();
    clearAutoRunTimer();
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask({ notifyAbort: true });
    }
    syncConfigInferUiState();
    showToast('aiskel 設定推論モードを停止しました', false);
    if (typeof done === 'function') done();
  }

  function handleConfigInferTerminalApplyResult(data) {
    const inferState = getActiveConfigInferStateForCurrentProject();
    if (!inferState || !data) return false;
    const targetFile = String(inferState.targetFile || 'ai_meta/config.json');
    if (!data.apply_attempted) {
      if (data.stop_signal_detected) {
        clearConfigInferState();
        syncConfigInferUiState();
        if (typeof reportBridgeError === 'function') {
          reportBridgeError('aiskel 設定推論停止', '適用対象のパッチが見つからないまま完了合図を受信したため停止しました');
        } else {
          showToast('aiskel 設定推論停止: 適用対象パッチなし', true);
        }
        return true;
      }
      return false;
    }
    if (data.applied) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof clearErrorPanel === 'function') clearErrorPanel();
      const applyMsg = String(data.apply_message || 'aiskel a で設定を更新しました');
      showToast(applyMsg + ' [' + targetFile + ']', false);
      return true;
    }
    const nextRetry = Number(inferState.applyRetryCount || 0) + 1;
    const detail = data.apply_message || '設定ファイルの自動適用に失敗しました';
    const errorReport = String(data.apply_error_report || detail);
    const phaseCmd = data.apply_phase === 'config_policy'
      ? '設定ファイル検証'
      : (data.apply_phase === 'check' ? 'aiskel check' : 'aiskel a');
    if (nextRetry > MAX_CONFIG_INFER_APPLY_RETRIES) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError(
          'aiskel 設定推論停止 (' + phaseCmd + ' 連続失敗)',
          '対象ファイル: ' + targetFile + '\n' + detail,
          errorReport
        );
      } else {
        showToast('aiskel 設定推論停止: ' + detail, true);
      }
      return true;
    }
    const nextState = Object.assign({}, inferState, {
      applyRetryCount: nextRetry,
      updatedAt: Date.now(),
    });
    saveConfigInferState(nextState);
    syncConfigInferUiState();
    const retryPrompt = [
      '【設定推論モード: ' + phaseCmd + ' エラー修正依頼 (' + nextRetry + '/' + MAX_CONFIG_INFER_APPLY_RETRIES + ')】',
      '対象ファイル: ' + targetFile,
      'エラー内容:',
      errorReport,
      '',
      '上記エラーを解消し、' + targetFile + ' のみを対象としてそのまま aiskel a 適用できる有効なJSONパッチ（aiskel a 準拠形式）を再出力してください。',
    ].join('\n');
    showToast(phaseCmd + ' 失敗 (' + targetFile + '): ' + detail, true);
    showToast(phaseCmd + ' 失敗のため修正依頼を自動送信します (' + nextRetry + '/' + MAX_CONFIG_INFER_APPLY_RETRIES + ')', true);
    const retryStarted = pasteSplitTextAndAutoRun(
      retryPrompt,
      'CONFIG_INFER_RETRY::' + targetFile + '::' + nextRetry + '::' + Date.now(),
      {
        replaceExisting: false,
        isEmptyChat: false,
        resetConsecutiveCounter: true,
        modeLabel: '設定推論',
        abortIf: () => !isConfigInferActiveForCurrentProject(),
        onDone: (ok, msg) => {
          if (!ok) {
            if (!readRawConfigInferState()) {
              syncConfigInferUiState();
              return;
            }
            clearConfigInferState();
            syncConfigInferUiState();
            if (typeof reportBridgeError === 'function') {
              reportBridgeError('aiskel 設定推論停止 (リトライ送信失敗)', msg || detail, errorReport);
            }
          }
        },
      }
    );
    if (!retryStarted) {
      clearConfigInferState();
      syncConfigInferUiState();
      if (typeof reportBridgeError === 'function') {
        reportBridgeError('aiskel 設定推論停止 (リトライ送信失敗)', detail, errorReport);
      }
    }
    return true;
  }

  window.addEventListener('storage', (ev) => {
    if (ev && ev.key === CONFIG_INFER_STORAGE_KEY) {
      syncConfigInferUiState();
    }
  });

  const AUTO_RUN_NEW_TAB_AUTH_TIMEOUT_MS = 20000;
  const AUTO_RUN_NEW_TAB_AUTH_STABLE_MS = 800;
  const AUTO_RUN_GEMINI_EXCLUDED_SELECTOR = typeof COMPOSER_EXCLUDED_SELECTOR === 'string'
    ? COMPOSER_EXCLUDED_SELECTOR
    : 'ms-chat-turn, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, user-query, model-response, bard-sidenav, header, nav, aside, [role="dialog"], [role="toolbar"], [data-aiskel-ui="true"]';

  const AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR = '.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols';

  function isAutoRunOutsideComposerChatHistory(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign')
    );
  }

  function isGeminiAutoRunContext() {
    if (document.querySelector('ms-run-button, ms-prompt-box, ms-chat-turn, ms-account-switcher, ms-model-selector')) return false;
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof hasGeminiDomElements === 'function' && hasGeminiDomElements()) {
      return true;
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    const host = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (host.includes('gemini.google.com')) return true;
    return Boolean(
      document.querySelector(
        'input-area-v2, input-container, chat-app, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, bard-mode-switcher, bard-sidenav, user-query, model-response, #chat-history, infinite-scroller[data-test-id="chat-history-container"]'
      )
    );
  }

  function isAutoRunIconHidden(icon, stopAtEl) {
    if (!icon || icon.isConnected === false) return true;
    if (icon.nodeType !== 1) return false;
    // mat-iconはaria-hidden="true"を標準付与するためCSS非表示とhidden属性のみ検査する
    let cur = icon;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return true;
      if (typeof window.getComputedStyle === 'function') {
        try {
          const st = window.getComputedStyle(cur);
          const isZeroOpacity = Boolean(st && st.opacity !== '' && st.opacity != null && Number(st.opacity) === 0);
          if (
            st &&
            (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              st.visibility === 'collapse' ||
              (isZeroOpacity && st.pointerEvents === 'none')
            )
          ) {
            return true;
          }
        } catch (_e) {}
      } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')) {
        return true;
      }
      if (cur === stopAtEl) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isAutoRunIconVisible(icon, stopAtEl) {
    if (!icon || icon.isConnected === false) return false;
    if (typeof isIconElementVisible === 'function') {
      return Boolean(isIconElementVisible(icon, stopAtEl));
    }
    return !isAutoRunIconHidden(icon, stopAtEl);
  }

  function getGeminiActionIconKind(icon) {
    if (!icon || icon.nodeType !== 1) return '';
    if (icon.matches && icon.matches('.stop-icon')) return 'stop';
    const fontIcon = icon.getAttribute
      ? String(icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase()
      : '';
    const iconText = String(icon.textContent || '').trim().toLowerCase();
    // クラス再利用でfonticonのみstop/micへ切り替わる構成を優先判定する
    if (
      fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
      iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
    ) {
      return 'stop';
    }
    if (
      fontIcon === 'mic' || fontIcon === 'mic_none' || fontIcon === 'settings_voice' || fontIcon === 'keyboard_voice' ||
      iconText === 'mic' || iconText === 'mic_none' || iconText === 'settings_voice' || iconText === 'keyboard_voice'
    ) {
      return 'mic';
    }
    if (fontIcon === 'send' || iconText === 'send') return 'send';
    if (icon.matches && icon.matches('.send-button-icon, .send-icon')) return 'send';
    return '';
  }

  function isGeminiMicButtonElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container, button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) {
      return true;
    }
    if (el.closest && el.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) {
      return true;
    }
    let hasVisibleMicIcon = false;
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR);
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, el)) continue;
        const kind = getGeminiActionIconKind(icon);
        if (kind === 'send' || kind === 'stop') return false;
        if (kind === 'mic') hasVisibleMicIcon = true;
      }
    }
    if (hasVisibleMicIcon) return true;
    const label = el.getAttribute
      ? String(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-tooltip') || el.getAttribute('mattooltip') || '').trim().toLowerCase()
      : '';
    if (
      label &&
      (
        label.includes('送信') ||
        label === 'send' ||
        label.includes('send prompt') ||
        label.includes('send message') ||
        label === '停止' ||
        label === 'stop' ||
        label.includes('停止') ||
        label.includes('stop generating') ||
        label.includes('stop response')
      )
    ) {
      return false;
    }
    if (
      label &&
      (
        label.includes('マイク') ||
        label.includes('音声入力') ||
        label.includes('microphone') ||
        label.includes('voice input') ||
        label.includes('dictat')
      )
    ) {
      return true;
    }
    // .persistent-mic配下の送信・停止ボタンが親クラスだけで誤除外されるのを防止
    if (el.matches && el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) {
      return false;
    }
    if (el.matches && el.matches('.persistent-mic')) return true;
    if (el.closest && el.closest('.persistent-mic')) return true;
    return Boolean(typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(el));
  }

  function isAutoRunElementExplicitlyHidden(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true')) {
        return true;
      }
      if (typeof window.getComputedStyle === 'function') {
        try {
          const st = window.getComputedStyle(cur);
          const isZeroOpacity = Boolean(st && st.opacity !== '' && st.opacity != null && Number(st.opacity) === 0);
          if (
            st &&
            (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              st.visibility === 'collapse' ||
              (isZeroOpacity && st.pointerEvents === 'none')
            )
          ) {
            return true;
          }
        } catch (_e) {}
      } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isAutoRunElementVisible(el) {
    if (!el || el.nodeType !== 1 || el.isConnected === false || isAutoRunElementExplicitlyHidden(el)) return false;
    if (typeof isElementVisible === 'function') return Boolean(isElementVisible(el));
    return true;
  }

  function hasVisibleGeminiMicButton() {
    const mics = document.querySelectorAll(
      'speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container button, button.mic-button, button.speech_dictation_mic_button, .persistent-mic, .persistent-mic button, [data-test-id*="mic"], input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]'
    );
    for (const mic of mics) {
      if (mic.closest && mic.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
      if (isAutoRunOutsideComposerChatHistory(mic)) continue;
      if (!isGeminiMicButtonElement(mic)) continue;
      if (isAutoRunElementVisible(mic)) return true;
    }
    return false;
  }

  function findFallbackGeminiSendButton() {
    const selectors = [
      'input-area-v2 .send-button-container button.send-button',
      'input-container .send-button-container button.send-button',
      '.lm-input-redesign .send-button-container button.send-button',
      '.input-area-container .send-button-container button.send-button',
      'input-area-v2 button.send-button, input-container button.send-button, .input-area-container button.send-button, .lm-input-redesign button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.input-area-container .send-button-container button, .input-area-container .send-button-container [role="button"]',
      '.lm-input-redesign .send-button-container button, .lm-input-redesign .send-button-container [role="button"]',
      'input-area-v2 button[data-test-id="send-button"], input-area-v2 button[data-test-id="stop-button"], input-container button[data-test-id="send-button"], input-container button[data-test-id="stop-button"], .input-area-container button[data-test-id="send-button"], .input-area-container button[data-test-id="stop-button"], .lm-input-redesign button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="stop-button"]',
      'button.send-button, [role="button"].send-button',
      '.send-button-container button, .send-button-container [role="button"]',
      'button[data-test-id="send-button"], [role="button"][data-test-id="send-button"], button[data-test-id="stop-button"], [role="button"][data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="プロンプトを送信"], .lm-input-redesign button[aria-label*="プロンプトを送信"]',
      'input-area-v2 button[aria-label*="送信"], input-container button[aria-label*="送信"], .input-area-container button[aria-label*="送信"], .lm-input-redesign button[aria-label*="送信"]',
      'input-area-v2 button[aria-label*="Send message" i], input-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send message" i], .lm-input-redesign button[aria-label*="Send message" i]',
      'input-area-v2 button[aria-label*="Send prompt" i], input-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label*="Send prompt" i], .lm-input-redesign button[aria-label*="Send prompt" i]',
      'input-area-v2 button[aria-label="Send" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label="Send" i], .lm-input-redesign button[aria-label="Send" i]',
      'button[aria-label*="プロンプトを送信"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send message" i]',
      'button[aria-label="Send" i]',
    ];
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      let menuFallback = null;
      for (const cand of candidates) {
        if (!cand || cand.nodeType !== 1) continue;
        if (cand.closest && cand.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
        if (isAutoRunOutsideComposerChatHistory(cand)) continue;
        if (isGeminiMicButtonElement(cand)) continue;
        if (!isAutoRunElementVisible(cand)) continue;
        const hasNonMenu = typeof isNonMenuActionButton === 'function'
          ? isNonMenuActionButton(cand)
          : (!cand.getAttribute('aria-haspopup') || cand.getAttribute('aria-haspopup') === 'false');
        if (hasNonMenu) return cand;
        if (!menuFallback) menuFallback = cand;
      }
      if (menuFallback) return menuFallback;
    }
    const composerBtns = document.querySelectorAll(
      'input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]'
    );
    for (const btn of composerBtns) {
      if (!btn || btn.nodeType !== 1) continue;
      if (btn.closest && btn.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
      if (isAutoRunOutsideComposerChatHistory(btn)) continue;
      if (isGeminiMicButtonElement(btn)) continue;
      if (!isAutoRunElementVisible(btn)) continue;
      const hasNonMenu = typeof isNonMenuActionButton === 'function'
        ? isNonMenuActionButton(btn)
        : (!btn.getAttribute('aria-haspopup') || btn.getAttribute('aria-haspopup') === 'false');
      if (!hasNonMenu) continue;
      const icons = btn.querySelectorAll ? btn.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR) : [];
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, btn)) continue;
        const kind = getGeminiActionIconKind(icon);
        if (kind === 'send' || kind === 'stop') return btn;
      }
    }
    return null;
  }

  function hasGeminiAutoRunStopSignal(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) return true;
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR);
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, el)) continue;
        if (getGeminiActionIconKind(icon) === 'stop') return true;
      }
    }
    const label = (
      (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('mattooltip') || el.getAttribute('data-tooltip'))) ||
      ''
    ).trim().toLowerCase();
    return Boolean(
      label &&
      (
        label === 'stop' ||
        label === '停止' ||
        label.includes('stop response') ||
        label.includes('stop generating') ||
        label.includes('回答を停止') ||
        label.includes('生成を停止') ||
        label.includes('応答を停止')
      )
    );
  }

  function resolveAutoRunButtonTarget() {
    const isGemini = isGeminiAutoRunContext();
    let runBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
    // Gemini未入力時の音声入力ボタンや非表示残骸を送信ボタンとして誤認しないよう除外する
    if (runBtn && isGemini && (isGeminiMicButtonElement(runBtn) || !isAutoRunElementVisible(runBtn))) {
      runBtn = null;
    }
    if (!runBtn && isGemini) {
      runBtn = findFallbackGeminiSendButton();
    }
    if (runBtn && runBtn.closest) {
      const clickable = runBtn.closest('button, [role="button"]');
      if (clickable) {
        if (isGemini && isGeminiMicButtonElement(clickable)) {
          runBtn = null;
        } else {
          runBtn = clickable;
        }
      }
    }
    const runHost = runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button') || runBtn)
      : runBtn;
    return { runBtn, runHost, isGemini };
  }

  function isAutoRunButtonDisabled(runBtn, runHost) {
    if (!runBtn || !runHost) return true;
    if (typeof isRunButtonDisabled === 'function') {
      if (isRunButtonDisabled(runHost) || isRunButtonDisabled(runBtn)) return true;
    }
    const sendContainer = runBtn.closest ? runBtn.closest('.send-button-container') : null;
    return Boolean(
      runBtn.disabled ||
      (runBtn.hasAttribute && runBtn.hasAttribute('disabled')) ||
      (runBtn.getAttribute && runBtn.getAttribute('aria-disabled') === 'true') ||
      (runBtn.classList && runBtn.classList.contains('disabled')) ||
      (sendContainer && sendContainer.getAttribute && sendContainer.getAttribute('aria-disabled') === 'true')
    );
  }

  function hasAutoRunStopSignal(runBtn, runHost) {
    if (!runBtn || !runHost) return false;
    // hasRunButtonStopSignalはGeminiの.stopやfonticon="stop"を拾わないため先行検査する
    if (hasGeminiAutoRunStopSignal(runBtn) || (runHost !== runBtn && hasGeminiAutoRunStopSignal(runHost))) {
      return true;
    }
    if (typeof hasRunButtonStopSignal === 'function') {
      return Boolean(hasRunButtonStopSignal(runBtn, runHost));
    }
    return false;
  }

  function isAutoRunButtonSendable(runBtn, runHost, isGemini) {
    if (!runBtn || !runHost) return false;
    if (runBtn.isConnected === false) return false;
    if (!isAutoRunElementVisible(runBtn)) return false;
    if (isGemini && isGeminiMicButtonElement(runBtn)) return false;
    if (hasAutoRunStopSignal(runBtn, runHost)) return false;
    if (isAutoRunButtonDisabled(runBtn, runHost)) return false;
    if (isGemini) {
      const popupAttr = runBtn.getAttribute ? runBtn.getAttribute('aria-haspopup') : '';
      return !popupAttr || popupAttr === 'false';
    }
    if (typeof isSendableRunButton === 'function') {
      return Boolean(isSendableRunButton(runBtn, runHost));
    }
    return true;
  }

  function isAutoRunReadinessReady(readiness, runBtn, runHost, isGemini) {
    if (!readiness) return true;
    if (isReadinessReadyToSubmit(readiness)) return true;
    if (hasBlockingAuthOrInitReadiness(readiness)) return false;
    if (readiness.composerReady === false) return false;
    // readiness側がボタン未検出・無効判定でもフォールバック解決で送信可能ならクリック送信へ繋ぐ
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    const buttonOnlyReasons = [
      'run_button_missing',
      'send_button_missing',
      'run_button_disabled',
      'send_button_disabled',
      'run_button_not_sendable',
      'send_button_not_sendable',
    ];
    const onlyButtonReason = reasons.length > 0
      ? reasons.every((r) => buttonOnlyReasons.includes(r))
      : readiness.ready !== false;
    return Boolean(onlyButtonReason && runBtn && runHost && isAutoRunButtonSendable(runBtn, runHost, isGemini));
  }

  function normalizeAutoRunPromptInput(el) {
    if (!el || el.nodeType !== 1) return null;
    const resolved = typeof resolvePromptEditableTarget === 'function'
      ? resolvePromptEditableTarget(el)
      : el;
    if (!resolved || resolved.nodeType !== 1) return null;
    if (resolved.matches && (resolved.matches('.ql-clipboard') || (resolved.closest && resolved.closest('.ql-clipboard')))) {
      return null;
    }
    const tagName = (resolved.tagName || '').toUpperCase();
    const isContainerWrapper = Boolean(
      tagName !== 'TEXTAREA' &&
      tagName !== 'INPUT' &&
      !resolved.isContentEditable &&
      resolved.matches &&
      resolved.matches('rich-textarea, .ql-container, input-area-v2, input-container, .input-area-container, .text-input-field, .lm-input-redesign')
    );
    if (isContainerWrapper) {
      const innerSelectors = [
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
        '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[contenteditable="true"]:not(.ql-clipboard)',
        '[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      let firstCandidate = null;
      for (const sel of innerSelectors) {
        const inners = resolved.querySelectorAll ? resolved.querySelectorAll(sel) : [];
        for (const inner of inners) {
          if (!inner || inner.nodeType !== 1) continue;
          if (inner.matches && inner.matches('.ql-clipboard')) continue;
          if (inner.closest && inner.closest('.ql-clipboard')) continue;
          if (inner.matches && inner.matches('rich-textarea') && !inner.isContentEditable) continue;
          if (isUsableAutoRunPromptInput(inner)) return inner;
          if (!firstCandidate) firstCandidate = inner;
        }
      }
      return firstCandidate;
    }
    return resolved;
  }

  function isUsableAutoRunPromptInput(node) {
    if (!node || node.nodeType !== 1 || node.isConnected === false) return false;
    if (node.closest && node.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR + ', .ql-clipboard')) return false;
    if (isAutoRunOutsideComposerChatHistory(node)) return false;
    if (node.matches && node.matches('.ql-clipboard')) return false;
    if (node.matches && node.matches('rich-textarea') && !node.isContentEditable) return false;
    if (node.disabled || node.readOnly) return false;
    if (node.getAttribute && (node.getAttribute('contenteditable') === 'false' || node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) return false;
    return isAutoRunElementVisible(node);
  }

  function findAutoRunPromptInputElement() {
    if (typeof findPromptInputElement === 'function') {
      const el = normalizeAutoRunPromptInput(findPromptInputElement());
      if (isUsableAutoRunPromptInput(el)) return el;
    }
    const selectors = [
      'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.lm-input-redesign rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.lm-input-redesign .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.input-area-container rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
      '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
      'ms-prompt-box textarea',
      'textarea',
      '[contenteditable="true"][role="textbox"]:not(.ql-clipboard)',
      '[contenteditable]:not([contenteditable="false"])[role="textbox"]:not(.ql-clipboard)',
    ];
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const rawNode of nodes) {
        const node = normalizeAutoRunPromptInput(rawNode);
        if (isUsableAutoRunPromptInput(node)) return node;
      }
    }
    return null;
  }

  function describeReadinessBlockReason(readiness) {
    if (!readiness) return '';
    if (readiness.hasAuthError && readiness.authErrorMessage) {
      return '認証または権限エラーを検出しました: ' + readiness.authErrorMessage;
    }
    const isGemini = isGeminiAutoRunContext();
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    if (reasons.includes('auth_redirect')) return 'Google認証リダイレクトの完了を待機しています';
    if (reasons.includes('sign_in_required')) return 'Googleアカウントへのサインインが必要です';
    if (reasons.includes('authuser_mismatch')) return 'URL指定アカウントとログイン中アカウントが一致しません';
    if (reasons.includes('account_loading') || reasons.includes('account_unconfirmed')) {
      return 'タブのアカウント認証確定を待機しています';
    }
    if (reasons.includes('model_loading') || reasons.includes('model_unready')) {
      return 'モデルの初期化完了を待機しています';
    }
    if (reasons.includes('page_loading') || reasons.includes('document_loading')) {
      return isGemini
        ? 'Geminiのページ初期ロード完了を待機しています'
        : 'Google AI Studioのページ初期ロード完了を待機しています';
    }
    if (reasons.includes('invalid_route')) return 'プロンプト画面への遷移完了を待機しています';
    if (reasons.includes('composer_unready')) return 'プロンプト入力欄の準備完了を待機しています';
    if (reasons.includes('run_button_missing') || reasons.includes('send_button_missing')) {
      return isGemini ? '送信ボタンの表示を待機しています' : 'Runボタンの表示を待機しています';
    }
    if (readiness.inferring) return '推論処理の完了を待機しています';
    if (readiness.attachmentLoading) return '添付メディアの処理完了を待機しています';
    if (!readiness.sendableRunButton) {
      return isGemini ? '送信ボタンが送信可能になるのを待機しています' : 'Runボタンが送信可能になるのを待機しています';
    }
    return 'ページ初期化完了を待機しています';
  }

  function isReadinessReadyToSubmit(readiness) {
    if (!readiness) return true;
    return Boolean(readiness.ready && readiness.canSendNow);
  }

  function hasBlockingAuthOrInitReadiness(readiness, options) {
    if (!readiness) return false;
    const opts = options || {};
    if (readiness.hasAuthError || readiness.pageLoading || readiness.inferring || readiness.attachmentLoading) {
      return true;
    }
    const reasons = Array.isArray(readiness.reasons) ? readiness.reasons : [];
    // Runボタン検出失敗やdisabled時はOS Ctrl+Enterフォールバックで救済するため除外
    const blockingReasons = [
      'document_loading',
      'auth_redirect',
      'invalid_route',
      'sign_in_required',
      'auth_or_permission_error',
      'authuser_mismatch',
      'account_loading',
      'account_unconfirmed',
      'model_loading',
      'model_unready',
      'page_loading',
    ];
    if (!opts.allowUnreadyComposer) {
      blockingReasons.push('composer_unready');
    }
    return reasons.some((r) => blockingReasons.includes(r));
  }

  function stripAutoRunInvisibleChars(text) {
    if (typeof stripInvisiblePromptChars === 'function') {
      return stripInvisiblePromptChars(text);
    }
    return String(text || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '').trim();
  }

  function isAutoRunQuillEditorElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && (el.matches('.ql-clipboard') || (el.closest && el.closest('.ql-clipboard')))) {
      return false;
    }
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') return false;
    if (tag === 'RICH-TEXTAREA' && !el.isContentEditable) return false;
    return Boolean(
      (el.classList && el.classList.contains('ql-editor')) ||
      (el.closest && el.closest('rich-textarea'))
    );
  }

  function getAutoRunQuillEditorText(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.matches && (el.matches('.ql-clipboard') || (el.closest && el.closest('.ql-clipboard')))) {
      return '';
    }
    const raw = typeof getEditableInputText === 'function'
      ? getEditableInputText(el)
      : (typeof el.innerText === 'string' && el.innerText.length > 0 ? el.innerText : (el.textContent || ''));
    return stripAutoRunInvisibleChars(raw);
  }

  function isAutoRunQuillPlaceholderOnly(el, cleanText) {
    if (!el || (el.nodeType !== undefined && el.nodeType !== 1)) return !cleanText;
    if (!cleanText) return true;
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, cleanText);
    }
    const _phClean = (val) => String(val || '').replace(/[\u00AD\u200B-\u200F\u2060\uFEFF]/g, '');
    const _phNorm = (val) => _phClean(val).replace(/[\s\u00A0\u3000]+/g, ' ').trim().toLowerCase();
    const _phKey = (val) => _phNorm(val).replace(/([^\x00-\x7F])\s+([A-Za-z0-9])/g, '$1$2').replace(/([A-Za-z0-9])\s+([^\x00-\x7F])/g, '$1$2');
    const _normText = _phNorm(cleanText);
    if (!_normText) return true;
    const _target = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    const _isElemLike = (node) => Boolean(node && (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function')));
    if (!_isElemLike(_target)) return false;
    const _isGeminiNode = (node) => Boolean(
      _isElemLike(node) && (
        (node.classList && (node.classList.contains('ql-editor') || node.classList.contains('ql-blank'))) ||
        (typeof node.matches === 'function' && node.matches('rich-textarea')) ||
        (typeof node.closest === 'function' && node.closest('rich-textarea, input-area-v2, .input-area-container, input-container'))
      )
    );
    const _isBlankQuill = Boolean(_target.classList && _target.classList.contains('ql-blank'));
    const _isGeminiCtx = _isGeminiNode(_target) || _isGeminiNode(el);
    const _candidates = [];
    const _pushAttr = (node, attr) => {
      if (!node || typeof node.getAttribute !== 'function') return;
      const val = node.getAttribute(attr);
      if (val) _candidates.push(val);
    };
    const _nodes = [_target];
    if (el && el !== _target) _nodes.push(el);
    const _richHost = typeof _target.closest === 'function' ? _target.closest('rich-textarea') : null;
    if (_richHost && !_nodes.includes(_richHost)) _nodes.push(_richHost);
    for (const _node of _nodes) {
      _pushAttr(_node, 'placeholder');
      _pushAttr(_node, 'data-placeholder');
      _pushAttr(_node, 'aria-placeholder');
      if (_isBlankQuill || _isGeminiCtx) _pushAttr(_node, 'aria-label');
    }
    if (_isBlankQuill || _isGeminiCtx) {
      for (const _ph of ["Gemini に相談", "Geminiに相談", "Ask Gemini", "Gemini へのプロンプトを入力", "Enter a prompt here"]) _candidates.push(_ph);
    }
    const _textKey = _phKey(_normText);
    return _candidates.some((_ph) => {
      const _candNorm = _phNorm(_ph);
      if (!_candNorm) return false;
      if (_normText === _candNorm) return true;
      const _candKey = _phKey(_candNorm);
      return Boolean(_candKey && _textKey === _candKey);
    });
  }

  function getAutoRunPromptInputSnapshot(runBtn) {
    const inputEl = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    const primaryAnchor = runBtn || inputEl;
    let snap = typeof getPromptInputSnapshot === 'function'
      ? getPromptInputSnapshot(primaryAnchor)
      : null;
    // runBtn起点でコンテナを特定できない新UI配置では.ql-editor起点で補完する
    if (runBtn && inputEl && inputEl !== runBtn && typeof getPromptInputSnapshot === 'function' && (!snap || !snap.hasContainer)) {
      const inputSnap = getPromptInputSnapshot(inputEl);
      if (inputSnap && (inputSnap.hasContainer || inputSnap.hasContent)) {
        snap = inputSnap;
      }
    }
    const isQuill = isAutoRunQuillEditorElement(inputEl);
    if (!snap) {
      if (!inputEl) {
        return {
          hasContainer: false,
          hasContent: false,
          hasText: false,
          hasChips: false,
          text: '',
          chipCount: 0,
          chipSignature: '0::',
          isAttachmentLoading: false,
        };
      }
      const cleanInputText = isQuill
        ? getAutoRunQuillEditorText(inputEl)
        : stripAutoRunInvisibleChars(typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const hasInputText = isQuill
        ? !isAutoRunQuillPlaceholderOnly(inputEl, cleanInputText)
        : cleanInputText.length > 0;
      return {
        hasContainer: true,
        hasContent: hasInputText,
        hasText: hasInputText,
        hasChips: false,
        text: hasInputText ? cleanInputText : '',
        chipCount: 0,
        chipSignature: '0::',
        isAttachmentLoading: false,
      };
    }
    let effectiveSnap = snap;
    const chipCount = typeof effectiveSnap.chipCount === 'number' ? effectiveSnap.chipCount : 0;
    const cleanSnapText = typeof effectiveSnap.text === 'string' ? stripAutoRunInvisibleChars(effectiveSnap.text) : '';
    if (effectiveSnap.hasContent && typeof effectiveSnap.text === 'string' && !cleanSnapText && chipCount === 0) {
      effectiveSnap = Object.assign({}, effectiveSnap, { hasContent: false, hasText: false, text: '' });
    }
    if (isQuill) {
      const quillCleanText = getAutoRunQuillEditorText(inputEl);
      const quillEmpty = isAutoRunQuillPlaceholderOnly(inputEl, quillCleanText);
      // .lm-input-redesign配下で送信後に空欄化した場合もhasContainerを維持する
      if (!effectiveSnap.hasContainer) {
        effectiveSnap = Object.assign({}, effectiveSnap, { hasContainer: true });
      }
      if (!quillEmpty && (!effectiveSnap.hasContent || !cleanSnapText)) {
        return Object.assign({}, effectiveSnap, {
          hasContainer: true,
          hasContent: true,
          hasText: true,
          text: quillCleanText,
        });
      }
      if (effectiveSnap.hasContent && chipCount === 0 && cleanSnapText) {
        const snapMatchesPlaceholder = isAutoRunQuillPlaceholderOnly(inputEl, cleanSnapText);
        let snapFromClipboardHelper = false;
        if (quillEmpty && inputEl.parentElement) {
          const scope = (inputEl.closest && inputEl.closest('rich-textarea, .ql-container, input-area-v2, input-container, .input-area-container, .lm-input-redesign')) || inputEl.parentElement;
          const clipEl = scope && scope.querySelector ? scope.querySelector('.ql-clipboard') : null;
          if (clipEl) {
            const clipClean = stripAutoRunInvisibleChars(clipEl.textContent || '');
            if (clipClean && clipClean === cleanSnapText) {
              snapFromClipboardHelper = true;
            }
          }
        }
        if (snapMatchesPlaceholder || snapFromClipboardHelper) {
          return Object.assign({}, effectiveSnap, { hasContent: false, hasText: false, text: '' });
        }
      }
      return effectiveSnap;
    }
    if (inputEl && !effectiveSnap.hasContainer) {
      const cleanInputText = stripAutoRunInvisibleChars(typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const hasInputText = cleanInputText.length > 0;
      return Object.assign({}, effectiveSnap, {
        hasContainer: true,
        hasContent: hasInputText || chipCount > 0,
        hasText: hasInputText,
        text: hasInputText ? cleanInputText : '',
      });
    }
    return effectiveSnap;
  }

  function nudgeGeminiComposerForSendButton(ctxSnapshot) {
    if (!ctxSnapshot || ctxSnapshot.geminiSendButtonNudged) return false;
    const inputEl = typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    if (!isAutoRunQuillEditorElement(inputEl)) return false;
    const cleanText = getAutoRunQuillEditorText(inputEl);
    if (isAutoRunQuillPlaceholderOnly(inputEl, cleanText)) return false;
    ctxSnapshot.geminiMissingSendButtonPolls = (ctxSnapshot.geminiMissingSendButtonPolls || 0) + 1;
    const hasStaleBlankClass = Boolean(inputEl.classList && inputEl.classList.contains('ql-blank'));
    if (!hasStaleBlankClass && ctxSnapshot.geminiMissingSendButtonPolls < 2) return false;
    ctxSnapshot.geminiSendButtonNudged = true;
    // Gemini新UIで貼付後も送信ボタン未描画・無効のままの場合に1回だけ入力同期を補完する
    if (hasStaleBlankClass) {
      inputEl.classList.remove('ql-blank');
    }
    try {
      inputEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, composed: true, inputType: 'insertText', data: null }));
    } catch (_e) {
      try {
        inputEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      } catch (_e2) {}
    }
    try {
      inputEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    } catch (_e) {}
    return true;
  }

  function clearAutoRunTimer() {
    if (autoRunTimer !== null) {
      window.clearTimeout(autoRunTimer);
      autoRunTimer = null;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
      osTriggerRunInFlight = false;
    }
    autoRunDeadline = 0;
    pendingAutoRunContext = null;
    lastAutoRunDiagReason = '';
  }

  function isPasteReflectedForContext(ctxSnapshot, snap) {
    if (!ctxSnapshot || !snap || !snap.hasContent) return false;
    const cleanSnapText = stripAutoRunInvisibleChars(snap.text);
    const chipCount = typeof snap.chipCount === 'number' ? snap.chipCount : 0;
    const hasTextContent = cleanSnapText.length > 0;
    const hasChipContent = chipCount > 0;
    if (typeof snap.text === 'string' && !hasTextContent && !hasChipContent) return false;
    // waitAndPasteText側でDOM挿入後の内容一致を検証済みの場合、置換前後長差に依存せず反映済とする
    if (ctxSnapshot.domPasteVerified) return true;
    const pasteDetected = pasteEventSeq > ctxSnapshot.pasteSeqBefore;
    const cleanBeforeText = stripAutoRunInvisibleChars(ctxSnapshot.inputTextBefore);
    const chipCountBefore = typeof ctxSnapshot.chipCountBefore === 'number' ? ctxSnapshot.chipCountBefore : 0;
    const textUpdated = cleanSnapText !== cleanBeforeText && hasTextContent;
    const chipUpdated = snap.chipSignature !== ctxSnapshot.chipSignatureBefore && chipCount > chipCountBefore;
    if (pasteDetected && (textUpdated || chipUpdated)) return true;
    // 短文貼付でファイル化されず入力欄へテキスト反映された場合も確実に自動送信へ繋ぐ
    if (ctxSnapshot.responsePasted) {
      const hasExplicitZeroChipsBefore = typeof ctxSnapshot.chipCountBefore === 'number' && ctxSnapshot.chipCountBefore === 0;
      const wasEmptyBefore = !ctxSnapshot.hadContentBefore || (!cleanBeforeText && hasExplicitZeroChipsBefore);
      if (wasEmptyBefore && (hasTextContent || hasChipContent)) return true;
      if (chipUpdated) return true;
      if (textUpdated && cleanSnapText.length > cleanBeforeText.length) return true;
    }
    return false;
  }

  function hasRunStartedForContext(ctxSnapshot) {
    if (isInferring() || wasInferring) return true;
    if (isGeminiAutoRunContext() && typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal()) {
      return true;
    }
    const curTurn = getTurnContext();
    if (curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore) return true;
    const { runBtn, runHost } = resolveAutoRunButtonTarget();
    if (runBtn && runHost && hasAutoRunStopSignal(runBtn, runHost)) return true;
    const curSnap = getAutoRunPromptInputSnapshot(runBtn);
    if (curSnap.hasContainer && !curSnap.hasContent) return true;
    return false;
  }

  function hasMatchingRefWithIntactContent(ctxSnapshot, el) {
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    const idx = refs.indexOf(el);
    if (idx === -1) return false;
    // AngularによるDOM要素再利用での誤昇格を防ぐため内容署名も突合する
    return buildModelTurnsContentSignature([el]) === (sigs[idx] || '');
  }

  function hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn) {
    if (!curTurn) return false;
    // 新規チャット引き継ぎ時はAI応答ターン0件の初期状態も同一スレッドとして扱う
    if (
      ctxSnapshot.isNewChatHandoff &&
      !(ctxSnapshot.modelTurnRefs || []).length &&
      ctxSnapshot.userTurnCountBefore === 0
    ) {
      return !curTurn.modelTurns.length && curTurn.userTurnCount === 0;
    }
    // クリーンアップでThought等のモデルターンが全削除されたスレッドを誤中断させない
    if (ctxSnapshot.allowEmptyModelTurnsAfterCleanup && !(ctxSnapshot.modelTurnRefs || []).length) {
      return !curTurn.modelTurns.length && curTurn.userTurnCount <= ctxSnapshot.userTurnCountBefore;
    }
    if (!curTurn.modelTurns.length) return false;
    if (curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore) return false;
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    // 仮想スクロールで先頭ターンが欠落しても残存ターンの内容一致なら同一と判定
    if (refs.length > 0 && curTurn.modelTurns.every((el) => hasMatchingRefWithIntactContent(ctxSnapshot, el))) {
      if (curTurn.modelTurns.some((el) => Boolean(sigs[refs.indexOf(el)]))) {
        return true;
      }
    }
    return Boolean(ctxSnapshot.modelContentSig) && buildModelContentSignature(curTurn) === ctxSnapshot.modelContentSig;
  }

  function isThreadUrlCompatibleForSnapshot(ctxSnapshot, canPromote) {
    const beforeLoc = parseThreadLocation(ctxSnapshot.resolvedUrl || ctxSnapshot.url);
    const currentLoc = parseThreadLocation(window.location.href);
    if (!beforeLoc || !currentLoc) {
      return window.location.href === ctxSnapshot.url;
    }
    if (beforeLoc.origin !== currentLoc.origin || !currentLoc.isPromptRoute) {
      return false;
    }
    const isUnresolvedNewChatAccount = Boolean(
      ctxSnapshot &&
      ctxSnapshot.isNewChatHandoff &&
      beforeLoc.isNewChat &&
      !beforeLoc.accountPrefix
    );
    const accountPrefixChanged = beforeLoc.accountPrefix !== currentLoc.accountPrefix;
    if (accountPrefixChanged) {
      // 新タブで/prompts/new_chatから/u/<n>/prompts/new_chat等へアカウント解決された初回遷移のみ追従する
      const canAdoptResolvedAccount = isUnresolvedNewChatAccount && Boolean(currentLoc.accountPrefix) && (currentLoc.isNewChat || canPromote);
      if (!canAdoptResolvedAccount) {
        return false;
      }
    }
    const authUserChanged = Boolean(beforeLoc.authUser && currentLoc.authUser && beforeLoc.authUser !== currentLoc.authUser);
    if (authUserChanged) {
      const bothEmailAuthUsers = beforeLoc.authUser.indexOf('@') !== -1 && currentLoc.authUser.indexOf('@') !== -1;
      const canAdoptNumericAuthSwitch = !bothEmailAuthUsers && isUnresolvedNewChatAccount && Boolean(currentLoc.accountPrefix) && (currentLoc.isNewChat || canPromote);
      if (!canAdoptNumericAuthSwitch) {
        return false;
      }
    }
    if (!beforeLoc.isNewChat) {
      return currentLoc.threadKey === beforeLoc.threadKey;
    }
    if (currentLoc.isNewChat) {
      if (accountPrefixChanged || authUserChanged) {
        ctxSnapshot.resolvedUrl = window.location.href;
      }
      return true;
    }
    // 新規チャット自動保存による/prompts/<id>昇格のみ許可し以後はロック
    if (canPromote) {
      ctxSnapshot.resolvedUrl = window.location.href;
      return true;
    }
    return false;
  }

  function isAutoRunThreadIntact(ctxSnapshot) {
    const curTurn = getTurnContext();
    const sameTurn = hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn);
    if (!sameTurn) return false;
    return isThreadUrlCompatibleForSnapshot(ctxSnapshot, sameTurn);
  }

  function hasAnyConversationTurnInDom(curTurn) {
    if (curTurn && (curTurn.userTurnCount > 0 || (curTurn.modelTurns && curTurn.modelTurns.length > 0))) {
      return true;
    }
    if (typeof getAllCleanupConversationTurns === 'function') {
      return getAllCleanupConversationTurns().length > 0;
    }
    if (document.querySelector('ms-chat-turn')) return true;
    return Array.from(document.querySelectorAll('user-query, model-response')).some(
      (el) => !(el.closest && el.closest('[data-aiskel-ui="true"]'))
    );
  }

  function isAutoRunPostSubmitThreadIntact(ctxSnapshot) {
    const refs = ctxSnapshot.modelTurnRefs || [];
    const sigs = ctxSnapshot.modelTurnSigs || [];
    const curTurn = getTurnContext();
    if (
      (ctxSnapshot.isNewChatHandoff && !refs.length && ctxSnapshot.userTurnCountBefore === 0) ||
      (ctxSnapshot.allowEmptyModelTurnsAfterCleanup && !refs.length)
    ) {
      const hasNewChatActivity =
        curTurn.userTurnCount > ctxSnapshot.userTurnCountBefore || isInferring() || wasInferring || !curTurn.modelTurns.length;
      if (!isThreadUrlCompatibleForSnapshot(ctxSnapshot, hasNewChatActivity)) {
        return false;
      }
      return hasNewChatActivity || hasAnyConversationTurnInDom(curTurn);
    }
    const hasConnectedIntactRef = refs.some((el, idx) => (
      el && el.isConnected && Boolean(sigs[idx]) && buildModelTurnsContentSignature([el]) === sigs[idx]
    ));
    const hasMatchingTurn = hasConnectedIntactRef || hasSameModelTurnsForSnapshot(ctxSnapshot, curTurn);
    if (!isThreadUrlCompatibleForSnapshot(ctxSnapshot, hasMatchingTurn)) {
      return false;
    }
    if (hasMatchingTurn) return true;
    return hasAnyConversationTurnInDom(curTurn);
  }

  function tryGeminiEnterFallback(ctxSnapshot, reasonPrefix) {
    if (!isMonitoringActive()) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    if (readiness && hasBlockingAuthOrInitReadiness(readiness)) {
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        reasonPrefix + '\n認証・ページ初期化が完了していないためEnter送信を抑止しました: ' + describeReadinessBlockReason(readiness)
      );
      return;
    }
    if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブのためEnter送信フォールバックを中止しました。');
        return;
      }
    }
    const inputEl = findAutoRunPromptInputElement();
    if (!inputEl) {
      if (typeof hasTriggerRunTransport !== 'undefined' && hasTriggerRunTransport && document.hasFocus() && document.visibilityState === 'visible') {
        executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix + '\n入力欄未検出のためOS送信へフォールバック');
        return;
      }
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nプロンプト入力欄が見つからないためEnter送信できませんでした'
      );
      return;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
    }
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if ((typeof pendingCopyResponseSubmit === 'undefined' || !pendingCopyResponseSubmit) && typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    if (inputEl.classList && inputEl.classList.contains('ql-editor') && inputEl.classList.contains('ql-blank')) {
      const cleanText = typeof getAutoRunQuillEditorText === 'function' ? getAutoRunQuillEditorText(inputEl) : '';
      if (typeof isAutoRunQuillPlaceholderOnly === 'function' && !isAutoRunQuillPlaceholderOnly(inputEl, cleanText)) {
        inputEl.classList.remove('ql-blank');
      }
    }
    if (typeof inputEl.focus === 'function') {
      try { inputEl.focus(); } catch (_e) {}
    }
    const keyInit = {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
      which: 13,
      charCode: 13,
      view: typeof window !== 'undefined' ? window : undefined,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    try {
      const downNotCanceled = inputEl.dispatchEvent(new KeyboardEvent('keydown', keyInit));
      if (downNotCanceled) {
        inputEl.dispatchEvent(new KeyboardEvent('keypress', keyInit));
      }
      inputEl.dispatchEvent(new KeyboardEvent('keyup', keyInit));
    } catch (err) {
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nEnter送信フォールバックに失敗しました: ' + (err && err.message ? err.message : String(err))
      );
      return;
    }
    osTriggerRunInFlight = true;
    autoRunVerifyTimer = window.setTimeout(() => {
      autoRunVerifyTimer = null;
      osTriggerRunInFlight = false;
      if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        return;
      }
      if (!hasRunStartedForContext(ctxSnapshot)) {
        if (typeof hasTriggerRunTransport !== 'undefined' && hasTriggerRunTransport && document.hasFocus() && document.visibilityState === 'visible') {
          executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix + '\nDOM Enter送信後に推論開始を検出できなかったためOS送信へフォールバック');
          return;
        }
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        reportBridgeError(
          'aiskel 自動Run送信エラー',
          reasonPrefix + '\nEnter送信フォールバック後も推論開始を確認できませんでした（手動で送信を押してください）'
        );
      } else if (ctxSnapshot.commandOk) {
        clearErrorPanel();
      }
    }, AUTO_RUN_VERIFY_DELAY_MS);
  }

  function executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix) {
    if (!isMonitoringActive()) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    if (readiness && hasBlockingAuthOrInitReadiness(readiness)) {
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        reasonPrefix + '\n認証・ページ初期化が完了していないためCtrl+Enter送信を抑止しました: ' + describeReadinessBlockReason(readiness)
      );
      return;
    }
    if (!hasTriggerRunTransport) {
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError(
        'aiskel 自動Run送信エラー',
        reasonPrefix + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
      );
      return;
    }
    if (!document.hasFocus() || document.visibilityState !== 'visible') {
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブのためCtrl+Enterフォールバックを中止しました。');
      return;
    }
    if (autoRunVerifyTimer !== null) {
      window.clearTimeout(autoRunVerifyTimer);
      autoRunVerifyTimer = null;
    }
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if ((typeof pendingCopyResponseSubmit === 'undefined' || !pendingCopyResponseSubmit) && typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    osTriggerRunInFlight = true;
    dispatchTriggerRun(
      {
        tab_title: document.title || '',
        page_focused: document.hasFocus() && document.visibilityState === 'visible',
      },
      (ok, msg) => {
        if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
          osTriggerRunInFlight = false;
          if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
          return;
        }
        if (!ok) {
          osTriggerRunInFlight = false;
          if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
          reportBridgeError(
            'aiskel 自動Run送信エラー',
            reasonPrefix + '\nOS Ctrl+Enterフォールバックも失敗: ' + (msg || '不明なエラー')
          );
          return;
        }
        if (autoRunVerifyTimer !== null) {
          window.clearTimeout(autoRunVerifyTimer);
        }
        autoRunVerifyTimer = window.setTimeout(() => {
          autoRunVerifyTimer = null;
          osTriggerRunInFlight = false;
          if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
            if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
            return;
          }
          if (!hasRunStartedForContext(ctxSnapshot)) {
            if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
            reportBridgeError(
              'aiskel 自動Run送信エラー',
              reasonPrefix + '\nOS Ctrl+Enter送信後も推論開始を確認できませんでした（手動でRunを押してください）'
            );
          } else if (ctxSnapshot.commandOk) {
            clearErrorPanel();
          }
        }, AUTO_RUN_VERIFY_DELAY_MS);
      }
    );
  }

  function tryAutoRunSubmitFallback(ctxSnapshot, reasonPrefix) {
    if (isGeminiAutoRunContext()) {
      tryGeminiEnterFallback(ctxSnapshot, reasonPrefix);
      return;
    }
    executeNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix);
  }

  function tryNativeCtrlEnterFallback(ctxSnapshot, reasonPrefix) {
    tryAutoRunSubmitFallback(ctxSnapshot, reasonPrefix);
  }

  function shouldScheduleAutoRun(responseData, dispatchCtx) {
    if (!responseData || !responseData.pasted || !isMonitoringActive()) {
      return false;
    }
    if (isInferring()) {
      reportBridgeError('aiskel 自動送信スキップ', '推論中状態が残っているため自動送信をスキップしました。');
      return false;
    }
    const serverAllows = Boolean(responseData.auto_run || responseData.auto_run_allowed);
    if (!serverAllows) return false;
    const effectiveEnabled = autoRunUserOverride !== null
      ? autoRunUserOverride
      : Boolean(responseData.auto_run);
    if (!effectiveEnabled) return false;
    if (!(dispatchCtx && dispatchCtx.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        reportBridgeError('aiskel 自動送信スキップ', 'ブラウザタブが非アクティブまたは非表示のため自動送信をスキップしました。');
        return false;
      }
    }
    if (!isAutoRunThreadIntact(dispatchCtx)) {
      reportBridgeError('aiskel 自動送信中止', '画面遷移またはスレッド変化を検知したため自動送信を中止しました。');
      return false;
    }
    if (dispatchCtx && dispatchCtx.resetConsecutiveCounter) {
      consecutiveAutoRuns = 0;
      lastAutoRunCommandKey = '';
    }
    if (
      (lastAutoRunCommandKey && dispatchCtx.commandsKey === lastAutoRunCommandKey) ||
      consecutiveAutoRuns >= MAX_CONSECUTIVE_AUTO_RUNS
    ) {
      autoRunUserOverride = false;
      bindingState = Object.assign({}, bindingState, { autoRunEnabled: false });
      if (bindingUi) bindingUi.render(bindingState);
      reportBridgeError(
        'aiskel 自動送信一時停止',
        '連続自動送信のループ防止のため自動送信を一時停止しました（コマンド: ' + dispatchCtx.commandsKey + '）'
      );
      return false;
    }
    return true;
  }

  function submitAutoRunWithButton(ctxSnapshot, runBtn) {
    const preClickReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    const isGemini = isGeminiAutoRunContext();
    let targetBtn = runBtn;
    if (
      !targetBtn ||
      (
        targetBtn.nodeType === 1 &&
        (targetBtn.isConnected === false || !isAutoRunElementVisible(targetBtn) || (isGemini && isGeminiMicButtonElement(targetBtn)))
      )
    ) {
      const refreshed = resolveAutoRunButtonTarget();
      targetBtn = refreshed.runBtn;
    }
    const runHost = targetBtn && typeof targetBtn.closest === 'function'
      ? (targetBtn.closest('ms-run-button') || targetBtn)
      : targetBtn;
    if (preClickReadiness && !isAutoRunReadinessReady(preClickReadiness, targetBtn, runHost, isGemini)) {
      ctxSnapshot.authReadyStableSince = 0;
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        lastAutoRunDiagReason = describeReadinessBlockReason(preClickReadiness);
        pendingAutoRunContext = ctxSnapshot;
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      reportBridgeError(
        'aiskel 自動Run送信中止',
        '認証・初期化完了を確認できなかったため自動送信を中止しました: ' + describeReadinessBlockReason(preClickReadiness)
      );
      return;
    }
    // 再描画で送信ボタンが消失・無効・停止化した直前の誤クリックを防止する
    if (!targetBtn || (targetBtn.nodeType === 1 && !isAutoRunButtonSendable(targetBtn, runHost, isGemini))) {
      if (isInferring() || (targetBtn && runHost && hasAutoRunStopSignal(targetBtn, runHost))) {
        clearAutoRunTimer();
        return;
      }
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        pendingAutoRunContext = ctxSnapshot;
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      consecutiveAutoRuns += 1;
      lastAutoRunCommandKey = ctxSnapshot.commandsKey;
      tryAutoRunSubmitFallback(
        ctxSnapshot,
        isGemini ? '送信ボタンがクリック可能になりませんでした' : 'Runボタンがクリック可能になりませんでした'
      );
      return;
    }
    clearAutoRunTimer();
    consecutiveAutoRuns += 1;
    lastAutoRunCommandKey = ctxSnapshot.commandsKey;
    if (typeof markSubmitPending === 'function') {
      markSubmitPending();
    }
    if (typeof capturePendingCopyResponseOnSubmit === 'function') {
      capturePendingCopyResponseOnSubmit(true, ctxSnapshot);
    }
    if (typeof targetBtn.click === 'function') {
      targetBtn.click();
    }
    // click()が無視されるケースを検出しOSネイティブCtrl+Enterへフォールバックする
    autoRunVerifyTimer = window.setTimeout(() => {
      autoRunVerifyTimer = null;
      if (!isMonitoringActive() || !isAutoRunPostSubmitThreadIntact(ctxSnapshot)) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        return;
      }
      if (hasRunStartedForContext(ctxSnapshot)) {
        if (ctxSnapshot.commandOk) clearErrorPanel();
        return;
      }
      const postClickReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
      if (postClickReadiness && hasBlockingAuthOrInitReadiness(postClickReadiness, { allowUnreadyComposer: true })) {
        if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
        const errTitle = postClickReadiness.hasAuthError ? 'aiskel 自動Run送信エラー' : 'aiskel 自動Run送信中止';
        const errPrefix = postClickReadiness.hasAuthError
          ? '送信直後に未認証または権限エラーを検出しました: '
          : '送信直後にページ初期化または認証未完了状態を検出しました: ';
        reportBridgeError(errTitle, errPrefix + describeReadinessBlockReason(postClickReadiness));
        return;
      }
      const failReason = isGeminiAutoRunContext()
        ? '送信ボタンのクリック後に推論開始を検出できませんでした'
        : 'Runボタンのクリック後に推論開始を検出できませんでした';
      tryAutoRunSubmitFallback(ctxSnapshot, failReason);
    }, AUTO_RUN_VERIFY_DELAY_MS);
  }

  function tryClickRunButtonAfterPaste() {
    autoRunTimer = null;
    const ctxSnapshot = pendingAutoRunContext;
    if (!ctxSnapshot || !isMonitoringActive() || isInferring()) {
      clearAutoRunTimer();
      return;
    }
    const deleteBusy = cleanupTurnsInFlight || (typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight());
    if (autoRunCleanupInFlight || (deleteBusy && Date.now() < autoRunDeadline)) {
      autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
      return;
    }
    if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
      if (!document.hasFocus() || document.visibilityState !== 'visible') {
        clearAutoRunTimer();
        reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブになったため自動送信を中止しました。');
        return;
      }
    }
    const isAuthRedirect = typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href);
    if (isAuthRedirect) {
      ctxSnapshot.authReadyStableSince = 0;
      lastAutoRunDiagReason = 'Google認証リダイレクトの完了を待機しています';
      const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
      if (ctxSnapshot.isNewChatHandoff && Date.now() < Math.min(autoRunDeadline, hardLimit)) {
        autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
        return;
      }
      clearAutoRunTimer();
      reportBridgeError(
        'aiskel 自動送信タイムアウト',
        '自動Runをスキップしました: ' + lastAutoRunDiagReason + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
      );
      return;
    }
    if (!isAutoRunThreadIntact(ctxSnapshot)) {
      clearAutoRunTimer();
      reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
      return;
    }
    const readiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
    const { runBtn, runHost, isGemini } = resolveAutoRunButtonTarget();
    const snap = getAutoRunPromptInputSnapshot(runBtn);
    const reflected = isPasteReflectedForContext(ctxSnapshot, snap);
    if (isGemini) {
      const needsSendButtonNudge = !runBtn || !runHost || (
        isAutoRunButtonDisabled(runBtn, runHost) && !hasAutoRunStopSignal(runBtn, runHost)
      );
      if (!needsSendButtonNudge) {
        ctxSnapshot.geminiMissingSendButtonPolls = 0;
      } else if (reflected && !snap.isAttachmentLoading && !hasBlockingAuthOrInitReadiness(readiness)) {
        nudgeGeminiComposerForSendButton(ctxSnapshot);
      }
    }
    const readinessReady = isAutoRunReadinessReady(readiness, runBtn, runHost, isGemini);
    if (readiness && !readinessReady) {
      lastAutoRunDiagReason = describeReadinessBlockReason(readiness);
    } else if (!runBtn || !runHost) {
      if (isGemini) {
        lastAutoRunDiagReason = hasVisibleGeminiMicButton()
          ? 'Geminiの送信ボタンの表示を待機しています（音声入力ボタン表示中）'
          : 'Geminiの送信ボタンが見つかりません';
      } else {
        lastAutoRunDiagReason = 'Runボタン(ms-run-button)が見つかりません';
      }
    } else if (snap.isAttachmentLoading) {
      lastAutoRunDiagReason = '添付メディアの処理完了を待機しています';
    } else if (hasAutoRunStopSignal(runBtn, runHost)) {
      lastAutoRunDiagReason = isGemini
        ? '送信ボタンが停止(Stop)状態と判定されました'
        : 'Runボタンが停止(Stop)状態と判定されました';
    } else if (isAutoRunButtonDisabled(runBtn, runHost)) {
      lastAutoRunDiagReason = isGemini
        ? '送信ボタンが無効(disabled)のままです'
        : 'Runボタンが無効(disabled)のままです';
    } else if (!snap.hasContent) {
      lastAutoRunDiagReason = '入力欄に貼り付けられたテキスト・添付チップを検出できません';
    } else if (!reflected) {
      lastAutoRunDiagReason = 'pasteイベントまたは入力内容の変化を確認できません';
    }
    const readyToSend = Boolean(
      readinessReady &&
      runBtn &&
      runHost &&
      isAutoRunButtonSendable(runBtn, runHost, isGemini) &&
      reflected &&
      !snap.isAttachmentLoading
    );
    if (!readyToSend) {
      ctxSnapshot.authReadyStableSince = 0;
    }
    const hardLimit = ctxSnapshot.hardDeadline || autoRunDeadline;
    let stabilitySatisfied = true;
    if (readyToSend) {
      const requiresStableHold = Boolean(
        ctxSnapshot.isNewChatHandoff ||
        ctxSnapshot.requireAuthReadiness ||
        (readiness && readiness.location && readiness.location.isNewChat)
      );
      const requiredStableMs = requiresStableHold ? AUTO_RUN_NEW_TAB_AUTH_STABLE_MS : 0;
      if (requiredStableMs > 0) {
        const now = Date.now();
        if (!ctxSnapshot.authReadyStableSince) {
          ctxSnapshot.authReadyStableSince = now;
          autoRunDeadline = Math.min(hardLimit, Math.max(autoRunDeadline, now + requiredStableMs + AUTO_RUN_POLL_MS));
        }
        const currentLimit = Math.min(autoRunDeadline, hardLimit);
        if ((now - ctxSnapshot.authReadyStableSince) < requiredStableMs) {
          stabilitySatisfied = false;
          if (now < currentLimit) {
            lastAutoRunDiagReason = 'タブの認証・初期化状態の安定化を待機しています';
            autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Math.min(AUTO_RUN_POLL_MS, requiredStableMs));
            return;
          }
          lastAutoRunDiagReason = 'タブの認証・初期化状態の安定化待機がタイムアウトしました';
        }
      }
    }
    if (readyToSend && stabilitySatisfied) {
      const hasCleanupApi = typeof collectDeletableTurnEntries === 'function' && typeof cleanupUnusedChatTurns === 'function';
      const deletableEntries = (!ctxSnapshot.cleanupAttempted && hasCleanupApi)
        ? collectDeletableTurnEntries({ skipWhileInferring: true })
        : [];
      const canRunCleanupNow = (
        !ctxSnapshot.cleanupAttempted &&
        deletableEntries.length > 0 &&
        !cleanupTurnsInFlight &&
        !(typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight()) &&
        !(typeof hasOpenCdkDialog === 'function' && hasOpenCdkDialog())
      );
      if (!canRunCleanupNow) {
        submitAutoRunWithButton(ctxSnapshot, runBtn);
        return;
      }
      ctxSnapshot.cleanupAttempted = true;
      autoRunCleanupInFlight = true;
      const expectedThreadKey = typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '';
      const activeEl = document.activeElement;
      const promptInput = typeof findAutoRunPromptInputElement === 'function'
        ? findAutoRunPromptInputElement()
        : (typeof findPromptInputElement === 'function' ? findPromptInputElement() : null);
      const hadComposerFocus = Boolean(
        promptInput && activeEl && (activeEl === promptInput || promptInput.contains(activeEl))
      );
      cleanupUnusedChatTurns({ skipWhileInferring: true, expectedThreadKey })
        .then((res) => {
          autoRunCleanupInFlight = false;
          if (pendingAutoRunContext !== ctxSnapshot) {
            return;
          }
          if (!isMonitoringActive() || isInferring() || userCancelledRun) {
            clearAutoRunTimer();
            return;
          }
          if (res && res.reason === 'thread_changed') {
            clearAutoRunTimer();
            reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
            return;
          }
          if (res && res.reason === 'inferring') {
            clearAutoRunTimer();
            return;
          }
          if (res && res.deletedCount > 0) {
            if (typeof scrollChatToBottom === 'function') {
              scrollChatToBottom();
            }
            if (hadComposerFocus) {
              const curInput = (promptInput && promptInput.isConnected)
                ? promptInput
                : (typeof findAutoRunPromptInputElement === 'function'
                  ? findAutoRunPromptInputElement()
                  : (typeof findPromptInputElement === 'function' ? findPromptInputElement() : null));
              if (curInput && typeof curInput.focus === 'function') {
                try { curInput.focus(); } catch (_e) {}
              }
            }
            if (typeof isThreadUrlCompatibleForSnapshot === 'function' && !isThreadUrlCompatibleForSnapshot(ctxSnapshot, true)) {
              clearAutoRunTimer();
              reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
              return;
            }
            // 削除でターン数とモデルターン参照が変化するためスナップショットを再同期する
            const refreshedTurn = getTurnContext();
            ctxSnapshot.modelTurnRefs = refreshedTurn.modelTurns.slice();
            ctxSnapshot.modelTurnSigs = refreshedTurn.modelTurns.map((turn) => buildModelTurnsContentSignature([turn]));
            ctxSnapshot.modelContentSig = buildModelContentSignature(refreshedTurn);
            ctxSnapshot.userTurnCountBefore = refreshedTurn.userTurnCount;
            ctxSnapshot.allowEmptyModelTurnsAfterCleanup = refreshedTurn.modelTurns.length === 0;
            autoRunDeadline = Math.max(autoRunDeadline, Date.now() + 1500);
          }
          if (!(ctxSnapshot && ctxSnapshot.allowBackgroundDomSubmit)) {
            if (!document.hasFocus() || document.visibilityState !== 'visible') {
              clearAutoRunTimer();
              reportBridgeError('aiskel 自動送信中止', 'タブが非アクティブになったため自動送信を中止しました。');
              return;
            }
          }
          if (!isAutoRunThreadIntact(ctxSnapshot)) {
            clearAutoRunTimer();
            reportBridgeError('aiskel 自動送信中止', '画面またはスレッドが切り替わったため自動送信を中止しました。');
            return;
          }
          const nextReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
          const nextTarget = resolveAutoRunButtonTarget();
          const nextRunBtn = nextTarget.runBtn;
          const nextRunHost = nextTarget.runHost;
          const nextSnap = getAutoRunPromptInputSnapshot(nextRunBtn);
          const nextReflected = isPasteReflectedForContext(ctxSnapshot, nextSnap);
          const nextReadinessReady = isAutoRunReadinessReady(nextReadiness, nextRunBtn, nextRunHost, nextTarget.isGemini);
          if (nextReadinessReady && nextRunBtn && nextRunHost && isAutoRunButtonSendable(nextRunBtn, nextRunHost, nextTarget.isGemini) && nextReflected && !nextSnap.isAttachmentLoading) {
            submitAutoRunWithButton(ctxSnapshot, nextRunBtn);
            return;
          }
          if (nextReadiness && !nextReadinessReady) {
            ctxSnapshot.authReadyStableSince = 0;
            lastAutoRunDiagReason = describeReadinessBlockReason(nextReadiness);
          }
          const nextLimit = Math.min(autoRunDeadline, hardLimit);
          autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Date.now() < nextLimit ? AUTO_RUN_POLL_MS : 0);
        })
        .catch(() => {
          autoRunCleanupInFlight = false;
          if (pendingAutoRunContext !== ctxSnapshot) {
            return;
          }
          if (!isMonitoringActive() || isInferring() || userCancelledRun) {
            clearAutoRunTimer();
            return;
          }
          const nextReadiness = typeof getPageAuthReadinessState === 'function' ? getPageAuthReadinessState() : null;
          const nextTarget = resolveAutoRunButtonTarget();
          const nextRunBtn = nextTarget.runBtn;
          const nextRunHost = nextTarget.runHost;
          const nextSnap = getAutoRunPromptInputSnapshot(nextRunBtn);
          const nextReadinessReady = isAutoRunReadinessReady(nextReadiness, nextRunBtn, nextRunHost, nextTarget.isGemini);
          if (nextReadinessReady && nextRunBtn && nextRunHost && isAutoRunButtonSendable(nextRunBtn, nextRunHost, nextTarget.isGemini) && isPasteReflectedForContext(ctxSnapshot, nextSnap) && !nextSnap.isAttachmentLoading) {
            submitAutoRunWithButton(ctxSnapshot, nextRunBtn);
            return;
          }
          if (nextReadiness && !nextReadinessReady) {
            ctxSnapshot.authReadyStableSince = 0;
            lastAutoRunDiagReason = describeReadinessBlockReason(nextReadiness);
          }
          const nextLimit = Math.min(autoRunDeadline, hardLimit);
          autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, Date.now() < nextLimit ? AUTO_RUN_POLL_MS : 0);
        });
      return;
    }
    if (Date.now() < Math.min(autoRunDeadline, hardLimit)) {
      autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_POLL_MS);
    } else {
      if (!isMonitoringActive()) {
        clearAutoRunTimer();
        return;
      }
      const diag = lastAutoRunDiagReason || '貼り付け反映待ちがタイムアウトしました';
      const hasStopSignal = Boolean(runBtn && runHost && hasAutoRunStopSignal(runBtn, runHost));
      const allowFallback = Boolean(
        reflected &&
        !snap.isAttachmentLoading &&
        !hasStopSignal &&
        !hasBlockingAuthOrInitReadiness(readiness)
      );
      clearAutoRunTimer();
      // 認証・初期化未完了、停止表示中および添付処理未完了のタイムアウト時は強行送信を抑止
      if (allowFallback) {
        consecutiveAutoRuns += 1;
        lastAutoRunCommandKey = ctxSnapshot.commandsKey;
        tryAutoRunSubmitFallback(ctxSnapshot, diag);
      } else {
        reportBridgeError(
          'aiskel 自動送信タイムアウト',
          '自動Runをスキップしました: ' + diag + '\nコマンド: ' + (ctxSnapshot.commandsKey || '')
        );
      }
    }
  }

  function scheduleAutoRunAfterPaste(dispatchCtx) {
    if (typeof cancelScheduledTurnCleanup === 'function') {
      cancelScheduledTurnCleanup();
    }
    clearAutoRunTimer();
    if (!isMonitoringActive() || isInferring()) return;
    const baseTimeout = typeof AUTO_RUN_TIMEOUT_MS === 'number' ? AUTO_RUN_TIMEOUT_MS : 10000;
    const requiresAuthWait = Boolean(
      dispatchCtx && (
        dispatchCtx.isNewChatHandoff ||
        dispatchCtx.requireAuthReadiness ||
        (typeof isNewChatUrl === 'function' && isNewChatUrl(window.location.href))
      )
    );
    const effectiveTimeout = requiresAuthWait ? Math.max(baseTimeout, AUTO_RUN_NEW_TAB_AUTH_TIMEOUT_MS) : baseTimeout;
    const stableHoldMs = requiresAuthWait ? AUTO_RUN_NEW_TAB_AUTH_STABLE_MS : 0;
    if (dispatchCtx) {
      dispatchCtx.authReadyStableSince = 0;
      dispatchCtx.geminiMissingSendButtonPolls = 0;
      dispatchCtx.geminiSendButtonNudged = false;
      dispatchCtx.hardDeadline = Date.now() + effectiveTimeout + stableHoldMs + 1000;
    }
    pendingAutoRunContext = dispatchCtx;
    autoRunDeadline = Date.now() + effectiveTimeout;
    autoRunTimer = window.setTimeout(tryClickRunButtonAfterPaste, AUTO_RUN_INITIAL_DELAY_MS);
  }

  // 要約+プロンプト取得はrun_syncを伴うため同期完了に十分なタイムアウトを確保
  const RUN_PROMPT_FETCH_TIMEOUT_MS = 15000;
  const RUN_PROMPT_CLICK_DELAY_MS = 40;
  const RUN_PROMPT_ENABLE_POLL_MS = 40;
  const RUN_PROMPT_ENABLE_TIMEOUT_MS = 1500;
  const RUN_PROMPT_EXCLUDED_HOST_SELECTOR = [
    'ms-chat-turn',
    'ms-system-instructions',
    'ms-run-settings',
    'ms-prompt-options',
    'ms-model-selector',
    'ms-header',
    'ms-toolbar',
    'user-query',
    'model-response',
    'bard-sidenav',
    'header',
    'nav',
    'aside',
    '[role="dialog"]',
    '[role="toolbar"]',
    '[data-aiskel-ui="true"]',
  ].join(', ');

  function normalizeRunPromptInputElement(el) {
    if (!el || el.nodeType !== 1) return null;
    if ((el.matches && el.matches('.ql-clipboard')) || (el.closest && el.closest('.ql-clipboard'))) {
      return null;
    }
    const resolved = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    if (!resolved || resolved.nodeType !== 1) return null;
    if ((resolved.matches && resolved.matches('.ql-clipboard')) || (resolved.closest && resolved.closest('.ql-clipboard'))) {
      return null;
    }
    if (resolved.matches && resolved.matches('rich-textarea')) {
      const inner = resolved.querySelector('.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)');
      if (inner && !(inner.closest && inner.closest('.ql-clipboard'))) return inner;
      return resolved.isContentEditable ? resolved : null;
    }
    return resolved;
  }

  function hasSpecializedAiskelPromptInText(text) {
    if (!text || !String(text).trim()) return false;
    const nonCode = typeof stripFencedCodeForMarker === 'function' ? stripFencedCodeForMarker(text) : String(text);
    // インデックス本体のみ貼付時はプロンプト未挿入扱いにするためプロンプト識別子のみ検査
    if (/^[ \t]*\[AISKEL-DISCOVERY\](?=$|\s)/m.test(nonCode)) return true;
    if (typeof hasSlidePromptMarker === 'function' && hasSlidePromptMarker(text)) return true;
    if (/^[ \t]*===[ \t]*スライドデータJSON（[^）\r\n]+）出力・更新ルール[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*Role:[ \t]*エキスパート・プレゼンテーションデザイナー/m.test(nonCode) && /^[ \t]*===[ \t]*プロジェクト概要[ \t]*===[ \t]*$/m.test(nonCode)) return true;
    if (/^[ \t]*【(?:依頼タスク|自動分割モード|階層整理モード|設定推論モード):/m.test(nonCode)) return true;
    if (/^[ \t]*<proposed_implementation(?:_\d+)?>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*=== (?:事前検証結果 \(aiskel a --check エラー\)|指定ディレクトリ解決エラー|探索出力フォーマットエラー（<task> \/ <dirs> 未出力）|ユーザーリクエスト（原文）|分割タスク実行指示(?: \(\d+\/\d+\))?|整理済みタスク・確認方針(?: \(\d+\/\d+\))?) ===[ \t]*$/m.test(nonCode)) {
      return true;
    }
    if (/^[ \t]*(?:階層整理モードでは「ファイル名変更を許可」が無効|設定推論モードでは|設定推論パッチ(?:に置換ブロック|の構文))/m.test(nonCode)) {
      return true;
    }
    return /^[ \t]*提示されたパッチの適用(?:後に行われた静的コード解析)?に失敗したため、|^[ \t]*提示されたパッチの適用に失敗しました \(/m.test(nonCode);
  }

  function hasSummaryBundleMarkerInText(text) {
    if (!text || !String(text).trim()) return false;
    const nonCode = typeof stripFencedCodeForMarker === 'function' ? stripFencedCodeForMarker(text) : String(text);
    if (/^[ \t]*<ai_directory_index>[ \t]*$/im.test(nonCode)) return true;
    if (/^[ \t]*# Directory Index\b/m.test(nonCode) && /^[ \t]*## Directories\b/m.test(nonCode)) return true;
    if (/^[ \t]*<ai_architecture_bundle(?:\s+[^>]*)?>[ \t]*$/im.test(nonCode)) {
      return /^[ \t]*<\/(?:ai_architecture_bundle|project_tree|role_architecture_map|dependency_graph)>[ \t]*$/im.test(nonCode) ||
        /^[ \t]*<(?:project_tree|role_architecture_map|dependency_graph)>[ \t]*$/im.test(nonCode);
    }
    if (/^[ \t]*# (?:Scoped )?(?:Architecture|Project) Bundle\b/im.test(nonCode)) {
      return /^[ \t]*(?:## (?:Tree|Policy|Project Tree|Role Architecture Map|File Contents|Non-Code Files)|# (?:Role Map|Dependency Graph))\b/im.test(nonCode);
    }
    return /^[ \t]*# Role Map[ \t]*$/m.test(nonCode) && /^[ \t]*# Dependency Graph[ \t]*$/m.test(nonCode);
  }

  function isPromptAlreadyPresentInInput(currentText, promptText) {
    if (!currentText || !promptText) return false;
    if (typeof isHandoffTextPresent === 'function') {
      return isHandoffTextPresent(currentText, promptText);
    }
    return String(currentText).includes(String(promptText).trim());
  }

  function hasAiskelPromptOrSummaryInInput(text, promptText, combinedText) {
    if (!text || !String(text).trim()) return false;
    if (hasSpecializedAiskelPromptInText(text)) return true;
    if (combinedText && isPromptAlreadyPresentInInput(text, combinedText)) return true;
    if (promptText && isPromptAlreadyPresentInInput(text, promptText) && hasSummaryBundleMarkerInText(text)) {
      return true;
    }
    return false;
  }

  function hasAiskelContextInConversation(promptText, combinedText) {
    // 2ターン目以降のaiskel c結果送信等で巨大な要約+プロンプトが重複挿入されるのを防止
    if (typeof getTurnContext !== 'function') return false;
    const ctx = getTurnContext();
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return false;
    for (const turn of ctx.userTurns) {
      const turnText = typeof extractSingleTurnText === 'function'
        ? extractSingleTurnText(turn)
        : ((turn && (turn.innerText || turn.textContent)) || '').trim();
      if (!turnText || !String(turnText).trim()) continue;
      if (
        hasSpecializedAiskelPromptInText(turnText) ||
        hasSummaryBundleMarkerInText(turnText) ||
        (combinedText && isPromptAlreadyPresentInInput(turnText, combinedText)) ||
        (promptText && isPromptAlreadyPresentInInput(turnText, promptText))
      ) {
        return true;
      }
    }
    return false;
  }

  function isSameThreadForPromptAppend(startUrl, startLoc) {
    if (!startLoc || typeof parseThreadLocation !== 'function') {
      return window.location.href === startUrl;
    }
    const curLoc = parseThreadLocation(window.location.href);
    if (!curLoc) return false;
    return (
      curLoc.origin === startLoc.origin &&
      curLoc.accountPrefix === startLoc.accountPrefix &&
      curLoc.authUser === startLoc.authUser &&
      curLoc.isPromptRoute &&
      curLoc.threadKey === startLoc.threadKey
    );
  }

  function readComposerTextForAppend(inputEl) {
    const targetInput = normalizeRunPromptInputElement(inputEl);
    if (!targetInput) return '';
    const raw = typeof getEditableInputText === 'function' ? getEditableInputText(targetInput) : '';
    const isPh = typeof isPlaceholderOnlyInputText === 'function'
      ? isPlaceholderOnlyInputText(targetInput, raw)
      : !raw.trim();
    return isPh ? '' : raw;
  }

  function prependSummaryPromptAtTop(inputEl, combinedText) {
    const targetInput = normalizeRunPromptInputElement(inputEl);
    if (!targetInput || typeof pasteTextIntoPromptInput !== 'function') return '';
    const existingText = readComposerTextForAppend(targetInput);
    const cleanCombined = String(combinedText || '').trim();
    if (!cleanCombined) return '';
    const cleanExisting = existingText.replace(/^(?:[ \t]*\r?\n)+/, '');
    const nextValue = cleanExisting.trim() ? (cleanCombined + '\n\n' + cleanExisting) : cleanCombined;
    // 通常優先の保留ペーストが後から上書きしないよう事前停止
    if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
      cancelActivePasteTask();
    }
    return pasteTextIntoPromptInput(targetInput, nextValue) ? nextValue : '';
  }

  function findReorganizePolicyLineRange(lines) {
    let inFence = false;
    let fenceChar = '';
    let fenceLen = 0;
    let bundleTag = '';
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();
      // バンドル内の未閉鎖フェンスで終了タグを見落とさないよう先にタグ終端を判定
      if (bundleTag) {
        const closeMatch = trimmed.match(/^<\/(ai_architecture_bundle|ai_directory_index)>$/i);
        if (closeMatch && closeMatch[1].toLowerCase() === bundleTag) {
          bundleTag = '';
        }
        continue;
      }
      const fenceMatch = trimmed.match(/^(`{3,}|~{3,})/);
      if (fenceMatch) {
        const marker = fenceMatch[1];
        if (!inFence) {
          inFence = true;
          fenceChar = marker[0];
          fenceLen = marker.length;
        } else if (marker[0] === fenceChar && marker.length >= fenceLen && trimmed === marker) {
          inFence = false;
          fenceChar = '';
          fenceLen = 0;
        }
        continue;
      }
      if (inFence) continue;
      const openMatch = trimmed.match(/^<(ai_architecture_bundle|ai_directory_index)(?:\s+[^>]*)?>$/i);
      if (openMatch) {
        bundleTag = openMatch[1].toLowerCase();
        continue;
      }
      if (/^[ \t]*### Reorganize & File Structure Policy[ \t]*$/.test(line)) {
        let end = i + 1;
        while (end < lines.length && /^[ \t]*-/.test(lines[end])) {
          end += 1;
        }
        if (end > i + 1) {
          return { start: i, end };
        }
      }
    }
    return null;
  }

  function extractReorganizePolicySectionFromText(text) {
    if (!text || !String(text).trim()) return '';
    const lines = String(text).split(/\r?\n/);
    const range = findReorganizePolicyLineRange(lines);
    if (!range) return '';
    return lines.slice(range.start, range.end).join('\n').trim();
  }

  function hasReorganizePolicySectionInText(text) {
    return Boolean(extractReorganizePolicySectionFromText(text));
  }

  function doesReorganizePolicyMatchAllow(policySection, allowReorganize) {
    if (typeof allowReorganize !== 'boolean' || !policySection) return false;
    const expectedMode = allowReorganize ? 'ALLOWED' : 'RESTRICTED';
    const match = String(policySection).match(/^[ \t]*-[ \t]*Reorganize mode:[ \t]*(ALLOWED|RESTRICTED)\b/im);
    return Boolean(match && match[1].toUpperCase() === expectedMode);
  }

  function replaceReorganizePolicySectionInText(text, newPolicySection) {
    const raw = String(text || '');
    const target = String(newPolicySection || '').trim();
    if (!raw || !target) return { found: false, changed: false, text: raw };
    const lines = raw.split(/\r?\n/);
    const range = findReorganizePolicyLineRange(lines);
    if (!range) return { found: false, changed: false, text: raw };
    const current = lines.slice(range.start, range.end).join('\n').trim();
    if (current === target) {
      return { found: true, changed: false, text: raw };
    }
    const nextLines = lines.slice();
    const targetLines = target.split(/\r?\n/);
    nextLines.splice(range.start, range.end - range.start, ...targetLines);
    return { found: true, changed: true, text: nextLines.join('\n') };
  }

  function isGeminiRunPromptContext() {
    if (document.querySelector('ms-run-button, ms-prompt-box, ms-chat-turn, ms-account-switcher, ms-model-selector')) return false;
    if (typeof isGeminiAutoRunContext === 'function') {
      return Boolean(isGeminiAutoRunContext());
    }
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof hasGeminiDomElements === 'function' && hasGeminiDomElements()) {
      return true;
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    const host = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (host.includes('gemini.google.com')) return true;
    return Boolean(
      document.querySelector(
        'input-area-v2, input-container, chat-app, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, bard-mode-switcher, bard-sidenav, user-query, model-response, #chat-history, infinite-scroller[data-test-id="chat-history-container"]'
      )
    );
  }

  function isGeminiMicButtonTarget(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container, button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) {
      return true;
    }
    if (el.closest && el.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) {
      return true;
    }
    // .persistent-mic配下の送信・停止ボタンが誤除外されないよう先に確定する
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.matches && el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) {
      return false;
    }
    if (el.querySelectorAll) {
      const actionIcons = el.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of actionIcons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.send-button-icon, .send-icon, .stop-icon')) return false;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return false;
        }
      }
    }
    const label = el.getAttribute ? String(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('mattooltip') || el.getAttribute('data-tooltip') || '').trim().toLowerCase() : '';
    if (
      label &&
      (
        label.includes('送信') ||
        label === 'send' ||
        label.includes('send prompt') ||
        label.includes('send message') ||
        label === '停止' ||
        label === 'stop' ||
        label.includes('停止') ||
        label.includes('stop generating') ||
        label.includes('stop response')
      )
    ) {
      return false;
    }
    if (el.matches && el.matches('.persistent-mic')) return true;
    if (el.closest && el.closest('.persistent-mic')) return true;
    return Boolean(typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(el));
  }

  function hasGeminiStopSignalInButton(el) {
    if (!el || el.nodeType !== 1) return false;
    if (typeof isElementVisible === 'function' && !isElementVisible(el)) return false;
    if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) return true;
    // mat-iconはaria-hidden="true"を標準付与するため専用可視判定を優先
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.querySelectorAll) {
      const stopIcons = el.querySelectorAll('.stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of stopIcons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.stop-icon')) return true;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return true;
        }
      }
    }
    const aria = el.getAttribute ? String(el.getAttribute('aria-label') || '').trim().toLowerCase() : '';
    if (!aria) return false;
    return (
      aria === '停止' ||
      aria === 'stop' ||
      aria.includes('回答を停止') ||
      aria.includes('生成を停止') ||
      aria.includes('stop generating') ||
      aria.includes('stop response')
    );
  }

  function hasRunPromptStopSignal(submitBtn, runHost) {
    if (isGeminiRunPromptContext()) {
      if (hasGeminiStopSignalInButton(submitBtn) || (runHost && runHost !== submitBtn && hasGeminiStopSignalInButton(runHost))) {
        return true;
      }
    }
    if (typeof hasRunButtonStopSignal === 'function') {
      return Boolean(hasRunButtonStopSignal(submitBtn, runHost));
    }
    return false;
  }

  function findFallbackGeminiSendButtonForRunPrompt() {
    if (typeof findFallbackGeminiSendButton === 'function') {
      const btn = findFallbackGeminiSendButton();
      if (btn && !isGeminiMicButtonTarget(btn)) return btn;
    }
    const selectors = [
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.lm-input-redesign .send-button-container button.send-button, .lm-input-redesign .send-button-container button, .lm-input-redesign .send-button-container [role="button"]',
      'input-area-v2 button[data-test-id="send-button"], input-area-v2 button[data-test-id="stop-button"], input-container button[data-test-id="send-button"], input-container button[data-test-id="stop-button"], .input-area-container button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="stop-button"]',
      'input-area-v2 button.send-button, input-container button.send-button, .lm-input-redesign button.send-button, button.send-button',
      '.send-button-container button, .send-button-container [role="button"]',
      'button[data-test-id="send-button"], [role="button"][data-test-id="send-button"], button[data-test-id="stop-button"], [role="button"][data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="プロンプトを送信"], .lm-input-redesign button[aria-label*="プロンプトを送信"]',
      'input-area-v2 button[aria-label*="送信"], input-container button[aria-label*="送信"], .input-area-container button[aria-label*="送信"], .lm-input-redesign button[aria-label*="送信"]',
      'input-area-v2 button[aria-label*="Send message" i], input-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send message" i], .lm-input-redesign button[aria-label*="Send message" i]',
      'input-area-v2 button[aria-label*="Send prompt" i], input-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label*="Send prompt" i], .lm-input-redesign button[aria-label*="Send prompt" i]',
      'input-area-v2 button[aria-label="Send" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label="Send" i], .lm-input-redesign button[aria-label="Send" i]',
      'button[aria-label*="プロンプトを送信"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send message" i]',
      'button[aria-label="Send" i]',
    ];
    const isExcludedHistoryBtn = (el) => Boolean(
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign')
    );
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      let menuFallback = null;
      for (const cand of candidates) {
        if (!cand || cand.nodeType !== 1) continue;
        if (cand.closest && cand.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) continue;
        if (isExcludedHistoryBtn(cand)) continue;
        if (isGeminiMicButtonTarget(cand)) continue;
        if (!isElementVisible(cand)) continue;
        const popupAttr = cand.getAttribute ? cand.getAttribute('aria-haspopup') : '';
        if (!popupAttr || popupAttr === 'false') return cand;
        if (!menuFallback) menuFallback = cand;
      }
      if (menuFallback) return menuFallback;
    }
    const isIconVis = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]');
    for (const cand of composerBtns) {
      if (!cand || cand.nodeType !== 1) continue;
      if (cand.closest && cand.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) continue;
      if (isExcludedHistoryBtn(cand) || isGeminiMicButtonTarget(cand) || !isElementVisible(cand)) continue;
      const popupAttr = cand.getAttribute ? cand.getAttribute('aria-haspopup') : '';
      if (popupAttr && popupAttr !== 'false') continue;
      const icons = cand.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon, cand)) continue;
        if (icon.matches('.send-button-icon, .send-icon, .stop-icon')) return cand;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle'
        ) {
          return cand;
        }
      }
    }
    return null;
  }

  function resolveRunPromptComposerRoot(anchorEl) {
    if (typeof findOutermostPromptComposer === 'function') {
      const found = findOutermostPromptComposer(anchorEl);
      if (found) return found;
    }
    if (anchorEl && typeof anchorEl.closest === 'function') {
      const geminiRoot = anchorEl.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign, .text-input-field, chat-window');
      if (geminiRoot) return geminiRoot;
    }
    if (isGeminiRunPromptContext()) {
      return document.querySelector('input-area-v2, input-container, .input-area-container, .lm-input-redesign');
    }
    return null;
  }

  function resolveRunPromptInputElement(composerRoot, anchorEl) {
    const root = composerRoot || resolveRunPromptComposerRoot(anchorEl);
    const isAllowedInputNode = (node) => Boolean(
      node &&
      isElementVisible(node) &&
      !(node.closest && node.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR + ', .ql-clipboard')) &&
      !(node.closest && node.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !node.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign'))
    );
    if (typeof findPromptInputElement === 'function') {
      const direct = normalizeRunPromptInputElement(findPromptInputElement(root));
      if (isAllowedInputNode(direct)) {
        return direct;
      }
      if (root) {
        const globalEl = normalizeRunPromptInputElement(findPromptInputElement());
        if (isAllowedInputNode(globalEl)) {
          return globalEl;
        }
      }
    }
    const selectors = [
      'input-area-v2 rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      'input-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.input-area-container rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.lm-input-redesign rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"])',
      '.ql-editor[contenteditable]:not([contenteditable="false"])',
      'ms-prompt-box textarea',
      'textarea',
      '[contenteditable]:not([contenteditable="false"])[role="textbox"]',
    ];
    const scopes = root ? [root, document] : [document];
    for (const scope of scopes) {
      for (const sel of selectors) {
        const nodes = scope.querySelectorAll(sel);
        for (const rawNode of nodes) {
          const node = normalizeRunPromptInputElement(rawNode);
          if (!node) continue;
          if (node.disabled || node.readOnly) continue;
          if (node.getAttribute && (node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) continue;
          if (isAllowedInputNode(node)) return node;
        }
      }
    }
    return null;
  }

  function isExplicitButtonDisabled(el) {
    if (!el || !isElementVisible(el)) return true;
    return Boolean(
      el.disabled ||
      (el.hasAttribute && el.hasAttribute('disabled')) ||
      (el.getAttribute && el.getAttribute('aria-disabled') === 'true') ||
      (el.classList && el.classList.contains('disabled'))
    );
  }

  function resolveActiveRunTargets(runHost, submitBtn) {
    const isGemini = isGeminiRunPromptContext();
    const isUsableEl = (el) => Boolean(el && el.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(el)));
    // DOMに接続されたまま非表示化された旧ボタンを保持し続けて再探索を阻害するのを防止
    let activeHost = isUsableEl(runHost) ? runHost : null;
    let activeBtn = isUsableEl(submitBtn) ? submitBtn : null;
    if (isGemini) {
      if (activeBtn && isGeminiMicButtonTarget(activeBtn)) activeBtn = null;
      if (activeHost && isGeminiMicButtonTarget(activeHost)) activeHost = null;
      if (!activeBtn && typeof findPromptRunButton === 'function') {
        let found = findPromptRunButton();
        if (found && found.closest) {
          const clickable = found.closest('button, [role="button"]');
          if (clickable && isUsableEl(clickable)) found = clickable;
        }
        if (found && isUsableEl(found) && !isGeminiMicButtonTarget(found)) activeBtn = found;
      }
      if (!activeBtn) {
        activeBtn = findFallbackGeminiSendButtonForRunPrompt();
      }
      if (activeBtn && activeBtn.closest) {
        const clickable = activeBtn.closest('button, [role="button"]');
        if (clickable && isUsableEl(clickable) && !isGeminiMicButtonTarget(clickable)) activeBtn = clickable;
      }
      if (activeBtn) {
        activeHost = activeBtn;
      }
      return { activeHost, activeBtn };
    }
    if (activeBtn && !activeHost && typeof activeBtn.closest === 'function') {
      activeHost = activeBtn.closest('ms-run-button');
    }
    if (!activeBtn && activeHost && typeof findSubmitButtonInRunHost === 'function') {
      activeBtn = findSubmitButtonInRunHost(activeHost, null);
    }
    if (!activeBtn && typeof findPromptRunButton === 'function') {
      activeBtn = findPromptRunButton();
      if (activeBtn && !activeHost && typeof activeBtn.closest === 'function') {
        activeHost = activeBtn.closest('ms-run-button');
      }
    }
    return { activeHost, activeBtn };
  }

  function isTargetSendableForManualBypass(activeHost, activeBtn) {
    const targetBtn = activeBtn || activeHost;
    if (!targetBtn) return false;
    if (isGeminiRunPromptContext() && isGeminiMicButtonTarget(targetBtn)) return false;
    if (hasRunPromptStopSignal(targetBtn, activeHost)) return false;
    if (activeHost) {
      if (isExplicitButtonDisabled(activeHost)) return false;
      if (activeBtn && activeBtn !== activeHost) {
        if (isExplicitButtonDisabled(activeBtn)) return false;
      } else if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(activeHost)) {
        return false;
      }
    } else if (isExplicitButtonDisabled(targetBtn)) {
      return false;
    }
    return true;
  }

  function canContinuePromptAppendFlow(flowSeq, startUrl, startLoc) {
    if (flowSeq !== runPromptAppendSeq) return false;
    if (!isMonitoringActive() || isInferring() || !isSameThreadForPromptAppend(startUrl, startLoc)) {
      return false;
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      return false;
    }
    return true;
  }

  function waitForSendableAndClickRun(runHost, submitBtn, flowSeq, startUrl, startLoc, deadline, onDone) {
    if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
      onDone(false, null, 'aborted');
      return;
    }
    const { activeHost, activeBtn } = resolveActiveRunTargets(runHost, submitBtn);
    const targetBtn = activeBtn || activeHost;
    if (targetBtn && hasRunPromptStopSignal(targetBtn, activeHost)) {
      onDone(false, null, 'aborted');
      return;
    }
    if (!targetBtn || !isTargetSendableForManualBypass(activeHost, activeBtn)) {
      if (Date.now() < deadline) {
        window.setTimeout(() => {
          waitForSendableAndClickRun(runHost, submitBtn, flowSeq, startUrl, startLoc, deadline, onDone);
        }, RUN_PROMPT_ENABLE_POLL_MS);
        return;
      }
      onDone(false, null, 'timeout');
      return;
    }
    onDone(true, targetBtn, '');
  }

  function matchesManualSubmitBypassTarget(rawTarget) {
    if (!pendingManualSubmitTarget) return false;
    const el = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (el === pendingManualSubmitTarget) return true;
    return Boolean(el && typeof pendingManualSubmitTarget.contains === 'function' && pendingManualSubmitTarget.contains(el));
  }

  function triggerManualRunClickBypass(targetBtn) {
    if (!targetBtn) return;
    pendingManualSubmitTarget = targetBtn;
    try {
      targetBtn.click();
    } finally {
      pendingManualSubmitTarget = null;
    }
  }

  function interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl) {
    // 未紐づけ状態で直接呼ばれた場合もプロンプト挿入を抑止
    if (!isTabBoundForRunPrompt()) {
      return;
    }
    if (typeof clearAutoRunTimer === 'function') {
      clearAutoRunTimer();
    }
    const flowSeq = ++runPromptAppendSeq;
    runPromptAppendInFlight = true;
    const startUrl = window.location.href;
    const startLoc = typeof parseThreadLocation === 'function' ? parseThreadLocation(startUrl) : null;
    let settled = false;
    let fetchResolved = false;
    let fetchTimeoutId = null;

    const abortFlow = () => {
      if (settled) return;
      settled = true;
      if (fetchTimeoutId !== null) {
        window.clearTimeout(fetchTimeoutId);
        fetchTimeoutId = null;
      }
      if (flowSeq === runPromptAppendSeq) {
        runPromptAppendInFlight = false;
      }
    };

    const submitNow = (targetBtn) => {
      if (settled) return;
      if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
        abortFlow();
        return;
      }
      settled = true;
      if (fetchTimeoutId !== null) {
        window.clearTimeout(fetchTimeoutId);
        fetchTimeoutId = null;
      }
      if (flowSeq === runPromptAppendSeq) {
        runPromptAppendInFlight = false;
      }
      const { activeBtn, activeHost } = resolveActiveRunTargets(runHost, targetBtn || submitBtn);
      if (!isTargetSendableForManualBypass(activeHost, activeBtn)) {
        showToast('aiskel 送信ボタンが無効状態のため送信できませんでした（もう一度Runを押してください）', true);
        return;
      }
      triggerManualRunClickBypass(activeBtn || activeHost);
    };

    const startSendWait = () => {
      waitForSendableAndClickRun(
        runHost,
        submitBtn,
        flowSeq,
        startUrl,
        startLoc,
        Date.now() + RUN_PROMPT_ENABLE_TIMEOUT_MS,
        (ok, targetBtn, reason) => {
          if (!ok) {
            abortFlow();
            if (reason === 'timeout') {
              showToast('aiskel プロンプト追記後の送信ボタン有効化がタイムアウトしました（もう一度Runを押してください）', true);
            }
            return;
          }
          submitNow(targetBtn);
        }
      );
    };

    const proceedWithSummaryPrompt = (combinedText, promptText, usedFallbackWarning, errDetail, resolvedPattern) => {
      if (settled || fetchResolved) return;
      fetchResolved = true;
      try {
        if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
          abortFlow();
          return;
        }
        const composerRoot = resolveRunPromptComposerRoot(runHost);
        const activeInput = (inputEl && inputEl.isConnected)
          ? normalizeRunPromptInputElement(inputEl)
          : resolveRunPromptInputElement(composerRoot, runHost);
        const curText = readComposerTextForAppend(activeInput);
        const curSnap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || activeInput) : null;
        if ((!curSnap || !curSnap.hasContent) && !curText.trim()) {
          abortFlow();
          return;
        }
        const cleanCombined = String(combinedText || '').trim();
        const cleanPrompt = String(promptText || '').trim();
        if (!cleanCombined || !activeInput) {
          const suffix = errDetail ? (': ' + errDetail) : '';
          showToast('aiskel 要約・プロンプトの取得に失敗したため送信を中止しました' + suffix, true);
          abortFlow();
          return;
        }
        // 非同期取得中に切断・未紐づけ化した場合は挿入せず元の送信のみ通す
        if (!isTabBoundForRunPrompt()) {
          submitNow(submitBtn);
          return;
        }
        if (hasAiskelContextInConversation(cleanPrompt, cleanCombined)) {
          submitNow(submitBtn);
          return;
        }
        const isSlideResult = resolvedPattern === 'slide' || (typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide');
        const incomingPolicy = !isSlideResult && typeof extractReorganizePolicySectionFromText === 'function'
          ? extractReorganizePolicySectionFromText(cleanPrompt)
          : '';
        let updatedPolicyOnly = false;
        let textToInsert = '';
        let nextValue = '';
        const hasCustomAutoOrganizeInCur = (
          hasSpecializedAiskelPromptInText(curText) ||
          /^[ \t]*### Auto Organize Options[ \t]*$/m.test(curText)
        );
        if (
          !isSlideResult &&
          !hasCustomAutoOrganizeInCur &&
          incomingPolicy &&
          hasSummaryBundleMarkerInText(curText) &&
          typeof hasReorganizePolicySectionInText === 'function' &&
          hasReorganizePolicySectionInText(curText) &&
          typeof replaceReorganizePolicySectionInText === 'function'
        ) {
          const replacedPolicy = replaceReorganizePolicySectionInText(curText, incomingPolicy);
          if (replacedPolicy.found) {
            if (!replacedPolicy.changed) {
              submitNow(submitBtn);
              return;
            }
            if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
              cancelActivePasteTask();
            }
            updatedPolicyOnly = true;
            textToInsert = incomingPolicy;
            nextValue = typeof pasteTextIntoPromptInput === 'function' && pasteTextIntoPromptInput(activeInput, replacedPolicy.text)
              ? replacedPolicy.text
              : '';
          }
        }
        if (!updatedPolicyOnly) {
          if (hasAiskelPromptOrSummaryInInput(curText, cleanPrompt, cleanCombined)) {
            submitNow(submitBtn);
            return;
          }
          // スライド作成モード時はbaseプロンプト単独ではなくプロジェクト概要込みのcleanCombinedを優先する
          const hasBundleOnly = !isSlideResult && hasSummaryBundleMarkerInText(curText) && cleanPrompt && !isPromptAlreadyPresentInInput(curText, cleanPrompt);
          textToInsert = hasBundleOnly ? cleanPrompt : cleanCombined;
          nextValue = prependSummaryPromptAtTop(activeInput, textToInsert);
        }
        if (!nextValue) {
          showToast('aiskel 要約・プロンプトの挿入に失敗したため送信を中止しました', true);
          abortFlow();
          return;
        }
        // ポリシー差し替えのみの場合は既存スレッドの種別（分割/レビュー等）を上書きしない
        if (!updatedPolicyOnly && resolvedPattern && typeof setActiveSummaryPromptPatternForThread === 'function') {
          setActiveSummaryPromptPatternForThread(resolvedPattern);
        }
        // Angular側ControlValueAccessorの入力値反映後にRunクリックを発火する
        window.setTimeout(() => {
          if (settled) return;
          try {
            if (!canContinuePromptAppendFlow(flowSeq, startUrl, startLoc)) {
              abortFlow();
              return;
            }
            const verifyInput = activeInput.isConnected
              ? activeInput
              : resolveRunPromptInputElement(composerRoot, runHost);
            const verifiedNow = verifyInput
              ? (updatedPolicyOnly
                ? (() => {
                    const extracted = extractReorganizePolicySectionFromText(readComposerTextForAppend(verifyInput));
                    if (extracted === textToInsert) return true;
                    return typeof collapseWhitespaceForVerify === 'function'
                      && collapseWhitespaceForVerify(extracted) === collapseWhitespaceForVerify(textToInsert);
                  })()
                : isPromptAlreadyPresentInInput(readComposerTextForAppend(verifyInput), textToInsert))
              : true;
            if (verifyInput && !verifiedNow) {
              if (!pasteTextIntoPromptInput(verifyInput, nextValue)) {
                showToast('aiskel 要約・プロンプトの挿入反映に失敗したため送信を中断しました（もう一度Runを押してください）', true);
                abortFlow();
                return;
              }
              window.setTimeout(() => {
                if (settled) return;
                try {
                  startSendWait();
                } catch (_e) {
                  abortFlow();
                }
              }, RUN_PROMPT_CLICK_DELAY_MS);
              return;
            }
            startSendWait();
          } catch (_e) {
            abortFlow();
          }
        }, RUN_PROMPT_CLICK_DELAY_MS);
      } catch (_e) {
        abortFlow();
      }
    };

    const isSlideModeNow = typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide';
    // エラー発生時はキャッシュ送信せず明示的に送信を中止する
    const proceedWithCachedFallback = (errDetail) => {
      proceedWithSummaryPrompt('', '', true, errDetail, '');
    };

    fetchTimeoutId = window.setTimeout(() => {
      fetchTimeoutId = null;
      proceedWithCachedFallback('タイムアウト');
    }, RUN_PROMPT_FETCH_TIMEOUT_MS);

    const submitFetchOptions = typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean'
      ? { allow_reorganize: bindingState.allowReorganize }
      : undefined;
    const runFullSummaryFetch = () => {
      fetchSummaryPromptForSubmit((ok, combinedText, promptText, errMsg, resolvedPattern) => {
        if (fetchTimeoutId !== null) {
          window.clearTimeout(fetchTimeoutId);
          fetchTimeoutId = null;
        }
        if (ok && combinedText) {
          proceedWithSummaryPrompt(combinedText, promptText, false, '', resolvedPattern || '');
          return;
        }
        proceedWithCachedFallback(errMsg || '');
      }, submitFetchOptions);
    };
    const initComposerText = readComposerTextForAppend(inputEl);
    const hasCustomAutoOrganizeInInit = (
      hasSpecializedAiskelPromptInText(initComposerText) ||
      /^[ \t]*### Auto Organize Options[ \t]*$/m.test(initComposerText)
    );
    const canUsePromptOnlyPolicyFetch = Boolean(
      !isSlideModeNow &&
      !hasCustomAutoOrganizeInInit &&
      hasSummaryBundleMarkerInText(initComposerText) &&
      typeof hasReorganizePolicySectionInText === 'function' &&
      hasReorganizePolicySectionInText(initComposerText) &&
      typeof bindingTransport !== 'undefined' &&
      bindingTransport &&
      typeof bindingTransport.getPrompt === 'function'
    );
    if (canUsePromptOnlyPolicyFetch) {
      const promptOpts = submitFetchOptions
        ? { pattern: 'default', allow_reorganize: submitFetchOptions.allow_reorganize }
        : { pattern: 'default' };
      // バンドルとポリシーが既に入力済みの場合は不要なrun_syncを避けポリシー本文のみ取得
      bindingTransport.getPrompt(promptOpts, (res) => {
        if (settled || fetchResolved) return;
        const data = (res && res.data) || {};
        const promptOnly = res && res.connected && data.ok && typeof data.prompt === 'string' ? data.prompt : '';
        const latestComposerRoot = resolveRunPromptComposerRoot(runHost);
        const latestInput = (inputEl && inputEl.isConnected)
          ? normalizeRunPromptInputElement(inputEl)
          : resolveRunPromptInputElement(latestComposerRoot, runHost);
        const latestText = readComposerTextForAppend(latestInput);
        const canStillReplacePolicy = Boolean(
          promptOnly &&
          typeof extractReorganizePolicySectionFromText === 'function' &&
          extractReorganizePolicySectionFromText(promptOnly) &&
          hasSummaryBundleMarkerInText(latestText) &&
          hasReorganizePolicySectionInText(latestText)
        );
        if (canStillReplacePolicy) {
          if (fetchTimeoutId !== null) {
            window.clearTimeout(fetchTimeoutId);
            fetchTimeoutId = null;
          }
          if (typeof data.allow_reorganize === 'boolean' && typeof bindingState !== 'undefined' && bindingState && bindingState.allowReorganize === null) {
            bindingState.allowReorganize = data.allow_reorganize;
          }
          proceedWithSummaryPrompt(promptOnly, promptOnly, false, '', '');
          return;
        }
        if (res && res.reachable && !res.connected) {
          if (fetchTimeoutId !== null) {
            window.clearTimeout(fetchTimeoutId);
            fetchTimeoutId = null;
          }
          proceedWithCachedFallback(res.error || (data && data.message) || ('HTTP ' + (res.status || '?')));
          return;
        }
        runFullSummaryFetch();
      });
      return;
    }
    runFullSummaryFetch();
  }

  function isRunPromptComposerInputCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if ((el.matches && el.matches('.ql-clipboard')) || (el.closest && el.closest('.ql-clipboard'))) return false;
    if (el.closest && el.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) return false;
    if (typeof isComposerInputCandidate === 'function') {
      return Boolean(isComposerInputCandidate(el));
    }
    if (
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, .input-area-container, input-container, .lm-input-redesign')
    ) {
      return false;
    }
    if (el.disabled || el.readOnly) return false;
    if (el.getAttribute && (el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true')) {
      return false;
    }
    if (!isElementVisible(el)) return false;
    return Boolean(
      el.matches &&
      el.matches('.ql-editor[contenteditable]:not([contenteditable="false"]), [contenteditable]:not([contenteditable="false"])[role="textbox"], textarea')
    );
  }

  function resolveComposerInputForKeydown(targetEl, composerRoot) {
    if (targetEl && targetEl.closest && targetEl.closest('.ql-clipboard')) {
      return null;
    }
    const preferred = resolveRunPromptInputElement(composerRoot, targetEl);
    if (preferred && (!targetEl || preferred === targetEl || preferred.contains(targetEl))) {
      return preferred;
    }
    let candidate = targetEl;
    // contenteditable内の子要素上でCtrl+Enter押下時に一部だけ上書きされるのを防止
    while (
      candidate &&
      candidate.parentElement &&
      candidate.parentElement.nodeType === 1 &&
      candidate.parentElement.isContentEditable &&
      isRunPromptComposerInputCandidate(candidate.parentElement)
    ) {
      candidate = candidate.parentElement;
    }
    candidate = normalizeRunPromptInputElement(candidate);
    if (candidate && isRunPromptComposerInputCandidate(candidate)) {
      return candidate;
    }
    // 非コンポーザ上の操作でメイン入力欄を誤取得しないようtargetElあり時はnullを返す
    return targetEl ? null : preferred;
  }

  function isGeminiSendOrStopButtonElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (isGeminiMicButtonTarget(el)) return false;
    if (el.closest && el.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) return false;
    if (
      el.closest &&
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign')
    ) {
      return false;
    }
    if (
      el.matches &&
      el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], button.stop, [role="button"].stop, button.stop-button, [role="button"].stop-button, [data-test-id="stop-button"]')
    ) {
      return true;
    }
    if (el.closest && el.closest('.send-button-container')) return true;
    if (typeof findPromptRunButton === 'function') {
      const found = findPromptRunButton();
      if (
        found &&
        !isGeminiMicButtonTarget(found) &&
        (found === el || el.contains(found) || (found.closest && found.closest('button, [role="button"]') === el))
      ) {
        return true;
      }
    }
    const inComposer = Boolean(el.closest && el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign, .send-button-container'));
    if (inComposer && hasGeminiStopSignalInButton(el)) return true;
    // mat-iconはaria-hidden="true"を標準付与するため専用可視判定を使用
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, el)
        : (typeof isElementVisible !== 'function' || isElementVisible(icon))
    );
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll('.stop-icon, .send-icon, .send-button-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches('.stop-icon, .send-icon, .send-button-icon')) return true;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'stop' || fontIcon === 'stop_circle' ||
          iconText === 'send' || iconText === 'stop' || iconText === 'stop_circle'
        ) {
          return true;
        }
      }
    }
    const label = el.getAttribute ? String(el.getAttribute('aria-label') || '').trim().toLowerCase() : '';
    if (
      label.includes('プロンプトを送信') ||
      label.includes('send prompt') ||
      label.includes('send message') ||
      label.includes('回答を停止') ||
      label.includes('生成を停止') ||
      label.includes('stop generating') ||
      label.includes('stop response')
    ) {
      return true;
    }
    if (inComposer && (label === '送信' || label === 'send' || label === '停止' || label === 'stop')) {
      return true;
    }
    return false;
  }

  function resolveRunPromptClickTargets(targetEl) {
    const msRunHost = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('ms-run-button') : null;
    if (msRunHost) {
      const clickedBtn = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('button, [role="button"]') : null;
      const popupAttr = clickedBtn ? clickedBtn.getAttribute('aria-haspopup') : '';
      if (popupAttr && popupAttr !== 'false') return null;
      const submitBtn = typeof findSubmitButtonInRunHost === 'function'
        ? findSubmitButtonInRunHost(msRunHost, targetEl)
        : (msRunHost.querySelector('button.ctrl-enter-submits, button, [role="button"]') || msRunHost);
      return { runHost: msRunHost, submitBtn, isGemini: false };
    }
    if (!isGeminiRunPromptContext()) return null;
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      return null;
    }
    const clickedBtn = targetEl && typeof targetEl.closest === 'function' ? targetEl.closest('button, [role="button"]') : null;
    if (!clickedBtn) return null;
    const popupAttr = clickedBtn.getAttribute ? clickedBtn.getAttribute('aria-haspopup') : '';
    if (popupAttr && popupAttr !== 'false') return null;
    if (!isGeminiSendOrStopButtonElement(clickedBtn)) return null;
    return { runHost: clickedBtn, submitBtn: clickedBtn, isGemini: true };
  }

  function canTriggerRunPromptKeydown(ev) {
    if (!ev) return false;
    if (ev.isComposing || ev.keyCode === 229 || ev.which === 229 || ev.key === 'Process' || ev.altKey) {
      return false;
    }
    if (isGeminiRunPromptContext()) {
      const isEnterKey = ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.keyCode === 13;
      return Boolean(isEnterKey && !ev.shiftKey);
    }
    return typeof canTriggerKeyboardSubmit === 'function' ? Boolean(canTriggerKeyboardSubmit(ev)) : false;
  }

  function isTabBoundForRunPrompt() {
    if (typeof hasBindingTransport !== 'undefined' && !hasBindingTransport) {
      return false;
    }
    if (typeof isCurrentTabBoundToApp === 'function') {
      return Boolean(isCurrentTabBoundToApp());
    }
    if (typeof bindingState !== 'undefined' && bindingState) {
      return Boolean(bindingState.connected && bindingState.isCurrentTabBound);
    }
    return false;
  }

  function canProcessRunMonitorEvents() {
    // transport無し単体監視モードでは従来通り送信・停止イベントを捕捉
    if (typeof hasBindingTransport !== 'undefined' && !hasBindingTransport) {
      return typeof isMonitoringActive === 'function' ? Boolean(isMonitoringActive()) : true;
    }
    return isTabBoundForRunPrompt();
  }

  function canInterceptManualSubmit(runHost, submitBtn, inputEl) {
    if (
      !hasBindingTransport ||
      !isTabBoundForRunPrompt() ||
      !isMonitoringActive() ||
      typeof fetchSummaryPromptForSubmit !== 'function' ||
      (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive())
    ) {
      return false;
    }
    if (!inputEl) return false;
    const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
    const existingText = readComposerTextForAppend(inputEl);
    if ((!snap || !snap.hasContent) && !existingText.trim()) {
      return false;
    }
    const cached = typeof getCachedSummaryPromptIfValid === 'function' ? getCachedSummaryPromptIfValid() : null;
    const cachedPrompt = cached ? cached.promptText : '';
    const cachedCombined = cached ? cached.combinedText : '';
    if (hasAiskelContextInConversation(cachedPrompt, cachedCombined)) {
      return false;
    }
    const isSlideMode = typeof bindingState !== 'undefined' && bindingState && bindingState.currentMode === 'slide';
    // 既存プロンプト+バンドル貼付済みでも、階層変更ポリシーが変わっている場合はRun前に差し替える
    if (
      !isSlideMode &&
      hasSummaryBundleMarkerInText(existingText) &&
      typeof hasReorganizePolicySectionInText === 'function' &&
      hasReorganizePolicySectionInText(existingText)
    ) {
      const curPolicy = typeof extractReorganizePolicySectionFromText === 'function'
        ? extractReorganizePolicySectionFromText(existingText)
        : '';
      const cachedPolicy = cachedPrompt && typeof extractReorganizePolicySectionFromText === 'function'
        ? extractReorganizePolicySectionFromText(cachedPrompt)
        : '';
      if (cachedPolicy) {
        return curPolicy !== cachedPolicy;
      }
      if (
        typeof bindingState !== 'undefined' &&
        bindingState &&
        typeof bindingState.allowReorganize === 'boolean' &&
        typeof doesReorganizePolicyMatchAllow === 'function'
      ) {
        return !doesReorganizePolicyMatchAllow(curPolicy, bindingState.allowReorganize);
      }
      return true;
    }
    if (hasAiskelPromptOrSummaryInInput(existingText, cachedPrompt, cachedCombined)) {
      return false;
    }
    return true;
  }

  function handleRunButtonClickEvent(ev) {
    if (typeof ev.button === 'number' && ev.button !== 0) return;
    if (!ev.isTrusted && matchesManualSubmitBypassTarget(ev.target)) {
      pendingManualSubmitTarget = null;
      if (canProcessRunMonitorEvents()) {
        handleManualSubmitAction();
      }
      return;
    }
    const canMonitorNow = canProcessRunMonitorEvents();
    const monitoringAlive = typeof isMonitoringActive === 'function' && isMonitoringActive();
    // 未紐づけかつ非監視時はDOM探索や送信イベント捕捉を一切行わず即抜ける
    if (!canMonitorNow && !monitoringAlive) {
      pendingManualSubmitTarget = null;
      return;
    }
    const rawTarget = ev.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : rawTarget;
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('[data-aiskel-ui="true"]')) {
      return;
    }
    const clickTargets = resolveRunPromptClickTargets(targetEl);
    if (!clickTargets) return;
    const { runHost, submitBtn } = clickTargets;
    if (!isElementVisible(runHost) || isExplicitButtonDisabled(runHost)) return;
    if (submitBtn && submitBtn !== runHost) {
      if (isExplicitButtonDisabled(submitBtn)) return;
    } else if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(runHost)) {
      return;
    }
    if (!ev.isTrusted) {
      handleAutoSubmitAction();
      return;
    }
    if (runHost.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      if (canMonitorNow && !isInferring()) {
        handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      }
      return;
    }
    if (isInferring() || hasRunPromptStopSignal(submitBtn, runHost)) {
      clearAutoRunTimer();
      if (typeof clearPendingSubmit === 'function') clearPendingSubmit();
      userCancelledRun = true;
      userCancelRequestedAt = Date.now();
      resubmitRequestedAt = 0;
      consecutiveAutoRuns = 0;
      lastAutoRunCommandKey = '';
      return;
    }
    // 一時通信断や切断後は停止キャンセル以外の通常手動送信を捕捉せず通過させる
    if (!canMonitorNow) {
      pendingManualSubmitTarget = null;
      return;
    }
    if (runPromptAppendInFlight || (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation();
      }
      return;
    }
    const composerRoot = resolveRunPromptComposerRoot(runHost);
    const inputEl = resolveRunPromptInputElement(composerRoot, runHost);
    if (!canInterceptManualSubmit(runHost, submitBtn, inputEl)) {
      const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
      const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
      handleManualSubmitAction({ trackPendingSubmit: hasInputContent });
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') {
      ev.stopImmediatePropagation();
    }
    interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl);
  }

  function handleRunKeydownEvent(ev) {
    const canMonitorNow = canProcessRunMonitorEvents();
    const monitoringAlive = typeof isMonitoringActive === 'function' && isMonitoringActive();
    if (!canMonitorNow && !monitoringAlive) {
      return;
    }
    // IME確定操作やAlt修飾付きキーは送信しないため状態更新せず通過させる
    if (isInferring() || !canTriggerRunPromptKeydown(ev)) {
      return;
    }
    const isGemini = isGeminiRunPromptContext();
    const rawTarget = ev.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : (rawTarget && rawTarget.nodeType === 1 ? rawTarget : document.activeElement);
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest(RUN_PROMPT_EXCLUDED_HOST_SELECTOR)) {
      if (!isGemini && canMonitorNow) {
        handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      }
      return;
    }
    const { activeHost: runHost, activeBtn: submitBtn } = resolveActiveRunTargets(null, null);
    const composerRoot = resolveRunPromptComposerRoot(runHost || targetEl);
    const inputEl = resolveComposerInputForKeydown(targetEl, composerRoot);
    // Geminiではコンポーザ入力欄外のEnter（ボタンやリンク・ダイアログ操作）を送信扱いにしない
    if (isGemini && !inputEl) {
      return;
    }
    if (!canMonitorNow) {
      if (osTriggerRunInFlight || !ev.isTrusted) {
        handleAutoSubmitAction();
      }
      return;
    }
    if (osTriggerRunInFlight || !ev.isTrusted) {
      handleAutoSubmitAction();
      return;
    }
    if (runPromptAppendInFlight || (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight)) {
      ev.preventDefault();
      ev.stopPropagation();
      if (typeof ev.stopImmediatePropagation === 'function') {
        ev.stopImmediatePropagation();
      }
      return;
    }
    if (!submitBtn || !isTargetSendableForManualBypass(runHost, submitBtn)) {
      if (isGemini) {
        const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
        const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
        const isAttachmentLoading = Boolean(snap && snap.isAttachmentLoading);
        const hasStopSignal = typeof hasGeminiComposerStopSignal === 'function' && hasGeminiComposerStopSignal();
        // 入力直後等で送信ボタン未取得でも入力ありなら初回プロンプト挿入を優先して捕捉する
        if (!submitBtn && hasInputContent && !isAttachmentLoading && !hasStopSignal) {
          if (canInterceptManualSubmit(runHost, null, inputEl)) {
            ev.preventDefault();
            ev.stopPropagation();
            if (typeof ev.stopImmediatePropagation === 'function') {
              ev.stopImmediatePropagation();
            }
            interceptRunAndInsertSummaryPrompt(runHost, null, inputEl);
            return;
          }
          const micVisible = typeof hasVisibleGeminiMicButton === 'function' && hasVisibleGeminiMicButton();
          if (!micVisible) {
            handleManualSubmitAction({ trackPendingSubmit: true });
          }
        }
        return;
      }
      handleManualSubmitAction({ trackPendingSubmit: false, captureCopyResponse: false });
      return;
    }
    if (!canInterceptManualSubmit(runHost, submitBtn, inputEl)) {
      const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(submitBtn || inputEl) : null;
      const hasInputContent = Boolean((snap && snap.hasContent) || (inputEl && readComposerTextForAppend(inputEl).trim()));
      handleManualSubmitAction({ trackPendingSubmit: hasInputContent });
      return;
    }
    ev.preventDefault();
    ev.stopPropagation();
    if (typeof ev.stopImmediatePropagation === 'function') {
      ev.stopImmediatePropagation();
    }
    interceptRunAndInsertSummaryPrompt(runHost, submitBtn, inputEl);
  }

  function recordPendingCopyResponsePaste(dispatchCtx, succeeded) {
    const snap = typeof getPromptInputSnapshot === 'function'
      ? getPromptInputSnapshot(typeof findPromptRunButton === 'function' ? findPromptRunButton() : null)
      : null;
    const initialCapturedText = (
      snap &&
      snap.hasText &&
      snap.text !== (dispatchCtx ? dispatchCtx.inputTextBefore : '')
    ) ? snap.text : '';
    const token = ++copyResponsePasteSeq;
    if (dispatchCtx) {
      dispatchCtx.isCopyResponseDispatch = true;
      dispatchCtx.copyResponsePasteToken = token;
    }
    const info = {
      token,
      url: window.location.href,
      threadKey: typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '',
      at: Date.now(),
      pasteSeqBefore: dispatchCtx ? dispatchCtx.pasteSeqBefore : pasteEventSeq,
      inputTextBefore: dispatchCtx ? dispatchCtx.inputTextBefore : '',
      chipCountBefore: dispatchCtx ? dispatchCtx.chipCountBefore : 0,
      hadContentBefore: dispatchCtx ? Boolean(dispatchCtx.hadContentBefore) : false,
      commandOk: Boolean(succeeded),
      capturedText: initialCapturedText,
    };
    pendingCopyResponsePaste = info;
    if (!initialCapturedText) {
      window.setTimeout(() => {
        if (pendingCopyResponsePaste !== info) return;
        const delayedSnap = typeof getPromptInputSnapshot === 'function'
          ? getPromptInputSnapshot(typeof findPromptRunButton === 'function' ? findPromptRunButton() : null)
          : null;
        if (
          delayedSnap &&
          delayedSnap.hasText &&
          !delayedSnap.hasChips &&
          delayedSnap.text !== info.inputTextBefore
        ) {
          info.capturedText = delayedSnap.text;
        }
      }, 250);
    }
  }

  function clearPendingCopyResponseSubmit(options) {
    const opts = options || {};
    if (opts.restorePaste && pendingCopyResponseSubmit && pendingCopyResponseSubmit.sourcePaste && !pendingCopyResponsePaste) {
      pendingCopyResponsePaste = pendingCopyResponseSubmit.sourcePaste;
    }
    pendingCopyResponseSubmit = null;
  }

  function capturePendingCopyResponseOnSubmit(isAutoSubmit, autoCtxSnapshot) {
    // 前回送信の未反映状態が次回の無関係な送信ターンへ誤爆するのを防止
    if (pendingCopyResponseSubmit && typeof tryMarkPendingCopyResponseTurn === 'function') {
      tryMarkPendingCopyResponseTurn();
    }
    pendingCopyResponseSubmit = null;
    if (!pendingCopyResponsePaste) return false;
    const info = pendingCopyResponsePaste;
    const ctxRef = isAutoSubmit ? (autoCtxSnapshot || pendingAutoRunContext || null) : null;
    if (isAutoSubmit && ctxRef && !ctxRef.isCopyResponseDispatch) {
      pendingCopyResponsePaste = null;
      return false;
    }
    if (
      isAutoSubmit &&
      ctxRef &&
      ctxRef.copyResponsePasteToken &&
      info.token !== ctxRef.copyResponsePasteToken
    ) {
      pendingCopyResponsePaste = null;
      return false;
    }
    const curThreadKey = typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '';
    if (info.threadKey && curThreadKey && curThreadKey !== info.threadKey) {
      pendingCopyResponsePaste = null;
      return false;
    }
    const runBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
    const snap = typeof getPromptInputSnapshot === 'function' ? getPromptInputSnapshot(runBtn) : null;
    if (!snap || !snap.hasContainer || !snap.hasContent) {
      pendingCopyResponsePaste = null;
      return false;
    }
    if (typeof isProtectedInstructionTurnText === 'function' && isProtectedInstructionTurnText(snap.text)) {
      pendingCopyResponsePaste = null;
      return false;
    }
    let matchesCopyPaste = false;
    if (isAutoSubmit && ctxRef && ctxRef.isCopyResponseDispatch) {
      matchesCopyPaste = true;
    } else if (snap.hasChips && snap.chipCount > info.chipCountBefore) {
      if (!snap.hasText) {
        matchesCopyPaste = true;
      } else if (
        (typeof hasAiskelCopyPayloadStructure === 'function' && hasAiskelCopyPayloadStructure(snap.text, null)) ||
        (info.capturedText && snap.text === info.capturedText) ||
        (info.hadContentBefore && snap.text === info.inputTextBefore)
      ) {
        matchesCopyPaste = true;
      }
    } else if (snap.hasText && !snap.hasChips) {
      if (typeof hasAiskelCopyPayloadStructure === 'function' && hasAiskelCopyPayloadStructure(snap.text, null)) {
        matchesCopyPaste = true;
      } else if (info.capturedText && snap.text === info.capturedText) {
        matchesCopyPaste = true;
      } else if (
        !info.capturedText &&
        pasteEventSeq > info.pasteSeqBefore &&
        snap.text !== info.inputTextBefore &&
        (!info.hadContentBefore || snap.text.length > info.inputTextBefore.length)
      ) {
        matchesCopyPaste = true;
      }
    }
    pendingCopyResponsePaste = null;
    if (!matchesCopyPaste) return false;
    const ctx = typeof getTurnContext === 'function' ? getTurnContext() : { userTurns: [] };
    pendingCopyResponseSubmit = {
      at: Date.now(),
      threadKey: curThreadKey,
      existingUserTurns: (ctx.userTurns || []).slice(),
      sourcePaste: info,
    };
    return true;
  }

  function tryMarkPendingCopyResponseTurn() {
    if (!pendingCopyResponseSubmit) return false;
    const elapsed = Date.now() - pendingCopyResponseSubmit.at;
    const curThreadKey = typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '';
    if (elapsed > 30000 || (pendingCopyResponseSubmit.threadKey && curThreadKey && curThreadKey !== pendingCopyResponseSubmit.threadKey)) {
      pendingCopyResponseSubmit = null;
      return false;
    }
    if (typeof getTurnContext !== 'function') return false;
    const ctx = getTurnContext();
    if (!ctx || !Array.isArray(ctx.userTurns) || !ctx.userTurns.length) return false;
    const existingSet = new Set(pendingCopyResponseSubmit.existingUserTurns || []);
    const latestUserTurn = ctx.userTurns[ctx.userTurns.length - 1];
    if (!latestUserTurn || existingSet.has(latestUserTurn)) {
      return false;
    }
    const turnText = typeof extractUserTurnTextForCleanup === 'function'
      ? extractUserTurnTextForCleanup(latestUserTurn)
      : '';
    if (typeof isProtectedInstructionTurnText === 'function' && isProtectedInstructionTurnText(turnText)) {
      pendingCopyResponseSubmit = null;
      return false;
    }
    if (typeof markCopyResponseUserTurn === 'function') {
      markCopyResponseUserTurn(latestUserTurn);
    }
    pendingCopyResponseSubmit = null;
    return true;
  }

  function cancelScheduledTurnCleanup() {
    if (cleanupScheduledTimer !== null) {
      window.clearTimeout(cleanupScheduledTimer);
      cleanupScheduledTimer = null;
    }
  }

  function isBusyForTurnCleanup(ignoreCleanupSelf) {
    return (
      !isMonitoringActive() ||
      isInferring() ||
      wasInferring ||
      userCancelledRun ||
      settleTimer !== null ||
      pendingSubmitCtx !== null ||
      pendingCopyResponseSubmit !== null ||
      autoRunTimer !== null ||
      autoRunVerifyTimer !== null ||
      autoRunCleanupInFlight ||
      osTriggerRunInFlight ||
      runPromptAppendInFlight ||
      reverifyInFlight ||
      (!ignoreCleanupSelf && cleanupTurnsInFlight) ||
      (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
      (!ignoreCleanupSelf && typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight()) ||
      (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
      (typeof autoSplitStartInFlight !== 'undefined' && autoSplitStartInFlight) ||
      (typeof autoSplitAdvanceInFlight !== 'undefined' && autoSplitAdvanceInFlight) ||
      (typeof configInferStartInFlight !== 'undefined' && configInferStartInFlight) ||
      (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) ||
      inFlightKeys.size > 0
    );
  }

  function schedulePostVerificationCleanup(result) {
    cancelScheduledTurnCleanup();
    if (typeof cleanupUnusedChatTurns !== 'function' || typeof collectDeletableTurnEntries !== 'function') {
      return;
    }
    if (
      result &&
      (result.status === 'aborted' || result.reason === 'inferring' || result.reason === 'in_flight' || result.reason === 'not_bound')
    ) {
      return;
    }
    if (isBusyForTurnCleanup(false)) return;
    cleanupScheduledTimer = window.setTimeout(async () => {
      cleanupScheduledTimer = null;
      if (isBusyForTurnCleanup(false)) return;
      if (typeof hasOpenCdkDialog === 'function' && hasOpenCdkDialog()) return;
      const entries = collectDeletableTurnEntries({ skipWhileInferring: true });
      if (!entries.length) return;
      const expectedThreadKey = typeof getCleanupThreadKey === 'function' ? getCleanupThreadKey() : '';
      const activeEl = document.activeElement;
      const promptInput = typeof findPromptInputElement === 'function' ? findPromptInputElement() : null;
      const hadComposerFocus = Boolean(
        promptInput && activeEl && (activeEl === promptInput || promptInput.contains(activeEl))
      );
      cleanupTurnsInFlight = true;
      try {
        const res = await cleanupUnusedChatTurns({
          skipWhileInferring: true,
          expectedThreadKey,
        });
        if (
          res &&
          res.deletedCount > 0 &&
          !isBusyForTurnCleanup(true) &&
          (!expectedThreadKey || (typeof getCleanupThreadKey === 'function' && getCleanupThreadKey() === expectedThreadKey))
        ) {
          if (typeof scrollChatToBottom === 'function') {
            scrollChatToBottom();
          }
          if (hadComposerFocus && !(typeof hasOpenCdkDialog === 'function' && hasOpenCdkDialog())) {
            const curInput = (promptInput && promptInput.isConnected)
              ? promptInput
              : (typeof findPromptInputElement === 'function' ? findPromptInputElement() : null);
            const curActive = document.activeElement;
            const focusSafeToRestore = (
              !curActive ||
              curActive === document.body ||
              curActive === document.documentElement ||
              (curInput && (curActive === curInput || curInput.contains(curActive)))
            );
            if (focusSafeToRestore && curInput && typeof curInput.focus === 'function') {
              try { curInput.focus(); } catch (_e) {}
            }
          }
        }
      } catch (_e) {
      } finally {
        cleanupTurnsInFlight = false;
      }
    }, 80);
  }

  function executeResponseVerification(ctx, currentSig, finishedRunSeq, options) {
    const opts = options || {};
    const forceReverify = Boolean(opts.forceReverify);
    const rawNotifyResult = typeof opts.onComplete === 'function' ? opts.onComplete : () => {};
    const notifyResult = (result) => {
      try {
        rawNotifyResult(result);
      } finally {
        if (!opts.skipPostCleanup && typeof schedulePostVerificationCleanup === 'function') {
          schedulePostVerificationCleanup(result);
        }
      }
    };
    if (typeof isMonitoringActive === 'function' && !isMonitoringActive()) {
      const msg = 'タブの監視が停止したため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      notifyResult({ ok: false, status: 'aborted', reason: 'monitoring_inactive', message: msg });
      return;
    }
    const normalizeExecutionSite = (rawSite) => {
      if (typeof rawSite !== 'string') return '';
      const cleaned = rawSite.trim().toLowerCase();
      if (cleaned === 'gemini') return 'gemini';
      if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
        return 'aistudio';
      }
      return '';
    };
    const inferExecutionSiteFromUrl = (urlStr) => {
      if (typeof urlStr !== 'string') return '';
      const trimmed = urlStr.trim();
      if (!trimmed) return '';
      try {
        const u = new URL(trimmed);
        if (u.protocol === 'https:' && u.hostname === 'gemini.google.com') return 'gemini';
        if (u.protocol === 'https:' && u.hostname === 'aistudio.google.com') return 'aistudio';
      } catch (_e) {
        if (/^https:\/\/gemini\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'gemini';
        if (/^https:\/\/aistudio\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'aistudio';
      }
      return '';
    };
    const initialUrl = window.location.href;
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const verificationExpectedUrl = opts.expectedUrl || initialUrl;
    const explicitSite = normalizeExecutionSite(opts.sourceSite || opts.source_site);
    const verificationSite = (
      inferExecutionSiteFromUrl(verificationExpectedUrl) ||
      inferExecutionSiteFromUrl(initialUrl) ||
      hostSite ||
      explicitSite
    );
    const initialInvalidRoute = (
      (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(initialUrl)) ||
      (typeof isKnownPromptHost === 'function' &&
        typeof parseThreadLocation === 'function' &&
        isKnownPromptHost(initialUrl) &&
        (() => {
          const loc = parseThreadLocation(initialUrl);
          return !loc || !loc.isPromptRoute;
        })())
    );
    const initialThreadMismatch = Boolean(
      opts.expectedUrl &&
      (typeof isThreadLocationCompatible === 'function'
        ? !isThreadLocationCompatible(opts.expectedUrl, initialUrl)
        : initialUrl !== opts.expectedUrl)
    );
    if (initialInvalidRoute || initialThreadMismatch) {
      const msg = '画面またはスレッドが切り替わったため実行を中断しました';
      if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
      notifyResult({ ok: false, status: 'aborted', reason: 'thread_changed', message: msg });
      return;
    }
    const stopHandoffRequested = (
      typeof hasHandoffStopSignalInTurns === 'function' && hasHandoffStopSignalInTurns(ctx.modelTurns)
    );
    const autoRunEnabledNow = typeof isAutoRunEffectiveEnabled === 'function' && isAutoRunEffectiveEnabled();
    const isDiscoveryCtx = (
      typeof isDiscoveryUserContext === 'function' && isDiscoveryUserContext(ctx)
    );
    const isStrictDiscovery = (
      isDiscoveryCtx &&
      (typeof isStrictDiscoveryTurnContext !== 'function' || isStrictDiscoveryTurnContext(ctx))
    );
    const discoveryDetected = (
      typeof hasDiscoveryDirectiveInTurns === 'function' &&
      hasDiscoveryDirectiveInTurns(ctx.modelTurns, { discoveryContext: isDiscoveryCtx })
    );
    const hasPatchBlock = typeof hasPatchBlockInTurns === 'function' && hasPatchBlockInTurns(ctx.modelTurns);
    const hasCodeBlock = typeof hasCodeBlockInTurns === 'function' && hasCodeBlockInTurns(ctx.modelTurns);
    const hasApplyCommandMention = typeof hasApplyCommandInTurns === 'function' && hasApplyCommandInTurns(ctx.modelTurns);
    const isSecondStageThread = (
      typeof isSecondStageDiscoveryHandoffText === 'function' &&
      typeof extractSingleTurnText === 'function' &&
      Array.isArray(ctx.userTurns) &&
      ctx.userTurns.some((t) => isSecondStageDiscoveryHandoffText(extractSingleTurnText(t)))
    );
    const isSpecializedNonDiscoveryTab = Boolean(
      bindingState &&
      (bindingState.discoveryTaskActive || bindingState.autoSplitActive || bindingState.configInferActive)
    );
    // 1度目Discoveryフェーズではコードブロックではなく<dirs>と終了サインを最優先で検証する
    if (isDiscoveryCtx) {
      if (hasHandoffTransport && discoveryDetected && !stopHandoffRequested && (autoRunEnabledNow || autoRunAllowed || forceReverify)) {
        const userPromptText = typeof extractDiscoveryUserPromptText === 'function' ? extractDiscoveryUserPromptText(ctx) : '';
        triggerPatchHandoff(ctx, finishedRunSeq, false, {
          discovery: true,
          userPromptText,
          forceReverify,
          expectedUrl: verificationExpectedUrl,
          sourceSite: verificationSite || undefined,
          onDone: notifyResult,
        });
        return;
      }
      if (stopHandoffRequested && (!hasPatchBlock || isStrictDiscovery)) {
        if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
          triggerNoPatchTask(ctx, finishedRunSeq, {
            discoveryContext: true,
            stopHandoff: true,
            hasCodeBlock,
            hasApplyCommandMention,
            forceReverify,
            expectedUrl: verificationExpectedUrl,
            sourceSite: verificationSite || undefined,
            onDone: notifyResult,
          });
        } else {
          const stopDedupKey = currentSig + '::m' + manualActionEpoch + '::DISCOVERY_STOP';
          if (forceReverify || !executedKeys.has(stopDedupKey)) {
            markExecuted(stopDedupKey);
            if (typeof clearErrorPanel === 'function') clearErrorPanel();
            showToast('aiskel 終了合図を検知したため1度目探索を完了しました', false);
          }
          notifyResult({
            ok: true,
            status: 'completed',
            action: 'discovery_stop',
            message: 'aiskel 終了合図を検知したため1度目探索を完了しました',
          });
        }
        return;
      }
      if (isStrictDiscovery && !discoveryDetected) {
        if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
          triggerNoPatchTask(ctx, finishedRunSeq, {
            discoveryContext: true,
            hasCodeBlock,
            hasApplyCommandMention,
            forceReverify,
            expectedUrl: verificationExpectedUrl,
            sourceSite: verificationSite || undefined,
            onDone: notifyResult,
          });
        } else if (!autoRunEnabledNow && hasHandoffTransport) {
          const noDirOffKey = currentSig + '::m' + manualActionEpoch + '::NO_DIRS_OFF';
          if (forceReverify || !executedKeys.has(noDirOffKey)) {
            markExecuted(noDirOffKey);
            reportBridgeError(
              'aiskel 探索出力未完了',
              '1度目探索の有効な <dirs>...</dirs> を検出せずに推論が完了しました（意図的に終了する場合は末尾に [AISKEL-DONE] を出力してください）。'
            );
          }
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'missing_discovery_dirs',
            action: 'no_dirs',
            message: '1度目探索の有効な <dirs>...</dirs> を検出できませんでした',
          });
        } else {
          const msg = '1度目探索の有効な <dirs>...</dirs> を検出できませんでした';
          if (forceReverify) showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'missing_discovery_dirs',
            action: 'no_dirs',
            message: msg,
          });
        }
        return;
      }
    } else if (forceReverify && hasHandoffTransport && discoveryDetected && !stopHandoffRequested && !isSecondStageThread && !isSpecializedNonDiscoveryTab) {
      // リロードや仮想スクロールで1度目プロンプト文脈が脱落した状態からの手動再検証を救済
      const userPromptText = typeof extractDiscoveryUserPromptText === 'function' ? extractDiscoveryUserPromptText(ctx) : '';
      triggerPatchHandoff(ctx, finishedRunSeq, false, {
        discovery: true,
        userPromptText,
        forceReverify,
        expectedUrl: verificationExpectedUrl,
        sourceSite: verificationSite || undefined,
        onDone: notifyResult,
      });
      return;
    }
    // 自動送信ON時または手動再検証時は置換コード・終了合図検知で引き継ぎ/適用を起動
    if ((autoRunEnabledNow || forceReverify) && hasHandoffTransport && (hasPatchBlock || stopHandoffRequested)) {
      triggerPatchHandoff(ctx, finishedRunSeq, stopHandoffRequested, {
        hasPatchBlock,
        forceReverify,
        expectedUrl: verificationExpectedUrl,
        sourceSite: verificationSite || undefined,
        onDone: notifyResult,
      });
      return;
    }
    if (hasPatchBlock && typeof presentPatchIntentFromTurns === 'function') {
      const intentDedupKey = currentSig + '::m' + manualActionEpoch + '::PATCH_INTENT';
      if (forceReverify || !executedKeys.has(intentDedupKey)) {
        const shown = presentPatchIntentFromTurns(ctx, {
          hasPatchBlock: true,
          statusLabel: stopHandoffRequested ? 'パッチ検知（完了合図あり）' : 'パッチ検知（確認待ち）',
        });
        if (shown) {
          markExecuted(intentDedupKey);
        }
      }
    }
    if (stopHandoffRequested) {
      const stopDedupKey = currentSig + '::m' + manualActionEpoch + '::HANDOFF_STOP';
      if (forceReverify || !executedKeys.has(stopDedupKey)) {
        markExecuted(stopDedupKey);
        if (typeof clearErrorPanel === 'function') clearErrorPanel();
        showToast('aiskel 終了合図を検知したため処理を完了しました', false);
      }
      notifyResult({
        ok: true,
        status: 'completed',
        action: 'handoff_stop',
        message: 'aiskel 終了合図を検知したため処理を完了しました',
      });
      return;
    }
    const commands = extractLatestCommands(ctx.modelTurns);
    if (!commands.length) {
      const isTaskWorkflow = Boolean(
        isDiscoveryCtx ||
        bindingState.isAutoGeneratedTab ||
        bindingState.discoveryTaskActive ||
        bindingState.autoSplitActive ||
        bindingState.configInferActive
      );
      if ((autoRunEnabledNow || (forceReverify && isTaskWorkflow)) && hasHandoffTransport && typeof triggerNoPatchTask === 'function') {
        triggerNoPatchTask(ctx, finishedRunSeq, {
          discoveryContext: isDiscoveryCtx,
          hasCodeBlock,
          hasApplyCommandMention,
          forceReverify,
          expectedUrl: verificationExpectedUrl,
          sourceSite: verificationSite || undefined,
          onDone: notifyResult,
        });
      } else if (
        !autoRunEnabledNow &&
        hasHandoffTransport &&
        !hasPatchBlock &&
        !stopHandoffRequested &&
        !discoveryDetected &&
        isTaskWorkflow
      ) {
        const noPatchOffKey = currentSig + '::m' + manualActionEpoch + '::NO_PATCH_OFF';
        const errorTitle = isDiscoveryCtx
          ? 'aiskel 探索出力未完了'
          : 'aiskel コードブロック／コマンド未出力完了';
        const reasonDetail = isDiscoveryCtx
          ? '1度目探索の有効な <task> / <dirs> を検出せずに推論が完了しました（自動送信OFFのため次フェーズへの進行を停止しました）。'
          : (hasApplyCommandMention
            ? 'aiskel a は記載されていますが適用可能なパッチがなく、自動送信OFFのため次タスクへの進行を停止しました。'
            : (hasCodeBlock
              ? '適用可能なパッチ・aiskel c コマンドを検出せずに推論が完了しました（自動送信OFFのため次タスクへの進行を停止しました）。'
              : 'コードブロック・パッチ・aiskel c コマンドを検出せずに推論が完了しました（自動送信OFFのため次タスクへの進行を停止しました）。'));
        if (forceReverify || !executedKeys.has(noPatchOffKey)) {
          markExecuted(noPatchOffKey);
          reportBridgeError(errorTitle, reasonDetail);
        }
        notifyResult({
          ok: false,
          status: 'not_found',
          reason: 'no_actionable_target',
          hasCodeBlock,
          hasApplyCommandMention,
          message: reasonDetail,
        });
      } else if (forceReverify) {
        const hasUnclosedPatch = (
          !hasPatchBlock &&
          typeof hasUnclosedPatchStructure === 'function' &&
          typeof extractFullResponseText === 'function' &&
          hasUnclosedPatchStructure(extractFullResponseText(ctx.modelTurns))
        );
        if (hasPatchBlock && !hasHandoffTransport) {
          const msg = 'パッチブロックを検出しましたが引き継ぎ機能が利用できません';
          showToast('aiskel 再検証: ' + msg, true);
          notifyResult({ ok: false, status: 'error', reason: 'no_handoff_transport', hasCodeBlock, message: msg });
        } else if (hasUnclosedPatch) {
          const msg = '未完了のパッチ構文（閉じていない <<<< または <commit>）を検出しました';
          showToast('aiskel 再検証: ' + msg, true);
          notifyResult({ ok: false, status: 'not_found', reason: 'incomplete_patch', hasCodeBlock, message: msg });
        } else {
          const msg = hasApplyCommandMention
            ? 'aiskel a は記載されていますが適用可能なパッチが見つかりませんでした'
            : (hasCodeBlock
              ? 'コードブロックは検出されましたが、実行可能な aiskel c コマンドやパッチが見つかりませんでした'
              : '実行可能なコードブロック・パッチ・aiskel c コマンドが見つかりませんでした');
          showToast('aiskel 再検証: ' + msg, Boolean(hasApplyCommandMention));
          notifyResult({
            ok: false,
            status: 'not_found',
            reason: 'no_actionable_target',
            hasCodeBlock,
            hasApplyCommandMention,
            message: msg,
          });
        }
      } else {
        notifyResult({
          ok: false,
          status: 'not_found',
          reason: 'no_actionable_target',
          hasCodeBlock,
          hasApplyCommandMention,
          message: '実行対象が見つかりませんでした',
        });
      }
      return;
    }
    const turnId = buildTurnIdentifier(ctx, finishedRunSeq);
    const commandsKey = commands.join('||');
    const dedupKey = turnId + '::' + commandsKey;
    if ((!forceReverify && executedKeys.has(dedupKey)) || inFlightKeys.has(dedupKey)) {
      notifyResult({
        ok: false,
        status: 'skipped',
        reason: inFlightKeys.has(dedupKey) ? 'in_flight' : 'already_executed',
        action: 'commands',
        commands,
        message: inFlightKeys.has(dedupKey) ? 'コマンドを送信中です' : 'このコマンドは既に実行済みです',
      });
      return;
    }
    const preRunBtn = findPromptRunButton();
    // Gemini空入力時は送信ボタンが隠れるため入力欄要素フォールバックでスナップショットを取得
    const preInputFallback = !preRunBtn && typeof findAutoRunPromptInputElement === 'function'
      ? findAutoRunPromptInputElement()
      : null;
    const preSnap = getPromptInputSnapshot(preRunBtn || preInputFallback);
    const dispatchCtx = {
      url: window.location.href,
      resolvedUrl: window.location.href,
      isCopyResponseDispatch: true,
      copyResponsePasteToken: 0,
      resetConsecutiveCounter: forceReverify,
      modelTurnRefs: ctx.modelTurns.slice(),
      modelTurnSigs: ctx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn])),
      modelContentSig: buildModelContentSignature(ctx),
      userTurnCountBefore: ctx.userTurnCount,
      commandsKey,
      pasteSeqBefore: pasteEventSeq,
      inputTextBefore: preSnap.text,
      chipCountBefore: preSnap.chipCount,
      chipSignatureBefore: preSnap.chipSignature,
      hadContentBefore: preSnap.hasContent,
      responsePasted: false,
      commandOk: false,
    };
    inFlightKeys.add(dedupKey);
    const dispatchSite = inferExecutionSiteFromUrl(dispatchCtx.url) || verificationSite;
    dispatchCommands(
      {
        turn_id: turnId,
        commands,
        source_site: dispatchSite || undefined,
        source_url: dispatchCtx.url,
        tab_url: dispatchCtx.url,
        tab_title: document.title || '',
        page_focused: document.hasFocus() && document.visibilityState === 'visible',
        force: forceReverify,
        reverify: forceReverify,
      },
      (succeeded, responseData) => {
        inFlightKeys.delete(dedupKey);
        if (!isMonitoringActive()) {
          const msg = 'タブの監視が停止したため実行を中断しました';
          if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'aborted',
            reason: 'monitoring_inactive',
            action: 'commands',
            commands,
            message: msg,
          });
          return;
        }
        const callbackUrl = window.location.href;
        const callbackInvalidRoute = (
          (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(callbackUrl)) ||
          (typeof isKnownPromptHost === 'function' &&
            typeof parseThreadLocation === 'function' &&
            isKnownPromptHost(callbackUrl) &&
            (() => {
              const loc = parseThreadLocation(callbackUrl);
              return !loc || !loc.isPromptRoute;
            })())
        );
        const callbackThreadCompatible = typeof isThreadLocationCompatible === 'function'
          ? isThreadLocationCompatible(dispatchCtx.resolvedUrl || dispatchCtx.url, callbackUrl)
          : callbackUrl === dispatchCtx.url;
        if (callbackInvalidRoute || !callbackThreadCompatible) {
          const msg = '画面またはスレッドが切り替わったため実行を中断しました';
          if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'aborted',
            reason: 'thread_changed',
            action: 'commands',
            commands,
            message: msg,
          });
          return;
        }
        const inferringNow = typeof isInferring === 'function' && isInferring();
        const resubmitWindowMs = typeof RESUBMIT_WINDOW_MS === 'number' ? RESUBMIT_WINDOW_MS : 2500;
        const hasRecentResubmit = typeof resubmitRequestedAt === 'number' && resubmitRequestedAt > 0 && (Date.now() - resubmitRequestedAt) <= resubmitWindowMs;
        const manualFlowActive = Boolean(
          hasRecentResubmit ||
          (typeof pendingSubmitCtx !== 'undefined' && pendingSubmitCtx !== null) ||
          (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) ||
          (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
          (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
          (typeof osTriggerRunInFlight !== 'undefined' && osTriggerRunInFlight) ||
          (typeof autoRunTimer !== 'undefined' && autoRunTimer !== null) ||
          (typeof autoRunVerifyTimer !== 'undefined' && autoRunVerifyTimer !== null) ||
          (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive())
        );
        if (inferringNow || manualFlowActive) {
          const msg = '新しい送信または推論が開始されたため実行を中断しました';
          if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'aborted',
            reason: inferringNow ? 'inferring' : 'operation_in_flight',
            action: 'commands',
            commands,
            message: msg,
          });
          return;
        }
        const callbackThreadIntact = typeof isAutoRunThreadIntact === 'function'
          ? isAutoRunThreadIntact(dispatchCtx)
          : true;
        if (!callbackThreadIntact) {
          const msg = '画面またはスレッドが切り替わったため実行を中断しました';
          if (forceReverify && typeof showToast === 'function') showToast('aiskel 再検証: ' + msg, true);
          notifyResult({
            ok: false,
            status: 'aborted',
            reason: 'thread_changed',
            action: 'commands',
            commands,
            message: msg,
          });
          return;
        }
        const didPaste = Boolean(responseData && responseData.pasted);
        const serverSkipped = Boolean(succeeded && !didPaste && responseData && responseData.skipped);
        dispatchCtx.responsePasted = didPaste;
        dispatchCtx.commandOk = Boolean(succeeded);
        if (didPaste) {
          recordPendingCopyResponsePaste(dispatchCtx, succeeded);
        }
        if (succeeded || didPaste) {
          markExecuted(dedupKey);
          if (serverSkipped) {
            if (forceReverify) {
              showToast('aiskel 再検証: ' + String(responseData.message || 'このコマンドは既に処理済みです'), false);
            }
          } else if (shouldScheduleAutoRun(responseData, dispatchCtx)) {
            scheduleAutoRunAfterPaste(dispatchCtx);
          }
        }
        const okNow = Boolean((succeeded || didPaste) && !serverSkipped);
        notifyResult({
          ok: okNow,
          status: serverSkipped ? 'skipped' : (okNow ? 'dispatched' : 'error'),
          reason: serverSkipped ? 'duplicate_skipped' : (okNow ? '' : 'command_failed'),
          action: 'commands',
          commands,
          pasted: didPaste,
          data: responseData || null,
          message: serverSkipped
            ? String(responseData.message || 'このコマンドは既に処理済みです')
            : (okNow
              ? ('aiskel c コマンド (' + commands.length + '件) を実行しました')
              : String((responseData && (responseData.error || responseData.message)) || 'コマンド実行に失敗しました')),
        });
      }
    );
  }

  function isOperationBusyForReverify() {
    return (
      autoRunTimer !== null ||
      autoRunVerifyTimer !== null ||
      autoRunCleanupInFlight ||
      cleanupTurnsInFlight ||
      (typeof isTurnDeleteInFlight === 'function' && isTurnDeleteInFlight()) ||
      (typeof activePasteTask !== 'undefined' && activePasteTask !== null) ||
      osTriggerRunInFlight ||
      runPromptAppendInFlight ||
      pendingSubmitCtx !== null ||
      (typeof summaryPromptInsertInFlight !== 'undefined' && summaryPromptInsertInFlight) ||
      (typeof autoSplitStartInFlight !== 'undefined' && autoSplitStartInFlight) ||
      (typeof autoSplitAdvanceInFlight !== 'undefined' && autoSplitAdvanceInFlight) ||
      (typeof configInferStartInFlight !== 'undefined' && configInferStartInFlight) ||
      inFlightKeys.size > 0
    );
  }

  function getDiscoveryTaskResumeState() {
    const dt = (bindingState && bindingState.discoveryTasks && typeof bindingState.discoveryTasks === 'object')
      ? bindingState.discoveryTasks
      : null;
    const executionActive = Boolean(
      (dt && dt.execution_active) ||
      (bindingState && bindingState.discoveryTaskActive)
    );
    const canResume = Boolean(
      (dt && dt.can_resume) ||
      (bindingState && bindingState.discoveryTaskCanResume)
    );
    const canForceResume = Boolean(
      (dt && dt.can_force_resume) ||
      (bindingState && bindingState.discoveryTaskCanForceResume)
    );
    const hasResumableTasks = Boolean(
      (dt && dt.has_resumable_tasks) ||
      (bindingState && bindingState.discoveryTaskHasResumable)
    );
    const totalTasks = Number(
      (dt && dt.total_tasks) ||
      (bindingState && bindingState.discoveryTaskTotal) ||
      0
    );
    return {
      executionActive,
      canResume,
      canForceResume,
      hasResumableTasks,
      totalTasks,
      shouldAttemptResume: Boolean(
        canResume || canForceResume || hasResumableTasks || executionActive || totalTasks > 0
      ),
    };
  }

  function normalizeReverifySite(rawSite) {
    if (typeof rawSite !== 'string') return '';
    const cleaned = rawSite.trim().toLowerCase();
    if (cleaned === 'gemini') return 'gemini';
    if (cleaned === 'aistudio' || cleaned === 'ai_studio' || cleaned === 'ai-studio' || cleaned === 'google_ai_studio') {
      return 'aistudio';
    }
    return '';
  }

  function inferReverifySiteFromUrl(urlStr) {
    if (typeof urlStr !== 'string') return '';
    const trimmed = urlStr.trim();
    if (!trimmed) return '';
    try {
      const u = new URL(trimmed);
      if (u.protocol === 'https:' && u.hostname === 'gemini.google.com') return 'gemini';
      if (u.protocol === 'https:' && u.hostname === 'aistudio.google.com') return 'aistudio';
    } catch (_e) {
      if (/^https:\/\/gemini\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'gemini';
      if (/^https:\/\/aistudio\.google\.com(?:[\/?#]|$)/i.test(trimmed)) return 'aistudio';
    }
    return '';
  }

  function isDefaultAiStudioNewChatUrlForReverify(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'aistudio.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/prompts/new_chat';
    } catch (_e) {
      return /^https:\/\/aistudio\.google\.com(?:\/(?:prompts\/new_chat)?)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function isBareGeminiAppUrlForReverify(urlStr) {
    if (typeof urlStr !== 'string') return false;
    const trimmed = urlStr.trim();
    if (!trimmed) return false;
    try {
      const u = new URL(trimmed);
      if (u.protocol !== 'https:' || u.hostname !== 'gemini.google.com' || u.search) return false;
      const path = (u.pathname || '/').replace(/\/+$/, '') || '/';
      return path === '/' || path === '/app';
    } catch (_e) {
      return /^https:\/\/gemini\.google\.com(?:\/app)?\/?(?:#.*)?$/i.test(trimmed);
    }
  }

  function buildReverifySameSiteNewChatUrl(urlStr, siteHint) {
    const urlSite = inferReverifySiteFromUrl(urlStr);
    const site = normalizeReverifySite(siteHint) || urlSite;
    if (!site) return '';
    if (urlSite === site && typeof buildSameAccountNewChatUrl === 'function') {
      const built = buildSameAccountNewChatUrl(urlStr);
      if (inferReverifySiteFromUrl(built) === site) {
        return built;
      }
    }
    const basePath = site === 'gemini' ? '/app' : '/prompts/new_chat';
    const origin = site === 'gemini' ? 'https://gemini.google.com' : 'https://aistudio.google.com';
    if (urlSite === site) {
      try {
        const u = new URL(urlStr);
        const match = (u.pathname || '').match(/^(\/u\/\d+)(?:\/|$)/);
        const target = new URL(origin + (match ? match[1] : '') + basePath);
        const authuser = u.searchParams.get('authuser');
        if (authuser) {
          target.searchParams.set('authuser', authuser);
        } else if (!match && typeof detectLoggedInAccountEmail === 'function') {
          const email = detectLoggedInAccountEmail();
          if (email) {
            target.searchParams.set('authuser', email);
          }
        }
        return target.toString();
      } catch (_e) {}
    }
    return origin + basePath;
  }

  function resolveReverifySiteMetadata(opts) {
    const currentUrl = typeof window !== 'undefined' && window.location && typeof window.location.href === 'string'
      ? window.location.href.trim()
      : '';
    const currentHost = typeof window !== 'undefined' && window.location && typeof window.location.hostname === 'string'
      ? window.location.hostname.trim().toLowerCase()
      : '';
    const hostSite = currentHost === 'gemini.google.com'
      ? 'gemini'
      : (currentHost === 'aistudio.google.com' ? 'aistudio' : '');
    const urlCandidates = [
      opts && opts.sourceUrl,
      opts && opts.source_url,
      opts && opts.tabUrl,
      opts && opts.tab_url,
      opts && opts.expectedUrl,
      currentUrl,
    ]
      .filter((v) => typeof v === 'string' && v.trim())
      .map((v) => v.trim());
    const effectiveUrl = urlCandidates.find((v) => inferReverifySiteFromUrl(v)) || urlCandidates[0] || '';
    const explicitSite = normalizeReverifySite(opts && (opts.sourceSite || opts.source_site));
    const rawNewChatUrl = (
      [opts && opts.newChatUrl, opts && opts.new_chat_url]
        .find((v) => typeof v === 'string' && v.trim()) || ''
    ).trim();
    // 現在タブのURL/ホスト由来サイトを優先し、既定AI Studio URL等の混入による誤遷移を防ぐ
    const sourceSite = inferReverifySiteFromUrl(effectiveUrl) || hostSite || explicitSite || inferReverifySiteFromUrl(rawNewChatUrl);
    const siteUrlHint = urlCandidates.find((v) => inferReverifySiteFromUrl(v) === sourceSite) || effectiveUrl;
    let newChatUrl = '';
    if (sourceSite) {
      const isBareSameSite = (
        (sourceSite === 'gemini' && isBareGeminiAppUrlForReverify(rawNewChatUrl)) ||
        (sourceSite === 'aistudio' && isDefaultAiStudioNewChatUrlForReverify(rawNewChatUrl))
      );
      if (rawNewChatUrl && inferReverifySiteFromUrl(rawNewChatUrl) === sourceSite && !(isBareSameSite && siteUrlHint)) {
        newChatUrl = rawNewChatUrl;
      } else {
        newChatUrl = buildReverifySameSiteNewChatUrl(siteUrlHint, sourceSite);
      }
    } else if (rawNewChatUrl) {
      newChatUrl = rawNewChatUrl;
    }
    return {
      source_site: sourceSite || '',
      source_url: effectiveUrl || '',
      tab_url: effectiveUrl || '',
      new_chat_url: newChatUrl || '',
    };
  }

  function requestDiscoveryTaskResume(resumeOpts, onDone) {
    const opts = resumeOpts || {};
    const finishResume = typeof onDone === 'function' ? onDone : () => {};
    if (!hasHandoffTransport || typeof handoffTransport.resumeTasks !== 'function') {
      finishResume({
        ok: false,
        status: 'not_resumed',
        action: 'task_resume',
        hasQueue: false,
        data: {},
        message: 'タスク継続機能が利用できません',
      });
      return;
    }
    const siteMeta = resolveReverifySiteMetadata(opts);
    const payload = {
      force: true,
      reverify: true,
    };
    if (siteMeta.source_site) payload.source_site = siteMeta.source_site;
    if (siteMeta.source_url) payload.source_url = siteMeta.source_url;
    if (siteMeta.tab_url) payload.tab_url = siteMeta.tab_url;
    if (siteMeta.new_chat_url) payload.new_chat_url = siteMeta.new_chat_url;
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({ kind: 'resume_tasks', label: 'タスク継続処理中', detail: '' })
      : 0;
    try {
      handoffTransport.resumeTasks(payload, (res) => {
        if (trackId && typeof endTrackedCommand === 'function') {
          endTrackedCommand(trackId);
        }
        const data = (res && res.data && typeof res.data === 'object') ? res.data : {};
        const connected = Boolean(res && res.connected);
        if (connected && data.ok && data.resumed) {
          const msg = String(data.message || '残タスクの継続を開始しました');
          if (typeof clearErrorPanel === 'function') clearErrorPanel();
          if (typeof showToast === 'function') showToast('aiskel タスク継続: ' + msg, false);
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          finishResume({
            ok: true,
            status: 'resumed',
            action: 'task_resume',
            resumed: true,
            data,
            message: msg,
          });
          return;
        }
        if (connected && data.ok && data.all_tasks_completed) {
          const msg = String(data.message || 'すべてのタスクが完了しています');
          if (typeof showToast === 'function') showToast('aiskel タスク継続: ' + msg, false);
          if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
          finishResume({
            ok: true,
            status: 'completed',
            action: 'task_resume',
            allTasksCompleted: true,
            data,
            message: msg,
          });
          return;
        }
        finishResume({
          ok: false,
          status: data.has_queue === false ? 'no_queue' : 'not_resumed',
          action: 'task_resume',
          hasQueue: Boolean(data.has_queue),
          data,
          message: String(data.message || (res && res.error) || ''),
        });
      });
    } catch (err) {
      if (trackId && typeof endTrackedCommand === 'function') {
        endTrackedCommand(trackId);
      }
      finishResume({
        ok: false,
        status: 'not_resumed',
        action: 'task_resume',
        hasQueue: false,
        data: {},
        message: err && err.message ? String(err.message) : 'タスク継続リクエストに失敗しました',
      });
    }
  }

  function reverifyLatestResponse(optionsOrDone, maybeDone) {
    const opts = (optionsOrDone && typeof optionsOrDone === 'object') ? optionsOrDone : {};
    const done = typeof optionsOrDone === 'function'
      ? optionsOrDone
      : (typeof maybeDone === 'function'
        ? maybeDone
        : (typeof opts.onComplete === 'function' ? opts.onComplete : null));
    const allowTaskResume = opts.continueTasks !== false && opts.resumeTasks !== false;
    const forceTaskResume = Boolean(opts.forceTaskResume || opts.force || opts.continueTasks);
    const taskResumeState = getDiscoveryTaskResumeState();
    // 強制タスク継続指定または停滞再開可能時は引き継ぎ中ロックをバイパスする
    const canBypassHandoffLock = Boolean(
      allowTaskResume && (forceTaskResume || taskResumeState.canForceResume)
    );
    let settled = false;
    let safetyTimer = null;
    let ownsFlightLock = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (safetyTimer !== null) {
        window.clearTimeout(safetyTimer);
        safetyTimer = null;
      }
      // 後続の重複拒否で先行ロックを解除しないよう所有権者のみ解放する
      if (ownsFlightLock) {
        reverifyInFlight = false;
        ownsFlightLock = false;
      }
      if (done) {
        try {
          done(result);
        } catch (_e) {}
      }
    };
    if (!isMonitoringActive()) {
      const msg = 'このタブはVSCodeと紐づけられていません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'not_bound', reason: 'not_bound', message: msg });
      return false;
    }
    const startUrl = window.location.href;
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(startUrl)) {
      const msg = '認証リダイレクト完了後に再検証を実行してください';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'not_found', reason: 'auth_redirect', message: msg });
      return false;
    }
    if (
      typeof isKnownPromptHost === 'function' &&
      typeof parseThreadLocation === 'function' &&
      isKnownPromptHost(startUrl)
    ) {
      const startLoc = parseThreadLocation(startUrl);
      if (!startLoc || !startLoc.isPromptRoute) {
        const msg = 'プロンプト画面以外では再検証を実行できません';
        showToast('aiskel 再検証: ' + msg, true);
        finish({ ok: false, status: 'not_found', reason: 'invalid_route', message: msg });
        return false;
      }
    }
    if (reverifyInFlight) {
      const msg = '再検証を実行中です';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'reverify_in_flight', message: msg });
      return false;
    }
    if (isInferring()) {
      const msg = 'AIの推論が完了するまで再検証を実行できません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'inferring', reason: 'inferring', message: msg });
      return false;
    }
    if (isOperationBusyForReverify()) {
      const msg = '別の送信・通信処理が進行中のため再検証を待機してください';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'operation_in_flight', message: msg });
      return false;
    }
    if (!canBypassHandoffLock && typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      const msg = '新規タブ引き継ぎ処理中のため再検証できません';
      showToast('aiskel 再検証: ' + msg, true);
      finish({ ok: false, status: 'busy', reason: 'handoff_active', message: msg });
      return false;
    }
    reverifyInFlight = true;
    ownsFlightLock = true;
    safetyTimer = window.setTimeout(() => {
      safetyTimer = null;
      const msg = '再検証の応答がタイムアウトしました';
      showToast('aiskel 再検証: ' + msg, true);
      finish({
        ok: false,
        status: 'error',
        reason: 'timeout',
        message: msg,
      });
    }, REVERIFY_TIMEOUT_MS);
    const runVerification = () => {
      try {
        if (!isMonitoringActive()) {
          const msg = 'このタブはVSCodeと紐づけられていません';
          showToast('aiskel 再検証: ' + msg, true);
          finish({
            ok: false,
            status: 'not_bound',
            reason: 'not_bound',
            message: msg,
          });
          return;
        }
        const currentUrl = window.location.href;
        const invalidRouteNow = (
          (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(currentUrl)) ||
          (typeof isKnownPromptHost === 'function' &&
            typeof parseThreadLocation === 'function' &&
            isKnownPromptHost(currentUrl) &&
            (() => {
              const loc = parseThreadLocation(currentUrl);
              return !loc || !loc.isPromptRoute;
            })())
        );
        const threadCompatibleNow = typeof isThreadLocationCompatible === 'function'
          ? isThreadLocationCompatible(startUrl, currentUrl)
          : currentUrl === startUrl;
        if (invalidRouteNow || !threadCompatibleNow) {
          const msg = 'スレッドまたは画面が切り替わったため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'aborted', reason: 'thread_changed', message: msg });
          return;
        }
        if (isInferring()) {
          const msg = 'AIの推論が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'inferring', reason: 'inferring', message: msg });
          return;
        }
        if (isOperationBusyForReverify()) {
          const msg = '別の送信・通信処理が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'busy', reason: 'operation_in_flight', message: msg });
          return;
        }
        if (!canBypassHandoffLock && typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
          const msg = '新規タブ引き継ぎ処理が開始されたため再検証を中断しました';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'busy', reason: 'handoff_active', message: msg });
          return;
        }
        const ctx = getTurnContext();
        const currentSig = buildModelSignature(ctx);
        const currentTaskState = getDiscoveryTaskResumeState();
        const shouldTryTaskResume = Boolean(
          allowTaskResume && (forceTaskResume || currentTaskState.shouldAttemptResume)
        );
        if (!ctx.modelTurns.length || !currentSig) {
          if (shouldTryTaskResume) {
            requestDiscoveryTaskResume(
              {
                newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl : opts.new_chat_url,
                sourceUrl: currentUrl || startUrl,
                tabUrl: currentUrl || startUrl,
                sourceSite: opts.sourceSite || opts.source_site,
              },
              (resumeRes) => {
                if (resumeRes && (resumeRes.ok || resumeRes.resumed || resumeRes.allTasksCompleted)) {
                  finish(resumeRes);
                  return;
                }
                const msg = '検証対象のAI応答が画面上に見つかりません';
                showToast('aiskel 再検証: ' + msg, true);
                finish({ ok: false, status: 'not_found', reason: 'no_model_turn', message: msg });
              }
            );
            return;
          }
          const msg = '検証対象のAI応答が画面上に見つかりません';
          showToast('aiskel 再検証: ' + msg, true);
          finish({ ok: false, status: 'not_found', reason: 'no_model_turn', message: msg });
          return;
        }
        // 検証対象が確定してから待機状態や既実行キーによるスキップを解除する
        abortCancelledCycle();
        manualActionEpoch += 1;
        runSeq += 1;
        currentRunSeq = runSeq;
        consecutiveAutoRuns = 0;
        lastAutoRunCommandKey = '';
        if (typeof resetAutoApplyErrorRetries === 'function') {
          resetAutoApplyErrorRetries();
        }
        executeResponseVerification(ctx, currentSig, currentRunSeq, {
          forceReverify: true,
          expectedUrl: startUrl,
          sourceSite: opts.sourceSite || opts.source_site,
          onComplete: (res) => {
            const resData = (res && res.data && typeof res.data === 'object') ? res.data : null;
            const handledAction = Boolean(
              res &&
              res.ok &&
              (res.status === 'dispatched' ||
                res.status === 'resumed' ||
                res.action === 'patch_handoff' ||
                res.action === 'discovery_handoff' ||
                res.action === 'task_resume' ||
                Boolean(resData && (resData.next_task_handoff || resData.all_tasks_completed || resData.applied)))
            );
            const fallbackEligible = Boolean(
              shouldTryTaskResume &&
              !handledAction &&
              (!res ||
                res.status === 'not_found' ||
                res.status === 'skipped' ||
                res.status === 'completed' ||
                res.reason === 'no_actionable_target')
            );
            if (fallbackEligible) {
              requestDiscoveryTaskResume(
                {
                  newChatUrl: (typeof opts.newChatUrl === 'string' && opts.newChatUrl.trim()) ? opts.newChatUrl : opts.new_chat_url,
                  sourceUrl: currentUrl || startUrl,
                  tabUrl: currentUrl || startUrl,
                  sourceSite: opts.sourceSite || opts.source_site,
                },
                (resumeRes) => {
                  if (resumeRes && (resumeRes.ok || resumeRes.resumed || resumeRes.allTasksCompleted)) {
                    finish(resumeRes);
                    return;
                  }
                  finish(res);
                }
              );
              return;
            }
            finish(res);
          },
        });
      } catch (err) {
        const errMsg = err && err.message ? String(err.message) : '再検証中に予期しないエラーが発生しました';
        showToast('aiskel 再検証エラー: ' + errMsg, true);
        finish({ ok: false, status: 'error', reason: 'exception', message: errMsg });
      }
    };
    const scrolled = typeof scrollChatToBottom === 'function' ? scrollChatToBottom() : false;
    if (scrolled) {
      // 仮想スクロール最下部移動後のDOM描画確定を待ってから応答を抽出する
      window.setTimeout(runVerification, REVERIFY_SCROLL_SETTLE_MS);
    } else {
      runVerification();
    }
    return true;
  }

  function clearPendingSubmit() {
    pendingSubmitCtx = null;
    if (typeof clearPendingCopyResponseSubmit === 'function') {
      clearPendingCopyResponseSubmit({ restorePaste: true });
    }
  }

  function isKnownPromptHost(rawUrl) {
    try {
      const host = (new URL(rawUrl || window.location.href).hostname || '').toLowerCase();
      return host === 'gemini.google.com' || host === 'aistudio.google.com';
    } catch (_e) {
      return false;
    }
  }

  function isThreadLocationCompatible(startUrl, currentUrl) {
    if (!startUrl) return false;
    const targetUrl = currentUrl || window.location.href;
    if (startUrl === targetUrl) return true;
    if (typeof parseThreadLocation !== 'function') {
      return targetUrl === startUrl;
    }
    const startLoc = parseThreadLocation(startUrl);
    const curLoc = parseThreadLocation(targetUrl);
    if (!startLoc || !curLoc) {
      return targetUrl === startUrl;
    }
    if (startLoc.origin !== curLoc.origin || !curLoc.isPromptRoute) {
      return false;
    }
    if (startLoc.isNewChat) {
      if (startLoc.accountPrefix && curLoc.accountPrefix && startLoc.accountPrefix !== curLoc.accountPrefix) {
        return false;
      }
      if (startLoc.authUser && curLoc.authUser && startLoc.authUser !== curLoc.authUser) {
        const bothEmail = startLoc.authUser.indexOf('@') !== -1 && curLoc.authUser.indexOf('@') !== -1;
        if (bothEmail || startLoc.accountPrefix) {
          return false;
        }
      }
      return true;
    }
    if (
      startLoc.accountPrefix !== curLoc.accountPrefix ||
      (startLoc.authUser && curLoc.authUser && startLoc.authUser !== curLoc.authUser)
    ) {
      return false;
    }
    return curLoc.threadKey === startLoc.threadKey;
  }

  function isPendingSubmitThreadCompatible(pendingCtx) {
    if (!pendingCtx) return false;
    return isThreadLocationCompatible(pendingCtx.url, window.location.href);
  }

  function markSubmitPending() {
    const ctx = getTurnContext();
    pendingSubmitCtx = {
      at: Date.now(),
      url: window.location.href,
      userTurnCount: ctx.userTurnCount,
      signature: buildModelSignature(ctx),
      modelTurns: ctx.modelTurns.slice(),
    };
  }

  function abortCancelledCycle() {
    if (typeof cancelScheduledTurnCleanup === 'function') {
      cancelScheduledTurnCleanup();
    }
    runPromptAppendSeq += 1;
    runPromptAppendInFlight = false;
    pendingManualSubmitTarget = null;
    pendingSubmitCtx = null;
    if (typeof clearPendingCopyResponseSubmit === 'function') {
      clearPendingCopyResponseSubmit({ restorePaste: false });
    }
    if (!isMonitoringActive()) {
      pendingCopyResponsePaste = null;
      lastLifecycleLocationUrl = '';
    }
    clearAutoRunTimer();
    osTriggerRunInFlight = false;
    wasInferring = false;
    activeInferenceUrl = '';
    userCancelledRun = false;
    userCancelRequestedAt = 0;
    resubmitRequestedAt = 0;
    if (throttleTimer !== null) {
      window.clearTimeout(throttleTimer);
      throttleTimer = null;
    }
    stopActivePoll();
    resetSettleState();
    if (!isMonitoringActive() && typeof clearTrackedCommands === 'function') {
      clearTrackedCommands();
    }
  }

  function handleAutoSubmitAction(options) {
    if (typeof cancelScheduledTurnCleanup === 'function') {
      cancelScheduledTurnCleanup();
    }
    clearAutoRunTimer();
    if (userCancelledRun) {
      abortCancelledCycle();
    } else {
      userCancelledRun = false;
      userCancelRequestedAt = 0;
    }
    if (!isMonitoringActive()) {
      pendingSubmitCtx = null;
      if (typeof clearPendingCopyResponseSubmit === 'function') {
        clearPendingCopyResponseSubmit({ restorePaste: false });
      }
      resubmitRequestedAt = 0;
      return;
    }
    resubmitRequestedAt = Date.now();
    if (!options || options.captureCopyResponse !== false) {
      if (typeof capturePendingCopyResponseOnSubmit === 'function') {
        capturePendingCopyResponseOnSubmit(
          !(options && options.isManualSubmit),
          options && options.autoCtxSnapshot ? options.autoCtxSnapshot : null
        );
      }
    }
    if (!options || options.trackPendingSubmit !== false) {
      markSubmitPending();
    }
  }

  function handleManualSubmitAction(options) {
    manualActionEpoch += 1;
    consecutiveAutoRuns = 0;
    lastAutoRunCommandKey = '';
    if (typeof resetAutoApplyErrorRetries === 'function') {
      resetAutoApplyErrorRetries();
    }
    handleAutoSubmitAction(Object.assign({}, options || {}, { isManualSubmit: true }));
  }

  function beginNewInferenceCycle() {
    if (!isMonitoringActive()) return;
    if (typeof cancelScheduledTurnCleanup === 'function') {
      cancelScheduledTurnCleanup();
    }
    if (typeof tryMarkPendingCopyResponseTurn === 'function') {
      tryMarkPendingCopyResponseTurn();
    }
    const pendingSnapshot = (pendingSubmitCtx && isPendingSubmitThreadCompatible(pendingSubmitCtx))
      ? pendingSubmitCtx
      : null;
    wasInferring = true;
    activeInferenceUrl = window.location.href;
    userCancelledRun = false;
    userCancelRequestedAt = 0;
    resubmitRequestedAt = 0;
    pendingSubmitCtx = null;
    runSeq += 1;
    currentRunSeq = runSeq;
    const ctx = getTurnContext();
    const currentSig = buildModelSignature(ctx);
    if (pendingSnapshot) {
      // 100ms未満で応答が始まった場合でも送信前の基準状態を維持し完了検知漏れを防ぐ
      preInferenceSignature = pendingSnapshot.signature;
      preInferenceModelTurns = pendingSnapshot.modelTurns.slice();
      sawSignatureChangeDuringRun = currentSig !== preInferenceSignature;
    } else {
      preInferenceSignature = currentSig;
      preInferenceModelTurns = ctx.modelTurns.slice();
      let alreadyIncreasedGemini = false;
      if (ctx.modelTurns.length > 0 && typeof getGeminiResponseTrackerEntry === 'function') {
        const latestTurn = ctx.modelTurns[ctx.modelTurns.length - 1];
        const tracker = getGeminiResponseTrackerEntry(latestTurn);
        const completed = typeof isGeminiResponseComplete === 'function' && isGeminiResponseComplete(latestTurn);
        const stabilityWindowMs = (typeof GEMINI_RESPONSE_STABILITY_MS === 'number' ? GEMINI_RESPONSE_STABILITY_MS : 1800) + 500;
        if (
          tracker &&
          !completed &&
          tracker.lastIncreaseAt !== null &&
          (Date.now() - tracker.lastIncreaseAt) <= stabilityWindowMs &&
          Array.isArray(tracker.history) &&
          tracker.history.length > 1
        ) {
          alreadyIncreasedGemini = true;
        }
      }
      sawSignatureChangeDuringRun = alreadyIncreasedGemini;
    }
    sawModelMutationDuringRun = false;
    startActivePoll();
  }

  function finalizeInferenceCompleted(ctx, currentSig) {
    if (!isMonitoringActive()) return;
    if (typeof tryMarkPendingCopyResponseTurn === 'function') {
      tryMarkPendingCopyResponseTurn();
    }
    const finishedRunSeq = currentRunSeq;
    const hadChange = (
      currentSig !== preInferenceSignature ||
      sawSignatureChangeDuringRun ||
      sawModelMutationDuringRun ||
      hasTurnDomChanged(ctx)
    );
    const cancelled = userCancelledRun;
    abortCancelledCycle();
    if (cancelled) {
      console.debug('[aiskel] ユーザーによる手動中断を検知したため自動実行をスキップしました');
      return;
    }
    if (!ctx.modelTurns.length || !currentSig || !hadChange) return;
    executeResponseVerification(ctx, currentSig, finishedRunSeq, { forceReverify: false });
  }

  function scheduleSettleCheck() {
    if (!isMonitoringActive() || settleTimer !== null) return;
    settleTimer = window.setTimeout(() => {
      settleTimer = null;
      if (!isMonitoringActive()) {
        abortCancelledCycle();
        return;
      }
      if (activeInferenceUrl && !isThreadLocationCompatible(activeInferenceUrl, window.location.href)) {
        abortCancelledCycle();
        return;
      }
      if (isInferring()) {
        resetSettleState();
        return;
      }
      // 仮想スクロール未描画を防ぐため最下部へ追従確定
      if (!userCancelledRun && settleScrollAdjustments < 2 && typeof scrollChatToBottom === 'function') {
        if (scrollChatToBottom()) {
          settleScrollAdjustments += 1;
          lastStableSignature = '';
          stableChecks = 0;
          scheduleSettleCheck();
          return;
        }
      }
      const ctx = getTurnContext();
      const settleSig = buildSettleSignature(ctx);
      if (settleSig === lastStableSignature) {
        stableChecks += 1;
      } else {
        lastStableSignature = settleSig;
        stableChecks = 1;
      }
      const requiredChecks = hasIncompletePatchInTurns(ctx.modelTurns)
        ? REQUIRED_INCOMPLETE_PATCH_STABLE_CHECKS
        : REQUIRED_STABLE_CHECKS;
      if (stableChecks >= requiredChecks) {
        finalizeInferenceCompleted(ctx, buildModelSignature(ctx));
      } else {
        scheduleSettleCheck();
      }
    }, SETTLE_STEP_MS);
  }

  function startActivePoll() {
    if (activePollTimer !== null) return;
    activePollTimer = window.setInterval(evaluateState, ACTIVE_POLL_MS);
  }

  function stopActivePoll() {
    if (activePollTimer !== null) {
      window.clearInterval(activePollTimer);
      activePollTimer = null;
    }
  }

  function evaluateState() {
    if (!isMonitoringActive()) {
      if (
        wasInferring ||
        settleTimer !== null ||
        activePollTimer !== null ||
        throttleTimer !== null ||
        pendingSubmitCtx !== null ||
        Boolean(activeInferenceUrl) ||
        pendingCopyResponseSubmit !== null ||
        pendingCopyResponsePaste !== null ||
        cleanupScheduledTimer !== null ||
        autoRunCleanupInFlight ||
        autoRunTimer !== null ||
        autoRunVerifyTimer !== null ||
        osTriggerRunInFlight ||
        runPromptAppendInFlight ||
        resubmitRequestedAt > 0
      ) {
        abortCancelledCycle();
      }
      lastLifecycleLocationUrl = '';
      return;
    }
    const currentUrl = window.location.href;
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(currentUrl)) {
      return;
    }
    if (typeof parseThreadLocation === 'function' && isKnownPromptHost(currentUrl)) {
      const curLoc = parseThreadLocation(currentUrl);
      if (!curLoc || !curLoc.isPromptRoute) {
        if (
          wasInferring ||
          settleTimer !== null ||
          activePollTimer !== null ||
          throttleTimer !== null ||
          pendingSubmitCtx !== null ||
          Boolean(activeInferenceUrl) ||
          pendingCopyResponseSubmit !== null ||
          pendingCopyResponsePaste !== null ||
          cleanupScheduledTimer !== null ||
          autoRunCleanupInFlight ||
          autoRunTimer !== null ||
          autoRunVerifyTimer !== null ||
          osTriggerRunInFlight ||
          runPromptAppendInFlight ||
          resubmitRequestedAt > 0
        ) {
          abortCancelledCycle();
        }
        pendingCopyResponsePaste = null;
        lastLifecycleLocationUrl = '';
        consecutiveAutoRuns = 0;
        lastAutoRunCommandKey = '';
        return;
      }
    }
    if (!lastLifecycleLocationUrl) {
      lastLifecycleLocationUrl = currentUrl;
    } else if (!isThreadLocationCompatible(lastLifecycleLocationUrl, currentUrl)) {
      lastLifecycleLocationUrl = currentUrl;
      consecutiveAutoRuns = 0;
      lastAutoRunCommandKey = '';
      if (
        wasInferring ||
        settleTimer !== null ||
        activePollTimer !== null ||
        throttleTimer !== null ||
        pendingSubmitCtx !== null ||
        Boolean(activeInferenceUrl) ||
        pendingCopyResponseSubmit !== null ||
        pendingCopyResponsePaste !== null ||
        cleanupScheduledTimer !== null ||
        autoRunCleanupInFlight ||
        autoRunTimer !== null ||
        autoRunVerifyTimer !== null ||
        osTriggerRunInFlight ||
        runPromptAppendInFlight ||
        resubmitRequestedAt > 0
      ) {
        abortCancelledCycle();
      }
      pendingCopyResponsePaste = null;
    } else if (typeof parseThreadLocation === 'function') {
      const prevLoc = parseThreadLocation(lastLifecycleLocationUrl);
      const curLoc = parseThreadLocation(currentUrl);
      if (prevLoc && curLoc && prevLoc.isNewChat && !curLoc.isNewChat) {
        lastLifecycleLocationUrl = currentUrl;
      }
    }
    if (activeInferenceUrl) {
      if (!isThreadLocationCompatible(activeInferenceUrl, currentUrl)) {
        abortCancelledCycle();
        return;
      }
      if (typeof parseThreadLocation === 'function') {
        const infLoc = parseThreadLocation(activeInferenceUrl);
        const curLoc = parseThreadLocation(currentUrl);
        if (infLoc && curLoc && infLoc.isNewChat && !curLoc.isNewChat) {
          activeInferenceUrl = currentUrl;
        }
      }
    }
    if (typeof tryMarkPendingCopyResponseTurn === 'function') {
      tryMarkPendingCopyResponseTurn();
    }
    const inferringNow = isInferring();
    if (inferringNow) {
      const wasSettling = settleTimer !== null || stableChecks > 0;
      const hasPendingResubmit = resubmitRequestedAt > 0 && (Date.now() - resubmitRequestedAt) <= RESUBMIT_WINDOW_MS;
      resetSettleState();
      // 安定化タイマー起動前の即時再送信でも新サイクルを開始させるためhasPendingResubmitを独立判定
      if (!wasInferring || hasPendingResubmit || (wasSettling && userCancelledRun)) {
        beginNewInferenceCycle();
      } else {
        if (userCancelledRun && userCancelRequestedAt > 0 && (Date.now() - userCancelRequestedAt) > CANCEL_EXPIRY_MS) {
          userCancelledRun = false;
          userCancelRequestedAt = 0;
        }
        const currentSig = buildModelSignature(getTurnContext());
        if (currentSig !== preInferenceSignature) {
          sawSignatureChangeDuringRun = true;
        }
      }
      return;
    }
    // Stopボタンの点滅や100ms未満の即応でisInferring()が捕捉できなくても応答確定へ繋ぐ
    if (!wasInferring && pendingSubmitCtx) {
      const elapsed = Date.now() - pendingSubmitCtx.at;
      if (elapsed > 15000 || !isPendingSubmitThreadCompatible(pendingSubmitCtx)) {
        pendingSubmitCtx = null;
      } else {
        const ctx = getTurnContext();
        const contentSig = buildModelContentSignature(ctx);
        const modelSig = buildModelSignature(ctx);
        const userTurnAdvanced = ctx.userTurnCount > pendingSubmitCtx.userTurnCount;
        const modelContentChanged = modelSig !== pendingSubmitCtx.signature;
        if (ctx.modelTurns.length > 0 && Boolean(contentSig) && (userTurnAdvanced || modelContentChanged)) {
          preInferenceSignature = pendingSubmitCtx.signature;
          preInferenceModelTurns = pendingSubmitCtx.modelTurns.slice();
          activeInferenceUrl = currentUrl;
          resubmitRequestedAt = 0;
          sawModelMutationDuringRun = false;
          runSeq += 1;
          currentRunSeq = runSeq;
          wasInferring = true;
          sawSignatureChangeDuringRun = true;
          pendingSubmitCtx = null;
          startActivePoll();
        }
      }
    }
    if (wasInferring) {
      if (!userCancelledRun && !settleScrollTriggered) {
        settleScrollTriggered = true;
        if (typeof scrollChatToBottom === 'function') {
          scrollChatToBottom();
        }
      }
      scheduleSettleCheck();
    }
  }

  function scheduleEvaluate() {
    if (throttleTimer !== null) return;
    throttleTimer = window.setTimeout(() => {
      throttleTimer = null;
      evaluateState();
    }, CHECK_THROTTLE_MS);
  }

  function isIgnoredModelSubtree(el) {
    return Boolean(el && el.closest && el.closest(IGNORED_SUBTREE_SELECTOR));
  }

  function isLatestModelTurn(turn, ctx) {
    return Boolean(turn && ctx && ctx.modelTurns.includes(turn));
  }

  function hasMeaningfulResponseText(node) {
    if (!node) return false;
    if (node.nodeType === 3) {
      return Boolean((node.nodeValue || '').trim());
    }
    if (node.nodeType !== 1) return false;
    if (node.matches(IGNORED_SUBTREE_SELECTOR)) return false;
    if (node.matches('ms-code-block, code-block')) {
      const codeNodes = node.querySelectorAll('pre code, pre, code');
      for (const codeEl of codeNodes) {
        if (!isIgnoredModelSubtree(codeEl) && hasMeaningfulResponseText(codeEl)) {
          return true;
        }
      }
      return false;
    }
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (hasMeaningfulResponseText(child)) return true;
    }
    return false;
  }

  function isInsideModelResponseContent(el, ctx) {
    if (!el || !el.isConnected || isIgnoredModelSubtree(el)) return false;
    const turn = el.closest('ms-chat-turn, model-response');
    if (!isLatestModelTurn(turn, ctx)) return false;
    if (el.closest('ms-code-block, code-block')) {
      return Boolean(el.closest('ms-code-block pre, ms-code-block code, code-block pre, code-block code'));
    }
    return Boolean(el.closest(RESPONSE_CONTENT_SELECTOR));
  }

  function nodeContainsMeaningfulResponseContent(node, inLatestModelTurn, ctx) {
    if (!node || node.nodeType !== 1) return false;
    if (node.matches(IGNORED_SUBTREE_SELECTOR)) return false;
    if (!inLatestModelTurn) {
      if (node.matches('ms-chat-turn, model-response')) {
        return isLatestModelTurn(node, ctx) && nodeContainsMeaningfulResponseContent(node, true, ctx);
      }
      const turns = node.querySelectorAll('ms-chat-turn, model-response');
      for (const turn of turns) {
        if (isLatestModelTurn(turn, ctx) && nodeContainsMeaningfulResponseContent(turn, true, ctx)) {
          return true;
        }
      }
      return false;
    }
    if (node.matches(RESPONSE_CONTAINER_SELECTOR)) {
      return hasMeaningfulResponseText(node);
    }
    const candidates = node.querySelectorAll(RESPONSE_CONTAINER_SELECTOR);
    for (const cand of candidates) {
      if (isIgnoredModelSubtree(cand)) continue;
      if (hasMeaningfulResponseText(cand)) return true;
    }
    return false;
  }

  function removedNodeMatchesPreInferenceTurn(node) {
    if (!node || node.nodeType !== 1 || !preInferenceModelTurns.length) return false;
    if (preInferenceModelTurns.includes(node)) {
      return nodeContainsMeaningfulResponseContent(node, true, null);
    }
    for (const prevTurn of preInferenceModelTurns) {
      if (node.contains(prevTurn) && nodeContainsMeaningfulResponseContent(prevTurn, true, null)) {
        return true;
      }
    }
    return false;
  }

  function isModelResponseMutation(mutation, ctx) {
    // ホバー時のclass変更・Comment/空白ノード・UI操作・過去ターン仮想スクロールを除外
    if (mutation.type === 'attributes') return false;
    const target = mutation.target;
    const targetEl = target && target.nodeType === 1 ? target : (target ? target.parentElement : null);
    if (mutation.type === 'characterData') {
      return isInsideModelResponseContent(targetEl, ctx) && Boolean((target.nodeValue || '').trim());
    }
    if (mutation.type !== 'childList' || !targetEl || isIgnoredModelSubtree(targetEl)) {
      return false;
    }
    if (isInsideModelResponseContent(targetEl, ctx)) {
      const changed = Array.from(mutation.addedNodes || []).concat(Array.from(mutation.removedNodes || []));
      return changed.some((n) => hasMeaningfulResponseText(n));
    }
    const targetTurn = targetEl.closest('ms-chat-turn, model-response');
    if (targetTurn) {
      if (!isLatestModelTurn(targetTurn, ctx)) return false;
      for (const node of mutation.addedNodes || []) {
        if (nodeContainsMeaningfulResponseContent(node, true, ctx)) return true;
      }
      for (const node of mutation.removedNodes || []) {
        if (nodeContainsMeaningfulResponseContent(node, true, ctx)) return true;
      }
      return false;
    }
    for (const node of mutation.addedNodes || []) {
      if (nodeContainsMeaningfulResponseContent(node, false, ctx)) return true;
    }
    for (const node of mutation.removedNodes || []) {
      if (removedNodeMatchesPreInferenceTurn(node)) return true;
    }
    return false;
  }

  document.addEventListener('paste', (ev) => {
    const excludedSelector = 'ms-chat-turn, user-query, model-response, bard-sidenav, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, header, nav, aside, [role="dialog"], [role="toolbar"], [data-aiskel-ui="true"]';
    const activeEl = document.activeElement;
    if (activeEl && activeEl.nodeType === 1 && typeof activeEl.closest === 'function' && activeEl.closest(excludedSelector)) {
      return;
    }
    const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
    const rawTarget = ev.target && ev.target.nodeType === 3 ? ev.target.parentElement : ev.target;
    const candidates = path.length ? path : [rawTarget, activeEl];
    const promptInput = typeof findPromptInputElement === 'function' ? findPromptInputElement() : null;
    for (const rawNode of candidates) {
      if (!rawNode || rawNode.nodeType !== 1 || typeof rawNode.closest !== 'function') continue;
      // 除外領域からバブリングしたpasteを上位コンポーザで誤検知しないよう即時中断
      if (rawNode.closest(excludedSelector)) return;
      const inKnownComposer = Boolean(rawNode.closest('ms-prompt-box, ms-prompt-input-wrapper, ms-chunk-editor, ms-prompt-renderer, ms-autosize-textarea, input-area-v2, .input-area-container, rich-textarea, .input-area, .text-input-field, footer, form'));
      const matchesPromptInput = Boolean(promptInput && (rawNode === promptInput || rawNode.contains(promptInput) || promptInput.contains(rawNode)));
      if (inKnownComposer || matchesPromptInput) {
        if (isEditableInputElement(rawNode) || rawNode.matches('ms-prompt-box, ms-prompt-input-wrapper, ms-autosize-textarea, input-area-v2, .input-area-container, rich-textarea') || isEditableInputElement(activeEl)) {
          pasteEventSeq += 1;
          return;
        }
      }
    }
  }, true);

  document.addEventListener('click', handleRunButtonClickEvent, true);

  document.addEventListener('keydown', (ev) => {
    const rawTarget = ev.target;
    const targetEl = rawTarget && rawTarget.nodeType === 3 ? rawTarget.parentElement : (rawTarget && rawTarget.nodeType === 1 ? rawTarget : null);
    if (targetEl && typeof targetEl.closest === 'function' && targetEl.closest('[data-aiskel-ui="true"]')) {
      return;
    }
    const isEnterKey = ev.key === 'Enter' || ev.code === 'Enter' || ev.code === 'NumpadEnter' || ev.keyCode === 13;
    const isCtrlOrMetaEnter = (ev.ctrlKey || ev.metaKey) && isEnterKey;
    const isGeminiPlainEnter = isEnterKey && !ev.shiftKey && !ev.altKey && !ev.isComposing && ev.keyCode !== 229 && ev.which !== 229 && ev.key !== 'Process' && typeof isGeminiRunPromptContext === 'function' && isGeminiRunPromptContext();
    if (isCtrlOrMetaEnter || isGeminiPlainEnter) {
      if (typeof handleRunKeydownEvent === 'function') {
        handleRunKeydownEvent(ev);
        return;
      }
      if (runPromptAppendInFlight) {
        ev.preventDefault();
        ev.stopPropagation();
        if (typeof ev.stopImmediatePropagation === 'function') {
          ev.stopImmediatePropagation();
        }
        return;
      }
      if (!isInferring() && canTriggerKeyboardSubmit(ev)) {
        if (osTriggerRunInFlight) {
          handleAutoSubmitAction();
        } else {
          handleManualSubmitAction();
        }
      }
      return;
    }
    if (ev.key === 'Escape' && isInferring()) {
      const overlays = Array.from(document.querySelectorAll('[role="dialog"], .cdk-overlay-pane'));
      if (!overlays.some((el) => isElementVisible(el))) {
        clearAutoRunTimer();
        pendingSubmitCtx = null;
        userCancelledRun = true;
        userCancelRequestedAt = Date.now();
        resubmitRequestedAt = 0;
        consecutiveAutoRuns = 0;
        lastAutoRunCommandKey = '';
      }
    }
  }, true);

  const handleSpaNavigationCheck = () => {
    if (bindingUi && typeof bindingUi.ensureMounted === 'function') {
      bindingUi.ensureMounted();
    }
    if (!initialLifecycleStarted) {
      runInitialLifecycleOnce();
    } else if (typeof runPendingHandoffPasteOnLoad === 'function') {
      runPendingHandoffPasteOnLoad(0);
    }
    if (isMonitoringActive()) {
      scheduleEvaluate();
    }
  };
  window.addEventListener('popstate', handleSpaNavigationCheck);
  window.addEventListener('hashchange', handleSpaNavigationCheck);
  window.addEventListener('pageshow', handleSpaNavigationCheck);

  const observer = new MutationObserver((mutations) => {
    if (bindingUi && typeof bindingUi.ensureMounted === 'function') {
      bindingUi.ensureMounted();
    }
    if (!initialLifecycleStarted) {
      runInitialLifecycleOnce();
    }
    if (!isMonitoringActive()) {
      return;
    }
    if (wasInferring && !sawModelMutationDuringRun) {
      const ctx = getTurnContext();
      for (const m of mutations) {
        if (isModelResponseMutation(m, ctx)) {
          sawModelMutationDuringRun = true;
          break;
        }
      }
    }
    scheduleEvaluate();
  });
  let domObserverStarted = false;
  let bodyWaitObserver = null;
  let initialLifecycleStarted = false;
  function runInitialLifecycleOnce() {
    if (initialLifecycleStarted) return;
    // 認証リダイレクト画面滞在中は引き継ぎ貼付・ライフサイクル開始を保留し復帰後に実行する
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      return;
    }
    initialLifecycleStarted = true;
    if (typeof runPendingHandoffPasteOnLoad === 'function') {
      runPendingHandoffPasteOnLoad();
    }
    evaluateState();
  }
  function startDomObserver() {
    if (domObserverStarted) return;
    const targetRoot = document.body || (document.readyState !== 'loading' ? document.documentElement : null);
    if (targetRoot) {
      domObserverStarted = true;
      if (bodyWaitObserver) {
        bodyWaitObserver.disconnect();
        bodyWaitObserver = null;
      }
      observer.observe(targetRoot, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-mat-icon-name', 'fonticon', 'aria-label', 'aria-disabled', 'aria-busy', 'data-streaming'],
      });
      if (bindingUi && typeof bindingUi.ensureMounted === 'function') {
        bindingUi.ensureMounted({ force: true });
      }
      runInitialLifecycleOnce();
      return;
    }
    // body未生成時はhead等の監視を避け、body直下追加またはDOMContentLoadedまで待機
    if (document.documentElement && !bodyWaitObserver) {
      bodyWaitObserver = new MutationObserver(() => {
        if (document.body) {
          startDomObserver();
        }
      });
      bodyWaitObserver.observe(document.documentElement, { childList: true });
    }
    document.addEventListener('DOMContentLoaded', startDomObserver, { once: true });
  }
  function createBindingUiController(actions) {
    const MINIMIZED_KEY = 'aiskel_tab_ui_minimized';
    let minimized = false;
    try {
      minimized = window.sessionStorage.getItem(MINIMIZED_KEY) === '1';
    } catch (_e) {}
    let actionPending = false;
    let splitPending = false;
    let configInferPending = false;
    let reverifyPending = false;
    let organizeMenuOpen = false;
    let maxTabsPending = false;
    let modePending = false;
    let cmdPending = false;
    let cmdPendingStartedAt = 0;
    let execTimer = null;
    let currentState = null;

    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-binding-ui', 'true');
    host.setAttribute('data-minimized', minimized ? '1' : '0');
    const shadow = host.attachShadow({ mode: 'open' });

    // style-src-attr CSPを回避しつつページCSSの影響を防ぐため:hostと状態属性で全スタイルを管理
    const cssText = [
      ':host{all:initial !important;position:fixed !important;top:auto !important;left:auto !important;right:16px !important;bottom:16px !important;z-index:2147483647 !important;display:block !important;visibility:visible !important;opacity:1 !important;width:auto !important;height:auto !important;min-width:0 !important;min-height:0 !important;max-width:none !important;max-height:none !important;margin:0 !important;padding:0 !important;border:0 !important;background:transparent !important;transform:none !important;pointer-events:auto !important;isolation:isolate !important;contain:none !important;clip-path:none !important;filter:none !important;color:#f8fafc !important;color-scheme:dark !important;font-family:system-ui,-apple-system,sans-serif !important;font-size:14px !important;line-height:1.45 !important;letter-spacing:normal !important;word-spacing:normal !important;text-align:left !important;direction:ltr !important;box-sizing:border-box !important;--aiskel-text:#f8fafc;--aiskel-text-strong:#e2e8f0;--aiskel-text-muted:#cbd5e1;--aiskel-text-dim:#94a3b8;--aiskel-hover-text:#fff;--aiskel-panel-bg:rgba(15,23,42,0.95);--aiskel-panel-border:rgba(148,163,184,0.3);--aiskel-panel-shadow:0 8px 24px rgba(0,0,0,0.38);--aiskel-pill-bg:rgba(15,23,42,0.92);--aiskel-pill-border:rgba(148,163,184,0.35);--aiskel-pill-shadow:0 4px 14px rgba(0,0,0,0.3);--aiskel-pill-running-bg:rgba(15,23,42,0.97);--aiskel-pill-running-border:rgba(96,165,250,0.68);--aiskel-divider:rgba(148,163,184,0.16);--aiskel-divider-strong:rgba(148,163,184,0.18);--aiskel-chip-bg:rgba(148,163,184,0.16);--aiskel-chip-alt-bg:rgba(148,163,184,0.18);--aiskel-chip-hover-bg:rgba(148,163,184,0.32);--aiskel-surface-bg:rgba(30,41,59,0.72);--aiskel-surface-border:rgba(148,163,184,0.16);--aiskel-subsurface-bg:rgba(15,23,42,0.72);--aiskel-subsurface-border:rgba(148,163,184,0.2);--aiskel-input-bg:rgba(15,23,42,0.88);--aiskel-step-input-bg:rgba(15,23,42,0.85);--aiskel-input-border:rgba(148,163,184,0.35);--aiskel-exec-bg:rgba(37,99,235,0.2);--aiskel-exec-border:rgba(96,165,250,0.5);--aiskel-exec-spinner-track:rgba(147,197,253,0.35);--aiskel-exec-spinner-top:#60a5fa;--aiskel-exec-title:#bfdbfe;--aiskel-exec-elapsed-bg:rgba(37,99,235,0.42);--aiskel-exec-elapsed-text:#e0f2fe;--aiskel-exec-detail:#dbeafe;--aiskel-split-bg:rgba(124,58,237,0.16);--aiskel-split-border:rgba(167,139,250,0.35);--aiskel-split-head:#ddd6fe;--aiskel-split-file:#e2e8f0;--aiskel-remain-bg:rgba(59,130,246,0.16);--aiskel-remain-text:#93c5fd;--aiskel-ghost-bg:rgba(148,163,184,0.18);--aiskel-ghost-hover-bg:rgba(148,163,184,0.3);--aiskel-ghost-text:#e2e8f0;--aiskel-org-menu-bg:rgba(30,41,59,0.92);--aiskel-org-menu-border:rgba(167,139,250,0.4);--aiskel-item-hover-bg:rgba(148,163,184,0.12);--aiskel-cand-path:#f1f5f9;--aiskel-err-text:#fca5a5;--aiskel-warn-text:#fbbf24;--aiskel-step-ctrl-bg:rgba(148,163,184,0.14);--aiskel-step-ctrl-border:rgba(148,163,184,0.22);--aiskel-step-btn-bg:rgba(148,163,184,0.24);--aiskel-step-btn-hover-bg:rgba(148,163,184,0.4);--aiskel-cmd-result-bg:rgba(2,6,23,0.78);--aiskel-cmd-result-border:rgba(148,163,184,0.22);--aiskel-cmd-result-head-bg:rgba(30,41,59,0.85);--aiskel-cmd-status-ok:#86efac;--aiskel-cmd-status-err:#fca5a5;--aiskel-cmd-output-text:#e2e8f0;}',
      ':host([hidden]){display:none !important;}',
      ':host([data-aiskel-host="gemini"][data-aiskel-theme="dark"]){--aiskel-panel-bg:rgba(30,31,32,0.96);--aiskel-panel-border:rgba(142,145,143,0.34);--aiskel-pill-bg:rgba(30,31,32,0.94);--aiskel-pill-border:rgba(142,145,143,0.38);--aiskel-pill-running-bg:rgba(30,31,32,0.98);--aiskel-surface-bg:rgba(40,42,44,0.88);--aiskel-surface-border:rgba(142,145,143,0.22);--aiskel-subsurface-bg:rgba(19,19,20,0.82);--aiskel-subsurface-border:rgba(142,145,143,0.24);--aiskel-input-bg:rgba(19,19,20,0.9);--aiskel-step-input-bg:rgba(19,19,20,0.88);--aiskel-org-menu-bg:rgba(40,42,44,0.96);--aiskel-cmd-result-bg:rgba(19,19,20,0.88);--aiskel-cmd-result-head-bg:rgba(40,42,44,0.92);}',
      ':host([data-aiskel-theme="light"]){color:#0f172a !important;color-scheme:light !important;--aiskel-text:#0f172a;--aiskel-text-strong:#1e293b;--aiskel-text-muted:#475569;--aiskel-text-dim:#64748b;--aiskel-hover-text:#0f172a;--aiskel-panel-bg:rgba(255,255,255,0.96);--aiskel-panel-border:rgba(15,23,42,0.16);--aiskel-panel-shadow:0 8px 28px rgba(15,23,42,0.16),0 1px 3px rgba(15,23,42,0.08);--aiskel-pill-bg:rgba(255,255,255,0.95);--aiskel-pill-border:rgba(15,23,42,0.18);--aiskel-pill-shadow:0 4px 16px rgba(15,23,42,0.14);--aiskel-pill-running-bg:rgba(239,246,255,0.98);--aiskel-pill-running-border:rgba(37,99,235,0.55);--aiskel-divider:rgba(15,23,42,0.12);--aiskel-divider-strong:rgba(15,23,42,0.14);--aiskel-chip-bg:rgba(15,23,42,0.08);--aiskel-chip-alt-bg:rgba(15,23,42,0.08);--aiskel-chip-hover-bg:rgba(15,23,42,0.16);--aiskel-surface-bg:#f1f5f9;--aiskel-surface-border:rgba(15,23,42,0.12);--aiskel-subsurface-bg:#ffffff;--aiskel-subsurface-border:rgba(15,23,42,0.18);--aiskel-input-bg:#ffffff;--aiskel-step-input-bg:#ffffff;--aiskel-input-border:rgba(15,23,42,0.24);--aiskel-exec-bg:rgba(37,99,235,0.08);--aiskel-exec-border:rgba(37,99,235,0.3);--aiskel-exec-spinner-track:rgba(37,99,235,0.2);--aiskel-exec-spinner-top:#2563eb;--aiskel-exec-title:#1d4ed8;--aiskel-exec-elapsed-bg:rgba(37,99,235,0.14);--aiskel-exec-elapsed-text:#1e40af;--aiskel-exec-detail:#1e3a8a;--aiskel-split-bg:rgba(124,58,237,0.08);--aiskel-split-border:rgba(124,58,237,0.3);--aiskel-split-head:#6d28d9;--aiskel-split-file:#334155;--aiskel-remain-bg:rgba(37,99,235,0.12);--aiskel-remain-text:#1d4ed8;--aiskel-ghost-bg:rgba(15,23,42,0.07);--aiskel-ghost-hover-bg:rgba(15,23,42,0.14);--aiskel-ghost-text:#1e293b;--aiskel-org-menu-bg:#f8fafc;--aiskel-org-menu-border:rgba(124,58,237,0.3);--aiskel-item-hover-bg:rgba(15,23,42,0.05);--aiskel-cand-path:#0f172a;--aiskel-err-text:#b91c1c;--aiskel-warn-text:#b45309;--aiskel-step-ctrl-bg:rgba(15,23,42,0.05);--aiskel-step-ctrl-border:rgba(15,23,42,0.14);--aiskel-step-btn-bg:rgba(15,23,42,0.1);--aiskel-step-btn-hover-bg:rgba(15,23,42,0.18);--aiskel-cmd-result-bg:#f8fafc;--aiskel-cmd-result-border:rgba(15,23,42,0.16);--aiskel-cmd-result-head-bg:#e2e8f0;--aiskel-cmd-status-ok:#15803d;--aiskel-cmd-status-err:#b91c1c;--aiskel-cmd-output-text:#1e293b;}',
      ':host([data-minimized="1"]) .panel{display:none;}',
      ':host([data-minimized="1"]) .pill{display:flex;}',
      '*,*::before,*::after{box-sizing:border-box;}',
      '.panel{display:flex;flex-direction:column;align-items:stretch;gap:10px;width:380px;max-width:calc(100vw - 32px);padding:14px 16px;border-radius:14px;background:var(--aiskel-panel-bg);color:var(--aiskel-text);border:1px solid var(--aiskel-panel-border);box-shadow:var(--aiskel-panel-shadow);backdrop-filter:blur(8px);}',
      '.pill{display:none;align-items:center;gap:8px;max-width:min(400px,calc(100vw - 32px));padding:9px 14px;border-radius:999px;background:var(--aiskel-pill-bg);color:var(--aiskel-text);border:1px solid var(--aiskel-pill-border);box-shadow:var(--aiskel-pill-shadow);font-size:14px;font-weight:600;cursor:pointer;}',
      '.pill-label{min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.panel-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:8px;border-bottom:1px solid var(--aiskel-divider);}',
      '.head-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1;}',
      '.head-right{display:flex;align-items:center;gap:6px;flex-shrink:0;}',
      '.project-badge{max-width:150px;padding:3px 9px;border-radius:999px;background:var(--aiskel-chip-bg);color:var(--aiskel-text-muted);font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.dot{width:10px;height:10px;border-radius:999px;flex-shrink:0;background:#64748b;}',
      '.dot-error{background:#ef4444;}',
      '.dot-bound{background:#22c55e;}',
      '.dot-other{background:#f59e0b;}',
      '.dot-unbound{background:#3b82f6;}',
      '@keyframes aiskel-spin{0%{transform:rotate(0deg);}100%{transform:rotate(360deg);}}',
      '@keyframes aiskel-pulse{0%,100%{opacity:1;box-shadow:0 0 0 0 rgba(56,189,248,0.65);}50%{opacity:0.75;box-shadow:0 0 0 5px rgba(56,189,248,0);}}',
      '.dot-running{background:#38bdf8;animation:aiskel-pulse 1.3s ease-in-out infinite;}',
      '.pill-running{border-color:var(--aiskel-pill-running-border);background:var(--aiskel-pill-running-bg);}',
      '.exec-box{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border-radius:10px;background:var(--aiskel-exec-bg);border:1px solid var(--aiskel-exec-border);}',
      '.exec-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
      '.exec-left{display:flex;align-items:center;gap:8px;min-width:0;flex:1;}',
      '.exec-spinner{width:14px;height:14px;border-radius:999px;border:2px solid var(--aiskel-exec-spinner-track);border-top-color:var(--aiskel-exec-spinner-top);flex-shrink:0;animation:aiskel-spin 0.8s linear infinite;}',
      '.exec-title{font-size:13px;font-weight:700;color:var(--aiskel-exec-title);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.exec-elapsed{font-size:12px;font-weight:700;color:var(--aiskel-exec-elapsed-text);background:var(--aiskel-exec-elapsed-bg);padding:2px 8px;border-radius:999px;white-space:nowrap;flex-shrink:0;font-variant-numeric:tabular-nums;}',
      '.exec-detail{font-size:12px;color:var(--aiskel-exec-detail);line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}',
      '.meta{display:flex;flex-direction:column;gap:6px;min-width:0;}',
      '.title{font-size:15px;font-weight:700;line-height:1.35;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.sub{font-size:13px;color:var(--aiskel-text-muted);line-height:1.45;white-space:normal;word-break:break-word;}',
      '.split-box{display:flex;flex-direction:column;gap:4px;padding:9px 11px;border-radius:8px;background:var(--aiskel-split-bg);border:1px solid var(--aiskel-split-border);}',
      '.split-head{font-size:13px;font-weight:700;color:var(--aiskel-split-head);}',
      '.split-file{font-size:12px;color:var(--aiskel-split-file);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.ctrl-box{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--aiskel-surface-bg);border:1px solid var(--aiskel-surface-border);}',
      '.ctrl-row{display:flex;align-items:center;justify-content:space-between;gap:10px;}',
      '.ctrl-label-wrap{display:flex;align-items:center;gap:6px;min-width:0;}',
      '.ctrl-label{font-size:14px;font-weight:600;color:var(--aiskel-text-muted);white-space:nowrap;}',
      '.remain-badge{font-size:12px;font-weight:600;color:var(--aiskel-remain-text);background:var(--aiskel-remain-bg);padding:2px 8px;border-radius:999px;white-space:nowrap;}',
      '.btns{display:flex;flex-direction:column;gap:8px;}',
      '.btns-row{display:flex;align-items:center;gap:8px;}',
      '.btns-row:not(:has(> :not(.btn-hidden))){display:none;}',
      '.btns-row .btn{flex:1;min-width:0;text-align:center;}',
      '.btn{border:none;border-radius:8px;padding:9px 14px;font-size:14px;font-weight:600;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:opacity 0.15s;}',
      '.btn-compact{padding:6px 12px;min-width:66px;}',
      '.btn-full{width:100%;}',
      '.btn:disabled{opacity:0.55;cursor:wait;}',
      '.btn-primary{background:#2563eb;color:#fff;}',
      '.btn-primary:hover:not(:disabled){background:#1d4ed8;}',
      '.btn-ghost{background:var(--aiskel-ghost-bg);color:var(--aiskel-ghost-text);}',
      '.btn-ghost:hover:not(:disabled){background:var(--aiskel-ghost-hover-bg);}',
      '.btn-auto-on{background:#059669;color:#fff;}',
      '.btn-auto-on:hover:not(:disabled){background:#047857;}',
      '.btn-split{background:#7c3aed;color:#fff;}',
      '.btn-split:hover:not(:disabled){background:#6d28d9;}',
      '.btn-organize{background:#0d9488;color:#fff;}',
      '.btn-organize:hover:not(:disabled){background:#0f766e;}',
      '.btn-config{background:#d97706;color:#fff;}',
      '.btn-config:hover:not(:disabled){background:#b45309;}',
      '.btn-reverify{background:#4f46e5;color:#fff;}',
      '.btn-reverify:hover:not(:disabled){background:#4338ca;}',
      '.btn-split-stop{background:#dc2626;color:#fff;}',
      '.btn-split-stop:hover:not(:disabled){background:#b91c1c;}',
      '.org-menu{display:flex;flex-direction:column;gap:8px;padding:10px 12px;border-radius:10px;background:var(--aiskel-org-menu-bg);border:1px solid var(--aiskel-org-menu-border);}',
      '.org-menu-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:14px;font-weight:700;color:var(--aiskel-text-strong);}',
      '.org-menu-close{border:none;background:transparent;color:var(--aiskel-text-dim);font-size:16px;line-height:1;padding:2px 6px;cursor:pointer;}',
      '.org-menu-close:hover{color:var(--aiskel-hover-text);}',
      '.org-section{display:flex;flex-direction:column;gap:7px;padding-top:8px;border-top:1px solid var(--aiskel-divider-strong);}',
      '.org-check-row{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--aiskel-text-muted);cursor:pointer;user-select:none;}',
      '.org-check{width:15px;height:15px;margin:0;accent-color:#0d9488;cursor:pointer;}',
      '.panel{max-height:calc(100vh - 32px);max-height:calc(100dvh - 32px);overflow-y:auto;overscroll-behavior:contain;}',
      '.org-sec-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}',
      '.org-sec-title-wrap{display:flex;align-items:center;gap:6px;min-width:0;}',
      '.org-sec-title{font-size:13px;font-weight:700;color:var(--aiskel-text-strong);white-space:nowrap;}',
      '.org-count-badge{font-size:12px;font-weight:600;color:var(--aiskel-text-muted);background:var(--aiskel-chip-alt-bg);padding:2px 8px;border-radius:999px;white-space:nowrap;}',
      '.org-refresh-btn{border:none;border-radius:5px;background:var(--aiskel-chip-bg);color:var(--aiskel-text-muted);font-size:14px;line-height:1;padding:4px 8px;cursor:pointer;flex-shrink:0;}',
      '.org-refresh-btn:hover:not(:disabled){background:var(--aiskel-chip-hover-bg);color:var(--aiskel-hover-text);}',
      '.org-refresh-btn:disabled{opacity:0.45;cursor:not-allowed;}',
      '.org-bulk-row{display:flex;align-items:center;gap:6px;}',
      '.org-bulk-btn{flex:1;border:none;border-radius:5px;padding:5px 8px;font-size:12px;font-weight:600;background:var(--aiskel-chip-alt-bg);color:var(--aiskel-text-strong);cursor:pointer;white-space:nowrap;}',
      '.org-bulk-btn:hover:not(:disabled){background:var(--aiskel-chip-hover-bg);color:var(--aiskel-hover-text);}',
      '.org-bulk-btn:disabled{opacity:0.45;cursor:not-allowed;}',
      '.org-cand-list{display:flex;flex-direction:column;gap:4px;max-height:160px;overflow-y:auto;overscroll-behavior:contain;padding:6px;border-radius:8px;background:var(--aiskel-subsurface-bg);border:1px solid var(--aiskel-subsurface-border);}',
      '.org-cand-empty{font-size:12px;color:var(--aiskel-text-dim);padding:6px 4px;line-height:1.4;word-break:break-word;}',
      '.org-cand-err{font-size:12px;color:var(--aiskel-err-text);padding:6px 4px;line-height:1.4;word-break:break-word;}',
      '.org-cand-item{display:flex;align-items:flex-start;gap:8px;padding:5px 6px;border-radius:6px;cursor:pointer;user-select:none;}',
      '.org-cand-item:hover{background:var(--aiskel-item-hover-bg);}',
      '.org-cand-item .org-check{margin-top:2px;flex-shrink:0;}',
      '.org-cand-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;}',
      '.org-cand-path{font-size:12px;color:var(--aiskel-cand-path);line-height:1.35;word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;}',
      '.org-cand-meta{font-size:11px;color:var(--aiskel-text-dim);line-height:1.3;}',
      '.org-warn{font-size:12px;color:var(--aiskel-warn-text);line-height:1.35;}',
      '.org-modal-overlay{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(2,6,23,0.62);backdrop-filter:blur(2px);}',
      '.org-modal{display:flex;flex-direction:column;gap:12px;width:min(520px,calc(100vw - 32px));max-height:min(640px,calc(100vh - 32px));max-height:min(640px,calc(100dvh - 32px));padding:16px 18px;border-radius:14px;background:var(--aiskel-panel-bg);color:var(--aiskel-text);border:1px solid var(--aiskel-panel-border);box-shadow:0 18px 48px rgba(0,0,0,0.45);overflow:hidden;}',
      '.org-modal-head{display:flex;align-items:center;justify-content:space-between;gap:10px;padding-bottom:10px;border-bottom:1px solid var(--aiskel-divider);}',
      '.org-modal-title-wrap{display:flex;flex-direction:column;gap:2px;min-width:0;}',
      '.org-modal-title{font-size:16px;font-weight:700;color:var(--aiskel-text);line-height:1.3;}',
      '.org-modal-step-badge{font-size:12px;color:var(--aiskel-text-dim);line-height:1.3;}',
      '.org-modal-body{display:flex;flex-direction:column;gap:10px;min-height:0;flex:1;overflow-y:auto;overscroll-behavior:contain;}',
      '.org-modal-desc{font-size:13px;color:var(--aiskel-text-muted);line-height:1.45;}',
      '.org-opt-list{display:flex;flex-direction:column;gap:8px;}',
      '.org-opt-card{display:flex;align-items:flex-start;gap:10px;padding:10px 12px;border-radius:10px;background:var(--aiskel-surface-bg);border:1px solid var(--aiskel-surface-border);cursor:pointer;user-select:none;transition:border-color 0.15s,background 0.15s;}',
      '.org-opt-card:hover{background:var(--aiskel-item-hover-bg);border-color:var(--aiskel-org-menu-border);}',
      '.org-opt-card .org-check{margin-top:2px;flex-shrink:0;}',
      '.org-opt-text{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1;}',
      '.org-opt-title{font-size:14px;font-weight:700;color:var(--aiskel-text-strong);line-height:1.35;}',
      '.org-opt-sub{font-size:12px;color:var(--aiskel-text-dim);line-height:1.4;}',
      '.org-selected-opts{display:flex;flex-wrap:wrap;gap:6px;}',
      '.org-opt-chip{font-size:12px;font-weight:600;color:var(--aiskel-split-head);background:var(--aiskel-split-bg);border:1px solid var(--aiskel-split-border);padding:2px 9px;border-radius:999px;white-space:nowrap;}',
      '.org-modal .org-cand-list{max-height:280px;}',
      '.org-modal-foot{display:flex;align-items:center;justify-content:flex-end;gap:8px;padding-top:10px;border-top:1px solid var(--aiskel-divider);}',
      '.org-modal-foot .btn{min-width:96px;}',
      '.auto-tab-ctrl{display:inline-flex;align-items:center;gap:4px;padding:3px 5px;border-radius:8px;background:var(--aiskel-step-ctrl-bg);border:1px solid var(--aiskel-step-ctrl-border);}',
      '.auto-tab-step{border:none;border-radius:5px;padding:4px 9px;font-size:14px;font-weight:700;line-height:1.2;background:var(--aiskel-step-btn-bg);color:var(--aiskel-text);cursor:pointer;}',
      '.auto-tab-step:hover:not(:disabled){background:var(--aiskel-step-btn-hover-bg);}',
      '.auto-tab-step:disabled{opacity:0.45;cursor:not-allowed;}',
      '.auto-tab-input{width:44px;padding:3px 4px;border-radius:5px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-step-input-bg);color:var(--aiskel-text);font-size:14px;font-weight:600;text-align:center;-moz-appearance:textfield;}',
      '.auto-tab-input::-webkit-outer-spin-button,.auto-tab-input::-webkit-inner-spin-button{-webkit-appearance:none;margin:0;}',
      '.auto-tab-input:disabled{opacity:0.55;cursor:not-allowed;}',
      '.mode-ctrl{display:inline-flex;align-items:center;gap:4px;padding:3px 5px;border-radius:8px;background:var(--aiskel-step-ctrl-bg);border:1px solid var(--aiskel-step-ctrl-border);}',
      '.mode-step{padding:3px 7px;font-size:11px;line-height:1.2;}',
      '.mode-pill{min-width:92px;padding:3px 8px;border-radius:5px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-step-input-bg);color:var(--aiskel-text);font-size:12px;font-weight:700;text-align:center;white-space:nowrap;user-select:none;}',
      '.mode-pill.is-coding{border-color:rgba(59,130,246,0.55);background:rgba(37,99,235,0.16);color:#93c5fd;}',
      '.mode-pill.is-slide{border-color:rgba(168,85,247,0.6);background:rgba(147,51,234,0.2);color:#d8b4fe;}',
      ':host([data-aiskel-theme="light"]) .mode-pill.is-coding{color:#1d4ed8;background:rgba(37,99,235,0.12);}',
      ':host([data-aiskel-theme="light"]) .mode-pill.is-slide{color:#7e22ce;background:rgba(147,51,234,0.12);}',
      '.cmd-box{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border-radius:10px;background:var(--aiskel-surface-bg);border:1px solid var(--aiskel-surface-border);}',
      '.cmd-cwd{font-size:12px;color:var(--aiskel-text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}',
      '.cmd-row{display:flex;align-items:center;gap:6px;}',
      '.cmd-input{flex:1;min-width:0;padding:7px 10px;border-radius:6px;border:1px solid var(--aiskel-input-border);background:var(--aiskel-input-bg);color:var(--aiskel-text);font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;}',
      '.cmd-input:disabled{opacity:0.55;}',
      '.cmd-run-btn{padding:7px 12px;flex-shrink:0;}',
      '.cmd-result{display:flex;flex-direction:column;gap:4px;border-radius:8px;border:1px solid var(--aiskel-cmd-result-border);background:var(--aiskel-cmd-result-bg);overflow:hidden;}',
      '.cmd-result-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:5px 9px;background:var(--aiskel-cmd-result-head-bg);font-size:12px;}',
      '.cmd-status-ok{color:var(--aiskel-cmd-status-ok);font-weight:700;}',
      '.cmd-status-err{color:var(--aiskel-cmd-status-err);font-weight:700;}',
      '.cmd-close-btn{border:none;background:transparent;color:var(--aiskel-text-dim);font-size:15px;line-height:1;padding:2px 6px;cursor:pointer;}',
      '.cmd-close-btn:hover{color:var(--aiskel-hover-text);}',
      '.cmd-output{margin:0;padding:8px 10px;max-height:150px;overflow:auto;overscroll-behavior:contain;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;line-height:1.4;color:var(--aiskel-cmd-output-text);white-space:pre-wrap;word-break:break-all;}',
      '.btn-settings{display:inline-flex;align-items:center;justify-content:center;width:26px;height:26px;padding:0;border-radius:6px;background:transparent;color:var(--aiskel-text-dim);line-height:1;flex-shrink:0;}',
      '.btn-settings svg{display:block;pointer-events:none;}',
      '.btn-settings:hover:not(:disabled){background:var(--aiskel-chip-bg);color:var(--aiskel-hover-text);}',
      '.btn-settings:focus-visible{outline:2px solid #60a5fa;outline-offset:1px;}',
      '.btn-min{background:transparent;color:var(--aiskel-text-dim);padding:4px 8px;font-size:16px;line-height:1;flex-shrink:0;}',
      '.btn-min:hover{color:var(--aiskel-hover-text);}',
      '.btn-hidden{display:none !important;}',
      // Geminiの固定上部ヘッダーや狭い画面幅での重なりを回避
      ':host([data-aiskel-host="gemini"]) .panel{max-height:calc(100vh - 88px);max-height:calc(100dvh - 88px);}',
      '@media (max-width:600px){:host([data-aiskel-host="gemini"]){right:10px !important;bottom:10px !important;}:host([data-aiskel-host="gemini"]) .panel{width:calc(100vw - 20px);max-width:calc(100vw - 20px);max-height:calc(100vh - 76px);max-height:calc(100dvh - 76px);}:host([data-aiskel-host="gemini"]) .pill{max-width:calc(100vw - 20px);}}',
    ].join('');
    let sheetApplied = false;
    try {
      if (typeof CSSStyleSheet === 'function' && 'adoptedStyleSheets' in shadow) {
        const sheet = new CSSStyleSheet();
        if (typeof sheet.replaceSync === 'function') {
          sheet.replaceSync(cssText);
          shadow.adoptedStyleSheets = [sheet];
          // XrayWrapper環境での無音代入失敗を検出するため適用後の長さを検証
          if (shadow.adoptedStyleSheets && shadow.adoptedStyleSheets.length > 0) {
            sheetApplied = true;
          }
        }
      }
    } catch (_e) {}
    if (!sheetApplied) {
      const styleEl = document.createElement('style');
      styleEl.textContent = cssText;
      shadow.appendChild(styleEl);
    }
    try {
      const hostEl = shadow && shadow.host ? shadow.host : null;
      const hostname = (typeof location !== 'undefined' && location && location.hostname) ? String(location.hostname) : '';
      if (hostEl && /(^|\.)gemini\.google\.com$/i.test(hostname)) {
        hostEl.setAttribute('data-aiskel-host', 'gemini');
        const parseLuminanceTheme = function (el) {
          if (!el || typeof getComputedStyle !== 'function') return '';
          try {
            const bg = getComputedStyle(el).backgroundColor || '';
            const m = bg.match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)(?:\s*,\s*([\d.]+))?\s*\)/i);
            if (!m) return '';
            if (m[4] !== undefined && parseFloat(m[4]) <= 0.1) return '';
            const lum = (0.299 * Number(m[1]) + 0.587 * Number(m[2]) + 0.114 * Number(m[3])) / 255;
            return lum < 0.5 ? 'dark' : 'light';
          } catch (_e) {
            return '';
          }
        };
        const resolveGeminiTheme = function () {
          const docEl = document.documentElement;
          const bodyEl = document.body;
          const targets = [bodyEl, docEl];
          for (let i = 0; i < targets.length; i += 1) {
            const el = targets[i];
            if (!el) continue;
            if (el.classList && el.classList.contains('dark-theme')) return 'dark';
            if (el.classList && el.classList.contains('light-theme')) return 'light';
            const attrTheme = el.getAttribute && (el.getAttribute('data-theme') || el.getAttribute('data-color-scheme') || el.getAttribute('data-color-mode') || '');
            if (/^dark$/i.test(attrTheme)) return 'dark';
            if (/^light$/i.test(attrTheme)) return 'light';
          }
          const surfaceEls = [bodyEl, docEl, document.querySelector('chat-app'), document.querySelector('bard-sidenav-content')];
          for (let i = 0; i < surfaceEls.length; i += 1) {
            const detected = parseLuminanceTheme(surfaceEls[i]);
            if (detected) return detected;
          }
          if (typeof getComputedStyle === 'function') {
            for (let i = 0; i < targets.length; i += 1) {
              const el = targets[i];
              if (!el) continue;
              try {
                const cs = (getComputedStyle(el).colorScheme || '').trim();
                if (/^dark$/i.test(cs)) return 'dark';
                if (/^light$/i.test(cs)) return 'light';
              } catch (_e) {}
            }
          }
          if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
          }
          return 'light';
        };
        const syncGeminiTheme = function () {
          const nextTheme = resolveGeminiTheme();
          if (hostEl.getAttribute('data-aiskel-theme') !== nextTheme) {
            hostEl.setAttribute('data-aiskel-theme', nextTheme);
          }
        };
        syncGeminiTheme();
        if (hostEl.getAttribute('data-aiskel-theme-sync') !== '1') {
          hostEl.setAttribute('data-aiskel-theme-sync', '1');
          let observer = null;
          let mql = null;
          let onMqlChange = null;
          let bodyObserved = false;
          const cleanup = function () {
            if (observer) {
              try { observer.disconnect(); } catch (_e) {}
              observer = null;
            }
            if (mql && onMqlChange) {
              try {
                if (typeof mql.removeEventListener === 'function') mql.removeEventListener('change', onMqlChange);
                else if (typeof mql.removeListener === 'function') mql.removeListener(onMqlChange);
              } catch (_e) {}
              onMqlChange = null;
            }
          };
          // SPAによる一時除去後のensureMounted再マウントで監視を失わないよう置換時のみ解除
          const isSuperseded = function () {
            if (hostEl.isConnected || typeof document.querySelectorAll !== 'function') return false;
            const existing = document.querySelectorAll('[data-aiskel-binding-ui="true"]');
            for (let i = 0; i < existing.length; i += 1) {
              if (existing[i] !== hostEl) return true;
            }
            return false;
          };
          const handleMutation = function () {
            if (isSuperseded()) {
              cleanup();
              return;
            }
            if (!bodyObserved && document.body && observer) {
              bodyObserved = true;
              try { observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'] }); } catch (_e) {}
            }
            syncGeminiTheme();
          };
          if (typeof MutationObserver === 'function') {
            observer = new MutationObserver(handleMutation);
            if (document.documentElement) {
              try { observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'], childList: !document.body }); } catch (_e) {}
            }
            if (document.body) {
              bodyObserved = true;
              try { observer.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-color-scheme', 'data-color-mode', 'style'] }); } catch (_e) {}
            }
          }
          if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
            mql = window.matchMedia('(prefers-color-scheme: dark)');
            onMqlChange = function () {
              if (isSuperseded()) {
                cleanup();
                return;
              }
              syncGeminiTheme();
            };
            try {
              if (typeof mql.addEventListener === 'function') mql.addEventListener('change', onMqlChange);
              else if (typeof mql.addListener === 'function') mql.addListener(onMqlChange);
            } catch (_e) {}
          }
          if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
            document.addEventListener('DOMContentLoaded', handleMutation, { once: true });
          }
        }
      }
    } catch (_e) {}

    const panel = document.createElement('div');
    panel.className = 'panel';
    const panelHead = document.createElement('div');
    panelHead.className = 'panel-head';
    const headLeft = document.createElement('div');
    headLeft.className = 'head-left';
    const dot = document.createElement('span');
    dot.className = 'dot';
    const titleEl = document.createElement('div');
    titleEl.className = 'title';
    headLeft.appendChild(dot);
    headLeft.appendChild(titleEl);
    const headRight = document.createElement('div');
    headRight.className = 'head-right';
    const projectBadge = document.createElement('span');
    projectBadge.className = 'project-badge btn-hidden';
    const SVG_NS = 'http://www.w3.org/2000/svg';
    const settingsBtn = document.createElement('button');
    settingsBtn.type = 'button';
    settingsBtn.className = 'btn btn-settings btn-hidden';
    settingsBtn.title = '拡張機能の設定を開く';
    settingsBtn.setAttribute('aria-label', '拡張機能の設定を開く');
    // Trusted Types CSP回避のためinnerHTMLを使わずcreateElementNSでSVGを構築
    const settingsIcon = document.createElementNS(SVG_NS, 'svg');
    settingsIcon.setAttribute('width', '15');
    settingsIcon.setAttribute('height', '15');
    settingsIcon.setAttribute('viewBox', '0 0 24 24');
    settingsIcon.setAttribute('fill', 'none');
    settingsIcon.setAttribute('stroke', 'currentColor');
    settingsIcon.setAttribute('stroke-width', '2');
    settingsIcon.setAttribute('stroke-linecap', 'round');
    settingsIcon.setAttribute('stroke-linejoin', 'round');
    settingsIcon.setAttribute('aria-hidden', 'true');
    const settingsCircle = document.createElementNS(SVG_NS, 'circle');
    settingsCircle.setAttribute('cx', '12');
    settingsCircle.setAttribute('cy', '12');
    settingsCircle.setAttribute('r', '3');
    const settingsPath = document.createElementNS(SVG_NS, 'path');
    settingsPath.setAttribute(
      'd',
      'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51h.09a1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'
    );
    settingsIcon.appendChild(settingsCircle);
    settingsIcon.appendChild(settingsPath);
    settingsBtn.appendChild(settingsIcon);
    const minBtn = document.createElement('button');
    minBtn.type = 'button';
    minBtn.className = 'btn btn-min';
    minBtn.title = '最小化';
    minBtn.textContent = '−';
    headRight.appendChild(projectBadge);
    headRight.appendChild(settingsBtn);
    headRight.appendChild(minBtn);
    panelHead.appendChild(headLeft);
    panelHead.appendChild(headRight);

    const execBox = document.createElement('div');
    execBox.className = 'exec-box btn-hidden';
    const execHead = document.createElement('div');
    execHead.className = 'exec-head';
    const execLeft = document.createElement('div');
    execLeft.className = 'exec-left';
    const execSpinner = document.createElement('span');
    execSpinner.className = 'exec-spinner';
    const execTitleEl = document.createElement('span');
    execTitleEl.className = 'exec-title';
    execLeft.appendChild(execSpinner);
    execLeft.appendChild(execTitleEl);
    const execElapsedEl = document.createElement('span');
    execElapsedEl.className = 'exec-elapsed';
    execHead.appendChild(execLeft);
    execHead.appendChild(execElapsedEl);
    const execDetailEl = document.createElement('div');
    execDetailEl.className = 'exec-detail btn-hidden';
    execBox.appendChild(execHead);
    execBox.appendChild(execDetailEl);

    const meta = document.createElement('div');
    meta.className = 'meta';
    const subEl = document.createElement('div');
    subEl.className = 'sub';
    const splitBox = document.createElement('div');
    splitBox.className = 'split-box btn-hidden';
    const splitHead = document.createElement('div');
    splitHead.className = 'split-head';
    const splitFile = document.createElement('div');
    splitFile.className = 'split-file';
    splitBox.appendChild(splitHead);
    splitBox.appendChild(splitFile);
    meta.appendChild(subEl);
    meta.appendChild(splitBox);

    const ctrlBox = document.createElement('div');
    ctrlBox.className = 'ctrl-box btn-hidden';
    const appModeRow = document.createElement('div');
    appModeRow.className = 'ctrl-row btn-hidden';
    appModeRow.title = '動作モード（コーディング / スライド作成）を切り替えます';
    const appModeLabelWrap = document.createElement('div');
    appModeLabelWrap.className = 'ctrl-label-wrap';
    const appModeLabel = document.createElement('span');
    appModeLabel.className = 'ctrl-label';
    appModeLabel.textContent = '動作モード';
    appModeLabelWrap.appendChild(appModeLabel);
    const appModeCtrl = document.createElement('div');
    appModeCtrl.className = 'mode-ctrl';
    const appModePrevBtn = document.createElement('button');
    appModePrevBtn.type = 'button';
    appModePrevBtn.className = 'auto-tab-step mode-step';
    appModePrevBtn.textContent = '◀';
    appModePrevBtn.title = '前のモードへ切り替え';
    appModePrevBtn.setAttribute('aria-label', '前のモードへ切り替え');
    const appModePill = document.createElement('span');
    appModePill.className = 'mode-pill is-coding';
    appModePill.textContent = 'コーディング';
    const appModeNextBtn = document.createElement('button');
    appModeNextBtn.type = 'button';
    appModeNextBtn.className = 'auto-tab-step mode-step';
    appModeNextBtn.textContent = '▶';
    appModeNextBtn.title = '次のモードへ切り替え';
    appModeNextBtn.setAttribute('aria-label', '次のモードへ切り替え');
    appModeCtrl.appendChild(appModePrevBtn);
    appModeCtrl.appendChild(appModePill);
    appModeCtrl.appendChild(appModeNextBtn);
    appModeRow.appendChild(appModeLabelWrap);
    appModeRow.appendChild(appModeCtrl);

    const autoRunRow = document.createElement('div');
    autoRunRow.className = 'ctrl-row btn-hidden';
    const autoRunLabelWrap = document.createElement('div');
    autoRunLabelWrap.className = 'ctrl-label-wrap';
    const autoRunLabel = document.createElement('span');
    autoRunLabel.className = 'ctrl-label';
    autoRunLabel.textContent = '自動送信';
    autoRunLabelWrap.appendChild(autoRunLabel);
    const autoRunBtn = document.createElement('button');
    autoRunBtn.type = 'button';
    autoRunBtn.className = 'btn btn-ghost btn-compact btn-hidden';
    autoRunRow.appendChild(autoRunLabelWrap);
    autoRunRow.appendChild(autoRunBtn);

    const autoTabRow = document.createElement('div');
    autoTabRow.className = 'ctrl-row btn-hidden';
    autoTabRow.title = 'パッチ出力検知時に自動で開く新タブの上限回数 (0で停止)';
    const autoTabLabelWrap = document.createElement('div');
    autoTabLabelWrap.className = 'ctrl-label-wrap';
    const autoTabLabel = document.createElement('span');
    autoTabLabel.className = 'ctrl-label';
    autoTabLabel.textContent = '自動新タブ';
    const remainBadge = document.createElement('span');
    remainBadge.className = 'remain-badge btn-hidden';
    autoTabLabelWrap.appendChild(autoTabLabel);
    autoTabLabelWrap.appendChild(remainBadge);
    const autoTabCtrl = document.createElement('div');
    autoTabCtrl.className = 'auto-tab-ctrl btn-hidden';
    const autoTabDecBtn = document.createElement('button');
    autoTabDecBtn.type = 'button';
    autoTabDecBtn.className = 'auto-tab-step';
    autoTabDecBtn.textContent = '−';
    autoTabDecBtn.title = '自動新タブ回数を減らす';
    const autoTabInput = document.createElement('input');
    autoTabInput.type = 'number';
    autoTabInput.min = '0';
    autoTabInput.max = '999';
    autoTabInput.step = '1';
    autoTabInput.className = 'auto-tab-input';
    autoTabInput.setAttribute('aria-label', '自動新タブ回数');
    const autoTabIncBtn = document.createElement('button');
    autoTabIncBtn.type = 'button';
    autoTabIncBtn.className = 'auto-tab-step';
    autoTabIncBtn.textContent = '+';
    autoTabIncBtn.title = '自動新タブ回数を増やす';
    autoTabCtrl.appendChild(autoTabDecBtn);
    autoTabCtrl.appendChild(autoTabInput);
    autoTabCtrl.appendChild(autoTabIncBtn);
    autoTabRow.appendChild(autoTabLabelWrap);
    autoTabRow.appendChild(autoTabCtrl);
    const twoStageRow = document.createElement('div');
    twoStageRow.className = 'ctrl-row btn-hidden';
    twoStageRow.title = '1度目に軽量ディレクトリインデックス、2度目にスコープ限定バンドルを使用する2段階探索を切替';
    const twoStageLabelWrap = document.createElement('div');
    twoStageLabelWrap.className = 'ctrl-label-wrap';
    const twoStageLabel = document.createElement('span');
    twoStageLabel.className = 'ctrl-label';
    twoStageLabel.textContent = '2段階探索';
    twoStageLabelWrap.appendChild(twoStageLabel);
    const twoStageBtn = document.createElement('button');
    twoStageBtn.type = 'button';
    twoStageBtn.className = 'btn btn-ghost btn-compact btn-hidden';
    twoStageRow.appendChild(twoStageLabelWrap);
    twoStageRow.appendChild(twoStageBtn);

    ctrlBox.appendChild(appModeRow);
    ctrlBox.appendChild(autoRunRow);
    ctrlBox.appendChild(twoStageRow);
    ctrlBox.appendChild(autoTabRow);

    const btns = document.createElement('div');
    btns.className = 'btns';
    const subBtnsRow = document.createElement('div');
    subBtnsRow.className = 'btns-row btn-hidden';
    const splitBtn = document.createElement('button');
    splitBtn.type = 'button';
    splitBtn.className = 'btn btn-split btn-hidden';
    splitBtn.textContent = '自動整理';
    subBtnsRow.appendChild(splitBtn);

const organizeModalOverlay = document.createElement('div');
    organizeModalOverlay.className = 'org-modal-overlay btn-hidden';
    organizeModalOverlay.setAttribute('role', 'dialog');
    organizeModalOverlay.setAttribute('aria-modal', 'true');
    organizeModalOverlay.setAttribute('aria-label', '自動整理オプション');

    const organizeModal = document.createElement('div');
    organizeModal.className = 'org-modal';

    const organizeModalHead = document.createElement('div');
    organizeModalHead.className = 'org-modal-head';
    const organizeModalTitleWrap = document.createElement('div');
    organizeModalTitleWrap.className = 'org-modal-title-wrap';
    const organizeModalTitle = document.createElement('div');
    organizeModalTitle.className = 'org-modal-title';
    organizeModalTitle.textContent = '自動整理の設定';
    const organizeModalStepBadge = document.createElement('div');
    organizeModalStepBadge.className = 'org-modal-step-badge';
    organizeModalStepBadge.textContent = 'ステップ 1 / 2 · オプション選択';
    organizeModalTitleWrap.appendChild(organizeModalTitle);
    organizeModalTitleWrap.appendChild(organizeModalStepBadge);
    const organizeModalCloseBtn = document.createElement('button');
    organizeModalCloseBtn.type = 'button';
    organizeModalCloseBtn.className = 'org-menu-close';
    organizeModalCloseBtn.textContent = '×';
    organizeModalCloseBtn.title = '閉じる';
    organizeModalCloseBtn.setAttribute('aria-label', '閉じる');
    organizeModalHead.appendChild(organizeModalTitleWrap);
    organizeModalHead.appendChild(organizeModalCloseBtn);

    const organizeModalBody = document.createElement('div');
    organizeModalBody.className = 'org-modal-body';

    // ステップ1: オプション選択
    const organizeStep1Box = document.createElement('div');
    organizeStep1Box.className = 'org-opt-list';
    const organizeStep1Desc = document.createElement('div');
    organizeStep1Desc.className = 'org-modal-desc';
    organizeStep1Desc.textContent = 'AIに許可する整理操作を選択してください（1つ以上必須）。';

    function createOrganizeOptionRow(titleText, subText, defaultChecked) {
      const card = document.createElement('label');
      card.className = 'org-opt-card';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'org-check';
      cb.checked = Boolean(defaultChecked);
      const textWrap = document.createElement('div');
      textWrap.className = 'org-opt-text';
      const title = document.createElement('span');
      title.className = 'org-opt-title';
      title.textContent = titleText;
      const sub = document.createElement('span');
      sub.className = 'org-opt-sub';
      sub.textContent = subText;
      textWrap.appendChild(title);
      textWrap.appendChild(sub);
      card.appendChild(cb);
      card.appendChild(textWrap);
      return { card, checkbox: cb };
    }

    const optSplit = createOrganizeOptionRow('コード分割', '肥大化したモジュールや関数を責務ごとに分割します', true);
    const optRename = createOrganizeOptionRow('ファイル名変更', '責務に合わせてファイル名を分かりやすく変更します', false);
    const optMove = createOrganizeOptionRow('階層変更', 'ディレクトリ構成を責務別の階層へ整理します', false);
    const organizeOptWarnEl = document.createElement('div');
    organizeOptWarnEl.className = 'org-warn btn-hidden';
    organizeOptWarnEl.textContent = '1つ以上のオプションを選択してください';

    organizeStep1Box.appendChild(organizeStep1Desc);
    organizeStep1Box.appendChild(optSplit.card);
    organizeStep1Box.appendChild(optRename.card);
    organizeStep1Box.appendChild(optMove.card);
    organizeStep1Box.appendChild(organizeOptWarnEl);

    // ステップ2: 対象ファイル選択
    const organizeStep2Box = document.createElement('div');
    organizeStep2Box.className = 'org-opt-list btn-hidden';
    const organizeStep2Desc = document.createElement('div');
    organizeStep2Desc.className = 'org-modal-desc';
    organizeStep2Desc.textContent = '整理を実行する対象ファイルを選択してください（選択したファイルずつ順次実行します）。';
    const organizeSelectedOptsWrap = document.createElement('div');
    organizeSelectedOptsWrap.className = 'org-selected-opts';

    const orgFilesHead = document.createElement('div');
    orgFilesHead.className = 'org-sec-head';
    const orgFilesTitleWrap = document.createElement('div');
    orgFilesTitleWrap.className = 'org-sec-title-wrap';
    const orgFilesTitle = document.createElement('span');
    orgFilesTitle.className = 'org-sec-title';
    orgFilesTitle.textContent = '対象ファイル一覧';
    const orgFilesCountBadge = document.createElement('span');
    orgFilesCountBadge.className = 'org-count-badge btn-hidden';
    orgFilesTitleWrap.appendChild(orgFilesTitle);
    orgFilesTitleWrap.appendChild(orgFilesCountBadge);
    const orgFilesRefreshBtn = document.createElement('button');
    orgFilesRefreshBtn.type = 'button';
    orgFilesRefreshBtn.className = 'org-refresh-btn';
    orgFilesRefreshBtn.textContent = '↻';
    orgFilesRefreshBtn.title = '対象ファイル一覧を再取得';
    orgFilesHead.appendChild(orgFilesTitleWrap);
    orgFilesHead.appendChild(orgFilesRefreshBtn);

    const orgFilesBulkRow = document.createElement('div');
    orgFilesBulkRow.className = 'org-bulk-row';
    const orgFilesSelectAllBtn = document.createElement('button');
    orgFilesSelectAllBtn.type = 'button';
    orgFilesSelectAllBtn.className = 'org-bulk-btn';
    orgFilesSelectAllBtn.textContent = '全てチェック';
    const orgFilesClearAllBtn = document.createElement('button');
    orgFilesClearAllBtn.type = 'button';
    orgFilesClearAllBtn.className = 'org-bulk-btn';
    orgFilesClearAllBtn.textContent = '全て解除';
    orgFilesBulkRow.appendChild(orgFilesSelectAllBtn);
    orgFilesBulkRow.appendChild(orgFilesClearAllBtn);

    const orgFilesList = document.createElement('div');
    orgFilesList.className = 'org-cand-list';
    const orgFilesWarnEl = document.createElement('div');
    orgFilesWarnEl.className = 'org-warn btn-hidden';
    orgFilesWarnEl.textContent = '実行対象ファイルを1件以上選択してください';

    organizeStep2Box.appendChild(organizeStep2Desc);
    organizeStep2Box.appendChild(organizeSelectedOptsWrap);
    organizeStep2Box.appendChild(orgFilesHead);
    organizeStep2Box.appendChild(orgFilesBulkRow);
    organizeStep2Box.appendChild(orgFilesList);
    organizeStep2Box.appendChild(orgFilesWarnEl);

    organizeModalBody.appendChild(organizeStep1Box);
    organizeModalBody.appendChild(organizeStep2Box);

    const organizeModalFoot = document.createElement('div');
    organizeModalFoot.className = 'org-modal-foot';
    const organizeCancelBtn = document.createElement('button');
    organizeCancelBtn.type = 'button';
    organizeCancelBtn.className = 'btn btn-ghost';
    organizeCancelBtn.textContent = 'キャンセル';
    const organizeBackBtn = document.createElement('button');
    organizeBackBtn.type = 'button';
    organizeBackBtn.className = 'btn btn-ghost btn-hidden';
    organizeBackBtn.textContent = '戻る';
    const organizeConfirmOptsBtn = document.createElement('button');
    organizeConfirmOptsBtn.type = 'button';
    organizeConfirmOptsBtn.className = 'btn btn-split';
    organizeConfirmOptsBtn.textContent = '決定';
    const organizeStartBtn = document.createElement('button');
    organizeStartBtn.type = 'button';
    organizeStartBtn.className = 'btn btn-organize btn-hidden';
    organizeStartBtn.textContent = '自動整理を開始';

    organizeModalFoot.appendChild(organizeCancelBtn);
    organizeModalFoot.appendChild(organizeBackBtn);
    organizeModalFoot.appendChild(organizeConfirmOptsBtn);
    organizeModalFoot.appendChild(organizeStartBtn);

    organizeModal.appendChild(organizeModalHead);
    organizeModal.appendChild(organizeModalBody);
    organizeModal.appendChild(organizeModalFoot);
    organizeModalOverlay.appendChild(organizeModal);
function isOrganizeMenuDisabled() {
      return Boolean(actionPending || splitPending || configInferPending || reverifyPending);
    }

    let lastCandidateProjectRoot = '';

    function createOrganizeFilesBucket() {
      return {
        loaded: false,
        loading: false,
        error: '',
        items: [],
        selectedSet: new Set(),
        knownSet: new Set(),
        reqSeq: 0,
        inputs: [],
      };
    }
    let organizeModalStep = 1;
    let organizeFilesBucket = createOrganizeFilesBucket();


    function getOrganizeOptions() {
      return {
        allow_split: Boolean(optSplit.checkbox.checked),
        allow_rename: Boolean(optRename.checkbox.checked),
        allow_move: Boolean(optMove.checkbox.checked),
      };
    }


    function hasAnyOrganizeOption(opts) {
      const o = opts || getOrganizeOptions();
      return Boolean(o.allow_split || o.allow_rename || o.allow_move);
    }


    function normalizeOrganizeFileItem(raw) {
      if (typeof raw === 'string') {
        const p = raw.trim();
        return p ? { rel_path: p, lines: 0, chars: 0 } : null;
      }
      if (!raw || typeof raw !== 'object') return null;
      const p = String(raw.rel_path || raw.path || raw.file || '').trim();
      if (!p) return null;
      return {
        rel_path: p,
        lines: Number(raw.lines || 0),
        chars: Number(raw.chars || 0),
      };
    }


    function formatOrganizeFileMeta(item) {
      const lines = Number(item && item.lines ? item.lines : 0);
      const chars = Number(item && item.chars ? item.chars : 0);
      if (lines <= 0 && chars <= 0) return '';
      const charsText = chars >= 1000 ? ((chars / 1000).toFixed(1) + 'k字') : (chars + '字');
      return lines + '行 · ' + charsText;
    }


    function resetOrganizeFilesBucket() {
      organizeFilesBucket = createOrganizeFilesBucket();
      rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
    }


    function cancelInFlightOrganizeFilesRequest() {
      if (organizeFilesBucket.loading) {
        organizeFilesBucket.reqSeq += 1;
        organizeFilesBucket.loading = false;
      }
    }


    function getSelectedOrganizeFiles() {
      const result = [];
      for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
        const key = organizeFilesBucket.items[i].rel_path;
        if (key && organizeFilesBucket.selectedSet.has(key)) {
          result.push(key);
        }
      }
      return result;
    }


    function syncOrganizeFileSelection(rawItems) {
      const list = [];
      const src = Array.isArray(rawItems) ? rawItems : [];
      for (let i = 0; i < src.length; i += 1) {
        const item = normalizeOrganizeFileItem(src[i]);
        if (item) list.push(item);
      }
      const nextKnown = new Set();
      const nextSelected = new Set();
      const isInitial = !organizeFilesBucket.loaded && organizeFilesBucket.knownSet.size === 0;
      for (let i = 0; i < list.length; i += 1) {
        const key = list[i].rel_path;
        nextKnown.add(key);
        // 初回取得時は既定で全選択とし、再取得時は既存チェック状態を保持
        if (isInitial || !organizeFilesBucket.knownSet.has(key) || organizeFilesBucket.selectedSet.has(key)) {
          nextSelected.add(key);
        }
      }
      organizeFilesBucket.items = list;
      organizeFilesBucket.knownSet = nextKnown;
      organizeFilesBucket.selectedSet = nextSelected;
      organizeFilesBucket.loaded = true;
      organizeFilesBucket.loading = false;
      organizeFilesBucket.error = '';
    }


    function renderSelectedOptionChips() {
      organizeSelectedOptsWrap.replaceChildren();
      const opts = getOrganizeOptions();
      const labels = [];
      if (opts.allow_split) labels.push('コード分割');
      if (opts.allow_rename) labels.push('ファイル名変更');
      if (opts.allow_move) labels.push('階層変更');
      for (let i = 0; i < labels.length; i += 1) {
        const chip = document.createElement('span');
        chip.className = 'org-opt-chip';
        chip.textContent = labels[i];
        organizeSelectedOptsWrap.appendChild(chip);
      }
    }


    function syncOrganizeModalControls(menuDisabled) {
      const disabledBase = Boolean(menuDisabled);
      const opts = getOrganizeOptions();
      const anyOpt = hasAnyOrganizeOption(opts);

      if (organizeModalStep === 1) {
        organizeModalStepBadge.textContent = 'ステップ 1 / 2 · オプション選択';
        organizeStep1Box.className = 'org-opt-list';
        organizeStep2Box.className = 'org-opt-list btn-hidden';
        organizeCancelBtn.className = 'btn btn-ghost';
        organizeBackBtn.className = 'btn btn-ghost btn-hidden';
        organizeConfirmOptsBtn.className = 'btn btn-split';
        organizeStartBtn.className = 'btn btn-organize btn-hidden';

        optSplit.checkbox.disabled = disabledBase;
        optRename.checkbox.disabled = disabledBase;
        optMove.checkbox.disabled = disabledBase;
        organizeOptWarnEl.className = anyOpt ? 'org-warn btn-hidden' : 'org-warn';
        organizeConfirmOptsBtn.disabled = disabledBase || !anyOpt;
        organizeCancelBtn.disabled = disabledBase;
        return;
      }

      organizeModalStepBadge.textContent = 'ステップ 2 / 2 · 対象ファイル選択';
      organizeStep1Box.className = 'org-opt-list btn-hidden';
      organizeStep2Box.className = 'org-opt-list';
      organizeCancelBtn.className = 'btn btn-ghost btn-hidden';
      organizeBackBtn.className = 'btn btn-ghost';
      organizeConfirmOptsBtn.className = 'btn btn-split btn-hidden';
      organizeStartBtn.className = 'btn btn-organize';
      renderSelectedOptionChips();

      const total = organizeFilesBucket.items.length;
      let selectedCount = 0;
      for (let i = 0; i < total; i += 1) {
        if (organizeFilesBucket.selectedSet.has(organizeFilesBucket.items[i].rel_path)) {
          selectedCount += 1;
        }
      }
      for (let i = 0; i < organizeFilesBucket.inputs.length; i += 1) {
        const entry = organizeFilesBucket.inputs[i];
        entry.input.checked = organizeFilesBucket.selectedSet.has(entry.key);
        entry.input.disabled = disabledBase || organizeFilesBucket.loading;
      }
      orgFilesRefreshBtn.disabled = disabledBase || organizeFilesBucket.loading;
      if (organizeFilesBucket.loaded) {
        orgFilesCountBadge.textContent = selectedCount + '/' + total + '件';
        orgFilesCountBadge.className = 'org-count-badge';
      } else {
        orgFilesCountBadge.className = 'org-count-badge btn-hidden';
      }
      orgFilesSelectAllBtn.disabled = disabledBase || organizeFilesBucket.loading || total === 0 || selectedCount === total;
      orgFilesClearAllBtn.disabled = disabledBase || organizeFilesBucket.loading || total === 0 || selectedCount === 0;
      const showZeroWarn = Boolean(organizeFilesBucket.loaded && total > 0 && selectedCount === 0);
      orgFilesWarnEl.className = showZeroWarn ? 'org-warn' : 'org-warn btn-hidden';
      organizeBackBtn.disabled = disabledBase;
      const blockedByFiles = organizeFilesBucket.loading || !organizeFilesBucket.loaded || total === 0 || selectedCount === 0;
      organizeStartBtn.disabled = disabledBase || !anyOpt || blockedByFiles;
    }


    function rebuildOrganizeFileListDom(menuDisabled) {
      organizeFilesBucket.inputs = [];
      orgFilesList.replaceChildren();
      if (organizeFilesBucket.loading && organizeFilesBucket.items.length === 0) {
        const msg = document.createElement('div');
        msg.className = 'org-cand-empty';
        msg.textContent = '対象ファイル一覧を取得中...';
        orgFilesList.appendChild(msg);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      if (organizeFilesBucket.error) {
        const errEl = document.createElement('div');
        errEl.className = 'org-cand-err';
        errEl.textContent = organizeFilesBucket.error;
        orgFilesList.appendChild(errEl);
        if (organizeFilesBucket.items.length === 0) {
          syncOrganizeModalControls(menuDisabled);
          return;
        }
      }
      if (!organizeFilesBucket.loaded) {
        const hint = document.createElement('div');
        hint.className = 'org-cand-empty';
        hint.textContent = '↻ で対象ファイル一覧を取得します';
        orgFilesList.appendChild(hint);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      if (organizeFilesBucket.items.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'org-cand-empty';
        emptyEl.textContent = '対象ファイルが見つかりませんでした';
        orgFilesList.appendChild(emptyEl);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
        const item = organizeFilesBucket.items[i];
        const key = item.rel_path;
        const row = document.createElement('label');
        row.className = 'org-cand-item';
        const metaText = formatOrganizeFileMeta(item);
        row.title = metaText ? (key + ' (' + metaText + ')') : key;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'org-check';
        cb.checked = organizeFilesBucket.selectedSet.has(key);
        cb.addEventListener('click', (ev) => ev.stopPropagation());
        cb.addEventListener('change', (ev) => {
          ev.stopPropagation();
          if (cb.checked) {
            organizeFilesBucket.selectedSet.add(key);
          } else {
            organizeFilesBucket.selectedSet.delete(key);
          }
          syncOrganizeModalControls(isOrganizeMenuDisabled());
        });
        const textWrap = document.createElement('div');
        textWrap.className = 'org-cand-text';
        const pathEl = document.createElement('span');
        pathEl.className = 'org-cand-path';
        pathEl.textContent = key;
        textWrap.appendChild(pathEl);
        if (metaText) {
          const metaEl = document.createElement('span');
          metaEl.className = 'org-cand-meta';
          metaEl.textContent = metaText;
          textWrap.appendChild(metaEl);
        }
        row.appendChild(cb);
        row.appendChild(textWrap);
        orgFilesList.appendChild(row);
        organizeFilesBucket.inputs.push({ key, input: cb });
      }
      syncOrganizeModalControls(menuDisabled);
    }


    function requestOrganizeFilesFromBridge(organizeOptions, done) {
      if (typeof actions.onGetOrganizeFiles === 'function') {
        if (actions.onGetOrganizeFiles.length <= 1) {
          actions.onGetOrganizeFiles(done);
        } else {
          actions.onGetOrganizeFiles(organizeOptions, done);
        }
        return;
      }
      if (typeof bindingTransport !== 'undefined' && bindingTransport && typeof bindingTransport.getOrganizeFiles === 'function') {
        bindingTransport.getOrganizeFiles({ organize_options: organizeOptions }, done);
        return;
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        try {
          chrome.runtime.sendMessage(
            { type: 'AISKEL_GET_ORGANIZE_FILES', organize_options: organizeOptions },
            (resp) => {
              const lastErr = chrome.runtime && chrome.runtime.lastError ? chrome.runtime.lastError.message : '';
              if (lastErr) {
                done({ reachable: false, connected: false, data: {}, error: lastErr });
                return;
              }
              done(resp || { reachable: false, connected: false, data: {}, error: 'ファイル一覧の取得に失敗しました' });
            }
          );
          return;
        } catch (err) {
          done({ reachable: false, connected: false, data: {}, error: err && err.message ? String(err.message) : 'ファイル一覧の取得に失敗しました' });
          return;
        }
      }
      done({ reachable: false, connected: false, data: {}, error: 'ファイル一覧取得APIが利用できません' });
    }


    function fetchOrganizeFiles(options) {
      if (organizeFilesBucket.loading && !(options && options.force)) return;
      const reqSeq = ++organizeFilesBucket.reqSeq;
      const projectSnapshot = currentState ? String(currentState.projectRoot || '') : '';
      organizeFilesBucket.loading = true;
      organizeFilesBucket.error = '';
      rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
      requestOrganizeFilesFromBridge(getOrganizeOptions(), (res) => {
        if (reqSeq !== organizeFilesBucket.reqSeq) return;
        const activeRoot = currentState ? String(currentState.projectRoot || '') : '';
        if (projectSnapshot && activeRoot && projectSnapshot !== activeRoot) return;
        organizeFilesBucket.loading = false;
        const data = (res && res.data && typeof res.data === 'object') ? res.data : (res || {});
        const unreachable = Boolean(res && res.reachable === false);
        const disconnected = Boolean(res && res.connected === false);
        const isOk = !unreachable && !disconnected && (data.ok !== undefined ? Boolean(data.ok) : Array.isArray(data.files));
        if (!isOk) {
          organizeFilesBucket.error = String((data && data.message) || (res && res.error) || '対象ファイル一覧の取得に失敗しました');
          rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
          return;
        }
        syncOrganizeFileSelection(data.files);
        rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
      });
    }


    function setAllOrganizeFilesChecked(checked) {
      const menuDisabled = isOrganizeMenuDisabled();
      if (menuDisabled || organizeFilesBucket.loading || organizeFilesBucket.items.length === 0) return;
      if (checked) {
        for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
          const key = organizeFilesBucket.items[i].rel_path;
          if (key) organizeFilesBucket.selectedSet.add(key);
        }
      } else {
        organizeFilesBucket.selectedSet.clear();
      }
      syncOrganizeModalControls(menuDisabled);
    }


    function closeOrganizeModal() {
      cancelInFlightOrganizeFilesRequest();
      organizeMenuOpen = false;
      organizeModalStep = 1;
      if (currentState) render(currentState);
    }

    const configInferBtn = document.createElement('button');
    configInferBtn.type = 'button';
    configInferBtn.className = 'btn btn-config btn-full btn-hidden';
    configInferBtn.textContent = '設定推論 (config.json)';

    const reverifyBtn = document.createElement('button');
    reverifyBtn.type = 'button';
    reverifyBtn.className = 'btn btn-reverify btn-full btn-hidden';
    reverifyBtn.textContent = '応答を再検証';
    reverifyBtn.title = '最新のAI応答を再スキャンしてパッチ適用・コマンド実行・引き継ぎを再試行します';

    const primaryBtn = document.createElement('button');
    primaryBtn.type = 'button';
    primaryBtn.className = 'btn btn-primary btn-full';
    btns.appendChild(subBtnsRow);
    btns.appendChild(reverifyBtn);
    btns.appendChild(configInferBtn);
    btns.appendChild(primaryBtn);

    const cmdBox = document.createElement('div');
    cmdBox.className = 'cmd-box btn-hidden';
    const cmdCwdEl = document.createElement('div');
    cmdCwdEl.className = 'cmd-cwd';
    const cmdRow = document.createElement('div');
    cmdRow.className = 'cmd-row';
    const cmdInput = document.createElement('input');
    cmdInput.type = 'text';
    cmdInput.className = 'cmd-input';
    cmdInput.placeholder = '任意コマンド実行 (例: git status)';
    cmdInput.setAttribute('aria-label', '実行コマンド');
    const cmdRunBtn = document.createElement('button');
    cmdRunBtn.type = 'button';
    cmdRunBtn.className = 'btn btn-ghost cmd-run-btn';
    cmdRunBtn.textContent = '実行';
    cmdRow.appendChild(cmdInput);
    cmdRow.appendChild(cmdRunBtn);
    const cmdResultBox = document.createElement('div');
    cmdResultBox.className = 'cmd-result btn-hidden';
    const cmdResultHead = document.createElement('div');
    cmdResultHead.className = 'cmd-result-head';
    const cmdStatusEl = document.createElement('span');
    const cmdCloseBtn = document.createElement('button');
    cmdCloseBtn.type = 'button';
    cmdCloseBtn.className = 'cmd-close-btn';
    cmdCloseBtn.textContent = '×';
    cmdCloseBtn.title = '結果を閉じる';
    cmdResultHead.appendChild(cmdStatusEl);
    cmdResultHead.appendChild(cmdCloseBtn);
    const cmdOutputEl = document.createElement('pre');
    cmdOutputEl.className = 'cmd-output';
    cmdResultBox.appendChild(cmdResultHead);
    cmdResultBox.appendChild(cmdOutputEl);
    cmdBox.appendChild(cmdCwdEl);
    cmdBox.appendChild(cmdRow);
    cmdBox.appendChild(cmdResultBox);

    panel.appendChild(panelHead);
    panel.appendChild(execBox);
    panel.appendChild(meta);
    panel.appendChild(ctrlBox);
    panel.appendChild(cmdBox);
    panel.appendChild(btns);

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'pill';
    const pillDot = document.createElement('span');
    pillDot.className = 'dot';
    const pillLabel = document.createElement('span');
    pillLabel.className = 'pill-label';
    pill.appendChild(pillDot);
    pill.appendChild(pillLabel);

    shadow.appendChild(panel);
    shadow.appendChild(pill);
    shadow.appendChild(organizeModalOverlay);

    const REMOUNT_WINDOW_MS = 2000;
    const MAX_REMOUNTS_IN_WINDOW = 5;
    const REMOUNT_COOLDOWN_MS = 10000;
    let remountWindowStart = 0;
    let remountCount = 0;
    let remountBlockedUntil = 0;

    function ensureMounted(options) {
      const targetParent = document.body || document.documentElement;
      if (!targetParent || targetParent === host) return false;
      if (host.parentElement === targetParent) return true;
      const force = Boolean(options && options.force);
      const now = Date.now();
      if (!force) {
        if (now < remountBlockedUntil) return false;
        if (now - remountWindowStart > REMOUNT_WINDOW_MS) {
          remountWindowStart = now;
          remountCount = 0;
        }
        remountCount += 1;
        // SPA側の強制除去とMutationObserver再マウントが無限ループ化するのを防止
        if (remountCount > MAX_REMOUNTS_IN_WINDOW) {
          remountBlockedUntil = now + REMOUNT_COOLDOWN_MS;
          return false;
        }
      }
      targetParent.appendChild(host);
      return true;
    }

    function setMinimized(next) {
      minimized = Boolean(next);
      try {
        window.sessionStorage.setItem(MINIMIZED_KEY, minimized ? '1' : '0');
      } catch (_e) {}
      host.setAttribute('data-minimized', minimized ? '1' : '0');
    }

    function formatElapsedSeconds(ms) {
      const totalSec = Math.max(0, Math.floor((typeof ms === 'number' ? ms : 0) / 1000));
      if (totalSec < 60) return totalSec + 's';
      const mins = Math.floor(totalSec / 60);
      const secs = totalSec % 60;
      return mins + 'm ' + (secs < 10 ? '0' + secs : String(secs)) + 's';
    }

    function updateRunningIndicators() {
      const st = currentState;
      const isRunning = Boolean(st && st.connected && st.commandRunning);
      const now = Date.now();
      if (isRunning) {
        const startedAt = typeof st.commandStartedAt === 'number' && st.commandStartedAt > 0 ? st.commandStartedAt : now;
        const elapsedText = formatElapsedSeconds(now - startedAt);
        execElapsedEl.textContent = elapsedText;
        if (st.isCurrentTabBound) {
          const countSuffix = typeof st.commandCount === 'number' && st.commandCount > 1
            ? (' (+' + (st.commandCount - 1) + ')')
            : '';
          const shortLabel = String(st.commandLabel || '実行中') + countSuffix;
          pillLabel.textContent = shortLabel + ' (' + elapsedText + ')';
        }
      }
      if (cmdPending && cmdPendingStartedAt > 0) {
        cmdRunBtn.textContent = '実行中 ' + formatElapsedSeconds(now - cmdPendingStartedAt);
      }
    }

    function syncExecTimer() {
      const needTimer = Boolean((currentState && currentState.connected && currentState.commandRunning) || cmdPending);
      if (needTimer) {
        updateRunningIndicators();
        if (execTimer === null) {
          execTimer = window.setInterval(updateRunningIndicators, 500);
        }
      } else if (execTimer !== null) {
        window.clearInterval(execTimer);
        execTimer = null;
      }
    }

    function resolveDiscoveryTaskUiState(state) {
      const st = state && typeof state === 'object' ? state : {};
      const dt = st.discoveryTasks && typeof st.discoveryTasks === 'object'
        ? st.discoveryTasks
        : (st.discovery_tasks && typeof st.discovery_tasks === 'object' ? st.discovery_tasks : null);
      const totalRaw = (typeof st.discoveryTaskTotal === 'number' && st.discoveryTaskTotal > 0)
        ? st.discoveryTaskTotal
        : (dt && typeof dt.total_tasks === 'number'
          ? dt.total_tasks
          : (dt && typeof dt.total === 'number'
            ? dt.total
            : (dt && typeof dt.total_count === 'number'
              ? dt.total_count
              : (dt && Array.isArray(dt.tasks) ? dt.tasks.length : (typeof st.discoveryTaskTotal === 'number' ? st.discoveryTaskTotal : 0)))));
      const total = Number.isFinite(totalRaw) && totalRaw > 0 ? Math.floor(totalRaw) : 0;
      const indexRaw = (typeof st.discoveryTaskIndex === 'number' && st.discoveryTaskIndex > 0)
        ? st.discoveryTaskIndex
        : (total > 0 && dt && typeof dt.task_index === 'number' && Number.isFinite(dt.task_index) && dt.task_index >= 0
          ? Math.min(total, Math.floor(dt.task_index) + 1)
          : (total > 0 && dt && typeof dt.current_index === 'number' && Number.isFinite(dt.current_index) && dt.current_index >= 0
            ? Math.min(total, Math.floor(dt.current_index) + 1)
            : (dt && typeof dt.index === 'number'
              ? dt.index
              : (dt && typeof dt.currentIndex === 'number' ? dt.currentIndex : 0))));
      const index = Number.isFinite(indexRaw) && indexRaw > 0 ? Math.floor(indexRaw) : 0;
      const title = String(
        st.discoveryTaskTitle
        || (dt && (dt.current_title || dt.title || dt.currentTitle))
        || ''
      ).trim();
      const remainingRaw = dt && typeof dt.remaining === 'number'
        ? dt.remaining
        : (dt && typeof dt.remaining_count === 'number'
          ? dt.remaining_count
          : (dt && typeof dt.pending_count === 'number'
            ? dt.pending_count
            : (dt && Array.isArray(dt.remaining_tasks) ? dt.remaining_tasks.length : 0)));
      const remaining = Number.isFinite(remainingRaw) && remainingRaw > 0 ? Math.floor(remainingRaw) : 0;
      const statusText = String(
        st.discoveryTaskStatus
        || (dt && (dt.queue_status || dt.status || dt.state || dt.phase))
        || ''
      ).trim().toLowerCase();
      const stopReason = String(
        st.discoveryTaskStopReason
        || (dt && (dt.stop_reason || dt.stopReason))
        || ''
      ).trim();
      const hasResumable = Boolean(
        st.discoveryTaskHasResumable
        || (dt && (dt.has_resumable_tasks || dt.has_resumable || dt.hasResumable))
      );
      const canResume = Boolean(
        st.discoveryTaskCanResume
        || st.discoveryTaskCanForceResume
        || hasResumable
        || (dt && (dt.can_resume || dt.canResume || dt.can_force_resume || dt.canForceResume))
        || remaining > 0
      );
      const isExplicitlyCompleted = statusText === 'completed' && !canResume && remaining <= 0;
      const stopped = !isExplicitlyCompleted && Boolean(
        st.discoveryTaskStopped
        || (dt && (dt.stopped || dt.is_stopped || dt.paused))
        || statusText === 'stopped'
        || statusText === 'paused'
        || statusText === 'error'
        || statusText === 'failed'
        || statusText === 'stalled'
        || stopReason
        || (st.recoveryStopped && total > 0)
      );
      const rawActive = Boolean(
        st.discoveryTaskActive
        || (dt && (dt.execution_active || dt.active || dt.is_active || dt.running))
      );
      const active = rawActive && !stopped && !isExplicitlyCompleted;
      const continuable = !isExplicitlyCompleted && (
        (active && total > 1)
        || (stopped && total > 0)
        || (canResume && (total !== 1 || stopped))
      );
      return {
        active,
        total,
        index,
        title,
        remaining,
        stopped,
        canResume,
        continuable,
      };
    }

    function render(state) {
      ensureMounted();
      currentState = state;
      const activeProjectRoot = state.connected ? String(state.projectRoot || '') : '';
      // 一時的な切断でチェック状態を失わないよう別プロジェクト接続時のみリセット
      if (activeProjectRoot && activeProjectRoot !== lastCandidateProjectRoot) {
        if (lastCandidateProjectRoot) {
          cancelInFlightOrganizeFilesRequest();
          organizeMenuOpen = false;
          organizeModalStep = 1;
        }
        lastCandidateProjectRoot = activeProjectRoot;
        resetOrganizeFilesBucket();
      }
      let dotVariant = '';
      let showSub = false;
      let showSplitBox = false;
      const isOrganizeMode = state.autoOrganizeMode === 'organize';
      const isConfigInferActive = Boolean(state.configInferActive);
      const splitIdxNum = (typeof state.autoSplitCurrentIndex === 'number' ? state.autoSplitCurrentIndex : 0) + 1;
      const splitTotNum = typeof state.autoSplitTotalCount === 'number' ? state.autoSplitTotalCount : 0;
      const curDirFiles = typeof state.autoOrganizeCurrentFileCount === 'number' ? state.autoOrganizeCurrentFileCount : 0;
      const totalOrgFiles = typeof state.autoOrganizeTotalFileCount === 'number' ? state.autoOrganizeTotalFileCount : 0;
      const taskInfo = resolveDiscoveryTaskUiState(state);
      primaryBtn.disabled = actionPending;
      if (state.connected && state.projectName) {
        projectBadge.textContent = state.projectName;
        projectBadge.title = state.projectRoot || state.projectName;
        projectBadge.className = 'project-badge';
      } else {
        projectBadge.textContent = '';
        projectBadge.title = '';
        projectBadge.className = 'project-badge btn-hidden';
      }
      if (typeof actions.onOpenSettings === 'function') {
        settingsBtn.className = 'btn btn-settings';
      } else {
        settingsBtn.className = 'btn btn-settings btn-hidden';
      }
      if (!state.connected) {
        if (state.reachable) {
          dotVariant = 'dot-error';
          titleEl.textContent = '接続エラー (HTTP ' + (state.status || '?') + ')';
          subEl.textContent = state.errorMessage || '拡張機能の更新や認証設定を確認してください';
          showSub = true;
          primaryBtn.textContent = '再確認';
          primaryBtn.className = 'btn btn-ghost btn-full';
          pillLabel.textContent = 'aiskel: エラー';
        } else {
          dotVariant = '';
          titleEl.textContent = 'ブリッジ未接続';
          subEl.textContent = 'aiskel s または aiskel listen 待機中';
          showSub = true;
          primaryBtn.textContent = '再確認';
          primaryBtn.className = 'btn btn-ghost btn-full';
          pillLabel.textContent = 'aiskel: 未接続';
        }
      } else if (state.isCurrentTabBound) {
        dotVariant = 'dot-bound';
        titleEl.textContent = '紐づけ中';
        if (isConfigInferActive) {
          splitHead.textContent = '設定推論中';
          splitFile.textContent = state.configInferTargetFile || 'ai_meta/config.json';
          splitFile.title = state.configInferTargetFile || 'ai_meta/config.json';
          showSplitBox = true;
        } else if (state.autoSplitActive && splitTotNum > 0) {
          if (isOrganizeMode) {
            const batchNum = typeof state.autoOrganizeBatchIndex === 'number' && state.autoOrganizeBatchIndex > 0
              ? state.autoOrganizeBatchIndex
              : 1;
            const fileCountText = totalOrgFiles > 0
              ? (' · 対象 ' + curDirFiles + '/' + totalOrgFiles + 'ファイル')
              : (' · ' + curDirFiles + 'ファイル');
            const renameBadge = state.autoOrganizeAllowRename ? ' [リネーム許可]' : ' [リネーム禁止]';
            splitHead.textContent = '階層整理中 (' + splitIdxNum + '/' + splitTotNum + ' · ステップ' + batchNum + ')' + fileCountText;
            splitFile.textContent = (state.autoSplitCurrentFile || '') + renameBadge;
            splitFile.title = (state.autoSplitCurrentFile || '') + renameBadge;
          } else {
            splitHead.textContent = '自動分割中 (' + splitIdxNum + '/' + splitTotNum + ')';
            splitFile.textContent = state.autoSplitCurrentFile || '';
            splitFile.title = state.autoSplitCurrentFile || '';
          }
          showSplitBox = true;
        } else if (taskInfo.active && taskInfo.total > 1) {
          splitHead.textContent = '分割タスク実行中 (' + taskInfo.index + '/' + taskInfo.total + ')';
          splitFile.textContent = taskInfo.title;
          splitFile.title = taskInfo.title;
          showSplitBox = true;
        } else if (taskInfo.continuable) {
          const progressSuffix = taskInfo.total > 0
            ? (taskInfo.index > 0 ? (' (' + taskInfo.index + '/' + taskInfo.total + ')') : (' (全' + taskInfo.total + '件)'))
            : '';
          splitHead.textContent = (taskInfo.stopped ? '分割タスク停止中' : '分割タスク継続可能') + progressSuffix;
          splitFile.textContent = taskInfo.title || '「応答を再検証 (タスク継続)」で残タスクを継続できます';
          splitFile.title = splitFile.textContent;
          showSplitBox = true;
        }
        primaryBtn.textContent = '紐づけを解除';
        primaryBtn.className = 'btn btn-ghost btn-full';
        pillLabel.textContent = isConfigInferActive
          ? '設定推論中'
          : (state.autoSplitActive && splitTotNum > 0
            ? ((isOrganizeMode ? '階層整理 ' : '自動分割 ') + splitIdxNum + '/' + splitTotNum)
            : (taskInfo.active && taskInfo.total > 1
              ? ('タスク ' + taskInfo.index + '/' + taskInfo.total)
              : (taskInfo.continuable
                ? (taskInfo.stopped
                  ? (taskInfo.total > 0 && taskInfo.index > 0 ? ('タスク停止 ' + taskInfo.index + '/' + taskInfo.total) : 'タスク停止中')
                  : (taskInfo.total > 0 && taskInfo.index > 0 ? ('タスク継続 ' + taskInfo.index + '/' + taskInfo.total) : 'タスク継続可'))
                : (state.autoRunAllowed && state.autoRunEnabled ? 'VSCode自動送信' : 'VSCode監視中'))));
      } else if (state.bound) {
        dotVariant = 'dot-other';
        titleEl.textContent = '他タブ紐づけ中';
        subEl.textContent = state.boundTabTitle ? '対象: ' + state.boundTabTitle : '別のタブを監視中です';
        showSub = true;
        primaryBtn.textContent = 'このタブに切替';
        primaryBtn.className = 'btn btn-primary btn-full';
        pillLabel.textContent = 'VSCodeと紐づける';
      } else {
        dotVariant = 'dot-unbound';
        titleEl.textContent = '未紐づけ';
        subEl.textContent = '下のボタンでこのタブを監視対象にします';
        showSub = true;
        primaryBtn.textContent = 'VSCodeと紐づける';
        primaryBtn.className = 'btn btn-primary btn-full';
        pillLabel.textContent = 'VSCodeと紐づける';
      }
      subEl.className = showSub ? 'sub' : 'sub btn-hidden';
      splitBox.className = showSplitBox ? 'split-box' : 'split-box btn-hidden';
      meta.className = (showSub || showSplitBox) ? 'meta' : 'meta btn-hidden';

      const showAppMode = Boolean(state.connected && typeof actions.onCycleAppMode === 'function');
      if (showAppMode) {
        const modeId = (typeof state.currentMode === 'string' && state.currentMode.trim())
          ? state.currentMode.trim().toLowerCase()
          : 'coding';
        const fallbackModeLabel = modeId === 'slide' ? 'スライド作成' : (modeId === 'coding' ? 'コーディング' : modeId);
        const modeText = (typeof state.modeLabel === 'string' && state.modeLabel.trim())
          ? state.modeLabel.trim()
          : fallbackModeLabel;
        const supportedCount = Array.isArray(state.supportedModes) && state.supportedModes.length
          ? state.supportedModes.length
          : 2;
        const suffix = modeId.replace(/[^a-z0-9_-]/g, '');
        appModeRow.className = 'ctrl-row';
        appModePill.textContent = modePending ? '切替中...' : modeText;
        appModePill.className = suffix ? ('mode-pill is-' + suffix) : 'mode-pill';
        appModePill.title = '現在の動作モード: ' + modeText + ' (' + modeId + ')';
        const modeDisabled = actionPending || modePending || supportedCount <= 1;
        appModePrevBtn.disabled = modeDisabled;
        appModeNextBtn.disabled = modeDisabled;
      } else {
        appModeRow.className = 'ctrl-row btn-hidden';
      }

      const showAutoRun = Boolean(state.connected && state.isCurrentTabBound);
      if (showAutoRun) {
        autoRunRow.className = 'ctrl-row';
        if (!state.autoRunAllowed) {
          autoRunBtn.disabled = true;
          autoRunBtn.className = 'btn btn-ghost btn-compact';
          autoRunBtn.textContent = '無効';
          autoRunBtn.title = 'CLIオプションにより自動送信は無効化されています';
        } else if (state.autoRunEnabled) {
          autoRunBtn.disabled = actionPending;
          autoRunBtn.className = 'btn btn-auto-on btn-compact';
          autoRunBtn.textContent = 'ON';
          autoRunBtn.title = 'クリックで貼り付け後の自動送信を停止';
        } else {
          autoRunBtn.disabled = actionPending;
          autoRunBtn.className = 'btn btn-ghost btn-compact';
          autoRunBtn.textContent = 'OFF';
          autoRunBtn.title = 'クリックで貼り付け後の自動送信を有効化';
        }
      } else {
        autoRunRow.className = 'ctrl-row btn-hidden';
        autoRunBtn.className = 'btn btn-ghost btn-compact btn-hidden';
      }

      const showAutoTab = Boolean(state.connected && typeof state.patchHandoffMaxTabs === 'number');
      if (showAutoTab) {
        const maxTabsVal = Math.max(0, Math.min(999, Math.floor(state.patchHandoffMaxTabs)));
        autoTabRow.className = 'ctrl-row';
        autoTabCtrl.className = 'auto-tab-ctrl';
        if (typeof state.remainingAutoTabs === 'number') {
          remainBadge.textContent = '残 ' + state.remainingAutoTabs;
          remainBadge.className = 'remain-badge';
        } else {
          remainBadge.className = 'remain-badge btn-hidden';
        }
        // ユーザー入力中のカーソルや値をポーリング再描画で上書きしないためフォーカス中は保持
        if (shadow.activeElement !== autoTabInput) {
          autoTabInput.value = String(maxTabsVal);
        }
        const ctrlDisabled = actionPending || maxTabsPending;
        autoTabInput.disabled = ctrlDisabled;
        autoTabDecBtn.disabled = ctrlDisabled || maxTabsVal <= 0;
        autoTabIncBtn.disabled = ctrlDisabled || maxTabsVal >= 999;
      } else {
        autoTabRow.className = 'ctrl-row btn-hidden';
        autoTabCtrl.className = 'auto-tab-ctrl btn-hidden';
        remainBadge.className = 'remain-badge btn-hidden';
      }
      if (state.connected) {
        const tsMode = state.twoStageMode || 'auto';
        twoStageRow.className = 'ctrl-row';
        twoStageBtn.disabled = actionPending;
        if (tsMode === 'on') {
          twoStageBtn.className = 'btn btn-auto-on btn-compact';
          twoStageBtn.textContent = 'ON';
          twoStageBtn.title = '常に2段階探索インデックスを使用 (クリックでOFFへ切替)';
        } else if (tsMode === 'off') {
          twoStageBtn.className = 'btn btn-ghost btn-compact';
          twoStageBtn.textContent = 'OFF';
          twoStageBtn.title = '常にフル要約を使用 (クリックで自動へ切替)';
        } else {
          twoStageBtn.className = state.twoStageEnabled ? 'btn btn-primary btn-compact' : 'btn btn-ghost btn-compact';
          twoStageBtn.textContent = state.twoStageEnabled ? '自動' : 'OFF';
          twoStageBtn.title = state.twoStageEnabled
            ? ('トークン閾値 (' + (state.twoStageMinTokens || 4000) + ') 以上で2段階探索を自動使用 (クリックで強制ON)')
            : '設定により2段階探索が無効 (クリックで強制ON)';
        }
      } else {
        twoStageRow.className = 'ctrl-row btn-hidden';
        twoStageBtn.className = 'btn btn-ghost btn-compact btn-hidden';
      }
      ctrlBox.className = (showAutoRun || showAutoTab || state.connected) ? 'ctrl-box' : 'ctrl-box btn-hidden';

      const showSplitBtn = Boolean(state.connected && state.isCurrentTabBound);
      if (!showSplitBtn || state.autoSplitActive || isConfigInferActive || !state.autoRunAllowed) {
        cancelInFlightOrganizeFilesRequest();
        organizeMenuOpen = false;
        organizeModalStep = 1;
      }
      if (showSplitBtn) {
        if (state.autoSplitActive) {
          splitBtn.disabled = actionPending || splitPending;
          splitBtn.className = 'btn btn-split-stop';
          const stopBase = isOrganizeMode ? '整理停止' : '分割停止';
          splitBtn.textContent = splitTotNum > 0 ? stopBase + ' (' + splitIdxNum + '/' + splitTotNum + ')' : stopBase;
          splitBtn.title = (isOrganizeMode ? '階層整理' : '自動分割') + 'モードを停止します (対象: ' + (state.autoSplitCurrentFile || '') + ')';
        } else if (!state.autoRunAllowed) {
          splitBtn.disabled = true;
          splitBtn.className = 'btn btn-split';
          splitBtn.textContent = '自動整理';
          splitBtn.title = 'CLIオプションにより自動送信が無効化されているため利用できません';
        } else {
          splitBtn.disabled = actionPending || splitPending || configInferPending || reverifyPending || isConfigInferActive;
          splitBtn.className = 'btn btn-split';
          splitBtn.textContent = splitPending ? '準備中...' : '自動整理';
          splitBtn.title = 'コード分割または階層整理を選択して自動実行します';
        }
      } else {
        splitBtn.className = 'btn btn-split btn-hidden';
      }
      if (showSplitBtn && organizeMenuOpen && !state.autoSplitActive && !isConfigInferActive && state.autoRunAllowed) {
        organizeModalOverlay.className = 'org-modal-overlay';
        const menuDisabled = actionPending || splitPending || configInferPending || reverifyPending;
        syncOrganizeModalControls(menuDisabled);
      } else {
        organizeModalOverlay.className = 'org-modal-overlay btn-hidden';
      }
      subBtnsRow.className = showSplitBtn ? 'btns-row' : 'btns-row btn-hidden';
      if (showSplitBtn && typeof actions.onReverify === 'function') {
        // タスク実行中・停止中・完了後でも手動再検証と残タスク継続を押下可能に保つ
        reverifyBtn.disabled = actionPending || reverifyPending || splitPending || configInferPending;
        reverifyBtn.className = 'btn btn-reverify btn-full';
        if (taskInfo.continuable) {
          reverifyBtn.textContent = reverifyPending ? '再検証・タスク継続中...' : '応答を再検証 (タスク継続)';
          reverifyBtn.title = '最新のAI応答を再検証し、停止・完了後を含む残タスクの継続を実行します';
        } else {
          reverifyBtn.textContent = reverifyPending ? '再検証中...' : '応答を再検証';
          reverifyBtn.title = '最新のAI応答を再スキャンしてパッチ適用・コマンド実行・引き継ぎを再試行します';
        }
      } else {
        reverifyBtn.className = 'btn btn-reverify btn-full btn-hidden';
      }
      if (showSplitBtn) {
        if (isConfigInferActive) {
          const activeTarget = state.configInferTargetFile || 'ai_meta/config.json';
          configInferBtn.disabled = actionPending || configInferPending;
          configInferBtn.className = 'btn btn-split-stop btn-full';
          configInferBtn.textContent = '設定推論を停止';
          configInferBtn.title = activeTarget + ' の設定推論モードを停止します';
        } else if (!state.autoRunAllowed) {
          configInferBtn.disabled = true;
          configInferBtn.className = 'btn btn-config btn-full';
          configInferBtn.textContent = '設定推論 (config.json)';
          configInferBtn.title = 'CLIオプションにより自動送信が無効化されているため利用できません';
        } else {
          configInferBtn.disabled = actionPending || configInferPending || splitPending || reverifyPending || Boolean(state.autoSplitActive);
          configInferBtn.className = 'btn btn-config btn-full';
          configInferBtn.textContent = configInferPending ? '設定推論を準備中...' : '設定推論 (config.json)';
          configInferBtn.title = 'aiskel を実行し、プロンプト・プロジェクト要約・ai_meta/config.json を貼り付けて自動送信します';
        }
      } else {
        configInferBtn.className = 'btn btn-config btn-full btn-hidden';
      }
      if (state.connected && state.isCurrentTabBound && typeof actions.onRunCommand === 'function') {
        const cwdStr = state.commandCwd || state.projectRoot || '';
        cmdBox.className = 'cmd-box';
        cmdCwdEl.textContent = cwdStr ? ('実行パス: ' + cwdStr) : '実行パス: aiskel起動ディレクトリ';
        cmdCwdEl.title = cwdStr;
        cmdInput.disabled = actionPending || cmdPending;
        cmdRunBtn.disabled = actionPending || cmdPending;
        if (!cmdPending) {
          cmdRunBtn.textContent = '実行';
        }
      } else {
        cmdBox.className = 'cmd-box btn-hidden';
      }
      const isCommandRunning = Boolean(state.connected && state.commandRunning);
      if (isCommandRunning) {
        const countSuffix = typeof state.commandCount === 'number' && state.commandCount > 1
          ? (' (+' + (state.commandCount - 1) + ')')
          : '';
        const cmdLabelText = String(state.commandLabel || 'コマンド実行中') + countSuffix;
        const cmdDetailText = String(state.commandDetail || '').trim();
        execBox.className = 'exec-box';
        execTitleEl.textContent = cmdLabelText;
        execTitleEl.title = cmdLabelText;
        if (cmdDetailText) {
          execDetailEl.textContent = cmdDetailText;
          execDetailEl.title = cmdDetailText;
          execDetailEl.className = 'exec-detail';
        } else {
          execDetailEl.textContent = '';
          execDetailEl.title = '';
          execDetailEl.className = 'exec-detail btn-hidden';
        }
        if (state.isCurrentTabBound) {
          dotVariant = 'dot-running';
        }
        pill.className = state.isCurrentTabBound ? 'pill pill-running' : 'pill';
      } else {
        execBox.className = 'exec-box btn-hidden';
        execDetailEl.className = 'exec-detail btn-hidden';
        pill.className = 'pill';
      }
      const dotClass = dotVariant ? 'dot ' + dotVariant : 'dot';
      dot.className = dotClass;
      pillDot.className = dotClass;
      syncExecTimer();
      setMinimized(minimized);
    }
    function submitRunCommand() {
      if (actionPending || cmdPending || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (typeof actions.onRunCommand !== 'function') return;
      const cmd = String(cmdInput.value || '').trim();
      if (!cmd) return;
      cmdPending = true;
      cmdPendingStartedAt = Date.now();
      render(currentState);
      let settled = false;
      const completeCmd = (res) => {
        if (settled) return;
        settled = true;
        cmdPending = false;
        cmdPendingStartedAt = 0;
        const data = (res && res.data) || {};
        cmdResultBox.className = 'cmd-result';
        if (res && res.reachable && res.status >= 200 && res.status < 300 && typeof data.exit_code === 'number') {
          const isOk = data.exit_code === 0;
          cmdStatusEl.className = isOk ? 'cmd-status-ok' : 'cmd-status-err';
          cmdStatusEl.textContent = data.timed_out
            ? 'タイムアウト'
            : (isOk ? '成功 (exit 0)' : '失敗 (exit ' + data.exit_code + ')');
          cmdOutputEl.textContent = data.output ? String(data.output) : (data.message ? String(data.message) : '(出力なし)');
        } else {
          cmdStatusEl.className = 'cmd-status-err';
          cmdStatusEl.textContent = '実行エラー';
          cmdOutputEl.textContent = String((data && data.message) || (res && res.error) || 'コマンド実行に失敗しました');
        }
        if (currentState) render(currentState);
      };
      try {
        actions.onRunCommand(cmd, completeCmd);
      } catch (err) {
        completeCmd({ reachable: false, connected: false, status: 0, data: {}, error: err && err.message ? String(err.message) : 'コマンド実行に失敗しました' });
      }
    }

    function submitAutoTabCount(rawValue, options) {
      if (actionPending || maxTabsPending || !currentState || !currentState.connected) return;
      if (typeof actions.onSetPatchHandoffMaxTabs !== 'function') return;
      const fallbackVal = typeof currentState.patchHandoffMaxTabs === 'number' ? currentState.patchHandoffMaxTabs : 1;
      const trimmed = String(rawValue).trim();
      if (!/^-?\d+$/.test(trimmed)) {
        autoTabInput.value = String(fallbackVal);
        return;
      }
      const parsed = Number.parseInt(trimmed, 10);
      const clamped = Math.max(0, Math.min(999, parsed));
      autoTabInput.value = String(clamped);
      if (options && options.skipIfUnchanged && clamped === fallbackVal) return;
      maxTabsPending = true;
      render(currentState);
      actions.onSetPatchHandoffMaxTabs(clamped, () => {
        maxTabsPending = false;
        if (currentState) render(currentState);
      });
    }

    autoTabDecBtn.addEventListener('click', () => {
      const cur = currentState && typeof currentState.patchHandoffMaxTabs === 'number' ? currentState.patchHandoffMaxTabs : 1;
      submitAutoTabCount(cur - 1);
    });
    autoTabIncBtn.addEventListener('click', () => {
      const cur = currentState && typeof currentState.patchHandoffMaxTabs === 'number' ? currentState.patchHandoffMaxTabs : 1;
      submitAutoTabCount(cur + 1);
    });
    autoTabInput.addEventListener('change', () => {
      submitAutoTabCount(autoTabInput.value, { skipIfUnchanged: true });
    });
    autoTabInput.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        submitAutoTabCount(autoTabInput.value, { skipIfUnchanged: true });
        autoTabInput.blur();
      }
    });
    autoTabInput.addEventListener('input', (ev) => ev.stopPropagation());
    function submitCycleAppMode(step) {
      if (actionPending || modePending || !currentState || !currentState.connected) return;
      if (typeof actions.onCycleAppMode !== 'function') return;
      modePending = true;
      render(currentState);
      actions.onCycleAppMode(step, () => {
        modePending = false;
        if (currentState) render(currentState);
      });
    }

    appModePrevBtn.addEventListener('click', () => submitCycleAppMode(-1));
    appModeNextBtn.addEventListener('click', () => submitCycleAppMode(1));
    autoRunBtn.addEventListener('click', () => {
      if (!currentState || !currentState.isCurrentTabBound || !currentState.autoRunAllowed) return;
      if (typeof actions.onToggleAutoRun === 'function') actions.onToggleAutoRun();
    });
    twoStageBtn.addEventListener('click', () => {
      if (!currentState || !currentState.connected) return;
      if (typeof actions.onCycleTwoStageMode === 'function') actions.onCycleTwoStageMode();
    });
    splitBtn.addEventListener('click', () => {
      if (actionPending || splitPending || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (currentState.autoSplitActive) {
        cancelInFlightOrganizeFilesRequest();
        organizeMenuOpen = false;
        organizeModalStep = 1;
        if (typeof actions.onStopAutoSplit === 'function') actions.onStopAutoSplit();
        return;
      }
      if (!currentState.autoRunAllowed || currentState.configInferActive) return;
      organizeMenuOpen = true;
      organizeModalStep = 1;
      render(currentState);
    });
function handleOrganizeOptionChange(ev) {
      ev.stopPropagation();
      syncOrganizeModalControls(isOrganizeMenuDisabled());
    }
    optSplit.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optRename.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optMove.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optSplit.checkbox.addEventListener('change', handleOrganizeOptionChange);
    optRename.checkbox.addEventListener('change', handleOrganizeOptionChange);
    optMove.checkbox.addEventListener('change', handleOrganizeOptionChange);

    organizeModalCloseBtn.addEventListener('click', () => closeOrganizeModal());
    organizeCancelBtn.addEventListener('click', () => closeOrganizeModal());
    organizeModalOverlay.addEventListener('click', (ev) => {
      if (ev.target === organizeModalOverlay) {
        closeOrganizeModal();
      }
    });
    organizeModal.addEventListener('click', (ev) => ev.stopPropagation());
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && organizeMenuOpen) {
        ev.stopPropagation();
        closeOrganizeModal();
      }
    });

    organizeConfirmOptsBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (!hasAnyOrganizeOption()) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      organizeModalStep = 2;
      syncOrganizeModalControls(isOrganizeMenuDisabled());
      fetchOrganizeFiles({ force: true });
    });

    organizeBackBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled()) return;
      cancelInFlightOrganizeFilesRequest();
      organizeModalStep = 1;
      syncOrganizeModalControls(isOrganizeMenuDisabled());
    });

    orgFilesRefreshBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      fetchOrganizeFiles({ force: true });
    });
    orgFilesSelectAllBtn.addEventListener('click', () => setAllOrganizeFilesChecked(true));
    orgFilesClearAllBtn.addEventListener('click', () => setAllOrganizeFilesChecked(false));

    organizeStartBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (!currentState.autoRunAllowed) return;
      if (organizeFilesBucket.loading || !organizeFilesBucket.loaded) return;
      const organizeOptions = getOrganizeOptions();
      if (!hasAnyOrganizeOption(organizeOptions)) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      const selectedFiles = getSelectedOrganizeFiles();
      if (selectedFiles.length === 0) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      const startFn = typeof actions.onStartAutoOrganize === 'function'
        ? actions.onStartAutoOrganize
        : (typeof startAutoOrganizeMode === 'function' ? startAutoOrganizeMode : null);
      if (typeof startFn !== 'function') return;

      const startPayload = {
        organizeOptions,
        allowSplit: organizeOptions.allow_split,
        allowRename: organizeOptions.allow_rename,
        allowMove: organizeOptions.allow_move,
        selectedFiles,
      };
      cancelInFlightOrganizeFilesRequest();
      organizeMenuOpen = false;
      organizeModalStep = 1;
      splitPending = true;
      render(currentState);
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        splitPending = false;
        if (currentState) render(currentState);
      };
      try {
        startFn(startPayload, done);
      } catch (_err) {
        done();
      }
    });
        reverifyBtn.addEventListener('click', () => {
      if (actionPending || reverifyPending || splitPending || configInferPending || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (typeof actions.onReverify !== 'function') return;
      const taskInfo = resolveDiscoveryTaskUiState(currentState);
      const reverifyOptions = taskInfo.continuable
        ? { continueTasks: true, forceTaskResume: true }
        : null;
      reverifyPending = true;
      render(currentState);
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        reverifyPending = false;
        if (currentState) render(currentState);
      };
      try {
        // verify_reverify.js直結時は(options, done)、ラッパー経由時は(done, options)で継続フラグを伝播
        if (typeof reverifyLatestResponse === 'function' && actions.onReverify === reverifyLatestResponse) {
          if (reverifyOptions) {
            actions.onReverify(reverifyOptions, done);
          } else {
            actions.onReverify(done);
          }
        } else if (reverifyOptions) {
          actions.onReverify(done, reverifyOptions);
        } else {
          actions.onReverify(done);
        }
      } catch (_e) {
        done();
      }
    });
    configInferBtn.addEventListener('click', () => {
      if (actionPending || configInferPending || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (currentState.configInferActive) {
        if (typeof actions.onStopConfigInfer === 'function') actions.onStopConfigInfer();
        return;
      }
      if (!currentState.autoRunAllowed || currentState.autoSplitActive || typeof actions.onStartConfigInfer !== 'function') return;
      cancelInFlightOrganizeFilesRequest();
      organizeMenuOpen = false;
      organizeModalStep = 1;
      configInferPending = true;
      render(currentState);
      actions.onStartConfigInfer(() => {
        configInferPending = false;
        if (currentState) render(currentState);
      });
    });
    primaryBtn.addEventListener('click', () => {
      if (actionPending || !currentState) return;
      actionPending = true;
      primaryBtn.disabled = true;
      const done = () => {
        actionPending = false;
        if (currentState) render(currentState);
      };
      if (!currentState.connected) {
        actions.onRefresh(done);
      } else if (currentState.isCurrentTabBound) {
        actions.onUnbind(done);
      } else {
        actions.onBind(done);
      }
    });
    cmdRunBtn.addEventListener('click', () => submitRunCommand());
    cmdCloseBtn.addEventListener('click', () => {
      cmdResultBox.className = 'cmd-result btn-hidden';
    });
    cmdInput.addEventListener('keydown', (ev) => {
      ev.stopPropagation();
      if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
        ev.preventDefault();
        submitRunCommand();
      }
    });
    cmdInput.addEventListener('keyup', (ev) => ev.stopPropagation());
    cmdInput.addEventListener('keypress', (ev) => ev.stopPropagation());
    cmdInput.addEventListener('input', (ev) => ev.stopPropagation());
    cmdInput.addEventListener('paste', (ev) => ev.stopPropagation());
    settingsBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      if (typeof actions.onOpenSettings !== 'function' || settingsBtn.disabled) return;
      settingsBtn.disabled = true;
      let settled = false;
      let timerId = null;
      const done = () => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          window.clearTimeout(timerId);
          timerId = null;
        }
        settingsBtn.disabled = false;
      };
      // コールバック未呼出時でもボタンが永続無効化されないようタイムアウトで復帰
      timerId = window.setTimeout(done, 1500);
      try {
        const result = actions.onOpenSettings(done);
        if (result && typeof result.then === 'function') {
          result.then(done, done);
        } else if (actions.onOpenSettings.length === 0) {
          done();
        }
      } catch (_e) {
        done();
      }
    });
    minBtn.addEventListener('click', () => setMinimized(true));
    pill.addEventListener('click', () => setMinimized(false));

    return { render, ensureMounted };
  }
  const activeSummaryPromptPatternByThread = new Map();

  function getSummaryPromptThreadKey() {
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.threadKey) return loc.threadKey;
    }
    return window.location.pathname || '__NEW_CHAT__';
  }

  function setActiveSummaryPromptPatternForThread(patternName) {
    const key = getSummaryPromptThreadKey();
    if (!patternName) {
      activeSummaryPromptPatternByThread.delete(key);
      activeSummaryPromptPatternByThread.delete('__NEW_CHAT__');
      return;
    }
    activeSummaryPromptPatternByThread.set(key, String(patternName));
  }

  function clearActiveSummaryPromptPatternForThread() {
    setActiveSummaryPromptPatternForThread('');
  }

  function getActiveSummaryPromptPatternForThread() {
    const key = getSummaryPromptThreadKey();
    if (activeSummaryPromptPatternByThread.has(key)) {
      return activeSummaryPromptPatternByThread.get(key) || '';
    }
    // 新規チャット送信後の/prompts/<id>・/app/<id>昇格時も挿入済みパターンを引き継ぐ
    if (key !== '__NEW_CHAT__' && activeSummaryPromptPatternByThread.has('__NEW_CHAT__')) {
      const inherited = activeSummaryPromptPatternByThread.get('__NEW_CHAT__') || '';
      if (inherited) {
        activeSummaryPromptPatternByThread.set(key, inherited);
      }
      activeSummaryPromptPatternByThread.delete('__NEW_CHAT__');
      return inherited;
    }
    return '';
  }

  function resolveAllowReorganizeForPromptRequest(options) {
    if (options && typeof options.allow_reorganize === 'boolean') {
      return options.allow_reorganize;
    }
    if (options && typeof options.allowReorganize === 'boolean') {
      return options.allowReorganize;
    }
    if (typeof bindingState !== 'undefined' && bindingState && typeof bindingState.allowReorganize === 'boolean') {
      return bindingState.allowReorganize;
    }
    return null;
  }

  function extractSummaryOrganizeOptions(options) {
    if (!options || typeof options !== 'object') return {};
    const out = {};
    const rawNested = options.organize_options !== undefined ? options.organize_options : options.organizeOptions;
    if (rawNested && typeof rawNested === 'object' && !Array.isArray(rawNested)) {
      const cleanNested = {};
      for (const [snake, camel] of [['allow_split', 'allowSplit'], ['allow_rename', 'allowRename'], ['allow_move', 'allowMove']]) {
        if (typeof rawNested[snake] === 'boolean') {
          cleanNested[snake] = rawNested[snake];
        } else if (typeof rawNested[camel] === 'boolean') {
          cleanNested[snake] = rawNested[camel];
        }
      }
      if (Object.keys(cleanNested).length > 0) {
        out.organize_options = cleanNested;
      }
    }
    for (const [snake, camel] of [['allow_split', 'allowSplit'], ['allow_rename', 'allowRename'], ['allow_move', 'allowMove']]) {
      if (typeof options[snake] === 'boolean') {
        out[snake] = options[snake];
      } else if (typeof options[camel] === 'boolean') {
        out[snake] = options[camel];
      }
    }
    return out;
  }

  function getCurrentAppModeForPrompt() {
    const raw = bindingState && typeof bindingState.currentMode === 'string' ? bindingState.currentMode.trim().toLowerCase() : '';
    return raw || 'coding';
  }

  function buildSummaryPromptRequestOptions(options) {
    const mode = (bindingState && bindingState.twoStageMode) || 'auto';
    const defaultTwoStage = mode === 'on' ? true : (mode === 'off' ? false : 'auto');
    const pattern = options && typeof options.pattern === 'string' && options.pattern.trim()
      ? options.pattern.trim()
      : 'default';
    const hasCustomTwoStage = Boolean(options && options.two_stage !== undefined && options.two_stage !== defaultTwoStage);
    const twoStageParam = options && options.two_stage !== undefined ? options.two_stage : defaultTwoStage;
    const params = { pattern, two_stage: twoStageParam };
    const explicitAppMode = options && (typeof options.mode === 'string' ? options.mode.trim().toLowerCase() : (typeof options.app_mode === 'string' ? options.app_mode.trim().toLowerCase() : ''));
    const hasCustomAppMode = Boolean(explicitAppMode && explicitAppMode !== getCurrentAppModeForPrompt());
    if (explicitAppMode) {
      params.mode = explicitAppMode;
    }
    const resolvedAllowReorg = resolveAllowReorganizeForPromptRequest(options);
    if (typeof resolvedAllowReorg === 'boolean') {
      params.allow_reorganize = resolvedAllowReorg;
    }
    const extraOrgOpts = extractSummaryOrganizeOptions(options);
    Object.assign(params, extraOrgOpts);
    return { mode, params, hasCustomOrganizeOpts: Object.keys(extraOrgOpts).length > 0, hasCustomTwoStage, hasCustomAppMode };
  }

  function getCachedSummaryPromptIfValid() {
    if (!isCurrentTabBoundToApp() || !isMonitoringActive()) return null;
    const curRoot = (bindingState && bindingState.projectRoot) || '';
    const curMode = (bindingState && bindingState.twoStageMode) || 'auto';
    const curAppMode = getCurrentAppModeForPrompt();
    const curAllowReorg = bindingState && typeof bindingState.allowReorganize === 'boolean'
      ? bindingState.allowReorganize
      : null;
    if (
      !cachedSummaryPromptText ||
      cachedSummaryPromptProjectRoot !== curRoot ||
      cachedSummaryPromptTwoStageMode !== curMode ||
      (cachedSummaryPromptAppMode && cachedSummaryPromptAppMode !== curAppMode) ||
      (curAllowReorg !== null && cachedSummaryPromptAllowReorganize !== curAllowReorg)
    ) {
      return null;
    }
    return {
      combinedText: cachedSummaryPromptText,
      promptText: cachedSummaryPromptBaseText,
      allowReorganize: cachedSummaryPromptAllowReorganize,
      appMode: cachedSummaryPromptAppMode || curAppMode,
    };
  }

  function fetchSummaryPromptFromBridge(done, options) {
    if (!hasBindingTransport || typeof bindingTransport.getSummaryPrompt !== 'function') {
      done({ ok: false, reachable: false, error: '要約・プロンプト取得機能が利用できません', data: {} });
      return;
    }
    const reqRoot = (bindingState && bindingState.projectRoot) || '';
    const { mode, params, hasCustomOrganizeOpts, hasCustomTwoStage, hasCustomAppMode } = buildSummaryPromptRequestOptions(options);
    const reqAppMode = params.mode || getCurrentAppModeForPrompt();
    const isSlideReq = reqAppMode === 'slide';
    const summaryDetail = isSlideReq
      ? 'プロジェクト概要付きスライドプロンプト生成'
      : (mode === 'on' ? '2段階探索インデックス生成' : (mode === 'off' ? 'プロジェクト要約生成' : '要約 / 2段階インデックス生成'));
    const trackId = typeof beginTrackedCommand === 'function'
      ? beginTrackedCommand({
          kind: 'summary_prompt',
          label: isSlideReq ? 'スライドプロンプト生成 (aiskel)' : '要約+プロンプト生成 (aiskel)',
          detail: summaryDetail,
        })
      : 0;
    let trackSettled = false;
    const finishTrack = () => {
      if (trackSettled) return;
      trackSettled = true;
      if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
    };
    const sendSummaryRequest = (allowReorgOverride) => {
      const reqParams = Object.assign({}, params);
      if (typeof allowReorgOverride === 'boolean') {
        reqParams.allow_reorganize = allowReorgOverride;
      }
      bindingTransport.getSummaryPrompt(reqParams, (res) => {
        finishTrack();
        if (!res || !res.reachable) {
          done({ ok: false, reachable: false, error: 'VSCodeブリッジへ接続できませんでした', data: {} });
          return;
        }
        const data = res.data || {};
        if (!res.connected || !data.ok) {
          const errMsg = (data && data.message) || res.error || ('HTTP ' + (res.status || '?'));
          done({ ok: false, reachable: true, error: errMsg, data });
          return;
        }
        const combined = data.combined_text || [data.prompt, data.summary].filter(Boolean).join('\n\n');
        if (!combined) {
          done({ ok: false, reachable: true, error: '挿入する要約・プロンプトが空です', data });
          return;
        }
        const promptText = typeof data.prompt === 'string' ? data.prompt : '';
        const nowRoot = (bindingState && bindingState.projectRoot) || '';
        const nowMode = (bindingState && bindingState.twoStageMode) || 'auto';
        const respAppMode = (typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : reqAppMode;
        const nowAppMode = getCurrentAppModeForPrompt();
        const nowAllowReorg = bindingState && typeof bindingState.allowReorganize === 'boolean'
          ? bindingState.allowReorganize
          : null;
        const respAllowReorg = typeof data.allow_reorganize === 'boolean' ? data.allow_reorganize : nowAllowReorg;
        const matchesBindingAllow = nowAllowReorg === null || respAllowReorg === null || nowAllowReorg === respAllowReorg;
        if (!hasCustomOrganizeOpts && !hasCustomTwoStage && !hasCustomAppMode && params.pattern === 'default' && nowRoot === reqRoot && nowMode === mode && nowAppMode === respAppMode && matchesBindingAllow && isCurrentTabBoundToApp() && isMonitoringActive()) {
          cachedSummaryPromptText = combined;
          cachedSummaryPromptBaseText = promptText;
          cachedSummaryPromptProjectRoot = nowRoot;
          cachedSummaryPromptTwoStageMode = nowMode;
          cachedSummaryPromptAllowReorganize = respAllowReorg;
          cachedSummaryPromptAppMode = respAppMode;
        }
        const resolvedPattern = respAppMode === 'slide'
          ? 'slide'
          : (data.two_stage_used ? 'discovery' : String(data.pattern || 'default'));
        done({ ok: true, reachable: true, combinedText: combined, promptText, resolvedPattern, data });
      });
    };
    if (!isSlideReq && typeof params.allow_reorganize !== 'boolean' && typeof bindingTransport.getAllowReorganize === 'function') {
      bindingTransport.getAllowReorganize((reorgRes) => {
        const reorgData = (reorgRes && reorgRes.data) || {};
        const connectedAllow = reorgRes && reorgRes.connected && typeof reorgData.allow_reorganize === 'boolean'
          ? reorgData.allow_reorganize
          : null;
        if (connectedAllow !== null && typeof bindingState !== 'undefined' && bindingState && bindingState.allowReorganize === null) {
          bindingState.allowReorganize = connectedAllow;
        }
        sendSummaryRequest(connectedAllow);
      });
      return;
    }
    sendSummaryRequest(null);
  }

  function fetchSummaryPromptForSubmit(done, options) {
    fetchSummaryPromptFromBridge((result) => {
      if (result.ok) {
        done(true, result.combinedText, result.promptText, '', result.resolvedPattern || '');
        return;
      }
      done(false, '', '', result.error || '', '');
    }, options);
  }

  function insertProjectSummaryAndPrompt(done, options) {
    let finished = false;
    const finish = (ok, message, releaseLock) => {
      if (finished) return;
      finished = true;
      if (releaseLock) {
        summaryPromptInsertInFlight = false;
      }
      if (typeof done === 'function') done(ok, message || '');
    };
    if (!hasBindingTransport || typeof bindingTransport.getSummaryPrompt !== 'function') {
      finish(false, '要約・プロンプト取得機能が利用できません', false);
      return;
    }
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      showToast('認証リダイレクト完了後に実行してください', true);
      finish(false, '認証リダイレクト中のため挿入できません', false);
      return;
    }
    let currentHost = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (!currentHost && window.location && window.location.href) {
      try { currentHost = (new URL(window.location.href).hostname || '').toLowerCase(); } catch (_e) {}
    }
    const isGeminiHost = currentHost === 'gemini.google.com';
    if (
      typeof parseThreadLocation === 'function' &&
      (isGeminiHost || (typeof isKnownPromptHost === 'function' && isKnownPromptHost(window.location.href)))
    ) {
      const curLoc = parseThreadLocation(window.location.href);
      if (!curLoc || !curLoc.isPromptRoute) {
        showToast('プロンプト画面以外では要約・プロンプトを挿入できません', true);
        finish(false, 'プロンプト画面以外では要約・プロンプトを挿入できません', false);
        return;
      }
    }
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) {
      showToast('aiskel 新規タブ引き継ぎ処理中のため挿入をスキップしました', true);
      finish(false, '新規タブ引き継ぎ処理中のため挿入をスキップしました', false);
      return;
    }
    if (typeof runPromptAppendInFlight !== 'undefined' && runPromptAppendInFlight) {
      finish(false, '送信前の挿入処理を実行中です', false);
      return;
    }
    if (summaryPromptInsertInFlight || (typeof autoOrganizePromptInFlight !== 'undefined' && autoOrganizePromptInFlight)) {
      finish(false, '要約または自動整理プロンプトを取得中です', false);
      return;
    }
    summaryPromptInsertInFlight = true;
    fetchSummaryPromptFromBridge((result) => {
      if (!result.reachable) {
        showToast('VSCodeブリッジへ接続できませんでした', true);
        finish(false, result.error || 'VSCodeブリッジへ接続できませんでした', true);
        return;
      }
      if (!result.ok) {
        showToast('要約・プロンプト取得エラー: ' + result.error, true);
        finish(false, result.error, true);
        return;
      }
      if (typeof pasteSummaryAndPromptToChat !== 'function') {
        showToast('チャット欄への挿入処理を実行できませんでした', true);
        finish(false, 'チャット欄への挿入処理を実行できませんでした', true);
        return;
      }
      const data = result.data || {};
      const isSlideModeResult = (data.mode === 'slide' || result.resolvedPattern === 'slide');
      const wantsAutoRun = Boolean(options && (options.auto_run === true || options.autoRun === true));
      const preRunBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
      // Geminiは空入力時に送信ボタンを隠すためDOM基盤の入力欄探索へフォールバックする
      const preInputFallback = !preRunBtn
        ? (
            (typeof findAutoRunPromptInputElement === 'function' && findAutoRunPromptInputElement()) ||
            (typeof findPromptInputElement === 'function' && findPromptInputElement()) ||
            (typeof resolveFallbackPromptInput === 'function' && resolveFallbackPromptInput()) ||
            null
          )
        : null;
      const preSnap = typeof getPromptInputSnapshot === 'function'
        ? getPromptInputSnapshot(preRunBtn || preInputFallback)
        : null;
      const preTurnCtx = typeof getTurnContext === 'function'
        ? getTurnContext()
        : { userTurnCount: 0, modelTurns: [], modelIndices: [] };
      const started = pasteSummaryAndPromptToChat(result.combinedText, {
        isSlideMode: isSlideModeResult,
        onDone: (ok, msg) => {
          if (ok && typeof setActiveSummaryPromptPatternForThread === 'function') {
            setActiveSummaryPromptPatternForThread(result.resolvedPattern || (data.two_stage_used ? 'discovery' : 'default'));
          }
          if (ok && data.two_stage_used && typeof data.index_tokens === 'number' && typeof data.full_tokens === 'number' && data.full_tokens > 0) {
            const pct = Math.max(0, Math.round((1 - data.index_tokens / data.full_tokens) * 100));
            showToast('2段階探索インデックスを挿入しました (約 ' + data.index_tokens + ' tokens / フル比 ' + pct + '% 削減)', false);
          }
          if (
            ok &&
            wantsAutoRun &&
            typeof shouldScheduleAutoRun === 'function' &&
            typeof scheduleAutoRunAfterPaste === 'function'
          ) {
            const dispatchCtx = {
              url: window.location.href,
              resolvedUrl: window.location.href,
              domPasteVerified: true,
              modelTurnRefs: preTurnCtx.modelTurns.slice(),
              modelTurnSigs: typeof buildModelTurnsContentSignature === 'function'
                ? preTurnCtx.modelTurns.map((turn) => buildModelTurnsContentSignature([turn]))
                : [],
              modelContentSig: typeof buildModelContentSignature === 'function' ? buildModelContentSignature(preTurnCtx) : '',
              userTurnCountBefore: preTurnCtx.userTurnCount,
              commandsKey: isSlideModeResult ? 'SLIDE_PROMPT' : 'SUMMARY_PROMPT',
              pasteSeqBefore: pasteEventSeq,
              inputTextBefore: preSnap ? preSnap.text : '',
              chipCountBefore: preSnap ? preSnap.chipCount : 0,
              chipSignatureBefore: preSnap ? preSnap.chipSignature : '0::',
              hadContentBefore: preSnap ? preSnap.hasContent : false,
              responsePasted: true,
              commandOk: true,
            };
            const syntheticRes = {
              pasted: true,
              auto_run: typeof autoRunAllowed !== 'undefined' && autoRunAllowed,
              auto_run_allowed: typeof autoRunAllowed !== 'undefined' && autoRunAllowed,
            };
            if (shouldScheduleAutoRun(syntheticRes, dispatchCtx)) {
              scheduleAutoRunAfterPaste(dispatchCtx);
            }
          }
          finish(ok, msg, true);
        },
      });
      // 貼付タスク開始失敗時はonDoneが呼ばれないため確実にロックを解放
      if (!started) {
        finish(false, 'チャット欄への挿入を開始できませんでした', true);
      }
    }, options);
  }

  let pendingTaskOpenInFlight = false;
  const openedTaskHandoffIds = new Set();

  function triggerAutoBind() {
    if (!hasBindingTransport || autoBindInFlight || autoBindSuppressed) return;
    autoBindInFlight = true;
    // 通信中のブロードキャスト先着による二重抑制を防ぐため送信前状態を保持
    const wasBoundBeforeRequest = monitoringBound;
    bindingTransport.bindTab((res) => {
      autoBindInFlight = false;
      const data = (res && res.data) || {};
      // 自動紐づけ通信中にユーザーが明示解除した場合はUserscriptを含め即座にロールバック
      if (autoBindSuppressed && res && res.connected && data.is_current_tab_bound) {
        bindingTransport.unbindTab((unbindRes) => {
          applyBindingResponse(unbindRes, { skipAutoBind: true });
        });
        return;
      }
      applyBindingResponse(res, { skipAutoBind: true });
      if (res && res.connected && data.is_current_tab_bound && !wasBoundBeforeRequest) {
        showToast('このタブを VSCode (' + (data.project_name || 'aiskel') + ') と自動で紐づけました', false);
      }
    }, { autoBind: true });
  }

  function shouldAutoBindOnStatus(connected, data) {
    if (!hasBindingTransport || !connected || !data) return false;
    if (data.bound || autoBindSuppressed || autoBindInFlight) return false;
    if (data.auto_bind_suppressed === true || data.is_tab_active === false) return false;
    if (document.visibilityState !== 'visible') return false;
    if (typeof isHandoffPendingOrActive === 'function' && isHandoffPendingOrActive()) return false;
    if (typeof isAuthRedirectLocation === 'function' && isAuthRedirectLocation(window.location.href)) {
      return false;
    }
    let currentHost = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (!currentHost && window.location && window.location.href) {
      try { currentHost = (new URL(window.location.href).hostname || '').toLowerCase(); } catch (_e) {}
    }
    const isGeminiHost = currentHost === 'gemini.google.com';
    if (
      typeof parseThreadLocation === 'function' &&
      (isGeminiHost || (typeof isKnownPromptHost === 'function' && isKnownPromptHost(window.location.href)))
    ) {
      const loc = parseThreadLocation(window.location.href);
      if (!loc || !loc.isPromptRoute) return false;
    }
    return true;
  }

  function applyBindingResponse(res, options) {
    // 先発getStatus応答が後発claim/bind結果を巻き戻すレースコンディションを抑止
    const statusReqSeq = options && typeof options._statusReqSeq === 'number' ? options._statusReqSeq : null;
    if (statusReqSeq !== null) {
      if (statusReqSeq < latestBindingSyncSeq) return;
      latestBindingSyncSeq = statusReqSeq;
    } else {
      latestBindingSyncSeq = ++bindingSyncSeq;
    }
    const prevMonitoring = monitoringBound;
    const prevProjectRoot = (bindingState && bindingState.projectRoot) || '';
    const reachable = Boolean(res && res.reachable);
    const connected = Boolean(res && res.connected);
    const status = (res && res.status) || 0;
    const data = (res && res.data) || {};
    const errorMessage = (res && res.error) ? String(res.error) : '';
    if (!reachable) {
      if (wasBridgeConnected) {
        autoBindSuppressed = false;
      }
      wasBridgeConnected = false;
    } else if (connected) {
      wasBridgeConnected = true;
      if ((data.explicit_unbind && !data.bound) || data.auto_bind_suppressed === true) {
        autoBindSuppressed = true;
      } else if (data.auto_bind_suppressed === false) {
        autoBindSuppressed = false;
      }
      autoRunServerDefault = Boolean(data.auto_run_default);
      autoRunAllowed = Boolean(data.auto_run_allowed);
    } else if (reachable && (status === 401 || status === 403 || status === 404)) {
      autoRunServerDefault = false;
      autoRunAllowed = false;
    }
    bindingState = {
      reachable,
      connected,
      status,
      errorMessage,
      bound: Boolean(connected && data.bound),
      isCurrentTabBound: Boolean(connected && data.is_current_tab_bound),
      projectName: String(data.project_name || ''),
      projectRoot: String(data.project_root || ''),
      commandCwd: String(data.command_cwd || data.project_root || ''),
      boundTabTitle: String(data.tab_title || ''),
      boundTabId: String(data.tab_id || ''),
      currentTabId: String(data.current_tab_id || ''),
      autoRunDefault: autoRunServerDefault,
      autoRunAllowed,
      autoRunEnabled: isAutoRunEffectiveEnabled(),
      twoStageMode: (bindingState && bindingState.twoStageMode) || 'auto',
      twoStageEnabled: data.two_stage_enabled !== false,
      twoStageMinTokens: typeof data.two_stage_min_tokens === 'number' ? data.two_stage_min_tokens : 4000,
      currentMode: (() => {
        const rawMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
          ? data.current_mode.trim().toLowerCase()
          : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
        if (connected && rawMode) return rawMode;
        const storedMode = typeof data.stored_app_mode === 'string' ? data.stored_app_mode.trim().toLowerCase() : '';
        if (storedMode) return storedMode;
        return (bindingState && bindingState.currentMode) || 'coding';
      })(),
      modeLabel: (() => {
        if (typeof data.mode_label === 'string' && data.mode_label.trim()) return data.mode_label.trim();
        const rawMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
          ? data.current_mode.trim().toLowerCase()
          : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
        if (rawMode === 'slide') return 'スライド作成';
        if (rawMode === 'coding') return 'コーディング';
        return (bindingState && bindingState.modeLabel) || 'コーディング';
      })(),
      supportedModes: Array.isArray(data.supported_modes) && data.supported_modes.length
        ? data.supported_modes.slice()
        : ((bindingState && Array.isArray(bindingState.supportedModes) && bindingState.supportedModes.length) ? bindingState.supportedModes.slice() : ['coding', 'slide']),
      allowReorganize: connected
        ? (typeof data.allow_reorganize === 'boolean'
          ? data.allow_reorganize
          : (bindingState && typeof bindingState.allowReorganize === 'boolean' ? bindingState.allowReorganize : null))
        : null,
      patchHandoffMaxTabs: typeof data.patch_handoff_max_tabs === 'number' ? data.patch_handoff_max_tabs : null,
      remainingAutoTabs: typeof data.remaining_auto_tabs === 'number' ? data.remaining_auto_tabs : null,
      isAutoGeneratedTab: Boolean(data.is_auto_generated_tab),
      discoveryTaskActive: Boolean(data.discovery_task_active),
      discoveryTaskIndex: typeof data.discovery_task_index === 'number' ? data.discovery_task_index : 0,
      discoveryTaskTotal: typeof data.discovery_task_total === 'number' ? data.discovery_task_total : 0,
      discoveryTaskTitle: String(data.discovery_task_title || ''),
      discoveryTasks: (data.discovery_tasks && typeof data.discovery_tasks === 'object' && !Array.isArray(data.discovery_tasks))
        ? data.discovery_tasks
        : null,
      discoveryTaskStatus: String(
        data.discovery_task_status ||
        (data.discovery_tasks && (data.discovery_tasks.queue_status || data.discovery_tasks.status)) ||
        ''
      ),
      discoveryTaskStopped: Boolean(
        data.discovery_task_stopped ||
        (data.discovery_tasks && (data.discovery_tasks.queue_status === 'stopped' || data.discovery_tasks.stopped || data.discovery_tasks.stop_reason))
      ),
      discoveryTaskStopReason: String(
        data.discovery_task_stop_reason ||
        (data.discovery_tasks && (data.discovery_tasks.stop_reason || data.discovery_tasks.stopReason)) ||
        ''
      ),
      discoveryTaskCanResume: Boolean(
        data.discovery_task_can_resume ||
        (data.discovery_tasks && data.discovery_tasks.can_resume)
      ),
      discoveryTaskCanForceResume: Boolean(
        data.discovery_task_can_force_resume ||
        (data.discovery_tasks && data.discovery_tasks.can_force_resume)
      ),
      discoveryTaskHasResumable: Boolean(
        data.discovery_task_has_resumable ||
        (data.discovery_tasks && data.discovery_tasks.has_resumable_tasks)
      ),
      recoveryStopped: Boolean(data.recovery_stopped || (data.recovery && data.recovery.stopped)),
      hasLatestIntent: Boolean(
        connected && (
          data.has_latest_intent ||
          (data.latest_intent && typeof data.latest_intent === 'object') ||
          (data.pending_approval && data.pending_approval.intent_summary && typeof data.pending_approval.intent_summary === 'object')
        )
      ),
      latestIntent: connected
        ? (
          (data.latest_intent && typeof data.latest_intent === 'object')
            ? data.latest_intent
            : ((data.pending_approval && data.pending_approval.intent_summary && typeof data.pending_approval.intent_summary === 'object')
              ? data.pending_approval.intent_summary
              : null)
        )
        : (bindingState && bindingState.latestIntent ? bindingState.latestIntent : null),
    };
    if (connected) {
      if (bindingState.latestIntent && typeof updateAiIntentPopup === 'function') {
        updateAiIntentPopup(bindingState.latestIntent, { open: false, preserveScroll: true });
      } else if (
        !bindingState.latestIntent &&
        typeof clearAiIntentPopup === 'function' &&
        typeof isAiIntentPopupOpen === 'function' &&
        !isAiIntentPopupOpen()
      ) {
        clearAiIntentPopup();
      }
    }
    const statusSentAt = options && typeof options._statusSentAt === 'number' ? options._statusSentAt : 0;
    const isStaleExecPoll = Boolean(statusSentAt && typeof lastCommandEndedAt === 'number' && statusSentAt < lastCommandEndedAt);
    if (typeof extractServerCommandExecutionState === 'function' && typeof serverCommandState !== 'undefined') {
      if (!connected || !isStaleExecPoll) {
        serverCommandState = extractServerCommandExecutionState(connected, data);
      }
    }
    if (typeof getAutoSplitSummaryForUi === 'function') {
      bindingState = Object.assign({}, bindingState, getAutoSplitSummaryForUi());
    }
    if (typeof getConfigInferSummaryForUi === 'function') {
      bindingState = Object.assign({}, bindingState, getConfigInferSummaryForUi());
    }
    if (typeof getEffectiveCommandExecutionState === 'function') {
      bindingState = Object.assign({}, bindingState, getEffectiveCommandExecutionState());
    }
    if (bindingUi) {
      bindingUi.render(bindingState);
    }
    if (hasBindingTransport && typeof bindingTransport.notifyState === 'function') {
      bindingTransport.notifyState(bindingState);
    }
    if (typeof syncRunningStatusPolling === 'function') {
      syncRunningStatusPolling();
    }
    if (!hasBindingTransport) {
      return;
    }
    // 推論中の単発通信失敗では維持し、非推論時失敗または連続到達不能時は監視を解除
    if (connected) {
      unreachableStreak = 0;
      monitoringBound = Boolean(data.is_current_tab_bound);
    } else if (reachable && (status === 401 || status === 403 || status === 404)) {
      unreachableStreak = 0;
      monitoringBound = false;
    } else if (reachable) {
      unreachableStreak = 0;
    } else {
      unreachableStreak += 1;
      if ((!wasInferring && !isInferring()) || unreachableStreak >= 2) {
        monitoringBound = false;
      }
    }
    if (
      !isCurrentTabBoundToApp() ||
      !monitoringBound ||
      (connected && bindingState.projectRoot !== cachedSummaryPromptProjectRoot) ||
      (connected && typeof bindingState.allowReorganize === 'boolean' && cachedSummaryPromptAllowReorganize !== null && cachedSummaryPromptAllowReorganize !== bindingState.allowReorganize) ||
      (connected && cachedSummaryPromptAppMode && bindingState.currentMode && cachedSummaryPromptAppMode !== bindingState.currentMode)
    ) {
      cachedSummaryPromptText = '';
      cachedSummaryPromptBaseText = '';
      cachedSummaryPromptProjectRoot = '';
      cachedSummaryPromptTwoStageMode = '';
      cachedSummaryPromptAllowReorganize = null;
      cachedSummaryPromptAppMode = '';
    }
    // 未キャッシュ時の空文字比較による毎ポーリングのパターン消去を防ぐ
    if (!monitoringBound || (connected && prevProjectRoot && bindingState.projectRoot !== prevProjectRoot)) {
      clearActiveSummaryPromptPatternForThread();
    }
    if (!prevMonitoring && monitoringBound) {
      abortCancelledCycle();
      if (typeof runPendingHandoffPasteOnLoad === 'function') {
        runPendingHandoffPasteOnLoad(0);
      }
      if (isInferring()) {
        beginNewInferenceCycle();
      }
    } else if (prevMonitoring && !monitoringBound) {
      if (typeof clearTrackedCommands === 'function') {
        clearTrackedCommands();
      }
      abortCancelledCycle();
      if (typeof cancelActivePasteTask === 'function' && (!activePasteTask || activePasteTask.priority !== 'handoff')) {
        cancelActivePasteTask({ notifyAbort: true });
      }
      if (typeof clearErrorPanel === 'function') {
        clearErrorPanel();
      }
    }
    if (
      connected &&
      data.is_current_tab_bound &&
      data.pending_task_handoff &&
      data.pending_task_handoff.handoff_id &&
      hasHandoffTransport &&
      typeof handoffTransport.openPendingTaskHandoff === 'function'
    ) {
      const pendingTask = data.pending_task_handoff;
      const pendingHid = String(pendingTask.handoff_id || '');
      if (pendingHid && !pendingTaskOpenInFlight && !openedTaskHandoffIds.has(pendingHid)) {
        pendingTaskOpenInFlight = true;
        openedTaskHandoffIds.add(pendingHid);
        handoffTransport.openPendingTaskHandoff(pendingTask, (openRes) => {
          pendingTaskOpenInFlight = false;
          const openData = (openRes && openRes.data) || {};
          if (openRes && openRes.connected && openData.found) {
            showToast(
              'aiskel 分割タスク (' + (openData.task_index || pendingTask.task_index || '?') + '/' +
              (openData.total_tasks || pendingTask.total_tasks || '?') + ') を新タブで開始します',
              false
            );
          } else if (!openRes || !openRes.reachable || !openRes.connected || openRes.status >= 500) {
            // 未消費エラー（通信失敗・起動直後・409競合等）時は再試行できるよう履歴を解放する
            openedTaskHandoffIds.delete(pendingHid);
          }
        });
      }
    }
    if (!(options && options.skipAutoBind) && shouldAutoBindOnStatus(connected, data)) {
      triggerAutoBind();
    }
  }

  function isCurrentTabBoundToApp() {
    if (!hasBindingTransport) return false;
    return Boolean(bindingState && bindingState.connected && bindingState.isCurrentTabBound);
  }

  function refreshBindingStatus(done, options) {
    if (!hasBindingTransport) {
      if (done) done();
      return;
    }
    const reqSeq = ++bindingSyncSeq;
    const reqOptions = Object.assign({}, options || {}, { _statusReqSeq: reqSeq, _statusSentAt: Date.now() });
    bindingTransport.getStatus((res) => {
      applyBindingResponse(res, reqOptions);
      if (done) done();
    }, options);
  }

  if (hasBindingTransport && typeof createBindingUiController === 'function') {
    bindingUi = createBindingUiController({
      onBind: (done) => {
        autoBindSuppressed = false;
        bindingTransport.bindTab((res) => {
          applyBindingResponse(res);
          if (res && res.connected && res.data && res.data.bound) {
            showToast('このタブを VSCode (' + (res.data.project_name || 'aiskel') + ') と紐づけました', false);
          } else if (res && res.reachable) {
            showToast('紐づけエラー (HTTP ' + (res.status || '?') + '): ' + (res.error || '失敗しました'), true);
          } else {
            showToast('VSCodeブリッジへ接続できませんでした', true);
          }
          if (done) done();
        });
      },
      onUnbind: (done) => {
        autoBindSuppressed = true;
        bindingTransport.unbindTab((res) => {
          applyBindingResponse(res, { skipAutoBind: true });
          if (res && res.connected) {
            showToast('VSCodeとの紐づけを解除しました', false);
          } else if (res && res.reachable) {
            showToast('紐づけ解除エラー (HTTP ' + (res.status || '?') + '): ' + (res.error || '失敗しました'), true);
          } else {
            showToast('VSCodeブリッジへ接続できませんでした', true);
          }
          if (done) done();
        });
      },
      onRefresh: (done) => refreshBindingStatus(done),
      onOpenSettings: typeof bindingTransport.openOptionsPage === 'function'
        ? (done) => {
            bindingTransport.openOptionsPage((res) => {
              if (!res || !res.ok) {
                const detail = String((res && res.error) || '不明なエラー');
                const msg = detail.indexOf('拡張機能の設定画面を開けませんでした') === 0
                  ? detail
                  : ('拡張機能の設定画面を開けませんでした: ' + detail);
                showToast(msg, true);
              }
              if (done) done(res);
            });
          }
        : undefined,
      onSetPatchHandoffMaxTabs: (maxTabs, done) => {
        if (typeof bindingTransport.setPatchHandoffMaxTabs !== 'function') {
          if (done) done();
          return;
        }
        bindingTransport.setPatchHandoffMaxTabs(maxTabs, (res) => {
          applyBindingResponse(res, { skipAutoBind: true });
          if (res && res.connected && res.data && res.data.ok) {
            const applied = typeof res.data.patch_handoff_max_tabs === 'number' ? res.data.patch_handoff_max_tabs : maxTabs;
            showToast(applied === 0 ? 'aiskel 自動新タブ作成を停止 (0回) に設定しました' : 'aiskel 自動新タブ回数を ' + applied + ' 回に設定しました', false);
          } else if (res && res.reachable) {
            showToast('自動新タブ回数設定エラー (HTTP ' + (res.status || '?') + '): ' + (res.error || '失敗しました'), true);
          } else {
            showToast('VSCodeブリッジへ接続できませんでした', true);
          }
          if (done) done();
        });
      },
      onToggleAutoRun: () => {
        if (!autoRunAllowed) return;
        const next = !isAutoRunEffectiveEnabled();
        autoRunUserOverride = next;
        if (!next) {
          clearAutoRunTimer();
        } else {
          consecutiveAutoRuns = 0;
          lastAutoRunCommandKey = '';
          if (typeof resetAutoApplyErrorRetries === 'function') {
            resetAutoApplyErrorRetries();
          }
        }
        bindingState = Object.assign({}, bindingState, { autoRunEnabled: isAutoRunEffectiveEnabled() });
        if (bindingUi) bindingUi.render(bindingState);
        showToast(next ? 'aiskel 自動送信を ON にしました' : 'aiskel 自動送信を OFF にしました', false);
      },
      onCycleAppMode: (step, done) => {
        if (typeof bindingTransport.cycleAppMode !== 'function') {
          if (done) done();
          return;
        }
        const delta = typeof step === 'number' && step < 0 ? -1 : 1;
        bindingTransport.cycleAppMode({ step: delta, direction: delta < 0 ? 'prev' : 'next' }, (res) => {
          const data = (res && res.data) || {};
          const nextMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
            ? data.current_mode.trim().toLowerCase()
            : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
          if (res && res.connected && nextMode) {
            const fallbackLabel = nextMode === 'slide' ? 'スライド作成' : (nextMode === 'coding' ? 'コーディング' : nextMode);
            const nextLabel = (typeof data.mode_label === 'string' && data.mode_label.trim())
              ? data.mode_label.trim()
              : fallbackLabel;
            cachedSummaryPromptText = '';
            cachedSummaryPromptBaseText = '';
            cachedSummaryPromptProjectRoot = '';
            cachedSummaryPromptTwoStageMode = '';
            cachedSummaryPromptAllowReorganize = null;
            cachedSummaryPromptAppMode = '';
            bindingState = Object.assign({}, bindingState, {
              currentMode: nextMode,
              modeLabel: nextLabel,
              supportedModes: Array.isArray(data.supported_modes) && data.supported_modes.length
                ? data.supported_modes.slice()
                : bindingState.supportedModes,
            });
            if (bindingUi) bindingUi.render(bindingState);
            showToast('aiskel 動作モード: ' + nextLabel, false);
          } else if (res && res.reachable) {
            showToast('動作モード切替エラー (HTTP ' + (res.status || '?') + '): ' + (res.error || '失敗しました'), true);
          } else {
            showToast('VSCodeブリッジへ接続できませんでした', true);
          }
          if (done) done();
        });
      },
      onCycleTwoStageMode: () => {
        const cur = (bindingState && bindingState.twoStageMode) || 'auto';
        const next = cur === 'auto' ? 'on' : (cur === 'on' ? 'off' : 'auto');
        cachedSummaryPromptText = '';
        cachedSummaryPromptBaseText = '';
        cachedSummaryPromptTwoStageMode = '';
        cachedSummaryPromptAllowReorganize = null;
        bindingState = Object.assign({}, bindingState, { twoStageMode: next });
        if (bindingUi) bindingUi.render(bindingState);
        const label = next === 'auto' ? '自動 (閾値判定)' : (next === 'on' ? '常に2段階探索' : 'OFF (フル要約)');
        showToast('aiskel 2段階探索モード: ' + label, false);
      },
      onGetBloatTargets: (done) => {
        if (!hasBindingTransport || typeof bindingTransport.getBloatTargets !== 'function') {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: 'aiskel b 対象取得機能が利用できません' });
          return;
        }
        bindingTransport.getBloatTargets((res) => {
          if (done) done(res || { reachable: false, connected: false, status: 0, data: {}, error: '' });
        });
      },
      onGetOrganizeTargets: (done) => {
        if (!hasBindingTransport || typeof bindingTransport.getOrganizeTargets !== 'function') {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: '階層整理対象取得機能が利用できません' });
          return;
        }
        bindingTransport.getOrganizeTargets((res) => {
          if (done) done(res || { reachable: false, connected: false, status: 0, data: {}, error: '' });
        });
      },
      onGetOrganizeFiles: (organizeOptions, done) => {
        const cb = typeof organizeOptions === 'function' ? organizeOptions : done;
        const opts = typeof organizeOptions === 'function' ? {} : (organizeOptions || {});
        if (!hasBindingTransport || typeof bindingTransport.getOrganizeFiles !== 'function') {
          if (cb) cb({ reachable: false, connected: false, status: 0, data: {}, error: '対象ファイル一覧取得機能が利用できません' });
          return;
        }
        bindingTransport.getOrganizeFiles({ organize_options: opts }, (res) => {
          if (cb) cb(res || { reachable: false, connected: false, status: 0, data: {}, error: '' });
        });
      },
      onStartAutoSplit: (optionsOrDone, maybeDone) => {
        const done = typeof optionsOrDone === 'function' ? optionsOrDone : maybeDone;
        if (typeof startAutoSplitMode === 'function') {
          startAutoSplitMode(optionsOrDone, maybeDone);
        } else if (typeof done === 'function') {
          done();
        }
      },
      onStartAutoOrganize: (options, done) => {
        if (typeof startAutoOrganizeMode === 'function') {
          startAutoOrganizeMode(options, done);
        } else if (done) {
          done();
        }
      },
      onStopAutoSplit: (done) => {
        if (typeof stopAutoSplitMode === 'function') {
          stopAutoSplitMode(done);
        } else if (done) {
          done();
        }
      },
      onStartConfigInfer: (done) => {
        if (typeof startConfigInferMode === 'function') {
          startConfigInferMode(done);
        } else if (done) {
          done(false, '設定推論機能が利用できません');
        }
      },
      onStopConfigInfer: (done) => {
        if (typeof stopConfigInferMode === 'function') {
          stopConfigInferMode(done);
        } else if (done) {
          done();
        }
      },
      onReverify: (doneOrOpts, maybeOptsOrDone) => {
        const done = typeof doneOrOpts === 'function'
          ? doneOrOpts
          : (typeof maybeOptsOrDone === 'function' ? maybeOptsOrDone : null);
        const extraOpts = (doneOrOpts && typeof doneOrOpts === 'object')
          ? doneOrOpts
          : ((maybeOptsOrDone && typeof maybeOptsOrDone === 'object') ? maybeOptsOrDone : {});
        if (typeof reverifyLatestResponse === 'function') {
          reverifyLatestResponse(Object.assign({ source: 'ui' }, extraOpts), (result) => {
            if (done) done(result);
          });
        } else {
          const msg = '再検証機能が利用できません';
          showToast('aiskel 再検証: ' + msg, true);
          if (done) {
            done({ ok: false, status: 'error', reason: 'not_available', message: msg });
          }
        }
      },
      onRunCommand: (command, done) => {
        if (typeof bindingTransport.runCommand !== 'function') {
          if (done) done({ reachable: false, connected: false, status: 0, data: {}, error: 'コマンド実行機能が利用できません' });
          return;
        }
        const trackId = typeof beginTrackedCommand === 'function'
          ? beginTrackedCommand({
              kind: 'run_command',
              label: 'コマンド実行中',
              detail: String(command || ''),
            })
          : 0;
        bindingTransport.runCommand(command, (res) => {
          if (trackId && typeof endTrackedCommand === 'function') endTrackedCommand(trackId);
          const data = (res && res.data) || {};
          if (res && res.reachable && res.status >= 200 && res.status < 300 && typeof data.exit_code === 'number') {
            showToast(
              data.exit_code === 0 ? ('コマンド完了: ' + command) : ('コマンド終了 (exit ' + data.exit_code + ')'),
              data.exit_code !== 0
            );
          } else {
            showToast('コマンド実行エラー: ' + String((data && data.message) || (res && res.error) || '接続失敗'), true);
          }
          if (done) done(res || { reachable: false, connected: false, status: 0, data: {}, error: '' });
        });
      },
    });
    bindingUi.render(bindingState);
    bindingTransport.onUpdate((res) => {
      const data = (res && res.data) || {};
      const isExplicitUnbind = Boolean(data.explicit_unbind && !data.bound);
      if (isExplicitUnbind) {
        autoBindSuppressed = true;
      } else if (data.auto_bind_suppressed === false) {
        autoBindSuppressed = false;
      }
      applyBindingResponse(res, { skipAutoBind: isExplicitUnbind });
    });
    if (typeof bindingTransport.onModeUpdate === 'function') {
      bindingTransport.onModeUpdate((res) => {
        const data = (res && res.data) || {};
        const nextMode = (typeof data.current_mode === 'string' && data.current_mode.trim())
          ? data.current_mode.trim().toLowerCase()
          : ((typeof data.mode === 'string' && data.mode.trim()) ? data.mode.trim().toLowerCase() : '');
        if (!nextMode) return;
        const prevMode = (bindingState && bindingState.currentMode) || 'coding';
        if (prevMode !== nextMode || (cachedSummaryPromptAppMode && cachedSummaryPromptAppMode !== nextMode)) {
          cachedSummaryPromptText = '';
          cachedSummaryPromptBaseText = '';
          cachedSummaryPromptProjectRoot = '';
          cachedSummaryPromptTwoStageMode = '';
          cachedSummaryPromptAllowReorganize = null;
          cachedSummaryPromptAppMode = '';
        }
        bindingState = Object.assign({}, bindingState, {
          currentMode: nextMode,
          modeLabel: (typeof data.mode_label === 'string' && data.mode_label.trim()) ? data.mode_label.trim() : bindingState.modeLabel,
          supportedModes: Array.isArray(data.supported_modes) && data.supported_modes.length ? data.supported_modes.slice() : bindingState.supportedModes,
        });
        if (bindingUi) bindingUi.render(bindingState);
      });
    }
    if (typeof bindingTransport.onExecutionUpdate === 'function') {
      bindingTransport.onExecutionUpdate((res) => {
        if (!bindingState || !bindingState.connected) return;
        if (typeof extractServerCommandExecutionState === 'function' && typeof serverCommandState !== 'undefined') {
          const nextServerState = extractServerCommandExecutionState(true, { execution: res && res.execution });
          const rawStartedAt = res && res.execution && typeof res.execution.started_at === 'number'
            ? res.execution.started_at
            : nextServerState.startedAt;
          // 完了直前の古いポーリングに由来する遅延ブロードキャストでの表示復活を防止
          if (
            nextServerState.running &&
            typeof activeCommandExecutions !== 'undefined' &&
            activeCommandExecutions.size === 0 &&
            typeof lastCommandEndedAt === 'number' &&
            lastCommandEndedAt > 0 &&
            rawStartedAt > 0 &&
            rawStartedAt < lastCommandEndedAt
          ) {
            return;
          }
          serverCommandState = nextServerState;
        }
        if (typeof syncCommandExecutionUiState === 'function') {
          syncCommandExecutionUiState();
        }
      });
    }
    if (typeof bindingTransport.onInsertSummaryPrompt === 'function') {
      bindingTransport.onInsertSummaryPrompt((msg, reply) => {
        const insertOpts = {};
        if (msg && typeof msg === 'object') {
          for (const key of ['allow_reorganize', 'allowReorganize', 'allow_split', 'allowSplit', 'allow_rename', 'allowRename', 'allow_move', 'allowMove', 'organize_options', 'organizeOptions', 'pattern', 'two_stage', 'mode', 'app_mode', 'auto_run', 'autoRun']) {
            if (msg[key] !== undefined) {
              insertOpts[key] = msg[key];
            }
          }
        }
        insertProjectSummaryAndPrompt((ok, message) => {
          if (typeof reply === 'function') {
            reply({ ok: Boolean(ok), error: ok ? '' : (message || '挿入に失敗しました') });
          }
        }, Object.keys(insertOpts).length > 0 ? insertOpts : undefined);
      });
    }
    if (typeof bindingTransport.onStartAutoOrganize === 'function') {
      bindingTransport.onStartAutoOrganize((msg, reply) => {
        const invokeStart = () => {
          if (typeof startAutoOrganizePromptMode !== 'function') {
            if (typeof reply === 'function') {
              reply({ ok: false, error: '自動整理機能が利用できません' });
            }
            return;
          }
          startAutoOrganizePromptMode(msg || {}, (ok, message, data) => {
            if (typeof reply === 'function') {
              reply({ ok: Boolean(ok), error: ok ? '' : (message || '自動整理の開始に失敗しました'), data: data || {} });
            }
          });
        };
        if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
          refreshBindingStatus(invokeStart);
          return;
        }
        invokeStart();
      });
    }
    if (typeof bindingTransport.onInsertAutoOrganizePrompt === 'function') {
      bindingTransport.onInsertAutoOrganizePrompt((msg, reply) => {
        const invokeInsert = () => {
          if (typeof insertAutoOrganizePrompt !== 'function') {
            if (typeof reply === 'function') {
              reply({ ok: false, error: '自動整理プロンプト挿入機能が利用できません' });
            }
            return;
          }
          insertAutoOrganizePrompt(msg || {}, (ok, message, data) => {
            if (typeof reply === 'function') {
              reply({ ok: Boolean(ok), error: ok ? '' : (message || '自動整理プロンプトの挿入に失敗しました'), data: data || {} });
            }
          });
        };
        if (!bindingState || !bindingState.connected) {
          refreshBindingStatus(invokeInsert);
          return;
        }
        invokeInsert();
      });
    }
    if (typeof bindingTransport.onStartConfigInfer === 'function') {
      bindingTransport.onStartConfigInfer((_msg, reply) => {
        const invokeStart = () => {
          if (typeof startConfigInferMode !== 'function') {
            if (typeof reply === 'function') {
              reply({ ok: false, error: '設定推論機能が利用できません' });
            }
            return;
          }
          startConfigInferMode((ok, message) => {
            if (typeof reply === 'function') {
              reply({ ok: Boolean(ok), error: ok ? '' : (message || '設定推論の開始に失敗しました') });
            }
          });
        };
        // ポップアップからの直前バインド通知と競合しても最新紐づけ状態で判定できるよう同期
        if (!bindingState || !bindingState.connected || !bindingState.isCurrentTabBound) {
          refreshBindingStatus(invokeStart);
          return;
        }
        invokeStart();
      });
    }
    if (typeof bindingTransport.onReverify === 'function') {
      bindingTransport.onReverify((msg, reply) => {
        if (typeof reverifyLatestResponse !== 'function') {
          if (typeof reply === 'function') {
            reply({ ok: false, status: 'error', reason: 'not_available', error: '再検証機能が利用できません' });
          }
          return;
        }
        const reverifyOpts = { source: 'transport' };
        if (msg && typeof msg === 'object') {
          if (msg.continueTasks !== undefined) reverifyOpts.continueTasks = msg.continueTasks;
          if (msg.resumeTasks !== undefined) reverifyOpts.resumeTasks = msg.resumeTasks;
          if (msg.forceTaskResume !== undefined) reverifyOpts.forceTaskResume = msg.forceTaskResume;
          if (msg.force !== undefined) reverifyOpts.force = msg.force;
          if (msg.newChatUrl !== undefined) reverifyOpts.newChatUrl = msg.newChatUrl;
          if (msg.new_chat_url !== undefined) reverifyOpts.new_chat_url = msg.new_chat_url;
          if (msg.sourceSite !== undefined) reverifyOpts.sourceSite = msg.sourceSite;
          if (msg.source_site !== undefined) reverifyOpts.source_site = msg.source_site;
        }
        reverifyLatestResponse(reverifyOpts, (result) => {
          if (typeof reply === 'function') {
            const payload = Object.assign({ ok: false, status: 'error' }, result || {});
            if (!payload.ok && !payload.error) {
              payload.error = String(payload.message || '再検証に失敗しました');
            }
            reply(payload);
          }
        });
      });
    }
    refreshBindingStatus(undefined, { isInitial: true });
    window.setInterval(() => refreshBindingStatus(), BINDING_POLL_MS);
    window.addEventListener('focus', () => refreshBindingStatus());
    window.addEventListener('popstate', () => refreshBindingStatus());
    window.addEventListener('hashchange', () => refreshBindingStatus());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        refreshBindingStatus();
      }
    });
  }

  if (hasBindingTransport && typeof bindingTransport === 'object') {
    let lastAutoOpenedIntentContentKey = '';
    let lastAutoOpenedApprovalContentKey = '';

    const buildIntentContentFingerprint = (rawSummary) => {
      if (!rawSummary || typeof rawSummary !== 'object') return '';
      const norm = typeof normalizeAiIntentSummary === 'function'
        ? normalizeAiIntentSummary(rawSummary)
        : {
          reasonText: String(rawSummary.reasonText || rawSummary.reason_text || ''),
          targetFiles: Array.isArray(rawSummary.targetFiles || rawSummary.target_files)
            ? (rawSummary.targetFiles || rawSummary.target_files)
            : [],
          commitMessage: String(rawSummary.commitMessage || rawSummary.commit_message || ''),
        };
      if (!norm.reasonText && (!norm.targetFiles || norm.targetFiles.length === 0) && !norm.commitMessage) {
        return '';
      }
      return JSON.stringify({
        r: norm.reasonText || '',
        f: Array.isArray(norm.targetFiles) ? norm.targetFiles : [],
        c: norm.commitMessage || '',
      });
    };

    const resolvePopupApi = () => {
      if (typeof window !== 'undefined' && window.__aiskelIntentPopup) {
        return window.__aiskelIntentPopup;
      }
      return {
        show: typeof showAiIntentPopup === 'function' ? showAiIntentPopup : null,
        hide: typeof hideAiIntentPopup === 'function' ? hideAiIntentPopup : null,
        update: typeof updateAiIntentPopup === 'function' ? updateAiIntentPopup : null,
        clear: typeof clearAiIntentPopup === 'function' ? clearAiIntentPopup : null,
        isOpen: typeof isAiIntentPopupOpen === 'function' ? isAiIntentPopupOpen : null,
        getLastSummary: typeof getLastAiIntentSummary === 'function' ? getLastAiIntentSummary : null,
        getLastShownSummary: typeof getLastShownAiIntentSummary === 'function' ? getLastShownAiIntentSummary : null,
      };
    };

    const handleIntentPopupCommand = (mode, msg, reply) => {
      const api = resolvePopupApi();
      const isOpenNow = Boolean(typeof api.isOpen === 'function' && api.isOpen());
      if (mode === 'hide') {
        if (typeof api.hide !== 'function') {
          reply({ ok: false, closed: false, is_open: isOpenNow, error: 'AI実行内容ポップアップUIが利用できません' });
          return;
        }
        const closed = Boolean(api.hide());
        reply({ ok: true, closed, is_open: Boolean(typeof api.isOpen === 'function' && api.isOpen()) });
        return;
      }
      if (mode === 'toggle' && isOpenNow) {
        if (typeof api.hide === 'function') {
          api.hide();
        }
        reply({ ok: true, shown: false, is_open: Boolean(typeof api.isOpen === 'function' && api.isOpen()) });
        return;
      }
      if (typeof api.show !== 'function') {
        reply({ ok: false, shown: false, is_open: isOpenNow, error: 'AI実行内容ポップアップUIが利用できません' });
        return;
      }
      const explicitSummary = msg && (msg.intent_summary || msg.latest_intent || msg.summary) || null;
      const fallbackSummary = typeof api.getLastSummary === 'function' ? api.getLastSummary() : null;
      const targetSummary = explicitSummary || fallbackSummary;
      const fingerprint = buildIntentContentFingerprint(targetSummary);
      if (!fingerprint) {
        reply({ ok: false, shown: false, is_open: isOpenNow, error: '表示できるAIの実行内容がまだありません' });
        return;
      }
      const msgOpts = msg && msg.options && typeof msg.options === 'object' ? msg.options : {};
      const shown = Boolean(api.show(targetSummary, {
        skipIfEmpty: true,
        backdropDismiss: msgOpts.backdropDismiss !== false,
      }));
      reply({
        ok: shown,
        shown,
        is_open: Boolean(typeof api.isOpen === 'function' && api.isOpen()),
        error: shown ? '' : 'ポップアップの表示に失敗しました',
      });
    };

    if (typeof bindingTransport.onIntentUpdate === 'function') {
      bindingTransport.onIntentUpdate((msg) => {
        const summary = msg && (msg.latest_intent || msg.intent_summary) || null;
        bindingState = Object.assign({}, bindingState, {
          hasLatestIntent: Boolean(msg && msg.has_latest_intent && summary),
          latestIntent: summary,
        });
        const api = resolvePopupApi();
        if (!summary) {
          if (
            msg &&
            msg.has_latest_intent === false &&
            typeof api.clear === 'function' &&
            typeof api.isOpen === 'function' &&
            !api.isOpen()
          ) {
            api.clear();
          }
          return;
        }
        const incomingKey = buildIntentContentFingerprint(summary);
        if (!incomingKey) return;
        const prevShownSummary = typeof api.getLastShownSummary === 'function' ? api.getLastShownSummary() : null;
        const prevShownKey = buildIntentContentFingerprint(prevShownSummary);

        if (typeof api.update === 'function') {
          api.update(summary, { open: false, preserveScroll: true });
        }
        if (!msg.open_popup) return;

        // 同一内容について既にローカル表示・閉鎖済みならポーリング等で再展開しない
        if (msg.requires_approval) {
          const approvalKey = incomingKey + '::approval';
          if (approvalKey !== lastAutoOpenedApprovalContentKey && typeof api.show === 'function') {
            lastAutoOpenedApprovalContentKey = approvalKey;
            lastAutoOpenedIntentContentKey = incomingKey;
            api.show(summary, { skipIfEmpty: true, backdropDismiss: true });
          }
          return;
        }
        if (incomingKey !== prevShownKey && incomingKey !== lastAutoOpenedIntentContentKey && typeof api.show === 'function') {
          lastAutoOpenedIntentContentKey = incomingKey;
          api.show(summary, { skipIfEmpty: true, backdropDismiss: true });
        }
      });
    }

    if (typeof bindingTransport.onShowIntentPopup === 'function') {
      bindingTransport.onShowIntentPopup((msg, reply) => handleIntentPopupCommand('show', msg, reply));
    }
    if (typeof bindingTransport.onToggleIntentPopup === 'function') {
      bindingTransport.onToggleIntentPopup((msg, reply) => handleIntentPopupCommand('toggle', msg, reply));
    }
    if (typeof bindingTransport.onHideIntentPopup === 'function') {
      bindingTransport.onHideIntentPopup((msg, reply) => handleIntentPopupCommand('hide', msg, reply));
    }
  }
  startDomObserver();
})();
