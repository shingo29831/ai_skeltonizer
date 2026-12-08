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
