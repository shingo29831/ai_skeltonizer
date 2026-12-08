  const SIGN_IN_CTA_RE = /^(?:sign[\s-]*in|log[\s-]*in|ログイン|サインイン)(?:\b|$)/i;
  const AUTH_ERROR_TEXT_RE = /\b(?:unauthenticated|not\s+authenticated|authentication\s+(?:failed|required|error)|session\s+expired|sign\s*in\s+(?:required|to\s+continue)|log\s*in\s+(?:required|to\s+continue)|please\s+(?:sign|log)\s*in|failed\s+to\s+authenticate)\b|未認証|認証(?:に失敗|エラー|が必要)|セッションが(?:切れ|無効)|(?:サインイン|ログイン)が必要|再(?:ログイン|サインイン)/i;
  const PERMISSION_ERROR_TEXT_RE = /\b(?:permission\s+denied|do\s+not\s+have\s+(?:permission|access)|don'?t\s+have\s+(?:permission|access)|insufficient\s+permissions?|access\s+denied|unauthorized|forbidden|not\s+authorized|failed\s+to\s+load|unable\s+to\s+load|region\s+is\s+not\s+supported|not\s+available\s+in\s+your\s+(?:country|region))\b|(?:error|status|code|http)\s*[:#]?\s*(?:401|403)\b|\b(?:401|403)\s+(?:unauthorized|forbidden|error)\b|権限がありません|アクセス権がありません|アクセスが拒否|許可されていません|利用権限|読み込みに失敗|読み込めませんでした|お住まいの地域/i;
  const TOS_ERROR_TEXT_RE = /\bterms\s+of\s+service\b|\baccept\s+(?:the\s+)?terms\b|利用規約/i;
  const MODEL_PLACEHOLDER_RE = /^(?:select\s+(?:a\s+)?model|choose\s+(?:a\s+)?model|no\s+models?(?:\s+available)?|loading(?:\s+models?)?\.{0,3}|モデルを選択|モデルを読み込み中\.{0,3}|読み込み中\.{0,3}|-+)$/i;

  function isGeminiReadinessContext() {
    const loc = parseThreadLocation(window.location.href);
    if (loc && loc.origin && loc.origin.toLowerCase().includes('gemini.google.com')) {
      return true;
    }
    if (document.querySelector('ms-account-switcher, ms-model-selector, ms-prompt-box')) {
      return false;
    }
    return Boolean(
      document.querySelector(
        'input-area-v2, infinite-scroller[data-test-id="chat-history-container"], #chat-history, user-query, model-response, bard-mode-switcher, bard-sidenav, rich-textarea, speech-dictation-mic-button, .persistent-mic, .lm-input-redesign, input-container'
      )
    );
  }

  function isAuthRedirectLocation(rawUrl) {
    try {
      const u = new URL(rawUrl || window.location.href);
      const host = (u.hostname || '').toLowerCase();
      if (
        host === 'accounts.google.com' ||
        host.endsWith('.accounts.google.com') ||
        host === 'consent.google.com'
      ) {
        return true;
      }
      const path = (u.pathname || '').toLowerCase();
      return /\/(?:servicelogin|accountchooser|signin|v3\/signin|checkcookie|interactivelogin|oauth|logout)(?:\/|$)/i.test(path);
    } catch (_e) {
      return false;
    }
  }

  function extractVisibleLabelWithoutIcons(el) {
    if (!el || typeof el.cloneNode !== 'function') return '';
    const clone = el.cloneNode(true);
    if (clone && typeof clone.querySelectorAll === 'function') {
      const stripNodes = clone.querySelectorAll(
        'mat-icon, .material-symbols-outlined, .material-icons, .material-icons-outlined, .google-symbols, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [data-aiskel-ui="true"]'
      );
      for (const n of stripNodes) {
        n.remove();
      }
    }
    return ((clone && clone.textContent) || '').replace(/\s+/g, ' ').trim();
  }

  function hasVisibleLoadingIndicator(root) {
    if (!root || !root.isConnected) return false;
    if (root.getAttribute && root.getAttribute('aria-busy') === 'true' && isElementVisible(root)) return true;
    const nodes = root.querySelectorAll(
      'mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [aria-busy="true"], [class*="skeleton"], [class*="shimmer"]'
    );
    for (const node of nodes) {
      if (node.closest('[data-aiskel-ui="true"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden')) continue;
      if (isElementVisible(node)) return true;
    }
    return false;
  }

  function detectAuthOrPermissionError() {
    const signInLinks = document.querySelectorAll(
      'a[href*="accounts.google.com/ServiceLogin"], a[href*="accounts.google.com/AccountChooser"], a[href*="accounts.google.com/v3/signin"], a[href*="accounts.google.com/signin"]'
    );
    for (const link of signInLinks) {
      if (link.closest('ms-chat-turn, ms-prompt-box, user-query, model-response, input-area-v2, input-container, #chat-history, infinite-scroller[data-test-id="chat-history-container"], [data-aiskel-ui="true"]')) continue;
      if (isElementVisible(link)) {
        const msg = extractVisibleLabelWithoutIcons(link) || (link.getAttribute('aria-label') || 'Sign in').trim();
        return { hasError: true, kind: 'sign_in_required', message: msg };
      }
    }
    const ctaCandidates = document.querySelectorAll(
      'ms-account-switcher button, ms-account-switcher a, header button, header a, ms-header button, ms-header a, top-bar-actions button, top-bar-actions a, #gb a, #gb button, [role="banner"] button, [role="banner"] a, [role="dialog"] button, [role="dialog"] a'
    );
    for (const cta of ctaCandidates) {
      if (cta.closest('ms-chat-turn, ms-prompt-box, user-query, model-response, input-area-v2, input-container, #chat-history, infinite-scroller[data-test-id="chat-history-container"], [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(cta)) continue;
      // Material Icon名(login等)の誤検知を防ぐためアイコン要素を除いた文言で判定
      const labels = [
        (cta.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(),
        (cta.getAttribute('title') || '').replace(/\s+/g, ' ').trim(),
        extractVisibleLabelWithoutIcons(cta),
      ];
      for (const label of labels) {
        if (label && SIGN_IN_CTA_RE.test(label)) {
          return { hasError: true, kind: 'sign_in_required', message: label };
        }
      }
    }
    // 会話履歴やプロンプト入力中の文字列を誤検知しないようUI通知領域のみ検査
    const overlaySelector = 'mat-snack-bar-container, .mat-mdc-snack-bar-container, simple-snack-bar, [role="alert"], [role="alertdialog"], mat-dialog-container, .mat-mdc-dialog-container, [role="dialog"]';
    const bannerSelector = 'ms-error-banner, ms-banner, [class*="error-banner"], [class*="permission-error"], [class*="auth-error"], [data-test-id*="error"], .error-message, .error-state';
    const overlays = document.querySelectorAll(overlaySelector);
    for (const el of overlays) {
      if (el.closest('ms-chat-turn, ms-prompt-box, ms-prompt-input-wrapper, user-query, model-response, input-area-v2, input-container, rich-textarea, #chat-history, infinite-scroller[data-test-id="chat-history-container"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (AUTH_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'auth_error', message: text.slice(0, 240) };
      }
      if (PERMISSION_ERROR_TEXT_RE.test(text) || TOS_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'permission_error', message: text.slice(0, 240) };
      }
    }
    const banners = document.querySelectorAll(bannerSelector);
    for (const el of banners) {
      if (el.closest('ms-chat-turn, ms-prompt-box, ms-prompt-input-wrapper, user-query, model-response, input-area-v2, input-container, rich-textarea, #chat-history, infinite-scroller[data-test-id="chat-history-container"], textarea, input, [contenteditable], ms-system-instructions, ms-code-block, pre, code, nav, aside, [role="navigation"], .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(el)) continue;
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text) continue;
      if (AUTH_ERROR_TEXT_RE.test(text)) {
        return { hasError: true, kind: 'auth_error', message: text.slice(0, 240) };
      }
      const isExplicitErrorBanner = !el.matches('ms-banner') || el.matches('[class*="error"], [data-test-id*="error"]');
      if (PERMISSION_ERROR_TEXT_RE.test(text) || (isExplicitErrorBanner && TOS_ERROR_TEXT_RE.test(text))) {
        return { hasError: true, kind: 'permission_error', message: text.slice(0, 240) };
      }
    }
    return { hasError: false, kind: '', message: '' };
  }

  function getAccountAuthState() {
    const loc = parseThreadLocation(window.location.href);
    const isGeminiContext = isGeminiReadinessContext();
    const email = detectLoggedInAccountEmail();
    const allSwitchers = Array.from(document.querySelectorAll('ms-account-switcher')).filter(
      (el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')
    );
    const visibleSwitchers = allSwitchers.filter((el) => isElementVisible(el));
    let isLoading = false;
    let signInRequired = false;
    let hasIdentityUi = false;
    for (const sw of visibleSwitchers) {
      if (hasVisibleLoadingIndicator(sw)) {
        isLoading = true;
      }
      const ctas = sw.querySelectorAll('a[href*="ServiceLogin"], a[href*="AccountChooser"], button, a, [role="button"]');
      for (const cta of ctas) {
        if (!isElementVisible(cta)) continue;
        const visibleText = extractVisibleLabelWithoutIcons(cta);
        const attrLabel = (cta.getAttribute('aria-label') || cta.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
        const labelCandidates = [attrLabel, visibleText];
        if (
          cta.matches('a[href*="ServiceLogin"], a[href*="AccountChooser"], a[href*="v3/signin"]') ||
          labelCandidates.some((lbl) => lbl && SIGN_IN_CTA_RE.test(lbl))
        ) {
          signInRequired = true;
          continue;
        }
        const hasEmailAttr = Boolean(cta.getAttribute('data-email')) || labelCandidates.some((lbl) => /@/.test(lbl));
        const hasAccountLabel = labelCandidates.some((lbl) => /(?:google|account|アカウント|profile|プロフィール)/i.test(lbl));
        const avatarImg = cta.querySelector('img[src]');
        const hasAvatar = Boolean(avatarImg && isElementVisible(avatarImg) && avatarImg.complete !== false);
        if (hasEmailAttr || (hasAccountLabel && (hasAvatar || visibleText.length > 0 || attrLabel.length > 0)) || hasAvatar) {
          hasIdentityUi = true;
        }
      }
    }
    let hasHeaderIdentity = false;
    if (!visibleSwitchers.length) {
      const headerNodes = document.querySelectorAll(
        'header [aria-label*="@"], ms-header [aria-label*="@"], [role="banner"] [aria-label*="@"], top-bar-actions [aria-label*="@"], #gb [aria-label*="@"], a[href*="SignOutOptions"][aria-label*="@"], a[href*="accounts.google.com"][aria-label*="@"], button[aria-label*="Google"][aria-label*="@"], a[aria-label*="Google"][aria-label*="@"], header [data-email*="@"], ms-header [data-email*="@"], top-bar-actions [data-email*="@"], #gb [data-email*="@"]'
      );
      for (const node of headerNodes) {
        if (!node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]') && isElementVisible(node)) {
          hasHeaderIdentity = true;
          break;
        }
      }
      if (!hasHeaderIdentity && isGeminiContext) {
        // 未ログイン時の「Googleアプリ」ボタン誤認を防ぐためアカウントUIに限定して検査
        const geminiAccountNodes = document.querySelectorAll(
          'a[href*="SignOutOptions"], button[aria-label*="Google アカウント"], a[aria-label*="Google アカウント"], [role="button"][aria-label*="Google アカウント"], button[aria-label*="Google Account"], a[aria-label*="Google Account"], [role="button"][aria-label*="Google Account"], #gb img[src*="googleusercontent.com"], top-bar-actions img[src*="googleusercontent.com"], header img[src*="googleusercontent.com"], [role="banner"] img[src*="googleusercontent.com"], #gb img[src*="lh3.google.com"], top-bar-actions img[src*="lh3.google.com"], header img[src*="lh3.google.com"], [role="banner"] img[src*="lh3.google.com"]'
        );
        for (const node of geminiAccountNodes) {
          if (node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]') || !isElementVisible(node)) continue;
          if (node.matches && node.matches('a[href*="ServiceLogin"], a[href*="AccountChooser"], a[href*="v3/signin"]')) continue;
          if (node.tagName === 'IMG' && node.complete === false) continue;
          const lbl = (node.getAttribute('aria-label') || node.getAttribute('title') || extractVisibleLabelWithoutIcons(node) || '').trim();
          if (lbl && (SIGN_IN_CTA_RE.test(lbl) || /(?:sign[\s-]*in|log[\s-]*in|ログイン|サインイン)/i.test(lbl))) continue;
          hasHeaderIdentity = true;
          break;
        }
      }
    }
    let confirmed = false;
    if (!signInRequired && !isLoading) {
      confirmed = visibleSwitchers.length > 0
        ? (Boolean(email) || hasIdentityUi)
        : (hasHeaderIdentity || (isGeminiContext && Boolean(email)));
    }
    let authUserMismatch = false;
    // スイッチャー読込完了前にemail空文字でauthuser不一致と誤認するのを防止
    if (!isLoading && loc && loc.authUser) {
      if (loc.authUser.indexOf('@') !== -1) {
        if (email && email.toLowerCase() !== loc.authUser) {
          authUserMismatch = true;
          confirmed = false;
        }
      } else if (/^\d+$/.test(loc.authUser) && loc.accountPrefix) {
        if (loc.accountPrefix !== ('/u/' + loc.authUser)) {
          authUserMismatch = true;
          confirmed = false;
        }
      }
    }
    return {
      hasSwitcher: allSwitchers.length > 0,
      hasVisibleSwitcher: visibleSwitchers.length > 0,
      email,
      isLoading,
      signInRequired,
      authUserMismatch,
      confirmed,
    };
  }
