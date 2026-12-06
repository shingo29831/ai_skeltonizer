"""Module: @role: 自動バージョン管理設定コマンド(version)および前バージョン復元コマンド(version-down/rollback)のCLIハンドラを担当する。"""
import argparse
import contextlib
import json
from pathlib import Path, PurePosixPath
import sys
from typing import Callable, Dict, List, Optional, Tuple

from .core.version_manager import (
    DEFAULT_INITIAL_VERSION,
    VersionCommitInfo,
    VersionFileResult,
    VersionRollbackResult,
    VersionSource,
    ensure_version_file,
    find_previous_version_commit,
    is_git_repository,
    list_version_commits,
    read_version,
    resolve_current_version,
    rollback_to_previous_version,
    validate_version_number,
)
from .version_config import (
    AutoVersionConfig,
    load_auto_version_config_from_meta,
    resolve_meta_config_write_path,
    save_auto_version_config_to_meta,
    validate_version_file_path,
)

VERSION_COMMAND_NAMES: Tuple[str, ...] = ("version", "ver", "v")
VERSION_DOWN_COMMAND_NAMES: Tuple[str, ...] = ("version-down", "vdown", "rollback")
DEFAULT_HISTORY_LIMIT: int = 10

_MUTATION_ACTIONS: Tuple[str, ...] = ("on", "enable", "off", "disable", "init")
_VERSION_SOURCE_LABELS: Dict[VersionSource, str] = {
    VersionSource.FILE: "バージョン管理ファイル",
    VersionSource.GIT_LOG: "Gitコミット履歴(フォールバック推定)",
    VersionSource.CREATED: "新規作成",
    VersionSource.UNKNOWN: "未設定/未作成",
}

def _display_path(path: Optional[Path], project_root: Path) -> str:
    if path is None:
        return "-"
    try:
        return path.resolve().relative_to(project_root.resolve()).as_posix()
    except ValueError:
        return str(path)

def _format_commit_short(commit: VersionCommitInfo) -> str:
    short_hash = commit.commit_hash[:10]
    date_part = f" ({commit.committed_at})" if commit.committed_at else ""
    return f"v{commit.version}  {short_hash}  {commit.subject}{date_part}"

def _emit_json(payload: Dict[str, object]) -> None:
    print(json.dumps(payload, indent=2, ensure_ascii=False))

def _has_mutation_options(parsed_args: argparse.Namespace) -> bool:
    return any(
        (
            bool(getattr(parsed_args, "enable_flag", False)),
            bool(getattr(parsed_args, "disable_flag", False)),
            getattr(parsed_args, "version_file_path", None) is not None,
            getattr(parsed_args, "version_dir", None) is not None,
            getattr(parsed_args, "version_filename", None) is not None,
            bool(getattr(parsed_args, "init_file", False)),
        )
    )

def _validate_version_mode_combinations(parsed_args: argparse.Namespace) -> bool:
    action: Optional[str] = getattr(parsed_args, "action", None)
    show_history = bool(getattr(parsed_args, "show_history", False))
    is_history_mode = (action == "history") or show_history
    has_mutation_opts = _has_mutation_options(parsed_args)

    if show_history and action not in (None, "history"):
        raise ValueError("履歴表示(--history)と他のサブ操作は同時に指定できません")
    if is_history_mode and (has_mutation_opts or action in _MUTATION_ACTIONS):
        raise ValueError("履歴表示(history/--history)と設定変更・ファイル作成オプションは同時に指定できません")
    if action == "status" and has_mutation_opts:
        raise ValueError("状態確認(status)と設定変更・ファイル作成オプションは同時に指定できません")
    return is_history_mode

def _resolve_requested_enabled(parsed_args: argparse.Namespace) -> Optional[bool]:
    action: Optional[str] = getattr(parsed_args, "action", None)
    enable_flag = bool(getattr(parsed_args, "enable_flag", False))
    disable_flag = bool(getattr(parsed_args, "disable_flag", False))

    if enable_flag and disable_flag:
        raise ValueError("--on/--enable と --off/--disable は同時に指定できません")

    action_enabled: Optional[bool] = None
    if action in ("on", "enable"):
        action_enabled = True
    elif action in ("off", "disable"):
        action_enabled = False

    flag_enabled: Optional[bool] = True if enable_flag else (False if disable_flag else None)
    if action_enabled is not None and flag_enabled is not None and action_enabled != flag_enabled:
        raise ValueError("サブ操作(on/off)とオプション(--on/--off)の指定が矛盾しています")

    return flag_enabled if flag_enabled is not None else action_enabled

def _resolve_requested_version_file_path(
    parsed_args: argparse.Namespace,
    current_cfg: AutoVersionConfig,
    project_root: Path,
) -> Optional[str]:
    raw_file_path: Optional[str] = getattr(parsed_args, "version_file_path", None)
    raw_dir: Optional[str] = getattr(parsed_args, "version_dir", None)
    raw_filename: Optional[str] = getattr(parsed_args, "version_filename", None)

    if raw_file_path is not None and (raw_dir is not None or raw_filename is not None):
        raise ValueError("--file と --version-dir / --file-name は同時に指定できません")

    if raw_file_path is not None:
        return validate_version_file_path(raw_file_path, project_root=project_root)

    if raw_dir is None and raw_filename is None:
        return None

    current_posix = PurePosixPath(current_cfg.version_file_path)
    current_parent = "" if str(current_posix.parent) == "." else current_posix.parent.as_posix()
    current_name = current_posix.name

    target_dir = current_parent
    if raw_dir is not None:
        cleaned_dir = raw_dir.strip().replace("\\", "/")
        if not cleaned_dir:
            raise ValueError("バージョン管理用ファイルの配置ディレクトリが空です")
        if cleaned_dir in (".", "./"):
            target_dir = ""
        else:
            trimmed = cleaned_dir.rstrip("/")
            if not trimmed:
                raise ValueError(
                    "バージョン管理用ファイルの配置ディレクトリはプロジェクトルート配下の相対パスで指定してください"
                )
            target_dir = trimmed

    target_name = current_name
    if raw_filename is not None:
        cleaned_name = raw_filename.strip()
        if not cleaned_name:
            raise ValueError("バージョン管理用ファイルのファイル名が空です")
        if "/" in cleaned_name or "\\" in cleaned_name or (len(cleaned_name) >= 2 and cleaned_name[1] == ":"):
            raise ValueError(
                "--file-name にはファイル名のみを指定してください（ディレクトリを含む場合は --file を使用してください）"
            )
        if cleaned_name in (".", ".."):
            raise ValueError("バージョン管理用ファイルのファイル名が不正です")
        target_name = cleaned_name

    combined = f"{target_dir}/{target_name}" if target_dir else target_name
    return validate_version_file_path(combined, project_root=project_root)

def _resolve_initial_version_for_create(
    explicit_initial: Optional[int],
    *,
    current_cfg: AutoVersionConfig,
    requested_file_path: Optional[str],
    project_root: Path,
    latest_commit: Optional[VersionCommitInfo],
) -> int:
    if explicit_initial is not None:
        return explicit_initial

    # 未指定時は既存履歴や旧ファイルより小さい番号へ巻き戻らないよう引き継ぐ
    inferred = DEFAULT_INITIAL_VERSION
    if latest_commit is not None and latest_commit.version > inferred:
        inferred = latest_commit.version

    if requested_file_path is not None and requested_file_path != current_cfg.version_file_path:
        try:
            old_path = current_cfg.resolve_path(project_root)
            if old_path.is_file():
                old_version = read_version(old_path)
                if old_version > inferred:
                    inferred = old_version
        except (ValueError, OSError):
            pass
    return inferred

def _handle_version_history(
    project_root: Path,
    limit: int,
    as_json: bool,
    *,
    git_repo_checker: Callable[[Path], Tuple[bool, Optional[str]]],
    commit_lister: Callable[..., List[VersionCommitInfo]],
) -> int:
    if limit <= 0:
        err_msg = "--limit には1以上の整数を指定してください"
        if as_json:
            _emit_json({"ok": False, "error": err_msg})
        print(f"✖ {err_msg}", file=sys.stderr)
        return 1

    is_repo, repo_err = git_repo_checker(project_root)
    if not is_repo:
        err_msg = repo_err or f"Gitリポジトリ配下ではありません: {project_root}"
        if as_json:
            _emit_json({"ok": False, "error": err_msg})
        print(f"✖ バージョン履歴を取得できません: {err_msg}", file=sys.stderr)
        return 1

    commits = commit_lister(project_root, max_count=limit)
    if as_json:
        _emit_json(
            {
                "ok": True,
                "count": len(commits),
                "commits": [c.to_dict() for c in commits],
            }
        )
        return 0

    if not commits:
        print("ℹ 自動バージョン管理コミットはまだ記録されていません。")
        return 0

    print(f"📜 自動バージョンコミット履歴 (最新 {len(commits)} 件):")
    for commit in commits:
        print(f"  - {_format_commit_short(commit)}")
    return 0

def handle_version_command(
    parsed_args: argparse.Namespace,
    *,
    config_loader: Optional[Callable[..., AutoVersionConfig]] = None,
    config_saver: Optional[Callable[..., Tuple[AutoVersionConfig, Path]]] = None,
    config_write_path_resolver: Optional[Callable[..., Path]] = None,
    file_ensurer: Optional[Callable[..., VersionFileResult]] = None,
    current_version_resolver: Optional[
        Callable[..., Tuple[Optional[int], VersionSource, Optional[Path]]]
    ] = None,
    git_repo_checker: Optional[Callable[[Path], Tuple[bool, Optional[str]]]] = None,
    commit_lister: Optional[Callable[..., List[VersionCommitInfo]]] = None,
    previous_commit_finder: Optional[Callable[..., Optional[VersionCommitInfo]]] = None,
) -> int:
    """自動バージョン管理の設定確認・ON/OFF切替・ファイルパス変更・初期ファイル作成を実行する。"""
    loader = config_loader or load_auto_version_config_from_meta
    saver = config_saver or save_auto_version_config_to_meta
    write_path_resolver = config_write_path_resolver or resolve_meta_config_write_path
    ensurer = file_ensurer or ensure_version_file
    version_resolver = current_version_resolver or resolve_current_version
    repo_checker = git_repo_checker or is_git_repository
    lister = commit_lister or list_version_commits
    prev_finder = previous_commit_finder or find_previous_version_commit

    as_json = bool(getattr(parsed_args, "json", False))
    project_root: Path = parsed_args.dir.resolve()
    if not project_root.exists() or not project_root.is_dir():
        err_msg = f"指定されたディレクトリが存在しません: {project_root}"
        if as_json:
            _emit_json({"ok": False, "error": err_msg})
        print(f"エラー: {err_msg}", file=sys.stderr)
        return 1

    raw_output_dir: Optional[Path] = getattr(parsed_args, "output_dir", None)
    output_dir = raw_output_dir.resolve() if raw_output_dir is not None else None
    action: Optional[str] = getattr(parsed_args, "action", None)

    try:
        is_history_mode = _validate_version_mode_combinations(parsed_args)
    except ValueError as exc:
        if as_json:
            _emit_json({"ok": False, "error": str(exc)})
        print(f"✖ 設定エラー: {exc}", file=sys.stderr)
        return 1

    if is_history_mode:
        limit = int(getattr(parsed_args, "limit", DEFAULT_HISTORY_LIMIT))
        return _handle_version_history(
            project_root,
            limit,
            as_json,
            git_repo_checker=repo_checker,
            commit_lister=lister,
        )

    current_cfg = loader(project_root, output_dir=output_dir)
    raw_initial = getattr(parsed_args, "initial_version", None)
    try:
        requested_enabled = _resolve_requested_enabled(parsed_args)
        requested_file_path = _resolve_requested_version_file_path(
            parsed_args, current_cfg, project_root
        )
        explicit_initial = (
            validate_version_number(raw_initial) if raw_initial is not None else None
        )
    except ValueError as exc:
        if as_json:
            _emit_json({"ok": False, "error": str(exc)})
        print(f"✖ 設定エラー: {exc}", file=sys.stderr)
        return 1

    has_config_update = (requested_enabled is not None) or (requested_file_path is not None)
    explicit_init = bool(getattr(parsed_args, "init_file", False)) or (action == "init")

    effective_cfg = current_cfg
    saved_config_path: Optional[Path] = None
    if has_config_update:
        try:
            effective_cfg, saved_config_path = saver(
                project_root,
                enabled=requested_enabled,
                version_file_path=requested_file_path,
                output_dir=output_dir,
            )
        except (ValueError, OSError) as exc:
            if as_json:
                _emit_json({"ok": False, "error": str(exc)})
            print(f"✖ 設定の保存に失敗しました: {exc}", file=sys.stderr)
            return 1

    latest_commit: Optional[VersionCommitInfo] = None
    is_repo, _ = repo_checker(project_root)
    if is_repo:
        commits = lister(project_root, max_count=1)
        if commits:
            latest_commit = commits[0]

    # 自動バージョンをONにした時点（またはONのままパス変更時）に未存在ファイルを自動作成する
    should_ensure_file = explicit_init or (has_config_update and effective_cfg.enabled)
    file_result: Optional[VersionFileResult] = None
    if should_ensure_file:
        initial_version = _resolve_initial_version_for_create(
            explicit_initial,
            current_cfg=current_cfg,
            requested_file_path=requested_file_path,
            project_root=project_root,
            latest_commit=latest_commit,
        )
        file_result = ensurer(
            project_root,
            config=effective_cfg,
            output_dir=output_dir,
            initial_version=initial_version,
            only_if_enabled=False,
        )
        if not file_result.ok:
            err_msg = file_result.error or "バージョン管理用ファイルの作成に失敗しました"
            if as_json:
                _emit_json(
                    {
                        "ok": False,
                        "config": effective_cfg.to_dict(),
                        "config_path": _display_path(saved_config_path, project_root)
                        if saved_config_path
                        else None,
                        "file_result": file_result.to_dict(),
                        "error": err_msg,
                    }
                )
            print(f"✖ バージョン管理用ファイルの作成に失敗しました: {err_msg}", file=sys.stderr)
            return 1

    current_version, version_source, resolved_file = version_resolver(
        project_root,
        config=effective_cfg,
        output_dir=output_dir,
    )
    target_file = resolved_file
    if target_file is None:
        try:
            target_file = effective_cfg.resolve_path(project_root)
        except (ValueError, OSError):
            target_file = None
    file_exists = bool(target_file is not None and target_file.is_file())
    config_path = saved_config_path or write_path_resolver(project_root, output_dir=output_dir)

    previous_commit: Optional[VersionCommitInfo] = None
    if is_repo and current_version is not None:
        previous_commit = prev_finder(
            project_root,
            current_version=current_version,
            config=effective_cfg,
            output_dir=output_dir,
        )

    if as_json:
        _emit_json(
            {
                "ok": True,
                "updated": has_config_update,
                "config": effective_cfg.to_dict(),
                "config_path": _display_path(config_path, project_root),
                "file_exists": file_exists,
                "file_created": bool(file_result and file_result.created),
                "current_version": current_version,
                "current_version_source": version_source.value,
                "latest_commit": latest_commit.to_dict() if latest_commit else None,
                "previous_commit": previous_commit.to_dict() if previous_commit else None,
            }
        )
        return 0

    if has_config_update:
        print("✔ 自動バージョン管理設定を更新しました。")
    elif file_result is not None and file_result.created:
        print("✔ バージョン管理用ファイルを作成しました。")
    elif file_result is not None:
        print("ℹ バージョン管理用ファイルは既に存在します。")
    else:
        print("📦 自動バージョン管理設定")

    status_label = "ON (有効)" if effective_cfg.enabled else "OFF (無効)"
    if file_result is not None and file_result.created:
        file_state = "新規作成済み"
    elif file_exists:
        file_state = "存在"
    else:
        file_state = "未作成"

    if current_version is not None:
        source_label = _VERSION_SOURCE_LABELS.get(version_source, version_source.value)
        version_display = f"v{current_version} ({source_label})"
    else:
        version_display = "未設定 (バージョン管理ファイル未作成・履歴なし)"

    print(f"  - 自動バージョン機能 : {status_label}")
    print(f"  - バージョンファイル : {effective_cfg.version_file_path} [{file_state}]")
    print(f"  - 現在のバージョン   : {version_display}")
    print(f"  - 設定ファイル       : {_display_path(config_path, project_root)}")
    if latest_commit is not None:
        print(f"  - 最新バージョン記録 : {_format_commit_short(latest_commit)}")
    if previous_commit is not None:
        print(f"  - 1つ下の戻し先候補  : {_format_commit_short(previous_commit)}")
    return 0

def handle_version_down_command(
    parsed_args: argparse.Namespace,
    *,
    on_auto_sync: Optional[Callable[[Path, str, bool], None]] = None,
    rollback_runner: Optional[Callable[..., VersionRollbackResult]] = None,
) -> int:
    """コミット履歴から現在より一つ下のバージョンコミットを特定して復元する。"""
    runner = rollback_runner or rollback_to_previous_version
    as_json = bool(getattr(parsed_args, "json", False))

    project_root: Path = parsed_args.dir.resolve()
    if not project_root.exists() or not project_root.is_dir():
        err_msg = f"指定されたディレクトリが存在しません: {project_root}"
        if as_json:
            _emit_json({"ok": False, "error": err_msg})
        print(f"エラー: {err_msg}", file=sys.stderr)
        return 1

    raw_target_version: Optional[int] = getattr(parsed_args, "target_version", None)
    target_version: Optional[int] = None
    if raw_target_version is not None:
        try:
            target_version = validate_version_number(raw_target_version)
        except ValueError as exc:
            if as_json:
                _emit_json({"ok": False, "error": str(exc)})
            print(f"✖ 対象バージョンの指定が不正です: {exc}", file=sys.stderr)
            return 1

    raw_version_file_path: Optional[str] = getattr(parsed_args, "version_file_path", None)
    version_file_path: Optional[str] = None
    if raw_version_file_path is not None:
        try:
            version_file_path = validate_version_file_path(
                raw_version_file_path,
                project_root=project_root,
            )
        except ValueError as exc:
            if as_json:
                _emit_json({"ok": False, "error": str(exc)})
            print(f"✖ バージョン管理用ファイルのパスが不正です: {exc}", file=sys.stderr)
            return 1

    raw_output_dir: Optional[Path] = getattr(parsed_args, "output_dir", None)
    output_dir = raw_output_dir.resolve() if raw_output_dir is not None else None
    dry_run = bool(getattr(parsed_args, "dry_run", False))
    clean_untracked = bool(getattr(parsed_args, "clean_untracked", False))

    result = runner(
        project_root,
        version_file_path=version_file_path,
        output_dir=output_dir,
        target_version=target_version,
        dry_run=dry_run,
        clean_untracked=clean_untracked,
    )

    if not result.ok:
        err_msg = result.error or "一つ下のバージョンへのロールバックに失敗しました"
        if as_json:
            _emit_json(result.to_dict())
        print(f"✖ バージョンを下げられませんでした: {err_msg}", file=sys.stderr)
        if result.current_version is not None:
            print(f"  - 現在のバージョン : v{result.current_version}", file=sys.stderr)
        return 1

    should_auto_sync = (
        not result.dry_run
        and not getattr(parsed_args, "no_sync", False)
        and on_auto_sync is not None
    )

    if as_json:
        if should_auto_sync and on_auto_sync is not None:
            # JSON出力の標準出力汚染を防ぎつつ自動同期を実行する
            with contextlib.redirect_stdout(sys.stderr):
                on_auto_sync(project_root, "バージョンロールバック", True)
        _emit_json(result.to_dict())
        return 0

    target_commit = result.target_commit
    commit_hash = target_commit.commit_hash if target_commit is not None else ""
    commit_subject = target_commit.subject if target_commit is not None else ""
    committed_at = target_commit.committed_at if target_commit is not None else ""

    if result.dry_run:
        print("🔍 [Dry-Run] 以下のバージョンコミットへ戻します（実際の変更は行っていません）:")
    else:
        if result.current_version is not None and result.target_version is not None:
            print(f"✔ バージョンを戻しました: v{result.current_version} -> v{result.target_version}")
        elif result.target_version is not None:
            print(f"✔ バージョン v{result.target_version} へ戻しました。")
        else:
            print("✔ 前のバージョンへ戻しました。")

    if result.current_version is not None:
        source_label = _VERSION_SOURCE_LABELS.get(
            result.current_version_source, result.current_version_source.value
        )
        print(f"  - 現在のバージョン   : v{result.current_version} ({source_label})")
    if result.target_version is not None:
        print(f"  - 対象バージョン     : v{result.target_version}")
    if commit_hash:
        print(f"  - 戻し先コミット     : {commit_hash}")
    if commit_subject:
        print(f"  - コミットメッセージ : {commit_subject}")
    if committed_at:
        print(f"  - コミット日時       : {committed_at}")
    if result.previous_commit_hash:
        print(f"  - 変更前HEAD         : {result.previous_commit_hash}")
    if result.relative_path:
        print(f"  - バージョンファイル : {result.relative_path}")
    if result.cleaned_untracked:
        print("  - 未追跡ファイル     : クリーンアップ済み (ai_meta/.ai_meta は保護)")

    if should_auto_sync and on_auto_sync is not None:
        on_auto_sync(project_root, "バージョンロールバック", True)
    return 0
