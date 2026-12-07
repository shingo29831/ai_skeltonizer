    const configInferBtn = document.createElement('button');
    configInferBtn.type = 'button';
    configInferBtn.className = 'btn btn-config btn-full btn-hidden';
    configInferBtn.textContent = '設定推論 (config.json)';

    const reverifyBtn = document.createElement('button');
    reverifyBtn.type = 'button';
    reverifyBtn.className = 'btn btn-reverify btn-full btn-hidden';
    reverifyBtn.textContent = '応答を再検証';
    reverifyBtn.title = '最新のAI応答を再スキャンしてパッチ適用・コマンド実行・引き継ぎを再試行します';

    const primaryBtn = document.createElement('button');
    primaryBtn.type = 'button';
    primaryBtn.className = 'btn btn-primary btn-full';
    btns.appendChild(subBtnsRow);
    btns.appendChild(reverifyBtn);
    btns.appendChild(configInferBtn);
    btns.appendChild(primaryBtn);

    const cmdBox = document.createElement('div');
    cmdBox.className = 'cmd-box btn-hidden';
    const cmdCwdEl = document.createElement('div');
    cmdCwdEl.className = 'cmd-cwd';
    const cmdRow = document.createElement('div');
    cmdRow.className = 'cmd-row';
    const cmdInput = document.createElement('input');
    cmdInput.type = 'text';
    cmdInput.className = 'cmd-input';
    cmdInput.placeholder = '任意コマンド実行 (例: git status)';
    cmdInput.setAttribute('aria-label', '実行コマンド');
    const cmdRunBtn = document.createElement('button');
    cmdRunBtn.type = 'button';
    cmdRunBtn.className = 'btn btn-ghost cmd-run-btn';
    cmdRunBtn.textContent = '実行';
    cmdRow.appendChild(cmdInput);
    cmdRow.appendChild(cmdRunBtn);
    const cmdResultBox = document.createElement('div');
    cmdResultBox.className = 'cmd-result btn-hidden';
    const cmdResultHead = document.createElement('div');
    cmdResultHead.className = 'cmd-result-head';
    const cmdStatusEl = document.createElement('span');
    const cmdCloseBtn = document.createElement('button');
    cmdCloseBtn.type = 'button';
    cmdCloseBtn.className = 'cmd-close-btn';
    cmdCloseBtn.textContent = '×';
    cmdCloseBtn.title = '結果を閉じる';
    cmdResultHead.appendChild(cmdStatusEl);
    cmdResultHead.appendChild(cmdCloseBtn);
    const cmdOutputEl = document.createElement('pre');
    cmdOutputEl.className = 'cmd-output';
    cmdResultBox.appendChild(cmdResultHead);
    cmdResultBox.appendChild(cmdOutputEl);
    cmdBox.appendChild(cmdCwdEl);
    cmdBox.appendChild(cmdRow);
    cmdBox.appendChild(cmdResultBox);

    panel.appendChild(panelHead);
    panel.appendChild(execBox);
    panel.appendChild(meta);
    panel.appendChild(ctrlBox);
    panel.appendChild(cmdBox);
    panel.appendChild(btns);

    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'pill';
    const pillDot = document.createElement('span');
    pillDot.className = 'dot';
    const pillLabel = document.createElement('span');
    pillLabel.className = 'pill-label';
    pill.appendChild(pillDot);
    pill.appendChild(pillLabel);

    shadow.appendChild(panel);
    shadow.appendChild(pill);
    shadow.appendChild(organizeModalOverlay);

    const REMOUNT_WINDOW_MS = 2000;
    const MAX_REMOUNTS_IN_WINDOW = 5;
    const REMOUNT_COOLDOWN_MS = 10000;
    let remountWindowStart = 0;
    let remountCount = 0;
    let remountBlockedUntil = 0;

    function ensureMounted(options) {
      const targetParent = document.body || document.documentElement;
      if (!targetParent || targetParent === host) return false;
      if (host.parentElement === targetParent) return true;
      const force = Boolean(options && options.force);
      const now = Date.now();
      if (!force) {
        if (now < remountBlockedUntil) return false;
        if (now - remountWindowStart > REMOUNT_WINDOW_MS) {
          remountWindowStart = now;
          remountCount = 0;
        }
        remountCount += 1;
        // SPA側の強制除去とMutationObserver再マウントが無限ループ化するのを防止
        if (remountCount > MAX_REMOUNTS_IN_WINDOW) {
          remountBlockedUntil = now + REMOUNT_COOLDOWN_MS;
          return false;
        }
      }
      targetParent.appendChild(host);
      return true;
    }

    function setMinimized(next) {
      minimized = Boolean(next);
      try {
        window.sessionStorage.setItem(MINIMIZED_KEY, minimized ? '1' : '0');
      } catch (_e) {}
      host.setAttribute('data-minimized', minimized ? '1' : '0');
    }
