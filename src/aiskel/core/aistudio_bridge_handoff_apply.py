"""Module: @role: ブリッジ経由のパッチポリシー検証、事前check実行、および終端自動適用(aiskel a)の実行制御を担当する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_apply import AutoApplyOutcome, execute_auto_check_patch_detailed
from .aistudio_auto_organize import (
    validate_patch_against_organize_options,
    validate_patch_against_rename_policy,
)
from .aistudio_auto_version import (
    attach_auto_version_to_response,
    is_auto_version_enabled,
    run_auto_version_on_completion,
    should_trigger_terminal_apply_auto_version,
)
from .aistudio_bridge_state import bridge_command_scope, sync_latest_discovery_queue
from .aistudio_bridge_types import (
    MAX_ERROR_DETAIL_CHARS,
    BridgeCommandKind,
    BridgeRecoveryAction,
    BridgeStopReason,
    extract_allow_reorganize_option,
    extract_organize_options_payload,
    normalize_system_exit_code,
    resolve_bridge_allow_reorganize,
)
from .aistudio_config_infer import resolve_target_config_file, validate_config_infer_patch
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    should_advance_discovery_task_for_tab,
)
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

def resolve_organize_options_policy(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[Optional[OrganizeOptions], Optional[str]]:
    """リクエストペイロードとタブ記録から自動整理オプション(OrganizeOptions)を解決する。"""
    reorg_opt, reorg_err = extract_allow_reorganize_option(
        payload,
        default=resolve_bridge_allow_reorganize(bridge),
        required=False,
    )
    if reorg_err is not None:
        return None, reorg_err

    # なぜ必要か: 従来のallow_rename単独指定(dir_organize)を3オプションモードへ誤変換しないため
    has_explicit_opts = (
        ("organize_options" in payload and payload.get("organize_options") is not None)
        or ("allow_split" in payload and payload.get("allow_split") is not None)
        or ("allow_move" in payload and payload.get("allow_move") is not None)
    )
    if has_explicit_opts:
        return extract_organize_options_payload(
            payload,
            default_allow_reorganize=reorg_opt.allow_reorganize,
            flat_keys=("allow_split", "allow_move"),
        )

    getter = getattr(bridge._handoff_manager, "get_tab_organize_options", None)
    tracked_opts = getter(req_tab_id) if (req_tab_id and callable(getter)) else None
    if isinstance(tracked_opts, OrganizeOptions):
        raw_allow_rename = payload.get("allow_rename")
        if isinstance(raw_allow_rename, bool) and raw_allow_rename != tracked_opts.allow_rename:
            return OrganizeOptions(
                allow_split=tracked_opts.allow_split,
                allow_rename=raw_allow_rename,
                allow_move=tracked_opts.allow_move,
            ), None
        return tracked_opts, None
    return None, None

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

def record_recovery_stop_safe(bridge: Any, **kwargs: object) -> Optional[Dict[str, object]]:
    """bridgeまたはbinding_manager経由で停止・復旧状態を安全に記録する。"""
    rec_fn = getattr(bridge, "record_recovery_stop", None)
    if callable(rec_fn):
        res = rec_fn(**kwargs)
        return res if isinstance(res, dict) else None
    bm = getattr(bridge, "_binding_manager", None)
    bm_rec = getattr(bm, "record_recovery_stop", None)
    if callable(bm_rec):
        res = bm_rec(**kwargs)
        return res if isinstance(res, dict) else None
    return None

def clear_recovery_stop_safe(bridge: Any, req_tab_id: str) -> None:
    """bridgeまたはbinding_manager経由で停止・復旧状態を安全に解除する。"""
    clear_fn = getattr(bridge, "clear_recovery_stop", None)
    if callable(clear_fn):
        clear_fn(req_tab_id)
        return
    bm = getattr(bridge, "_binding_manager", None)
    bm_clear = getattr(bm, "clear_recovery_stop", None)
    if callable(bm_clear):
        bm_clear(req_tab_id)

def validate_handoff_patch_policy(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    config_infer_target: Optional[str] = None,
) -> Optional[Tuple[str, str]]:
    """設定推論対象外変更またはファイル名変更・階層移動禁止ポリシーへの違反を検査する。"""
    if config_infer_target:
        return validate_config_infer_patch(patch_text, project_root, target_rel_path=config_infer_target)
    if organize_options is not None:
        effective_rename = allow_rename if allow_rename is not None else organize_options.allow_rename
        effective_move = allow_move if allow_move is not None else organize_options.allow_move
        if effective_rename and effective_move:
            return None
        return validate_patch_against_organize_options(
            patch_text,
            project_root,
            allow_rename=effective_rename,
            allow_move=effective_move,
        )
    if allow_move is False:
        return validate_patch_against_organize_options(
            patch_text,
            project_root,
            allow_rename=(allow_rename if allow_rename is not None else True),
            allow_move=False,
        )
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
    has_auto_check = hasattr(bridge, "_execute_auto_check")
    if not has_auto_check and getattr(bridge, "command_runner", None) is None:
        return None
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(f"\n[{timestamp}] 🔍 パッチ出力(<<<< ==== >>>>)を検知 -> aiskel a --check を実行します", flush=True)
    with bridge_command_scope(
        bridge,
        kind=BridgeCommandKind.AUTO_CHECK.value,
        command="aiskel a --check",
        tab_id=req_tab_id,
    ):
        try:
            if has_auto_check:
                return (
                    bridge._execute_auto_check(
                        response_text,
                        allow_config_write=True,
                        config_target=config_infer_target,
                    )
                    if config_infer_target
                    else bridge._execute_auto_check(response_text)
                )
            return execute_auto_check_patch_detailed(
                project_root=bridge.project_root,
                patch_text=response_text,
                command_runner=bridge.command_runner,
                max_error_chars=MAX_ERROR_DETAIL_CHARS,
                allow_config_write=bool(config_infer_target),
                config_target=config_infer_target,
            )
        except SystemExit as e:
            code = normalize_system_exit_code(e)
            msg = e.code.strip() if isinstance(e.code, str) and e.code.strip() else "aiskel a --check の実行に失敗しました"
            return AutoApplyOutcome(exit_code=code if code != 0 else 1, message=msg, phase="check", error_report=msg, test_failed=False)
        except Exception as e:
            msg = str(e).strip() or type(e).__name__
            return AutoApplyOutcome(exit_code=1, message=msg, phase="check", error_report=msg, test_failed=False)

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
                try:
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
                except SystemExit as e:
                    code = normalize_system_exit_code(e)
                    msg = e.code.strip() if isinstance(e.code, str) and e.code.strip() else "aiskel a の自動適用に失敗しました"
                    return (code if code != 0 else 1, msg, "apply", msg, False)
                except Exception as e:
                    msg = str(e).strip() or type(e).__name__
                    return (1, msg, "apply", msg, False)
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
    organize_options: Optional[OrganizeOptions] = None,
    is_organize_mode: bool = False,
    force_reverify: bool = False,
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
    try:
        policy_violation = validate_handoff_patch_policy(
            target_patch,
            bridge.project_root,
            allow_rename=allow_rename,
            organize_options=organize_options,
            config_infer_target=config_infer_target,
        )
    except Exception as e:
        err_msg = str(e).strip() or type(e).__name__
        policy_violation = (err_msg, err_msg)

    was_already_applied_fn = getattr(bridge._handoff_manager, "was_patch_recently_applied", None)
    already_applied = bool(
        force_reverify
        and policy_violation is None
        and callable(was_already_applied_fn)
        and was_already_applied_fn(req_tab_id, target_patch)
    )
    if policy_violation is not None:
        apply_exit_code = 1
        apply_message, apply_error_report = policy_violation
        apply_phase = "config_policy" if config_infer_target else "organize_policy"
        apply_test_failed = False
    elif already_applied:
        # 初回適用済みパッチの再検証時は二重適用エラーを防ぎ後続の次タスク遷移・完了判定を再実行する
        apply_exit_code = 0
        apply_message = "パッチは既に適用済みのため後続処理を継続します"
        apply_phase = "apply"
        apply_error_report = ""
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
    recovery_state: Optional[Dict[str, object]] = None
    auto_version_info: Optional[Dict[str, object]] = None
    if applied:
        record_applied_fn = getattr(bridge._handoff_manager, "record_applied_patch", None)
        if callable(record_applied_fn):
            record_applied_fn(req_tab_id, target_patch)
        tab_mode = (
            bridge._handoff_manager.get_tab_mode(req_tab_id)
            if hasattr(bridge._handoff_manager, "get_tab_mode")
            else None
        )
        if should_advance_discovery_task_for_tab(
            bridge,
            tab_id=req_tab_id,
            tab_mode=tab_mode,
            is_organize_mode=is_organize_mode,
            allow_rename=allow_rename,
            config_infer_target=config_infer_target,
            organize_options=organize_options,
            force_reverify=force_reverify,
            response_text=target_patch,
        ):
            # consume_detected_patch が _tab_lineage を消す前に系譜上の引き継ぎXMLを参照・解放する
            try:
                adv_kwargs: Dict[str, Any] = {
                    "source_tab_id": req_tab_id,
                    "prev_apply_message": apply_message,
                    "prev_test_failed": apply_test_failed,
                    "store_pending_external": False,
                }
                if force_reverify:
                    adv_kwargs["reuse_existing_handoff"] = True
                next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs)
            except Exception as e:
                next_task_info = {
                    "has_queue": True,
                    "advanced": False,
                    "all_tasks_completed": False,
                    "error": str(e).strip() or type(e).__name__,
                }
            if next_task_info.get("error"):
                print(
                    f"⚠ 次タスクの引き継ぎ生成に失敗しました: {next_task_info['error']}",
                    file=sys.stderr,
                    flush=True,
                )

        has_handoff_error = bool(next_task_info.get("error"))
        if has_handoff_error:
            if (
                hasattr(bridge._handoff_manager, "get_task_handoff_xml")
                and hasattr(bridge._handoff_manager, "record_task_handoff_xml")
            ):
                preserved_xml = bridge._handoff_manager.get_task_handoff_xml(req_tab_id)
                if isinstance(preserved_xml, str) and preserved_xml.strip():
                    bridge._handoff_manager.record_task_handoff_xml(req_tab_id, preserved_xml.strip())
            # consume_detected_patchが_tab_lineageを削除する前に系譜上のオプション設定を解除
            if req_tab_id and tab_mode and hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(req_tab_id, tab_mode)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
            if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, None)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            bridge._handoff_manager.consume_detected_patch(req_tab_id, target_patch)
            err_text = str(next_task_info["error"])
            # 既に適用済みのパッチをforce_handoffで二重適用しないようresponse_textは渡さない
            recovery_state = record_recovery_stop_safe(
                bridge,
                tab_id=req_tab_id,
                reason=BridgeStopReason.HANDOFF_ERROR.value,
                message=f"次タスク引き継ぎに失敗しました: {err_text}",
                detail=err_text,
                command="aiskel a",
                response_text="",
                suggested_actions=(
                    BridgeRecoveryAction.SKIP_TASK.value,
                    BridgeRecoveryAction.RESUME_TASK.value,
                    BridgeRecoveryAction.DISMISS.value,
                ),
                tab_mode=tab_mode or "",
                can_skip_task=True,
                has_pending_patch=False,
            )
        else:
            if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
                bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)
            if hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(req_tab_id, None)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
            if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, None)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            bridge._handoff_manager.consume_detected_patch(req_tab_id, target_patch)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            clear_recovery_stop_safe(bridge, req_tab_id)

            if next_task_info.get("all_tasks_completed"):
                raw_av = next_task_info.get("auto_version")
                if isinstance(raw_av, dict):
                    auto_version_info = raw_av
            elif not next_task_info.get("advanced") and not next_task_info.get("has_queue"):
                bridge_output_dir = getattr(bridge, "output_dir", None)
                if apply_test_failed:
                    # テスト失敗時は未検証・破損コードの自動バージョン確定・プッシュを防止する
                    if is_auto_version_enabled(bridge.project_root, bridge_output_dir):
                        av_ts = datetime.now().strftime("%H:%M:%S")
                        print(
                            f"\n[{av_ts}] ⚠ 検証テスト失敗のため自動バージョン更新・プッシュを見送りました",
                            file=sys.stderr,
                            flush=True,
                        )
                else:
                    active_queue = sync_latest_discovery_queue(bridge)
                    has_active_queue = bool(
                        active_queue is not None and getattr(active_queue, "total_tasks", 0) > 0
                    )
                    should_bump, av_summary = should_trigger_terminal_apply_auto_version(
                        bridge,
                        tab_mode=tab_mode,
                        allow_rename=allow_rename,
                        config_infer_target=config_infer_target,
                        organize_options=organize_options,
                        has_active_discovery_queue=has_active_queue,
                    )
                    if should_bump:
                        auto_version_info = run_auto_version_on_completion(
                            bridge.project_root,
                            output_dir=bridge_output_dir,
                            commit_summary=av_summary,
                            bridge=bridge,
                            tab_id=req_tab_id,
                        )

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
        err_text = str(next_task_info["error"])
        resp_body["next_task_error"] = err_text
        resp_body["can_skip_task"] = True
        resp_body["message"] = f"パッチ適用後に次タスクの引き継ぎ生成に失敗しました: {err_text}"
        if recovery_state is not None:
            resp_body["recovery"] = recovery_state
    attach_auto_version_to_response(resp_body, auto_version_info)
    return int(HTTPStatus.OK), resp_body
