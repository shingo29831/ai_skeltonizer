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
