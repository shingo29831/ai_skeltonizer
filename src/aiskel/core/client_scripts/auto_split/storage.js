  window.addEventListener('storage', (ev) => {
    if (!ev || ev.key === AUTO_SPLIT_STORAGE_KEY || ev.key === null) {
      syncAutoSplitUiState();
    }
  });
