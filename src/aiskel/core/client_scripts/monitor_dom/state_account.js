  function detectLoggedInAccountEmail() {
    const selectors = [
      'ms-account-switcher [data-email*="@"]',
      'ms-account-switcher a[aria-label*="@"]',
      'ms-account-switcher button[aria-label*="@"]',
      'ms-account-switcher [aria-label*="@"]',
      'ms-account-switcher [title*="@"]',
      'header a[aria-label*="@"]',
      'header button[aria-label*="@"]',
      'ms-header a[aria-label*="@"]',
      'ms-header button[aria-label*="@"]',
      '[role="banner"] a[aria-label*="@"]',
      '[role="banner"] button[aria-label*="@"]',
      '[role="banner"] [role="button"][aria-label*="@"]',
      'top-bar-actions [aria-label*="@"]',
      '#gb [aria-label*="@"]',
      'a[href*="accounts.google.com"][aria-label*="@"]',
      'a[href*="SignOutOptions"][aria-label*="@"]',
      'button[aria-label*="Google"][aria-label*="@"]',
      'a[aria-label*="Google"][aria-label*="@"]',
      'top-bar-actions [data-email*="@"]',
      '#gb [data-email*="@"]',
      '[data-email*="@"]',
    ];
    const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    const matchEmailFromList = (values) => {
      for (const raw of values) {
        if (!raw) continue;
        const m = emailRe.exec(String(raw));
        if (m) return m[0];
      }
      return '';
    };
    for (const sel of selectors) {
      const nodes = document.querySelectorAll(sel);
      for (const node of nodes) {
        if (node.closest('ms-chat-turn, user-query, model-response, input-area-v2, input-container, [data-aiskel-ui="true"]')) continue;
        const found = matchEmailFromList([
          node.getAttribute('data-email'),
          node.getAttribute('aria-label'),
          node.getAttribute('title'),
        ]);
        if (found) return found;
      }
    }
    const switchers = document.querySelectorAll('ms-account-switcher');
    for (const sw of switchers) {
      if (sw.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      const found = matchEmailFromList([sw.getAttribute('aria-label'), sw.textContent]);
      if (found) return found;
    }
    return '';
  }

  function buildSameAccountNewChatUrl(currentUrl) {
    try {
      const parsed = new URL(currentUrl || window.location.href);
      const uMatch = /^\/u\/(\d+)(?:\/|$)/.exec(parsed.pathname || '');
      const isGeminiHost = (parsed.hostname || '').toLowerCase() === 'gemini.google.com';
      const baseNewPath = isGeminiHost ? '/app' : '/prompts/new_chat';
      const targetPath = uMatch ? ('/u/' + uMatch[1] + baseNewPath) : baseNewPath;
      const target = new URL(parsed.origin + targetPath);
      const authuser = parsed.searchParams.get('authuser');
      if (authuser) {
        target.searchParams.set('authuser', authuser);
      } else if (!uMatch) {
        const email = detectLoggedInAccountEmail();
        if (email) {
          target.searchParams.set('authuser', email);
        }
      }
      return target.toString();
    } catch (_e) {
      return 'https://aistudio.google.com/prompts/new_chat';
    }
  }
