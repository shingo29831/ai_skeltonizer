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
