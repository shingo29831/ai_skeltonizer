"""Module: @role: ブリッジ経由のパッチポリシー検証、事前check実行、および終端自動適用(aiskel a)の実行制御を担当する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from .aistudio_auto_apply import AutoApplyOutcome, execute_auto_check_patch_detailed
from .aistudio_auto_organize import validate_patch_against_rename_policy
from .aistudio_bridge_state import bridge_command_scope
from .aistudio_bridge_types import MAX_ERROR_DETAIL_CHARS, BridgeCommandKind
from .aistudio_config_infer import resolve_target_config_file, validate_config_infer_patch
from .aistudio_discovery_handoff import advance_next_discovery_task_handoff
from .aistudio_handoff import HandoffKind
from .aistudio_handoff.task_queue import bridge_terminal_apply_scope

def resolve_organize_allow_rename(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[bool, Optional[bool]]:
    """階層整理モードフラグおよびファイル名変更許可設定をリクエストとタブ記録から解決する。"""
    raw_allow = payload.get("allow_rename")
    is_organize_mode = bool(payload.get("organize_mode"))
    if isinstance(raw_allow, bool):
        return True, raw_allow
    tracked = bridge._handoff_manager.get_tab_organize_policy(req_tab_id)
    if tracked is not None:
        return True, tracked
    return is_organize_mode, None

def resolve_config_infer_target(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Optional[str]:
    """設定ファイル推論モードの対象config.json相対パスをリクエストとタブ記録から解決する。"""
    # クライアントが設定推論モードを明示停止した場合はサーバー側の残留記録も解除する
    if payload.get("config_infer_mode") is False:
        if req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        return None
    tracked = bridge._handoff_manager.get_tab_config_infer_target(req_tab_id)
    if tracked:
        return tracked
    if payload.get("config_infer_mode") is True:
        raw_target = payload.get("config_infer_target")
        if isinstance(raw_target, str) and raw_target.strip():
            resolved_root = bridge.project_root.resolve()
            try:
                candidate = (resolved_root / raw_target.strip()).resolve()
                if candidate.is_relative_to(resolved_root) and candidate.name == "config.json":
                    return candidate.relative_to(resolved_root).as_posix()
            except (OSError, ValueError):
                pass
        _, default_rel = resolve_target_config_file(bridge.project_root, bridge.output_dir)
        return default_rel
    return None

def validate_handoff_patch_policy(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: Optional[bool] = None,
    config_infer_target: Optional[str] = None,
) -> Optional[Tuple[str, str]]:
    """設定推論対象外変更またはファイル名変更禁止ポリシーへの違反を検査する。"""
    if config_infer_target:
        return validate_config_infer_patch(patch_text, project_root, target_rel_path=config_infer_target)
    if allow_rename is False:
        return validate_patch_against_rename_policy(patch_text, project_root, allow_rename=False)
    return None

def execute_handoff_precheck(
    bridge: Any,
    *,
    req_tab_id: str,
    response_text: str,
    config_infer_target: Optional[str] = None,
) -> Optional[AutoApplyOutcome]:
    """利用可能な自動検証手段でパッチの事前 aiskel a --check を実行する。"""
    if hasattr(bridge, "_execute_auto_check"):
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(f"\n[{timestamp}] 🔍 パッチ出力(<<<< ==== >>>>)を検知 -> aiskel a --check を実行します", flush=True)
        with bridge_command_scope(
            bridge,
            kind=BridgeCommandKind.AUTO_CHECK.value,
            command="aiskel a --check",
            tab_id=req_tab_id,
        ):
            return (
                bridge._execute_auto_check(
                    response_text,
                    allow_config_write=True,
                    config_target=config_infer_target,
                )
                if config_infer_target
                else bridge._execute_auto_check(response_text)
            )
    if getattr(bridge, "command_runner", None) is not None:
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(f"\n[{timestamp}] 🔍 パッチ出力(<<<< ==== >>>>)を検知 -> aiskel a --check を実行します", flush=True)
        with bridge_command_scope(
            bridge,
            kind=BridgeCommandKind.AUTO_CHECK.value,
            command="aiskel a --check",
            tab_id=req_tab_id,
        ):
            return execute_auto_check_patch_detailed(
                project_root=bridge.project_root,
                patch_text=response_text,
                command_runner=bridge.command_runner,
                max_error_chars=MAX_ERROR_DETAIL_CHARS,
                allow_config_write=bool(config_infer_target),
                config_target=config_infer_target,
            )
    return None

def _invoke_terminal_apply(
    bridge: Any,
    *,
    req_tab_id: str,
    target_patch: str,
    config_infer_target: Optional[str],
) -> Tuple[int, str, str, str, bool]:
    begin_fn = getattr(bridge, "begin_terminal_apply", None)
    end_fn = getattr(bridge, "end_terminal_apply", None)
    if callable(begin_fn):
        begin_fn()
    try:
        with bridge_command_scope(
            bridge,
            kind=BridgeCommandKind.AUTO_APPLY.value,
            command="aiskel a",
            tab_id=req_tab_id,
        ):
            with bridge_terminal_apply_scope():
                if hasattr(bridge, "_execute_auto_apply_detailed"):
                    if config_infer_target:
                        outcome = bridge._execute_auto_apply_detailed(
                            target_patch,
                            no_test=True,
                            no_static_analysis=True,
                            allow_config_write=True,
                            config_target=config_infer_target,
                        )
                    else:
                        outcome = bridge._execute_auto_apply_detailed(target_patch)
                    return (
                        outcome.exit_code,
                        outcome.message,
                        outcome.phase,
                        outcome.error_report,
                        bool(getattr(outcome, "test_failed", False)),
                    )
                apply_exit_code, apply_message = bridge._execute_auto_apply(target_patch)
                return (
                    apply_exit_code,
                    apply_message,
                    "apply",
                    "" if apply_exit_code == 0 else apply_message,
                    False,
                )
    finally:
        if callable(end_fn):
            end_fn()

def run_terminal_auto_apply(
    bridge: Any,
    *,
    req_tab_id: str,
    target_patch: str,
    has_patch: bool,
    stop_signal_detected: bool,
    limit_reached: bool,
    remaining_auto_tabs: int,
    success_message: str,
    log_banner: str,
    allow_rename: Optional[bool] = None,
    config_infer_target: Optional[str] = None,
) -> Tuple[int, Dict[str, object]]:
    """最終フェーズ到達時のクリップボード保存およびaiskel a自動適用を実行する。"""
    copied_to_clipboard = False
    try:
        bridge.clipboard_writer(target_patch)
        copied_to_clipboard = True
    except Exception as e:
        print(f"⚠ 応答のクリップボードコピーに失敗しました: {e}", file=sys.stderr, flush=True)

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(f"\n[{timestamp}] {log_banner}", flush=True)
    policy_violation = validate_handoff_patch_policy(
        target_patch,
        bridge.project_root,
        allow_rename=allow_rename,
        config_infer_target=config_infer_target,
    )
    if policy_violation is not None:
        apply_exit_code = 1
        apply_message, apply_error_report = policy_violation
        apply_phase = "config_policy" if config_infer_target else "organize_policy"
        apply_test_failed = False
    else:
        (
            apply_exit_code,
            apply_message,
            apply_phase,
            apply_error_report,
            apply_test_failed,
        ) = _invoke_terminal_apply(
            bridge,
            req_tab_id=req_tab_id,
            target_patch=target_patch,
            config_infer_target=config_infer_target,
        )

    applied = apply_exit_code == 0
    next_task_info: Dict[str, object] = {}
    if applied:
        tab_mode = (
            bridge._handoff_manager.get_tab_mode(req_tab_id)
            if hasattr(bridge._handoff_manager, "get_tab_mode")
            else None
        )
        if (
            not config_infer_target
            and allow_rename is None
            and tab_mode == HandoffKind.DISCOVERY.value
        ):
            # consume_detected_patch が _tab_lineage を消す前に系譜上の引き継ぎXMLを参照・解放する
            next_task_info = advance_next_discovery_task_handoff(
                bridge,
                source_tab_id=req_tab_id,
                prev_apply_message=apply_message,
                prev_test_failed=apply_test_failed,
                store_pending_external=False,
            )
            if next_task_info.get("error"):
                print(
                    f"⚠ 次タスクの引き継ぎ生成に失敗しました: {next_task_info['error']}",
                    file=sys.stderr,
                    flush=True,
                )
        if not next_task_info.get("error") and hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
            bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)
        if hasattr(bridge._handoff_manager, "set_tab_mode"):
            bridge._handoff_manager.set_tab_mode(req_tab_id, None)
        bridge._handoff_manager.consume_detected_patch(req_tab_id, target_patch)
        bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
        bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
        if callable(clear_stop_fn):
            clear_stop_fn(req_tab_id)

    resp_body: Dict[str, object] = {
        "ok": True,
        "skipped": True,
        "stop_signal_detected": stop_signal_detected,
        "limit_reached": limit_reached,
        "has_patch": has_patch,
        "has_target_patch": True,
        "remaining_auto_tabs": remaining_auto_tabs,
        "copied_to_clipboard": copied_to_clipboard,
        "apply_attempted": True,
        "applied": applied,
        "apply_exit_code": apply_exit_code,
        "apply_phase": apply_phase,
        "apply_message": apply_message,
        "apply_error_report": apply_error_report,
        "apply_test_failed": apply_test_failed,
        "message": success_message if applied else apply_message,
    }
    if next_task_info.get("advanced"):
        resp_body["next_task_handoff"] = True
        resp_body["handoff_id"] = next_task_info.get("handoff_id")
        resp_body["new_chat_url"] = next_task_info.get("new_chat_url")
        resp_body["task_index"] = next_task_info.get("task_index")
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
        resp_body["target_file"] = next_task_info.get("target_file")
    elif next_task_info.get("all_tasks_completed"):
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
    elif next_task_info.get("error"):
        resp_body["next_task_error"] = str(next_task_info["error"])
    return int(HTTPStatus.OK), resp_body
