"""Module: @role: Tier 2コマンド承認データモデル・承認待ちキューおよびセッション内許可リスト管理を提供する。"""
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from typing import Dict, List, Mapping, Optional, Tuple

from .aistudio_bridge_intent import copy_intent_summary_dict, sanitize_intent_summary
from .aistudio_bridge_trackers import sanitize_console_text

DEFAULT_APPROVAL_TTL_SEC = 600.0
MAX_PENDING_APPROVALS = 50
MAX_EXPLANATION_CHARS = 1000
MAX_SESSION_ALLOW_ENTRIES = 200

class CommandApprovalStatus(Enum):
    """Tier 2コマンド承認レコードの状態遷移を表す列挙型。"""

    PENDING = "pending"
    APPROVED_ONCE = "approved_once"
    APPROVED_SESSION = "approved_session"
    SKIPPED = "skipped"
    EXECUTED = "executed"
    FAILED = "failed"
    EXPIRED = "expired"

class CommandApprovalAction(Enum):
    """ユーザーによるTier 2コマンド承認アクションを表す列挙型。"""

    APPROVE_ONCE = "approve_once"
    APPROVE_SESSION = "approve_session"
    SKIP = "skip"

_ACTION_ALIASES: Dict[str, CommandApprovalAction] = {
    "approve_once": CommandApprovalAction.APPROVE_ONCE,
    "approve": CommandApprovalAction.APPROVE_ONCE,
    "once": CommandApprovalAction.APPROVE_ONCE,
    "allow_once": CommandApprovalAction.APPROVE_ONCE,
    "approve_session": CommandApprovalAction.APPROVE_SESSION,
    "session": CommandApprovalAction.APPROVE_SESSION,
    "allow_session": CommandApprovalAction.APPROVE_SESSION,
    "skip": CommandApprovalAction.SKIP,
    "reject": CommandApprovalAction.SKIP,
    "deny": CommandApprovalAction.SKIP,
    "cancel": CommandApprovalAction.SKIP,
}

def normalize_approval_action(raw_action: object) -> Optional[CommandApprovalAction]:
    """外部入力の承認アクション文字列を正規化する。"""
    if not isinstance(raw_action, str):
        return None
    key = raw_action.strip().lower()
    return _ACTION_ALIASES.get(key)

def normalize_shell_command_key(command: str) -> str:
    """セッション許可比較用にコマンド文字列の余分な空白を正規化する。"""
    return " ".join((command or "").strip().split())

@dataclass
class PendingCommandApproval:
    """ユーザー承認待ちのTier 2コマンド情報を保持する。"""

    approval_id: str
    command: str
    explanation: str
    tier: int
    tier_reason: str
    matched_rule: Optional[str]
    cwd: str
    timeout_sec: int
    tab_id: str
    status: str
    created_at: str
    created_at_ms: int
    updated_at: str
    expires_at_monotonic: float
    result: Optional[Dict[str, object]] = None
    intent_summary: Optional[Dict[str, object]] = None

    def to_dict(self) -> Dict[str, object]:
        data: Dict[str, object] = {
            "approval_id": self.approval_id,
            "command": self.command,
            "explanation": self.explanation,
            "tier": self.tier,
            "tier_reason": self.tier_reason,
            "matched_rule": self.matched_rule,
            "cwd": self.cwd,
            "timeout_sec": self.timeout_sec,
            "tab_id": self.tab_id,
            "status": self.status,
            "created_at": self.created_at,
            "created_at_ms": self.created_at_ms,
            "updated_at": self.updated_at,
        }
        if self.result is not None:
            data["result"] = dict(self.result)
        copied_intent = copy_intent_summary_dict(self.intent_summary)
        if copied_intent is not None:
            data["intent_summary"] = copied_intent
        return data

class CommandApprovalManager:
    """Tier 2コマンドの承認待ちキューとセッション内許可リストをスレッドセーフに管理する。"""

    def __init__(
        self,
        *,
        max_pending: int = MAX_PENDING_APPROVALS,
        ttl_sec: float = DEFAULT_APPROVAL_TTL_SEC,
    ) -> None:
        self._lock = threading.Lock()
        self._max_pending = max(1, int(max_pending))
        self._ttl_sec = max(10.0, float(ttl_sec))
        self._records: Dict[str, PendingCommandApproval] = {}
        self._session_allowed_commands: List[str] = []
        self._session_allowed_prefixes: List[str] = []

    def _prune_expired_locked(self, now_mono: float) -> None:
        for rec in self._records.values():
            if rec.status == CommandApprovalStatus.PENDING.value and now_mono >= rec.expires_at_monotonic:
                rec.status = CommandApprovalStatus.EXPIRED.value
                rec.updated_at = datetime.now().isoformat(timespec="seconds")
        # 履歴肥大化を防ぐため上限超過時は古い解決済みレコードから削除する
        if len(self._records) > self._max_pending * 2:
            resolved_ids = [
                aid
                for aid, rec in self._records.items()
                if rec.status != CommandApprovalStatus.PENDING.value
            ]
            for aid in resolved_ids[: max(0, len(self._records) - self._max_pending)]:
                self._records.pop(aid, None)

    def is_session_allowed(self, command: str) -> bool:
        """指定コマンドが現在のセッション内で許可済みか判定する。"""
        norm = normalize_shell_command_key(command)
        if not norm:
            return False
        with self._lock:
            if norm in self._session_allowed_commands:
                return True
            for prefix in self._session_allowed_prefixes:
                if norm == prefix or norm.startswith(prefix + " "):
                    return True
        return False

    def allow_for_session(
        self,
        command: str,
        *,
        prefix: Optional[str] = None,
    ) -> Dict[str, object]:
        """指定コマンドまたはコマンドプレフィックスをセッション内許可リストへ追加する。"""
        norm_cmd = normalize_shell_command_key(command)
        norm_prefix = normalize_shell_command_key(prefix) if isinstance(prefix, str) and prefix.strip() else ""
        with self._lock:
            if norm_prefix:
                if norm_prefix not in self._session_allowed_prefixes:
                    if len(self._session_allowed_prefixes) >= MAX_SESSION_ALLOW_ENTRIES:
                        self._session_allowed_prefixes.pop(0)
                    self._session_allowed_prefixes.append(norm_prefix)
            elif norm_cmd:
                if norm_cmd not in self._session_allowed_commands:
                    if len(self._session_allowed_commands) >= MAX_SESSION_ALLOW_ENTRIES:
                        self._session_allowed_commands.pop(0)
                    self._session_allowed_commands.append(norm_cmd)
            return {
                "session_allowed_commands": list(self._session_allowed_commands),
                "session_allowed_prefixes": list(self._session_allowed_prefixes),
            }

    def clear_session_allows(self) -> int:
        """セッション内許可リストをすべてクリアし、削除件数を返す。"""
        with self._lock:
            count = len(self._session_allowed_commands) + len(self._session_allowed_prefixes)
            self._session_allowed_commands.clear()
            self._session_allowed_prefixes.clear()
            return count

    def create_pending(
        self,
        command: str,
        *,
        explanation: str = "",
        tier: int = 2,
        tier_reason: str = "",
        matched_rule: Optional[str] = None,
        cwd: str = "",
        timeout_sec: int = 60,
        tab_id: str = "",
        intent_summary: Optional[Mapping[str, object]] = None,
    ) -> PendingCommandApproval:
        """承認待ちレコードを新規登録して返す。"""
        now_mono = time.monotonic()
        now_dt = datetime.now()
        now_iso = now_dt.isoformat(timespec="seconds")
        now_ms = int(now_dt.timestamp() * 1000)
        clean_explanation = sanitize_console_text(explanation, MAX_EXPLANATION_CHARS)
        clean_reason = sanitize_console_text(tier_reason, MAX_EXPLANATION_CHARS)
        clean_tab_id = (tab_id or "").strip()
        safe_intent = (
            sanitize_intent_summary(
                intent_summary,
                fallback_explanation=clean_explanation,
                default_status_label="コマンド承認待ち",
                tab_id=clean_tab_id,
                source="approval",
                allow_reason_only=True,
            )
            if intent_summary is not None
            else None
        )
        approval_id = f"apr_{uuid.uuid4().hex[:12]}"
        record = PendingCommandApproval(
            approval_id=approval_id,
            command=command,
            explanation=clean_explanation,
            tier=int(tier),
            tier_reason=clean_reason,
            matched_rule=matched_rule,
            cwd=cwd,
            timeout_sec=int(timeout_sec),
            tab_id=clean_tab_id,
            status=CommandApprovalStatus.PENDING.value,
            created_at=now_iso,
            created_at_ms=now_ms,
            updated_at=now_iso,
            expires_at_monotonic=now_mono + self._ttl_sec,
            intent_summary=safe_intent,
        )
        with self._lock:
            self._prune_expired_locked(now_mono)
            pending_ids = [
                aid
                for aid, rec in self._records.items()
                if rec.status == CommandApprovalStatus.PENDING.value
            ]
            while len(pending_ids) >= self._max_pending:
                oldest_id = pending_ids.pop(0)
                self._records.pop(oldest_id, None)
            self._records[approval_id] = record
        return record

    def get_record(self, approval_id: str) -> Optional[PendingCommandApproval]:
        """指定IDの承認レコードを取得する。"""
        aid = (approval_id or "").strip()
        if not aid:
            return None
        with self._lock:
            self._prune_expired_locked(time.monotonic())
            return self._records.get(aid)

    def resolve_pending(
        self,
        approval_id: str,
        raw_action: object,
        *,
        session_prefix: Optional[str] = None,
        tab_id: Optional[str] = None,
    ) -> Tuple[Optional[PendingCommandApproval], Optional[CommandApprovalAction], Optional[str]]:
        """承認待ちレコードを承認またはスキップへ状態遷移させる（二重実行を防止）。"""
        action = normalize_approval_action(raw_action)
        if action is None:
            return (
                None,
                None,
                "action は approve_once / approve_session / skip のいずれかを指定してください",
            )
        aid = (approval_id or "").strip()
        if not aid:
            return None, action, "approval_id を指定してください"
        req_tab = (tab_id or "").strip()

        now_mono = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now_mono)
            rec = self._records.get(aid)
            if rec is None:
                return None, action, f"指定された承認IDが見つかりません: {aid}"
            if rec.tab_id and req_tab and rec.tab_id != req_tab:
                return rec, action, "この承認リクエストは別タブに紐づいています"
            if rec.status == CommandApprovalStatus.EXPIRED.value:
                return rec, action, "このコマンドの承認待ちは有効期限切れです"
            if rec.status != CommandApprovalStatus.PENDING.value:
                return rec, action, f"このコマンドは既に処理済みです (status={rec.status})"

            norm_cmd = normalize_shell_command_key(rec.command)
            norm_prefix = (
                normalize_shell_command_key(session_prefix)
                if isinstance(session_prefix, str) and session_prefix.strip()
                else ""
            )
            # 対象コマンドと無関係なプレフィックス許可による権限昇格を防止
            if action == CommandApprovalAction.APPROVE_SESSION and norm_prefix:
                if not (norm_cmd == norm_prefix or norm_cmd.startswith(norm_prefix + " ")):
                    return None, action, "session_prefix は承認対象コマンドの先頭と一致する必要があります"

            rec.updated_at = datetime.now().isoformat(timespec="seconds")
            if action == CommandApprovalAction.APPROVE_ONCE:
                rec.status = CommandApprovalStatus.APPROVED_ONCE.value
            elif action == CommandApprovalAction.APPROVE_SESSION:
                rec.status = CommandApprovalStatus.APPROVED_SESSION.value
                if norm_prefix:
                    if norm_prefix not in self._session_allowed_prefixes:
                        if len(self._session_allowed_prefixes) >= MAX_SESSION_ALLOW_ENTRIES:
                            self._session_allowed_prefixes.pop(0)
                        self._session_allowed_prefixes.append(norm_prefix)
                elif norm_cmd and norm_cmd not in self._session_allowed_commands:
                    if len(self._session_allowed_commands) >= MAX_SESSION_ALLOW_ENTRIES:
                        self._session_allowed_commands.pop(0)
                    self._session_allowed_commands.append(norm_cmd)
            else:
                rec.status = CommandApprovalStatus.SKIPPED.value
            return rec, action, None

    def update_intent_summary(
        self,
        approval_id: str,
        intent_summary: Optional[Mapping[str, object]],
    ) -> Optional[PendingCommandApproval]:
        """指定IDの承認レコードに紐づくintent_summaryをロック保護下で更新する。"""
        aid = (approval_id or "").strip()
        if not aid:
            return None
        copied = copy_intent_summary_dict(intent_summary)
        with self._lock:
            rec = self._records.get(aid)
            if rec is None:
                return None
            rec.intent_summary = copied
            rec.updated_at = datetime.now().isoformat(timespec="seconds")
            return rec

    def record_execution_result(
        self,
        approval_id: str,
        result: Mapping[str, object],
        *,
        ok: bool,
        intent_summary: Optional[Mapping[str, object]] = None,
    ) -> Optional[PendingCommandApproval]:
        """承認後コマンドの実行結果を記録し最終状態へ遷移させる。"""
        aid = (approval_id or "").strip()
        if not aid:
            return None
        copied_intent = copy_intent_summary_dict(intent_summary) if intent_summary is not None else None
        with self._lock:
            rec = self._records.get(aid)
            if rec is None:
                return None
            rec.status = (
                CommandApprovalStatus.EXECUTED.value
                if ok
                else CommandApprovalStatus.FAILED.value
            )
            rec.updated_at = datetime.now().isoformat(timespec="seconds")
            rec.result = dict(result)
            if copied_intent is not None:
                rec.intent_summary = copied_intent
            return rec

    def get_status(
        self,
        tab_id: Optional[str] = None,
        *,
        include_resolved: bool = False,
    ) -> Dict[str, object]:
        """現在の承認待ち一覧およびセッション許可一覧のサマリーを返す。"""
        target_tab = (tab_id or "").strip()
        with self._lock:
            self._prune_expired_locked(time.monotonic())
            pending_list: List[Dict[str, object]] = []
            resolved_list: List[Dict[str, object]] = []
            for rec in self._records.values():
                if target_tab and rec.tab_id and rec.tab_id != target_tab:
                    continue
                if rec.status == CommandApprovalStatus.PENDING.value:
                    pending_list.append(rec.to_dict())
                elif include_resolved:
                    resolved_list.append(rec.to_dict())
            data: Dict[str, object] = {
                "has_pending_approval": bool(pending_list),
                "pending_approval_count": len(pending_list),
                "pending_approvals": pending_list,
                "session_allowed_commands": list(self._session_allowed_commands),
                "session_allowed_prefixes": list(self._session_allowed_prefixes),
            }
            if include_resolved:
                data["resolved_approvals"] = resolved_list
            return data
