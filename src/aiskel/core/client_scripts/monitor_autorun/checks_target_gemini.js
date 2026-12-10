  const AUTO_RUN_GEMINI_EXCLUDED_SELECTOR = typeof COMPOSER_EXCLUDED_SELECTOR === 'string'
    ? COMPOSER_EXCLUDED_SELECTOR
    : 'ms-chat-turn, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, user-query, model-response, bard-sidenav, header, nav, aside, [role="dialog"], [role="toolbar"], [data-aiskel-ui="true"]';

  const AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR = '.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols';

  function isAutoRunOutsideComposerChatHistory(el) {
    if (!el || typeof el.closest !== 'function') return false;
    return Boolean(
      el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') &&
      !el.closest('input-area-v2, input-container, .input-area-container, .lm-input-redesign')
    );
  }

  function isGeminiAutoRunContext() {
    if (document.querySelector('ms-run-button, ms-prompt-box, ms-chat-turn, ms-account-switcher, ms-model-selector')) return false;
    if (typeof isGeminiReadinessContext === 'function') {
      return Boolean(isGeminiReadinessContext());
    }
    if (typeof hasGeminiDomElements === 'function' && hasGeminiDomElements()) {
      return true;
    }
    if (typeof parseThreadLocation === 'function') {
      const loc = parseThreadLocation(window.location.href);
      if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
        return true;
      }
    }
    const host = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (host.includes('gemini.google.com')) return true;
    return Boolean(
      document.querySelector(
        'input-area-v2, input-container, chat-app, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, bard-mode-switcher, bard-sidenav, user-query, model-response, #chat-history, infinite-scroller[data-test-id="chat-history-container"]'
      )
    );
  }

  function isAutoRunIconHidden(icon, stopAtEl) {
    if (!icon || icon.isConnected === false) return true;
    if (icon.nodeType !== 1) return false;
    // mat-iconはaria-hidden="true"を標準付与するためCSS非表示とhidden属性のみ検査する
    let cur = icon;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return true;
      if (typeof window.getComputedStyle === 'function') {
        try {
          const st = window.getComputedStyle(cur);
          const isZeroOpacity = Boolean(st && st.opacity !== '' && st.opacity != null && Number(st.opacity) === 0);
          if (
            st &&
            (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              st.visibility === 'collapse' ||
              (isZeroOpacity && st.pointerEvents === 'none')
            )
          ) {
            return true;
          }
        } catch (_e) {}
      } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')) {
        return true;
      }
      if (cur === stopAtEl) break;
      cur = cur.parentElement;
    }
    return false;
  }

  function isAutoRunIconVisible(icon, stopAtEl) {
    if (!icon || icon.isConnected === false) return false;
    if (typeof isIconElementVisible === 'function') {
      return Boolean(isIconElementVisible(icon, stopAtEl));
    }
    return !isAutoRunIconHidden(icon, stopAtEl);
  }

  function getGeminiActionIconKind(icon) {
    if (!icon || icon.nodeType !== 1) return '';
    if (icon.matches && icon.matches('.stop-icon')) return 'stop';
    const fontIcon = icon.getAttribute
      ? String(icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase()
      : '';
    const iconText = String(icon.textContent || '').trim().toLowerCase();
    // クラス再利用でfonticonのみstop/micへ切り替わる構成を優先判定する
    if (
      fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
      iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
    ) {
      return 'stop';
    }
    if (
      fontIcon === 'mic' || fontIcon === 'mic_none' || fontIcon === 'settings_voice' || fontIcon === 'keyboard_voice' ||
      iconText === 'mic' || iconText === 'mic_none' || iconText === 'settings_voice' || iconText === 'keyboard_voice'
    ) {
      return 'mic';
    }
    if (fontIcon === 'send' || fontIcon === 'arrow_upward' || iconText === 'send' || iconText === 'arrow_upward') return 'send';
    if (icon.matches && icon.matches('.send-button-icon, .send-icon')) return 'send';
    return '';
  }

  function isGeminiMicButtonElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container, button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) {
      return true;
    }
    if (el.closest && el.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) {
      return true;
    }
    let hasVisibleMicIcon = false;
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR);
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, el)) continue;
        const kind = getGeminiActionIconKind(icon);
        if (kind === 'send' || kind === 'stop') return false;
        if (kind === 'mic') hasVisibleMicIcon = true;
      }
    }
    if (hasVisibleMicIcon) return true;
    const label = el.getAttribute
      ? String(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('data-tooltip') || el.getAttribute('mattooltip') || '').trim().toLowerCase()
      : '';
    if (
      label &&
      (
        label.includes('送信') ||
        label === 'send' ||
        label.includes('send prompt') ||
        label.includes('send message') ||
        label === '停止' ||
        label === 'stop' ||
        label.includes('停止') ||
        label.includes('stop generating') ||
        label.includes('stop response')
      )
    ) {
      return false;
    }
    if (
      label &&
      (
        label.includes('マイク') ||
        label.includes('音声入力') ||
        label.includes('microphone') ||
        label.includes('voice input') ||
        label.includes('dictat')
      )
    ) {
      return true;
    }
    // .persistent-mic配下の送信・停止ボタンが親クラスだけで誤除外されるのを防止
    if (
      (el.matches && el.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) ||
      (el.closest && el.closest('[data-test-id="send-button-container"], .send-button-container, gem-icon-button.send-button'))
    ) {
      return false;
    }
    if (el.matches && el.matches('.persistent-mic')) return true;
    if (el.closest && el.closest('.persistent-mic')) return true;
    return Boolean(typeof isGeminiMicActionButton === 'function' && isGeminiMicActionButton(el));
  }

  function isAutoRunElementExplicitlyHidden(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && (cur.hasAttribute('hidden') || cur.getAttribute('aria-hidden') === 'true')) {
        return true;
      }
      if (typeof window.getComputedStyle === 'function') {
        try {
          const st = window.getComputedStyle(cur);
          const isZeroOpacity = Boolean(st && st.opacity !== '' && st.opacity != null && Number(st.opacity) === 0);
          if (
            st &&
            (
              st.display === 'none' ||
              st.visibility === 'hidden' ||
              st.visibility === 'collapse' ||
              (isZeroOpacity && st.pointerEvents === 'none')
            )
          ) {
            return true;
          }
        } catch (_e) {}
      } else if (cur.style && (cur.style.display === 'none' || cur.style.visibility === 'hidden' || cur.style.visibility === 'collapse')) {
        return true;
      }
      cur = cur.parentElement;
    }
    return false;
  }

  function isAutoRunElementVisible(el) {
    if (!el || el.nodeType !== 1 || el.isConnected === false || isAutoRunElementExplicitlyHidden(el)) return false;
    if (typeof isElementVisible === 'function') return Boolean(isElementVisible(el));
    return true;
  }

  function hasVisibleGeminiMicButton() {
    const mics = document.querySelectorAll(
      'speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container button, button.mic-button, button.speech_dictation_mic_button, .persistent-mic, .persistent-mic button, [data-test-id*="mic"], input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]'
    );
    for (const mic of mics) {
      if (mic.closest && mic.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
      if (isAutoRunOutsideComposerChatHistory(mic)) continue;
      if (!isGeminiMicButtonElement(mic)) continue;
      if (isAutoRunElementVisible(mic)) return true;
    }
    return false;
  }

  function findFallbackGeminiSendButton() {
    const selectors = [
      'input-area-v2 .send-button-container button.send-button',
      'input-container .send-button-container button.send-button',
      '.lm-input-redesign .send-button-container button.send-button',
      '.input-area-container .send-button-container button.send-button',
      'input-area-v2 button.send-button, input-container button.send-button, .input-area-container button.send-button, .lm-input-redesign button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-container .send-button-container button, input-container .send-button-container [role="button"]',
      '.input-area-container .send-button-container button, .input-area-container .send-button-container [role="button"]',
      '.lm-input-redesign .send-button-container button, .lm-input-redesign .send-button-container [role="button"]',
      'input-area-v2 button[data-test-id="send-button"], input-area-v2 button[data-test-id="stop-button"], input-container button[data-test-id="send-button"], input-container button[data-test-id="stop-button"], .input-area-container button[data-test-id="send-button"], .input-area-container button[data-test-id="stop-button"], .lm-input-redesign button[data-test-id="send-button"], .lm-input-redesign button[data-test-id="stop-button"]',
      'button.send-button, [role="button"].send-button',
      '.send-button-container button, .send-button-container [role="button"]',
      'button[data-test-id="send-button"], [role="button"][data-test-id="send-button"], button[data-test-id="stop-button"], [role="button"][data-test-id="stop-button"]',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="プロンプトを送信"], .lm-input-redesign button[aria-label*="プロンプトを送信"]',
      'input-area-v2 button[aria-label*="送信"], input-container button[aria-label*="送信"], .input-area-container button[aria-label*="送信"], .lm-input-redesign button[aria-label*="送信"]',
      'input-area-v2 button[aria-label*="Send message" i], input-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send message" i], .lm-input-redesign button[aria-label*="Send message" i]',
      'input-area-v2 button[aria-label*="Send prompt" i], input-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label*="Send prompt" i], .lm-input-redesign button[aria-label*="Send prompt" i]',
      'input-area-v2 button[aria-label="Send" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label="Send" i], .lm-input-redesign button[aria-label="Send" i]',
      'button[aria-label*="プロンプトを送信"]',
      'button[aria-label*="Send prompt" i]',
      'button[aria-label*="Send message" i]',
      'button[aria-label="Send" i]',
    ];
    for (const sel of selectors) {
      const candidates = document.querySelectorAll(sel);
      let menuFallback = null;
      for (const cand of candidates) {
        if (!cand || cand.nodeType !== 1) continue;
        if (cand.closest && cand.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
        if (isAutoRunOutsideComposerChatHistory(cand)) continue;
        if (isGeminiMicButtonElement(cand)) continue;
        if (!isAutoRunElementVisible(cand)) continue;
        const hasNonMenu = typeof isNonMenuActionButton === 'function'
          ? isNonMenuActionButton(cand)
          : (!cand.getAttribute('aria-haspopup') || cand.getAttribute('aria-haspopup') === 'false');
        if (hasNonMenu) return cand;
        if (!menuFallback) menuFallback = cand;
      }
      if (menuFallback) return menuFallback;
    }
    const composerBtns = document.querySelectorAll(
      'input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"], .lm-input-redesign button, .lm-input-redesign [role="button"]'
    );
    for (const btn of composerBtns) {
      if (!btn || btn.nodeType !== 1) continue;
      if (btn.closest && btn.closest(AUTO_RUN_GEMINI_EXCLUDED_SELECTOR)) continue;
      if (isAutoRunOutsideComposerChatHistory(btn)) continue;
      if (isGeminiMicButtonElement(btn)) continue;
      if (!isAutoRunElementVisible(btn)) continue;
      const hasNonMenu = typeof isNonMenuActionButton === 'function'
        ? isNonMenuActionButton(btn)
        : (!btn.getAttribute('aria-haspopup') || btn.getAttribute('aria-haspopup') === 'false');
      if (!hasNonMenu) continue;
      const icons = btn.querySelectorAll ? btn.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR) : [];
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, btn)) continue;
        const kind = getGeminiActionIconKind(icon);
        if (kind === 'send' || kind === 'stop') return btn;
      }
    }
    return null;
  }

  function hasGeminiAutoRunStopSignal(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) return true;
    if (el.querySelectorAll) {
      const icons = el.querySelectorAll(AUTO_RUN_GEMINI_ACTION_ICON_SELECTOR);
      for (const icon of icons) {
        if (!isAutoRunIconVisible(icon, el)) continue;
        if (getGeminiActionIconKind(icon) === 'stop') return true;
      }
    }
    const label = (
      (el.getAttribute && (el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('mattooltip') || el.getAttribute('data-tooltip'))) ||
      ''
    ).trim().toLowerCase();
    return Boolean(
      label &&
      (
        label === 'stop' ||
        label === '停止' ||
        label.includes('stop response') ||
        label.includes('stop generating') ||
        label.includes('回答を停止') ||
        label.includes('生成を停止') ||
        label.includes('応答を停止')
      )
    );
  }
