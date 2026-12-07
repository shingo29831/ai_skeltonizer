function handleOrganizeOptionChange(ev) {
      ev.stopPropagation();
      syncOrganizeModalControls(isOrganizeMenuDisabled());
    }
    optSplit.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optRename.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optMove.checkbox.addEventListener('click', (ev) => ev.stopPropagation());
    optSplit.checkbox.addEventListener('change', handleOrganizeOptionChange);
    optRename.checkbox.addEventListener('change', handleOrganizeOptionChange);
    optMove.checkbox.addEventListener('change', handleOrganizeOptionChange);

    organizeModalCloseBtn.addEventListener('click', () => closeOrganizeModal());
    organizeCancelBtn.addEventListener('click', () => closeOrganizeModal());
    organizeModalOverlay.addEventListener('click', (ev) => {
      if (ev.target === organizeModalOverlay) {
        closeOrganizeModal();
      }
    });
    organizeModal.addEventListener('click', (ev) => ev.stopPropagation());
    window.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && organizeMenuOpen) {
        ev.stopPropagation();
        closeOrganizeModal();
      }
    });

    organizeConfirmOptsBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (!hasAnyOrganizeOption()) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      organizeModalStep = 2;
      syncOrganizeModalControls(isOrganizeMenuDisabled());
      fetchOrganizeFiles({ force: true });
    });

    organizeBackBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled()) return;
      cancelInFlightOrganizeFilesRequest();
      organizeModalStep = 1;
      syncOrganizeModalControls(isOrganizeMenuDisabled());
    });

    orgFilesRefreshBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      fetchOrganizeFiles({ force: true });
    });
    orgFilesSelectAllBtn.addEventListener('click', () => setAllOrganizeFilesChecked(true));
    orgFilesClearAllBtn.addEventListener('click', () => setAllOrganizeFilesChecked(false));

    organizeStartBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      if (!currentState.autoRunAllowed) return;
      if (organizeFilesBucket.loading || !organizeFilesBucket.loaded) return;
      const organizeOptions = getOrganizeOptions();
      if (!hasAnyOrganizeOption(organizeOptions)) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      const selectedFiles = getSelectedOrganizeFiles();
      if (selectedFiles.length === 0) {
        syncOrganizeModalControls(isOrganizeMenuDisabled());
        return;
      }
      const startFn = typeof actions.onStartAutoOrganize === 'function'
        ? actions.onStartAutoOrganize
        : (typeof startAutoOrganizeMode === 'function' ? startAutoOrganizeMode : null);
      if (typeof startFn !== 'function') return;

      const startPayload = {
        organizeOptions,
        allowSplit: organizeOptions.allow_split,
        allowRename: organizeOptions.allow_rename,
        allowMove: organizeOptions.allow_move,
        selectedFiles,
      };
      cancelInFlightOrganizeFilesRequest();
      organizeMenuOpen = false;
      organizeModalStep = 1;
      splitPending = true;
      render(currentState);
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        splitPending = false;
        if (currentState) render(currentState);
      };
      try {
        startFn(startPayload, done);
      } catch (_err) {
        done();
      }
    });
