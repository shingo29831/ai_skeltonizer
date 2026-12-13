"""Module: @role: AIパッチの適用・リバート実行フロー全体の統括(オーケストレーション)を担当する。"""
import argparse
from pathlib import Path
from typing import Callable, Dict, List, Optional, Set

from .cli_apply_io import (
    has_applicable_patch_content as _has_applicable_patch_content,
    load_patch_text as _load_patch_text,
    report_patch_result,
)
from .cli_apply_post import (
    finalize_apply_commit,
    handle_partial_success,
    run_post_apply_static_analysis,
    run_post_apply_validation,
    try_revert_last_commit,
)
from .cli_apply_session import (
    ApplySessionState,
    _execute_subcommand,
    _inject_project_root_if_needed,
    _split_command_args,
    _strip_outer_quotes,
    wait_for_next_patch,
)
from .cli_commit import (
    clear_pending_commit,
    execute_git_commit,
    save_pending_commit,
)
from .cli_interaction import (
    extract_commit_message,
    prompt_user_command,
    prompt_user_confirmation,
    rollback_modified_files,
)
from .cli_parser import parse_arguments
from .cli_sync import ensure_gitignore_updated
from .config import (
    ensure_default_config_file,
    ensure_write_paths_sample_file,
    load_static_analysis_command_from_meta,
    load_test_command_from_meta,
)
from .core.aistudio_handoff.task_queue import advance_task_queue_after_cli_apply
from .core.aistudio_handoff.text import extract_task_handoff_xml, strip_task_handoff_xml
from .core.clipboard import get_clipboard_text, set_clipboard_text
from .core.patch.applier import apply_patch
from .core.test_runner import run_static_analysis, run_validation_test

__all__ = [
    "get_clipboard_text",
    "handle_apply_command",
    "_strip_outer_quotes",
    "_split_command_args",
    "_inject_project_root_if_needed",
    "_execute_subcommand",
    "_has_applicable_patch_content",
    "_load_patch_text",
]


def handle_apply_command(
    parsed_args: argparse.Namespace,
    on_auto_sync: Optional[Callable[[Path, str, bool], None]] = None,
    on_run_command: Optional[Callable[[List[str]], int]] = None,
) -> int:
    is_revert = getattr(parsed_args, "revert", False) or parsed_args.command in ("revert", "r")
    is_check = getattr(parsed_args, "check", False) or parsed_args.command in ("check", "chk", "verify")
    is_dry_run = getattr(parsed_args, "dry_run", False)
    allow_config_write = bool(getattr(parsed_args, "allow_config_write", False))
    raw_config_target = getattr(parsed_args, "config_target", None)
    test_option = None if is_check else (getattr(parsed_args, "test", None) or getattr(parsed_args, "exec_cmd", None))
    project_root: Path = parsed_args.dir.resolve()
    if not is_check and test_option is None and not getattr(parsed_args, "no_test", False):
        if load_test_command_from_meta(project_root):
            test_option = "auto"

    output_dir = project_root / "ai_meta"
    if not is_dry_run and not is_check:
        ensure_gitignore_updated(project_root, output_dir)
        created_cfg = ensure_default_config_file(output_dir, project_root)
        if created_cfg:
            try:
                rel_cfg = created_cfg.relative_to(project_root)
            except ValueError:
                rel_cfg = created_cfg
            print(f"✨ 設定ファイルを自動作成しました: {rel_cfg}")
        created_sample = ensure_write_paths_sample_file(output_dir, project_root)
        if created_sample:
            try:
                rel_sample = created_sample.relative_to(project_root)
            except ValueError:
                rel_sample = created_sample
            print(f"✨ 書き込み可能パス指定のサンプルを作成しました: {rel_sample}")

    is_non_interactive = getattr(parsed_args, "non_interactive", False)
    load_kwargs = {"is_check": True} if is_check else {}
    patch_text = _load_patch_text(
        parsed_args,
        is_revert=is_revert,
        allow_stdin_fallback=True,
        clipboard_reader=get_clipboard_text,
        non_interactive=is_non_interactive,
        **load_kwargs,
    )
    if patch_text is None:
        return 1

    raw_task_handoff_xml = (
        "" if (is_revert or is_check or is_dry_run) else extract_task_handoff_xml(patch_text)
    )
    patch_text = strip_task_handoff_xml(patch_text)

    target_file = parsed_args.target.resolve() if parsed_args.target else None
    initial_commit_msg, patch_text = extract_commit_message(patch_text)

    if is_revert and not is_dry_run and not is_check and try_revert_last_commit(
        project_root,
        initial_commit_msg,
        no_sync=getattr(parsed_args, "no_sync", False),
        on_auto_sync=on_auto_sync,
    ):
        return 0

    base_force_replace = getattr(parsed_args, "force_replace", False)
    session = ApplySessionState(
        current_patch=patch_text,
        target_file=target_file,
        active_force_replace=base_force_replace,
        base_force_replace=base_force_replace,
        initial_commit_msg=initial_commit_msg,
        test_option=test_option,
        yes=getattr(parsed_args, "yes", False),
        no_sync=getattr(parsed_args, "no_sync", False),
        no_bloat=getattr(parsed_args, "no_bloat", False),
        no_push=getattr(parsed_args, "no_push", False),
        no_static_analysis=getattr(parsed_args, "no_static_analysis", False),
    )

    total_modified_files: Set[Path] = set()
    total_auto_updated_imports: List[Path] = []
    rollback_snapshot: Dict[Path, Optional[bytes]] = {}
    total_success = 0
    total_skipped = 0
    last_fail = 0
    iteration = 0

    config_allowed_paths = None
    if allow_config_write:
        from .core.aistudio_config_infer import resolve_target_config_file

        config_target_path, _ = resolve_target_config_file(project_root)
        if isinstance(raw_config_target, str) and raw_config_target.strip():
            try:
                candidate_target = (project_root / raw_config_target.strip()).resolve()
                if candidate_target.is_relative_to(project_root) and candidate_target.name == "config.json":
                    config_target_path = candidate_target
            except (OSError, ValueError):
                pass
        config_allowed_paths = [config_target_path]

    while True:
        iteration += 1
        # テストモックとの互換性を保つためcheckモード時のみshow_diffを明示抑止する
        apply_kwargs = {"show_diff": False} if (is_check and not is_dry_run) else {}
        if config_allowed_paths is not None:
            apply_kwargs["allowed_write_paths"] = config_allowed_paths
        patch_result = apply_patch(
            session.current_patch,
            project_root,
            session.target_file,
            force_replace=session.active_force_replace,
            revert=is_revert,
            dry_run=(is_dry_run or is_check),
            **apply_kwargs,
        )
        success, fail, skipped, modified_files = patch_result[0], patch_result[1], patch_result[2], patch_result[3]
        failed_details = list(getattr(patch_result, "failed_details", []))

        if is_check and success == 0 and skipped == 0 and fail == 0:
            err_msg = "適用可能な置換ブロックまたは変更対象が見つかりません"
            print(f"✖ 適用失敗: {err_msg}")
            failed_details.append(err_msg)
            fail = 1

        total_success += success
        total_skipped += skipped
        last_fail = fail
        total_modified_files.update(modified_files)
        auto_imports = getattr(patch_result, "auto_updated_imports", None)
        if auto_imports:
            total_auto_updated_imports.extend(auto_imports)
        patch_snap = getattr(patch_result, "rollback_snapshot", None)
        if isinstance(patch_snap, dict):
            for snap_path, orig_bytes in patch_snap.items():
                rollback_snapshot.setdefault(snap_path, orig_bytes)

        report_kwargs = {"is_check": True} if is_check else {}
        report_patch_result(
            success=success,
            fail=fail,
            skipped=skipped,
            failed_details=failed_details,
            total_success=total_success,
            total_skipped=total_skipped,
            iteration=iteration,
            is_revert=is_revert,
            is_dry_run=is_dry_run,
            clipboard_writer=set_clipboard_text,
            copy_failure_report=not is_non_interactive,
            **report_kwargs,
        )

        if is_dry_run or is_check or is_revert or fail == 0 or is_non_interactive:
            break

        if success > 0:
            print(f"\n⚠ 成功した {success} 箇所を変更しました。")

        if not wait_for_next_patch(
            project_root=project_root,
            state=session,
            on_run_command=on_run_command,
            prompt_command_fn=prompt_user_command,
            clipboard_reader=get_clipboard_text,
            apply_patch_fn=apply_patch,
            parse_args_fn=parse_arguments,
        ):
            break

    commit_partial = False
    if not is_dry_run and not is_check and not is_revert and last_fail > 0 and total_success > 0:
        commit_partial, total_success = handle_partial_success(
            project_root=project_root,
            initial_commit_msg=session.initial_commit_msg,
            total_success=total_success,
            total_modified_files=total_modified_files,
            confirm_fn=prompt_user_confirmation,
            rollback_fn=rollback_modified_files,
            non_interactive=is_non_interactive,
        )

    if is_dry_run or is_check:
        return 0 if last_fail == 0 else 1

    if is_revert and total_success > 0:
        clear_pending_commit(project_root, total_modified_files)

    if not is_revert and not session.no_static_analysis and total_success > 0 and last_fail == 0:
        static_commands = load_static_analysis_command_from_meta(project_root)
        if static_commands:
            static_failed = run_post_apply_static_analysis(
                project_root,
                static_commands,
                total_modified_files,
                snapshot=rollback_snapshot,
                static_runner=run_static_analysis,
                rollback_fn=rollback_modified_files,
                clipboard_writer=set_clipboard_text,
                non_interactive=is_non_interactive,
            )
            if static_failed:
                return 1

    test_failed = False
    should_validate = (
        not is_revert
        and total_success > 0
        and last_fail == 0
        and (session.test_option is not None or not getattr(parsed_args, "no_test", False))
    )
    if should_validate:
        test_failed = run_post_apply_validation(
            project_root=project_root,
            test_option=session.test_option,
            test_runner=run_validation_test,
            modified_files=total_modified_files,
        )

    committed_successfully = False
    if not is_revert and total_success > 0 and (last_fail == 0 or commit_partial):
        # テストモックとの後方互換を保つため自動更新対象がある場合のみ渡す
        finalize_kwargs = (
            {"auto_updated_imports": total_auto_updated_imports}
            if total_auto_updated_imports
            else {}
        )
        committed_successfully, aborted = finalize_apply_commit(
            project_root=project_root,
            initial_commit_msg=session.initial_commit_msg,
            total_modified_files=total_modified_files,
            test_failed=test_failed,
            commit_partial=commit_partial,
            auto_yes=session.yes,
            confirm_fn=prompt_user_confirmation,
            commit_fn=execute_git_commit,
            rollback_fn=rollback_modified_files,
            non_interactive=is_non_interactive,
            no_push=session.no_push,
            **finalize_kwargs,
        )
        if aborted:
            return 1

    if total_success > 0 and (last_fail == 0 or commit_partial) and not session.no_sync:
        action_name = "リバート" if is_revert else "置換"
        should_bloat = not is_revert and not session.no_bloat
        if on_auto_sync:
            on_auto_sync(project_root, action_name, should_bloat)

    exit_code = 0 if (last_fail == 0 or committed_successfully) else 1
    if (
        exit_code == 0
        and not is_revert
        and not is_check
        and not is_dry_run
        and last_fail == 0
        and not test_failed
        and (total_success > 0 or total_skipped > 0)
    ):
        if raw_task_handoff_xml:
            advance_task_queue_after_cli_apply(
                project_root,
                clipboard_writer=set_clipboard_text,
                task_handoff_xml=raw_task_handoff_xml,
            )
        else:
            advance_task_queue_after_cli_apply(project_root, clipboard_writer=set_clipboard_text)
    return exit_code
