    const endpoint = __ENDPOINT__;
    const token = __TOKEN__;
    let settled = false;
    const finish = (ok, data) => {
      if (settled) return;
      settled = true;
      if (onDone) onDone(ok, data || null);
    };
    const resolveUserscriptFallbackInputElement = () => {
      const finders = [
        typeof findAutoRunPromptInputElement === 'function' ? findAutoRunPromptInputElement : null,
        typeof findPromptInputElement === 'function' ? findPromptInputElement : null,
        typeof findPromptInput === 'function' ? findPromptInput : null,
      ];
      for (const finder of finders) {
        if (!finder) continue;
        try {
          const found = finder();
          const resolved = typeof resolvePromptEditableTarget === 'function'
            ? resolvePromptEditableTarget(found)
            : found;
          if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
            return resolved;
          }
        } catch (_e) {}
      }
      const excludedSelector = 'ms-chat-turn, model-response, user-query, ms-system-instructions, ms-run-settings, ms-prompt-options, ms-model-selector, ms-header, ms-toolbar, [role="dialog"], [data-aiskel-ui="true"]';
      const selectors = [
        'rich-textarea .ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[contenteditable]:not([contenteditable="false"]):not(.ql-clipboard)',
        '.ql-editor[role="textbox"]:not([contenteditable="false"]):not(.ql-clipboard)',
        'ms-prompt-box textarea[formcontrolname="promptText"]:not([disabled]):not([readonly])',
        'ms-prompt-input-wrapper textarea[formcontrolname="promptText"]:not([disabled]):not([readonly])',
        'textarea[formcontrolname="promptText"]:not([disabled]):not([readonly])',
        'ms-prompt-box textarea:not([disabled]):not([readonly])',
        'textarea[aria-label*="prompt" i]:not([disabled]):not([readonly])',
        'textarea[placeholder*="prompt" i]:not([disabled]):not([readonly])',
        'textarea:not([disabled]):not([readonly])',
        '[contenteditable]:not([contenteditable="false"])[role="textbox"]:not(.ql-clipboard)',
      ];
      for (const sel of selectors) {
        try {
          const nodes = document.querySelectorAll(sel);
          for (const node of nodes) {
            if (!node || !node.isConnected) continue;
            if (node.closest && (node.closest('.ql-clipboard') || node.closest(excludedSelector))) continue;
            if (node.disabled || node.readOnly) continue;
            if (node.getAttribute && (node.getAttribute('aria-disabled') === 'true' || node.getAttribute('aria-readonly') === 'true')) continue;
            if (typeof isElementVisible === 'function' && !isElementVisible(node)) continue;
            const resolved = typeof resolvePromptEditableTarget === 'function'
              ? resolvePromptEditableTarget(node)
              : node;
            if (resolved && resolved.isConnected && (typeof isElementVisible !== 'function' || isElementVisible(resolved))) {
              return resolved;
            }
          }
        } catch (_e) {}
      }
      return null;
    };
    const isUserscriptFallbackTargetEmpty = (inputEl) => {
      if (typeof isPromptInputEmpty === 'function') {
        return isPromptInputEmpty(inputEl);
      }
      const curText = typeof getEditableInputText === 'function'
        ? getEditableInputText(inputEl)
        : (typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
      const onlyPh = typeof isPlaceholderOnlyInputText === 'function' && isPlaceholderOnlyInputText(inputEl, curText);
      return !String(curText || '').trim() || onlyPh;
    };
    const tryUserscriptFallbackDomPaste = (pasteText) => {
      if (typeof isInferring === 'function' && isInferring()) return false;
      if (
        typeof isThreadLocationCompatible === 'function' &&
        payload &&
        payload.source_url &&
        !isThreadLocationCompatible(payload.source_url, window.location.href)
      ) {
        return false;
      }
      const inputEl = resolveUserscriptFallbackInputElement();
      const pasteFn = typeof pastePromptValue === 'function'
        ? pastePromptValue
        : (typeof pasteTextIntoPromptInput === 'function' ? pasteTextIntoPromptInput : null);
      if (!inputEl || !pasteFn) return false;
      // 既存の下書きや添付チップを上書き破壊しないよう空欄時のみDOM貼り付けを行う
      if (!isUserscriptFallbackTargetEmpty(inputEl)) return false;
      try {
        if (!pasteFn(inputEl, pasteText)) return false;
        if (typeof isHandoffTextPresent === 'function') {
          const afterText = typeof getEditableInputText === 'function'
            ? getEditableInputText(inputEl)
            : (typeof inputEl.value === 'string' ? inputEl.value : (inputEl.textContent || ''));
          return isHandoffTextPresent(afterText, pasteText);
        }
        return true;
      } catch (_e) {
        return false;
      }
    };
    const tryUserscriptFallbackClipboardCopy = (pasteText) => {
      if (typeof GM_setClipboard === 'function') {
        try {
          GM_setClipboard(pasteText, 'text');
          return;
        } catch (_e) {}
      }
      const execCopyFallback = () => {
        try {
          if (!document.body || typeof document.execCommand !== 'function') return;
          const prevFocus = document.activeElement;
          const ta = document.createElement('textarea');
          ta.value = pasteText;
          ta.setAttribute('readonly', '');
          ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
          document.body.appendChild(ta);
          ta.select();
          try {
            document.execCommand('copy');
          } catch (_e) {}
          ta.remove();
          if (prevFocus && typeof prevFocus.focus === 'function') {
            try { prevFocus.focus({ preventScroll: true }); } catch (_e) {}
          }
        } catch (_e) {}
      };
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          navigator.clipboard.writeText(pasteText).catch(execCopyFallback);
          return;
        }
      } catch (_e) {}
      execCopyFallback();
    };
    if (typeof GM_xmlhttpRequest !== 'function') {
      console.warn('[aiskel] GM_xmlhttpRequest が利用できません。Tampermonkey 等の Userscript マネージャまたは Chrome 拡張機能を使用してください。');
      finish(false, null);
      return;
    }
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers['X-Aiskel-Token'] = token;
    try {
      GM_xmlhttpRequest({
        method: 'POST',
        url: endpoint,
        headers,
        data: JSON.stringify(payload),
        onload: (resp) => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          try {
            const data = JSON.parse(resp.responseText || '{}');
            const succeeded = Boolean(data.ok);
            const canFallbackPaste = Boolean(
              !data.pasted &&
              !data.skipped &&
              !data.no_paste &&
              !data.paste_disabled &&
              resp.status !== 409 &&
              typeof data.paste_text === 'string' &&
              data.paste_text.length > 0
            );
            if (canFallbackPaste) {
              // macOS等でOS側貼り付けがスキップ・失敗した場合にブラウザDOM直接貼付へフォールバック
              if (tryUserscriptFallbackDomPaste(data.paste_text)) {
                if (typeof pasteEventSeq === 'number') pasteEventSeq += 1;
                data.pasted = true;
                data.dom_pasted = true;
                if (!data.paste_method) data.paste_method = 'dom_fallback';
                // OS貼付失敗時はサーバー応答のauto_run系フラグがfalse固定のためクライアント同期状態から補完
                const allowFallbackAutoRun = Boolean(
                  data.auto_run_allowed || (typeof autoRunAllowed === 'boolean' && autoRunAllowed)
                );
                if (allowFallbackAutoRun) {
                  data.auto_run_allowed = true;
                  const isAutoTabNow = Boolean(
                    typeof bindingState === 'object' && bindingState && bindingState.isAutoGeneratedTab
                  );
                  const serverDefaultNow = Boolean(
                    typeof autoRunServerDefault === 'boolean' && autoRunServerDefault
                  );
                  data.auto_run = Boolean(data.auto_run || serverDefaultNow || isAutoTabNow);
                }
              } else if (!data.ok && (typeof GM_setClipboard === 'function' || document.hasFocus())) {
                tryUserscriptFallbackClipboardCopy(data.paste_text);
              }
            }
            finish(succeeded, data);
            if (data.ok && data.skipped) return;
            if (resp.status === 409) {
              if (typeof refreshBindingStatus === 'function') refreshBindingStatus();
              reportBridgeError('aiskel タブ紐づけエラー', data.message || 'タブがVSCodeと紐づけられていません');
              return;
            }
            const copyFallbackText = typeof data.paste_text === 'string' && data.paste_text.length > 0 ? data.paste_text : '';
            if (data.ok) {
              if (data.pasted) {
                clearErrorPanel();
                showToast(
                  (data.dom_pasted ? 'aiskel 自動実行完了 (ブラウザ貼付): ' : 'aiskel 自動実行完了: ') + (data.command || ''),
                  false
                );
              } else if (data.paste_reason) {
                reportBridgeError('aiskel 自動貼り付けスキップ', data.paste_reason + '\nコマンド: ' + (data.command || ''), copyFallbackText);
              } else {
                showToast('aiskel 自動実行完了: ' + (data.command || ''), false);
              }
            } else if (data.pasted) {
              reportBridgeError(
                'aiskel 実行失敗 (エラー内容を貼付済)',
                (data.message || ('HTTP ' + resp.status)) + '\nコマンド: ' + (data.command || '')
              );
            } else {
              const reasonParts = [data.message || ('HTTP ' + resp.status)];
              if (data.paste_reason) reasonParts.push('貼付失敗: ' + data.paste_reason);
              if (data.command) reasonParts.push('コマンド: ' + data.command);
              reportBridgeError('aiskel 実行エラー', reasonParts.join('\n'), copyFallbackText);
            }
          } catch (_e) {
            reportBridgeError('aiskel 応答解析エラー', 'ブリッジ応答JSONの解析に失敗しました (HTTP ' + resp.status + ')');
            finish(false, null);
          }
        },
        onerror: () => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          reportBridgeError('aiskel ブリッジ接続エラー', 'ローカルブリッジへ接続できませんでした');
          finish(false, null);
        },
        ontimeout: () => {
          if (!isMonitoringActive()) {
            finish(false, null);
            return;
          }
          reportBridgeError('aiskel ブリッジ通信タイムアウト', 'ローカルブリッジへの送信がタイムアウトしました');
          finish(false, null);
        },
        onabort: () => {
          finish(false, null);
        },
      });
    } catch (err) {
      reportBridgeError('aiskel 送信エラー', String(err));
      finish(false, null);
    }
