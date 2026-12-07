const organizeModalOverlay = document.createElement('div');
    organizeModalOverlay.className = 'org-modal-overlay btn-hidden';
    organizeModalOverlay.setAttribute('role', 'dialog');
    organizeModalOverlay.setAttribute('aria-modal', 'true');
    organizeModalOverlay.setAttribute('aria-label', '自動整理オプション');

    const organizeModal = document.createElement('div');
    organizeModal.className = 'org-modal';

    const organizeModalHead = document.createElement('div');
    organizeModalHead.className = 'org-modal-head';
    const organizeModalTitleWrap = document.createElement('div');
    organizeModalTitleWrap.className = 'org-modal-title-wrap';
    const organizeModalTitle = document.createElement('div');
    organizeModalTitle.className = 'org-modal-title';
    organizeModalTitle.textContent = '自動整理の設定';
    const organizeModalStepBadge = document.createElement('div');
    organizeModalStepBadge.className = 'org-modal-step-badge';
    organizeModalStepBadge.textContent = 'ステップ 1 / 2 · オプション選択';
    organizeModalTitleWrap.appendChild(organizeModalTitle);
    organizeModalTitleWrap.appendChild(organizeModalStepBadge);
    const organizeModalCloseBtn = document.createElement('button');
    organizeModalCloseBtn.type = 'button';
    organizeModalCloseBtn.className = 'org-menu-close';
    organizeModalCloseBtn.textContent = '×';
    organizeModalCloseBtn.title = '閉じる';
    organizeModalCloseBtn.setAttribute('aria-label', '閉じる');
    organizeModalHead.appendChild(organizeModalTitleWrap);
    organizeModalHead.appendChild(organizeModalCloseBtn);

    const organizeModalBody = document.createElement('div');
    organizeModalBody.className = 'org-modal-body';

    // ステップ1: オプション選択
    const organizeStep1Box = document.createElement('div');
    organizeStep1Box.className = 'org-opt-list';
    const organizeStep1Desc = document.createElement('div');
    organizeStep1Desc.className = 'org-modal-desc';
    organizeStep1Desc.textContent = 'AIに許可する整理操作を選択してください（1つ以上必須）。';

    function createOrganizeOptionRow(titleText, subText, defaultChecked) {
      const card = document.createElement('label');
      card.className = 'org-opt-card';
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.className = 'org-check';
      cb.checked = Boolean(defaultChecked);
      const textWrap = document.createElement('div');
      textWrap.className = 'org-opt-text';
      const title = document.createElement('span');
      title.className = 'org-opt-title';
      title.textContent = titleText;
      const sub = document.createElement('span');
      sub.className = 'org-opt-sub';
      sub.textContent = subText;
      textWrap.appendChild(title);
      textWrap.appendChild(sub);
      card.appendChild(cb);
      card.appendChild(textWrap);
      return { card, checkbox: cb };
    }

    const optSplit = createOrganizeOptionRow('コード分割', '肥大化したモジュールや関数を責務ごとに分割します', true);
    const optRename = createOrganizeOptionRow('ファイル名変更', '責務に合わせてファイル名を分かりやすく変更します', false);
    const optMove = createOrganizeOptionRow('階層変更', 'ディレクトリ構成を責務別の階層へ整理します', false);
    const organizeOptWarnEl = document.createElement('div');
    organizeOptWarnEl.className = 'org-warn btn-hidden';
    organizeOptWarnEl.textContent = '1つ以上のオプションを選択してください';

    organizeStep1Box.appendChild(organizeStep1Desc);
    organizeStep1Box.appendChild(optSplit.card);
    organizeStep1Box.appendChild(optRename.card);
    organizeStep1Box.appendChild(optMove.card);
    organizeStep1Box.appendChild(organizeOptWarnEl);

    // ステップ2: 対象ファイル選択
    const organizeStep2Box = document.createElement('div');
    organizeStep2Box.className = 'org-opt-list btn-hidden';
    const organizeStep2Desc = document.createElement('div');
    organizeStep2Desc.className = 'org-modal-desc';
    organizeStep2Desc.textContent = '整理を実行する対象ファイルを選択してください（選択したファイルずつ順次実行します）。';
    const organizeSelectedOptsWrap = document.createElement('div');
    organizeSelectedOptsWrap.className = 'org-selected-opts';

    const orgFilesHead = document.createElement('div');
    orgFilesHead.className = 'org-sec-head';
    const orgFilesTitleWrap = document.createElement('div');
    orgFilesTitleWrap.className = 'org-sec-title-wrap';
    const orgFilesTitle = document.createElement('span');
    orgFilesTitle.className = 'org-sec-title';
    orgFilesTitle.textContent = '対象ファイル一覧';
    const orgFilesCountBadge = document.createElement('span');
    orgFilesCountBadge.className = 'org-count-badge btn-hidden';
    orgFilesTitleWrap.appendChild(orgFilesTitle);
    orgFilesTitleWrap.appendChild(orgFilesCountBadge);
    const orgFilesRefreshBtn = document.createElement('button');
    orgFilesRefreshBtn.type = 'button';
    orgFilesRefreshBtn.className = 'org-refresh-btn';
    orgFilesRefreshBtn.textContent = '↻';
    orgFilesRefreshBtn.title = '対象ファイル一覧を再取得';
    orgFilesHead.appendChild(orgFilesTitleWrap);
    orgFilesHead.appendChild(orgFilesRefreshBtn);

    const orgFilesBulkRow = document.createElement('div');
    orgFilesBulkRow.className = 'org-bulk-row';
    const orgFilesSelectAllBtn = document.createElement('button');
    orgFilesSelectAllBtn.type = 'button';
    orgFilesSelectAllBtn.className = 'org-bulk-btn';
    orgFilesSelectAllBtn.textContent = '全てチェック';
    const orgFilesClearAllBtn = document.createElement('button');
    orgFilesClearAllBtn.type = 'button';
    orgFilesClearAllBtn.className = 'org-bulk-btn';
    orgFilesClearAllBtn.textContent = '全て解除';
    orgFilesBulkRow.appendChild(orgFilesSelectAllBtn);
    orgFilesBulkRow.appendChild(orgFilesClearAllBtn);

    const orgFilesList = document.createElement('div');
    orgFilesList.className = 'org-cand-list';
    const orgFilesWarnEl = document.createElement('div');
    orgFilesWarnEl.className = 'org-warn btn-hidden';
    orgFilesWarnEl.textContent = '実行対象ファイルを1件以上選択してください';

    organizeStep2Box.appendChild(organizeStep2Desc);
    organizeStep2Box.appendChild(organizeSelectedOptsWrap);
    organizeStep2Box.appendChild(orgFilesHead);
    organizeStep2Box.appendChild(orgFilesBulkRow);
    organizeStep2Box.appendChild(orgFilesList);
    organizeStep2Box.appendChild(orgFilesWarnEl);

    organizeModalBody.appendChild(organizeStep1Box);
    organizeModalBody.appendChild(organizeStep2Box);

    const organizeModalFoot = document.createElement('div');
    organizeModalFoot.className = 'org-modal-foot';
    const organizeCancelBtn = document.createElement('button');
    organizeCancelBtn.type = 'button';
    organizeCancelBtn.className = 'btn btn-ghost';
    organizeCancelBtn.textContent = 'キャンセル';
    const organizeBackBtn = document.createElement('button');
    organizeBackBtn.type = 'button';
    organizeBackBtn.className = 'btn btn-ghost btn-hidden';
    organizeBackBtn.textContent = '戻る';
    const organizeConfirmOptsBtn = document.createElement('button');
    organizeConfirmOptsBtn.type = 'button';
    organizeConfirmOptsBtn.className = 'btn btn-split';
    organizeConfirmOptsBtn.textContent = '決定';
    const organizeStartBtn = document.createElement('button');
    organizeStartBtn.type = 'button';
    organizeStartBtn.className = 'btn btn-organize btn-hidden';
    organizeStartBtn.textContent = '自動整理を開始';

    organizeModalFoot.appendChild(organizeCancelBtn);
    organizeModalFoot.appendChild(organizeBackBtn);
    organizeModalFoot.appendChild(organizeConfirmOptsBtn);
    organizeModalFoot.appendChild(organizeStartBtn);

    organizeModal.appendChild(organizeModalHead);
    organizeModal.appendChild(organizeModalBody);
    organizeModal.appendChild(organizeModalFoot);
    organizeModalOverlay.appendChild(organizeModal);
