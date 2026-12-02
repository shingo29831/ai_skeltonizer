"""Module: @role: パッチ出力検知時の応答・要約バンドル統合および新規タブへの引き継ぎ状態管理を担当する。"""
import secrets
import threading
import time
from collections import OrderedDict
from pathlib import Path
from typing import Any, Dict, Optional, Sequence, Union

from ...prompt_constraints import OrganizeOptions, resolve_organize_options
from .bridge_session import update_bridge_session_task_state
from .tab_state import _PatchHandoffTabStateMixin
from .task_queue import (
    DiscoveryTaskQueue,
    clear_pending_task_queue,
    insert_discovery_subtasks,
    load_pending_task_queue,
)
from .text import format_handoff_prompt_text
from .types import (
    DEFAULT_MAX_DYNAMIC_SPLITS,
    DEFAULT_MAX_QUEUE_TASKS,
    DEFAULT_MAX_SPLIT_DEPTH,
    HANDOFF_TTL_SEC,
    MAX_PENDING_HANDOFFS,
    MAX_TRACKED_AUTO_TABS,
    DiscoveryTask,
    DynamicSplitResult,
    HandoffKind,
    TabHandoffPayload,
)

__all__ = ["PatchHandoffManager"]

class PatchHandoffManager(_PatchHandoffTabStateMixin):
    """パッチ検知時の新規タブ引き継ぎペイロードをTTL付きでスレッドセーフに管理する。"""

    def __init__(self, ttl_sec: float = HANDOFF_TTL_SEC) -> None:
        self._ttl_sec = ttl_sec
        self._lock = threading.Lock()
        self._queue_io_lock = threading.Lock()
        self._entries: Dict[str, TabHandoffPayload] = {}
        self._auto_tab_remaining: "OrderedDict[str, int]" = OrderedDict()
        # 上限を下げた後に再度上げた際の使用済み回数超過を維持するため符号付き残高を保持
        self._auto_tab_balance: Dict[str, int] = {}
        self._entry_balances: Dict[str, int] = {}
        self._tab_patches: "OrderedDict[str, str]" = OrderedDict()
        self._tab_lineage: Dict[str, str] = {}
        self._tab_organize_policies: "OrderedDict[str, bool]" = OrderedDict()
        self._tab_organize_options: "OrderedDict[str, OrganizeOptions]" = OrderedDict()
        self._tab_config_infer_targets: "OrderedDict[str, str]" = OrderedDict()
        self._tab_modes: "OrderedDict[str, str]" = OrderedDict()
        self._tab_handoff_contexts: "OrderedDict[str, str]" = OrderedDict()
        self._discovery_queue: Optional[Any] = None
        self._pending_external_task_handoff: Optional[Dict[str, object]] = None
        self._last_detected_patch: Optional[str] = None
        self._tab_no_patch_retries: "OrderedDict[str, int]" = OrderedDict()

    def set_discovery_queue(self, queue: Optional[Any]) -> None:
        """現在アクティブな分割Discoveryタスクキューを保持する。"""
        with self._queue_io_lock:
            with self._lock:
                self._discovery_queue = queue

    def get_discovery_queue(self) -> Optional[Any]:
        """保持中の分割Discoveryタスクキューを返す。"""
        with self._lock:
            return self._discovery_queue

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

    def has_active_handoff(self, handoff_id: str) -> bool:
        """指定引き継ぎIDがTTL内で未消費のまま保持されているか返す。"""
        clean_hid = (handoff_id or "").strip()
        if not clean_hid:
            return False
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            return clean_hid in self._entries

    def _record_auto_tab_locked(self, tab_id: str, remaining: int, balance: Optional[int] = None) -> None:
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return
        clamped = max(0, int(remaining))
        self._auto_tab_remaining[clean_tid] = clamped
        self._auto_tab_balance[clean_tid] = int(balance) if balance is not None else clamped
        self._auto_tab_remaining.move_to_end(clean_tid)
        while len(self._auto_tab_remaining) > MAX_TRACKED_AUTO_TABS:
            evicted_tid, _ = self._auto_tab_remaining.popitem(last=False)
            self._auto_tab_balance.pop(evicted_tid, None)

    def get_remaining_auto_tabs(self, tab_id: str, default_limit: int) -> int:
        """対象タブの残り自動生成回数を返す（自動生成タブ以外は設定値を返す）。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if clean_tid and clean_tid in self._auto_tab_remaining:
                return self._auto_tab_remaining[clean_tid]
        return max(0, int(default_limit))

    def is_auto_generated_tab(self, tab_id: str) -> bool:
        """対象タブがパッチ引き継ぎにより自動生成されたタブか判定する。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return False
        with self._lock:
            return clean_tid in self._auto_tab_remaining

    def consume_auto_tab_if_tracked(self, tab_id: str, next_remaining: int) -> None:
        """自動生成タブとして追跡中の場合のみ残り自動生成回数を更新する。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return
        with self._lock:
            if clean_tid in self._auto_tab_remaining:
                self._record_auto_tab_locked(clean_tid, next_remaining)

    def adjust_auto_tab_limits(self, old_limit: int, new_limit: int) -> None:
        """上限設定変更の差分を追跡中タブおよび待機中引き継ぎの残り回数へ整合反映する。"""
        delta = int(new_limit) - int(old_limit)
        if delta == 0:
            return
        with self._lock:
            for tid in list(self._auto_tab_remaining.keys()):
                prev_balance = self._auto_tab_balance.get(tid, self._auto_tab_remaining[tid])
                next_balance = prev_balance + delta
                self._auto_tab_balance[tid] = next_balance
                self._auto_tab_remaining[tid] = max(0, next_balance)
            for hid, item in list(self._entries.items()):
                prev_entry_balance = self._entry_balances.get(hid, item.remaining_auto_tabs)
                next_entry_balance = prev_entry_balance + delta
                self._entry_balances[hid] = next_entry_balance
                next_rem = max(0, next_entry_balance)
                self._entries[hid] = TabHandoffPayload(
                    handoff_id=item.handoff_id,
                    source_tab_id=item.source_tab_id,
                    new_chat_url=item.new_chat_url,
                    response_text=item.response_text,
                    summary_text=item.summary_text,
                    combined_text=item.combined_text,
                    created_at=item.created_at,
                    assigned_tab_id=item.assigned_tab_id,
                    remaining_auto_tabs=next_rem,
                    handoff_kind=item.handoff_kind,
                    target_file=item.target_file,
                    source_command_notice=item.source_command_notice,
                    source_command_is_error=item.source_command_is_error,
                    allow_rename=item.allow_rename,
                    config_infer_target=item.config_infer_target,
                    organize_options=item.organize_options,
                )

    def _prune_expired_locked(self, now: float) -> None:
        expired = [
            hid for hid, item in self._entries.items()
            if (now - item.created_at) > self._ttl_sec
        ]
        for hid in expired:
            self._entries.pop(hid, None)
            self._entry_balances.pop(hid, None)
        while len(self._entries) > MAX_PENDING_HANDOFFS:
            oldest_id = next(iter(self._entries))
            self._entries.pop(oldest_id, None)
            self._entry_balances.pop(oldest_id, None)

    def create(
        self,
        source_tab_id: str,
        new_chat_url: str,
        response_text: str,
        summary_text: str,
        review_prompt: Optional[str] = None,
        remaining_auto_tabs: int = 0,
        handoff_kind: Union[HandoffKind, str] = HandoffKind.PATCH_REVIEW,
        target_file: str = "",
        raw_combined_text: Optional[str] = None,
        check_error: Optional[str] = None,
        source_command_notice: str = "",
        source_command_is_error: bool = False,
        allow_rename: Optional[bool] = None,
        config_infer_target: Optional[str] = None,
        organize_options: Optional[Union[OrganizeOptions, Dict[str, bool]]] = None,
    ) -> TabHandoffPayload:
        """新規引き継ぎレコードを生成して登録する。"""
        normalized_opts: Optional[Dict[str, bool]] = None
        if isinstance(organize_options, OrganizeOptions):
            normalized_opts = organize_options.to_dict()
        elif isinstance(organize_options, dict):
            raw_rename = organize_options.get("allow_rename")
            normalized_opts = resolve_organize_options(
                allow_split=organize_options.get("allow_split"),
                allow_rename=raw_rename if raw_rename is not None else allow_rename,
                allow_move=organize_options.get("allow_move"),
            ).to_dict()
        elif organize_options is not None:
            raise ValueError("organize_options を OrganizeOptions または dict 型で指定してください")
        now = time.monotonic()
        handoff_id = secrets.token_urlsafe(16)
        combined = (
            raw_combined_text
            if raw_combined_text is not None
            else format_handoff_prompt_text(
                response_text,
                summary_text,
                review_prompt=review_prompt,
                check_error=check_error,
            )
        )
        kind_val = (
            handoff_kind.value
            if isinstance(handoff_kind, HandoffKind)
            else (str(handoff_kind or "").strip() or HandoffKind.PATCH_REVIEW.value)
        )
        item = TabHandoffPayload(
            handoff_id=handoff_id,
            source_tab_id=source_tab_id,
            new_chat_url=new_chat_url,
            response_text=response_text,
            summary_text=summary_text,
            combined_text=combined,
            created_at=now,
            remaining_auto_tabs=max(0, int(remaining_auto_tabs)),
            handoff_kind=kind_val,
            target_file=target_file,
            source_command_notice=str(source_command_notice or ""),
            source_command_is_error=bool(source_command_is_error),
            allow_rename=allow_rename,
            config_infer_target=(config_infer_target.strip() if isinstance(config_infer_target, str) and config_infer_target.strip() else None),
            organize_options=normalized_opts,
        )
        with self._lock:
            self._prune_expired_locked(now)
            self._entries[handoff_id] = item
            self._entry_balances[handoff_id] = item.remaining_auto_tabs
        return item

    def _record_claimed_tab_metadata_locked(self, tab_id: str, item: TabHandoffPayload) -> None:
        self._record_auto_tab_locked(
            tab_id,
            item.remaining_auto_tabs,
            balance=self._entry_balances.get(item.handoff_id, item.remaining_auto_tabs),
        )
        if item.response_text.strip():
            self._record_tab_patch_locked(tab_id, item.response_text, overwrite=True)
        # 新規分割・階層整理・設定推論・探索遷移開始時は旧タスクのパッチ系譜を引き継がない
        if item.handoff_kind not in (
            HandoffKind.DISCOVERY.value,
            HandoffKind.FILE_SPLIT.value,
            HandoffKind.DIR_ORGANIZE.value,
            HandoffKind.CONFIG_INFER.value,
        ):
            self._record_lineage_locked(tab_id, item.source_tab_id)
        elif clean_tid := (tab_id or "").strip():
            self._tab_lineage.pop(clean_tid, None)
            self._tab_organize_policies.pop(clean_tid, None)
            self._tab_organize_options.pop(clean_tid, None)
            self._tab_config_infer_targets.pop(clean_tid, None)
        if clean_tid := (tab_id or "").strip():
            if item.handoff_kind in (
                HandoffKind.DISCOVERY.value,
                HandoffKind.FILE_SPLIT.value,
                HandoffKind.DIR_ORGANIZE.value,
                HandoffKind.CONFIG_INFER.value,
            ):
                self._set_tab_mode_locked(clean_tid, item.handoff_kind)
                self._tab_no_patch_retries.pop(clean_tid, None)
                # 新規タスクタブが過去タスクの旧パッチや旧引き継ぎXMLを保持しないよう初期化する
                if not item.response_text.strip():
                    self._tab_patches.pop(clean_tid, None)
                    self._tab_handoff_contexts.pop(clean_tid, None)
        if item.allow_rename is not None and (clean_tid := (tab_id or "").strip()):
            self._tab_organize_policies[clean_tid] = bool(item.allow_rename)
            self._tab_organize_policies.move_to_end(clean_tid)
            while len(self._tab_organize_policies) > MAX_TRACKED_AUTO_TABS:
                self._tab_organize_policies.popitem(last=False)
        if isinstance(item.organize_options, dict) and (clean_tid := (tab_id or "").strip()):
            self._tab_organize_options[clean_tid] = resolve_organize_options(
                allow_split=item.organize_options.get("allow_split"),
                allow_rename=item.organize_options.get("allow_rename"),
                allow_move=item.organize_options.get("allow_move"),
            )
            self._tab_organize_options.move_to_end(clean_tid)
            while len(self._tab_organize_options) > MAX_TRACKED_AUTO_TABS:
                self._tab_organize_options.popitem(last=False)
        if item.config_infer_target and (clean_tid := (tab_id or "").strip()):
            self._tab_config_infer_targets[clean_tid] = item.config_infer_target
            self._tab_config_infer_targets.move_to_end(clean_tid)
            while len(self._tab_config_infer_targets) > MAX_TRACKED_AUTO_TABS:
                self._tab_config_infer_targets.popitem(last=False)

    def assign_tab(self, handoff_id: str, tab_id: str) -> Optional[TabHandoffPayload]:
        """指定引き継ぎIDに新規生成タブのtab_idを関連付ける。"""
        clean_hid = (handoff_id or "").strip()
        clean_tid = (tab_id or "").strip()
        if not clean_hid or not clean_tid:
            return None
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            existing = self._entries.get(clean_hid)
            if existing is None:
                return None
            updated = TabHandoffPayload(
                handoff_id=existing.handoff_id,
                source_tab_id=existing.source_tab_id,
                new_chat_url=existing.new_chat_url,
                response_text=existing.response_text,
                summary_text=existing.summary_text,
                combined_text=existing.combined_text,
                created_at=existing.created_at,
                assigned_tab_id=clean_tid,
                remaining_auto_tabs=existing.remaining_auto_tabs,
                handoff_kind=existing.handoff_kind,
                target_file=existing.target_file,
                source_command_notice=existing.source_command_notice,
                source_command_is_error=existing.source_command_is_error,
                allow_rename=existing.allow_rename,
                config_infer_target=existing.config_infer_target,
                organize_options=existing.organize_options,
            )
            self._entries[clean_hid] = updated
            # unbind・リロード後も自動生成タブの残り回数を保持するため記録
            self._record_claimed_tab_metadata_locked(clean_tid, updated)
            return updated

    def claim(self, handoff_id: str = "", tab_id: str = "") -> Optional[TabHandoffPayload]:
        """handoff_idまたは割当済みtab_idに一致する未完了引き継ぎを返す(リダイレクト耐性のためackまで保持)。"""
        clean_hid = (handoff_id or "").strip()
        clean_tid = (tab_id or "").strip()
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            if clean_hid:
                item = self._entries.get(clean_hid)
                if item is None:
                    return None
                if item.assigned_tab_id and clean_tid and item.assigned_tab_id != clean_tid:
                    return None
                if not item.assigned_tab_id and clean_tid:
                    item = TabHandoffPayload(
                        handoff_id=item.handoff_id,
                        source_tab_id=item.source_tab_id,
                        new_chat_url=item.new_chat_url,
                        response_text=item.response_text,
                        summary_text=item.summary_text,
                        combined_text=item.combined_text,
                        created_at=item.created_at,
                        assigned_tab_id=clean_tid,
                        remaining_auto_tabs=item.remaining_auto_tabs,
                        handoff_kind=item.handoff_kind,
                        target_file=item.target_file,
                        source_command_notice=item.source_command_notice,
                        source_command_is_error=item.source_command_is_error,
                        allow_rename=item.allow_rename,
                        config_infer_target=item.config_infer_target,
                        organize_options=item.organize_options,
                    )
                    self._entries[clean_hid] = item
                if clean_tid:
                    self._record_claimed_tab_metadata_locked(clean_tid, item)
                return item
            if clean_tid:
                for item in reversed(list(self._entries.values())):
                    if item.assigned_tab_id == clean_tid:
                        self._record_claimed_tab_metadata_locked(clean_tid, item)
                        return item
                # SPAのhash除去やリダイレクトでhandoff_idが欠落した場合、未割当の最新引き継ぎを回収する
                for hid, item in reversed(list(self._entries.items())):
                    if not item.assigned_tab_id and item.source_tab_id != clean_tid:
                        updated = TabHandoffPayload(
                            handoff_id=item.handoff_id,
                            source_tab_id=item.source_tab_id,
                            new_chat_url=item.new_chat_url,
                            response_text=item.response_text,
                            summary_text=item.summary_text,
                            combined_text=item.combined_text,
                            created_at=item.created_at,
                            assigned_tab_id=clean_tid,
                            remaining_auto_tabs=item.remaining_auto_tabs,
                            handoff_kind=item.handoff_kind,
                            target_file=item.target_file,
                            source_command_notice=item.source_command_notice,
                            source_command_is_error=item.source_command_is_error,
                            allow_rename=item.allow_rename,
                            config_infer_target=item.config_infer_target,
                            organize_options=item.organize_options,
                        )
                        self._entries[hid] = updated
                        self._record_claimed_tab_metadata_locked(clean_tid, updated)
                        return updated
        return None

    def ack(self, handoff_id: str = "", tab_id: str = "") -> bool:
        """貼り付け完了済みの引き継ぎレコードを確定削除する。"""
        clean_hid = (handoff_id or "").strip()
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if clean_hid and clean_hid in self._entries:
                item = self._entries[clean_hid]
                if not item.assigned_tab_id or not clean_tid or item.assigned_tab_id == clean_tid:
                    self._entries.pop(clean_hid, None)
                    self._entry_balances.pop(clean_hid, None)
                    return True
                return False
            if clean_tid:
                removed = False
                for hid in list(self._entries.keys()):
                    if self._entries[hid].assigned_tab_id == clean_tid:
                        self._entries.pop(hid, None)
                        self._entry_balances.pop(hid, None)
                        removed = True
                return removed
        return False
