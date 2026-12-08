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
