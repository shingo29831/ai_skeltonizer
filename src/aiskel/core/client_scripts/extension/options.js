(() => {
  'use strict';

  const extApi = typeof browser !== 'undefined' && browser.runtime ? browser : chrome;

  const MESSAGE_TYPES = {
    GET_CONFIG: 'AISKEL_GET_CONFIG',
    SAVE_CONFIG: 'AISKEL_SAVE_CONFIG',
  };

  const dom = {
    statusBadge: document.getElementById('status-badge'),
    projectPath: document.getElementById('project-path'),
    reloadBtn: document.getElementById('reload-btn'),
    resetBtn: document.getElementById('reset-btn'),
    saveBtn: document.getElementById('save-btn'),
    footerSaveBtn: document.getElementById('footer-save-btn'),
    statusBanner: document.getElementById('status-banner'),
    categoryNav: document.getElementById('category-nav'),
    loadingState: document.getElementById('loading-state'),
    errorState: document.getElementById('error-state'),
    errorMessage: document.getElementById('error-message'),
    retryBtn: document.getElementById('retry-btn'),
    configForm: document.getElementById('config-form'),
    sectionsContainer: document.getElementById('sections-container'),
    rawJsonInput: document.getElementById('raw-json-input'),
    formatRawJsonBtn: document.getElementById('format-raw-json-btn'),
    applyRawJsonBtn: document.getElementById('apply-raw-json-btn'),
    dirtyIndicator: document.getElementById('dirty-indicator'),
  };

  const state = {
    schema: [],
    defaults: {},
    savedConfig: {},
    draftConfig: {},
    configPath: '',
    configExists: true,
    rawJsonDirty: false,
    isLoaded: false,
    isLoading: false,
    isSaving: false,
    loadSeq: 0,
    activeCategory: '',
  };

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function stableStringify(obj) {
    if (Array.isArray(obj)) {
      return `[${obj.map(stableStringify).join(',')}]`;
    }
    if (obj && typeof obj === 'object') {
      const keys = Object.keys(obj).sort();
      return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
    }
    return JSON.stringify(obj);
  }

  function sendRuntimeMessage(message) {
    return new Promise((resolve, reject) => {
      if (!extApi || !extApi.runtime || !extApi.runtime.sendMessage) {
        reject(new Error('拡張機能ランタイムAPIが利用できません。'));
        return;
      }
      // callbackとPromiseの双方をサポートする環境での二重解決を防ぐ
      let settled = false;
      const done = (fn, arg) => {
        if (settled) return;
        settled = true;
        fn(arg);
      };
      try {
        const maybePromise = extApi.runtime.sendMessage(message, (response) => {
          const lastErr = extApi.runtime.lastError;
          if (lastErr) {
            done(reject, new Error(lastErr.message || 'バックグラウンド通信に失敗しました。'));
            return;
          }
          done(resolve, response);
        });
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(
            (res) => done(resolve, res),
            (err) => done(reject, err)
          );
        }
      } catch (err) {
        done(reject, err);
      }
    });
  }

  function unwrapResponse(response) {
    if (!response || typeof response !== 'object') {
      throw new Error('ブリッジサーバーからの応答が空です。');
    }
    const payload = response.data && typeof response.data === 'object' ? response.data : response;
    if (response.ok === false || response.success === false || payload.ok === false || payload.success === false) {
      throw new Error(
        payload.message || payload.error || response.error || response.message || '設定の取得・保存に失敗しました。'
      );
    }
    if (!payload.config && !payload.raw) {
      throw new Error(response.error || '設定データが含まれていません。');
    }
    return payload;
  }

  function setStatusBadge(text, variant = '') {
    dom.statusBadge.textContent = text;
    dom.statusBadge.className = variant ? `badge ${variant}` : 'badge';
  }

  function showBanner(message, type = '') {
    dom.statusBanner.textContent = message;
    dom.statusBanner.className = type ? `status-banner ${type}` : 'status-banner';
    if (typeof dom.statusBanner.scrollIntoView === 'function') {
      dom.statusBanner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }

  function hideBanner() {
    dom.statusBanner.className = 'status-banner hidden';
    dom.statusBanner.textContent = '';
  }

  function setViewState(mode, errorText = '') {
    dom.loadingState.classList.toggle('hidden', mode !== 'loading');
    dom.errorState.classList.toggle('hidden', mode !== 'error');
    dom.configForm.classList.toggle('hidden', mode !== 'ready');
    if (mode === 'error') {
      dom.errorMessage.textContent = errorText || '設定の読み込みに失敗しました。';
    }
  }

  function isDirty() {
    return state.rawJsonDirty || stableStringify(state.draftConfig) !== stableStringify(state.savedConfig);
  }

  function canSave() {
    return state.isLoaded && !state.isLoading && !state.isSaving && (isDirty() || !state.configExists);
  }

  function syncRawJsonEditor() {
    if (!dom.rawJsonInput) return;
    dom.rawJsonInput.value = JSON.stringify(state.draftConfig, null, 2);
    state.rawJsonDirty = false;
  }

  function updateDirtyUI() {
    const dirty = state.isLoaded && isDirty();
    const saveDisabled = !canSave();
    const busy = state.isLoading || state.isSaving;
    if (dom.reloadBtn) dom.reloadBtn.disabled = busy;
    if (dom.retryBtn) dom.retryBtn.disabled = busy;
    dom.saveBtn.disabled = saveDisabled;
    dom.footerSaveBtn.disabled = saveDisabled;
    dom.resetBtn.disabled = !state.isLoaded || busy || !dirty;
    dom.dirtyIndicator.classList.toggle('is-dirty', dirty);
    dom.dirtyIndicator.textContent = state.isSaving
      ? '保存しています...'
      : !state.isLoaded
        ? (state.isLoading ? '読み込み中...' : '未接続')
        : dirty
          ? '未保存の変更があります'
          : !state.configExists
            ? '未作成（保存で config.json を作成します）'
            : '変更はありません';
  }

  function captureFieldFocus(key) {
    const active = document.activeElement;
    if (!active || !dom.sectionsContainer || !dom.sectionsContainer.contains(active)) {
      return null;
    }
    const row = typeof active.closest === 'function' ? active.closest('[data-field-key]') : null;
    if (!row || row.dataset.fieldKey !== key) return null;
    const snapshot = {
      key,
      isTextInput: active.tagName === 'INPUT' && active.type === 'text',
      selStart: null,
      selEnd: null,
    };
    if (snapshot.isTextInput && typeof active.selectionStart === 'number') {
      snapshot.selStart = active.selectionStart;
      snapshot.selEnd = active.selectionEnd;
    }
    return snapshot;
  }

  function restoreFieldFocus(snapshot) {
    if (!snapshot || !dom.sectionsContainer) return;
    const rows = dom.sectionsContainer.querySelectorAll('[data-field-key]');
    let targetRow = null;
    for (const row of rows) {
      if (row.dataset.fieldKey === snapshot.key) {
        targetRow = row;
        break;
      }
    }
    if (!targetRow) return;
    const targetEl = targetRow.querySelector('input, select, .segment-btn.active, button');
    if (!targetEl || typeof targetEl.focus !== 'function') return;
    targetEl.focus({ preventScroll: true });
    if (snapshot.isTextInput && targetEl.tagName === 'INPUT' && targetEl.type === 'text' && snapshot.selStart !== null) {
      try {
        targetEl.setSelectionRange(snapshot.selStart, snapshot.selEnd);
      } catch (_err) {
        // 選択範囲復元非対応の環境は無視する
      }
    }
  }

  function setDraftValue(key, value) {
    let rawSynced = false;
    if (state.rawJsonDirty && dom.rawJsonInput) {
      try {
        const parsed = JSON.parse(dom.rawJsonInput.value);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          state.draftConfig = parsed;
          rawSynced = true;
        }
      } catch (_err) {
        // 構文エラー編集中の生JSONは破棄せず保持する
      }
    }
    state.draftConfig[key] = value;
    if (rawSynced) {
      const focusSnapshot = captureFieldFocus(key);
      renderForm();
      restoreFieldFocus(focusSnapshot);
      return;
    }
    if (!state.rawJsonDirty) {
      syncRawJsonEditor();
    }
    updateDirtyUI();
  }

/* __OPTIONS_CONTROLS_JS__ */

  function setActiveNav(categoryKey) {
    state.activeCategory = categoryKey;
    const navButtons = dom.categoryNav.querySelectorAll('.nav-item');
    navButtons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.category === categoryKey);
    });
  }

  function renderForm() {
    dom.categoryNav.innerHTML = '';
    dom.sectionsContainer.innerHTML = '';

    const groups = groupSchemaByCategory(state.schema);
    if (groups.length === 0) {
      state.activeCategory = '';
    }
    const hasExistingActive = groups.some(([catKey]) => catKey === state.activeCategory);
    groups.forEach(([categoryKey, specs], index) => {
      const catInfo = getCategoryInfo(categoryKey);
      const sectionId = `section-${categoryKey}`;

      const navBtn = document.createElement('button');
      navBtn.type = 'button';
      navBtn.className = 'nav-item';
      navBtn.dataset.category = categoryKey;
      navBtn.textContent = catInfo.label;
      if (hasExistingActive ? categoryKey === state.activeCategory : index === 0) {
        navBtn.classList.add('active');
        state.activeCategory = categoryKey;
      }
      navBtn.addEventListener('click', () => {
        setActiveNav(categoryKey);
        const target = document.getElementById(sectionId);
        if (target) {
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
      dom.categoryNav.appendChild(navBtn);

      const section = document.createElement('section');
      section.id = sectionId;
      section.className = 'config-card';

      const header = document.createElement('div');
      header.className = 'section-header';
      const h2 = document.createElement('h2');
      h2.className = 'section-title';
      h2.textContent = catInfo.label;
      header.appendChild(h2);

      const fieldList = document.createElement('div');
      fieldList.className = 'field-list';
      for (const spec of specs) {
        fieldList.appendChild(createFieldRow(spec));
      }

      section.append(header, fieldList);
      dom.sectionsContainer.appendChild(section);
    });

    syncRawJsonEditor();
    updateDirtyUI();
  }

  function applyLoadedPayload(payload) {
    state.schema = Array.isArray(payload.schema) ? payload.schema : [];
    state.defaults = payload.defaults && typeof payload.defaults === 'object'
      ? deepClone(payload.defaults)
      : {};
    // 未知のカスタムキーを保持するため effective(config) に raw を重ねる
    const rawMerged = payload.config && typeof payload.config === 'object'
      ? deepClone(payload.config)
      : deepClone(state.defaults);
    if (payload.raw && typeof payload.raw === 'object') {
      Object.assign(rawMerged, deepClone(payload.raw));
    }
    // 既存config.jsonの旧形式値で保存時バリデーション失敗するのを防ぐため読込時に正規化する
    const baseConfig = normalizeConfigBySchema(rawMerged, state.schema);

    state.savedConfig = deepClone(baseConfig);
    state.draftConfig = deepClone(baseConfig);
    state.configPath = payload.config_path || 'ai_meta/config.json';
    state.configExists = payload.exists !== false;
    state.rawJsonDirty = false;
    state.isLoaded = true;
    state.isLoading = false;

    if (!state.configExists) {
      setStatusBadge('未作成 (デフォルト)', 'warn');
    } else {
      setStatusBadge('接続済み', 'ok');
    }
    dom.projectPath.textContent = `設定ファイル: ${state.configPath}`;
    dom.projectPath.title = state.configPath;

    setViewState('ready');
    renderForm();
  }

  async function loadConfig() {
    if (state.isLoading || state.isSaving) return;
    const reqSeq = ++state.loadSeq;
    state.isLoaded = false;
    state.isLoading = true;
    hideBanner();
    setViewState('loading');
    setStatusBadge('読み込み中...');
    updateDirtyUI();
    try {
      const response = await sendRuntimeMessage({ type: MESSAGE_TYPES.GET_CONFIG });
      if (reqSeq !== state.loadSeq) return;
      const payload = unwrapResponse(response);
      applyLoadedPayload(payload);
    } catch (err) {
      if (reqSeq !== state.loadSeq) return;
      state.isLoaded = false;
      setStatusBadge('接続エラー', 'err');
      setViewState('error', err && err.message ? err.message : String(err));
    } finally {
      if (reqSeq === state.loadSeq) {
        state.isLoading = false;
        updateDirtyUI();
      }
    }
  }

  async function saveConfig() {
    if (!canSave()) return;
    if (state.rawJsonDirty && dom.rawJsonInput) {
      try {
        const parsed = JSON.parse(dom.rawJsonInput.value);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('ルートはJSONオブジェクトである必要があります。');
        }
        state.draftConfig = parsed;
        state.rawJsonDirty = false;
        renderForm();
      } catch (err) {
        showBanner(`JSON構文エラー: ${err && err.message ? err.message : String(err)}`, 'err');
        return;
      }
    }
    state.isSaving = true;
    hideBanner();
    updateDirtyUI();
    try {
      const payloadToSave = deepClone(state.draftConfig);
      // 生JSON編集でのカスタムキー削除も確実に反映するため replace: true で全体保存する
      const response = await sendRuntimeMessage({
        type: MESSAGE_TYPES.SAVE_CONFIG,
        config: payloadToSave,
        replace: true,
      });
      const payload = unwrapResponse(response);
      applyLoadedPayload(payload);
      showBanner('config.json を保存しました。', 'ok');
    } catch (err) {
      showBanner(`保存に失敗しました: ${err && err.message ? err.message : String(err)}`, 'err');
    } finally {
      state.isSaving = false;
      updateDirtyUI();
    }
  }

  function resetDraft() {
    if (!state.isLoaded || state.isLoading || state.isSaving) return;
    state.draftConfig = deepClone(state.savedConfig);
    state.rawJsonDirty = false;
    hideBanner();
    renderForm();
    showBanner('未保存の変更を破棄しました。', 'warn');
  }

  function formatRawJson() {
    try {
      const parsed = JSON.parse(dom.rawJsonInput.value);
      dom.rawJsonInput.value = JSON.stringify(parsed, null, 2);
      hideBanner();
    } catch (err) {
      showBanner(`JSON構文エラー: ${err.message}`, 'err');
    }
  }

  function applyRawJsonToForm() {
    try {
      const parsed = JSON.parse(dom.rawJsonInput.value);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('ルートはJSONオブジェクトである必要があります。');
      }
      state.draftConfig = parsed;
      state.rawJsonDirty = false;
      renderForm();
      showBanner('JSONの内容をフォームへ反映しました。保存ボタンで確定してください。', 'ok');
    } catch (err) {
      showBanner(`JSON反映エラー: ${err.message}`, 'err');
    }
  }

  function bindEvents() {
    dom.reloadBtn.addEventListener('click', () => {
      loadConfig();
    });
    dom.retryBtn.addEventListener('click', () => {
      loadConfig();
    });
    dom.resetBtn.addEventListener('click', () => {
      resetDraft();
    });
    dom.saveBtn.addEventListener('click', () => {
      saveConfig();
    });
    dom.footerSaveBtn.addEventListener('click', () => {
      saveConfig();
    });
    dom.formatRawJsonBtn.addEventListener('click', () => {
      formatRawJson();
    });
    dom.applyRawJsonBtn.addEventListener('click', () => {
      applyRawJsonToForm();
    });
    if (dom.rawJsonInput) {
      dom.rawJsonInput.addEventListener('input', () => {
        state.rawJsonDirty = true;
        updateDirtyUI();
      });
    }
    dom.configForm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      saveConfig();
    });
  }

  bindEvents();
  loadConfig();
})();
