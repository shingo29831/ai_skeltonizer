"""Module: @role: パッチ出力検知時の応答・要約バンドル統合および新規タブへの引き継ぎ状態管理を担当する。"""
import hashlib
import secrets
import threading
import time
from collections import OrderedDict
from dataclasses import replace
from typing import Any, Dict, Optional, Union

from ...prompt_constraints import OrganizeOptions, resolve_organize_options
from .discovery_state import _PatchHandoffDiscoveryMixin
from .tab_state import _PatchHandoffTabStateMixin
from .text import format_handoff_prompt_text
from .types import (
    HANDOFF_TTL_SEC,
    MAX_PENDING_HANDOFFS,
    MAX_TRACKED_AUTO_TABS,
    HandoffKind,
    HandoffSite,
    TabHandoffPayload,
)

__all__ = ["PatchHandoffManager"]

class PatchHandoffManager(_PatchHandoffTabStateMixin, _PatchHandoffDiscoveryMixin):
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
        self._tab_sites: "OrderedDict[str, str]" = OrderedDict()
        self._tab_source_urls: "OrderedDict[str, str]" = OrderedDict()
        self._discovery_queue: Optional[Any] = None
        self._pending_external_task_handoff: Optional[Dict[str, object]] = None
        self._discovery_execution_active: bool = False
        self._discovery_execution_tab_id: Optional[str] = None
        self._discovery_execution_queue_id: Optional[str] = None
        self._discovery_execution_task_index: Optional[int] = None
        self._discovery_resume_in_progress: bool = False
        self._last_detected_patch: Optional[str] = None
        self._tab_no_patch_retries: "OrderedDict[str, int]" = OrderedDict()
        self._applied_patches: "OrderedDict[str, float]" = OrderedDict()

    def has_active_handoff(self, handoff_id: str) -> bool:
        """指定引き継ぎIDがTTL内で未消費のまま保持されているか返す。"""
        clean_hid = (handoff_id or "").strip()
        if not clean_hid:
            return False
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            return clean_hid in self._entries

    @staticmethod
    def _build_applied_patch_key(tab_id: str, patch_text: str) -> str:
        clean_tid = (tab_id or "").strip()
        digest = hashlib.sha256(patch_text.strip().encode("utf-8", errors="replace")).hexdigest()
        return f"{clean_tid}::{digest}"

    def record_applied_patch(self, tab_id: str, patch_text: str) -> None:
        """終端適用が完了したパッチを記録し、再検証時の二重適用を防止する。"""
        if not patch_text or not patch_text.strip():
            return
        key = self._build_applied_patch_key(tab_id, patch_text)
        now = time.monotonic()
        with self._lock:
            self._applied_patches[key] = now
            self._applied_patches.move_to_end(key)
            while len(self._applied_patches) > MAX_TRACKED_AUTO_TABS:
                self._applied_patches.popitem(last=False)

    def was_patch_recently_applied(self, tab_id: str, patch_text: str) -> bool:
        """指定タブで対象パッチが既に終端適用済みか判定する。"""
        if not patch_text or not patch_text.strip():
            return False
        key = self._build_applied_patch_key(tab_id, patch_text)
        now = time.monotonic()
        ttl = max(self._ttl_sec * 5.0, 600.0)
        with self._lock:
            expired = [k for k, ts in self._applied_patches.items() if (now - ts) > ttl]
            for k in expired:
                self._applied_patches.pop(k, None)
            return key in self._applied_patches

    def find_pending_discovery_handoff_by_source(self, source_tab_id: str) -> Optional[TabHandoffPayload]:
        """同一元タブから生成済みで未割当のDISCOVERY引き継ぎを検索しTTL延長して返す。"""
        clean_source = (source_tab_id or "").strip()
        if not clean_source:
            return None
        now = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now)
            for hid, item in reversed(list(self._entries.items())):
                if (
                    item.handoff_kind == HandoffKind.DISCOVERY.value
                    and item.source_tab_id == clean_source
                    and not item.assigned_tab_id
                ):
                    refreshed = replace(item, created_at=now)
                    self._entries[hid] = refreshed
                    return refreshed
        return None

    def clear_pending_handoffs_by_source(
        self,
        source_tab_id: str,
        *,
        handoff_kind: Optional[str] = None,
    ) -> int:
        """同一元タブに紐づく未割当の引き継ぎレコードを掃除して削除件数を返す。"""
        clean_source = (source_tab_id or "").strip()
        if not clean_source:
            return 0
        removed = 0
        with self._lock:
            for hid in list(self._entries.keys()):
                item = self._entries[hid]
                if item.source_tab_id != clean_source or item.assigned_tab_id:
                    continue
                if handoff_kind is not None and item.handoff_kind != handoff_kind:
                    continue
                self._entries.pop(hid, None)
                self._entry_balances.pop(hid, None)
                removed += 1
        return removed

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
                self._entries[hid] = replace(item, remaining_auto_tabs=next_rem)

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
        source_site: Optional[Union[HandoffSite, str]] = None,
        source_url: Optional[str] = None,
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
        clean_source_tid = (source_tab_id or "").strip()
        with self._lock:
            resolved_site, effective_source_url, resolved_new_chat_url = self._resolve_tab_site_and_urls_locked(
                clean_source_tid,
                source_site=source_site,
                source_url=source_url,
                new_chat_url=new_chat_url,
            )
            item = TabHandoffPayload(
                handoff_id=handoff_id,
                source_tab_id=source_tab_id,
                new_chat_url=resolved_new_chat_url,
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
                source_site=resolved_site,
                source_url=effective_source_url,
            )
            self._prune_expired_locked(now)
            self._entries[handoff_id] = item
            self._entry_balances[handoff_id] = item.remaining_auto_tabs
            if clean_source_tid:
                self._set_tab_site_locked(
                    clean_source_tid,
                    resolved_site,
                    source_url=effective_source_url or None,
                )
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
        if clean_tid := (tab_id or "").strip():
            self._set_tab_site_locked(clean_tid, item.source_site)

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
            # 新規タブ起動遅延による貼付前失効を防ぐため割当時にTTLを延長
            updated = replace(existing, assigned_tab_id=clean_tid, created_at=now)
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
                # 貼付リトライ中のTTL失効を防ぐためclaim成功時に有効期限を延長
                next_tid = clean_tid if (not item.assigned_tab_id and clean_tid) else item.assigned_tab_id
                item = replace(item, assigned_tab_id=next_tid, created_at=now)
                self._entries[clean_hid] = item
                if clean_tid:
                    self._record_claimed_tab_metadata_locked(clean_tid, item)
                return item
            if clean_tid:
                for hid, item in reversed(list(self._entries.items())):
                    if item.assigned_tab_id == clean_tid:
                        refreshed = replace(item, created_at=now)
                        self._entries[hid] = refreshed
                        self._record_claimed_tab_metadata_locked(clean_tid, refreshed)
                        return refreshed
                # SPAのhash除去やリダイレクトでhandoff_idが欠落した場合、未割当の最新引き継ぎを回収する
                for hid, item in reversed(list(self._entries.items())):
                    if not item.assigned_tab_id and item.source_tab_id != clean_tid:
                        updated = replace(item, assigned_tab_id=clean_tid, created_at=now)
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
