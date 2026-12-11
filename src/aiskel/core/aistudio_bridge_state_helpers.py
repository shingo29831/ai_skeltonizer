"""Module: @role: 分割Discoveryキュー同期・コマンド実行スコープおよびタブ紐づけトラッカー委譲ミックスインを提供する。"""
import contextlib
from datetime import datetime
from typing import TYPE_CHECKING, Any, Dict, Iterator, Mapping, Optional, Sequence

from .aistudio_bridge_paste import (
    DEFAULT_PASTE_SOURCE,
    claim_paste_for_binding,
    empty_paste_status,
    enqueue_paste_for_binding,
)
from .aistudio_bridge_trackers import TargetSelectionState, sanitize_console_text
from .aistudio_bridge_types import MAX_COMMAND_KIND_CHARS, BridgeStopReason
from .aistudio_handoff.task_queue import load_pending_task_queue

if TYPE_CHECKING:
    from .aistudio_bridge_approvals import CommandApprovalManager

def _is_disk_queue_newer(mem_queue: Any, disk_queue: Any) -> bool:
    """メモリ上のキューより永続化キューが新しいか判定する。"""
    if mem_queue is None:
        return True
    mem_updated = getattr(mem_queue, "updated_at", None)
    disk_updated = getattr(disk_queue, "updated_at", None)
    if (
        isinstance(mem_updated, bool)
        or isinstance(disk_updated, bool)
        or not isinstance(mem_updated, (int, float))
        or not isinstance(disk_updated, (int, float))
    ):
        return False
    mem_id = str(getattr(mem_queue, "queue_id", "") or "")
    disk_id = str(getattr(disk_queue, "queue_id", "") or "")
    if mem_id and disk_id and mem_id != disk_id:
        return disk_updated >= mem_updated
    if disk_updated > mem_updated:
        return True
    if disk_updated == mem_updated:
        mem_total = getattr(mem_queue, "total_tasks", None)
        disk_total = getattr(disk_queue, "total_tasks", None)
        mem_idx = getattr(mem_queue, "current_index", None)
        disk_idx = getattr(disk_queue, "current_index", None)
        mem_split = getattr(mem_queue, "split_count", 0)
        disk_split = getattr(disk_queue, "split_count", 0)
        if (
            isinstance(mem_total, int)
            and not isinstance(mem_total, bool)
            and isinstance(disk_total, int)
            and not isinstance(disk_total, bool)
            and disk_total > mem_total
        ):
            return True
        if (
            isinstance(mem_idx, int)
            and not isinstance(mem_idx, bool)
            and isinstance(disk_idx, int)
            and not isinstance(disk_idx, bool)
            and disk_idx > mem_idx
        ):
            return True
        if (
            isinstance(mem_split, int)
            and not isinstance(mem_split, bool)
            and isinstance(disk_split, int)
            and not isinstance(disk_split, bool)
            and disk_split > mem_split
        ):
            return True
    return False

def sync_latest_discovery_queue(bridge: Any) -> Optional[Any]:
    """メモリキャッシュと永続化タスクキューを比較し、最新状態へ同期して返す。"""
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    if handoff_mgr is None:
        return None
    mem_queue = handoff_mgr.get_discovery_queue()
    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    disk_queue = None
    if project_root is not None:
        try:
            disk_queue = load_pending_task_queue(project_root, output_dir)
        except (OSError, ValueError, RuntimeError):
            disk_queue = None
    # 動的分割等でディスク側が進んでいる場合も即座に追従させる
    if disk_queue is not None and _is_disk_queue_newer(mem_queue, disk_queue):
        handoff_mgr.set_discovery_queue(disk_queue)
        return disk_queue
    return mem_queue

@contextlib.contextmanager
def bridge_command_scope(
    bridge: Any,
    *,
    kind: str,
    command: str,
    tab_id: str = "",
) -> Iterator[Optional[str]]:
    """コマンド実行中状態をスコープ開始時に登録し、終了時に必ず解除するコンテキストマネージャ。"""
    begin_fn = getattr(bridge, "begin_command", None)
    end_fn = getattr(bridge, "end_command", None)
    if not callable(begin_fn) or not callable(end_fn):
        binding_manager = getattr(bridge, "_binding_manager", None)
        begin_fn = getattr(binding_manager, "begin_command", None)
        end_fn = getattr(binding_manager, "end_command", None)
    execution_id: Optional[str] = None
    if callable(begin_fn):
        execution_id = begin_fn(kind=kind, command=command, tab_id=tab_id)
    try:
        yield execution_id
    finally:
        if execution_id is not None and callable(end_fn):
            end_fn(execution_id)

class _TabBindingTrackersMixin:
    """TabBindingManagerの貼り付け・実行・復旧・インテント・選択候補トラッカー委譲メソッド群を提供する。"""

    def _resolve_bound_tab_id(self, tab_id: Optional[str]) -> Optional[str]:
        if tab_id is not None:
            return tab_id
        with self._lock:
            return self._binding.tab_id if self._binding is not None else None

    def get_approval_manager(self) -> "CommandApprovalManager":
        """Tier 2コマンド承認およびセッション許可マネージャを返す。"""
        return self._approval_manager

    def enqueue_paste(
        self,
        text: str,
        *,
        auto_run: bool = False,
        source: str = DEFAULT_PASTE_SOURCE,
    ) -> Dict[str, object]:
        """現在の紐づけタブ宛てに貼り付けリクエストを登録する（未紐づけ時は未配信を返す）。"""
        # タブ切替・解除時のキュークリアとの競合を防ぐため紐づけロック内で登録する
        with self._lock:
            return enqueue_paste_for_binding(
                self._paste_queue,
                self._binding,
                text,
                auto_run=auto_run,
                source=source,
            )

    def claim_paste(self, tab_id: str) -> Dict[str, object]:
        """指定タブが現在の紐づけタブと一致する場合に未消費貼り付けリクエストを1件取り出す。"""
        normalized_id = self._normalize_tab_id(tab_id)
        with self._lock:
            return claim_paste_for_binding(self._paste_queue, self._binding, normalized_id)

    def get_paste_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """指定タブまたは現在の紐づけタブの未消費貼り付け状態を返す。"""
        resolved_tab_id = self._resolve_bound_tab_id(tab_id)
        if not resolved_tab_id:
            return empty_paste_status()
        return self._paste_queue.get_status(tab_id=resolved_tab_id)

    def clear_pending_pastes(self, tab_id: Optional[str] = None) -> int:
        """未消費の貼り付けリクエストをクリアする。"""
        return self._paste_queue.clear(tab_id=tab_id)

    def begin_command(self, kind: str, command: str, tab_id: str = "") -> str:
        """実行中コマンドの開始を登録し、実行IDを返す。"""
        return self._execution_tracker.begin(kind=kind, command=command, tab_id=tab_id)

    def end_command(self, execution_id: str) -> bool:
        """指定された実行IDのコマンド実行中状態を解除する。"""
        return self._execution_tracker.end(execution_id)

    def get_execution_status(self) -> Dict[str, object]:
        """現在のコマンド実行中状態を返す。"""
        return self._execution_tracker.get_status()

    def record_recovery_stop(
        self,
        *,
        tab_id: str = "",
        reason: str = BridgeStopReason.MANUAL_STOP.value,
        message: str = "",
        detail: str = "",
        command: str = "",
        response_text: str = "",
        retry_prompt: str = "",
        suggested_actions: Optional[Sequence[str]] = None,
        tab_mode: str = "",
        turn_id: str = "",
        retry_count: int = 0,
        max_retries: int = 0,
        can_skip_task: bool = False,
        has_pending_patch: bool = False,
    ) -> Dict[str, object]:
        """指定タブの停止状態・停止理由および復旧候補を記録する。"""
        return self._recovery_tracker.record_stop(
            tab_id=tab_id,
            reason=reason,
            message=message,
            detail=detail,
            command=command,
            response_text=response_text,
            retry_prompt=retry_prompt,
            suggested_actions=suggested_actions,
            tab_mode=tab_mode,
            turn_id=turn_id,
            retry_count=retry_count,
            max_retries=max_retries,
            can_skip_task=can_skip_task,
            has_pending_patch=has_pending_patch,
        )

    def clear_recovery_stop(self, tab_id: Optional[str] = None) -> bool:
        """指定タブ（未指定時は全タブ）の停止状態を解除する。"""
        return self._recovery_tracker.clear_stop(tab_id=tab_id)

    def get_recovery_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """指定タブまたは現在の紐づけタブの復旧状態サマリーを返す。"""
        return self._recovery_tracker.get_status(tab_id=self._resolve_bound_tab_id(tab_id))

    def record_latest_intent(
        self,
        intent_summary: Optional[Mapping[str, object]] = None,
        *,
        tab_id: str = "",
        source: str = "",
        fallback_response_text: str = "",
        fallback_explanation: str = "",
        default_status_label: str = "",
        allow_reason_only: bool = False,
        refresh_timestamp: bool = False,
    ) -> Optional[Dict[str, object]]:
        """最新のAI実行内容（修正理由・対象ファイル一覧）を正規化して保持する。"""
        return self._intent_tracker.record(
            intent_summary,
            fallback_response_text=fallback_response_text,
            fallback_explanation=fallback_explanation,
            default_status_label=default_status_label,
            tab_id=tab_id,
            source=source,
            allow_reason_only=allow_reason_only,
            refresh_timestamp=refresh_timestamp,
        )

    def update_latest_intent_status(
        self,
        status_label: str,
        *,
        tab_id: Optional[str] = None,
    ) -> Optional[Dict[str, object]]:
        """保持中の最新AI実行内容のステータスラベルを更新する。"""
        return self._intent_tracker.update_status(status_label, tab_id=tab_id)

    def get_latest_intent(self, tab_id: Optional[str] = None) -> Optional[Dict[str, object]]:
        """指定タブまたは最新のAI実行内容辞書を返す（未保持時はNone）。"""
        return self._intent_tracker.get_latest(tab_id=self._resolve_bound_tab_id(tab_id))

    def clear_latest_intent(self, tab_id: Optional[str] = None) -> bool:
        """保持中のAI実行内容をクリアする。"""
        return self._intent_tracker.clear(tab_id=tab_id)

    def set_target_selection(
        self,
        mode: str,
        *,
        candidates: Optional[Sequence[str]] = None,
        selected_files: Optional[Sequence[str]] = None,
        selection_provided: bool = False,
    ) -> Dict[str, object]:
        """指定モードの候補一覧および選択対象ファイル状態を記録する。"""
        clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
        state = TargetSelectionState(
            mode=clean_mode,
            candidates=tuple(str(item) for item in (candidates or ())),
            selected_files=tuple(str(item) for item in (selected_files or ())),
            selection_provided=bool(selection_provided),
            updated_at=datetime.now().isoformat(timespec="seconds"),
        )
        with self._lock:
            self._target_selections[clean_mode] = state
        return state.to_dict()

    def get_target_selection(self, mode: str) -> Optional[Dict[str, object]]:
        """指定モードに保持されている選択対象ファイル状態を返す。"""
        clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
        with self._lock:
            state = self._target_selections.get(clean_mode)
        return state.to_dict() if state is not None else None

    def clear_target_selection(self, mode: Optional[str] = None) -> None:
        """指定モード（未指定時は全モード）の選択対象ファイル状態をクリアする。"""
        with self._lock:
            if mode is None:
                self._target_selections.clear()
            else:
                clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
                self._target_selections.pop(clean_mode, None)
