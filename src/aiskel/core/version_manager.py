"""Module: @role: バージョンインクリメント・自動コミット＆プッシュ処理および自動バージョン管理コア機能の公開ファサードを提供する。"""
from pathlib import Path
from typing import List, Optional, Tuple

from ..version_config import AutoVersionConfig
from .version_manager_git import (
    find_previous_version_commit,
    list_version_commits,
    resolve_current_version,
    rollback_to_previous_version,
)
from .version_manager_io import (
    ensure_version_file,
    format_version_commit_message,
    parse_version_from_commit_message,
    parse_version_text,
    read_version,
    write_version,
)
from .version_manager_types import (
    DEFAULT_GIT_PUSH_TIMEOUT_SEC,
    DEFAULT_GIT_TIMEOUT_SEC,
    DEFAULT_INITIAL_VERSION,
    VERSION_COMMIT_PATTERN,
    VERSION_COMMIT_PREFIX,
    VersionBumpResult,
    VersionCommitInfo,
    VersionFileResult,
    VersionRollbackResult,
    VersionSource,
    collect_missing_parent_dirs,
    format_git_error,
    get_head_hash,
    is_git_repository,
    is_ignored_by_git,
    resolve_effective_config,
    run_git,
    validate_git_ref_arg,
    validate_version_number,
)

def _restore_version_file_snapshot(
    project_root: Path,
    target_path: Path,
    rel_posix: str,
    existed_before: bool,
    previous_bytes: Optional[bytes],
    created_dirs: List[Path],
) -> None:
    try:
        if existed_before and previous_bytes is not None:
            target_path.parent.mkdir(parents=True, exist_ok=True)
            target_path.write_bytes(previous_bytes)
        elif not existed_before:
            target_path.unlink(missing_ok=True)
            for d in created_dirs:
                try:
                    d.rmdir()
                except OSError:
                    break
    except OSError:
        pass

    if get_head_hash(project_root) is not None:
        run_git(project_root, ["reset", "-q", "--", rel_posix])
    else:
        run_git(project_root, ["rm", "-q", "--cached", "--ignore-unmatch", "--", rel_posix])

def _stage_for_version_commit(
    project_root: Path,
    rel_posix: str,
    stage_all: bool,
) -> Tuple[bool, Optional[str]]:
    if stage_all:
        rc, out, err = run_git(project_root, ["add", "-A"])
        if rc != 0:
            return False, format_git_error(out, err, "git add -A に失敗しました")
        # バージョンファイルが .gitignore 対象でも確実に追跡・コミットさせる
        if is_ignored_by_git(project_root, rel_posix):
            rc_f, out_f, err_f = run_git(project_root, ["add", "-f", "--", rel_posix])
            if rc_f != 0:
                return False, format_git_error(out_f, err_f, f"git add -f -- {rel_posix} に失敗しました")
        return True, None

    add_args = (
        ["add", "-f", "--", rel_posix]
        if is_ignored_by_git(project_root, rel_posix)
        else ["add", "--", rel_posix]
    )
    rc, out, err = run_git(project_root, add_args)
    if rc != 0:
        return False, format_git_error(out, err, f"git add -- {rel_posix} に失敗しました")
    return True, None

def _resolve_push_args(
    project_root: Path,
    remote: Optional[str],
    branch: Optional[str],
) -> Tuple[Optional[List[str]], Optional[str]]:
    if remote is None and branch is None:
        return ["push"], None
    if remote is not None:
        args = ["push", "--", remote]
        if branch is not None:
            args.append(branch)
        return args, None

    # branch のみ指定時は現在ブランチの追跡リモートまたは origin を自動解決する
    resolved_remote: Optional[str] = None
    rc_branch, out_branch, _ = run_git(project_root, ["symbolic-ref", "--short", "HEAD"])
    if rc_branch == 0 and out_branch.strip():
        cur_branch = out_branch.strip()
        rc_cfg, out_cfg, _ = run_git(project_root, ["config", "--get", f"branch.{cur_branch}.remote"])
        if rc_cfg == 0 and out_cfg.strip():
            try:
                resolved_remote = validate_git_ref_arg(out_cfg.strip(), "リモート名")
            except ValueError:
                resolved_remote = None
    if resolved_remote is None:
        rc_origin, _, _ = run_git(project_root, ["remote", "get-url", "origin"])
        if rc_origin == 0:
            resolved_remote = "origin"
    if resolved_remote is None or branch is None:
        return None, "branch のみ指定されましたが、プッシュ先リモートを特定できませんでした（remote を明示してください）"
    return ["push", "--", resolved_remote, branch], None

def bump_and_push_version(
    project_root: Path,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
    commit_summary: Optional[str] = None,
    push: bool = True,
    remote: Optional[str] = None,
    branch: Optional[str] = None,
    stage_all: bool = True,
    only_if_enabled: bool = False,
    initial_version: int = DEFAULT_INITIAL_VERSION,
) -> VersionBumpResult:
    """バージョン管理ファイルをインクリメントし、同バージョン付きコミットおよびプッシュを実行する。"""
    resolved_root = project_root.resolve()
    try:
        valid_initial = validate_version_number(initial_version)
        valid_remote = validate_git_ref_arg(remote, "リモート名")
        valid_branch = validate_git_ref_arg(branch, "ブランチ名")
        cfg, target_path, rel_posix = resolve_effective_config(
            resolved_root,
            config=config,
            version_file_path=version_file_path,
            output_dir=output_dir,
        )
    except (ValueError, OSError) as exc:
        return VersionBumpResult(
            ok=False,
            previous_version=None,
            new_version=None,
            file_path=None,
            relative_path=None,
            error=str(exc),
        )

    if only_if_enabled and not cfg.enabled:
        return VersionBumpResult(
            ok=True,
            previous_version=None,
            new_version=None,
            file_path=target_path,
            relative_path=rel_posix,
            skipped=True,
            reason="disabled",
            push_skipped=True,
        )

    is_repo, repo_err = is_git_repository(resolved_root)
    if not is_repo:
        return VersionBumpResult(
            ok=False,
            previous_version=None,
            new_version=None,
            file_path=target_path,
            relative_path=rel_posix,
            error=repo_err,
        )

    existed_before = target_path.exists()
    previous_bytes: Optional[bytes] = None
    created_dirs: List[Path] = []
    if existed_before:
        if target_path.is_dir():
            return VersionBumpResult(
                ok=False,
                previous_version=None,
                new_version=None,
                file_path=target_path,
                relative_path=rel_posix,
                error=f"バージョン管理ファイルのパスがディレクトリです: {target_path}",
            )
        try:
            previous_bytes = target_path.read_bytes()
        except OSError as exc:
            return VersionBumpResult(
                ok=False,
                previous_version=None,
                new_version=None,
                file_path=target_path,
                relative_path=rel_posix,
                error=f"バージョン管理ファイルの読み込みに失敗しました: {exc}",
            )
    else:
        created_dirs = collect_missing_parent_dirs(target_path, resolved_root)

    file_created = False
    if not existed_before:
        # 欠損時でも既存の自動バージョン履歴より小さい番号へ巻き戻らないようにする
        commits = list_version_commits(resolved_root, max_count=1)
        previous_version = max(commits[0].version, valid_initial) if commits else valid_initial
        file_created = True
    else:
        try:
            previous_version = read_version(target_path)
        except ValueError as exc:
            commits = list_version_commits(resolved_root, max_count=1)
            if commits:
                previous_version = commits[0].version
            else:
                return VersionBumpResult(
                    ok=False,
                    previous_version=None,
                    new_version=None,
                    file_path=target_path,
                    relative_path=rel_posix,
                    error=str(exc),
                )
        except OSError as exc:
            return VersionBumpResult(
                ok=False,
                previous_version=None,
                new_version=None,
                file_path=target_path,
                relative_path=rel_posix,
                error=str(exc),
            )

    new_version = previous_version + 1
    try:
        commit_message = format_version_commit_message(new_version, summary=commit_summary)
    except ValueError as exc:
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            error=str(exc),
        )

    try:
        write_version(target_path, new_version)
    except (ValueError, OSError) as exc:
        _restore_version_file_snapshot(
            resolved_root, target_path, rel_posix, existed_before, previous_bytes, created_dirs
        )
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            error=f"バージョン管理ファイルの更新に失敗しました: {exc}",
        )

    staged_ok, stage_err = _stage_for_version_commit(resolved_root, rel_posix, stage_all=stage_all)
    if not staged_ok:
        _restore_version_file_snapshot(
            resolved_root, target_path, rel_posix, existed_before, previous_bytes, created_dirs
        )
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            error=stage_err,
        )

    diff_args = ["diff", "--cached", "--name-only"]
    if not stage_all:
        diff_args.extend(["--", rel_posix])
    rc_diff, staged_out, err_diff = run_git(resolved_root, diff_args)
    if rc_diff != 0 or not staged_out.strip():
        _restore_version_file_snapshot(
            resolved_root, target_path, rel_posix, existed_before, previous_bytes, created_dirs
        )
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            error=format_git_error(staged_out, err_diff, "コミット対象のステージ済み差分がありません"),
        )

    commit_args = ["commit", "-m", commit_message]
    if not stage_all and get_head_hash(resolved_root) is not None:
        # 他の手動ステージ済みファイルがある場合でもバージョンファイルのみをコミットする
        rc_all, all_staged_out, _ = run_git(resolved_root, ["diff", "--cached", "--name-only"])
        if rc_all == 0 and len(all_staged_out.strip().splitlines()) > len(staged_out.strip().splitlines()):
            commit_args.extend(["--", rel_posix])

    rc_commit, out_commit, err_commit = run_git(resolved_root, commit_args)
    if rc_commit != 0:
        _restore_version_file_snapshot(
            resolved_root, target_path, rel_posix, existed_before, previous_bytes, created_dirs
        )
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            error=format_git_error(out_commit, err_commit, "git commit に失敗しました"),
        )

    commit_hash = get_head_hash(resolved_root)
    if not push:
        return VersionBumpResult(
            ok=True,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            commit_hash=commit_hash,
            committed=True,
            pushed=False,
            push_skipped=True,
        )

    push_args, push_arg_err = _resolve_push_args(resolved_root, valid_remote, valid_branch)
    if push_args is None:
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            commit_hash=commit_hash,
            committed=True,
            pushed=False,
            push_skipped=False,
            error=push_arg_err,
            push_error=push_arg_err,
        )

    rc_push, out_push, err_push = run_git(
        resolved_root,
        push_args,
        timeout_sec=DEFAULT_GIT_PUSH_TIMEOUT_SEC,
    )
    if rc_push != 0:
        push_err = format_git_error(out_push, err_push, "git push に失敗しました")
        return VersionBumpResult(
            ok=False,
            previous_version=previous_version,
            new_version=new_version,
            file_path=target_path,
            relative_path=rel_posix,
            file_created=file_created,
            commit_message=commit_message,
            commit_hash=commit_hash,
            committed=True,
            pushed=False,
            push_skipped=False,
            error=push_err,
            push_error=push_err,
        )

    return VersionBumpResult(
        ok=True,
        previous_version=previous_version,
        new_version=new_version,
        file_path=target_path,
        relative_path=rel_posix,
        file_created=file_created,
        commit_message=commit_message,
        commit_hash=commit_hash,
        committed=True,
        pushed=True,
        push_skipped=False,
    )

__all__ = [
    "DEFAULT_GIT_PUSH_TIMEOUT_SEC",
    "DEFAULT_GIT_TIMEOUT_SEC",
    "DEFAULT_INITIAL_VERSION",
    "VERSION_COMMIT_PATTERN",
    "VERSION_COMMIT_PREFIX",
    "VersionBumpResult",
    "VersionCommitInfo",
    "VersionFileResult",
    "VersionRollbackResult",
    "VersionSource",
    "bump_and_push_version",
    "ensure_version_file",
    "find_previous_version_commit",
    "format_version_commit_message",
    "is_git_repository",
    "list_version_commits",
    "parse_version_from_commit_message",
    "parse_version_text",
    "read_version",
    "resolve_current_version",
    "rollback_to_previous_version",
    "validate_version_number",
    "write_version",
]
