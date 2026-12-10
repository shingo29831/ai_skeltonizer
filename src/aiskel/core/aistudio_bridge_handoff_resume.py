"""Module: @role: Discoveryタスクキューの状態取得および継続再開ディスパッチを担当する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from .aistudio_auto_version import attach_auto_version_to_response, run_auto_version_on_completion
from .aistudio_bridge_handoff_apply import clear_recovery_stop_safe
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_handoff_interrupted import (
    discard_interrupted_task,
    get_interrupted_task_status,
    resume_interrupted_task,
)
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_bridge_types import resolve_bridge_allow_reorganize
from .aistudio_handoff import HandoffKind

__all__ = [
    "get_bridge_discovery_task_status",
    "resume_discovery_task_handoff",
    "get_interrupted_task_status",
    "resume_interrupted_task",
    "discard_interrupted_task",
]

def _resolve_auto_tab_limit(bridge: Any) -> Optional[int]:
    get_max_tabs_fn = getattr(bridge, "get_patch_handoff_max_tabs", None)
    if callable(get_max_tabs_fn):
        try:
            return max(0, int(get_max_tabs_fn()))
        except (TypeError, ValueError):
            return None
    raw_limit = getattr(bridge, "patch_handoff_max_tabs", None)
    if raw_limit is None:
        return None
    try:
        return max(0, int(raw_limit))
    except (TypeError, ValueError):
        return None

def get_bridge_discovery_task_status(bridge: Any) -> Dict[str, object]:
    """ブリッジが保持するDiscoveryタスクキューの実行・停止・再開可否状態を返す。"""
    handoff_manager = getattr(bridge, "_handoff_manager", None)
    if handoff_manager is None:
        return {
            "execution_active": False,
            "resume_in_progress": False,
            "has_active_handoff": False,
            "has_resumable_tasks": False,
            "can_resume": False,
            "can_force_resume": False,
            "total_tasks": 0,
        }
    sync_latest_discovery_queue(bridge)
    state_fn = getattr(handoff_manager, "get_discovery_execution_state", None)
    if callable(state_fn):
        state = state_fn()
        if isinstance(state, dict):
            return state
    return {
        "execution_active": False,
        "resume_in_progress": False,
        "has_active_handoff": False,
        "has_resumable_tasks": False,
        "can_resume": False,
        "can_force_resume": False,
        "total_tasks": 0,
    }

def resume_discovery_task_handoff(
    bridge: Any,
    payload: Optional[Dict[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """停止または完了状態にある残タスクキューの継続再開（次タスクまたは現在タスク再実行）をディスパッチする。"""
    req_payload = payload if isinstance(payload, dict) else {}
    binding_manager = getattr(bridge, "_binding_manager", None)
    if binding_manager is not None:
        tab_error = binding_manager.validate_execute_payload(req_payload)
        if tab_error is not None:
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "skipped": True,
                "resumed": False,
                "message": tab_error,
            }

    handoff_manager = getattr(bridge, "_handoff_manager", None)
    begin_resume_fn = getattr(handoff_manager, "begin_discovery_resume", None) if handoff_manager else None
    if not callable(begin_resume_fn):
        return int(HTTPStatus.NOT_IMPLEMENTED), {
            "ok": False,
            "resumed": False,
            "message": "タスク継続再開機能はこのブリッジ構成では利用できません",
        }

    raw_tab_id = req_payload.get("tab_id")
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
    force_resume = (req_payload.get("force") is True) or (req_payload.get("reverify") is True)
    clear_patch = req_payload.get("clear_patch") is True
    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    auto_tab_limit = _resolve_auto_tab_limit(bridge)

    # 完了済みキューをstoppedへ誤上書きせず停滞フラグ・未消費ハンドオフのみ原子解除するためforceを渡す
    resume_kwargs: Dict[str, object] = {
        "project_root": project_root,
        "output_dir": output_dir,
        "tab_id": req_tab_id,
        "allow_reorganize": resolve_bridge_allow_reorganize(bridge),
        "auto_tab_limit": auto_tab_limit,
        "clear_patch": clear_patch,
        "clear_when_done": True,
    }
    try:
        prep = begin_resume_fn(**resume_kwargs, force=force_resume)
    except TypeError:
        prep = begin_resume_fn(**resume_kwargs)

    if not prep.ok:
        err = str(prep.error or "resume_failed")
        if err == "no_pending_queue":
            return int(HTTPStatus.OK), {
                "ok": True,
                "has_queue": False,
                "resumed": False,
                "all_tasks_completed": False,
                "message": "再開可能な残タスクキューはありません",
            }
        if err in ("task_already_running", "resume_in_progress", "handoff_in_progress"):
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "has_queue": True,
                "resumed": False,
                "error": err,
                "message": "タスクが実行中または引き継ぎ処理中のため再開をスキップしました",
            }
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "has_queue": prep.queue is not None,
            "resumed": False,
            "error": err,
            "message": f"タスク継続の準備に失敗しました: {err}",
        }

    if prep.all_completed:
        clear_recovery_stop_safe(bridge, req_tab_id)
        resp_body: Dict[str, object] = {
            "ok": True,
            "has_queue": True,
            "resumed": False,
            "all_tasks_completed": True,
            "total_tasks": prep.total_tasks,
            "message": "すべての分割タスクは完了しています",
        }
        if project_root is not None:
            auto_ver = run_auto_version_on_completion(
                project_root,
                output_dir=output_dir,
                commit_summary="全分割タスク完了",
                bridge=bridge,
                tab_id=req_tab_id,
            )
            attach_auto_version_to_response(resp_body, auto_ver)
        return int(HTTPStatus.OK), resp_body

    queue_url = getattr(prep.queue, "new_chat_url", "") if prep.queue is not None else ""
    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        req_payload,
        tab_id=req_tab_id,
        fallback_new_chat_url=str(queue_url or ""),
        record_tab_site=True,
    )
    default_tabs = auto_tab_limit if auto_tab_limit is not None else 0
    if prep.resumed_same_task and req_tab_id and hasattr(handoff_manager, "get_remaining_auto_tabs"):
        # 同一タスク再開時は自動新タブ残数をリセットせず現在タブの残数を維持する
        remaining_tabs = handoff_manager.get_remaining_auto_tabs(req_tab_id, default_limit=default_tabs)
    else:
        remaining_tabs = default_tabs
    try:
        created = create_handoff_with_site(
            handoff_manager,
            source_tab_id=req_tab_id,
            new_chat_url=new_chat_url,
            response_text="",
            summary_text="",
            remaining_auto_tabs=remaining_tabs,
            handoff_kind=HandoffKind.DISCOVERY.value,
            target_file=prep.target_summary,
            raw_combined_text=prep.combined_text,
            source_site=source_site,
            source_url=source_url,
        )
    except Exception as exc:
        abort_fn = getattr(handoff_manager, "abort_discovery_resume", None)
        if callable(abort_fn):
            abort_fn(
                project_root=project_root,
                output_dir=output_dir,
                tab_id=req_tab_id,
                reason=f"handoff_create_failed: {exc}",
            )
        err_text = str(exc).strip() or type(exc).__name__
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "has_queue": True,
            "resumed": False,
            "error": err_text,
            "message": f"継続タスクの引き継ぎ作成に失敗しました: {err_text}",
        }

    complete_fn = getattr(handoff_manager, "complete_discovery_resume", None)
    if callable(complete_fn):
        complete_fn(
            tab_id=req_tab_id,
            queue_id=prep.queue.queue_id if prep.queue is not None else None,
            task_index=prep.task_index,
            mark_running=False,
        )
    clear_recovery_stop_safe(bridge, req_tab_id)
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ▶ 分割タスク ({prep.task_number}/{prep.total_tasks}) の継続実行を引き継ぎます: {prep.target_summary}",
        flush=True,
    )
    created_site, created_url = extract_handoff_site_fields(
        created,
        fallback_site=source_site,
        fallback_url=source_url,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "has_queue": True,
        "resumed": True,
        "next_task_handoff": True,
        "handoff_id": created.handoff_id,
        "new_chat_url": created.new_chat_url,
        "source_site": created_site,
        "source_url": created_url,
        "task_index": prep.task_number,
        "total_tasks": prep.total_tasks,
        "target_file": prep.target_summary,
        "resumed_same_task": prep.resumed_same_task,
        "advanced_to_next": prep.advanced_to_next,
        "message": f"タスク ({prep.task_number}/{prep.total_tasks}) の継続実行を開始します",
    }
