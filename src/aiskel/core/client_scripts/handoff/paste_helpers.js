  function stripVerifyInvisibleChars(text) {
    return String(text || '').replace(/__INVISIBLE_PROMPT_CHARS_JS_PATTERN__/g, '');
  }

  function normalizeVerifyText(text) {
    return stripVerifyInvisibleChars(text).replace(/\u00A0/g, ' ').replace(/\r\n?/g, '\n').trim();
  }

  function collapseWhitespaceForVerify(text) {
    return stripVerifyInvisibleChars(text).replace(/\s+/g, ' ').trim();
  }

  function matchAnchoredText(haystack, needle) {
    if (!haystack || !needle) return false;
    if (needle.length <= 120) {
      return haystack.includes(needle);
    }
    return haystack.includes(needle.slice(0, 60)) && haystack.includes(needle.slice(-60));
  }

  function isHandoffTextPresent(currentVal, expectedText) {
    const normCurrent = normalizeVerifyText(currentVal);
    const normExpected = normalizeVerifyText(expectedText);
    if (!normCurrent || !normExpected) return false;
    if (matchAnchoredText(normCurrent, normExpected)) return true;
    // contenteditableでの連続改行/空白のDOM正規化差異を許容するため空白縮約でも照合
    return matchAnchoredText(
      collapseWhitespaceForVerify(currentVal),
      collapseWhitespaceForVerify(expectedText)
    );
  }

  function isClipboardHelperElement(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.classList && el.classList.contains('ql-clipboard')) return true;
    const selfMatch = typeof el.matches === 'function' && el.matches('.ql-clipboard');
    const ancestorMatch = typeof el.closest === 'function' && Boolean(el.closest('.ql-clipboard'));
    return selfMatch || ancestorMatch;
  }

  function isQuillEditorElement(el) {
    if (!el || el.nodeType !== 1 || isClipboardHelperElement(el)) return false;
    const tag = (el.tagName || '').toUpperCase();
    if (tag === 'TEXTAREA' || tag === 'INPUT') return false;
    if (tag === 'RICH-TEXTAREA' && !el.isContentEditable) return false;
    return Boolean(
      (el.classList && el.classList.contains('ql-editor')) ||
      (typeof el.closest === 'function' && el.closest('rich-textarea'))
    );
  }

  function isInvalidPasteTarget(el) {
    if (!el || !el.isConnected || isClipboardHelperElement(el)) return true;
    if (typeof isElementVisible === 'function' && !isElementVisible(el)) return true;
    return Boolean(
      (typeof el.matches === 'function' && el.matches('rich-textarea') && !el.isContentEditable) ||
      el.disabled ||
      el.readOnly ||
      (typeof el.getAttribute === 'function' && (
        el.getAttribute('contenteditable') === 'false' ||
        el.getAttribute('aria-disabled') === 'true' ||
        el.getAttribute('aria-readonly') === 'true'
      ))
    );
  }

  function isTargetPlaceholderOnly(el, rawText) {
    if (typeof isPlaceholderOnlyInputText === 'function') {
      return isPlaceholderOnlyInputText(el, rawText);
    }
    /* __STANDALONE_PLACEHOLDER_MATCH_JS__ */
  }

  function focusEditableTargetSafely(targetEl) {
    if (!targetEl || typeof targetEl.focus !== 'function') return;
    try {
      targetEl.focus({ preventScroll: true });
    } catch (_e) {
      try {
        targetEl.focus();
      } catch (_e2) {}
    }
    if (typeof document.hasFocus === 'function' && !document.hasFocus()) {
      try {
        targetEl.dispatchEvent(new FocusEvent('focus', { bubbles: false, composed: true }));
      } catch (_e) {}
      try {
        targetEl.dispatchEvent(new FocusEvent('focusin', { bubbles: true, composed: true }));
      } catch (_e) {}
    }
  }

  function dispatchQuillSyncEvents(targetEl, text, inputType) {
    if (!targetEl || !targetEl.isConnected) return;
    const evType = inputType || 'insertFromPaste';
    // insertText時のみ小サイズ文字列をdataへ載せinsertFromPaste/削除時はnullを保つ
    const evData = evType === 'insertText' && typeof text === 'string' && text.length <= 256
      ? text
      : null;
    try {
      targetEl.dispatchEvent(new InputEvent('input', {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: evType,
        data: evData,
      }));
    } catch (_e) {
      targetEl.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
    }
    targetEl.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function applyQuillParagraphNodes(targetEl, text) {
    if (isInvalidPasteTarget(targetEl) || !isQuillEditorElement(targetEl)) return false;
    const rawText = String(text == null ? '' : text);
    const isEmpty = !stripVerifyInvisibleChars(rawText).trim();
    focusEditableTargetSafely(targetEl);
    let dt = null;
    if (!isEmpty && typeof DataTransfer === 'function') {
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
        inputType: isEmpty ? 'deleteContentBackward' : 'insertFromPaste',
        data: null,
        dataTransfer: dt,
      }));
    } catch (_e) {}
    const frag = document.createDocumentFragment();
    const lines = rawText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const p = document.createElement('p');
      if (lines[i]) {
        p.appendChild(document.createTextNode(lines[i]));
      } else {
        p.appendChild(document.createElement('br'));
      }
      frag.appendChild(p);
    }
    while (targetEl.firstChild) {
      targetEl.removeChild(targetEl.firstChild);
    }
    targetEl.appendChild(frag);
    if (targetEl.classList) {
      targetEl.classList.toggle('ql-blank', isEmpty);
    }
    try {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        const lastNode = targetEl.lastChild || targetEl;
        range.selectNodeContents(lastNode);
        range.collapse(false);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch (_e) {}
    dispatchQuillSyncEvents(targetEl, rawText, isEmpty ? 'deleteContentBackward' : 'insertFromPaste');
    return true;
  }

  function pastePromptValue(targetEl, nextValue, forceQuillFallback) {
    const resolved = typeof resolvePromptEditableTarget === 'function'
      ? resolvePromptEditableTarget(targetEl)
      : targetEl;
    if (isInvalidPasteTarget(resolved)) return false;
    const isQuill = isQuillEditorElement(resolved);
    if (isQuill && forceQuillFallback) {
      return applyQuillParagraphNodes(resolved, nextValue);
    }
    const ok = pasteTextIntoPromptInput(resolved, nextValue);
    if (!isQuill) return ok;
    const afterText = getEditableInputText(resolved);
    const expectedNonEmpty = Boolean(stripVerifyInvisibleChars(nextValue).trim());
    const onlyPlaceholder = isTargetPlaceholderOnly(resolved, afterText);
    const collapsedAfter = collapseWhitespaceForVerify(afterText);
    const collapsedExpected = collapseWhitespaceForVerify(nextValue);
    // アンカー一致のみでは中間脱落を見落とすため縮約長も併せて確認
    const lengthSufficient = !expectedNonEmpty ||
      collapsedAfter.length >= Math.floor(collapsedExpected.length * 0.9);
    const reflected = !expectedNonEmpty ||
      (!onlyPlaceholder && lengthSufficient && isHandoffTextPresent(afterText, nextValue));
    // execCommandの部分挿入や失敗時はQuill標準の<p>構造で一括構築しAngular側へ同期する
    if (!ok || !reflected) {
      return applyQuillParagraphNodes(resolved, nextValue);
    }
    if (expectedNonEmpty && resolved.classList && resolved.classList.contains('ql-blank')) {
      resolved.classList.remove('ql-blank');
      dispatchQuillSyncEvents(resolved, nextValue, 'insertText');
    }
    return true;
  }

  function isGeminiNewComposerWaitingForSendButton(el) {
    if (!isQuillEditorElement(el) || typeof el.closest !== 'function') return false;
    if (typeof isInferring === 'function' && isInferring()) return false;
    const composer = el.closest('input-area-v2, .input-area-container, input-container') ||
      (typeof findOutermostPromptComposer === 'function' ? findOutermostPromptComposer(el) : null) ||
      el.closest('.text-input-field');
    if (!composer) return false;
    const runBtn = typeof findPromptRunButton === 'function' ? findPromptRunButton() : null;
    if (runBtn && (typeof isElementVisible !== 'function' || isElementVisible(runBtn))) {
      // 送信ボタンが可視でもAngular未同期でdisabledのままなら再同期対象とする
      if (typeof isRunButtonDisabled === 'function' && isRunButtonDisabled(runBtn)) {
        return true;
      }
      return false;
    }
    const micNodes = composer.querySelectorAll(
      'speech-dictation-mic-button, .mic-button-container, .persistent-mic, button.speech_dictation_mic_button, button.mic-button'
    );
    for (const node of micNodes) {
      if (typeof isElementVisible !== 'function' || isElementVisible(node)) {
        return true;
      }
    }
    return Boolean(typeof isGeminiReadinessContext === 'function' && isGeminiReadinessContext());
  }
