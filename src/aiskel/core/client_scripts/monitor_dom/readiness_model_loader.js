  function extractModelSelectorLabel(el) {
    let label = extractVisibleLabelWithoutIcons(el);
    if (!label && el && typeof el.querySelector === 'function') {
      const trigger = el.querySelector('[data-test-id="bard-mode-menu-button"][aria-label], button[aria-label], [role="button"][aria-label], [role="combobox"][aria-label], mat-select[aria-label]');
      if (trigger) {
        label = (trigger.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      }
    }
    if (!label && el && typeof el.getAttribute === 'function') {
      label = (el.getAttribute('aria-label') || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
    }
    return label;
  }

  function isControlDisabled(el) {
    if (!el) return false;
    if (el.disabled || el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true') {
      return true;
    }
    const inner = el.querySelector('button, [role="button"], [role="combobox"], mat-select');
    if (inner && (inner.disabled || inner.hasAttribute('disabled') || inner.getAttribute('aria-disabled') === 'true')) {
      return true;
    }
    return false;
  }

  function getModelSelectorState() {
    const allSelectors = Array.from(document.querySelectorAll('ms-model-selector')).filter(
      (el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')
    );
    const visibleSelectors = allSelectors.filter((el) => isElementVisible(el));
    const target = visibleSelectors[0] || allSelectors[0] || null;
    if (target) {
      const loadingNode = target.querySelector(
        'mat-spinner, mat-progress-spinner, mat-progress-bar, [role="progressbar"], [aria-busy="true"], [class*="skeleton"], [class*="shimmer"]'
      );
      const isLoading = target.getAttribute('aria-busy') === 'true' || Boolean(
        loadingNode && (visibleSelectors.length ? isElementVisible(loadingNode) : loadingNode.isConnected)
      );
      const isDisabled = isControlDisabled(target);
      const modelName = extractModelSelectorLabel(target);
      const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
      const isReady = !isLoading && !isDisabled && !isPlaceholder;
      return {
        hasSelector: true,
        isVisible: visibleSelectors.length > 0,
        isLoading,
        isDisabled,
        modelName: isPlaceholder ? '' : modelName,
        isReady,
      };
    }
    const settingsHosts = document.querySelectorAll('ms-run-settings, ms-prompt-options');
    for (const host of settingsHosts) {
      if (host.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (hasVisibleLoadingIndicator(host)) {
        return { hasSelector: false, isVisible: false, isLoading: true, isDisabled: false, modelName: '', isReady: false };
      }
    }
    const geminiSelectors = Array.from(
      document.querySelectorAll(
        'bard-mode-switcher, [data-test-id="bard-mode-menu-button"], model-picker, .model-picker-container'
      )
    ).filter((el) => !el.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]'));
    const visibleGeminiSelectors = geminiSelectors.filter((el) => isElementVisible(el));
    if (visibleGeminiSelectors.length) {
      // ラベルなしの外側ラッパーでブロックしないよう準備済み・ラベル有りの候補を優先
      let chosenState = null;
      for (const cand of visibleGeminiSelectors) {
        const ancestorLoading = visibleGeminiSelectors.some(
          (other) => other !== cand && other.contains(cand) && (other.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(other))
        );
        const isLoading = ancestorLoading || cand.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(cand);
        const isDisabled = isControlDisabled(cand);
        const modelName = extractModelSelectorLabel(cand);
        const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
        const state = {
          hasSelector: true,
          isVisible: true,
          isLoading,
          isDisabled,
          modelName: isPlaceholder ? '' : modelName,
          isReady: !isLoading && !isDisabled && !isPlaceholder,
        };
        if (state.isReady) return state;
        if (!chosenState || (state.modelName && !chosenState.modelName) || (state.isLoading && !chosenState.isLoading)) {
          chosenState = state;
        }
      }
      if (chosenState) return chosenState;
    }
    if (geminiSelectors.some((el) => el.getAttribute('aria-busy') === 'true' || hasVisibleLoadingIndicator(el))) {
      return { hasSelector: true, isVisible: false, isLoading: true, isDisabled: false, modelName: '', isReady: false };
    }
    const fallbackChips = document.querySelectorAll(
      '[data-test-id*="model-selector"], button[class*="model-selector"], ms-run-settings ms-model-card, ms-prompt-options ms-model-card, ms-header ms-model-card, ms-toolbar ms-model-card'
    );
    for (const chip of fallbackChips) {
      if (chip.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]') || !isElementVisible(chip)) continue;
      const isLoading = hasVisibleLoadingIndicator(chip);
      const isDisabled = isControlDisabled(chip);
      const modelName = extractModelSelectorLabel(chip);
      const isPlaceholder = !modelName || MODEL_PLACEHOLDER_RE.test(modelName);
      return {
        hasSelector: true,
        isVisible: true,
        isLoading,
        isDisabled,
        modelName: isPlaceholder ? '' : modelName,
        isReady: !isLoading && !isDisabled && !isPlaceholder,
      };
    }
    return { hasSelector: false, isVisible: false, isLoading: false, isDisabled: false, modelName: '', isReady: false };
  }

  function hasPageInitializationLoader() {
    if (document.readyState === 'loading') return true;
    const dedicatedLoaders = document.querySelectorAll(
      'ms-chat-loading-indicator, ms-loading-spinner, ms-page-loader, .app-loading, .splash-screen, .loading-overlay'
    );
    for (const loader of dedicatedLoaders) {
      if (loader.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (isElementVisible(loader)) return true;
    }
    const shellContainers = document.querySelectorAll(
      'ms-app, ms-header, ms-navbar, ms-account-switcher, ms-model-selector, ms-run-settings, ms-chunk-editor, ms-prompt-renderer, ms-chat-session, chat-app, bard-sidenav, chat-window, input-area-v2, main'
    );
    for (const container of shellContainers) {
      if (container.closest('ms-chat-turn, user-query, model-response, [data-aiskel-ui="true"]')) continue;
      if (container.getAttribute('aria-busy') === 'true' && isElementVisible(container)) return true;
      const spinners = container.querySelectorAll('mat-progress-bar, mat-spinner, mat-progress-spinner, [role="progressbar"], [aria-busy="true"]');
      for (const sp of spinners) {
        // 推論中のRunボタン・添付処理・完了後残存クラスやライブアナウンサーをページ初期ロードと誤認しない
        if (sp.closest('ms-chat-turn, user-query, model-response, response-container, model-thoughts, .processing-state-container, .processing-state-visible, bard-avatar, speech-dictation-mic-button, .mic-button-container, .persistent-mic, .cdk-live-announcer-element, .cdk-visually-hidden, .sr-only, .visually-hidden, ms-run-button, .send-button-container, .composer-attachments-shelf, .multi-media-row, ms-prompt-media, [data-test-id="prompt-media-container"], .prompt-media-item-container, uploader-file-preview, uploader-image-preview, file-preview, .file-preview-container, [data-test-id="file-preview"], [data-aiskel-ui="true"]')) continue;
        if (isElementVisible(sp)) return true;
      }
    }
    return false;
  }
