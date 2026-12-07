      const activeProjectRoot = state.connected ? String(state.projectRoot || '') : '';
      // 一時的な切断でチェック状態を失わないよう別プロジェクト接続時のみリセット
      if (activeProjectRoot && activeProjectRoot !== lastCandidateProjectRoot) {
        if (lastCandidateProjectRoot) {
          cancelInFlightOrganizeFilesRequest();
          organizeMenuOpen = false;
          organizeModalStep = 1;
        }
        lastCandidateProjectRoot = activeProjectRoot;
        resetOrganizeFilesBucket();
      }
