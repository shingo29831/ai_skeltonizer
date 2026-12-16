"""Module: @role: タスク完了時の解決内容抽出・キュー完了履歴記録および完了サマリー構築を担当する。"""
import time
from typing import Any, Dict, List, Mapping, Optional, Sequence, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize_phases import resolve_next_organize_phase
from .aistudio_auto_version import (
    has_remaining_auto_organize_targets,
    has_remaining_auto_split_targets,
)
from .aistudio_bridge_intent import (
    DEFAULT_INTENT_TITLE,
    extract_commit_message_from_patch_text,
    extract_reason_text_from_response_text,
    extract_target_files_from_patch_text,
    resolve_bridge_latest_intent,
)
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_handoff.task_queue_model import COMPLETED_TASK_OUTCOMES
from .aistudio_handoff.types import CompletedTaskSummary, HandoffKind

MAX_COMPLETION_RESOLUTION_CHARS = 400

def build_task_resolution_details(
    *,
    bridge: Any,
    req_tab_id: str,
    response_text: str = "",
    apply_message: str = "",
    default_title: str = "タスク完了",
    config_infer_target: Optional[str] = None,
    is_organize_mode: bool = False,
) -> Tuple[str, str, Tuple[str, ...]]:
    """応答テキスト・最新インテント・適用メッセージから完了サマリー用の(タイトル, 解決内容, 変更ファイル)を抽出する。"""
    latest_intent = resolve_bridge_latest_intent(bridge, tab_id=req_tab_id or None)
    patch_files = extract_target_files_from_patch_text(response_text) if response_text else []
    if not patch_files and isinstance(latest_intent, Mapping):
        raw_files = latest_intent.get("target_files")
        if isinstance(raw_files, (list, tuple)):
            patch_files = [str(f).strip() for f in raw_files if isinstance(f, str) and str(f).strip()]
    changed_files = tuple(dict.fromkeys(patch_files))

    commit_msg = extract_commit_message_from_patch_text(response_text) if response_text else ""
    if not commit_msg and isinstance(latest_intent, Mapping):
        commit_msg = str(latest_intent.get("commit_message") or "").strip()

    reason_text = extract_reason_text_from_response_text(response_text) if response_text else ""
    if not reason_text and isinstance(latest_intent, Mapping):
        reason_text = str(latest_intent.get("reason_text") or "").strip()

    resolution = reason_text or commit_msg or str(apply_message or "").strip()
    if len(resolution) > MAX_COMPLETION_RESOLUTION_CHARS:
        resolution = resolution[: MAX_COMPLETION_RESOLUTION_CHARS - 1].rstrip() + "…"

    intent_title = ""
    if isinstance(latest_intent, Mapping):
        raw_title = str(latest_intent.get("title") or "").strip()
        if raw_title and raw_title != DEFAULT_INTENT_TITLE:
            intent_title = raw_title
    if commit_msg:
        title = commit_msg
    elif config_infer_target:
        title = f"設定ファイル推論 ({config_infer_target})"
    elif is_organize_mode:
        title = "コード・階層整理"
    elif intent_title:
        title = intent_title
    else:
        title = default_title
    return title, resolution, changed_files

def _resolve_completion_record_index(queue: Any, *, force_reverify: bool) -> Optional[int]:
    if not force_reverify:
        return None
    cur_idx = getattr(queue, "current_index", 0)
    total = getattr(queue, "total_tasks", 0)
    outcomes = getattr(queue, "task_outcomes", None)
    # 再検証時に既に次タスクへ進行済みなら前タスクのインデックスへ記録し誤上書きを防ぐ
    if (
        isinstance(outcomes, Mapping)
        and 0 < cur_idx < total
        and outcomes.get(cur_idx) is None
        and outcomes.get(cur_idx - 1) in COMPLETED_TASK_OUTCOMES
    ):
        return cur_idx - 1
    return None

def record_queue_task_completion_before_advance(
    bridge: Any,
    *,
    outcome: str,
    resolution: str,
    changed_files: Sequence[str] = (),
    force_reverify: bool = False,
) -> List[Dict[str, object]]:
    """次タスク進行・キュー解放前に現在タスクの解決内容を記録し、最新の完了サマリー一覧を返す。"""
    queue = sync_latest_discovery_queue(bridge)
    if queue is None:
        return []
    record_fn = getattr(queue, "record_completed_task", None)
    if callable(record_fn):
        target_index = _resolve_completion_record_index(queue, force_reverify=force_reverify)
        record_fn(
            index=target_index,
            outcome=outcome,
            resolution=resolution,
            changed_files=changed_files,
        )
    summary_fn = getattr(queue, "get_completion_summary", None)
    if callable(summary_fn):
        raw_summary = summary_fn()
        if isinstance(raw_summary, list):
            return raw_summary
    return []

def build_single_task_completion_summary(
    *,
    title: str,
    outcome: str,
    resolution: str,
    changed_files: Sequence[str] = (),
) -> List[Dict[str, object]]:
    """単一タスク完了時の完了サマリー辞書リストを構築する。"""
    return [
        CompletedTaskSummary(
            task_index=0,
            task_number=1,
            title=title.strip() or "タスク完了",
            outcome=outcome,
            resolution=resolution.strip(),
            changed_files=tuple(changed_files),
            completed_at=time.time(),
        ).to_dict()
    ]

def is_single_task_completion_ready(
    bridge: Any,
    *,
    tab_mode: Optional[str],
    is_organize_mode: bool = False,
    organize_options: Optional[OrganizeOptions] = None,
    organize_phase: Optional[str] = None,
) -> bool:
    """キュー・次整理フェーズ・残分割/整理対象がいずれも無く単一タスク完了とみなせるか判定する。"""
    active_queue = sync_latest_discovery_queue(bridge)
    if active_queue is not None and getattr(active_queue, "total_tasks", 0) > 0:
        return False
    if organize_phase is not None and organize_options is not None:
        if resolve_next_organize_phase(organize_options, organize_phase) is not None:
            return False
    if tab_mode == HandoffKind.FILE_SPLIT.value and has_remaining_auto_split_targets(bridge):
        return False
    if (tab_mode == HandoffKind.DIR_ORGANIZE.value or is_organize_mode) and has_remaining_auto_organize_targets(bridge):
        return False
    return True
