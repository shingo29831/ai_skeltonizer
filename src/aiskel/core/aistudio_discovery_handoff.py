"""Module: @role: 1度目探索応答(<dirs>/<task>)の検証・分割タスクキュー登録・次タスク引き継ぎを担当する。"""
import sys
import time
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from .aistudio_auto_version import is_auto_version_enabled, run_auto_version_on_completion
from .aistudio_bridge_state import sanitize_console_text, sync_latest_discovery_queue
from .aistudio_bridge_types import resolve_bridge_allow_reorganize
from .aistudio_discovery_stage import handle_discovery_handoff
from .aistudio_handoff.bridge_session import update_bridge_session_task_state
from .aistudio_handoff.task_queue import (
    DiscoveryTaskQueue,
    prepare_task_combined_text,
    save_pending_task_queue,
)
from .aistudio_handoff.task_queue_model import (
    COMPLETED_TASK_OUTCOMES,
    QUEUE_STATUS_ACTIVE,
    STOPPED_TASK_OUTCOMES,
)
from .aistudio_handoff.text import extract_task_handoff_xml
from .aistudio_handoff.types import HandoffKind

_NON_DISCOVERY_MODES = frozenset(
    {
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    }
)

def is_active_discovery_execution_tab(bridge: Any, tab_id: str) -> bool:
    """指定タブが現在実行中または直近実行のDiscoveryタスクタブと一致するか判定する。"""
    clean_tid = (tab_id or "").strip()
    if not clean_tid:
        return False
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    state_fn = getattr(handoff_mgr, "get_discovery_execution_state", None)
    if not callable(state_fn):
        return False
    state = state_fn()
    return isinstance(state, dict) and str(state.get("active_tab_id") or "").strip() == clean_tid

def should_advance_discovery_task_for_tab(
    bridge: Any,
    *,
    tab_id: str = "",
    tab_mode: Optional[str] = None,
    is_organize_mode: bool = False,
    allow_rename: Optional[bool] = None,
    config_infer_target: Optional[str] = None,
    organize_options: Optional[object] = None,
    is_first_stage_discovery: bool = False,
    force_reverify: bool = False,
    raw_mode: str = "",
    response_text: str = "",
) -> bool:
    """対象タブの完了・再検証応答でDiscovery分割タスクキューを次へ進めるべきか判定する。"""
    if (
        config_infer_target
        or is_organize_mode
        or allow_rename is not None
        or is_first_stage_discovery
    ):
        return False
    if tab_mode in _NON_DISCOVERY_MODES:
        return False
    if not tab_mode and organize_options is not None:
        return False
    if tab_mode == HandoffKind.DISCOVERY.value:
        return True
    if raw_mode in ("no_change", "skip"):
        return True
    if isinstance(response_text, str) and response_text.strip() and extract_task_handoff_xml(response_text):
        return True
    if is_active_discovery_execution_tab(bridge, tab_id):
        return True
    if force_reverify:
        # 通常の単発チャット再検証で過去の放置キューを誤進行させないよう自動生成タブまたは停止中キュー対象に限定
        clean_tid = (tab_id or "").strip()
        handoff_mgr = getattr(bridge, "_handoff_manager", None)
        is_auto_fn = getattr(handoff_mgr, "is_auto_generated_tab", None)
        if clean_tid and callable(is_auto_fn) and is_auto_fn(clean_tid) is True:
            return True
        state_fn = getattr(handoff_mgr, "get_discovery_execution_state", None)
        state = state_fn() if callable(state_fn) else {}
        active_tid = str(state.get("active_tab_id") or "").strip() if isinstance(state, dict) else ""
        if active_tid and clean_tid and active_tid != clean_tid:
            return False
        queue = sync_latest_discovery_queue(bridge)
        if queue is not None and (
            (callable(getattr(queue, "is_stopped", None)) and queue.is_stopped())
            or queue.current_index > 0
            or bool(getattr(queue, "task_outcomes", None))
            or (callable(getattr(queue, "has_next", None)) and queue.has_next())
            or (callable(getattr(queue, "has_resumable_tasks", None)) and queue.has_resumable_tasks())
        ):
            return True
    return False

def capture_task_handoff_xml_from_response(
    bridge: Any,
    *,
    tab_id: str,
    response_text: str,
) -> str:
    """AI応答に含まれる専用引き継ぎXMLを抽出し、タブ状態と分割タスクキューへ保存する。"""
    handoff_xml = extract_task_handoff_xml(response_text)
    if not handoff_xml:
        return ""
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(tab_id)
        if tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else None
    )
    if tab_mode not in (None, HandoffKind.DISCOVERY.value):
        return ""
    if hasattr(bridge._handoff_manager, "record_task_handoff_xml"):
        bridge._handoff_manager.record_task_handoff_xml(tab_id, handoff_xml)
    queue = sync_latest_discovery_queue(bridge)
    if queue is not None and 0 <= queue.current_index < queue.total_tasks:
        queue.handoff_contexts[queue.current_index] = handoff_xml
        queue.updated_at = time.time()
        save_pending_task_queue(bridge.project_root, queue, bridge.output_dir)
    return handoff_xml

def _create_task_handoff_record(
    bridge: Any,
    queue: DiscoveryTaskQueue,
    task_index_0: int,
    *,
    source_tab_id: str,
    prev_apply_message: str,
    prev_test_failed: bool,
    prev_task_outcome: str = "completed",
) -> Tuple[Any, str, str]:
    combined_text, target_summary, primary_cnt, dep_cnt = prepare_task_combined_text(
        bridge.project_root,
        bridge.output_dir,
        queue,
        task_index_0,
        allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    task_num = task_index_0 + 1
    total_tasks = queue.total_tasks
    max_tabs = bridge.get_patch_handoff_max_tabs()
    display_target = f"[{task_num}/{total_tasks}] {target_summary}"
    apply_note = prev_apply_message.strip() or "aiskel a でパッチを適用しました"
    if prev_task_outcome == "no_change":
        prefix_label = "前タスク変更なし完了"
    elif prev_task_outcome == "skipped":
        prefix_label = "前タスクスキップ"
    else:
        prefix_label = "前タスク適用完了"
    notice = (
        f"{prefix_label} ({apply_note}) -> タスク {task_num}/{total_tasks} を開始します "
        f"(対象 {primary_cnt} + 依存 {dep_cnt} ファイル)"
    )
    handoff = bridge._handoff_manager.create(
        source_tab_id=source_tab_id,
        new_chat_url=queue.new_chat_url,
        response_text="",
        summary_text="",
        remaining_auto_tabs=max_tabs,
        handoff_kind=HandoffKind.DISCOVERY,
        target_file=display_target,
        raw_combined_text=combined_text,
        source_command_notice=notice,
        source_command_is_error=prev_test_failed,
    )
    return handoff, display_target, target_summary

def advance_next_discovery_task_handoff(
    bridge: Any,
    *,
    source_tab_id: str = "",
    prev_apply_message: str = "",
    prev_test_failed: bool = False,
    store_pending_external: bool = False,
    prev_task_outcome: str = "completed",
    reuse_existing_handoff: bool = False,
) -> Dict[str, object]:
    """aiskel a成功後または変更なし完了後に次タスクが存在する場合は新タブ引き継ぎを作成し、全完了時はキューを解放する。"""
    queue = sync_latest_discovery_queue(bridge)
    if queue is None:
        return {"has_queue": False, "advanced": False, "all_tasks_completed": False}

    normalized_outcome = prev_task_outcome if prev_task_outcome in ("completed", "no_change", "skipped") else "completed"
    retry_already_advanced_current = False
    if reuse_existing_handoff:
        find_pending_fn = getattr(bridge._handoff_manager, "find_pending_discovery_handoff_by_source", None)
        existing_handoff = (
            find_pending_fn(source_tab_id)
            if (source_tab_id.strip() and callable(find_pending_fn))
            else None
        )
        if existing_handoff is not None:
            # 再検証時に既生成の未割当次タスク引き継ぎを再利用しキュー二重進行を防止
            prev_advanced_idx = queue.current_index - 1
            if 0 <= prev_advanced_idx < queue.total_tasks:
                queue.task_outcomes[prev_advanced_idx] = normalized_outcome
            queue.status = QUEUE_STATUS_ACTIVE
            queue.stop_reason = ""
            queue.updated_at = time.time()
            save_pending_task_queue(bridge.project_root, queue, bridge.output_dir)
            finish_exec_fn = getattr(bridge._handoff_manager, "finish_discovery_task_execution", None)
            if callable(finish_exec_fn):
                finish_exec_fn(tab_id=source_tab_id)
            task_num = queue.current_index + 1
            total_tasks = queue.total_tasks
            if store_pending_external:
                bridge._handoff_manager.set_pending_external_task_handoff(
                    {
                        "handoff_id": existing_handoff.handoff_id,
                        "new_chat_url": existing_handoff.new_chat_url,
                        "task_index": task_num,
                        "total_tasks": total_tasks,
                        "target_file": existing_handoff.target_file,
                    }
                )
            return {
                "has_queue": True,
                "advanced": True,
                "reused_handoff": True,
                "all_tasks_completed": False,
                "prev_task_outcome": normalized_outcome,
                "handoff_id": existing_handoff.handoff_id,
                "new_chat_url": existing_handoff.new_chat_url,
                "task_index": task_num,
                "total_tasks": total_tasks,
                "target_file": existing_handoff.target_file,
            }
        # 初回完了で既にcurrent_indexが次タスクへ進んだ後にTTL失効等で再検証された場合、タスク飛ばしを防ぐ
        if (
            0 < queue.current_index < queue.total_tasks
            and queue.task_outcomes.get(queue.current_index) is None
            and queue.task_outcomes.get(queue.current_index - 1) in COMPLETED_TASK_OUTCOMES
        ):
            retry_already_advanced_current = True

    if not retry_already_advanced_current and not queue.has_next():
        total = queue.total_tasks
        bridge._handoff_manager.clear_discovery_queue(
            project_root=bridge.project_root,
            output_dir=bridge.output_dir,
            session_dir=getattr(bridge, "session_dir", None),
        )
        timestamp = datetime.now().strftime("%H:%M:%S")
        done_verb = "の適用が完了しました" if normalized_outcome == "completed" else "の進行が完了しました"
        print(f"\n[{timestamp}] 🎉 分割タスク全 {total} 件{done_verb}！", flush=True)
        auto_version_info: Optional[Dict[str, object]] = None
        bridge_output_dir = getattr(bridge, "output_dir", None)
        if prev_test_failed:
            # テスト失敗時は未検証・破損コードの自動バージョン確定・プッシュを防止する
            if is_auto_version_enabled(bridge.project_root, bridge_output_dir):
                print(
                    f"[{timestamp}] ⚠ 検証テスト失敗のため自動バージョン更新・プッシュを見送りました",
                    file=sys.stderr,
                    flush=True,
                )
        else:
            auto_version_info = run_auto_version_on_completion(
                bridge.project_root,
                output_dir=bridge_output_dir,
                commit_summary=f"全タスク完了 ({total}件)",
                bridge=bridge,
                tab_id=source_tab_id,
            )
        completed_result: Dict[str, object] = {
            "has_queue": True,
            "advanced": False,
            "all_tasks_completed": True,
            "total_tasks": total,
            "prev_task_outcome": normalized_outcome,
        }
        if auto_version_info is not None:
            completed_result["auto_version"] = auto_version_info
        return completed_result

    prev_index_0 = queue.current_index
    completed_task_index_0 = (prev_index_0 - 1) if retry_already_advanced_current else prev_index_0
    next_index_0 = prev_index_0 if retry_already_advanced_current else (prev_index_0 + 1)
    prev_outcomes = dict(queue.task_outcomes)
    prev_contexts = dict(queue.handoff_contexts)
    prev_status = getattr(queue, "status", QUEUE_STATUS_ACTIVE)
    prev_stop_reason = getattr(queue, "stop_reason", "")
    if normalized_outcome == "skipped":
        # スキップ完了時は先行ターンで捕捉済みの引き継ぎXMLを次タスクへ引き渡さない
        queue.handoff_contexts.pop(completed_task_index_0, None)
    elif (
        completed_task_index_0 not in queue.handoff_contexts
        and hasattr(bridge._handoff_manager, "get_task_handoff_xml")
    ):
        mgr_xml = bridge._handoff_manager.get_task_handoff_xml(source_tab_id)
        if isinstance(mgr_xml, str) and mgr_xml.strip():
            queue.handoff_contexts[completed_task_index_0] = mgr_xml.strip()
    # 停止状態からの復帰完了時や再検証時の重複進行判定に備え完了タスク結果を確定記録する
    if (
        normalized_outcome != "completed"
        or queue.task_outcomes.get(completed_task_index_0) in STOPPED_TASK_OUTCOMES
        or completed_task_index_0 not in queue.task_outcomes
    ):
        queue.task_outcomes[completed_task_index_0] = normalized_outcome
    try:
        handoff, display_target, target_summary = _create_task_handoff_record(
            bridge,
            queue,
            next_index_0,
            source_tab_id=source_tab_id,
            prev_apply_message=prev_apply_message,
            prev_test_failed=prev_test_failed,
            prev_task_outcome=normalized_outcome,
        )
    except (OSError, ValueError, RuntimeError) as e:
        queue.task_outcomes = prev_outcomes
        queue.handoff_contexts = prev_contexts
        return {
            "has_queue": True,
            "advanced": False,
            "all_tasks_completed": False,
            "error": str(e),
        }

    prev_updated_at = queue.updated_at
    queue.current_index = next_index_0
    queue.status = QUEUE_STATUS_ACTIVE
    queue.stop_reason = ""
    queue.updated_at = time.time()
    try:
        save_pending_task_queue(bridge.project_root, queue, bridge.output_dir)
    except (OSError, ValueError, RuntimeError) as e:
        queue.current_index = prev_index_0
        queue.status = prev_status
        queue.stop_reason = prev_stop_reason
        queue.updated_at = prev_updated_at
        queue.task_outcomes = prev_outcomes
        queue.handoff_contexts = prev_contexts
        if hasattr(bridge._handoff_manager, "ack"):
            bridge._handoff_manager.ack(handoff_id=handoff.handoff_id)
        return {
            "has_queue": True,
            "advanced": False,
            "all_tasks_completed": False,
            "error": str(e),
        }
    update_bridge_session_task_state(
        bridge.project_root,
        queue_id=queue.queue_id,
        current_index=queue.current_index,
        total_tasks=queue.total_tasks,
        split_count=queue.split_count,
        session_dir=getattr(bridge, "session_dir", None),
    )
    finish_exec_fn = getattr(bridge._handoff_manager, "finish_discovery_task_execution", None)
    if callable(finish_exec_fn):
        finish_exec_fn(tab_id=source_tab_id)
    if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
        bridge._handoff_manager.clear_task_handoff_xml(source_tab_id)

    task_num = next_index_0 + 1
    total_tasks = queue.total_tasks
    if store_pending_external:
        bridge._handoff_manager.set_pending_external_task_handoff(
            {
                "handoff_id": handoff.handoff_id,
                "new_chat_url": handoff.new_chat_url,
                "task_index": task_num,
                "total_tasks": total_tasks,
                "target_file": display_target,
            }
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    step_label = (
        "変更なし完了"
        if normalized_outcome == "no_change"
        else ("スキップ" if normalized_outcome == "skipped" else "適用完了")
    )
    print(
        f"\n[{timestamp}] 🚀 タスク {task_num - 1}/{total_tasks} {step_label} -> "
        f"タスク {task_num}/{total_tasks} ({target_summary}) を新規タブへ引き継ぎます",
        flush=True,
    )
    return {
        "has_queue": True,
        "advanced": True,
        "all_tasks_completed": False,
        "prev_task_outcome": normalized_outcome,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "task_index": task_num,
        "total_tasks": total_tasks,
        "target_file": display_target,
    }

def handle_tasks_advance(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """外部CLIからのaiskel a成功通知を受理し、次タスクの新タブ引き継ぎを生成する。"""
    clean_tid, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None or clean_tid is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    raw_root = payload.get("project_root")
    if isinstance(raw_root, str) and raw_root.strip():
        try:
            if Path(raw_root.strip()).resolve() != bridge.project_root:
                return int(HTTPStatus.CONFLICT), {
                    "ok": False,
                    "message": "対象プロジェクトがブリッジと一致しません",
                }
        except (OSError, ValueError):
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "project_root が不正です"}

    is_terminal_fn = getattr(bridge, "is_terminal_apply_in_progress", None)
    if callable(is_terminal_fn) and is_terminal_fn():
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped_bridge_apply": True,
            "has_queue": True,
            "advanced": False,
            "all_tasks_completed": False,
        }

    raw_reason = str(payload.get("reason") or payload.get("outcome") or "completed").strip().lower()
    if raw_reason == "no_change":
        prev_outcome = "no_change"
        default_msg = "変更なし完了"
    elif raw_reason in ("skip", "skipped"):
        prev_outcome = "skipped"
        default_msg = "タスクをスキップしました"
    else:
        prev_outcome = "completed"
        default_msg = "aiskel a でパッチを適用しました"
    raw_prev_msg = payload.get("prev_apply_message")
    prev_msg = sanitize_console_text(raw_prev_msg, 200) if isinstance(raw_prev_msg, str) and raw_prev_msg.strip() else default_msg
    raw_store = payload.get("store_pending_external")
    store_pending_external = raw_store if isinstance(raw_store, bool) else True

    with bridge._exec_lock:
        binding_info = bridge._binding_manager.get_info()
        if not binding_info.get("bound"):
            queue = sync_latest_discovery_queue(bridge)
            return int(HTTPStatus.OK), {
                "ok": True,
                "has_queue": queue is not None,
                "advanced": False,
                "all_tasks_completed": False,
                "no_bound_tab": True,
            }
        if prev_outcome != "skipped":
            raw_handoff_source = payload.get("task_handoff_xml")
            if not isinstance(raw_handoff_source, str) or not raw_handoff_source.strip():
                raw_handoff_source = payload.get("response_text")
            if isinstance(raw_handoff_source, str) and raw_handoff_source.strip():
                capture_task_handoff_xml_from_response(
                    bridge,
                    tab_id=clean_tid,
                    response_text=raw_handoff_source,
                )
        res = advance_next_discovery_task_handoff(
            bridge,
            source_tab_id=clean_tid,
            prev_apply_message=prev_msg,
            prev_test_failed=False,
            store_pending_external=store_pending_external,
            prev_task_outcome=prev_outcome,
        )
        if not res.get("error") and (res.get("advanced") or res.get("all_tasks_completed")):
            target_clear_tid = clean_tid or str(binding_info.get("tab_id") or "").strip()
            clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
            if not callable(clear_stop_fn) and hasattr(bridge, "_binding_manager"):
                clear_stop_fn = getattr(bridge._binding_manager, "clear_recovery_stop", None)
            if callable(clear_stop_fn) and target_clear_tid:
                clear_stop_fn(target_clear_tid)
            if target_clear_tid and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(target_clear_tid)
            if clean_tid and prev_outcome != "completed" and hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(clean_tid, None)
    if res.get("error"):
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "message": f"次タスク引き継ぎの生成に失敗しました: {res['error']}",
        }
    resp_body: Dict[str, object] = {
        "ok": True,
        "has_queue": bool(res.get("has_queue")),
        "advanced": bool(res.get("advanced")),
        "all_tasks_completed": bool(res.get("all_tasks_completed")),
        "prev_task_outcome": res.get("prev_task_outcome"),
        "handoff_id": res.get("handoff_id"),
        "new_chat_url": res.get("new_chat_url"),
        "task_index": res.get("task_index"),
        "total_tasks": res.get("total_tasks"),
        "target_file": res.get("target_file"),
    }
    if "auto_version" in res:
        resp_body["auto_version"] = res["auto_version"]
    return int(HTTPStatus.OK), resp_body

def handle_tasks_consume_open(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """保留中の外部次タスク起動通知を1度だけ原子的に取得して返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    item: Optional[Dict[str, object]] = bridge._handoff_manager.consume_pending_external_task_handoff()
    if not item:
        return int(HTTPStatus.OK), {"ok": True, "found": False}

    hid = str(item.get("handoff_id") or "")
    has_active_fn = getattr(bridge._handoff_manager, "has_active_handoff", None)
    if callable(has_active_fn) and not has_active_fn(hid):
        # バックグラウンド遅延でTTL失効済みの場合はキューの現在タスクから引き継ぎを再生成する
        with bridge._exec_lock:
            queue = sync_latest_discovery_queue(bridge)
            if queue is None or not (0 <= queue.current_index < queue.total_tasks):
                return int(HTTPStatus.OK), {"ok": True, "found": False}
            try:
                handoff, display_target, _ = _create_task_handoff_record(
                    bridge,
                    queue,
                    queue.current_index,
                    source_tab_id="",
                    prev_apply_message="aiskel a でパッチを適用しました",
                    prev_test_failed=False,
                )
            except (OSError, ValueError, RuntimeError):
                return int(HTTPStatus.OK), {"ok": True, "found": False}
            item = {
                "handoff_id": handoff.handoff_id,
                "new_chat_url": handoff.new_chat_url,
                "task_index": queue.current_index + 1,
                "total_tasks": queue.total_tasks,
                "target_file": display_target,
            }

    return int(HTTPStatus.OK), {
        "ok": True,
        "found": True,
        "handoff_id": item.get("handoff_id"),
        "new_chat_url": item.get("new_chat_url"),
        "task_index": item.get("task_index"),
        "total_tasks": item.get("total_tasks"),
        "target_file": item.get("target_file"),
    }

def handle_tasks_clear(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """保持中の分割タスクキューを破棄する。"""
    _, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}
    with bridge._exec_lock:
        bridge._handoff_manager.clear_discovery_queue(
            project_root=bridge.project_root,
            output_dir=bridge.output_dir,
            session_dir=getattr(bridge, "session_dir", None),
        )
    return int(HTTPStatus.OK), {"ok": True, "cleared": True}
