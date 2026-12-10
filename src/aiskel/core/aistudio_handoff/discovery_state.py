"""Module: @role: 分割Discoveryタスクキューの進行・停止・完了・継続再開状態管理ミックスインを提供する。"""
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Optional, Sequence, Set

from .bridge_session import update_bridge_session_task_state
from .task_queue import (
    DiscoveryTaskQueue,
    TaskResumePreparation,
    clear_pending_task_queue,
    insert_discovery_subtasks,
    load_pending_task_queue,
    mark_current_task_completed,
    mark_task_queue_stopped,
    prepare_resume_task_queue,
)
from .task_queue_model import TASK_OUTCOME_COMPLETED, TASK_OUTCOME_SKIPPED, TASK_OUTCOME_STOPPED
from .types import (
    DEFAULT_MAX_DYNAMIC_SPLITS,
    DEFAULT_MAX_QUEUE_TASKS,
    DEFAULT_MAX_SPLIT_DEPTH,
    DiscoveryTask,
    DynamicSplitResult,
    HandoffKind,
    TabHandoffPayload,
)

class _PatchHandoffDiscoveryMixin:
    """PatchHandoffManagerのDiscoveryタスクキュー進行・停止・再開排他制御を提供する。"""

    _lock: threading.Lock
    _queue_io_lock: threading.Lock
    _entries: Dict[str, TabHandoffPayload]
    _entry_balances: Dict[str, int]
    _auto_tab_remaining: "OrderedDict[str, int]"
    _tab_patches: "OrderedDict[str, str]"
    _tab_lineage: Dict[str, str]
    _tab_handoff_contexts: "OrderedDict[str, str]"
    _tab_no_patch_retries: "OrderedDict[str, int]"
    _last_detected_patch: Optional[str]
    _discovery_queue: Optional[Any]
    _pending_external_task_handoff: Optional[Dict[str, object]]
    _discovery_execution_active: bool
    _discovery_execution_tab_id: Optional[str]
    _discovery_execution_queue_id: Optional[str]
    _discovery_execution_task_index: Optional[int]
    _discovery_resume_in_progress: bool

    def _record_auto_tab_locked(self, tab_id: str, remaining: int, balance: Optional[int] = None) -> None:
        raise NotImplementedError

    def _prune_expired_locked(self, now: float) -> None:
        raise NotImplementedError

    @staticmethod
    def _is_disk_queue_newer(mem: Any, disk_queue: DiscoveryTaskQueue) -> bool:
        if mem is None or not isinstance(mem, DiscoveryTaskQueue):
            return True
        mem_id = str(mem.queue_id or "")
        disk_id = str(disk_queue.queue_id or "")
        if mem_id and disk_id and mem_id != disk_id:
            return disk_queue.updated_at >= mem.updated_at
        if disk_queue.updated_at > mem.updated_at:
            return True
        if disk_queue.updated_at == mem.updated_at:
            return (
                disk_queue.total_tasks > mem.total_tasks
                or disk_queue.current_index > mem.current_index
                or disk_queue.split_count > mem.split_count
                or len(disk_queue.task_outcomes) > len(mem.task_outcomes)
            )
        return False

    def _sync_discovery_queue_locked(self, disk_queue: Optional[DiscoveryTaskQueue]) -> Optional[Any]:
        if disk_queue is not None and self._is_disk_queue_newer(self._discovery_queue, disk_queue):
            self._discovery_queue = disk_queue
        return self._discovery_queue

    def _clear_discovery_execution_locked(self) -> None:
        self._discovery_execution_active = False
        self._discovery_execution_tab_id = None
        self._discovery_execution_queue_id = None
        self._discovery_execution_task_index = None

    def _clear_pending_discovery_handoffs_locked(self) -> None:
        discovery_hids = [
            hid for hid, item in self._entries.items()
            if item.handoff_kind == HandoffKind.DISCOVERY.value
        ]
        for hid in discovery_hids:
            self._entries.pop(hid, None)
            self._entry_balances.pop(hid, None)

    def _clear_tab_patch_locked(self, clean_tid: str) -> None:
        removed_patches: Set[str] = set()
        if clean_tid:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                visited.add(cur)
                removed = self._tab_patches.pop(cur, None)
                if removed is not None:
                    removed_patches.add(removed)
                # popの戻り値で親タブを辿らないと系譜の2段目以降が未削除で残る
                cur = self._tab_lineage.pop(cur, "")
        else:
            removed_patches.update(self._tab_patches.values())
            self._tab_patches.clear()
        if self._last_detected_patch is not None and (
            not clean_tid or self._last_detected_patch in removed_patches
        ):
            self._last_detected_patch = None

    def _get_tab_handoff_xml_locked(self, clean_tid: str) -> Optional[str]:
        visited: Set[str] = set()
        cur = clean_tid
        while cur and cur not in visited:
            if cur in self._tab_handoff_contexts:
                return self._tab_handoff_contexts[cur]
            visited.add(cur)
            cur = self._tab_lineage.get(cur, "")
        if not clean_tid and "" in self._tab_handoff_contexts:
            return self._tab_handoff_contexts[""]
        return None

    def _reset_tab_state_locked(
        self,
        clean_tid: str,
        *,
        clear_patch: bool = False,
        clear_handoff_xml: bool = False,
        auto_tab_limit: Optional[int] = None,
    ) -> None:
        self._tab_no_patch_retries.pop(clean_tid, None)
        if not clean_tid:
            self._tab_no_patch_retries.pop("", None)
        self._pending_external_task_handoff = None
        if auto_tab_limit is not None and clean_tid:
            self._record_auto_tab_locked(clean_tid, max(0, int(auto_tab_limit)))
        if clear_handoff_xml:
            if clean_tid:
                visited: Set[str] = set()
                cur = clean_tid
                while cur and cur not in visited:
                    visited.add(cur)
                    self._tab_handoff_contexts.pop(cur, None)
                    cur = self._tab_lineage.get(cur, "")
            else:
                self._tab_handoff_contexts.clear()
        if clear_patch:
            self._clear_tab_patch_locked(clean_tid)

    def set_discovery_queue(self, queue: Optional[Any]) -> None:
        """現在アクティブな分割Discoveryタスクキューを保持する。"""
        with self._queue_io_lock:
            with self._lock:
                self._discovery_queue = queue
                if queue is None:
                    self._clear_discovery_execution_locked()
                    self._discovery_resume_in_progress = False

    def get_discovery_queue(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
    ) -> Optional[Any]:
        """保持中の分割Discoveryタスクキューを返す（project_root指定時は永続化ファイルも同期確認する）。"""
        if project_root is None:
            with self._lock:
                return self._discovery_queue
        with self._queue_io_lock:
            disk_queue = load_pending_task_queue(project_root, output_dir=output_dir)
            with self._lock:
                return self._sync_discovery_queue_locked(disk_queue)

    def has_active_discovery_handoff(self) -> bool:
        """TTL内の未完了DISCOVERY引き継ぎペイロードが存在するか返す。"""
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            return any(
                item.handoff_kind == HandoffKind.DISCOVERY.value
                for item in self._entries.values()
            )

    def is_discovery_task_running(self) -> bool:
        """Discoveryタスクの実行・再開・新規タブ引き継ぎ処理が現在進行中か返す。"""
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            has_handoff = any(
                item.handoff_kind == HandoffKind.DISCOVERY.value
                for item in self._entries.values()
            )
            return self._discovery_execution_active or self._discovery_resume_in_progress or has_handoff

    def get_discovery_execution_state(self) -> Dict[str, object]:
        """Discoveryタスクの実行・停止・再開可否状態のスナップショットを返す。"""
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            has_handoff = any(
                item.handoff_kind == HandoffKind.DISCOVERY.value
                for item in self._entries.values()
            )
            queue = self._discovery_queue
            is_queue = isinstance(queue, DiscoveryTaskQueue)
            in_flight = self._discovery_execution_active or self._discovery_resume_in_progress or has_handoff
            has_resumable = queue.has_resumable_tasks() if is_queue else False
            can_resume = bool(is_queue and not in_flight and has_resumable)
            can_force_resume = bool(is_queue and not self._discovery_resume_in_progress and has_resumable)
            return {
                "execution_active": self._discovery_execution_active,
                "resume_in_progress": self._discovery_resume_in_progress,
                "has_active_handoff": has_handoff,
                "active_tab_id": self._discovery_execution_tab_id,
                "queue_id": queue.queue_id if is_queue else self._discovery_execution_queue_id,
                "task_index": queue.current_index if is_queue else self._discovery_execution_task_index,
                "total_tasks": queue.total_tasks if is_queue else 0,
                "queue_status": queue.status if is_queue else None,
                "stop_reason": queue.stop_reason if is_queue else "",
                "has_resumable_tasks": has_resumable,
                "can_resume": can_resume,
                "can_force_resume": can_force_resume,
            }

    def begin_discovery_task_execution(
        self,
        *,
        tab_id: str = "",
        queue_id: Optional[str] = None,
        task_index: Optional[int] = None,
    ) -> bool:
        """Discoveryタスクの実行中フラグを原子的に取得する（既に実行中・再開中ならFalse）。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if self._discovery_execution_active or self._discovery_resume_in_progress:
                return False
            self._discovery_execution_active = True
            self._discovery_execution_tab_id = clean_tid or None
            self._discovery_execution_queue_id = queue_id
            self._discovery_execution_task_index = task_index
            return True

    def finish_discovery_task_execution(self, *, tab_id: str = "") -> None:
        """Discoveryタスクの実行中フラグを解放する。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if not clean_tid or not self._discovery_execution_tab_id or self._discovery_execution_tab_id == clean_tid:
                self._clear_discovery_execution_locked()

    def reset_tab_state_for_resume(
        self,
        tab_id: str = "",
        *,
        clear_patch: bool = False,
        clear_handoff_xml: bool = False,
        auto_tab_limit: Optional[int] = None,
    ) -> None:
        """停止・完了後の継続再開に向けてタブの残留カウンタ・引き継ぎ状態をリセットする。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            self._reset_tab_state_locked(
                clean_tid,
                clear_patch=clear_patch,
                clear_handoff_xml=clear_handoff_xml,
                auto_tab_limit=auto_tab_limit,
            )

    def mark_discovery_task_stopped(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
        tab_id: str = "",
        reason: str = "",
        task_outcome: Optional[str] = TASK_OUTCOME_STOPPED,
        clear_pending_handoffs: bool = True,
        persist: Optional[bool] = None,
    ) -> Optional[DiscoveryTaskQueue]:
        """実行中のDiscoveryタスクを停止状態へ遷移させ、再開可能な形でキューと排他状態を整理する。"""
        clean_tid = (tab_id or "").strip()
        with self._queue_io_lock:
            disk_queue = (
                load_pending_task_queue(project_root, output_dir=output_dir)
                if project_root is not None
                else None
            )
            with self._lock:
                self._clear_discovery_execution_locked()
                self._discovery_resume_in_progress = False
                self._reset_tab_state_locked(clean_tid)
                if clear_pending_handoffs:
                    self._clear_pending_discovery_handoffs_locked()
                queue = self._sync_discovery_queue_locked(disk_queue)

            if not isinstance(queue, DiscoveryTaskQueue):
                return None

            resolved_root = project_root if project_root is not None else (
                Path(queue.project_root) if queue.project_root.strip() else None
            )
            should_persist = persist if persist is not None else (project_root is not None)
            if should_persist and resolved_root is None:
                return None
            ok = mark_task_queue_stopped(
                resolved_root or Path("."),
                queue,
                reason=reason,
                task_outcome=task_outcome,
                output_dir=output_dir,
                session_dir=session_dir,
                persist=bool(should_persist and resolved_root is not None),
            )
            if not ok:
                return None
            with self._lock:
                self._discovery_queue = queue
            return queue

    def mark_discovery_task_completed(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
        tab_id: str = "",
        outcome: str = TASK_OUTCOME_COMPLETED,
        handoff_xml: Optional[str] = None,
        persist: Optional[bool] = None,
    ) -> Optional[DiscoveryTaskQueue]:
        """現在実行中のDiscoveryタスクを完了状態として記録し、実行中ガードを解放する。"""
        clean_tid = (tab_id or "").strip()
        with self._queue_io_lock:
            disk_queue = (
                load_pending_task_queue(project_root, output_dir=output_dir)
                if project_root is not None
                else None
            )
            with self._lock:
                self._clear_discovery_execution_locked()
                self._discovery_resume_in_progress = False
                self._tab_no_patch_retries.pop(clean_tid, None)
                if outcome == TASK_OUTCOME_SKIPPED:
                    effective_xml = None
                elif isinstance(handoff_xml, str) and handoff_xml.strip():
                    effective_xml = handoff_xml
                else:
                    effective_xml = self._get_tab_handoff_xml_locked(clean_tid)
                queue = self._sync_discovery_queue_locked(disk_queue)

            if not isinstance(queue, DiscoveryTaskQueue):
                return None

            resolved_root = project_root if project_root is not None else (
                Path(queue.project_root) if queue.project_root.strip() else None
            )
            should_persist = persist if persist is not None else (project_root is not None)
            if should_persist and resolved_root is None:
                return None
            ok = mark_current_task_completed(
                resolved_root or Path("."),
                queue,
                outcome=outcome,
                handoff_xml=effective_xml,
                output_dir=output_dir,
                session_dir=session_dir,
                persist=bool(should_persist and resolved_root is not None),
            )
            if not ok:
                return None
            with self._lock:
                self._discovery_queue = queue
            return queue

    def begin_discovery_resume(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
        tab_id: str = "",
        allow_reorganize: Optional[bool] = None,
        auto_tab_limit: Optional[int] = None,
        clear_patch: bool = False,
        clear_when_done: bool = True,
        persist: Optional[bool] = None,
        force: bool = False,
    ) -> TaskResumePreparation:
        """停止または現在タスク完了状態から残タスクの再開準備を排他的に開始する。"""
        clean_tid = (tab_id or "").strip()
        now = time.monotonic()
        with self._queue_io_lock:
            disk_queue = (
                load_pending_task_queue(project_root, output_dir=output_dir)
                if project_root is not None
                else None
            )
            with self._lock:
                self._prune_expired_locked(now)
                if self._discovery_resume_in_progress:
                    return TaskResumePreparation(ok=False, error="resume_in_progress")
                if force:
                    # 停滞した実行中フラグと未消費DISCOVERY引き継ぎを原子的に解除して強制再開する
                    self._clear_discovery_execution_locked()
                    self._clear_pending_discovery_handoffs_locked()
                else:
                    if self._discovery_execution_active:
                        return TaskResumePreparation(ok=False, error="task_already_running")
                    if any(item.handoff_kind == HandoffKind.DISCOVERY.value for item in self._entries.values()):
                        return TaskResumePreparation(ok=False, error="handoff_in_progress")
                queue = self._sync_discovery_queue_locked(disk_queue)
                if not isinstance(queue, DiscoveryTaskQueue):
                    return TaskResumePreparation(ok=False, error="no_pending_queue")
                self._discovery_resume_in_progress = True

            resolved_root = project_root if project_root is not None else (
                Path(queue.project_root) if queue.project_root.strip() else None
            )
            if resolved_root is None:
                with self._lock:
                    self._discovery_resume_in_progress = False
                return TaskResumePreparation(ok=False, queue=queue, error="missing_project_root")

            should_persist = persist if persist is not None else (project_root is not None)
            try:
                prep = prepare_resume_task_queue(
                    resolved_root,
                    queue=queue,
                    output_dir=output_dir,
                    session_dir=session_dir,
                    allow_reorganize=allow_reorganize,
                    persist=should_persist,
                    clear_when_done=clear_when_done,
                )
            except Exception as exc:
                with self._lock:
                    self._discovery_resume_in_progress = False
                return TaskResumePreparation(ok=False, queue=queue, error=f"resume_error: {exc}")

            with self._lock:
                if not prep.ok:
                    self._discovery_resume_in_progress = False
                    return prep
                if prep.all_completed:
                    self._discovery_resume_in_progress = False
                    if clear_when_done:
                        self._discovery_queue = None
                        self._clear_discovery_execution_locked()
                        self._pending_external_task_handoff = None
                        self._tab_no_patch_retries.clear()
                        self._tab_handoff_contexts.clear()
                    else:
                        self._discovery_queue = prep.queue
                    return prep
                self._discovery_queue = prep.queue
                # 同一タスク再開時は現在タブの自動新タブ残数をリセットしない
                reset_limit = auto_tab_limit if prep.advanced_to_next else None
                self._reset_tab_state_locked(
                    clean_tid,
                    clear_patch=clear_patch,
                    auto_tab_limit=reset_limit,
                )
            return prep

    def complete_discovery_resume(
        self,
        *,
        tab_id: str = "",
        queue_id: Optional[str] = None,
        task_index: Optional[int] = None,
        mark_running: bool = False,
    ) -> None:
        """再開トランザクションを完了し、必要に応じ実行中状態へ原子遷移させる。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            self._discovery_resume_in_progress = False
            if mark_running:
                self._discovery_execution_active = True
                self._discovery_execution_tab_id = clean_tid or None
                self._discovery_execution_queue_id = queue_id
                self._discovery_execution_task_index = task_index

    def abort_discovery_resume(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
        tab_id: str = "",
        reason: str = "resume_aborted",
        persist: Optional[bool] = None,
    ) -> Optional[DiscoveryTaskQueue]:
        """再開処理中の失敗時に排他状態を解放し、キューを安全な停止状態へ戻す。"""
        return self.mark_discovery_task_stopped(
            project_root=project_root,
            output_dir=output_dir,
            session_dir=session_dir,
            tab_id=tab_id,
            reason=reason,
            task_outcome=TASK_OUTCOME_STOPPED,
            clear_pending_handoffs=True,
            persist=persist,
        )

    def insert_discovery_subtasks(
        self,
        subtasks: Sequence[DiscoveryTask],
        *,
        max_split_depth: int = DEFAULT_MAX_SPLIT_DEPTH,
        max_dynamic_splits: int = DEFAULT_MAX_DYNAMIC_SPLITS,
        max_total_tasks: int = DEFAULT_MAX_QUEUE_TASKS,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
        persist: Optional[bool] = None,
    ) -> DynamicSplitResult:
        """現在タスクの直後（未処理キュー先頭）へサブタスク群を割り込み挿入し、必要に応じ永続化・セッション同期する。"""
        with self._queue_io_lock:
            with self._lock:
                queue = self._discovery_queue
            if queue is None and project_root is not None:
                loaded = load_pending_task_queue(project_root, output_dir=output_dir)
                if loaded is not None:
                    with self._lock:
                        if self._discovery_queue is None:
                            self._discovery_queue = loaded
                        queue = self._discovery_queue
            if queue is None:
                return DynamicSplitResult(accepted=False, reason="no_active_queue")
            if isinstance(queue, DiscoveryTaskQueue):
                return insert_discovery_subtasks(
                    queue,
                    subtasks,
                    project_root=project_root,
                    output_dir=output_dir,
                    session_dir=session_dir,
                    max_split_depth=max_split_depth,
                    max_dynamic_splits=max_dynamic_splits,
                    max_total_tasks=max_total_tasks,
                    persist=persist,
                )
            insert_fn = getattr(queue, "insert_subtasks_after_current", None)
            if not callable(insert_fn):
                return DynamicSplitResult(accepted=False, reason="unsupported_queue")
            return insert_fn(
                subtasks,
                max_split_depth=max_split_depth,
                max_dynamic_splits=max_dynamic_splits,
                max_total_tasks=max_total_tasks,
            )

    def clear_discovery_queue(
        self,
        *,
        project_root: Optional[Path] = None,
        output_dir: Optional[Path] = None,
        session_dir: Optional[Path] = None,
    ) -> None:
        """保持中の分割Discoveryタスクキューと保留外部引き継ぎをクリアする。"""
        # 動的挿入I/Oとの競合で削除済みファイルの再読込やセッション状態上書きを防ぐ
        with self._queue_io_lock:
            with self._lock:
                prev_queue = self._discovery_queue
                self._discovery_queue = None
                self._clear_discovery_execution_locked()
                self._discovery_resume_in_progress = False
                self._pending_external_task_handoff = None
                self._tab_no_patch_retries.clear()
                self._tab_handoff_contexts.clear()
            resolved_root = project_root
            if resolved_root is None and prev_queue is not None:
                raw_root = str(getattr(prev_queue, "project_root", "") or "").strip()
                if raw_root:
                    resolved_root = Path(raw_root)
            if resolved_root is not None:
                clear_pending_task_queue(resolved_root, output_dir=output_dir)
                update_bridge_session_task_state(
                    resolved_root,
                    clear_task_state=True,
                    session_dir=session_dir,
                )

    def set_pending_external_task_handoff(self, info: Optional[Dict[str, object]]) -> None:
        """外部CLIからの次タスク起動通知を保持する。"""
        with self._lock:
            self._pending_external_task_handoff = dict(info) if info is not None else None

    def get_pending_external_task_handoff(self) -> Optional[Dict[str, object]]:
        """保留中の外部次タスク起動通知のスナップショットを返す。"""
        with self._lock:
            return dict(self._pending_external_task_handoff) if self._pending_external_task_handoff is not None else None

    def consume_pending_external_task_handoff(self) -> Optional[Dict[str, object]]:
        """保留中の外部次タスク起動通知を原子的に取り出して解放する。"""
        with self._lock:
            current = self._pending_external_task_handoff
            self._pending_external_task_handoff = None
            return dict(current) if current is not None else None
