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
        organizeMenuOpen = false;
        if (typeof actions.onStopAutoSplit === 'function') actions.onStopAutoSplit();
        return;
      }
      if (!currentState.autoRunAllowed || currentState.configInferActive) return;
      organizeMenuOpen = !organizeMenuOpen;
      render(currentState);
      if (organizeMenuOpen) {
        fetchCandidateTargets('split', { force: true });
        fetchCandidateTargets('organize', { force: true });
      }
    });
    organizeMenuCloseBtn.addEventListener('click', () => {
      organizeMenuOpen = false;
      if (currentState) render(currentState);
    });
