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
