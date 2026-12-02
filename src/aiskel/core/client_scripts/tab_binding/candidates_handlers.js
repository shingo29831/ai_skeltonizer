    splitRefreshBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      fetchCandidateTargets('split', { force: true });
    });
    orgRefreshBtn.addEventListener('click', () => {
      if (isOrganizeMenuDisabled() || !currentState || !currentState.connected || !currentState.isCurrentTabBound) return;
      fetchCandidateTargets('organize', { force: true });
    });
    splitSelectAllBtn.addEventListener('click', () => setAllCandidatesChecked('split', true));
    splitClearAllBtn.addEventListener('click', () => setAllCandidatesChecked('split', false));
    orgSelectAllBtn.addEventListener('click', () => setAllCandidatesChecked('organize', true));
    orgClearAllBtn.addEventListener('click', () => setAllCandidatesChecked('organize', false));
