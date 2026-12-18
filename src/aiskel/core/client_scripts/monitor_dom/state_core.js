  const ZERO_CLIP_RE = /^rect\(\s*0(?:px)?(?:,\s*|\s+)0(?:px)?(?:,\s*|\s+)0(?:px)?(?:,\s*|\s+)0(?:px)?\s*\)$/i;
  const HIDDEN_CLIP_PATH_RE = /^inset\(\s*(?:50|100)%(?:\s+(?:50|100)%){0,3}\s*\)$/i;

  function isStyleOpacityOrClipHidden(style) {
    if (!style || style.display === 'contents') return false;
    const op = (style.opacity === '' || style.opacity == null) ? 1 : parseFloat(style.opacity);
    if (!Number.isNaN(op) && op <= 0.01) return true;
    if (style.clip && ZERO_CLIP_RE.test(String(style.clip).trim())) return true;
    if (style.clipPath && HIDDEN_CLIP_PATH_RE.test(String(style.clipPath).trim())) return true;
    return false;
  }

  function hasVisuallyHiddenAncestor(el) {
    // 非継承のopacity:0やclipで親側が隠すUI要素を可視扱いしない
    let anc = el && el.parentElement;
    while (anc && anc.nodeType === 1 && anc !== document.documentElement) {
      const ancStyle = window.getComputedStyle(anc);
      if (ancStyle && (ancStyle.display === 'none' || isStyleOpacityOrClipHidden(ancStyle))) {
        return true;
      }
      anc = anc.parentElement;
    }
    return false;
  }

  function isElementVisible(el) {
    if (!el || !el.isConnected) return false;
    // スクリーンリーダー用隠し領域・ライブアナウンサー・Quillクリップボードを不可視扱い
    if (el.closest('[hidden], [aria-hidden="true"], .cdk-visually-hidden, .cdk-live-announcer-element, .sr-only, .visually-hidden, .ql-clipboard')) return false;
    const style = window.getComputedStyle(el);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') {
      return false;
    }
    if (isStyleOpacityOrClipHidden(style) || hasVisuallyHiddenAncestor(el)) return false;
    // display:contents/inlineは自身Rectが0でも子要素・子テキストで可視性を判定
    if (style.display === 'contents') {
      for (let child = el.firstChild; child; child = child.nextSibling) {
        if (child.nodeType === 1 && isElementVisible(child)) return true;
        if (child.nodeType === 3 && (child.nodeValue || '').trim() && typeof document.createRange === 'function') {
          try {
            const range = document.createRange();
            range.selectNodeContents(child);
            const textRect = range.getBoundingClientRect();
            if (textRect.width > 0 && textRect.height > 0) return true;
          } catch (_e) {}
        }
      }
      return false;
    }
    const rects = el.getClientRects();
    if (rects && rects.length > 0) {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) return true;
    }
    if (style.display === 'inline') {
      for (let child = el.firstElementChild; child; child = child.nextElementSibling) {
        if (isElementVisible(child)) return true;
      }
    }
    return false;
  }

  function isIconElementVisible(icon, stopAtEl) {
    if (!icon || !icon.isConnected) return false;
    // mat-icon等はaria-hidden="true"を標準付与するため装飾アイコン自体のaria-hiddenのみ除外
    const isDecorativeIcon = Boolean(
      icon.matches &&
      icon.matches('mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols')
    );
    if (!isDecorativeIcon) {
      return isElementVisible(icon);
    }
    let cur = icon;
    while (cur && cur.nodeType === 1) {
      if (cur.hasAttribute && cur.hasAttribute('hidden')) return false;
      if (cur !== icon && cur.getAttribute && cur.getAttribute('aria-hidden') === 'true') return false;
      if (cur.matches && cur.matches('.cdk-visually-hidden, .cdk-live-announcer-element, .sr-only, .visually-hidden, .ql-clipboard')) {
        return false;
      }
      const st = window.getComputedStyle(cur);
      if (!st || st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || isStyleOpacityOrClipHidden(st)) {
        return false;
      }
      if (cur === stopAtEl) break;
      cur = cur.parentElement;
    }
    return true;
  }

  function isButtonNodeDisabled(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.disabled || (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled'))) {
      return true;
    }
    const ariaDisabled = typeof el.getAttribute === 'function'
      ? (el.getAttribute('aria-disabled') || '').trim().toLowerCase()
      : '';
    if (ariaDisabled === 'true') return true;
    if (el.classList && (el.classList.contains('mat-mdc-button-disabled') || el.classList.contains('ms-button-disabled'))) {
      return ariaDisabled !== 'false';
    }
    return false;
  }

  function isRunButtonDisabled(runButton) {
    if (!runButton || !isElementVisible(runButton)) return true;
    if (isButtonNodeDisabled(runButton)) {
      return true;
    }
    // 複数ボタンを持つms-run-buttonでも送信ボタン本体の有効状態を評価する
    const innerBtn = typeof findSubmitButtonInRunHost === 'function'
      ? findSubmitButtonInRunHost(runButton)
      : (typeof runButton.querySelector === 'function' ? runButton.querySelector('button, [role="button"]') : null);
    if (innerBtn && innerBtn !== runButton) {
      return !isElementVisible(innerBtn) || isButtonNodeDisabled(innerBtn);
    }
    // ホスト内にbutton要素があるのに可視ボタンが無い状態を有効と誤判定しない
    const isSelfButton = Boolean(runButton.matches && runButton.matches('button, [role="button"]'));
    if (!isSelfButton && typeof runButton.querySelector === 'function') {
      const anyInnerBtn = runButton.querySelector('button, [role="button"]');
      if (anyInnerBtn && (!isElementVisible(anyInnerBtn) || isButtonNodeDisabled(anyInnerBtn))) {
        return true;
      }
    }
    return false;
  }

  function parseThreadLocation(rawUrl) {
    try {
      const u = new URL(rawUrl || window.location.href);
      const isGeminiHost = (u.hostname || '').toLowerCase() === 'gemini.google.com';
      let rawPath = (u.pathname || '/').replace(/\/+$/, '') || '/';
      let accountPrefix = '';
      const uMatch = /^\/u\/(\d+)(?=\/|$)/.exec(rawPath);
      if (uMatch) {
        accountPrefix = '/u/' + uMatch[1];
        rawPath = rawPath.slice(accountPrefix.length) || '/';
      }
      const preAppPath = rawPath;
      rawPath = rawPath.replace(/^\/app(?=\/|$)/, '') || '/';
      const authUser = (u.searchParams.get('authuser') || '').trim().toLowerCase();
      const isNewChat = isGeminiHost
        ? (preAppPath === '/' || preAppPath === '/app')
        : (rawPath === '/' || rawPath === '/prompts' || rawPath === '/prompts/new_chat');
      const isPromptRoute = isNewChat || (
        isGeminiHost
          ? (preAppPath.startsWith('/app/') || preAppPath.startsWith('/gem/'))
          : rawPath.startsWith('/prompts/')
      );
      return {
        origin: u.origin,
        accountPrefix,
        authUser,
        normalizedPath: rawPath,
        isNewChat,
        isPromptRoute,
        threadKey: isNewChat ? '__NEW_CHAT__' : rawPath,
      };
    } catch (_e) {
      return null;
    }
  }

  function isNewChatUrl(rawUrl) {
    const loc = parseThreadLocation(rawUrl);
    return Boolean(loc && loc.isNewChat);
  }

  const MS_USER_TURN_SELECTOR = '.user-turn, .user-prompt-container, ms-prompt-chunk.user-prompt, [data-turn-role="User"]';
  const MS_MODEL_TURN_SELECTOR = '.agent-turn, .model-turn, .model-prompt-container, [data-turn-role="Model"]';
  const MS_ANY_TURN_SELECTOR = MS_USER_TURN_SELECTOR + ', ' + MS_MODEL_TURN_SELECTOR;
  const MS_TURN_EXCLUDED_ANCESTOR_SELECTOR = [
    'ms-prompt-box',
    'ms-prompt-input-wrapper',
    'ms-system-instructions',
    'ms-run-settings',
    'ms-prompt-options',
    'ms-model-selector',
    'ms-header',
    'ms-toolbar',
    'user-query',
    'model-response',
    'bard-sidenav',
    'header',
    'nav',
    'aside',
    'footer',
    '[role="dialog"]',
    '[data-aiskel-ui="true"]',
  ].join(', ');

  function isMsUserTurnElement(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (typeof turn.matches === 'function' && turn.matches(MS_USER_TURN_SELECTOR)) {
      return true;
    }
    return Boolean(typeof turn.querySelector === 'function' && turn.querySelector(MS_USER_TURN_SELECTOR));
  }

  function isMsModelTurnElement(turn) {
    if (!turn || turn.nodeType !== 1) return false;
    if (typeof turn.matches === 'function' && turn.matches(MS_MODEL_TURN_SELECTOR)) {
      return true;
    }
    return Boolean(typeof turn.querySelector === 'function' && turn.querySelector(MS_MODEL_TURN_SELECTOR));
  }

  function collectMsChatTurnNodes() {
    const msTurns = Array.from(document.querySelectorAll('ms-chat-turn')).filter(
      (el) =>
        !el.closest(MS_TURN_EXCLUDED_ANCESTOR_SELECTOR) &&
        !(el.parentElement && el.parentElement.closest('ms-chat-turn'))
    );
    if (msTurns.length) return msTurns;
    // Gemini画面で汎用クラスがgetTurnContext()を乗っ取るのを防ぐ
    if (typeof hasGeminiDomElements === 'function' && hasGeminiDomElements()) {
      return [];
    }
    // ラッパー構成の変化に依存せずAI Studio固有のロール/ターン要素を直接収集する
    return Array.from(document.querySelectorAll(MS_ANY_TURN_SELECTOR)).filter(
      (el) =>
        !el.closest(MS_TURN_EXCLUDED_ANCESTOR_SELECTOR) &&
        !(el.parentElement && el.parentElement.closest(MS_ANY_TURN_SELECTOR))
    );
  }

  function hasExistingChatTurns() {
    const allTurns = collectMsChatTurnNodes();
    for (const turn of allTurns) {
      if (isMsUserTurnElement(turn) || isMsModelTurnElement(turn)) {
        return true;
      }
      if ((turn.textContent || '').trim()) {
        return true;
      }
      if (
        typeof turn.querySelector === 'function' &&
        turn.querySelector('ms-text-chunk, ms-prompt-chunk, .turn-content, .chat-turn-container, .markdown-main-panel, message-content')
      ) {
        return true;
      }
    }
    // 仮想スクロール等で中身が一時空でもexchange要素が存在すれば既存会話ありとみなす
    const exchanges = document.querySelectorAll('.chat-turn-exchange');
    for (const ex of exchanges) {
      if (ex.closest(MS_TURN_EXCLUDED_ANCESTOR_SELECTOR + ', [hidden]')) continue;
      return true;
    }
    const geminiRoot = typeof getGeminiChatHistoryRoot === 'function' ? getGeminiChatHistoryRoot() : document;
    const geminiTurns = geminiRoot.querySelectorAll('user-query, model-response');
    for (const turn of geminiTurns) {
      if (turn.closest('[data-aiskel-ui="true"]')) continue;
      if (
        (turn.textContent || '').trim() ||
        turn.querySelector('.markdown-main-panel, message-content, .query-text, .user-query-container, .response-container')
      ) {
        return true;
      }
    }
    return false;
  }

  function isChatConversationEmpty() {
    // 既存スレッドのSPA履歴描画完了前に空チャットと誤判定するのを防ぐためURLパスも検証
    if (!isNewChatUrl(window.location.href)) return false;
    if (isInferring()) return false;
    const loaders = document.querySelectorAll('ms-chat-loading-indicator, .thinking-progress-icon');
    for (const loader of loaders) {
      if (isElementVisible(loader)) return false;
    }
    if (hasExistingChatTurns()) return false;
    const msSessionRoots = document.querySelectorAll('ms-chat-session .chat-session-content, ms-chat-session');
    for (const msSessionRoot of msSessionRoots) {
      if (msSessionRoot.closest('[data-aiskel-ui="true"]')) continue;
      const sessionSpinners = msSessionRoot.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"]');
      for (const sp of sessionSpinners) {
        if (sp.closest('ms-prompt-box, ms-prompt-input-wrapper, footer, [data-aiskel-ui="true"]')) continue;
        if (isElementVisible(sp)) return false;
      }
    }
    const geminiRoot = typeof getGeminiChatHistoryRoot === 'function' ? getGeminiChatHistoryRoot() : document;
    if (geminiRoot !== document) {
      const historySpinners = geminiRoot.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"]');
      for (const sp of historySpinners) {
        if (sp.closest('input-area-v2, .input-area-container, input-container, [data-aiskel-ui="true"]')) continue;
        if (isElementVisible(sp)) return false;
      }
    }
    return true;
  }

  const STOP_BUTTON_LABEL_RE = /(?:^|\b)(?:stop|cancel|abort|interrupt)(?:\b|$)|停止|中止|中断|キャンセル/i;
  const RUN_BUTTON_LABEL_RE = /(?:^|\b)(?:run|send|submit)(?:\b|$)|送信|実行/i;

  function isSvgStopOrSpinnerIcon(svgEl, allowRectStop = true) {
    if (!svgEl || !isElementVisible(svgEl)) return false;
    const cls = typeof svgEl.className === 'string'
      ? svgEl.className
      : ((svgEl.className && svgEl.className.baseVal) || '');
    if (/\b(?:spin|spinner|loading|progress)\b/i.test(cls)) {
      return true;
    }
    if (!allowRectStop) return false;
    // 送信矢印SVGとの誤認を防ぐためpath等を含まない純粋な四角形のみStopアイコンと判定
    const hasRect = Boolean(svgEl.querySelector('rect'));
    const hasArrowShape = Boolean(svgEl.querySelector('path, polygon, polyline, line'));
    return hasRect && !hasArrowShape;
  }

  function hasRunButtonStopSignal(runBtn, runHost) {
    const host = runHost || (runBtn && typeof runBtn.closest === 'function'
      ? (runBtn.closest('ms-run-button') || runBtn)
      : null);
    if (!host || !isElementVisible(host)) return false;
    const targets = [];
    if (runBtn && isElementVisible(runBtn)) targets.push(runBtn);
    if (host !== runBtn) targets.push(host);
    for (const el of targets) {
      if (el.matches && el.matches('.stop, .stop-button, [data-test-id*="stop"]')) {
        return true;
      }
      const attrs = [
        el.getAttribute('aria-label') || '',
        el.getAttribute('title') || '',
        el.getAttribute('mattooltip') || '',
        el.getAttribute('data-tooltip') || '',
      ];
      for (const val of attrs) {
        if (val && STOP_BUTTON_LABEL_RE.test(val)) return true;
      }
    }
    const stopIcons = host.querySelectorAll('.stop-icon');
    for (const stopIcon of stopIcons) {
      if (isIconElementVisible(stopIcon, host)) return true;
    }
    const icons = host.querySelectorAll('span.material-symbols-outlined, mat-icon');
    for (const icon of icons) {
      if (!isIconElementVisible(icon, host)) continue;
      const iconText = (icon.textContent || '').trim().toLowerCase();
      const fontIcon = (icon.getAttribute('fonticon') || icon.getAttribute('data-mat-icon-name') || '').trim().toLowerCase();
      if (
        iconText === 'progress_activity' || iconText === 'stop' || iconText === 'stop_circle' || iconText === 'cancel' ||
        fontIcon === 'progress_activity' || fontIcon === 'stop' || fontIcon === 'stop_circle' || fontIcon === 'cancel'
      ) {
        return true;
      }
    }
    const progressNodes = host.querySelectorAll('mat-spinner, mat-progress-spinner, [role="progressbar"], .thinking-progress-icon.in-progress');
    for (const node of progressNodes) {
      if (isElementVisible(node)) return true;
    }
    let hasVisibleRunLabelEl = false;
    const runLabelEls = host.querySelectorAll('.run-button-label');
    for (const el of runLabelEls) {
      if (!isElementVisible(el)) continue;
      const txt = (el.textContent || '').trim();
      if (!txt) continue;
      if (STOP_BUTTON_LABEL_RE.test(txt)) return true;
      // 経過秒数や進行中ラベルで<rect>停止SVG検知を誤抑止しないようRun/送信語に限定
      if (RUN_BUTTON_LABEL_RE.test(txt)) {
        hasVisibleRunLabelEl = true;
      }
    }
    if (runBtn && isElementVisible(runBtn)) {
      const btnText = (runBtn.textContent || '').trim();
      if (btnText && STOP_BUTTON_LABEL_RE.test(btnText)) return true;
    }
    // Run/送信ラベルが明示されている場合、ショートカット枠線等の<rect>SVGによるStop誤認のみ抑止しスピナーは維持
    const explicitRunLabel = hasVisibleRunLabelEl || targets.some((el) => {
      const lbl = [el.getAttribute('aria-label') || '', el.getAttribute('title') || '', el.textContent || ''].join(' ');
      return RUN_BUTTON_LABEL_RE.test(lbl);
    });
    const svgs = host.querySelectorAll('svg');
    for (const svg of svgs) {
      if (isSvgStopOrSpinnerIcon(svg, !explicitRunLabel)) return true;
    }
    return false;
  }

  function isSendableRunButton(runBtn, runHost) {
    if (!runBtn || !runHost) return false;
    if (isRunButtonDisabled(runHost) || isRunButtonDisabled(runBtn)) return false;
    return !hasRunButtonStopSignal(runBtn, runHost);
  }

  function getTurnContext() {
    const msTurns = collectMsChatTurnNodes();
    if (msTurns.length) {
      let userTurnCount = 0;
      let lastUserIndex = -1;
      const userTurns = [];
      for (let i = 0; i < msTurns.length; i += 1) {
        if (isMsUserTurnElement(msTurns[i])) {
          userTurnCount += 1;
          lastUserIndex = i;
          userTurns.push(msTurns[i]);
        }
      }
      const modelTurns = [];
      const modelIndices = [];
      for (let i = lastUserIndex + 1; i < msTurns.length; i += 1) {
        if (isMsModelTurnElement(msTurns[i])) {
          modelTurns.push(msTurns[i]);
          modelIndices.push(i);
        }
      }
      return { userTurnCount, userTurns, modelTurns, modelIndices };
    }
    const historyRoot = getGeminiChatHistoryRoot();
    const geminiTurns = Array.from(historyRoot.querySelectorAll('user-query, model-response'))
      .filter((el) => !el.closest('[data-aiskel-ui="true"]') && !(el.parentElement && el.parentElement.closest('user-query, model-response')));
    let userTurnCount = 0;
    let lastUserIndex = -1;
    const userTurns = [];
    for (let i = 0; i < geminiTurns.length; i += 1) {
      if (geminiTurns[i].matches('user-query')) {
        userTurnCount += 1;
        lastUserIndex = i;
        userTurns.push(geminiTurns[i]);
      }
    }
    const modelTurns = [];
    const modelIndices = [];
    for (let i = lastUserIndex + 1; i < geminiTurns.length; i += 1) {
      if (geminiTurns[i].matches('model-response')) {
        modelTurns.push(geminiTurns[i]);
        modelIndices.push(i);
      }
    }
    return { userTurnCount, userTurns, modelTurns, modelIndices };
  }

  function isInferring(options) {
    // ファイル添付等の他スピナー誤検知を防ぐためms-run-button配下の停止/スピナー表示に限定して判定
    const runHosts = document.querySelectorAll('ms-run-button');
    for (const host of runHosts) {
      if (!isElementVisible(host)) continue;
      const innerBtn = typeof findSubmitButtonInRunHost === 'function'
        ? findSubmitButtonInRunHost(host)
        : host.querySelector('button, [role="button"]');
      if (hasRunButtonStopSignal(innerBtn || host, host)) {
        return true;
      }
    }
    // 思考フェーズから本応答への遷移途切れで早期確定しないよう進行中思考・プログレスも継続扱い
    const ctx = getTurnContext();
    for (const turn of ctx.modelTurns) {
      if (!turn || turn.nodeType !== 1) continue;
      if (turn.matches && turn.matches('model-response')) continue;
      if (!((turn.matches && turn.matches('ms-chat-turn')) || isMsModelTurnElement(turn))) continue;
      const thinkingNodes = turn.querySelectorAll(
        '.thinking-progress-icon.in-progress, ms-chat-loading-indicator, mat-spinner, mat-progress-spinner, [role="progressbar"], [data-streaming="true"]'
      );
      for (const el of thinkingNodes) {
        if (isElementVisible(el) && !el.closest('[data-aiskel-ui="true"]')) return true;
      }
    }
    return isGeminiModelTurnInferring(ctx, options);
  }
