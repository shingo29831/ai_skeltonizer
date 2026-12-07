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
