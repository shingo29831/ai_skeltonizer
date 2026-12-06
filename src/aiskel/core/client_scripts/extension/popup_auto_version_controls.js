function extractAutoVersionPayloadFromSource(source) {
  const src = source && typeof source === 'object' ? source : {};
  const nested = src.auto_version && typeof src.auto_version === 'object' ? src.auto_version : null;
  const hasEnabled = typeof src.auto_version_enabled === 'boolean'
    || typeof src.enabled === 'boolean'
    || Boolean(nested && (typeof nested.auto_version_enabled === 'boolean' || typeof nested.enabled === 'boolean'));
  if (!hasEnabled && !nested) {
    return { supported: false };
  }
  const enabled = nested && typeof nested.enabled === 'boolean'
    ? nested.enabled
    : (nested && typeof nested.auto_version_enabled === 'boolean'
      ? nested.auto_version_enabled
      : (typeof src.auto_version_enabled === 'boolean'
        ? src.auto_version_enabled
        : Boolean(src.enabled)));
  const rawDefaultPath = (nested && typeof nested.default_version_file_path === 'string' && nested.default_version_file_path.trim())
    ? nested.default_version_file_path.trim()
    : (typeof src.default_version_file_path === 'string' && src.default_version_file_path.trim()
      ? src.default_version_file_path.trim()
      : defaultAutoVersionPath);
  const rawPath = (nested && typeof nested.version_file_path === 'string' && nested.version_file_path.trim())
    ? nested.version_file_path.trim()
    : (typeof src.version_file_path === 'string' && src.version_file_path.trim()
      ? src.version_file_path.trim()
      : rawDefaultPath);
  const rawVersion = nested && typeof nested.current_version === 'number'
    ? nested.current_version
    : (typeof src.current_version === 'number' ? src.current_version : null);
  const versionSource = (nested && typeof nested.version_source === 'string' && nested.version_source)
    ? nested.version_source
    : (typeof src.version_source === 'string' && src.version_source ? src.version_source : 'unknown');
  const fileExists = nested && typeof nested.file_exists === 'boolean'
    ? nested.file_exists
    : Boolean(src.file_exists);
  return {
    supported: true,
    enabled,
    version_file_path: rawPath,
    default_version_file_path: rawDefaultPath,
    current_version: rawVersion,
    version_source: versionSource,
    file_exists: fileExists,
  };
}

function renderAutoVersionCurrentPill() {
  if (!autoVersionCurrentLabel) return;
  if (!popupConnected || !autoVersionSupported) {
    autoVersionCurrentLabel.textContent = 'v-';
    autoVersionCurrentLabel.className = 'version-pill';
    autoVersionCurrentLabel.title = popupConnected ? '現在のブリッジは自動バージョン管理に非対応です' : '現在のバージョン: 未接続';
    return;
  }
  if (typeof currentAutoVersionNumber === 'number') {
    if (currentAutoVersionFileExists) {
      autoVersionCurrentLabel.textContent = 'v' + currentAutoVersionNumber;
      autoVersionCurrentLabel.className = currentAutoVersionEnabled ? 'version-pill is-active' : 'version-pill';
      autoVersionCurrentLabel.title = '現在バージョン: v' + currentAutoVersionNumber + '（ファイル作成済 / ソース: ' + currentAutoVersionSource + '）';
    } else {
      autoVersionCurrentLabel.textContent = 'v' + currentAutoVersionNumber + ' (未作成)';
      autoVersionCurrentLabel.className = 'version-pill is-uncreated';
      autoVersionCurrentLabel.title = '現在バージョン: v' + currentAutoVersionNumber + '（ファイル未作成 / ソース: ' + currentAutoVersionSource + '）';
    }
    return;
  }
  autoVersionCurrentLabel.textContent = '未作成';
  autoVersionCurrentLabel.className = 'version-pill is-uncreated';
  autoVersionCurrentLabel.title = 'バージョン管理ファイル未作成';
}

function syncAutoVersionSaveButtonVisual() {
  if (!autoVersionSaveBtn || !autoVersionPathInput) return;
  const inputPath = normalizeAutoVersionPathInput(autoVersionPathInput.value);
  const hasUnsavedPath = Boolean(autoVersionPathDirty && inputPath !== currentAutoVersionPath);
  autoVersionSaveBtn.className = hasUnsavedPath
    ? 'btn-primary auto-version-save-btn'
    : 'btn-secondary auto-version-save-btn';
}

function updateAutoVersionControls(connected, source, storedState, statusOverride) {
  popupConnected = Boolean(connected);
  const parsed = extractAutoVersionPayloadFromSource(source);
  if (popupConnected) {
    autoVersionSupported = Boolean(parsed.supported);
    if (parsed.supported) {
      defaultAutoVersionPath = parsed.default_version_file_path || defaultAutoVersionPath;
      const serverEnabled = Boolean(parsed.enabled);
      const serverPath = parsed.version_file_path || defaultAutoVersionPath;
      const hasDirtyLocal = Boolean(storedState && storedState.hasStored && storedState.dirty);
      const localPath = hasDirtyLocal
        ? (normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath)
        : serverPath;
      // 未同期(dirty)のローカル変更が残存している間はサーバー値による表示巻き戻しを抑止
      if (hasDirtyLocal && (Boolean(storedState.enabled) !== serverEnabled || localPath !== serverPath)) {
        currentAutoVersionEnabled = Boolean(storedState.enabled);
        currentAutoVersionPath = localPath;
      } else {
        currentAutoVersionEnabled = serverEnabled;
        currentAutoVersionPath = serverPath;
      }
      currentAutoVersionNumber = parsed.current_version;
      currentAutoVersionSource = parsed.version_source || 'unknown';
      currentAutoVersionFileExists = Boolean(parsed.file_exists);
    } else {
      currentAutoVersionNumber = null;
      currentAutoVersionSource = 'unknown';
      currentAutoVersionFileExists = false;
      if (storedState && storedState.hasStored) {
        currentAutoVersionEnabled = Boolean(storedState.enabled);
        currentAutoVersionPath = normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath;
      }
    }
  } else {
    autoVersionSupported = true;
    currentAutoVersionNumber = null;
    currentAutoVersionSource = 'unknown';
    currentAutoVersionFileExists = false;
    if (storedState && storedState.hasStored) {
      currentAutoVersionEnabled = Boolean(storedState.enabled);
      currentAutoVersionPath = normalizeAutoVersionPathInput(storedState.version_file_path) || defaultAutoVersionPath;
    }
  }

  if (autoVersionEnabledCheckbox) {
    if (!autoVersionUpdating) {
      autoVersionEnabledCheckbox.checked = Boolean(currentAutoVersionEnabled);
    }
    autoVersionEnabledCheckbox.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
  }
  if (autoVersionPathInput) {
    autoVersionPathInput.placeholder = defaultAutoVersionPath;
    const isEditing = document.activeElement === autoVersionPathInput;
    if (!autoVersionUpdating && !isEditing && !autoVersionPathDirty) {
      autoVersionPathInput.value = currentAutoVersionPath;
    }
    autoVersionPathInput.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
  }
  if (autoVersionSaveBtn) {
    autoVersionSaveBtn.disabled = autoVersionUpdating || (popupConnected && !autoVersionSupported);
    autoVersionSaveBtn.textContent = autoVersionUpdating ? '保存中...' : '保存';
    syncAutoVersionSaveButtonVisual();
  }
  renderAutoVersionCurrentPill();

  if (autoVersionStatus) {
    if (typeof statusOverride === 'string' && statusOverride) {
      autoVersionStatus.textContent = statusOverride;
    } else if (autoVersionUpdating) {
      autoVersionStatus.textContent = '更新中...';
    } else if (popupConnected && !autoVersionSupported) {
      autoVersionStatus.textContent = '非対応';
    } else if (!popupConnected) {
      autoVersionStatus.textContent = currentAutoVersionEnabled ? 'ON (未接続)' : 'OFF (未接続)';
    } else {
      autoVersionStatus.textContent = currentAutoVersionEnabled ? 'ON' : 'OFF';
    }
  }
}

async function submitAutoVersionUpdate(nextEnabled, rawNextPath, options) {
  if (autoVersionUpdating) return;
  if (popupConnected && !autoVersionSupported) return;
  const opts = options && typeof options === 'object' ? options : {};
  const normalizedPath = normalizeAutoVersionPathInput(rawNextPath);
  if (opts.requireNonEmptyPath && !normalizedPath) {
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = 'バージョン管理用ファイルパスを入力してください';
    }
    return;
  }
  const targetEnabled = typeof nextEnabled === 'boolean' ? nextEnabled : currentAutoVersionEnabled;
  const targetPath = normalizedPath || currentAutoVersionPath || defaultAutoVersionPath;
  const prevEnabled = currentAutoVersionEnabled;
  const prevPath = currentAutoVersionPath;

  autoVersionUpdating = true;
  ++refreshSeq;
  currentAutoVersionEnabled = targetEnabled;
  currentAutoVersionPath = targetPath;
  if (autoVersionPathInput) {
    autoVersionPathInput.value = targetPath;
  }
  updateAutoVersionControls(popupConnected, {
    auto_version_enabled: targetEnabled,
    version_file_path: targetPath,
    default_version_file_path: defaultAutoVersionPath,
    current_version: currentAutoVersionNumber,
    version_source: currentAutoVersionSource,
    file_exists: currentAutoVersionFileExists,
  });

  const prevStored = await readStoredAutoVersionState();
  await writeStoredAutoVersionState(targetEnabled, targetPath, true);
  const res = await sendRuntimeMessage({
    type: 'AISKEL_SET_AUTO_VERSION',
    auto_version_enabled: targetEnabled,
    version_file_path: targetPath,
    prev_stored: prevStored,
  });
  autoVersionUpdating = false;

  let hadError = false;
  let statusNotice = '';
  if (res && res.connected) {
    const data = res.data && typeof res.data === 'object' ? res.data : {};
    const parsed = extractAutoVersionPayloadFromSource(data);
    const confirmedEnabled = parsed.supported ? Boolean(parsed.enabled) : targetEnabled;
    const confirmedPath = (parsed.supported && parsed.version_file_path) ? parsed.version_file_path : targetPath;
    autoVersionPathDirty = false;
    await writeStoredAutoVersionState(confirmedEnabled, confirmedPath, false);
    if (data.file_created) {
      statusNotice = '作成済';
    } else if (opts.fromSaveButton) {
      statusNotice = '保存済';
    }
    if (errorBox && !opts.preserveError) {
      errorBox.hidden = true;
    }
    updateAutoVersionControls(
      true,
      Object.assign({}, data, {
        auto_version_enabled: confirmedEnabled,
        version_file_path: confirmedPath,
      }),
      undefined,
      statusNotice
    );
  } else if (res && res.reachable && !res.connected) {
    hadError = true;
    await restoreStoredAutoVersionState(prevStored);
    const restored = await readStoredAutoVersionState();
    const rollbackEnabled = restored.hasStored ? Boolean(restored.enabled) : prevEnabled;
    const rollbackPath = (restored.hasStored && restored.version_file_path) ? restored.version_file_path : prevPath;
    currentAutoVersionEnabled = rollbackEnabled;
    currentAutoVersionPath = rollbackPath;
    autoVersionPathDirty = false;
    if (autoVersionPathInput) {
      autoVersionPathInput.value = rollbackPath;
    }
    updateAutoVersionControls(popupConnected, {
      auto_version_enabled: rollbackEnabled,
      version_file_path: rollbackPath,
      default_version_file_path: defaultAutoVersionPath,
      current_version: currentAutoVersionNumber,
      version_source: currentAutoVersionSource,
      file_exists: currentAutoVersionFileExists,
    });
    if (errorBox) {
      errorBox.hidden = false;
      errorBox.textContent = (res && res.error) ? String(res.error) : '自動バージョン設定の更新に失敗しました';
    }
  } else {
    autoVersionPathDirty = false;
    statusNotice = opts.fromSaveButton ? 'ローカル保存 (未接続)' : '';
    updateAutoVersionControls(false, {}, {
      hasStored: true,
      enabled: targetEnabled,
      version_file_path: targetPath,
    }, statusNotice);
  }

  await refresh({ preserveError: hadError });
}

if (autoVersionEnabledCheckbox) {
  autoVersionEnabledCheckbox.addEventListener('change', () => {
    const inputPath = autoVersionPathInput ? autoVersionPathInput.value : currentAutoVersionPath;
    submitAutoVersionUpdate(autoVersionEnabledCheckbox.checked, inputPath, { fromSaveButton: false });
  });
}
if (autoVersionPathInput) {
  autoVersionPathInput.addEventListener('input', () => {
    const normalized = normalizeAutoVersionPathInput(autoVersionPathInput.value);
    autoVersionPathDirty = normalized !== currentAutoVersionPath;
    syncAutoVersionSaveButtonVisual();
  });
  autoVersionPathInput.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.isComposing && ev.keyCode !== 229) {
      ev.preventDefault();
      submitAutoVersionUpdate(currentAutoVersionEnabled, autoVersionPathInput.value, {
        requireNonEmptyPath: true,
        fromSaveButton: true,
      });
      autoVersionPathInput.blur();
    }
  });
}
if (autoVersionSaveBtn) {
  autoVersionSaveBtn.addEventListener('click', () => {
    const inputPath = autoVersionPathInput ? autoVersionPathInput.value : currentAutoVersionPath;
    submitAutoVersionUpdate(currentAutoVersionEnabled, inputPath, {
      requireNonEmptyPath: true,
      fromSaveButton: true,
    });
  });
}
