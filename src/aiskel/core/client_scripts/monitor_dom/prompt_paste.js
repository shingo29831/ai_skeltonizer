  function pasteTextIntoPromptInput(el, text) {
    const resolved = typeof resolvePromptEditableTarget === 'function' ? resolvePromptEditableTarget(el) : el;
    const targetEl = (
      resolved &&
      resolved.nodeType === 1 &&
      resolved.matches &&
      resolved.matches('rich-textarea') &&
      resolved.querySelector('.ql-editor[contenteditable="true"]:not(.ql-clipboard), .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard), .ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)')
    ) || resolved;
    if (!targetEl || !targetEl.isConnected) return false;
    if (targetEl.matches && (targetEl.matches('.ql-clipboard') || targetEl.closest('.ql-clipboard'))) return false;
    if (targetEl.getAttribute && (targetEl.getAttribute('contenteditable') === 'false' || targetEl.getAttribute('aria-readonly') === 'true')) return false;
    const tag = (targetEl.tagName || '').toUpperCase();
    // .ql-editor未解決のrich-textareaホスト自体をDOM操作で破壊しない
    if (tag === 'RICH-TEXTAREA' && !targetEl.isContentEditable) return false;
    try { targetEl.focus(); } catch (_e) {}
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const proto = tag === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') {
        desc.set.call(targetEl, text);
      } else {
        targetEl.value = text;
      }
      try {
        targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: text }));
      } catch (_e) {
        targetEl.dispatchEvent(new Event('input', { bubbles: true }));
      }
      targetEl.dispatchEvent(new Event('change', { bubbles: true }));
      try {
        if (typeof targetEl.setSelectionRange === 'function') {
          targetEl.setSelectionRange(text.length, text.length);
        }
        targetEl.scrollTop = targetEl.scrollHeight;
      } catch (_e) {}
      return true;
    }
    const isQuillEditor = Boolean(
      (targetEl.classList && targetEl.classList.contains('ql-editor')) ||
      (targetEl.closest && targetEl.closest('rich-textarea'))
    );
    const rawText = String(text || '');
    const hasVisiblePromptText = (val) => (
      typeof stripInvisiblePromptChars === 'function'
        ? Boolean(stripInvisiblePromptChars(val))
        : Boolean(String(val || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '').trim())
    );
    const applyFallbackNodes = () => {
      while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
      const lines = rawText.split(/\r?\n/);
      if (isQuillEditor) {
        // Quillの行構造(<p>ブロック)を維持してAngular側の入力検知と同期する
        for (let i = 0; i < lines.length; i += 1) {
          const p = document.createElement('p');
          if (lines[i]) {
            p.appendChild(document.createTextNode(lines[i]));
          } else {
            p.appendChild(document.createElement('br'));
          }
          targetEl.appendChild(p);
        }
        if (targetEl.classList) {
          targetEl.classList.toggle('ql-blank', !hasVisiblePromptText(rawText));
        }
        return;
      }
      for (let i = 0; i < lines.length; i += 1) {
        if (i > 0) targetEl.appendChild(document.createElement('br'));
        if (lines[i]) targetEl.appendChild(document.createTextNode(lines[i]));
      }
    };
    const normLines = (val) => String(val || '').replace(/\r\n?/g, '\n').replace(/\n+/g, '\n').trim();
    const readEditableText = (node) => (
      typeof getEditableInputText === 'function' ? getEditableInputText(node) : (node.textContent || '')
    );
    const beforeText = readEditableText(targetEl);
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(targetEl);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      const inserted = Boolean(document.execCommand && document.execCommand('insertText', false, rawText));
      const afterInsertText = readEditableText(targetEl);
      const onlyPlaceholder = typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, afterInsertText);
      // 非アクティブタブ等でexecCommandが既存テキスト置換や空クリアを無視した場合はDOMフォールバックへ切替
      const failedClear = !hasVisiblePromptText(rawText) && hasVisiblePromptText(afterInsertText) && !onlyPlaceholder;
      const failedReplace = Boolean(
        hasVisiblePromptText(rawText) &&
        (hasVisiblePromptText(beforeText) || !document.hasFocus()) &&
        normLines(afterInsertText) !== normLines(rawText)
      );
      if (!inserted || failedClear || failedReplace || (hasVisiblePromptText(rawText) && (!hasVisiblePromptText(afterInsertText) || onlyPlaceholder))) {
        applyFallbackNodes();
      }
    } catch (_e) {
      applyFallbackNodes();
    }
    if (isQuillEditor && targetEl.classList) {
      const currentText = getEditableInputText(targetEl);
      const isEmptyNow = !hasVisiblePromptText(currentText) || (typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, currentText));
      targetEl.classList.toggle('ql-blank', isEmptyNow);
    }
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(targetEl);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_e) {}
    try {
      targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertFromPaste', data: rawText }));
    } catch (_e) {
      targetEl.dispatchEvent(new Event('input', { bubbles: true }));
    }
    targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }
