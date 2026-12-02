    function isOrganizeMenuDisabled() {
      return Boolean(actionPending || splitPending || insertPending || configInferPending || reverifyPending);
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
