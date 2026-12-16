"""Module: @role: ブリッジ経由のパッチポリシー検証、事前check実行、および終端自動適用(aiskel a)の実行制御を担当する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Mapping, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_apply import AutoApplyOutcome, execute_auto_check_patch_detailed
from .aistudio_auto_organize_phases import (
    extract_organize_phase_from_payload,
    extract_split_target_paths,
    is_split_phase_active,
    mark_split_analyzed_files,
    record_split_analyzed_for_no_patch,
    resolve_next_organize_phase,
)
from .aistudio_auto_organize_prompts import resolve_phase_organize_options
from .aistudio_auto_version import (
    attach_auto_version_to_response,
    is_auto_version_enabled,
    run_auto_version_on_completion,
    should_trigger_terminal_apply_auto_version,
)
from .aistudio_bridge_completion import (
    build_single_task_completion_summary,
    build_task_resolution_details,
    is_single_task_completion_ready,
    record_queue_task_completion_before_advance,
)
from .aistudio_bridge_handoff_policy import (
    clear_recovery_stop_safe,
    record_recovery_stop_safe,
    resolve_config_infer_target,
    resolve_organize_allow_rename,
    resolve_organize_options_policy,
    validate_handoff_patch_policy,
)
from .aistudio_bridge_intent import (
    extract_intent_summary_payload,
    record_bridge_intent,
    resolve_bridge_latest_intent,
    update_bridge_intent_status,
)
from .aistudio_bridge_state import bridge_command_scope, sync_latest_discovery_queue
from .aistudio_bridge_types import (
    MAX_ERROR_DETAIL_CHARS,
    BridgeCommandKind,
    BridgeRecoveryAction,
    BridgeStopReason,
    normalize_system_exit_code,
)
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    should_advance_discovery_task_for_tab,
)
from .aistudio_handoff.task_checkpoint import TaskCheckpointPhase
from .aistudio_handoff.task_checkpoint_sync import (
    delete_checkpoint_for_queue,
    mark_checkpoint_interrupted,
    record_checkpoint_applied_result,
    record_checkpoint_generated_code,
)
from .aistudio_handoff.task_queue import bridge_terminal_apply_scope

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
    # 検証・適用前に生成コードを先行永続化し中断時のコード喪失を防ぐ
    project_root = getattr(bridge, "project_root", None)
    if project_root is not None:
        record_checkpoint_generated_code(
            project_root,
            response_text,
            phase=TaskCheckpointPhase.GENERATING.value,
            output_dir=getattr(bridge, "output_dir", None),
        )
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
    payload: Optional[Mapping[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """最終フェーズ到達時のクリップボード保存およびaiskel a自動適用を実行する。"""
    copied_to_clipboard = False
    try:
        bridge.clipboard_writer(target_patch)
        copied_to_clipboard = True
    except Exception as e:
        print(f"⚠ 応答のクリップボードコピーに失敗しました: {e}", file=sys.stderr, flush=True)

    # 完了合図で過去パッチを適用する際も未記録・別種別ならパッチ本文から安全に補完する
    apply_start_label = (
        "設定推論パッチ適用中"
        if config_infer_target
        else ("階層整理パッチ適用中" if (is_organize_mode or organize_options is not None) else "パッチ適用中")
    )
    explicit_apply_intent = (
        extract_intent_summary_payload(
            payload,
            default_status_label=apply_start_label,
            tab_id=req_tab_id,
            source="handoff",
            allow_reason_only=False,
        )
        if isinstance(payload, Mapping)
        and (payload.get("intent_summary") is not None or payload.get("intentSummary") is not None)
        else None
    )
    existing_intent = resolve_bridge_latest_intent(bridge, tab_id=req_tab_id or None)
    existing_is_patch_intent = bool(
        isinstance(existing_intent, Mapping)
        and (
            existing_intent.get("source") == "handoff"
            or bool(existing_intent.get("target_files"))
        )
    )
    if explicit_apply_intent is not None:
        record_bridge_intent(
            bridge,
            explicit_apply_intent,
            tab_id=req_tab_id,
            source="handoff",
            allow_reason_only=True,
            refresh_timestamp=True,
        )
    elif existing_is_patch_intent:
        update_bridge_intent_status(bridge, apply_start_label, tab_id=req_tab_id)
    elif isinstance(target_patch, str) and target_patch.strip():
        record_bridge_intent(
            bridge,
            None,
            fallback_response_text=target_patch,
            default_status_label=apply_start_label,
            tab_id=req_tab_id,
            source="handoff",
            allow_reason_only=False,
            refresh_timestamp=True,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(f"\n[{timestamp}] {log_banner}", flush=True)
    project_root = getattr(bridge, "project_root", None)
    bridge_output_dir = getattr(bridge, "output_dir", None)
    if project_root is not None:
        record_checkpoint_generated_code(
            project_root,
            target_patch,
            phase=TaskCheckpointPhase.APPLYING.value,
            output_dir=bridge_output_dir,
        )
    organize_phase = extract_organize_phase_from_payload(payload)
    effective_organize_options = (
        resolve_phase_organize_options(organize_options, organize_phase)
        if organize_options is not None and organize_phase is not None
        else organize_options
    )
    # フェーズ分離時は解決済みオプションの allow_rename を優先し制約上書きを防ぐ
    effective_allow_rename = (
        effective_organize_options.allow_rename
        if (organize_phase is not None and effective_organize_options is not None)
        else allow_rename
    )
    try:
        policy_violation = validate_handoff_patch_policy(
            target_patch,
            bridge.project_root,
            allow_rename=effective_allow_rename,
            organize_options=effective_organize_options,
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
    if applied:
        update_bridge_intent_status(
            bridge,
            "パッチ適用完了（テスト失敗）" if apply_test_failed else "パッチ適用完了",
            tab_id=req_tab_id,
        )
    else:
        update_bridge_intent_status(bridge, "パッチ適用失敗", tab_id=req_tab_id)
    next_task_info: Dict[str, object] = {}
    recovery_state: Optional[Dict[str, object]] = None
    auto_version_info: Optional[Dict[str, object]] = None
    split_analyzed_files: List[str] = []
    pre_completion_summary: List[Dict[str, object]] = []
    single_task_completed = False
    single_completion_summary: List[Dict[str, object]] = []
    if applied:
        task_title, task_resolution, task_changed_files = build_task_resolution_details(
            bridge=bridge,
            req_tab_id=req_tab_id,
            response_text=target_patch,
            apply_message=apply_message,
            default_title="パッチ適用完了",
            config_infer_target=config_infer_target,
            is_organize_mode=(is_organize_mode or organize_options is not None),
        )
        if project_root is not None:
            record_checkpoint_applied_result(
                project_root,
                generated_code=target_patch,
                phase=TaskCheckpointPhase.APPLYING.value,
                output_dir=bridge_output_dir,
            )
        record_applied_fn = getattr(bridge._handoff_manager, "record_applied_patch", None)
        if callable(record_applied_fn):
            record_applied_fn(req_tab_id, target_patch)
        tab_mode = (
            bridge._handoff_manager.get_tab_mode(req_tab_id)
            if hasattr(bridge._handoff_manager, "get_tab_mode")
            else None
        )
        if project_root is not None and is_split_phase_active(
            organize_options=organize_options,
            organize_phase=organize_phase,
            tab_mode=tab_mode,
        ):
            split_targets = extract_split_target_paths(payload, patch_text=target_patch)
            if split_targets:
                try:
                    split_analyzed_files = mark_split_analyzed_files(
                        project_root,
                        split_targets,
                        output_dir=bridge_output_dir,
                    )
                except Exception:
                    split_analyzed_files = []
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
            # キュー解放前に現在タスクの解決内容を記録し、全完了時のサマリーを退避する
            pre_completion_summary = record_queue_task_completion_before_advance(
                bridge,
                outcome="completed",
                resolution=task_resolution,
                changed_files=task_changed_files,
                force_reverify=force_reverify,
            )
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
                if payload is not None:
                    try:
                        next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs, payload=payload)
                    except TypeError:
                        next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs)
                else:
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
            if project_root is not None:
                mark_checkpoint_interrupted(
                    project_root,
                    stop_reason=f"next_task_handoff_error: {err_text}",
                    output_dir=bridge_output_dir,
                )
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
                    if is_single_task_completion_ready(
                        bridge,
                        tab_mode=tab_mode,
                        is_organize_mode=is_organize_mode,
                        organize_options=organize_options,
                        organize_phase=organize_phase,
                    ):
                        single_task_completed = True
                        single_completion_summary = build_single_task_completion_summary(
                            title=task_title,
                            outcome="completed",
                            resolution=task_resolution,
                            changed_files=task_changed_files,
                        )
                    if not has_active_queue and project_root is not None:
                        delete_checkpoint_for_queue(project_root, output_dir=bridge_output_dir)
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

    elif project_root is not None:
        mark_checkpoint_interrupted(
            project_root,
            stop_reason=f"apply_failed({apply_phase}): {apply_message}",
            output_dir=bridge_output_dir,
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
    if organize_phase is not None:
        resp_body["organize_phase"] = organize_phase
        if organize_options is not None:
            resp_body["next_organize_phase"] = resolve_next_organize_phase(
                organize_options,
                organize_phase,
            )
    if split_analyzed_files:
        resp_body["split_analyzed_files"] = split_analyzed_files
    if next_task_info.get("advanced"):
        resp_body["next_task_handoff"] = True
        resp_body["handoff_id"] = next_task_info.get("handoff_id")
        resp_body["new_chat_url"] = next_task_info.get("new_chat_url")
        if next_task_info.get("source_site"):
            resp_body["source_site"] = next_task_info.get("source_site")
        if "source_url" in next_task_info:
            resp_body["source_url"] = next_task_info.get("source_url")
        resp_body["task_index"] = next_task_info.get("task_index")
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
        resp_body["target_file"] = next_task_info.get("target_file")
    elif next_task_info.get("all_tasks_completed"):
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
        raw_summary = next_task_info.get("completion_summary")
        resp_body["completion_summary"] = (
            raw_summary
            if isinstance(raw_summary, list) and raw_summary
            else pre_completion_summary
        )
    elif single_task_completed:
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = 1
        resp_body["completion_summary"] = single_completion_summary
    elif next_task_info.get("error"):
        err_text = str(next_task_info["error"])
        resp_body["next_task_error"] = err_text
        resp_body["can_skip_task"] = True
        resp_body["message"] = f"パッチ適用後に次タスクの引き継ぎ生成に失敗しました: {err_text}"
        if recovery_state is not None:
            resp_body["recovery"] = recovery_state
    attach_auto_version_to_response(resp_body, auto_version_info)
    return int(HTTPStatus.OK), resp_body
