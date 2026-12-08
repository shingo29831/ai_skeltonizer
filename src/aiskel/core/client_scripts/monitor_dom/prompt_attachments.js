  function getPromptAttachmentChips(promptBox) {
    if (!promptBox) return [];
    const STRICT_CHUNK_SELECTOR = [
      'ms-file-chunk',
      'ms-image-chunk',
      'ms-audio-chunk',
      'ms-video-chunk',
      'ms-drive-chunk',
      'ms-youtube-chunk',
      'ms-webpage-chunk',
      'ms-code-chunk',
      'ms-pasted-text-chunk',
      'ms-chunk-attachment',
      'ms-attachment',
      'ms-paste-chip',
      'ms-file-chip',
      'uploader-file-preview',
      'uploader-image-preview',
      'file-preview',
      'file-chip',
    ].join(', ');
    const CLASS_CHUNK_SELECTOR = [
      'ms-chunk-preview',
      'ms-prompt-media',
      '.file-chunk-container',
      '[data-test-id="prompt-media-container"]',
      '.prompt-media-item-container',
      '[data-test-id="file-preview"]',
      '.file-preview-container',
      '.file-preview-chip',
      '.image-preview-container',
      '[class*="file-chunk"]',
      '[class*="chunk-chip"]',
      '[class*="attachment-chip"]',
      '[class*="media-chip"]',
      '[class*="paste-chip"]',
    ].join(', ');
    const GENERIC_CHIP_SELECTOR = [
      'ms-prompt-chip',
      'mat-chip',
      'mat-chip-row',
      '[class*="file-chip"]',
      '[class*="prompt-chip"]',
    ].join(', ');
    const DEDICATED_CHUNK_SELECTOR = STRICT_CHUNK_SELECTOR + ', ' + CLASS_CHUNK_SELECTOR;
    const chipNodes = promptBox.querySelectorAll(DEDICATED_CHUNK_SELECTOR + ', ' + GENERIC_CHIP_SELECTOR);
    const chips = [];
    const acceptedNodes = [];
    for (const chip of chipNodes) {
      if (!isElementVisible(chip)) continue;
      if (chip.closest('ms-run-button, ms-add-media-button, mat-menu, ms-model-selector, mat-select, bard-mode-switcher, model-picker, .model-picker-container, .send-button-container, .toolbox-drawer-container, toolbox-drawer, toolbox-drawer-item, speech-dictation-mic-button, .mic-button-container, .persistent-mic, .suggestion-chips, suggestion-chips, zero-state-suggestions, rich-textarea, .ql-clipboard, ms-chat-turn, ms-system-instructions, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (chip.closest('#chat-history, infinite-scroller[data-test-id="chat-history-container"]') && !chip.closest('input-area-v2, .input-area-container, input-container')) continue;
      const isStrictChunk = chip.matches(STRICT_CHUNK_SELECTOR);
      const isDedicatedChunk = isStrictChunk || chip.matches(CLASS_CHUNK_SELECTOR);
      if (!isDedicatedChunk && chip.closest('.leading-actions-wrapper, .trailing-actions-wrapper, .input-buttons-wrapper-bottom, .input-buttons-wrapper-top')) continue;
      if (!isDedicatedChunk && !chip.closest('ms-prompt-box, ms-prompt-input-wrapper, footer, input-area-v2, .input-area-container, input-container')) continue;
      const chipClass = typeof chip.className === 'string' ? chip.className : '';
      const chipTestId = chip.getAttribute('data-test-id') || '';
      const isContainerClass = /(?:^|[\s_-])(?:container|list|wrapper|group)s?(?:$|[\s_-])/i.test(chipClass + ' ' + chipTestId);
      // 複数チャンクを束ねる親ラッパーとメディア親要素を除外し個別要素を数える
      if (
        !isStrictChunk &&
        (chip.querySelector(STRICT_CHUNK_SELECTOR) ||
          ((isContainerClass || chip.matches('ms-prompt-media')) &&
            chip.querySelector(DEDICATED_CHUNK_SELECTOR + ', ' + GENERIC_CHIP_SELECTOR)))
      ) {
        continue;
      }
      if (isDedicatedChunk) {
        if (chip.closest('button')) continue;
      } else if (chip.closest('button, [role="button"]')) {
        continue;
      }
      if (acceptedNodes.some((acc) => acc.contains(chip))) continue;
      const clone = chip.cloneNode(true);
      if (clone && typeof clone.querySelectorAll === 'function') {
        const removeSelector = isDedicatedChunk
          ? 'mat-icon, .material-symbols-outlined, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], button[aria-label*="remove" i], button[aria-label*="delete" i], button[aria-label*="close" i], button[aria-label*="dismiss" i], button[aria-label*="clear" i], button[aria-label*="削除"], button[aria-label*="閉じる"], [role="button"][aria-label*="remove" i], [role="button"][aria-label*="delete" i], [role="button"][aria-label*="close" i], [role="button"][aria-label*="dismiss" i], [role="button"][aria-label*="clear" i], [role="button"][aria-label*="削除"], [role="button"][aria-label*="閉じる"]'
          : 'button, [role="button"], mat-icon, .material-symbols-outlined, svg, mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"]';
        const uiNodes = clone.querySelectorAll(removeSelector);
        for (const uiNode of uiNodes) {
          uiNode.remove();
        }
      }
      let label = ((clone && clone.textContent) || '').trim();
      if (!label && (isStrictChunk || (isDedicatedChunk && !isContainerClass))) {
        label = (chip.getAttribute('aria-label') || chip.getAttribute('title') || '').trim();
      }
      if (label) {
        acceptedNodes.push(chip);
        chips.push(label);
      } else if (chip.querySelector('img, video, audio, canvas')) {
        acceptedNodes.push(chip);
        chips.push('[media]');
      } else if (isStrictChunk) {
        acceptedNodes.push(chip);
        chips.push('[attachment]');
      }
    }
    return chips;
  }

  function isPlaceholderOnlyInputText(el, rawText) {
    const norm = normalizePromptPlaceholderText(rawText);
    if (!norm) return true;
    const target = resolvePromptEditableTarget(el);
    if (!isPromptElementLike(target)) return false;
    const key = normalizePromptPlaceholderKey(norm);
    const placeholders = collectPromptPlaceholderCandidates(el, target);
    return placeholders.some((ph) => {
      const phNorm = normalizePromptPlaceholderText(ph);
      if (!phNorm) return false;
      if (norm === phNorm) return true;
      const phKey = normalizePromptPlaceholderKey(phNorm);
      return Boolean(phKey && key === phKey);
    });
  }

  function isPromptInputEmpty(el) {
    const target = resolvePromptEditableTarget(el);
    if (!target || !target.isConnected) return false;
    if (target.matches && (target.matches('.ql-clipboard') || target.closest('.ql-clipboard'))) return false;
    const existing = getEditableInputText(target);
    if (!isPlaceholderOnlyInputText(target, existing)) {
      return false;
    }
    const promptBox = findOutermostPromptComposer(target);
    if (promptBox && getPromptAttachmentChips(promptBox).length > 0) {
      return false;
    }
    return true;
  }

  function isPromptAttachmentLoading(promptBox) {
    if (!promptBox) return false;
    const containers = promptBox.querySelectorAll(
      '.composer-attachments-shelf, .multi-media-row, ms-prompt-media, [data-test-id="prompt-media-container"], .prompt-media-item-container, uploader-file-preview, uploader-image-preview, file-preview, .file-preview-container, [data-test-id="file-preview"], .attachments-container'
    );
    for (const container of containers) {
      // 過去ターン等のスピナー誤検知を防ぐためコンポーザ外領域を除外
      if (container.closest('ms-chat-turn, ms-system-instructions, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (!isElementVisible(container)) continue;
      const spinners = container.querySelectorAll('mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"]');
      for (const sp of spinners) {
        if (isElementVisible(sp)) return true;
      }
    }
    return false;
  }

  function collectMergedAttachmentChips(containers) {
    if (!containers.length) return [];
    // 親子関係にあるコンテナ間で添付チップが重複計上されるのを防ぐ
    const outerOnly = containers.filter((box) => !containers.some((other) => other !== box && other.contains(box)));
    const targetContainers = outerOnly.length ? outerOnly : containers;
    const chips = [];
    for (const box of targetContainers) {
      for (const label of getPromptAttachmentChips(box)) {
        chips.push(label);
      }
    }
    return chips;
  }

  function getPromptInputSnapshot(runBtn) {
    const { containers, inputEl } = collectPromptContainers(runBtn);
    if (!containers.length && !isComposerInputCandidate(inputEl)) {
      return { text: '', chipCount: 0, chipSignature: '0::', hasContent: false, hasText: false, hasChips: false, hasContainer: false, isAttachmentLoading: false };
    }
    const inputs = collectPromptInputElements(containers, inputEl);
    const textParts = [];
    for (const el of inputs) {
      const val = getEditableInputText(el);
      if (!isPlaceholderOnlyInputText(el, val)) {
        textParts.push(val);
      }
    }
    const chipParts = collectMergedAttachmentChips(containers);
    const combinedText = textParts.join('\n');
    const chipSignature = chipParts.length + '::' + chipParts.join('|');
    const hasText = stripInvisiblePromptChars(combinedText).length > 0;
    const hasChips = chipParts.length > 0;
    const hasContent = hasText || hasChips;
    const isAttachmentLoading = containers.some((box) => isPromptAttachmentLoading(box));
    return {
      text: combinedText,
      chipCount: chipParts.length,
      chipSignature,
      hasContent,
      hasText,
      hasChips,
      hasContainer: true,
      isAttachmentLoading,
    };
  }
