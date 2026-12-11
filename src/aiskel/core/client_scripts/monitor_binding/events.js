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
