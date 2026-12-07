function isOrganizeMenuDisabled() {
      return Boolean(actionPending || splitPending || configInferPending || reverifyPending);
    }

    function createCandidateBucket() {
      return {
        loaded: false,
        loading: false,
        error: '',
        items: [],
        selectedSet: new Set(),
        knownSet: new Set(),
        reqSeq: 0,
        inputs: [],
      };
    }
    let lastCandidateProjectRoot = '';
    let splitCandidates = createCandidateBucket();
    let organizeCandidates = createCandidateBucket();

    function resetCandidateBuckets() {
      splitCandidates = createCandidateBucket();
      organizeCandidates = createCandidateBucket();
      const menuDisabled = isOrganizeMenuDisabled();
      rebuildCandidateListDom('split', menuDisabled);
      rebuildCandidateListDom('organize', menuDisabled);
    }

    function getCandidateKey(mode, item) {
      if (!item) return '';
      return mode === 'split' ? String(item.rel_path || '') : String(item.rel_dir || '');
    }

    function syncCandidateSelection(bucket, items, mode) {
      const list = Array.isArray(items) ? items : [];
      const nextKnown = new Set();
      const nextSelected = new Set();
      const isInitial = !bucket.loaded && bucket.knownSet.size === 0;
      for (let i = 0; i < list.length; i += 1) {
        const key = getCandidateKey(mode, list[i]);
        if (!key) continue;
        nextKnown.add(key);
        // 初回取得時は既定で全選択とし、再取得時は既存候補のチェック状態を保持して新規候補のみ既定選択
        if (isInitial || !bucket.knownSet.has(key) || bucket.selectedSet.has(key)) {
          nextSelected.add(key);
        }
      }
      bucket.items = list;
      bucket.knownSet = nextKnown;
      bucket.selectedSet = nextSelected;
      bucket.loaded = true;
      bucket.loading = false;
      bucket.error = '';
    }

    function getSelectedCandidateKeys(mode) {
      const bucket = mode === 'split' ? splitCandidates : organizeCandidates;
      const result = [];
      for (let i = 0; i < bucket.items.length; i += 1) {
        const key = getCandidateKey(mode, bucket.items[i]);
        if (key && bucket.selectedSet.has(key)) {
          result.push(key);
        }
      }
      return result;
    }

    function getCandidateSectionElements(mode) {
      if (mode === 'split') {
        return {
          bucket: splitCandidates,
          listEl: splitCandList,
          countBadge: splitCountBadge,
          refreshBtn: splitRefreshBtn,
          selectAllBtn: splitSelectAllBtn,
          clearAllBtn: splitClearAllBtn,
          warnEl: splitWarnEl,
          execBtn: organizeCodeSplitBtn,
          hasFetcher: typeof actions.onGetBloatTargets === 'function',
          emptyText: '肥大化ファイルは検出されませんでした',
          loadingText: '肥大化ファイルをスキャン中...',
        };
      }
      return {
        bucket: organizeCandidates,
        listEl: orgCandList,
        countBadge: orgCountBadge,
        refreshBtn: orgRefreshBtn,
        selectAllBtn: orgSelectAllBtn,
        clearAllBtn: orgClearAllBtn,
        warnEl: orgWarnEl,
        execBtn: organizeHierarchyBtn,
        hasFetcher: typeof actions.onGetOrganizeTargets === 'function',
        emptyText: '過密ディレクトリは検出されませんでした',
        loadingText: '過密ディレクトリをスキャン中...',
      };
    }

    function formatSplitMetaText(item) {
      const lines = Number(item && item.lines ? item.lines : 0);
      const chars = Number(item && item.chars ? item.chars : 0);
      const charsText = chars >= 1000 ? ((chars / 1000).toFixed(1) + 'k字') : (chars + '字');
      return lines + '行 · ' + charsText;
    }

    function formatOrganizeMetaText(item) {
      const count = Number(item && item.file_count ? item.file_count : 0);
      const lines = Number(item && item.total_lines ? item.total_lines : 0);
      return count + 'ファイル · 合計' + lines + '行';
    }

    function syncCandidateSectionControls(mode, menuDisabled) {
      const els = getCandidateSectionElements(mode);
      const bucket = els.bucket;
      const disabledBase = Boolean(menuDisabled);
      const total = bucket.items.length;
      let selectedCount = 0;
      for (let i = 0; i < bucket.items.length; i += 1) {
        const key = getCandidateKey(mode, bucket.items[i]);
        if (key && bucket.selectedSet.has(key)) selectedCount += 1;
      }
      for (let i = 0; i < bucket.inputs.length; i += 1) {
        const entry = bucket.inputs[i];
        entry.input.checked = bucket.selectedSet.has(entry.key);
        entry.input.disabled = disabledBase || bucket.loading;
      }
      if (!els.hasFetcher) {
        els.countBadge.className = 'org-count-badge btn-hidden';
        els.refreshBtn.className = 'org-refresh-btn btn-hidden';
        els.selectAllBtn.disabled = true;
        els.clearAllBtn.disabled = true;
        els.warnEl.className = 'org-warn btn-hidden';
        els.execBtn.disabled = disabledBase;
        return;
      }
      els.refreshBtn.className = 'org-refresh-btn';
      els.refreshBtn.disabled = disabledBase || bucket.loading;
      if (bucket.loaded) {
        els.countBadge.textContent = selectedCount + '/' + total + '件';
        els.countBadge.className = 'org-count-badge';
      } else {
        els.countBadge.className = 'org-count-badge btn-hidden';
      }
      els.selectAllBtn.disabled = disabledBase || bucket.loading || total === 0 || selectedCount === total;
      els.clearAllBtn.disabled = disabledBase || bucket.loading || total === 0 || selectedCount === 0;
      const showZeroWarn = Boolean(bucket.loaded && total > 0 && selectedCount === 0);
      els.warnEl.className = showZeroWarn ? 'org-warn' : 'org-warn btn-hidden';
      const blockedByCandidate = bucket.loading || (bucket.loaded && (total === 0 || selectedCount === 0)) || Boolean(bucket.error && total === 0);
      els.execBtn.disabled = disabledBase || blockedByCandidate;
    }

    function rebuildCandidateListDom(mode, menuDisabled) {
      const els = getCandidateSectionElements(mode);
      const bucket = els.bucket;
      bucket.inputs = [];
      els.listEl.replaceChildren();
      if (!els.hasFetcher) {
        els.listEl.className = 'org-cand-list btn-hidden';
        syncCandidateSectionControls(mode, menuDisabled);
        return;
      }
      els.listEl.className = 'org-cand-list';
      if (bucket.loading && bucket.items.length === 0) {
        const msg = document.createElement('div');
        msg.className = 'org-cand-empty';
        msg.textContent = els.loadingText;
        els.listEl.appendChild(msg);
        syncCandidateSectionControls(mode, menuDisabled);
        return;
      }
      if (bucket.error) {
        const errEl = document.createElement('div');
        errEl.className = 'org-cand-err';
        errEl.textContent = bucket.error;
        els.listEl.appendChild(errEl);
        if (bucket.items.length === 0) {
          syncCandidateSectionControls(mode, menuDisabled);
          return;
        }
      }
      if (!bucket.loaded) {
        const hint = document.createElement('div');
        hint.className = 'org-cand-empty';
        hint.textContent = '↻ で候補をスキャンします';
        els.listEl.appendChild(hint);
        syncCandidateSectionControls(mode, menuDisabled);
        return;
      }
      if (bucket.items.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'org-cand-empty';
        emptyEl.textContent = els.emptyText;
        els.listEl.appendChild(emptyEl);
        syncCandidateSectionControls(mode, menuDisabled);
        return;
      }
      for (let i = 0; i < bucket.items.length; i += 1) {
        const item = bucket.items[i] || {};
        const key = getCandidateKey(mode, item);
        if (!key) continue;
        const row = document.createElement('label');
        row.className = 'org-cand-item';
        const metaText = mode === 'split' ? formatSplitMetaText(item) : formatOrganizeMetaText(item);
        row.title = key + ' (' + metaText + ')';
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'org-check';
        cb.checked = bucket.selectedSet.has(key);
        cb.addEventListener('click', (ev) => ev.stopPropagation());
        cb.addEventListener('change', (ev) => {
          ev.stopPropagation();
          if (cb.checked) {
            bucket.selectedSet.add(key);
          } else {
            bucket.selectedSet.delete(key);
          }
          syncCandidateSectionControls(mode, isOrganizeMenuDisabled());
        });
        const textWrap = document.createElement('div');
        textWrap.className = 'org-cand-text';
        const pathEl = document.createElement('span');
        pathEl.className = 'org-cand-path';
        pathEl.textContent = (mode === 'organize' && key === '.') ? '. (ルート)' : key;
        const metaEl = document.createElement('span');
        metaEl.className = 'org-cand-meta';
        metaEl.textContent = metaText;
        textWrap.appendChild(pathEl);
        textWrap.appendChild(metaEl);
        row.appendChild(cb);
        row.appendChild(textWrap);
        els.listEl.appendChild(row);
        bucket.inputs.push({ key, input: cb });
      }
      syncCandidateSectionControls(mode, menuDisabled);
    }

    function fetchCandidateTargets(mode, options) {
      const isSplit = mode === 'split';
      const bucket = isSplit ? splitCandidates : organizeCandidates;
      const fetcher = isSplit ? actions.onGetBloatTargets : actions.onGetOrganizeTargets;
      if (typeof fetcher !== 'function') return;
      if (bucket.loading && !(options && options.force)) return;
      const reqSeq = ++bucket.reqSeq;
      const projectSnapshot = currentState ? String(currentState.projectRoot || '') : '';
      bucket.loading = true;
      bucket.error = '';
      rebuildCandidateListDom(mode, isOrganizeMenuDisabled());
      fetcher((res) => {
        if (reqSeq !== bucket.reqSeq) return;
        const activeRoot = currentState ? String(currentState.projectRoot || '') : '';
        if (projectSnapshot && activeRoot && projectSnapshot !== activeRoot) return;
        bucket.loading = false;
        const data = (res && res.data) || {};
        if (!res || !res.reachable || !res.connected || !data.ok) {
          bucket.error = String((data && data.message) || (res && res.error) || '候補の取得に失敗しました');
          rebuildCandidateListDom(mode, isOrganizeMenuDisabled());
          return;
        }
        const rawItems = isSplit ? data.files : data.dirs;
        syncCandidateSelection(bucket, rawItems, mode);
        rebuildCandidateListDom(mode, isOrganizeMenuDisabled());
      });
    }

    function setAllCandidatesChecked(mode, checked) {
      const bucket = mode === 'split' ? splitCandidates : organizeCandidates;
      const menuDisabled = isOrganizeMenuDisabled();
      if (menuDisabled || bucket.loading || bucket.items.length === 0) return;
      if (checked) {
        for (let i = 0; i < bucket.items.length; i += 1) {
          const key = getCandidateKey(mode, bucket.items[i]);
          if (key) bucket.selectedSet.add(key);
        }
      } else {
        bucket.selectedSet.clear();
      }
      syncCandidateSectionControls(mode, menuDisabled);
    }


    function createOrganizeFilesBucket() {
      return {
        loaded: false,
        loading: false,
        error: '',
        items: [],
        selectedSet: new Set(),
        knownSet: new Set(),
        reqSeq: 0,
        inputs: [],
      };
    }
    let organizeModalStep = 1;
    let organizeFilesBucket = createOrganizeFilesBucket();


    function getOrganizeOptions() {
      return {
        allow_split: Boolean(optSplit.checkbox.checked),
        allow_rename: Boolean(optRename.checkbox.checked),
        allow_move: Boolean(optMove.checkbox.checked),
      };
    }


    function hasAnyOrganizeOption(opts) {
      const o = opts || getOrganizeOptions();
      return Boolean(o.allow_split || o.allow_rename || o.allow_move);
    }


    function normalizeOrganizeFileItem(raw) {
      if (typeof raw === 'string') {
        const p = raw.trim();
        return p ? { rel_path: p, lines: 0, chars: 0 } : null;
      }
      if (!raw || typeof raw !== 'object') return null;
      const p = String(raw.rel_path || raw.path || raw.file || '').trim();
      if (!p) return null;
      return {
        rel_path: p,
        lines: Number(raw.lines || 0),
        chars: Number(raw.chars || 0),
      };
    }


    function formatOrganizeFileMeta(item) {
      const lines = Number(item && item.lines ? item.lines : 0);
      const chars = Number(item && item.chars ? item.chars : 0);
      if (lines <= 0 && chars <= 0) return '';
      const charsText = chars >= 1000 ? ((chars / 1000).toFixed(1) + 'k字') : (chars + '字');
      return lines + '行 · ' + charsText;
    }


    function resetOrganizeFilesBucket() {
      organizeFilesBucket = createOrganizeFilesBucket();
      rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
    }


    function cancelInFlightOrganizeFilesRequest() {
      if (organizeFilesBucket.loading) {
        organizeFilesBucket.reqSeq += 1;
        organizeFilesBucket.loading = false;
      }
    }


    function getSelectedOrganizeFiles() {
      const result = [];
      for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
        const key = organizeFilesBucket.items[i].rel_path;
        if (key && organizeFilesBucket.selectedSet.has(key)) {
          result.push(key);
        }
      }
      return result;
    }


    function syncOrganizeFileSelection(rawItems) {
      const list = [];
      const src = Array.isArray(rawItems) ? rawItems : [];
      for (let i = 0; i < src.length; i += 1) {
        const item = normalizeOrganizeFileItem(src[i]);
        if (item) list.push(item);
      }
      const nextKnown = new Set();
      const nextSelected = new Set();
      const isInitial = !organizeFilesBucket.loaded && organizeFilesBucket.knownSet.size === 0;
      for (let i = 0; i < list.length; i += 1) {
        const key = list[i].rel_path;
        nextKnown.add(key);
        // 初回取得時は既定で全選択とし、再取得時は既存チェック状態を保持
        if (isInitial || !organizeFilesBucket.knownSet.has(key) || organizeFilesBucket.selectedSet.has(key)) {
          nextSelected.add(key);
        }
      }
      organizeFilesBucket.items = list;
      organizeFilesBucket.knownSet = nextKnown;
      organizeFilesBucket.selectedSet = nextSelected;
      organizeFilesBucket.loaded = true;
      organizeFilesBucket.loading = false;
      organizeFilesBucket.error = '';
    }


    function renderSelectedOptionChips() {
      organizeSelectedOptsWrap.replaceChildren();
      const opts = getOrganizeOptions();
      const labels = [];
      if (opts.allow_split) labels.push('コード分割');
      if (opts.allow_rename) labels.push('ファイル名変更');
      if (opts.allow_move) labels.push('階層変更');
      for (let i = 0; i < labels.length; i += 1) {
        const chip = document.createElement('span');
        chip.className = 'org-opt-chip';
        chip.textContent = labels[i];
        organizeSelectedOptsWrap.appendChild(chip);
      }
    }


    function syncOrganizeModalControls(menuDisabled) {
      const disabledBase = Boolean(menuDisabled);
      const opts = getOrganizeOptions();
      const anyOpt = hasAnyOrganizeOption(opts);

      if (organizeModalStep === 1) {
        organizeModalStepBadge.textContent = 'ステップ 1 / 2 · オプション選択';
        organizeStep1Box.className = 'org-opt-list';
        organizeStep2Box.className = 'org-opt-list btn-hidden';
        organizeCancelBtn.className = 'btn btn-ghost';
        organizeBackBtn.className = 'btn btn-ghost btn-hidden';
        organizeConfirmOptsBtn.className = 'btn btn-split';
        organizeStartBtn.className = 'btn btn-organize btn-hidden';

        optSplit.checkbox.disabled = disabledBase;
        optRename.checkbox.disabled = disabledBase;
        optMove.checkbox.disabled = disabledBase;
        organizeOptWarnEl.className = anyOpt ? 'org-warn btn-hidden' : 'org-warn';
        organizeConfirmOptsBtn.disabled = disabledBase || !anyOpt;
        organizeCancelBtn.disabled = disabledBase;
        return;
      }

      organizeModalStepBadge.textContent = 'ステップ 2 / 2 · 対象ファイル選択';
      organizeStep1Box.className = 'org-opt-list btn-hidden';
      organizeStep2Box.className = 'org-opt-list';
      organizeCancelBtn.className = 'btn btn-ghost btn-hidden';
      organizeBackBtn.className = 'btn btn-ghost';
      organizeConfirmOptsBtn.className = 'btn btn-split btn-hidden';
      organizeStartBtn.className = 'btn btn-organize';
      renderSelectedOptionChips();

      const total = organizeFilesBucket.items.length;
      let selectedCount = 0;
      for (let i = 0; i < total; i += 1) {
        if (organizeFilesBucket.selectedSet.has(organizeFilesBucket.items[i].rel_path)) {
          selectedCount += 1;
        }
      }
      for (let i = 0; i < organizeFilesBucket.inputs.length; i += 1) {
        const entry = organizeFilesBucket.inputs[i];
        entry.input.checked = organizeFilesBucket.selectedSet.has(entry.key);
        entry.input.disabled = disabledBase || organizeFilesBucket.loading;
      }
      orgFilesRefreshBtn.disabled = disabledBase || organizeFilesBucket.loading;
      if (organizeFilesBucket.loaded) {
        orgFilesCountBadge.textContent = selectedCount + '/' + total + '件';
        orgFilesCountBadge.className = 'org-count-badge';
      } else {
        orgFilesCountBadge.className = 'org-count-badge btn-hidden';
      }
      orgFilesSelectAllBtn.disabled = disabledBase || organizeFilesBucket.loading || total === 0 || selectedCount === total;
      orgFilesClearAllBtn.disabled = disabledBase || organizeFilesBucket.loading || total === 0 || selectedCount === 0;
      const showZeroWarn = Boolean(organizeFilesBucket.loaded && total > 0 && selectedCount === 0);
      orgFilesWarnEl.className = showZeroWarn ? 'org-warn' : 'org-warn btn-hidden';
      organizeBackBtn.disabled = disabledBase;
      const blockedByFiles = organizeFilesBucket.loading || !organizeFilesBucket.loaded || total === 0 || selectedCount === 0;
      organizeStartBtn.disabled = disabledBase || !anyOpt || blockedByFiles;
    }


    function rebuildOrganizeFileListDom(menuDisabled) {
      organizeFilesBucket.inputs = [];
      orgFilesList.replaceChildren();
      if (organizeFilesBucket.loading && organizeFilesBucket.items.length === 0) {
        const msg = document.createElement('div');
        msg.className = 'org-cand-empty';
        msg.textContent = '対象ファイル一覧を取得中...';
        orgFilesList.appendChild(msg);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      if (organizeFilesBucket.error) {
        const errEl = document.createElement('div');
        errEl.className = 'org-cand-err';
        errEl.textContent = organizeFilesBucket.error;
        orgFilesList.appendChild(errEl);
        if (organizeFilesBucket.items.length === 0) {
          syncOrganizeModalControls(menuDisabled);
          return;
        }
      }
      if (!organizeFilesBucket.loaded) {
        const hint = document.createElement('div');
        hint.className = 'org-cand-empty';
        hint.textContent = '↻ で対象ファイル一覧を取得します';
        orgFilesList.appendChild(hint);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      if (organizeFilesBucket.items.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'org-cand-empty';
        emptyEl.textContent = '対象ファイルが見つかりませんでした';
        orgFilesList.appendChild(emptyEl);
        syncOrganizeModalControls(menuDisabled);
        return;
      }
      for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
        const item = organizeFilesBucket.items[i];
        const key = item.rel_path;
        const row = document.createElement('label');
        row.className = 'org-cand-item';
        const metaText = formatOrganizeFileMeta(item);
        row.title = metaText ? (key + ' (' + metaText + ')') : key;
        const cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.className = 'org-check';
        cb.checked = organizeFilesBucket.selectedSet.has(key);
        cb.addEventListener('click', (ev) => ev.stopPropagation());
        cb.addEventListener('change', (ev) => {
          ev.stopPropagation();
          if (cb.checked) {
            organizeFilesBucket.selectedSet.add(key);
          } else {
            organizeFilesBucket.selectedSet.delete(key);
          }
          syncOrganizeModalControls(isOrganizeMenuDisabled());
        });
        const textWrap = document.createElement('div');
        textWrap.className = 'org-cand-text';
        const pathEl = document.createElement('span');
        pathEl.className = 'org-cand-path';
        pathEl.textContent = key;
        textWrap.appendChild(pathEl);
        if (metaText) {
          const metaEl = document.createElement('span');
          metaEl.className = 'org-cand-meta';
          metaEl.textContent = metaText;
          textWrap.appendChild(metaEl);
        }
        row.appendChild(cb);
        row.appendChild(textWrap);
        orgFilesList.appendChild(row);
        organizeFilesBucket.inputs.push({ key, input: cb });
      }
      syncOrganizeModalControls(menuDisabled);
    }


    function requestOrganizeFilesFromBridge(organizeOptions, done) {
      if (typeof actions.onGetOrganizeFiles === 'function') {
        if (actions.onGetOrganizeFiles.length <= 1) {
          actions.onGetOrganizeFiles(done);
        } else {
          actions.onGetOrganizeFiles(organizeOptions, done);
        }
        return;
      }
      if (typeof bindingTransport !== 'undefined' && bindingTransport && typeof bindingTransport.getOrganizeFiles === 'function') {
        bindingTransport.getOrganizeFiles({ organize_options: organizeOptions }, done);
        return;
      }
      if (typeof chrome !== 'undefined' && chrome.runtime && typeof chrome.runtime.sendMessage === 'function') {
        try {
          chrome.runtime.sendMessage(
            { type: 'AISKEL_GET_ORGANIZE_FILES', organize_options: organizeOptions },
            (resp) => {
              const lastErr = chrome.runtime && chrome.runtime.lastError ? chrome.runtime.lastError.message : '';
              if (lastErr) {
                done({ reachable: false, connected: false, data: {}, error: lastErr });
                return;
              }
              done(resp || { reachable: false, connected: false, data: {}, error: 'ファイル一覧の取得に失敗しました' });
            }
          );
          return;
        } catch (err) {
          done({ reachable: false, connected: false, data: {}, error: err && err.message ? String(err.message) : 'ファイル一覧の取得に失敗しました' });
          return;
        }
      }
      done({ reachable: false, connected: false, data: {}, error: 'ファイル一覧取得APIが利用できません' });
    }


    function fetchOrganizeFiles(options) {
      if (organizeFilesBucket.loading && !(options && options.force)) return;
      const reqSeq = ++organizeFilesBucket.reqSeq;
      const projectSnapshot = currentState ? String(currentState.projectRoot || '') : '';
      organizeFilesBucket.loading = true;
      organizeFilesBucket.error = '';
      rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
      requestOrganizeFilesFromBridge(getOrganizeOptions(), (res) => {
        if (reqSeq !== organizeFilesBucket.reqSeq) return;
        const activeRoot = currentState ? String(currentState.projectRoot || '') : '';
        if (projectSnapshot && activeRoot && projectSnapshot !== activeRoot) return;
        organizeFilesBucket.loading = false;
        const data = (res && res.data && typeof res.data === 'object') ? res.data : (res || {});
        const unreachable = Boolean(res && res.reachable === false);
        const disconnected = Boolean(res && res.connected === false);
        const isOk = !unreachable && !disconnected && (data.ok !== undefined ? Boolean(data.ok) : Array.isArray(data.files));
        if (!isOk) {
          organizeFilesBucket.error = String((data && data.message) || (res && res.error) || '対象ファイル一覧の取得に失敗しました');
          rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
          return;
        }
        syncOrganizeFileSelection(data.files);
        rebuildOrganizeFileListDom(isOrganizeMenuDisabled());
      });
    }


    function setAllOrganizeFilesChecked(checked) {
      const menuDisabled = isOrganizeMenuDisabled();
      if (menuDisabled || organizeFilesBucket.loading || organizeFilesBucket.items.length === 0) return;
      if (checked) {
        for (let i = 0; i < organizeFilesBucket.items.length; i += 1) {
          const key = organizeFilesBucket.items[i].rel_path;
          if (key) organizeFilesBucket.selectedSet.add(key);
        }
      } else {
        organizeFilesBucket.selectedSet.clear();
      }
      syncOrganizeModalControls(menuDisabled);
    }


    function closeOrganizeModal() {
      cancelInFlightOrganizeFilesRequest();
      organizeMenuOpen = false;
      organizeModalStep = 1;
      if (currentState) render(currentState);
    }
