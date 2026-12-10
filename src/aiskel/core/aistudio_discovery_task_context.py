"""Module: @role: Discovery分割タスクの進行適格判定・引き継ぎXML捕捉・タスク引き継ぎ生成補助を担当する。"""
import time
from typing import Any, Mapping, Optional, Tuple

from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_bridge_types import resolve_bridge_allow_reorganize
from .aistudio_handoff.task_queue import (
    DiscoveryTaskQueue,
    prepare_task_combined_text,
    save_pending_task_queue,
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
    payload: Optional[Mapping[str, object]] = None,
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
    source_site, source_url, resolved_new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload or {},
        tab_id=source_tab_id,
        fallback_new_chat_url=queue.new_chat_url,
        record_tab_site=False,
    )
    handoff = create_handoff_with_site(
        bridge._handoff_manager,
        source_tab_id=source_tab_id,
        new_chat_url=resolved_new_chat_url,
        response_text="",
        summary_text="",
        remaining_auto_tabs=max_tabs,
        handoff_kind=HandoffKind.DISCOVERY,
        target_file=display_target,
        raw_combined_text=combined_text,
        source_command_notice=notice,
        source_command_is_error=prev_test_failed,
        source_site=source_site,
        source_url=source_url,
    )
    return handoff, display_target, target_summary
