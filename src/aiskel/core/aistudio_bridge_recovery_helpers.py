"""Module: @role: 停止状態タブ解決・キュー進捗抽出・復旧プロンプト生成およびタブ状態クリーンアップ補助を提供する。"""
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from .aistudio_bridge_prompts import (
    analyze_code_block_stop_response,
    build_continuation_prompt,
    build_execute_recovery_prompt,
    build_no_patch_recovery_prompt,
)
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_bridge_types import (
    BridgeRecoveryAction,
    BridgeStopReason,
)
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

def extract_queue_progress_fields(queue: Optional[Any]) -> Dict[str, object]:
    """分割タスクキューから現在タスク番号・総数・分割回数を安全に抽出する。"""
    if queue is None:
        return {"has_queue": False, "task_index": None, "total_tasks": None, "split_count": 0}
    total_tasks = int(getattr(queue, "total_tasks", 0) or 0)
    if total_tasks <= 0:
        return {"has_queue": False, "task_index": None, "total_tasks": None, "split_count": 0}
    raw_idx = int(getattr(queue, "current_index", 0) or 0)
    clamped_idx = max(0, min(raw_idx, total_tasks - 1))
    return {
        "has_queue": True,
        "task_index": clamped_idx + 1,
        "total_tasks": total_tasks,
        "split_count": int(getattr(queue, "split_count", 0) or 0),
    }

def clear_tab_task_context(bridge: Any, req_tab_id: str) -> None:
    """タスク完了・スキップ時にタブの停止状態・リトライ・モード・残留コンテキストを解除する。"""
    bridge.clear_recovery_stop(req_tab_id)
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    if handoff_mgr is None:
        return
    if hasattr(handoff_mgr, "reset_no_patch_retries"):
        handoff_mgr.reset_no_patch_retries(req_tab_id)
    if hasattr(handoff_mgr, "clear_tab_patch"):
        handoff_mgr.clear_tab_patch(req_tab_id)
    if hasattr(handoff_mgr, "clear_task_handoff_xml"):
        handoff_mgr.clear_task_handoff_xml(req_tab_id)
    # 空文字tab_id時は全タブ状態の誤クリアを防ぐためタブ別マップ設定はスキップする
    if req_tab_id:
        if hasattr(handoff_mgr, "set_tab_mode"):
            handoff_mgr.set_tab_mode(req_tab_id, None)
        if hasattr(handoff_mgr, "set_tab_organize_policy"):
            handoff_mgr.set_tab_organize_policy(req_tab_id, None)
        if hasattr(handoff_mgr, "set_tab_organize_options"):
            handoff_mgr.set_tab_organize_options(req_tab_id, None)
        if hasattr(handoff_mgr, "set_tab_config_infer_target"):
            handoff_mgr.set_tab_config_infer_target(req_tab_id, None)

def resolve_target_tab_id(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[Optional[str], Optional[Tuple[int, Dict[str, object]]]]:
    """リクエスト・紐づけ済みタブ・最新停止状態の順に対象tab_idを解決する。"""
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

def build_prompt_for_stop_state(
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
    """停止理由と最新タスクキュー進捗に応じた復旧プロンプトを構築する。"""
    extra = f"\n\n[ユーザー追加指示]\n{instruction.strip()}" if instruction.strip() else ""
    saved_prompt = str(stop_state.get("retry_prompt") or "").strip()
    saved_reason = str(stop_state.get("reason") or reason)
    if saved_prompt and not response_text.strip() and not command.strip() and reason == saved_reason:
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
    queue = sync_latest_discovery_queue(bridge)
    is_discovery_eligible = tab_mode not in _NON_DISCOVERY_TASK_MODES
    progress = extract_queue_progress_fields(queue)
    task_index = progress["task_index"] if (progress["has_queue"] and is_discovery_eligible) else None
    total_tasks = progress["total_tasks"] if (progress["has_queue"] and is_discovery_eligible) else None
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
        task_index=task_index if isinstance(task_index, int) else None,
        total_tasks=total_tasks if isinstance(total_tasks, int) else None,
        analysis=analysis,
    )
    return f"{base}{extra}" if extra else base
