"""Module: @role: ローカルHTTPブリッジにおける自動バージョン設定の検証・状態ペイロード構築および設定更新API処理を提供する。"""
import contextlib
from datetime import datetime
from http import HTTPStatus
import os
from pathlib import Path
import tempfile
from typing import Any, Dict, Mapping, Optional, Tuple

from ..version_config import (
    AutoVersionConfig,
    DEFAULT_AUTO_VERSION_ENABLED,
    DEFAULT_VERSION_FILE_PATH,
    load_auto_version_config_from_meta,
    resolve_meta_config_write_path,
    save_auto_version_config_to_meta,
    validate_version_file_path,
)
from .version_manager import (
    DEFAULT_INITIAL_VERSION,
    VersionSource,
    ensure_version_file,
    list_version_commits,
    read_version,
    resolve_current_version,
)

AUTO_VERSION_ENABLED_PAYLOAD_KEYS: Tuple[str, ...] = ("auto_version_enabled", "enabled")
VERSION_FILE_PATH_PAYLOAD_KEYS: Tuple[str, ...] = ("version_file_path", "file_path", "path")
_DEFAULT_RESOLVE_CURRENT_VERSION = resolve_current_version
_UNCACHEABLE_GIT_FINGERPRINT = object()

__all__ = [
    "AUTO_VERSION_ENABLED_PAYLOAD_KEYS",
    "VERSION_FILE_PATH_PAYLOAD_KEYS",
    "build_auto_version_status",
    "build_auto_version_summary_fields",
    "extract_auto_version_update_payload",
    "handle_auto_version_update",
    "invalidate_bridge_auto_version_cache",
    "resolve_bridge_auto_version_status",
]

def _default_auto_version_status(
    last_result: Optional[Mapping[str, object]] = None,
) -> Dict[str, object]:
    return {
        "enabled": DEFAULT_AUTO_VERSION_ENABLED,
        "auto_version_enabled": DEFAULT_AUTO_VERSION_ENABLED,
        "version_file_path": DEFAULT_VERSION_FILE_PATH,
        "default_version_file_path": DEFAULT_VERSION_FILE_PATH,
        "current_version": None,
        "version_source": VersionSource.UNKNOWN.value,
        "file_exists": False,
        "last_result": dict(last_result) if isinstance(last_result, Mapping) else None,
    }

def build_auto_version_summary_fields(
    auto_version_status: Mapping[str, object],
) -> Dict[str, object]:
    """ステータス系API応答へ埋め込む自動バージョン要約フィールド辞書を構築する。"""
    raw_enabled = auto_version_status.get("enabled")
    if not isinstance(raw_enabled, bool):
        raw_enabled = bool(auto_version_status.get("auto_version_enabled", False))
    raw_path = auto_version_status.get("version_file_path")
    path_str = (
        raw_path
        if isinstance(raw_path, str) and raw_path.strip()
        else DEFAULT_VERSION_FILE_PATH
    )
    return {
        "auto_version_enabled": raw_enabled,
        "version_file_path": path_str,
        "current_version": auto_version_status.get("current_version"),
        "auto_version": dict(auto_version_status),
    }

def _extract_last_result(bridge: Any) -> Optional[Dict[str, object]]:
    getter = getattr(bridge, "get_last_auto_version_result", None)
    if callable(getter):
        try:
            res = getter()
            if isinstance(res, Mapping):
                return dict(res)
        except Exception:
            pass
    raw = getattr(bridge, "_last_auto_version_result", None)
    return dict(raw) if isinstance(raw, Mapping) else None

def _resolve_git_dir(start_dir: Path) -> Optional[Path]:
    for candidate_root in (start_dir, *start_dir.parents):
        dot_git = candidate_root / ".git"
        if dot_git.is_dir():
            return dot_git
        if dot_git.is_file():
            try:
                lines = dot_git.read_text(encoding="utf-8", errors="replace").splitlines()
            except OSError:
                return None
            first_line = lines[0].strip() if lines else ""
            if first_line.lower().startswith("gitdir:"):
                raw_gitdir = first_line.split(":", 1)[1].strip()
                if raw_gitdir:
                    gitdir_path = Path(raw_gitdir)
                    if not gitdir_path.is_absolute():
                        gitdir_path = (candidate_root / gitdir_path).resolve()
                    if gitdir_path.is_dir():
                        return gitdir_path
            return None
    return None

def _read_git_head_fingerprint(resolved_root: Path) -> object:
    if os.environ.get("GIT_DIR") or os.environ.get("GIT_WORK_TREE"):
        return _UNCACHEABLE_GIT_FINGERPRINT
    git_dir = _resolve_git_dir(resolved_root)
    if git_dir is None:
        return None
    head_file = git_dir / "HEAD"
    try:
        head_text = head_file.read_text(encoding="utf-8", errors="replace").strip()
    except OSError:
        return _UNCACHEABLE_GIT_FINGERPRINT
    if not head_text:
        return _UNCACHEABLE_GIT_FINGERPRINT
    if head_text.startswith("ref:"):
        ref_name = head_text[4:].strip()
        if not ref_name:
            return _UNCACHEABLE_GIT_FINGERPRINT
        ref_parts = tuple(p for p in ref_name.split("/") if p)
        ref_candidates = [git_dir.joinpath(*ref_parts)]
        common_dir = git_dir
        commondir_file = git_dir / "commondir"
        if commondir_file.is_file():
            try:
                raw_common = commondir_file.read_text(encoding="utf-8", errors="replace").strip()
                if raw_common:
                    common_path = Path(raw_common)
                    common_dir = common_path if common_path.is_absolute() else (git_dir / common_path).resolve()
                    ref_candidates.append(common_dir.joinpath(*ref_parts))
            except OSError:
                pass
        for ref_path in ref_candidates:
            if ref_path.is_file():
                try:
                    ref_val = ref_path.read_text(encoding="utf-8", errors="replace").strip()
                    return (str(git_dir), head_text, ref_val)
                except OSError:
                    return _UNCACHEABLE_GIT_FINGERPRINT
        packed_refs = common_dir / "packed-refs"
        try:
            st = packed_refs.stat()
            packed_sig: Optional[Tuple[int, int]] = (st.st_mtime_ns, st.st_size)
        except OSError:
            packed_sig = None
        return (str(git_dir), head_text, packed_sig)
    return (str(git_dir), head_text)

def _get_cached_git_version(
    bridge: Any,
    resolved_root: Path,
    head_fp: object,
) -> Optional[Tuple[Optional[int], VersionSource]]:
    if bridge is None or head_fp is _UNCACHEABLE_GIT_FINGERPRINT:
        return None
    lock = getattr(bridge, "_auto_version_lock", None)
    lock_cm = lock if lock is not None else contextlib.nullcontext()
    with lock_cm:
        cache = getattr(bridge, "_auto_version_git_cache", None)
        if isinstance(cache, tuple) and len(cache) == 3:
            cached_key, cached_ver, cached_src = cache
            if cached_key == (str(resolved_root), head_fp):
                return cached_ver, cached_src
    return None

def _set_cached_git_version(
    bridge: Any,
    resolved_root: Path,
    head_fp: object,
    version: Optional[int],
    source: VersionSource,
) -> None:
    if bridge is None or head_fp is _UNCACHEABLE_GIT_FINGERPRINT:
        return
    lock = getattr(bridge, "_auto_version_lock", None)
    lock_cm = lock if lock is not None else contextlib.nullcontext()
    with lock_cm:
        try:
            setattr(
                bridge,
                "_auto_version_git_cache",
                ((str(resolved_root), head_fp), version, source),
            )
        except Exception:
            pass

def invalidate_bridge_auto_version_cache(bridge: Any) -> None:
    """ブリッジに保持されたGit履歴由来バージョンキャッシュを破棄する。"""
    if bridge is None:
        return
    lock = getattr(bridge, "_auto_version_lock", None)
    lock_cm = lock if lock is not None else contextlib.nullcontext()
    with lock_cm:
        try:
            setattr(bridge, "_auto_version_git_cache", None)
        except Exception:
            pass

def _check_parent_path_not_file(project_root: Path, normalized_rel_path: str) -> Optional[str]:
    resolved_root = project_root.resolve()
    parts = normalized_rel_path.split("/")
    cur = resolved_root
    for part in parts[:-1]:
        cur = cur / part
        if (cur.exists() or cur.is_symlink()) and not cur.is_dir():
            return f"バージョン管理用ファイルの親パスに既存ファイルが含まれています: {normalized_rel_path}"
    return None

def extract_auto_version_update_payload(
    payload: Mapping[str, object],
    *,
    project_root: Optional[Path] = None,
) -> Tuple[Optional[bool], Optional[str], Optional[str]]:
    """設定更新ペイロードから自動バージョンON/OFFとバージョンファイルパスを抽出・検証する。"""
    sources = [payload]
    if "auto_version" in payload and payload.get("auto_version") is not None:
        nested = payload.get("auto_version")
        if not isinstance(nested, Mapping):
            return None, None, "auto_version はオブジェクトで指定してください"
        sources.append(nested)

    enabled_val: Optional[bool] = None
    for src in sources:
        for key in AUTO_VERSION_ENABLED_PAYLOAD_KEYS:
            if key not in src or src.get(key) is None:
                continue
            raw_enabled = src.get(key)
            if not isinstance(raw_enabled, bool):
                return None, None, f"{key} を真偽値で指定してください"
            if enabled_val is not None and enabled_val != raw_enabled:
                return None, None, "自動バージョン有効/無効フラグの指定値が競合しています"
            enabled_val = raw_enabled

    path_val: Optional[str] = None
    for src in sources:
        for key in VERSION_FILE_PATH_PAYLOAD_KEYS:
            if key not in src or src.get(key) is None:
                continue
            raw_path = src.get(key)
            try:
                normalized_path = validate_version_file_path(raw_path, project_root=project_root)
            except ValueError as exc:
                return None, None, str(exc)
            if project_root is not None:
                parent_err = _check_parent_path_not_file(project_root, normalized_path)
                if parent_err is not None:
                    return None, None, parent_err
            if path_val is not None and path_val != normalized_path:
                return None, None, "バージョン管理用ファイルパスの指定値が競合しています"
            path_val = normalized_path

    if enabled_val is None and path_val is None:
        return None, None, "auto_version_enabled または version_file_path を指定してください"

    return enabled_val, path_val, None

def build_auto_version_status(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    last_result: Optional[Mapping[str, object]] = None,
    bridge: Optional[Any] = None,
    use_git_cache: bool = False,
) -> Dict[str, object]:
    """プロジェクトの自動バージョン設定・バージョンファイル状態・現在バージョン数値を構築する。"""
    try:
        resolved_root = Path(project_root).resolve()
        resolved_output = Path(output_dir).resolve() if output_dir is not None else None
    except Exception:
        return _default_auto_version_status(last_result=last_result)

    try:
        cfg = load_auto_version_config_from_meta(resolved_root, resolved_output)
    except Exception:
        cfg = AutoVersionConfig()

    current_version: Optional[int] = None
    version_source = VersionSource.UNKNOWN
    resolved_path: Optional[Path] = None
    try:
        resolved_path = cfg.resolve_path(resolved_root)
    except Exception:
        resolved_path = None

    file_readable = False
    if resolved_path is not None and resolved_path.is_file():
        try:
            read_version(resolved_path)
            file_readable = True
        except (ValueError, OSError):
            file_readable = False

    # 高頻度ポーリング時のgit log乱発を防ぐため、ファイル未存在時のみHEAD連動キャッシュを利用する
    is_default_resolver = resolve_current_version is _DEFAULT_RESOLVE_CURRENT_VERSION
    try:
        if use_git_cache and bridge is not None and not file_readable and is_default_resolver:
            head_fp = _read_git_head_fingerprint(resolved_root)
            cached = _get_cached_git_version(bridge, resolved_root, head_fp)
            if cached is not None:
                current_version, version_source = cached
            else:
                current_version, version_source, resolved_path = resolve_current_version(
                    resolved_root,
                    config=cfg,
                    output_dir=resolved_output,
                )
                _set_cached_git_version(bridge, resolved_root, head_fp, current_version, version_source)
        else:
            current_version, version_source, resolved_path = resolve_current_version(
                resolved_root,
                config=cfg,
                output_dir=resolved_output,
            )
            if bridge is not None and not file_readable and is_default_resolver:
                head_fp = _read_git_head_fingerprint(resolved_root)
                _set_cached_git_version(bridge, resolved_root, head_fp, current_version, version_source)
    except Exception:
        current_version = None
        version_source = VersionSource.UNKNOWN

    file_exists = bool(resolved_path is not None and resolved_path.is_file())
    return {
        "enabled": bool(cfg.enabled),
        "auto_version_enabled": bool(cfg.enabled),
        "version_file_path": cfg.version_file_path,
        "default_version_file_path": DEFAULT_VERSION_FILE_PATH,
        "current_version": current_version,
        "version_source": version_source.value,
        "file_exists": file_exists,
        "last_result": dict(last_result) if isinstance(last_result, Mapping) else None,
    }

def resolve_bridge_auto_version_status(
    bridge: Any,
    *,
    use_git_cache: bool = True,
) -> Dict[str, object]:
    """ブリッジまたはプロジェクト設定から自動バージョン状態辞書を安全に取得する。"""
    getter = getattr(bridge, "get_auto_version_status", None)
    if callable(getter):
        candidate: object = None
        try:
            candidate = getter(use_git_cache=use_git_cache)
        except TypeError:
            # テストダブル等でuse_git_cache引数未対応の旧シグネチャを許容する
            try:
                candidate = getter()
            except Exception:
                candidate = None
        except Exception:
            candidate = None
        if isinstance(candidate, dict):
            return dict(candidate)

    last_result = _extract_last_result(bridge)
    project_root = getattr(bridge, "project_root", None)
    if isinstance(project_root, (str, Path)):
        raw_out = getattr(bridge, "output_dir", None)
        out_dir = Path(raw_out) if isinstance(raw_out, (str, Path)) else None
        return build_auto_version_status(
            Path(project_root),
            out_dir,
            last_result=last_result,
            bridge=bridge,
            use_git_cache=use_git_cache,
        )

    return _default_auto_version_status(last_result=last_result)

def _validate_optional_tab_id_on_bridge(
    bridge: Any,
    payload: Dict[str, object],
) -> Optional[str]:
    validator = getattr(bridge, "_validate_optional_tab_id", None)
    if callable(validator):
        _, tab_err = validator(payload, required=False)
        return tab_err
    if "tab_id" not in payload:
        return None
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str):
        return "tab_id を文字列で指定してください"
    binding_manager = getattr(bridge, "_binding_manager", None)
    bm_validator = getattr(binding_manager, "validate_tab_id", None)
    if callable(bm_validator):
        try:
            bm_validator(raw_tab_id)
        except ValueError as exc:
            return str(exc)
    return None

def _resolve_initial_version_for_create(
    project_root: Path,
    *,
    previous_cfg: AutoVersionConfig,
    next_path: str,
) -> int:
    try:
        target_path = AutoVersionConfig(enabled=True, version_file_path=next_path).resolve_path(project_root)
        if target_path.is_file():
            return DEFAULT_INITIAL_VERSION
    except (ValueError, OSError):
        pass

    # 未存在ファイル作成時はGit履歴や旧ファイルより小さい番号へ巻き戻らないよう引き継ぐ
    inferred = DEFAULT_INITIAL_VERSION
    try:
        commits = list_version_commits(project_root, max_count=1)
        if commits and commits[0].version > inferred:
            inferred = commits[0].version
    except Exception:
        pass

    if next_path != previous_cfg.version_file_path:
        try:
            old_path = previous_cfg.resolve_path(project_root)
            if old_path.is_file():
                old_version = read_version(old_path)
                if old_version > inferred:
                    inferred = old_version
        except (ValueError, OSError):
            pass
    return inferred

def _restore_config_file_snapshot(
    config_path: Path,
    *,
    existed_before: bool,
    previous_bytes: Optional[bytes],
    parent_existed_before: bool,
) -> None:
    try:
        if existed_before and previous_bytes is not None:
            tmp_path: Optional[Path] = None
            try:
                with tempfile.NamedTemporaryFile(
                    mode="wb",
                    dir=config_path.parent,
                    prefix=f".{config_path.name}.",
                    suffix=".rollback.tmp",
                    delete=False,
                ) as tmp_file:
                    tmp_file.write(previous_bytes)
                    tmp_path = Path(tmp_file.name)
                os.replace(tmp_path, config_path)
            except OSError:
                if tmp_path is not None:
                    try:
                        tmp_path.unlink(missing_ok=True)
                    except OSError:
                        pass
        elif not existed_before:
            config_path.unlink(missing_ok=True)
            if not parent_existed_before:
                try:
                    config_path.parent.rmdir()
                except OSError:
                    pass
    except OSError:
        pass

def handle_auto_version_update(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[int, Dict[str, object]]:
    """ブラウザUI等からの自動バージョン設定変更リクエストを検証・永続化し、必要時は初期ファイルを作成する。"""
    raw_root = getattr(bridge, "project_root", None)
    if not isinstance(raw_root, (str, Path)):
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "message": "プロジェクトルートを特定できません",
        }
    project_root = Path(raw_root).resolve()
    raw_output = getattr(bridge, "output_dir", None)
    output_dir = Path(raw_output).resolve() if isinstance(raw_output, (str, Path)) else None

    enabled, version_file_path, err = extract_auto_version_update_payload(
        payload,
        project_root=project_root,
    )
    if err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": err}

    tab_err = _validate_optional_tab_id_on_bridge(bridge, payload)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}

    lock = getattr(bridge, "_auto_version_lock", None)
    lock_cm = lock if lock is not None else contextlib.nullcontext()
    file_created = False
    ensure_error: Optional[str] = None
    config_path: Optional[Path] = None

    with lock_cm:
        expected_config_path = resolve_meta_config_write_path(project_root, output_dir)
        parent_existed_before = expected_config_path.parent.exists()
        existed_before = expected_config_path.is_file()
        previous_bytes: Optional[bytes] = None
        if existed_before:
            try:
                previous_bytes = expected_config_path.read_bytes()
            except OSError:
                previous_bytes = None
        previous_cfg = load_auto_version_config_from_meta(project_root, output_dir)

        try:
            saved_cfg, config_path = save_auto_version_config_to_meta(
                project_root,
                enabled=enabled,
                version_file_path=version_file_path,
                output_dir=output_dir,
            )
        except ValueError as exc:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(exc)}
        except OSError as exc:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"自動バージョン設定の保存に失敗しました: {exc}",
            }

        if saved_cfg.enabled and saved_cfg.version_file_path:
            initial_version = _resolve_initial_version_for_create(
                project_root,
                previous_cfg=previous_cfg,
                next_path=saved_cfg.version_file_path,
            )
            file_result = ensure_version_file(
                project_root,
                config=saved_cfg,
                output_dir=output_dir,
                initial_version=initial_version,
                only_if_enabled=False,
            )
            if not file_result.ok:
                # 初期ファイル作成失敗時は破損設定の残留を防ぐためconfig.jsonをロールバックする
                if config_path == expected_config_path:
                    _restore_config_file_snapshot(
                        config_path,
                        existed_before=existed_before,
                        previous_bytes=previous_bytes,
                        parent_existed_before=parent_existed_before,
                    )
                ensure_error = file_result.error or "バージョン管理ファイルの作成に失敗しました"
            else:
                file_created = bool(file_result.created)

    # 非再入ロックを持つテストダブルとのデッドロック回避のためロック解放後に状態取得する
    invalidate_bridge_auto_version_cache(bridge)
    av_status = build_auto_version_status(
        project_root,
        output_dir,
        last_result=_extract_last_result(bridge),
        bridge=bridge,
        use_git_cache=False,
    )
    if ensure_error is not None:
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "message": ensure_error,
            "auto_version": av_status,
        }

    timestamp = datetime.now().strftime("%H:%M:%S")
    state_label = "ON" if av_status["enabled"] else "OFF"
    cur_ver = av_status.get("current_version")
    ver_label = f"v{cur_ver}" if cur_ver is not None else "未作成"
    created_log = " [新規作成]" if file_created else ""
    print(
        f"\n[{timestamp}] 🏷 自動バージョン設定を更新しました: "
        f"{state_label} / {av_status['version_file_path']}{created_log} (現在: {ver_label})",
        flush=True,
    )

    created_msg = "（バージョンファイルを新規作成しました）" if file_created else ""
    message = (
        f"自動バージョン設定を更新しました: {state_label} / "
        f"{av_status['version_file_path']}（現在: {ver_label}）{created_msg}"
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        **av_status,
        "file_created": file_created,
        "config_path": str(config_path),
        "auto_version": av_status,
        "message": message,
    }
