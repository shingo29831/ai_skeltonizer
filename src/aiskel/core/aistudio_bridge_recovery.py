"""Module: @role: ブリッジ停止状態の報告・照会およびブラウザからの復旧アクション実行を担当する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Optional, Tuple

from .aistudio_bridge_prompts import (
    analyze_code_block_stop_response,
    build_continuation_prompt,
    build_execute_recovery_prompt,
    build_no_patch_recovery_prompt,
)
from .aistudio_bridge_types import (
    BridgeRecoveryAction,
    BridgeStopReason,
)
from .aistudio_command import extract_aiskel_copy_commands
from .aistudio_discovery_handoff import advance_next_discovery_task_handoff
from .aistudio_handoff.task_queue import (
    load_pending_task_queue,
    prepare_task_combined_text,
)
from .aistudio_handoff.text import has_applicable_patch_in_text
from .aistudio_handoff.types import HandoffKind

_VALID_STOP_REASONS = frozenset(r.value for r in BridgeStopReason)
_VALID_RECOVERY_ACTIONS = frozenset(a.value for a in BridgeRecoveryAction)
_NON_DISCOVERY_TASK_MODES = frozenset(
    {
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    }
)

def _resolve_target_tab_id(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[Optional[str], Optional[Tuple[int, Dict[str, object]]]]:
    if "tab_id" in payload:
        req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=False)
        if tab_err is not None or req_tab_id is None:
            return None, (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"})
        tab_error = bridge._binding_manager.validate_execute_payload(payload)
        if tab_error is not None:
            return None, (int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error})
        return req_tab_id, None

    binding_info = bridge._binding_manager.get_info()
    bound_id = binding_info.get("tab_id")
    if isinstance(bound_id, str) and bound_id.strip():
        return bound_id.strip(), None

    rec_status = bridge.get_recovery_status()
    rec_tab_id = rec_status.get("tab_id")
    if isinstance(rec_tab_id, str) and rec_tab_id.strip():
        return rec_tab_id.strip(), None
    return "", None

def _build_prompt_for_stop_state(
    bridge: Any,
    *,
    tab_id: str,
    stop_state: Dict[str, object],
    response_text: str,
    command: str,
    reason: str,
    has_code_blocks_hint: bool = False,
    instruction: str = "",
) -> str:
    extra = f"\n\n[ユーザー追加指示]\n{instruction.strip()}" if instruction.strip() else ""
    saved_prompt = str(stop_state.get("retry_prompt") or "").strip()
    if saved_prompt and not response_text.strip() and not command.strip():
        return f"{saved_prompt}{extra}" if extra else saved_prompt

    tab_mode = str(
        stop_state.get("tab_mode")
        or (bridge._handoff_manager.get_tab_mode(tab_id) if tab_id and hasattr(bridge._handoff_manager, "get_tab_mode") else "")
        or ""
    )
    if reason in (
        BridgeStopReason.EXECUTE_FAILED.value,
        BridgeStopReason.EXECUTE_VALIDATION_ERROR.value,
        BridgeStopReason.EXECUTE_PASTE_FAILED.value,
    ):
        detail = str(stop_state.get("detail") or stop_state.get("message") or "")
        base = build_execute_recovery_prompt(
            command or str(stop_state.get("command") or ""),
            detail,
            validation_error=(reason == BridgeStopReason.EXECUTE_VALIDATION_ERROR.value),
        )
        return f"{base}{extra}" if extra else base

    if reason == BridgeStopReason.RESPONSE_TRUNCATED.value:
        return build_continuation_prompt(
            response_text or str(stop_state.get("response_text") or ""),
            tab_mode=tab_mode or None,
            instruction=instruction,
        )

    effective_resp = response_text or str(stop_state.get("response_text") or "")
    analysis = analyze_code_block_stop_response(
        effective_resp,
        has_code_blocks=(has_code_blocks_hint or reason == BridgeStopReason.CODE_BLOCK_INCOMPLETE.value),
    )
    queue = bridge._handoff_manager.get_discovery_queue()
    if queue is None:
        queue = load_pending_task_queue(bridge.project_root, bridge.output_dir)
    is_discovery_eligible = tab_mode not in _NON_DISCOVERY_TASK_MODES
    task_index = (queue.current_index + 1) if (queue is not None and is_discovery_eligible) else None
    total_tasks = queue.total_tasks if (queue is not None and is_discovery_eligible) else None
    pending_patch = bool(
        stop_state.get("has_pending_patch")
        or (tab_id and bridge._handoff_manager.get_last_detected_patch(tab_id))
    )
    config_target = bridge._handoff_manager.get_tab_config_infer_target(tab_id) if tab_id else None
    base = build_no_patch_recovery_prompt(
        tab_mode=tab_mode or None,
        has_pending_patch=pending_patch,
        has_code_blocks=analysis.has_code_blocks,
        config_infer_target=config_target,
        task_index=task_index,
        total_tasks=total_tasks,
        analysis=analysis,
    )
    return f"{base}{extra}" if extra else base

def handle_recovery_status(bridge: Any, query_params: Dict[str, List[str]]) -> Tuple[int, Dict[str, object]]:
    """現在の停止状態・停止理由および利用可能な復旧候補を返す。"""
    raw_tab_id = (query_params.get("tab_id") or [None])[0]
    if raw_tab_id is not None:
        try:
            clean_tid: Optional[str] = bridge._binding_manager.validate_tab_id(raw_tab_id)
        except ValueError as e:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)}
    else:
        clean_tid = None

    status = bridge.get_recovery_status(tab_id=clean_tid)
    queue = bridge._handoff_manager.get_discovery_queue()
    if queue is None:
        queue = load_pending_task_queue(bridge.project_root, bridge.output_dir)
    return int(HTTPStatus.OK), {
        "ok": True,
        **status,
        "has_queue": queue is not None,
        "auto_run_allowed": getattr(bridge, "_auto_run_mode", "manual") != "disabled",
    }

def handle_recovery_report(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """ブラウザ側で検知された停止状態を記録し、停止理由と復旧プロンプト候補を返す。"""
    req_tab_id, err_resp = _resolve_target_tab_id(bridge, payload)
    if err_resp is not None or req_tab_id is None:
        return err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    raw_response = payload.get("response_text")
    response_text = raw_response if isinstance(raw_response, str) else ""
    raw_cmd = payload.get("command")
    command = raw_cmd.strip() if isinstance(raw_cmd, str) else ""
    if not command and response_text.strip():
        extracted = extract_aiskel_copy_commands(response_text)
        if extracted:
            command = " ; ".join(extracted)

    has_code_blocks_flag = payload.get("has_code_blocks") is True
    raw_reason = payload.get("reason")
    if isinstance(raw_reason, str) and raw_reason.strip():
        reason = raw_reason.strip()
        if reason not in _VALID_STOP_REASONS:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": f"不正な reason 指定です: {reason}",
                "available_reasons": sorted(_VALID_STOP_REASONS),
            }
    elif command or payload.get("execute_failed") is True:
        reason = BridgeStopReason.EXECUTE_FAILED.value
    elif response_text.strip() or has_code_blocks_flag or payload.get("is_truncated") is True:
        analysis = analyze_code_block_stop_response(
            response_text,
            has_code_blocks=has_code_blocks_flag,
            explicit_truncated=(payload.get("is_truncated") is True),
        )
        reason = analysis.suggested_reason
    else:
        reason = BridgeStopReason.MANUAL_STOP.value

    raw_msg = payload.get("message")
    message = raw_msg.strip() if isinstance(raw_msg, str) and raw_msg.strip() else "処理が途中で停止しました"
    raw_detail = payload.get("detail")
    detail = raw_detail.strip() if isinstance(raw_detail, str) else ""
    turn_id = str(payload.get("turn_id") or "").strip()
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else ""
    ) or ""
    queue = bridge._handoff_manager.get_discovery_queue()
    if queue is None:
        queue = load_pending_task_queue(bridge.project_root, bridge.output_dir)
    can_skip = bool(queue is not None and tab_mode not in _NON_DISCOVERY_TASK_MODES)
    pending_patch = bool(req_tab_id and bridge._handoff_manager.get_last_detected_patch(req_tab_id))

    raw_retry_prompt = payload.get("retry_prompt")
    if isinstance(raw_retry_prompt, str) and raw_retry_prompt.strip():
        retry_prompt = raw_retry_prompt.strip()
    else:
        retry_prompt = _build_prompt_for_stop_state(
            bridge,
            tab_id=req_tab_id,
            stop_state={"detail": detail, "message": message, "tab_mode": tab_mode, "has_pending_patch": pending_patch},
            response_text=response_text,
            command=command,
            reason=reason,
            has_code_blocks_hint=has_code_blocks_flag,
        )

    retry_count = (
        bridge._handoff_manager.get_no_patch_retries(req_tab_id)
        if hasattr(bridge._handoff_manager, "get_no_patch_retries")
        else 0
    )
    state = bridge.record_recovery_stop(
        tab_id=req_tab_id,
        reason=reason,
        message=message,
        detail=detail,
        command=command,
        response_text=response_text,
        retry_prompt=retry_prompt,
        tab_mode=tab_mode,
        turn_id=turn_id,
        retry_count=retry_count,
        can_skip_task=can_skip,
        has_pending_patch=pending_patch,
    )
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(f"\n[{timestamp}] ⚠ 停止状態を記録しました ({reason}): {message}", flush=True)
    return int(HTTPStatus.OK), {
        "ok": True,
        "recovery": state,
        **state,
    }

def handle_recovery_action(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """停止状態からの復旧アクション（再プロンプト・継続・強制実行・パッチ復旧・再開・スキップ・解除）を実行する。"""
    raw_action = payload.get("action")
    action = str(raw_action).strip().lower() if isinstance(raw_action, str) else ""
    if not action or action not in _VALID_RECOVERY_ACTIONS:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": f"不正な復旧アクションです: {action or '(未指定)'}",
            "available_actions": sorted(_VALID_RECOVERY_ACTIONS),
        }

    req_tab_id, err_resp = _resolve_target_tab_id(bridge, payload)
    if err_resp is not None or req_tab_id is None:
        return err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    current_stop = bridge.get_recovery_status(tab_id=req_tab_id)
    raw_resp = payload.get("response_text")
    response_text = raw_resp if isinstance(raw_resp, str) and raw_resp.strip() else str(current_stop.get("response_text") or "")
    raw_cmd = payload.get("command")
    command = raw_cmd.strip() if isinstance(raw_cmd, str) and raw_cmd.strip() else str(current_stop.get("command") or "")
    raw_instruction = payload.get("instruction")
    instruction = raw_instruction if isinstance(raw_instruction, str) else ""
    auto_run_allowed = getattr(bridge, "_auto_run_mode", "manual") != "disabled"

    if action == BridgeRecoveryAction.DISMISS.value:
        cleared = bridge.clear_recovery_stop(req_tab_id)
        if payload.get("reset_retries", True) is not False and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        return int(HTTPStatus.OK), {
            "ok": True,
            "action": action,
            "tab_id": req_tab_id,
            "cleared": cleared,
            "recovery": bridge.get_recovery_status(tab_id=req_tab_id),
            "message": "停止状態を解除しました",
        }

    if action in (BridgeRecoveryAction.RETRY_PROMPT.value, BridgeRecoveryAction.CONTINUE_PROMPT.value):
        reason = (
            BridgeStopReason.RESPONSE_TRUNCATED.value
            if action == BridgeRecoveryAction.CONTINUE_PROMPT.value
            else str(current_stop.get("reason") or BridgeStopReason.CODE_BLOCK_INCOMPLETE.value)
        )
        prompt_text = _build_prompt_for_stop_state(
            bridge,
            tab_id=req_tab_id,
            stop_state=current_stop,
            response_text=response_text,
            command=command,
            reason=reason,
            has_code_blocks_hint=(payload.get("has_code_blocks") is True),
            instruction=instruction,
        )
        if payload.get("reset_retries", True) is not False and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        bridge.clear_recovery_stop(req_tab_id)
        return int(HTTPStatus.OK), {
            "ok": True,
            "action": action,
            "tab_id": req_tab_id,
            "prompt_text": prompt_text,
            "retry_prompt": prompt_text,
            "auto_run_allowed": auto_run_allowed,
            "recovery": bridge.get_recovery_status(tab_id=req_tab_id),
            "message": "復旧用プロンプトを生成しました",
        }

    if action == BridgeRecoveryAction.FORCE_EXECUTE.value:
        exec_payload = dict(payload)
        if req_tab_id and "tab_id" not in exec_payload:
            exec_payload["tab_id"] = req_tab_id
        if not str(exec_payload.get("turn_id") or "").strip() and current_stop.get("turn_id"):
            exec_payload["turn_id"] = current_stop["turn_id"]
        exec_payload["force"] = True
        # 空文字・空リスト指定がフォールバックを阻害しないよう先に除去する
        if isinstance(exec_payload.get("commands"), list) and not any(
            isinstance(x, str) and x.strip() for x in exec_payload["commands"]
        ):
            exec_payload.pop("commands", None)
        if isinstance(exec_payload.get("command"), str) and not exec_payload["command"].strip():
            exec_payload.pop("command", None)
        if isinstance(exec_payload.get("response_text"), str) and not exec_payload["response_text"].strip():
            exec_payload.pop("response_text", None)

        has_explicit_cmd = (
            isinstance(exec_payload.get("commands"), list)
            or isinstance(exec_payload.get("command"), str)
            or isinstance(exec_payload.get("response_text"), str)
        )
        if not has_explicit_cmd:
            if command:
                exec_payload["command"] = command
            elif response_text:
                exec_payload["response_text"] = response_text
            else:
                return int(HTTPStatus.BAD_REQUEST), {
                    "ok": False,
                    "action": action,
                    "message": "再実行可能な aiskel c コマンドがありません",
                }
        # _exec_lock の再入デッドロックを避けるためロック外で委譲する
        status_code, exec_result = bridge.handle_execute_payload(exec_payload)
        body = exec_result.to_dict() if hasattr(exec_result, "to_dict") else dict(exec_result)
        body["action"] = action
        if "recovery" not in body:
            body["recovery"] = bridge.get_recovery_status(tab_id=req_tab_id)
        return status_code, body

    if action == BridgeRecoveryAction.FORCE_HANDOFF.value:
        if not response_text.strip() and not has_applicable_patch_in_text(response_text):
            if payload.get("stop_handoff") is not True:
                return int(HTTPStatus.BAD_REQUEST), {
                    "ok": False,
                    "action": action,
                    "message": "復旧適用する応答テキストがありません",
                }
        handoff_payload = dict(payload)
        if req_tab_id and "tab_id" not in handoff_payload:
            handoff_payload["tab_id"] = req_tab_id
        handoff_payload["response_text"] = response_text
        handoff_payload["force"] = True
        status_code, body = bridge.handle_handoff_create(handoff_payload)
        body = dict(body)
        body["action"] = action
        if status_code == int(HTTPStatus.OK) and (
            body.get("applied")
            or body.get("handoff_id")
            or body.get("all_tasks_completed")
            or body.get("no_change_completed")
            or body.get("discovery_stopped")
        ):
            bridge.clear_recovery_stop(req_tab_id)
        body["recovery"] = bridge.get_recovery_status(tab_id=req_tab_id)
        return status_code, body

    if action == BridgeRecoveryAction.RESUME_TASK.value:
        prompt_text = ""
        task_index: Optional[int] = None
        total_tasks: Optional[int] = None
        with bridge._exec_lock:
            bridge.clear_recovery_stop(req_tab_id)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            queue = bridge._handoff_manager.get_discovery_queue()
            if queue is None:
                queue = load_pending_task_queue(bridge.project_root, bridge.output_dir)
                if queue is not None:
                    bridge._handoff_manager.set_discovery_queue(queue)
            if queue is not None and 0 <= queue.current_index < queue.total_tasks:
                task_index = queue.current_index + 1
                total_tasks = queue.total_tasks
                if payload.get("resend_task_prompt") is True:
                    try:
                        prompt_text, _, _, _ = prepare_task_combined_text(
                            bridge.project_root,
                            bridge.output_dir,
                            queue,
                            queue.current_index,
                            allow_reorganize=bridge.get_allow_reorganize(),
                        )
                    except (OSError, ValueError, RuntimeError) as e:
                        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                            "ok": False,
                            "action": action,
                            "message": f"タスク再開プロンプトの生成に失敗しました: {e}",
                        }
        if not prompt_text and instruction.strip():
            prompt_text = instruction.strip()
        return int(HTTPStatus.OK), {
            "ok": True,
            "action": action,
            "tab_id": req_tab_id,
            "has_queue": queue is not None,
            "task_index": task_index,
            "total_tasks": total_tasks,
            "prompt_text": prompt_text,
            "auto_run_allowed": auto_run_allowed,
            "recovery": bridge.get_recovery_status(tab_id=req_tab_id),
            "message": "タスクを再開可能な状態へリセットしました",
        }

    # SKIP_TASK
    with bridge._exec_lock:
        queue = bridge._handoff_manager.get_discovery_queue()
        if queue is None:
            queue = load_pending_task_queue(bridge.project_root, bridge.output_dir)
            if queue is not None:
                bridge._handoff_manager.set_discovery_queue(queue)
        if queue is None:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "action": action,
                "has_queue": False,
                "message": "スキップ可能な進行中タスクキューがありません",
            }
        next_info = advance_next_discovery_task_handoff(
            bridge,
            source_tab_id=req_tab_id,
            prev_apply_message="ブラウザ復旧操作によりタスクをスキップしました",
            prev_test_failed=False,
            store_pending_external=bool(payload.get("store_pending_external")),
            prev_task_outcome="skipped",
        )
        if next_info.get("error"):
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "action": action,
                "message": f"次タスク引き継ぎに失敗しました: {next_info['error']}",
            }
        bridge.clear_recovery_stop(req_tab_id)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "set_tab_mode"):
            bridge._handoff_manager.set_tab_mode(req_tab_id, None)
    return int(HTTPStatus.OK), {
        "ok": True,
        "action": action,
        "tab_id": req_tab_id,
        "has_queue": True,
        "advanced": bool(next_info.get("advanced")),
        "all_tasks_completed": bool(next_info.get("all_tasks_completed")),
        "handoff_id": next_info.get("handoff_id"),
        "new_chat_url": next_info.get("new_chat_url"),
        "task_index": next_info.get("task_index"),
        "total_tasks": next_info.get("total_tasks"),
        "target_file": next_info.get("target_file"),
        "recovery": bridge.get_recovery_status(tab_id=req_tab_id),
        "message": (
            f"タスク {next_info.get('task_index')}/{next_info.get('total_tasks')} へスキップ進行しました"
            if next_info.get("advanced")
            else "現在タスクをスキップし、全タスクが完了しました"
        ),
    }

def handle_recovery_clear(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """指定タブまたは全タブの停止状態をクリアする。"""
    if "tab_id" in payload:
        req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=False)
        if tab_err is not None or req_tab_id is None:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}
        cleared = bridge.clear_recovery_stop(req_tab_id)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        recovery = bridge.get_recovery_status(tab_id=req_tab_id)
    else:
        cleared = bridge.clear_recovery_stop(None)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries("")
            bound_id = bridge._binding_manager.get_info().get("tab_id")
            if isinstance(bound_id, str) and bound_id.strip():
                bridge._handoff_manager.reset_no_patch_retries(bound_id.strip())
        recovery = bridge.get_recovery_status()
    return int(HTTPStatus.OK), {
        "ok": True,
        "cleared": cleared,
        "recovery": recovery,
        "message": "停止状態をクリアしました",
    }
