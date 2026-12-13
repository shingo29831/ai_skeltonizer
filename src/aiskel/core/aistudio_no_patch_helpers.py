"""Module: @role: パッチ未出力時のポリシー解決・復旧プロンプト構築・タブ状態クリーンアップ補助を提供する。"""
import re
from datetime import datetime
from http import HTTPStatus
from typing import Any, Callable, Dict, Mapping, Optional, Tuple

from .aistudio_auto_version import attach_auto_version_to_response
from .aistudio_bridge_handoff_site import resolve_bridge_handoff_target
from .aistudio_bridge_prompts import CodeBlockStopAnalysis, build_no_patch_recovery_prompt
from .aistudio_bridge_types import BridgeStopReason
from .aistudio_config_infer import resolve_target_config_file
from .aistudio_handoff.task_queue import DiscoveryTaskQueue
from .aistudio_handoff.types import HandoffKind

DEFAULT_NO_PATCH_MAX_RETRIES = 2
MAX_NO_PATCH_MAX_RETRIES = 5
VALID_NO_PATCH_MODES = frozenset({"auto", "no_change", "skip"})
NON_DISCOVERY_TASK_MODES = frozenset(
    {
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    }
)
_DISCOVERY_TASK_TAG_RE = re.compile(r"<task>\s*[\s\S]*?\s*</task>", re.IGNORECASE)

def _resolve_no_patch_organize_policy(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[bool, Optional[bool]]:
    raw_allow = payload.get("allow_rename")
    is_organize_mode = bool(payload.get("organize_mode"))
    if isinstance(raw_allow, bool):
        return True, raw_allow
    tracked = bridge._handoff_manager.get_tab_organize_policy(req_tab_id) if req_tab_id else None
    if tracked is not None:
        return True, tracked
    return is_organize_mode, None

def _is_organize_task_context(
    *,
    tab_mode: Optional[str],
    is_organize_mode: bool,
    tab_organize_opts: Optional[object],
    payload: Dict[str, object],
) -> bool:
    """自動整理モード（ディレクトリ整理・単一ファイル整理）の実行コンテキストか判定する。"""
    return bool(
        tab_mode == HandoffKind.DIR_ORGANIZE.value
        or is_organize_mode
        or tab_organize_opts is not None
        or isinstance(payload.get("organize_options"), dict)
    )

def _resolve_no_patch_config_target(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Optional[str]:
    if payload.get("config_infer_mode") is False:
        if req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        return None
    tracked = bridge._handoff_manager.get_tab_config_infer_target(req_tab_id) if req_tab_id else None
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

def _build_no_patch_retry_report(
    *,
    tab_mode: Optional[str],
    has_pending_patch: bool,
    has_code_blocks: bool,
    config_infer_target: Optional[str],
    queue: Optional[DiscoveryTaskQueue],
    has_apply_command_mention: bool = False,
    is_first_stage_discovery: bool = False,
    has_task_tags: bool = False,
    analysis: Optional[CodeBlockStopAnalysis] = None,
) -> str:
    task_index = (queue.current_index + 1) if queue is not None else None
    total_tasks = queue.total_tasks if queue is not None else None
    return build_no_patch_recovery_prompt(
        tab_mode=tab_mode,
        has_pending_patch=has_pending_patch,
        has_code_blocks=has_code_blocks,
        config_infer_target=config_infer_target,
        task_index=task_index,
        total_tasks=total_tasks,
        has_apply_command_mention=has_apply_command_mention,
        is_first_stage_discovery=is_first_stage_discovery,
        has_task_tags=has_task_tags,
        analysis=analysis,
    )

def _clear_recovery_stop_safe(bridge: Any, req_tab_id: str) -> None:
    clear_fn = getattr(bridge, "clear_recovery_stop", None)
    if callable(clear_fn):
        clear_fn(req_tab_id)
        return
    bm = getattr(bridge, "_binding_manager", None)
    bm_clear = getattr(bm, "clear_recovery_stop", None)
    if callable(bm_clear):
        bm_clear(req_tab_id)

def _record_recovery_stop_safe(bridge: Any, **kwargs: object) -> Optional[Dict[str, object]]:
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

def _clear_tab_task_state(bridge: Any, req_tab_id: str) -> None:
    if not req_tab_id:
        return
    if hasattr(bridge._handoff_manager, "set_tab_mode"):
        bridge._handoff_manager.set_tab_mode(req_tab_id, None)
    bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
    if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
        bridge._handoff_manager.set_tab_organize_options(req_tab_id, None)
    bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
    if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
        bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
    if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
        bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)

def _attach_next_task_fields(resp_body: Dict[str, object], next_info: Dict[str, object]) -> None:
    if next_info.get("advanced"):
        resp_body["handoff_id"] = next_info.get("handoff_id")
        resp_body["new_chat_url"] = next_info.get("new_chat_url")
        if next_info.get("source_site"):
            resp_body["source_site"] = next_info.get("source_site")
        if "source_url" in next_info:
            resp_body["source_url"] = next_info.get("source_url")
        resp_body["task_index"] = next_info.get("task_index")
        resp_body["total_tasks"] = next_info.get("total_tasks")
        resp_body["target_file"] = next_info.get("target_file")
    elif next_info.get("all_tasks_completed"):
        resp_body["total_tasks"] = next_info.get("total_tasks")
        attach_auto_version_to_response(resp_body, next_info.get("auto_version"))
    elif next_info.get("error"):
        resp_body["next_task_error"] = str(next_info["error"])

def _append_recent_key_once(bridge: Any, dedup_key: str) -> None:
    if dedup_key and dedup_key not in bridge._recent_keys:
        bridge._recent_keys.append(dedup_key)

def _handle_no_patch_completion_mode(
    bridge: Any,
    *,
    payload: Dict[str, object],
    req_tab_id: str,
    effective_mode: str,
    tab_mode: Optional[str],
    pending_patch: Optional[str],
    has_queue: bool,
    can_advance_discovery: bool,
    is_organize_mode: bool,
    tab_organize_opts: Optional[object],
    response_text: str,
    stop_signal_detected: bool,
    has_apply_command_mention: bool,
    store_pending_external: bool,
    turn_id: str,
    dedup_key: str,
    force_reverify: bool,
    advance_fn: Callable[..., Dict[str, object]],
    capture_fn: Callable[..., str],
) -> Tuple[int, Dict[str, object]]:
    """no_change / skip 完了時の次タスク遷移・自動整理継続・no_op応答を処理する。"""
    if effective_mode == "no_change" and pending_patch:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "保留中の適用対象パッチが存在するため、完了合図の適用には /api/handoff を使用してください",
        }

    if has_queue and can_advance_discovery:
        outcome_kind = "skipped" if effective_mode == "skip" else "no_change"
        if outcome_kind != "skipped" and response_text.strip():
            capture_fn(
                bridge,
                tab_id=req_tab_id,
                response_text=response_text,
            )
        resolve_bridge_handoff_target(
            bridge,
            payload,
            tab_id=req_tab_id,
            record_tab_site=True,
        )
        prev_msg = "タスクをスキップしました" if outcome_kind == "skipped" else "変更なし完了（パッチ出力なし）"
        adv_kwargs: Dict[str, Any] = {
            "source_tab_id": req_tab_id,
            "prev_apply_message": prev_msg,
            "prev_test_failed": False,
            "store_pending_external": store_pending_external,
            "prev_task_outcome": outcome_kind,
        }
        if force_reverify:
            adv_kwargs["reuse_existing_handoff"] = True
        try:
            next_info = advance_fn(bridge, **adv_kwargs, payload=payload)
        except TypeError:
            next_info = advance_fn(bridge, **adv_kwargs)
        has_error = bool(next_info.get("error"))
        if not has_error:
            _clear_tab_task_state(bridge, req_tab_id)
            _clear_recovery_stop_safe(bridge, req_tab_id)
            if effective_mode == "skip" and pending_patch:
                bridge._handoff_manager.consume_detected_patch(req_tab_id, pending_patch)
            _append_recent_key_once(bridge, dedup_key)
        else:
            _record_recovery_stop_safe(
                bridge,
                tab_id=req_tab_id,
                reason=BridgeStopReason.HANDOFF_ERROR.value,
                message=f"次タスク引き継ぎに失敗しました: {next_info.get('error', '')}",
                detail=str(next_info.get("error") or ""),
                response_text=response_text,
                tab_mode=tab_mode or "",
                turn_id=turn_id,
                can_skip_task=True,
                has_pending_patch=bool(pending_patch),
            )
        action = (
            "advanced"
            if next_info.get("advanced")
            else ("completed" if next_info.get("all_tasks_completed") else "error")
        )
        resp_body: Dict[str, object] = {
            "ok": True,
            "action": action,
            "should_retry": False,
            "exhausted": False,
            "has_queue": True,
            "no_change_completed": (not has_error) and (outcome_kind == "no_change"),
            "task_skipped": (not has_error) and (outcome_kind == "skipped"),
            "stop_signal_detected": stop_signal_detected,
            "next_task_handoff": bool(next_info.get("advanced")),
            "all_tasks_completed": bool(next_info.get("all_tasks_completed")),
            "message": (
                f"タスク {next_info.get('task_index')}/{next_info.get('total_tasks')} へ進行します"
                if next_info.get("advanced")
                else (
                    f"分割タスク全 {next_info.get('total_tasks')} 件が完了しました"
                    if next_info.get("all_tasks_completed")
                    else f"次タスク引き継ぎに失敗しました: {next_info.get('error', '')}"
                )
            ),
        }
        _attach_next_task_fields(resp_body, next_info)
        return int(HTTPStatus.OK), resp_body

    _clear_tab_task_state(bridge, req_tab_id)
    _clear_recovery_stop_safe(bridge, req_tab_id)
    if effective_mode == "skip" and pending_patch:
        bridge._handoff_manager.consume_detected_patch(req_tab_id, pending_patch)
    _append_recent_key_once(bridge, dedup_key)
    # 自動整理中の変更不要応答は全体停止ではなく1ファイル完了として次へ継続させる
    if _is_organize_task_context(
        tab_mode=tab_mode,
        is_organize_mode=is_organize_mode,
        tab_organize_opts=tab_organize_opts,
        payload=payload,
    ):
        from ..prompt_constraints import OrganizeOptions
        from .aistudio_auto_organize_phases import (
            extract_organize_phase_from_payload,
            record_split_analyzed_for_no_patch,
            resolve_next_organize_phase,
        )

        outcome_kind = "skipped" if effective_mode == "skip" else "no_change"
        resolved_opts = tab_organize_opts if isinstance(tab_organize_opts, OrganizeOptions) else None
        organize_phase = extract_organize_phase_from_payload(payload)
        split_analyzed_files = (
            record_split_analyzed_for_no_patch(
                bridge,
                payload=payload,
                tab_mode=tab_mode,
                organize_options=resolved_opts,
                organize_phase=organize_phase,
            )
            if outcome_kind == "no_change"
            else []
        )
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(
            f"\n[{timestamp}] ✅ 自動整理タスク1件を変更なし完了（{outcome_kind}）-> 次の対象へ継続可能",
            flush=True,
        )
        resp_body: Dict[str, object] = {
            "ok": True,
            "action": "organize_task_completed",
            "skipped": False,
            "should_retry": False,
            "exhausted": False,
            "has_queue": has_queue,
            "organize_mode": True,
            "continue_auto_organize": True,
            "no_change_completed": outcome_kind == "no_change",
            "task_skipped": outcome_kind == "skipped",
            "stop_signal_detected": stop_signal_detected,
            "has_apply_command_mention": has_apply_command_mention,
            "tab_mode": tab_mode or HandoffKind.DIR_ORGANIZE.value,
            "message": (
                "自動整理タスクをスキップしました（次の対象へ継続します）"
                if outcome_kind == "skipped"
                else "変更不要のため自動整理タスク1件を完了しました（次の対象へ継続します）"
            ),
        }
        if organize_phase is not None:
            resp_body["organize_phase"] = organize_phase
            if resolved_opts is not None:
                resp_body["next_organize_phase"] = resolve_next_organize_phase(
                    resolved_opts,
                    organize_phase,
                )
        if split_analyzed_files:
            resp_body["split_analyzed_files"] = split_analyzed_files
        return int(HTTPStatus.OK), resp_body
    return int(HTTPStatus.OK), {
        "ok": True,
        "action": "no_op",
        "skipped": True,
        "should_retry": False,
        "exhausted": False,
        "has_queue": has_queue,
        "stop_signal_detected": stop_signal_detected,
        "has_apply_command_mention": has_apply_command_mention,
        "message": "待機中の次タスクがないためスキップしました",
    }

def _handle_no_patch_exhausted(
    bridge: Any,
    *,
    req_tab_id: str,
    effective_tab_mode: Optional[str],
    pending_patch: Optional[str],
    queue: Optional[DiscoveryTaskQueue],
    has_queue: bool,
    has_next_task: bool,
    is_discovery_tab_eligible: bool,
    is_first_stage_discovery: bool,
    allow_advance_on_exhausted: bool,
    store_pending_external: bool,
    force_reverify: bool,
    has_code_blocks: bool,
    analysis: CodeBlockStopAnalysis,
    recovery_report: str,
    response_text: str,
    turn_id: str,
    retry_count: int,
    max_retries: int,
    dedup_key: str,
    advance_fn: Callable[..., Dict[str, object]],
    payload: Optional[Mapping[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """再試行上限到達時の次タスクスキップ進行または安全停止状態を記録して返す。"""
    if allow_advance_on_exhausted and has_queue and is_discovery_tab_eligible:
        if payload is not None:
            resolve_bridge_handoff_target(
                bridge,
                payload,
                tab_id=req_tab_id,
                record_tab_site=True,
            )
        adv_kwargs: Dict[str, Any] = {
            "source_tab_id": req_tab_id,
            "prev_apply_message": "コードブロック未出力スキップ（再試行上限到達）",
            "prev_test_failed": False,
            "store_pending_external": store_pending_external,
            "prev_task_outcome": "skipped",
        }
        if force_reverify:
            adv_kwargs["reuse_existing_handoff"] = True
        if payload is not None:
            try:
                next_info = advance_fn(bridge, **adv_kwargs, payload=payload)
            except TypeError:
                next_info = advance_fn(bridge, **adv_kwargs)
        else:
            next_info = advance_fn(bridge, **adv_kwargs)
        has_error = bool(next_info.get("error"))
        if not has_error:
            _clear_tab_task_state(bridge, req_tab_id)
            _clear_recovery_stop_safe(bridge, req_tab_id)
            if pending_patch:
                bridge._handoff_manager.consume_detected_patch(req_tab_id, pending_patch)
            _append_recent_key_once(bridge, dedup_key)
        else:
            _record_recovery_stop_safe(
                bridge,
                tab_id=req_tab_id,
                reason=BridgeStopReason.HANDOFF_ERROR.value,
                message=f"次タスク引き継ぎに失敗しました: {next_info.get('error', '')}",
                detail=str(next_info.get("error") or ""),
                response_text=response_text,
                retry_prompt=recovery_report,
                tab_mode=effective_tab_mode or "",
                turn_id=turn_id,
                retry_count=retry_count,
                max_retries=max_retries,
                can_skip_task=True,
                has_pending_patch=bool(pending_patch),
            )
        action = (
            "error"
            if has_error
            else ("completed" if next_info.get("all_tasks_completed") else "skipped_advance")
        )
        resp_body: Dict[str, object] = {
            "ok": True,
            "action": action,
            "should_retry": False,
            "exhausted": True,
            "retry_count": retry_count,
            "max_retries": max_retries,
            "has_queue": True,
            "task_skipped": not has_error,
            "next_task_handoff": bool(next_info.get("advanced")),
            "all_tasks_completed": bool(next_info.get("all_tasks_completed")),
            "message": (
                f"次タスク引き継ぎに失敗しました: {next_info.get('error', '')}"
                if has_error
                else "再試行上限に達したため次タスクへ進行しました"
            ),
        }
        _attach_next_task_fields(resp_body, next_info)
        return int(HTTPStatus.OK), resp_body

    _append_recent_key_once(bridge, dedup_key)
    timestamp = datetime.now().strftime("%H:%M:%S")
    if is_first_stage_discovery:
        stop_label = "1度目探索タスク(<task>/<dirs>)未出力"
        stop_reason = BridgeStopReason.NO_PATCH_EXHAUSTED.value
    elif analysis.is_truncated:
        stop_label = "出力途中停止"
        stop_reason = BridgeStopReason.RESPONSE_TRUNCATED.value
    elif has_code_blocks or analysis.has_incomplete_patch:
        stop_label = "コードブロック・パッチ形式不備"
        stop_reason = BridgeStopReason.CODE_BLOCK_INCOMPLETE.value
    else:
        stop_label = "コードブロック・パッチ未出力"
        stop_reason = BridgeStopReason.NO_PATCH_EXHAUSTED.value
    stop_message = f"{stop_label}が連続したため自動進行を停止しました（再試行上限 {max_retries} 回到達）"
    can_skip = has_queue and is_discovery_tab_eligible
    recovery_state = _record_recovery_stop_safe(
        bridge,
        tab_id=req_tab_id,
        reason=stop_reason,
        message=stop_message,
        detail=f"retry_count={retry_count}/{max_retries}",
        response_text=response_text,
        retry_prompt=recovery_report,
        tab_mode=effective_tab_mode or "",
        turn_id=turn_id,
        retry_count=retry_count,
        max_retries=max_retries,
        can_skip_task=can_skip,
        has_pending_patch=False if is_first_stage_discovery else bool(pending_patch),
    )
    print(
        f"\n[{timestamp}] ✖ {stop_label}が再試行上限 ({max_retries} 回) に達したため自動進行を停止しました",
        flush=True,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "action": "exhausted",
        "should_retry": False,
        "exhausted": True,
        "retry_count": retry_count,
        "max_retries": max_retries,
        "discovery_mode": is_first_stage_discovery,
        "has_code_blocks": has_code_blocks,
        "is_truncated": analysis.is_truncated,
        "has_incomplete_patch": analysis.has_incomplete_patch,
        "stop_reason": stop_reason,
        "has_queue": has_queue,
        "has_next_task": has_next_task,
        "can_skip_task": can_skip,
        "has_pending_patch": False if is_first_stage_discovery else bool(pending_patch),
        "tab_mode": effective_tab_mode or "",
        "task_index": (queue.current_index + 1) if (queue is not None and is_discovery_tab_eligible) else None,
        "total_tasks": queue.total_tasks if (queue is not None and is_discovery_tab_eligible) else None,
        "apply_error_report": "",
        "retry_prompt": recovery_report,
        "recovery": recovery_state,
        "message": stop_message,
    }
