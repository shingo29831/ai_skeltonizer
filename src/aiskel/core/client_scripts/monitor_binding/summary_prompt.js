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
