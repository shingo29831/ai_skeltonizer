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
    if (targetEl.disabled || targetEl.readOnly) return false;
    if (targetEl.getAttribute && (targetEl.getAttribute('contenteditable') === 'false' || targetEl.getAttribute('aria-readonly') === 'true' || targetEl.getAttribute('aria-disabled') === 'true')) return false;
    const tag = (targetEl.tagName || '').toUpperCase();
    // .ql-editor未解決のrich-textareaホスト自体をDOM操作で破壊しない
    if (tag === 'RICH-TEXTAREA' && !targetEl.isContentEditable) return false;
    try {
      targetEl.focus({ preventScroll: true });
    } catch (_e) {
      try { targetEl.focus(); } catch (_e2) {}
    }
    const isWindowUnfocused = typeof document.hasFocus === 'function' && !document.hasFocus();
    const isTargetFocused = document.activeElement === targetEl;
    // 非フォーカス時にDOM貼り付けしてもフレームワーク側が活性化するようfocus/focusinを補完
    if (isWindowUnfocused || !isTargetFocused) {
      try {
        targetEl.dispatchEvent(new FocusEvent('focus', { bubbles: false, composed: true }));
      } catch (_e) {}
      try {
        targetEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      } catch (_e) {}
    }
    const rawText = String(text == null ? '' : text);
    if (tag === 'TEXTAREA' || tag === 'INPUT') {
      const proto = tag === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, 'value');
      if (desc && typeof desc.set === 'function') {
        desc.set.call(targetEl, rawText);
      } else {
        targetEl.value = rawText;
      }
      if (targetEl.value !== rawText) {
        targetEl.value = rawText;
      }
      const evInputType = rawText ? 'insertFromPaste' : 'deleteContentBackward';
      const evData = rawText && rawText.length <= 256 ? rawText : null;
      try {
        targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: evInputType, data: evData }));
      } catch (_e) {
        targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
      }
      targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
      try {
        if (typeof targetEl.setSelectionRange === 'function') {
          targetEl.setSelectionRange(rawText.length, rawText.length);
        }
        targetEl.scrollTop = targetEl.scrollHeight;
      } catch (_e) {}
      return true;
    }
    const isQuillEditor = Boolean(
      (targetEl.classList && targetEl.classList.contains('ql-editor')) ||
      (targetEl.closest && targetEl.closest('rich-textarea'))
    );
    const hasVisiblePromptText = (val) => (
      typeof stripInvisiblePromptChars === 'function'
        ? Boolean(stripInvisiblePromptChars(val))
        : Boolean(String(val || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '').trim())
    );
    const expectedNonEmpty = hasVisiblePromptText(rawText);
    const applyFallbackNodes = () => {
      let dt = null;
      if (expectedNonEmpty && typeof DataTransfer === 'function') {
        try {
          dt = new DataTransfer();
          dt.setData('text/plain', rawText);
        } catch (_e) {
          dt = null;
        }
      }
      try {
        targetEl.dispatchEvent(new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          composed: true,
          inputType: expectedNonEmpty ? 'insertFromPaste' : 'deleteContentBackward',
          data: null,
          dataTransfer: dt,
        }));
      } catch (_e) {}
      const frag = document.createDocumentFragment();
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
          frag.appendChild(p);
        }
        while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
        targetEl.appendChild(frag);
        if (targetEl.classList) {
          targetEl.classList.toggle('ql-blank', !expectedNonEmpty);
        }
        return;
      }
      for (let i = 0; i < lines.length; i += 1) {
        if (i > 0) frag.appendChild(document.createElement('br'));
        if (lines[i]) frag.appendChild(document.createTextNode(lines[i]));
      }
      while (targetEl.firstChild) targetEl.removeChild(targetEl.firstChild);
      targetEl.appendChild(frag);
    };
    const normLines = (val) => {
      const cleaned = typeof stripInvisiblePromptChars === 'function'
        ? stripInvisiblePromptChars(val)
        : String(val || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '');
      // contenteditableが半角空白をNBSPへ変換する環境差で有効なexecCommand結果を破棄しない
      return cleaned.replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n').replace(/\n+/g, '\n').trim();
    };
    const readEditableText = (node) => (
      typeof getEditableInputText === 'function' ? getEditableInputText(node) : (node.textContent || '')
    );
    let usedFallback = false;
    // 非フォーカス時はexecCommandが不安定なためDOM直接反映パスへ直行する
    if (isWindowUnfocused) {
      applyFallbackNodes();
      usedFallback = true;
    } else {
      try {
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(targetEl);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        const inserted = Boolean(
          document.execCommand && (
            expectedNonEmpty
              ? document.execCommand('insertText', false, rawText)
              : (document.execCommand('delete', false) || document.execCommand('insertText', false, ''))
          )
        );
        const afterInsertText = readEditableText(targetEl);
        const onlyPlaceholder = typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, afterInsertText);
        // execCommandの部分挿入・置換失敗・空クリア無視を検知してDOMフォールバックへ切替
        const failedClear = !expectedNonEmpty && hasVisiblePromptText(afterInsertText) && !onlyPlaceholder;
        const failedInsertOrReplace = Boolean(
          expectedNonEmpty &&
          normLines(afterInsertText) !== normLines(rawText)
        );
        if (!inserted || failedClear || failedInsertOrReplace || (expectedNonEmpty && (!hasVisiblePromptText(afterInsertText) || onlyPlaceholder))) {
          applyFallbackNodes();
          usedFallback = true;
        }
      } catch (_e) {
        applyFallbackNodes();
        usedFallback = true;
      }
    }
    if (isQuillEditor && targetEl.classList) {
      const currentText = readEditableText(targetEl);
      const isEmptyNow = !hasVisiblePromptText(currentText) || (typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(targetEl, currentText));
      targetEl.classList.toggle('ql-blank', isEmptyNow);
    }
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        const lastChild = targetEl.lastChild;
        // 末尾の<br>等void要素内部へキャレットが配置されるのを防止
        const anchorNode = (
          lastChild &&
          (lastChild.nodeType === 3 || (lastChild.nodeType === 1 && lastChild.tagName !== 'BR'))
        ) ? lastChild : targetEl;
        range.selectNodeContents(anchorNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_e) {}
    const syncInputType = !expectedNonEmpty
      ? 'deleteContentBackward'
      : (usedFallback && isQuillEditor ? 'insertText' : 'insertFromPaste');
    const syncData = syncInputType === 'insertText' && rawText.length <= 256 ? rawText : null;
    try {
      targetEl.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, composed: true, inputType: syncInputType, data: syncData }));
    } catch (_e) {
      targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
    return true;
  }
