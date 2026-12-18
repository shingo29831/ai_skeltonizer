  const ZERO_WIDTH_PROMPT_CHARS_RE = /__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g;
  const PROMPT_WHITESPACE_RUN_RE = /[\s\u00A0\u3000]+/g;
  const NON_ASCII_TO_ASCII_SPACE_RE = /([^\x00-\x7F])\s+([A-Za-z0-9])/g;
  const ASCII_TO_NON_ASCII_SPACE_RE = /([A-Za-z0-9])\s+([^\x00-\x7F])/g;
  const KNOWN_GEMINI_PROMPT_PLACEHOLDERS = __KNOWN_GEMINI_PROMPT_PLACEHOLDERS__;

  function stripInvisiblePromptChars(text) {
    return String(text || '').replace(ZERO_WIDTH_PROMPT_CHARS_RE, '').trim();
  }

  function normalizePromptPlaceholderText(text) {
    return String(text || '')
      .replace(ZERO_WIDTH_PROMPT_CHARS_RE, '')
      .replace(PROMPT_WHITESPACE_RUN_RE, ' ')
      .trim()
      .toLowerCase();
  }

  function normalizePromptPlaceholderKey(text) {
    const norm = normalizePromptPlaceholderText(text);
    if (!norm) return '';
    return norm
      .replace(NON_ASCII_TO_ASCII_SPACE_RE, '$1$2')
      .replace(ASCII_TO_NON_ASCII_SPACE_RE, '$1$2');
  }

  function isPromptElementLike(node) {
    return Boolean(
      node &&
      (node.nodeType === 1 || (node.nodeType === undefined && typeof node.getAttribute === 'function'))
    );
  }

  function isGeminiQuillPromptContext(el) {
    if (!isPromptElementLike(el)) return false;
    if (el.classList && (el.classList.contains('ql-editor') || el.classList.contains('ql-blank'))) {
      return true;
    }
    if (typeof el.matches === 'function' && el.matches('rich-textarea')) {
      return true;
    }
    return Boolean(
      typeof el.closest === 'function' &&
      el.closest('rich-textarea, input-area-v2, .input-area-container, input-container')
    );
  }

  function collectPromptPlaceholderCandidates(el, target) {
    const candidates = [];
    const pushAttr = (node, attr) => {
      if (!node || typeof node.getAttribute !== 'function') return;
      const val = node.getAttribute(attr);
      if (val) candidates.push(val);
    };
    const isBlankQuill = Boolean(target && target.classList && target.classList.contains('ql-blank'));
    const isGeminiContext = isGeminiQuillPromptContext(target) || isGeminiQuillPromptContext(el);
    const nodes = [target];
    if (el && el !== target) nodes.push(el);
    const richHost = target && typeof target.closest === 'function' ? target.closest('rich-textarea') : null;
    if (richHost && !nodes.includes(richHost)) nodes.push(richHost);
    for (const node of nodes) {
      pushAttr(node, 'placeholder');
      pushAttr(node, 'data-placeholder');
      pushAttr(node, 'aria-placeholder');
      if (isBlankQuill || isGeminiContext) {
        pushAttr(node, 'aria-label');
      }
    }
    // GeminiのQuill入力欄に限定して既知プレースホルダを許容しAI Studio側への影響を防ぐ
    if (isBlankQuill || isGeminiContext) {
      for (const ph of KNOWN_GEMINI_PROMPT_PLACEHOLDERS) {
        candidates.push(ph);
      }
    }
    return candidates;
  }

  function resolvePromptEditableTarget(el) {
    if (!el || el.nodeType !== 1) return el;
    // .ql-editorやcontenteditable内の<p>等へフォーカスが当たった場合も編集ルートへ正規化
    if (
      typeof el.closest === 'function' &&
      !(el.matches && (el.matches('.ql-clipboard') || el.closest('.ql-clipboard')))
    ) {
      const hostEditor = el.closest(
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)'
      );
      if (hostEditor) return hostEditor;
      const tag = (el.tagName || '').toUpperCase();
      if (
        tag !== 'TEXTAREA' &&
        tag !== 'INPUT' &&
        !el.hasAttribute('contenteditable') &&
        el.getAttribute('role') !== 'textbox' &&
        el.parentElement &&
        typeof el.parentElement.closest === 'function'
      ) {
        const parentEditable = el.parentElement.closest(
          '[contenteditable="true"]:not(.ql-clipboard), [contenteditable=""]:not(.ql-clipboard), [contenteditable="plaintext-only"]:not(.ql-clipboard)'
        );
        if (parentEditable) return parentEditable;
      }
    }
    if (el.matches && el.matches('ms-autosize-textarea') && !el.isContentEditable) {
      const innerTextarea = el.querySelector('textarea[formcontrolname="promptText"]') || el.querySelector('textarea');
      if (innerTextarea) return innerTextarea;
    }
    if (el.matches && el.matches('rich-textarea') && !el.isContentEditable) {
      const qlSelectors = [
        '.ql-editor[contenteditable="true"]:not(.ql-clipboard)',
        '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      for (const sel of qlSelectors) {
        const found = el.querySelector(sel);
        if (found) return found;
      }
      const genericSelectors = [
        '[contenteditable="true"]:not(.ql-clipboard)',
        '[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
      ];
      for (const sel of genericSelectors) {
        const found = el.querySelector(sel);
        if (found) return found;
      }
      return el;
    }
    return el;
  }

  function extractBlockAwareEditableText(el) {
    if (!el) return '';
    if (el.nodeType === 3) return el.nodeValue || '';
    if (el.nodeType !== 1) return '';
    if (el.classList && el.classList.contains('ql-clipboard')) return '';
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'BR') return '\n';
    const parts = [];
    let lastChild = null;
    for (let child = el.firstChild; child; child = child.nextSibling) {
      parts.push(extractBlockAwareEditableText(child));
      lastChild = child;
    }
    const inner = parts.join('');
    if (tag === 'P' || tag === 'DIV' || tag === 'LI') {
      // <p><br></p>や行末<br>はブロック改行と重複するため追加の\nを付けない
      if (lastChild && lastChild.nodeType === 1 && (lastChild.tagName || '').toUpperCase() === 'BR') {
        return inner;
      }
      return inner + '\n';
    }
    return inner;
  }

  function extractBlockAwareChildrenText(el) {
    if (!el) return '';
    const parts = [];
    for (let child = el.firstChild; child; child = child.nextSibling) {
      parts.push(extractBlockAwareEditableText(child));
    }
    return parts.join('');
  }

  function getEditableInputText(el) {
    const target = resolvePromptEditableTarget(el);
    if (!target || target.nodeType !== 1) return '';
    if (target.matches && (target.matches('.ql-clipboard') || target.closest('.ql-clipboard'))) return '';
    const tag = (target.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      return target.value || '';
    }
    // .ql-editor未解決のrich-textareaは子要素から.ql-clipboardを除外して抽出
    if (tag === 'RICH-TEXTAREA' && !target.isContentEditable) {
      const extracted = extractBlockAwareChildrenText(target).replace(/\n$/, '');
      if (!stripInvisiblePromptChars(extracted) || isPlaceholderOnlyInputText(el, extracted)) {
        return '';
      }
      return extracted;
    }
    const rawTextContent = target.textContent || '';
    // <p><br></p>・ゼロ幅文字のみ・プレースホルダのみの空状態と::before混入を防ぐ
    if (!stripInvisiblePromptChars(rawTextContent) || isPlaceholderOnlyInputText(el, rawTextContent)) {
      return '';
    }
    // contenteditableはtextContentだと<br>/<p>改行が脱落するためinnerTextを優先
    if (typeof target.innerText === 'string' && target.innerText) {
      if (!stripInvisiblePromptChars(target.innerText) || isPlaceholderOnlyInputText(el, target.innerText)) {
        return '';
      }
      return target.innerText;
    }
    if (target.querySelector && target.querySelector('p, div, br, li')) {
      const extracted = extractBlockAwareChildrenText(target).replace(/\n$/, '');
      if (!stripInvisiblePromptChars(extracted) || isPlaceholderOnlyInputText(el, extracted)) {
        return '';
      }
      return extracted;
    }
    return rawTextContent;
  }
