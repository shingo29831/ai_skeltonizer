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
