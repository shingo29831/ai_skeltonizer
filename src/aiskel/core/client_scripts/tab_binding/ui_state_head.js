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

    function render(state) {
      ensureMounted();
      currentState = state;
