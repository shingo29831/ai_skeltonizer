"""Module: @role: Git履歴からのバージョンコミット抽出、前バージョン特定、およびロールバック処理を担当する。"""
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from ..version_config import AutoVersionConfig
from .version_manager_io import parse_version_from_commit_message, read_version
from .version_manager_types import (
    VERSION_COMMIT_PREFIX,
    VersionCommitInfo,
    VersionRollbackResult,
    VersionSource,
    format_git_error,
    get_head_hash,
    is_git_repository,
    resolve_effective_config,
    run_git,
    validate_version_number,
)

_GIT_LOG_FIELD_SEP: str = "\x1f"
_GIT_LOG_RECORD_SEP: str = "\x1e"
SHELL_CHECKPOINT_PREFIX: str = "[aiskel-shell-checkpoint]"

def list_version_commits(
    project_root: Path,
    *,
    max_count: Optional[int] = None,
) -> List[VersionCommitInfo]:
    """git log から自動バージョン管理コミット一覧を新しい順で抽出する。"""
    if max_count is not None:
        if isinstance(max_count, bool) or not isinstance(max_count, int) or max_count < 0:
            raise ValueError(f"max_count は0以上の整数で指定してください: {max_count!r}")
        if max_count == 0:
            return []

    resolved_root = project_root.resolve()
    is_repo, _ = is_git_repository(resolved_root)
    if not is_repo:
        return []

    # 制御文字の引数渡しを避けつつ件名先頭の自動バージョンコミット候補を抽出する
    args = [
        "log",
        "--fixed-strings",
        "--regexp-ignore-case",
        f"--grep={VERSION_COMMIT_PREFIX}",
        "--format=%H%x1f%s%x1f%cI%x1e",
    ]
    rc, stdout, _ = run_git(resolved_root, args)
    if rc != 0 or not stdout:
        return []

    commits: List[VersionCommitInfo] = []
    for raw_record in stdout.split(_GIT_LOG_RECORD_SEP):
        record = raw_record.strip("\r\n")
        if not record:
            continue
        parts = record.split(_GIT_LOG_FIELD_SEP)
        if len(parts) < 3:
            continue
        commit_hash = parts[0].strip()
        subject = parts[1].strip()
        committed_at = parts[2].strip()
        if not commit_hash:
            continue

        version = parse_version_from_commit_message(subject)
        if version is None:
            continue

        commits.append(
            VersionCommitInfo(
                commit_hash=commit_hash,
                version=version,
                subject=subject,
                committed_at=committed_at,
            )
        )
        if max_count is not None and len(commits) >= max_count:
            break
    return commits

def resolve_current_version(
    project_root: Path,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Tuple[Optional[int], VersionSource, Optional[Path]]:
    """バージョン管理ファイルから現在値を取得し、欠損・破損時は直近バージョンコミットから推定する。"""
    resolved_root = project_root.resolve()
    target_path: Optional[Path] = None
    try:
        _, target_path, _ = resolve_effective_config(
            resolved_root,
            config=config,
            version_file_path=version_file_path,
            output_dir=output_dir,
        )
    except (ValueError, OSError):
        target_path = None

    if target_path is not None and target_path.is_file():
        try:
            return read_version(target_path), VersionSource.FILE, target_path
        except (ValueError, OSError):
            pass

    commits = list_version_commits(resolved_root, max_count=1)
    if commits:
        return commits[0].version, VersionSource.GIT_LOG, target_path

    return None, VersionSource.UNKNOWN, target_path

def find_previous_version_commit(
    project_root: Path,
    current_version: Optional[int] = None,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
    target_version: Optional[int] = None,
) -> Optional[VersionCommitInfo]:
    """現在バージョンより一つ下（欠番時は現在未満の最大）のバージョンコミットを特定する。"""
    valid_target = (
        validate_version_number(target_version) if target_version is not None else None
    )
    valid_current = (
        validate_version_number(current_version) if current_version is not None else None
    )

    resolved_root = project_root.resolve()
    commits = list_version_commits(resolved_root)
    if not commits:
        return None

    if valid_target is not None:
        for commit in commits:
            if commit.version == valid_target:
                return commit
        return None

    base_version = valid_current
    if base_version is None:
        base_version, _, _ = resolve_current_version(
            resolved_root,
            config=config,
            version_file_path=version_file_path,
            output_dir=output_dir,
        )
    if base_version is None or base_version <= 0:
        return None

    expected_prev = base_version - 1
    for commit in commits:
        if commit.version == expected_prev:
            return commit

    # current - 1 が履歴に無い場合は current 未満の最大バージョン（同値時は最新）を採用
    best: Optional[VersionCommitInfo] = None
    for commit in commits:
        if commit.version < base_version:
            if best is None or commit.version > best.version:
                best = commit
    return best

def rollback_to_previous_version(
    project_root: Path,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
    target_version: Optional[int] = None,
    dry_run: bool = False,
    clean_untracked: bool = False,
) -> VersionRollbackResult:
    """現在バージョンより一つ下のバージョンコミットを検索し、git reset --hard で作業ツリーごと復元する。"""
    resolved_root = project_root.resolve()
    target_path: Optional[Path] = None
    rel_posix: Optional[str] = None
    try:
        _, target_path, rel_posix = resolve_effective_config(
            resolved_root,
            config=config,
            version_file_path=version_file_path,
            output_dir=output_dir,
        )
    except (ValueError, OSError) as exc:
        return VersionRollbackResult(
            ok=False,
            current_version=None,
            current_version_source=VersionSource.UNKNOWN,
            target_version=target_version if isinstance(target_version, int) and not isinstance(target_version, bool) else None,
            target_commit=None,
            previous_commit_hash=None,
            file_path=None,
            relative_path=None,
            dry_run=dry_run,
            error=str(exc),
        )

    is_repo, repo_err = is_git_repository(resolved_root)
    if not is_repo:
        return VersionRollbackResult(
            ok=False,
            current_version=None,
            current_version_source=VersionSource.UNKNOWN,
            target_version=target_version if isinstance(target_version, int) and not isinstance(target_version, bool) else None,
            target_commit=None,
            previous_commit_hash=None,
            file_path=target_path,
            relative_path=rel_posix,
            dry_run=dry_run,
            error=repo_err,
        )

    previous_head = get_head_hash(resolved_root)
    current_version, source, _ = resolve_current_version(
        resolved_root,
        config=config,
        version_file_path=rel_posix,
        output_dir=output_dir,
    )

    try:
        target_commit = find_previous_version_commit(
            resolved_root,
            current_version=current_version,
            config=config,
            version_file_path=rel_posix,
            output_dir=output_dir,
            target_version=target_version,
        )
    except ValueError as exc:
        return VersionRollbackResult(
            ok=False,
            current_version=current_version,
            current_version_source=source,
            target_version=None,
            target_commit=None,
            previous_commit_hash=previous_head,
            file_path=target_path,
            relative_path=rel_posix,
            dry_run=dry_run,
            error=str(exc),
        )

    if target_commit is None:
        if target_version is not None:
            not_found_msg = f"指定されたバージョン v{target_version} のコミットがGit履歴に見つかりません"
        elif current_version is None:
            not_found_msg = "現在のバージョン番号をファイルおよびGit履歴から特定できませんでした"
        else:
            not_found_msg = (
                f"現在バージョン v{current_version} より下のバージョンコミットがGit履歴に見つかりません"
            )
        return VersionRollbackResult(
            ok=False,
            current_version=current_version,
            current_version_source=source,
            target_version=target_version,
            target_commit=None,
            previous_commit_hash=previous_head,
            file_path=target_path,
            relative_path=rel_posix,
            dry_run=dry_run,
            error=not_found_msg,
        )

    if dry_run:
        return VersionRollbackResult(
            ok=True,
            current_version=current_version,
            current_version_source=source,
            target_version=target_commit.version,
            target_commit=target_commit,
            previous_commit_hash=previous_head,
            file_path=target_path,
            relative_path=rel_posix,
            dry_run=True,
            reset_executed=False,
        )

    rc_reset, out_reset, err_reset = run_git(
        resolved_root,
        ["reset", "--hard", target_commit.commit_hash],
    )
    if rc_reset != 0:
        return VersionRollbackResult(
            ok=False,
            current_version=current_version,
            current_version_source=source,
            target_version=target_commit.version,
            target_commit=target_commit,
            previous_commit_hash=previous_head,
            file_path=target_path,
            relative_path=rel_posix,
            dry_run=False,
            reset_executed=False,
            error=format_git_error(out_reset, err_reset, "git reset --hard に失敗しました"),
        )

    cleaned = False
    if clean_untracked:
        clean_args = _build_safe_git_clean_args(resolved_root, output_dir)
        rc_clean, out_clean, err_clean = run_git(resolved_root, clean_args)
        if rc_clean != 0:
            return VersionRollbackResult(
                ok=False,
                current_version=current_version,
                current_version_source=source,
                target_version=target_commit.version,
                target_commit=target_commit,
                previous_commit_hash=previous_head,
                file_path=target_path,
                relative_path=rel_posix,
                dry_run=False,
                reset_executed=True,
                cleaned_untracked=False,
                error=format_git_error(out_clean, err_clean, "git clean -fd に失敗しました"),
            )
        cleaned = True

    return VersionRollbackResult(
        ok=True,
        current_version=current_version,
        current_version_source=source,
        target_version=target_commit.version,
        target_commit=target_commit,
        previous_commit_hash=previous_head,
        file_path=target_path,
        relative_path=rel_posix,
        dry_run=False,
        reset_executed=True,
        cleaned_untracked=cleaned,
    )

def _build_safe_git_clean_args(
    resolved_root: Path,
    output_dir: Optional[Path] = None,
) -> List[str]:
    # ai_meta系および指定output_dirを保護しつつ未追跡ファイルを削除する
    clean_args = ["clean", "-fd", "-e", "ai_meta/", "-e", ".ai_meta/"]
    if output_dir is not None:
        try:
            rel_out = output_dir.resolve().relative_to(resolved_root).as_posix().strip("/")
            if rel_out and rel_out not in ("ai_meta", ".ai_meta"):
                clean_args.extend(["-e", f"{rel_out}/"])
        except ValueError:
            pass
    return clean_args

def rollback_to_commit(
    project_root: Path,
    commit_hash: str,
    *,
    output_dir: Optional[Path] = None,
    clean_untracked: bool = True,
) -> Tuple[bool, Optional[str]]:
    """指定コミットへ git reset --hard で復元し、必要に応じて ai_meta を保護しつつ未追跡ファイルを削除する。"""
    target_hash = (commit_hash or "").strip() if isinstance(commit_hash, str) else ""
    if not target_hash:
        return False, "ロールバック先のベースコミットハッシュが指定されていません"
    # gitオプション誤解釈や不正制御文字混入を防ぐ
    if target_hash.startswith("-") or any(ch.isspace() or ord(ch) < 32 for ch in target_hash):
        return False, f"ロールバック先のコミット指定が不正です: {target_hash!r}"

    resolved_root = project_root.resolve()
    is_repo, repo_err = is_git_repository(resolved_root)
    if not is_repo:
        return False, repo_err or "Gitリポジトリではありません"

    rc_verify, out_verify, err_verify = run_git(
        resolved_root,
        ["rev-parse", "--verify", f"{target_hash}^{{commit}}"],
    )
    resolved_hash = out_verify.strip()
    if rc_verify != 0 or not resolved_hash:
        return False, format_git_error(
            out_verify,
            err_verify,
            f"指定コミット {target_hash} がGit履歴に見つかりません",
        )

    rc_reset, out_reset, err_reset = run_git(
        resolved_root,
        ["reset", "--hard", resolved_hash],
    )
    if rc_reset != 0:
        return False, format_git_error(out_reset, err_reset, "git reset --hard に失敗しました")

    if clean_untracked:
        clean_args = _build_safe_git_clean_args(resolved_root, output_dir)
        rc_clean, out_clean, err_clean = run_git(resolved_root, clean_args)
        if rc_clean != 0:
            return False, format_git_error(out_clean, err_clean, "git clean -fd に失敗しました")

    return True, None

def create_shell_checkpoint(
    project_root: Path,
    *,
    command: str = "",
) -> Dict[str, object]:
    """Tier 2コマンド実行前に作業ツリーを壊さずGitチェックポイントを作成する（非Git環境はスキップ）。"""
    resolved_root = project_root.resolve()
    is_repo, _ = is_git_repository(resolved_root)
    if not is_repo:
        return {
            "created": False,
            "skipped": True,
            "is_git_repo": False,
            "head_hash": None,
            "stash_hash": None,
            "has_dirty_changes": False,
            "restore_hint": None,
            "error": None,
        }

    head_hash = get_head_hash(resolved_root)
    rc_status, out_status, err_status = run_git(resolved_root, ["status", "--porcelain"])
    if rc_status != 0:
        return {
            "created": False,
            "skipped": False,
            "is_git_repo": True,
            "head_hash": head_hash,
            "stash_hash": None,
            "has_dirty_changes": False,
            "restore_hint": f"git reset --hard {head_hash}" if head_hash else None,
            "error": format_git_error(out_status, err_status, "git status の取得に失敗しました"),
        }

    has_dirty = bool(out_status.strip())
    stash_hash: Optional[str] = None
    if has_dirty:
        # 作業ツリーを変更せず追跡済み差分を退避オブジェクト化する
        rc_create, out_create, _ = run_git(resolved_root, ["stash", "create"])
        candidate = out_create.strip() if rc_create == 0 else ""
        if candidate:
            stash_hash = candidate
            cmd_summary = " ".join((command or "").split())[:80]
            msg = f"{SHELL_CHECKPOINT_PREFIX} {cmd_summary}".strip()
            run_git(resolved_root, ["stash", "store", "-m", msg, stash_hash])

    restore_hint: Optional[str] = None
    if head_hash and stash_hash:
        restore_hint = f"git reset --hard {head_hash} && git stash apply {stash_hash}"
    elif head_hash:
        restore_hint = f"git reset --hard {head_hash}"

    return {
        "created": bool(head_hash or stash_hash),
        "skipped": False,
        "is_git_repo": True,
        "head_hash": head_hash,
        "stash_hash": stash_hash,
        "has_dirty_changes": has_dirty,
        "restore_hint": restore_hint,
        "error": None,
    }

def restore_shell_checkpoint(
    project_root: Path,
    *,
    head_hash: Optional[str] = None,
    stash_hash: Optional[str] = None,
    output_dir: Optional[Path] = None,
    clean_untracked: bool = False,
) -> Tuple[bool, Optional[str]]:
    """create_shell_checkpoint で記録したHEADと退避差分から作業ツリーを復元する。"""
    target_head = head_hash.strip() if isinstance(head_hash, str) else ""
    target_stash = stash_hash.strip() if isinstance(stash_hash, str) else ""
    if not target_head and not target_stash:
        return False, "復元先のhead_hashまたはstash_hashが指定されていません"

    resolved_root = project_root.resolve()
    if target_head:
        ok, err = rollback_to_commit(
            resolved_root,
            target_head,
            output_dir=output_dir,
            clean_untracked=clean_untracked,
        )
        if not ok:
            return False, err

    if target_stash:
        if not target_head:
            is_repo, repo_err = is_git_repository(resolved_root)
            if not is_repo:
                return False, repo_err or "Gitリポジトリではありません"
        if target_stash.startswith("-") or any(ch.isspace() or ord(ch) < 32 for ch in target_stash):
            return False, f"復元先のstash指定が不正です: {target_stash!r}"
        rc_apply, out_apply, err_apply = run_git(resolved_root, ["stash", "apply", target_stash])
        if rc_apply != 0:
            return False, format_git_error(out_apply, err_apply, "git stash apply に失敗しました")

    return True, None
