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

  const CATEGORY_META = {
    general: { label: '一般設定', order: 1 },
    bundle: { label: 'バンドル・解析', order: 2 },
    write_policy: { label: '書き込みポリシー', order: 3 },
    commands: { label: 'テスト・静的解析', order: 4 },
    two_stage: { label: '2段階コンテキスト探索', order: 5 },
    handoff: { label: '自動タブ引き継ぎ', order: 6 },
    version: { label: '自動バージョン管理', order: 7 },
    organize: { label: '階層整理', order: 8 },
    slide: { label: 'スライド設定', order: 9 },
  };

  function normalizeConfigBySchema(configObj, schema) {
    const normalized = deepClone(configObj && typeof configObj === 'object' ? configObj : {});
    if (!Array.isArray(schema)) return normalized;
    for (const spec of schema) {
      const key = spec && spec.key;
      if (!key || !Object.prototype.hasOwnProperty.call(normalized, key)) continue;
      const val = normalized[key];
      if (spec.type === 'string_list') {
        if (Array.isArray(val)) {
          normalized[key] = val
            .map((item) => (
              typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
                ? String(item).trim()
                : ''
            ))
            .filter(Boolean);
        } else if (typeof val === 'string') {
          const trimmed = val.trim();
          normalized[key] = trimmed ? [trimmed] : [];
        } else {
          normalized[key] = Array.isArray(spec.default) ? [...spec.default] : [];
        }
      } else if (spec.type === 'boolean') {
        if (typeof val !== 'boolean') {
          if (typeof val === 'string') {
            const lowered = val.trim().toLowerCase();
            if (lowered === 'true' || lowered === '1' || lowered === 'yes' || lowered === 'on') {
              normalized[key] = true;
            } else if (lowered === 'false' || lowered === '0' || lowered === 'no' || lowered === 'off' || lowered === '') {
              normalized[key] = false;
            } else {
              normalized[key] = typeof spec.default === 'boolean' ? spec.default : false;
            }
          } else if (typeof val === 'number' && Number.isFinite(val)) {
            normalized[key] = val !== 0;
          } else {
            normalized[key] = typeof spec.default === 'boolean' ? spec.default : false;
          }
        }
      } else if (spec.type === 'integer') {
        const min = typeof spec.min === 'number' ? spec.min : -Infinity;
        const max = typeof spec.max === 'number' ? spec.max : Infinity;
        const fallback = typeof spec.default === 'number' ? spec.default : (Number.isFinite(min) ? min : 0);
        let parsed = Number.NaN;
        if (typeof val === 'number' && Number.isFinite(val)) {
          parsed = val;
        } else if (typeof val === 'string' && val.trim() !== '') {
          parsed = Number(val.trim());
        }
        normalized[key] = Number.isFinite(parsed)
          ? Math.min(max, Math.max(min, Math.trunc(parsed)))
          : fallback;
      } else if (spec.type === 'select') {
        const choices = Array.isArray(spec.choices) ? spec.choices : [];
        const fallback = typeof spec.default === 'string' ? spec.default : (choices[0] || '');
        const cleaned = typeof val === 'string' ? val.trim().toLowerCase() : '';
        if (choices.length > 0) {
          normalized[key] = choices.includes(cleaned) ? cleaned : fallback;
        } else {
          normalized[key] = cleaned || fallback;
        }
      } else if (spec.type === 'string') {
        const fallback = typeof spec.default === 'string' ? spec.default : '';
        const cleaned = typeof val === 'string' ? val.trim() : '';
        normalized[key] = cleaned || fallback;
      }
    }
    return normalized;
  }

  function getCategoryInfo(categoryKey) {
    const meta = CATEGORY_META[categoryKey];
    if (meta) return meta;
    return { label: categoryKey || 'その他', order: 99 };
  }

  function groupSchemaByCategory(schema) {
    const map = new Map();
    for (const item of schema) {
      const cat = item.category || 'general';
      if (!map.has(cat)) {
        map.set(cat, []);
      }
      map.get(cat).push(item);
    }
    return Array.from(map.entries()).sort((a, b) => {
      const orderDiff = getCategoryInfo(a[0]).order - getCategoryInfo(b[0]).order;
      return orderDiff !== 0 ? orderDiff : a[0].localeCompare(b[0]);
    });
  }

  function createBooleanControl(spec, value) {
    const label = document.createElement('label');
    label.className = 'toggle-switch';

    const input = document.createElement('input');
    input.type = 'checkbox';
    input.className = 'toggle-input';
    input.checked = Boolean(value);
    input.setAttribute('aria-label', spec.label || spec.key);
    input.addEventListener('change', () => {
      setDraftValue(spec.key, input.checked);
    });

    const slider = document.createElement('span');
    slider.className = 'toggle-slider';

    label.append(input, slider);
    return label;
  }

  function createSelectControl(spec, value) {
    const choices = Array.isArray(spec.choices) ? spec.choices : [];
    const current = String(value ?? spec.default ?? '');

    if (choices.length > 0 && choices.length <= 5) {
      const group = document.createElement('div');
      group.className = 'segmented-control';
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', spec.label || spec.key);

      const buttons = [];
      for (const choice of choices) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'segment-btn';
        btn.textContent = choice;
        const active = choice === current;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
        btn.addEventListener('click', () => {
          for (const b of buttons) {
            const isTarget = b === btn;
            b.classList.toggle('active', isTarget);
            b.setAttribute('aria-pressed', String(isTarget));
          }
          setDraftValue(spec.key, choice);
        });
        buttons.push(btn);
        group.appendChild(btn);
      }
      return group;
    }

    const select = document.createElement('select');
    select.className = 'select-input';
    select.setAttribute('aria-label', spec.label || spec.key);
    for (const choice of choices) {
      const opt = document.createElement('option');
      opt.value = choice;
      opt.textContent = choice;
      if (choice === current) opt.selected = true;
      select.appendChild(opt);
    }
    select.addEventListener('change', () => {
      setDraftValue(spec.key, select.value);
    });
    return select;
  }

  function createIntegerControl(spec, value) {
    const min = typeof spec.min === 'number' ? spec.min : 0;
    const max = typeof spec.max === 'number' ? spec.max : 999999;
    const step = max >= 10000 ? 500 : 1;
    const initialNum = typeof value === 'number' && Number.isFinite(value)
      ? value
      : (typeof spec.default === 'number' ? spec.default : min);

    const wrapper = document.createElement('div');
    wrapper.className = 'stepper';

    const decBtn = document.createElement('button');
    decBtn.type = 'button';
    decBtn.className = 'step-btn';
    decBtn.textContent = '−';
    decBtn.setAttribute('aria-label', `${spec.label || spec.key} を減らす`);

    const input = document.createElement('input');
    input.type = 'number';
    input.className = 'num-input';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(initialNum);
    input.setAttribute('aria-label', spec.label || spec.key);

    const incBtn = document.createElement('button');
    incBtn.type = 'button';
    incBtn.className = 'step-btn';
    incBtn.textContent = '+';
    incBtn.setAttribute('aria-label', `${spec.label || spec.key} を増やす`);

    const applyNumber = (rawNum) => {
      if (!Number.isFinite(rawNum)) {
        const fallback = typeof state.draftConfig[spec.key] === 'number' ? state.draftConfig[spec.key] : initialNum;
        input.value = String(fallback);
        return;
      }
      const clamped = Math.min(max, Math.max(min, Math.trunc(rawNum)));
      input.value = String(clamped);
      setDraftValue(spec.key, clamped);
    };

    const readInputNumber = () => {
      const trimmed = input.value.trim();
      if (!trimmed) return Number.NaN;
      return Number(trimmed);
    };

    decBtn.addEventListener('click', () => {
      const cur = readInputNumber();
      applyNumber((Number.isFinite(cur) ? cur : min) - step);
    });

    incBtn.addEventListener('click', () => {
      const cur = readInputNumber();
      applyNumber((Number.isFinite(cur) ? cur : min) + step);
    });

    // フォーカスを外さずEnter送信や保存を押しても変更が反映されるようinputで即時同期する
    input.addEventListener('input', () => {
      const parsed = readInputNumber();
      if (Number.isFinite(parsed)) {
        const clamped = Math.min(max, Math.max(min, Math.trunc(parsed)));
        setDraftValue(spec.key, clamped);
      }
    });

    input.addEventListener('change', () => {
      applyNumber(readInputNumber());
    });

    wrapper.append(decBtn, input, incBtn);
    return wrapper;
  }

  function createStringControl(spec, value) {
    const input = document.createElement('input');
    input.type = 'text';
    input.className = spec.key.includes('path') || spec.key.includes('file') ? 'text-input code-input' : 'text-input';
    input.value = typeof value === 'string' ? value : String(spec.default ?? '');
    input.placeholder = typeof spec.default === 'string' ? spec.default : '';
    input.setAttribute('aria-label', spec.label || spec.key);
    input.addEventListener('input', () => {
      setDraftValue(spec.key, input.value);
    });
    return input;
  }

  function createStringListControl(spec, value) {
    const items = Array.isArray(value) ? [...value] : [];
    const editor = document.createElement('div');
    editor.className = 'list-editor';

    const listEl = document.createElement('div');
    listEl.className = 'list-items';

    const renderChips = () => {
      listEl.innerHTML = '';
      if (items.length === 0) {
        const empty = document.createElement('span');
        empty.className = 'field-hint';
        empty.textContent = '項目なし';
        listEl.appendChild(empty);
        return;
      }
      items.forEach((entry, idx) => {
        const chip = document.createElement('span');
        chip.className = 'list-chip';

        const text = document.createElement('span');
        text.textContent = entry;

        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'btn-icon-remove';
        removeBtn.textContent = '×';
        removeBtn.title = '削除';
        removeBtn.setAttribute('aria-label', `${entry} を削除`);
        removeBtn.addEventListener('click', () => {
          items.splice(idx, 1);
          renderChips();
          setDraftValue(spec.key, [...items]);
        });

        chip.append(text, removeBtn);
        listEl.appendChild(chip);
      });
    };

    const addRow = document.createElement('div');
    addRow.className = 'list-add-row';

    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'text-input code-input';
    input.placeholder = '新しい項目を入力して追加...';
    input.setAttribute('aria-label', `${spec.label || spec.key} に追加`);

    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'btn-secondary btn-add';
    addBtn.textContent = '追加';

    const commitItem = () => {
      const trimmed = input.value.trim();
      if (!trimmed) return;
      items.push(trimmed);
      input.value = '';
      renderChips();
      setDraftValue(spec.key, [...items]);
    };

    addBtn.addEventListener('click', commitItem);
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        commitItem();
      }
    });

    renderChips();
    addRow.append(input, addBtn);
    editor.append(listEl, addRow);
    return editor;
  }

  function createFieldRow(spec) {
    const row = document.createElement('div');
    const isStacked = spec.type === 'string_list' || spec.type === 'string';
    row.className = isStacked ? 'field-row is-stacked' : 'field-row';
    row.dataset.fieldKey = spec.key;

    const meta = document.createElement('div');
    meta.className = 'field-meta';

    const title = document.createElement('div');
    title.className = 'field-label';
    title.textContent = spec.label || spec.key;

    const keyTag = document.createElement('span');
    keyTag.className = 'field-key';
    keyTag.textContent = spec.key;
    title.appendChild(keyTag);

    const desc = document.createElement('div');
    desc.className = 'field-desc';
    desc.textContent = spec.description || '';

    meta.append(title, desc);

    const value = Object.prototype.hasOwnProperty.call(state.draftConfig, spec.key)
      ? state.draftConfig[spec.key]
      : spec.default;

    let control;
    if (spec.type === 'boolean') {
      control = createBooleanControl(spec, value);
    } else if (spec.type === 'select') {
      control = createSelectControl(spec, value);
    } else if (spec.type === 'integer') {
      control = createIntegerControl(spec, value);
    } else if (spec.type === 'string_list') {
      control = createStringListControl(spec, value);
    } else {
      control = createStringControl(spec, value);
    }

    const controlWrap = document.createElement('div');
    controlWrap.className = 'field-control';
    controlWrap.appendChild(control);

    row.append(meta, controlWrap);
    return row;
  }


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
