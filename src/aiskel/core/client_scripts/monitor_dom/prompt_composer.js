  const COMPOSER_EXCLUDED_SELECTOR = 'ms-chat-turn, .chat-turn-exchange, .user-prompt-container, .model-prompt-container, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, user-query, model-response, bard-sidenav, header, nav, aside, [role="dialog"], [role="toolbar"], [data-aiskel-ui="true"]';

  function isNonMenuActionButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    const popupAttr = btn.getAttribute('aria-haspopup');
    return !popupAttr || popupAttr === 'false';
  }

  function isGeminiMicActionButton(btn) {
    if (!btn || btn.nodeType !== 1) return false;
    if (btn.closest && btn.closest('speech-dictation-mic-button, .speech_dictation_mic_button, .mic-button-container')) return true;
    if (btn.matches && btn.matches('button.mic-button, button.speech_dictation_mic_button, [data-test-id*="mic"]')) return true;
    const isIconVis = (icon) => (
      typeof isIconElementVisible === 'function'
        ? isIconElementVisible(icon, btn)
        : isElementVisible(icon)
    );
    // .persistent-mic配下の送信・停止ボタンが親クラスだけで誤除外されないよう先に確定する
    if (btn.matches && btn.matches('button.send-button, [role="button"].send-button, [data-test-id="send-button"], .stop, .stop-button, [data-test-id="stop-button"]')) {
      return false;
    }
    let hasVisibleMicIcon = false;
    if (btn.querySelectorAll) {
      const icons = btn.querySelectorAll('.send-button-icon, .send-icon, .stop-icon, mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols');
      for (const icon of icons) {
        if (!isIconVis(icon)) continue;
        if (icon.matches && icon.matches('.send-button-icon, .send-icon, .stop-icon')) return false;
        const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
        const iconText = (icon.textContent || '').trim().toLowerCase();
        if (
          fontIcon === 'send' || fontIcon === 'arrow_upward' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'progress_activity' || fontIcon === 'cancel' ||
          iconText === 'send' || iconText === 'arrow_upward' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'progress_activity' || iconText === 'cancel'
        ) {
          return false;
        }
        if (
          fontIcon === 'mic' || fontIcon === 'mic_none' || fontIcon === 'settings_voice' || fontIcon === 'keyboard_voice' ||
          iconText === 'mic' || iconText === 'mic_none' || iconText === 'settings_voice' || iconText === 'keyboard_voice'
        ) {
          hasVisibleMicIcon = true;
        }
      }
    }
    if (hasVisibleMicIcon) return true;
    const lbl = [
      btn.getAttribute('aria-label') || '',
      btn.getAttribute('title') || '',
      btn.getAttribute('mattooltip') || '',
      btn.getAttribute('data-tooltip') || '',
    ].join(' ').trim();
    const isMicLabel = Boolean(lbl && /(?:^|\b)(?:mic|microphone|dictat\w*|voice\s*(?:input|search|chat)?)(?:\b|$)|マイク|音声(?:入力)?/i.test(lbl));
    const hasSendOrStop = Boolean(lbl && /(?:^|\b)(?:send|submit|run|stop|cancel)(?:\b|$)|送信|実行|停止|中止/i.test(lbl));
    if (isMicLabel && !/(?:^|\b)(?:send|submit)(?:\b|$)|送信/i.test(lbl)) return true;
    if (hasSendOrStop) return false;
    if (btn.matches && btn.matches('.persistent-mic')) return true;
    if (btn.closest && btn.closest('.persistent-mic')) return true;
    return false;
  }

  function findSubmitButtonInRunHost(runHost, eventTarget) {
    if (!runHost || runHost.nodeType !== 1) return null;
    if (runHost.matches && runHost.matches('button, [role="button"]')) {
      return runHost;
    }
    const targetEl = eventTarget && eventTarget.nodeType === 3 ? eventTarget.parentElement : eventTarget;
    if (targetEl && typeof targetEl.closest === 'function') {
      const clickedBtn = targetEl.closest('button, [role="button"]');
      if (clickedBtn && runHost.contains(clickedBtn) && isElementVisible(clickedBtn)) {
        return clickedBtn;
      }
    }
    const runLabels = runHost.querySelectorAll('.run-button-label');
    for (const lbl of runLabels) {
      const labelBtn = lbl.closest && lbl.closest('button, [role="button"]');
      if (labelBtn && runHost.contains(labelBtn) && isElementVisible(labelBtn) && isNonMenuActionButton(labelBtn)) {
        return labelBtn;
      }
    }
    // querySelectorAllのDOM出現順でaria-haspopupメニューボタンを誤選択しないよう段階探索
    const prioritySelectors = [
      'button.ctrl-enter-submits, button.cmd-enter-submits, button.meta-enter-submits',
      'button[ms-button].ms-button-primary:not([aria-haspopup]), button[ms-button].ms-button-primary[aria-haspopup="false"], button.ms-button-primary:not([aria-haspopup]), button.ms-button-primary[aria-haspopup="false"]',
      'button:not([aria-haspopup]), [role="button"]:not([aria-haspopup])',
      'button[aria-haspopup="false"], [role="button"][aria-haspopup="false"]',
      'button, [role="button"]',
    ];
    for (const sel of prioritySelectors) {
      const candidates = runHost.querySelectorAll(sel);
      for (const cand of candidates) {
        if (isElementVisible(cand)) return cand;
      }
    }
    return runHost;
  }

  function findPromptRunButton() {
    const pickFirstVisibleActionButton = (selectorList) => {
      for (const sel of selectorList) {
        const buttons = document.querySelectorAll(sel);
        let fallbackBtn = null;
        for (const btn of buttons) {
          if (btn.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(btn) || isGeminiMicActionButton(btn)) continue;
          if (isNonMenuActionButton(btn)) {
            return btn;
          }
          if (!fallbackBtn) fallbackBtn = btn;
        }
        if (fallbackBtn) return fallbackBtn;
      }
      return null;
    };
    const highPrioritySelectors = [
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button.ctrl-enter-submits, ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button.cmd-enter-submits, ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button.meta-enter-submits',
      'ms-prompt-box ms-run-button.composer-send-button button.ctrl-enter-submits, ms-prompt-box ms-run-button.composer-send-button button.cmd-enter-submits, ms-prompt-box ms-run-button.composer-send-button button.meta-enter-submits',
      'ms-run-button.composer-send-button button.ctrl-enter-submits, ms-run-button.composer-send-button button.cmd-enter-submits, ms-run-button.composer-send-button button.meta-enter-submits',
      'ms-run-button button.ctrl-enter-submits, ms-run-button button.cmd-enter-submits, ms-run-button button.meta-enter-submits',
      'ms-prompt-box button.ctrl-enter-submits, ms-prompt-box button.cmd-enter-submits, ms-prompt-box button.meta-enter-submits',
    ];
    const highPriorityHit = pickFirstVisibleActionButton(highPrioritySelectors);
    if (highPriorityHit) return highPriorityHit;
    // aria-label/type=submitを持たない最新AI StudioのRunボタンを優先度順に子ラベルから特定する
    const runLabelSelectors = [
      'ms-prompt-box ms-run-button.composer-send-button .run-button-label',
      'ms-run-button.composer-send-button .run-button-label',
      'ms-prompt-box ms-run-button .run-button-label',
      'ms-prompt-box .composer-send-button .run-button-label',
      'ms-prompt-box .run-button-label',
      'ms-run-button .run-button-label',
    ];
    for (const labelSel of runLabelSelectors) {
      const runLabels = document.querySelectorAll(labelSel);
      for (const lbl of runLabels) {
        const btn = lbl.closest && lbl.closest('button, [role="button"]');
        if (!btn || btn.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(btn) || isGeminiMicActionButton(btn) || !isNonMenuActionButton(btn)) continue;
        return btn;
      }
    }
    const selectors = [
      'ms-prompt-box ms-run-button.composer-send-button button[ms-button].ms-button-primary, ms-prompt-box ms-run-button.composer-send-button button.ms-button-primary',
      'ms-run-button.composer-send-button button[ms-button].ms-button-primary, ms-run-button.composer-send-button button.ms-button-primary',
      'ms-prompt-box ms-run-button.composer-send-button button, ms-prompt-box ms-run-button.composer-send-button [role="button"]',
      'ms-run-button.composer-send-button button, ms-run-button.composer-send-button [role="button"]',
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button button, ms-prompt-renderer ms-chunk-editor footer ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-renderer ms-chunk-editor footer ms-run-button button, ms-prompt-renderer ms-chunk-editor footer ms-run-button [role="button"]',
      'ms-prompt-renderer ms-prompt-box ms-run-button button, ms-prompt-renderer ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-input-wrapper ms-run-button button, ms-prompt-input-wrapper ms-run-button [role="button"]',
      'ms-prompt-box ms-run-button button, ms-prompt-box ms-run-button [role="button"]',
      'ms-prompt-box .composer-send-button button, ms-prompt-box .composer-send-button [role="button"]',
      'ms-prompt-renderer ms-run-button button, ms-chunk-editor ms-run-button button, ms-run-button button, ms-run-button [role="button"]',
      'ms-prompt-box button[type="submit"], ms-prompt-input-wrapper button[type="submit"], ms-chunk-editor button[type="submit"]',
      'input-area-v2 .send-button-container button.send-button',
      'input-area-v2 .send-button-container button, input-area-v2 .send-button-container [role="button"]',
      'input-area-v2 button.send-button, input-area-v2 button.stop, input-area-v2 button.stop-button',
      'input-area-v2 [data-test-id="send-button"], input-area-v2 [data-test-id="stop-button"]',
      'input-container .send-button-container button.send-button, input-container .send-button-container button, input-container .send-button-container [role="button"]',
      'input-container button.send-button, input-container button.stop, input-container button.stop-button',
      'input-container [data-test-id="send-button"], input-container [data-test-id="stop-button"]',
      '.input-area-container .send-button-container button, .input-area-container button.send-button',
      '.send-button-container button.send-button, .send-button-container button, .send-button-container [role="button"]',
      'button.send-button',
      'input-area-v2 button[aria-label*="プロンプトを送信"], input-area-v2 button[aria-label*="送信"], input-area-v2 button[aria-label*="Send message" i], input-area-v2 button[aria-label*="Send prompt" i], input-area-v2 button[aria-label="Send" i], input-container button[aria-label*="プロンプトを送信"], input-container button[aria-label*="送信"], input-container button[aria-label*="Send message" i], input-container button[aria-label*="Send prompt" i], input-container button[aria-label="Send" i], .input-area-container button[aria-label*="プロンプトを送信"], .input-area-container button[aria-label*="送信"], .input-area-container button[aria-label*="Send message" i], .input-area-container button[aria-label*="Send prompt" i], .input-area-container button[aria-label="Send" i]',
    ];
    const matched = pickFirstVisibleActionButton(selectors);
    if (matched) return matched;
    const isIconVisible = (icon, hostBtn) => (
      typeof isIconElementVisible === 'function' ? isIconElementVisible(icon, hostBtn) : isElementVisible(icon)
    );
    const composerBtns = document.querySelectorAll('input-area-v2 button, input-area-v2 [role="button"], input-container button, input-container [role="button"], .input-area-container button, .input-area-container [role="button"]');
    for (const btn of composerBtns) {
      if (btn.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(btn) || isGeminiMicActionButton(btn) || !isNonMenuActionButton(btn)) continue;
      const sendIcon = btn.querySelector('mat-icon[fonticon="send"], mat-icon[data-mat-icon-name="send"], mat-icon[fonticon="stop"], mat-icon[data-mat-icon-name="stop"], .send-button-icon');
      if (sendIcon && isIconVisible(sendIcon, btn)) return btn;
    }
    return null;
  }

  function findOutermostPromptComposer(el) {
    if (!el || typeof el.closest !== 'function') return null;
    // footerやラッパー兄弟の添付を取りこぼさないよう最外コンポーザを取得
    let best = null;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      if (cur.matches && cur.matches('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav, #chat-history, infinite-scroller[data-test-id="chat-history-container"]')) break;
      if (
        cur.matches &&
        cur.matches('footer, ms-prompt-input-wrapper, ms-prompt-box, input-container, input-area-v2, .input-area-container, .text-input-field, rich-textarea') &&
        isElementVisible(cur)
      ) {
        best = cur;
      }
      cur = cur.parentElement;
    }
    if (best) return best;
    const fallback = el.closest('form, ms-chunk-editor, ms-prompt-renderer');
    if (
      fallback &&
      !fallback.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav') &&
      (!fallback.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || fallback.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(fallback)
    ) {
      return fallback;
    }
    return null;
  }

  function collectPromptContainers(runBtn) {
    const containers = [];
    const addContainer = (node) => {
      if (!node || node.nodeType !== 1 || !isElementVisible(node)) return;
      if (!containers.includes(node)) {
        containers.push(node);
      }
    };
    const fromRun = findOutermostPromptComposer(runBtn);
    addContainer(fromRun);
    const inputEl = findPromptInputElement();
    if (inputEl) {
      const fromInput = findOutermostPromptComposer(inputEl);
      addContainer(fromInput || inputEl.parentElement || inputEl);
    }
    // Runボタンと入力欄が別コンテナへ分離したUIでも両方を検査できるよう上位コンポーザを補完
    const anchor = runBtn || inputEl;
    if (anchor && typeof anchor.closest === 'function') {
      const sharedComposer = anchor.closest('form, ms-chunk-editor, ms-prompt-renderer, input-container, input-area-v2');
      if (
        sharedComposer &&
        !sharedComposer.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, bard-sidenav') &&
        (!sharedComposer.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || sharedComposer.matches('input-container, input-area-v2, .input-area-container') || sharedComposer.closest('input-container, input-area-v2, .input-area-container'))
      ) {
        addContainer(sharedComposer);
      }
    }
    return { containers, inputEl };
  }

  function resolvePromptContainer(runBtn) {
    const { containers } = collectPromptContainers(runBtn);
    return containers.length ? containers[0] : null;
  }

  function isComposerInputCandidate(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.closest(COMPOSER_EXCLUDED_SELECTOR)) {
      return false;
    }
    if (el.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !el.closest('input-area-v2, .input-area-container, input-container')) {
      return false;
    }
    // Quillの非表示クリップボード用補助要素をプロンプト入力欄と誤認しない
    if (el.matches('.ql-clipboard') || el.closest('.ql-clipboard')) {
      return false;
    }
    // .ql-editor内の<p>等(親継承でisContentEditable)を独立入力欄と誤認しない
    const parentEditable = el.parentElement && typeof el.parentElement.closest === 'function'
      ? el.parentElement.closest('.ql-editor, [contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"]')
      : null;
    if (parentEditable && !el.hasAttribute('contenteditable') && el.getAttribute('role') !== 'textbox') {
      return false;
    }
    return isElementVisible(el) && isEditableInputElement(el);
  }

  function collectPromptInputElements(containers, directInputEl) {
    const rawCandidates = [];
    const addCandidate = (el) => {
      const normalized = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
      if (isComposerInputCandidate(normalized) && !rawCandidates.includes(normalized)) {
        rawCandidates.push(normalized);
      }
    };
    addCandidate(directInputEl);
    // OSペースト先のactiveElementが別ラッパー下にあってもテキストを捕捉する
    if (document.activeElement && document.activeElement.nodeType === 1) {
      addCandidate(document.activeElement);
    }
    for (const box of containers) {
      const found = box.querySelectorAll('textarea, input, [contenteditable], [role="textbox"]');
      for (const el of found) {
        addCandidate(el);
      }
    }
    // 親ラッパーと内側入力要素の二重カウントを防ぐため最内側の要素のみ残す
    return rawCandidates.filter((el) => !rawCandidates.some((other) => other !== el && el.contains(other)));
  }

  function isEditableInputElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || el.readOnly || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-readonly') === 'true') {
      return false;
    }
    if (el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard'))) {
      return false;
    }
    if (
      el.getAttribute('tabindex') === '-1' &&
      el.getAttribute('role') !== 'textbox' &&
      !(el.classList && el.classList.contains('ql-editor')) &&
      el.closest &&
      el.closest('rich-textarea')
    ) {
      return false;
    }
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA') return true;
    // .ql-editor未水和のrich-textareaホストを入力可能と誤認しない
    if (tag === 'RICH-TEXTAREA' && !el.isContentEditable) return false;
    const ceAttr = el.getAttribute('contenteditable');
    const ce = typeof ceAttr === 'string' ? ceAttr.trim().toLowerCase() : null;
    if (ce === 'false') return false;
    if (el.isContentEditable || ce === '' || ce === 'true' || ce === 'plaintext-only') return true;
    return el.getAttribute('role') === 'textbox';
  }

  function canTriggerKeyboardSubmit(ev) {
    const rawTarget = ev && ev.target
      ? (ev.target.nodeType === 3 ? ev.target.parentElement : (ev.target.nodeType === 1 ? ev.target : document.activeElement))
      : document.activeElement;
    const target = typeof resolvePromptEditableTarget === 'function'
      ? resolvePromptEditableTarget(rawTarget)
      : rawTarget;
    if (!isEditableInputElement(target)) return false;
    const visibleButtons = Array.from(document.querySelectorAll('ms-run-button')).filter((el) => isElementVisible(el));
    if (visibleButtons.length > 0 && visibleButtons.every((btn) => isRunButtonDisabled(btn))) {
      return false;
    }
    if (!visibleButtons.length) {
      const geminiButtons = Array.from(
        document.querySelectorAll('input-area-v2 .send-button-container button, input-container .send-button-container button, .input-area-container .send-button-container button, .send-button-container button.send-button, button.send-button, [data-test-id="send-button"], [data-test-id="stop-button"]')
      ).filter((el) => isElementVisible(el) && !isGeminiMicActionButton(el));
      if (geminiButtons.length > 0 && geminiButtons.every((btn) => isRunButtonDisabled(btn))) {
        return false;
      }
    }
    return true;
  }

  function pickComposerInputFromBox(box) {
    if (!box || box.nodeType !== 1) return null;
    // DOM出現順で親ラッパーのrole="textbox"より内側.ql-editorを優先するため段階探索
    const preferredSelectors = [
      'textarea[formcontrolname="promptText"]',
      '.textarea-row .text-wrapper textarea, .textarea-row textarea',
      'textarea.cdk-textarea-autosize',
      'rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard), rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      '.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      'rich-textarea [contenteditable="true"]:not(.ql-clipboard), rich-textarea [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea [role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
    ];
    for (const sel of preferredSelectors) {
      const preferred = box.querySelectorAll(sel);
      for (const el of preferred) {
        if (isComposerInputCandidate(el)) return el;
      }
    }
    const inputs = box.querySelectorAll('textarea, [contenteditable="true"]:not(.ql-clipboard), [contenteditable=""]:not(.ql-clipboard), [contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), [role="textbox"]:not(.ql-clipboard)');
    for (const el of inputs) {
      if (isComposerInputCandidate(el)) return el;
    }
    if (isComposerInputCandidate(box)) return box;
    return null;
  }

  function findPromptInputElement(preferredRoot) {
    if (
      preferredRoot &&
      preferredRoot.nodeType === 1 &&
      !preferredRoot.closest(COMPOSER_EXCLUDED_SELECTOR) &&
      (!preferredRoot.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') || preferredRoot.closest('input-area-v2, .input-area-container, input-container')) &&
      isElementVisible(preferredRoot)
    ) {
      const direct = pickComposerInputFromBox(preferredRoot);
      if (direct) return direct;
    }
    // querySelectorAllのDOM出現順ではなく具象セレクタの優先順位で探索
    const boxSelectors = [
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-box',
      'ms-prompt-renderer ms-chunk-editor footer ms-prompt-input-wrapper',
      'ms-prompt-renderer ms-prompt-box',
      'ms-prompt-input-wrapper',
      'ms-prompt-box',
      'ms-autosize-textarea',
      'input-area-v2 .input-area-container rich-textarea',
      'input-area-v2 .text-input-field rich-textarea',
      'input-area-v2 rich-textarea',
      'input-area-v2 .input-area-container',
      'input-area-v2',
      'input-container rich-textarea',
      'input-container',
      '.input-area-container.is-zero-state',
      '.input-area-container',
      '.text-input-field rich-textarea',
      '.text-input-field',
      'rich-textarea',
      'footer',
      'ms-chunk-editor',
      'ms-prompt-renderer',
      'form',
    ];
    for (const boxSel of boxSelectors) {
      const boxes = document.querySelectorAll(boxSel);
      for (const box of boxes) {
        if (box.closest(COMPOSER_EXCLUDED_SELECTOR) || !isElementVisible(box)) continue;
        if (box.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !box.closest('input-area-v2, .input-area-container, input-container')) continue;
        const found = pickComposerInputFromBox(box);
        if (found) return found;
      }
    }
    if (document.activeElement && document.activeElement.nodeType === 1) {
      const activeCandidate = typeof resolvePromptEditableTarget === 'function'
        ? resolvePromptEditableTarget(document.activeElement)
        : document.activeElement;
      if (isComposerInputCandidate(activeCandidate)) {
        return activeCandidate;
      }
    }
    const preferredFallbacks = document.querySelectorAll(
      'textarea[formcontrolname="promptText"], ms-prompt-box .textarea-row .text-wrapper textarea, ms-prompt-box textarea, rich-textarea .ql-editor[contenteditable="true"]:not(.ql-clipboard), rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), rich-textarea .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)'
    );
    for (const el of preferredFallbacks) {
      if (isComposerInputCandidate(el)) return el;
    }
    const fallbackInputs = document.querySelectorAll('footer textarea, textarea, [role="textbox"], [contenteditable]');
    for (const el of fallbackInputs) {
      if (isComposerInputCandidate(el)) {
        return el;
      }
    }
    return null;
  }
