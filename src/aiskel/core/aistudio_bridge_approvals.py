"""Module: @role: Tier 2コマンドの承認待ちキュー・セッション内許可管理・承認APIハンドラおよびAI向け結果フィードバック整形を提供する。"""
import re
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import datetime
from enum import Enum
from http import HTTPStatus
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .aistudio_bridge_shell import (
    DEFAULT_SHELL_COMMAND_TIMEOUT_SEC,
    handle_run_shell_command,
)
from .aistudio_bridge_trackers import sanitize_console_text

DEFAULT_APPROVAL_TTL_SEC = 600.0
MAX_PENDING_APPROVALS = 50
MAX_EXPLANATION_CHARS = 1000
MAX_SESSION_ALLOW_ENTRIES = 200
_BACKTICK_RUN_RE = re.compile(r"`+")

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
    ) -> PendingCommandApproval:
        """承認待ちレコードを新規登録して返す。"""
        now_mono = time.monotonic()
        now_dt = datetime.now()
        now_iso = now_dt.isoformat(timespec="seconds")
        now_ms = int(now_dt.timestamp() * 1000)
        clean_explanation = sanitize_console_text(explanation, MAX_EXPLANATION_CHARS)
        clean_reason = sanitize_console_text(tier_reason, MAX_EXPLANATION_CHARS)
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
            tab_id=(tab_id or "").strip(),
            status=CommandApprovalStatus.PENDING.value,
            created_at=now_iso,
            created_at_ms=now_ms,
            updated_at=now_iso,
            expires_at_monotonic=now_mono + self._ttl_sec,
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

    def record_execution_result(
        self,
        approval_id: str,
        result: Mapping[str, object],
        *,
        ok: bool,
    ) -> Optional[PendingCommandApproval]:
        """承認後コマンドの実行結果を記録し最終状態へ遷移させる。"""
        aid = (approval_id or "").strip()
        if not aid:
            return None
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

def _choose_code_fence(text: str) -> str:
    """出力本文内のバッククォートと衝突しないフェンス記号を生成する。"""
    max_run = max((len(m.group(0)) for m in _BACKTICK_RUN_RE.finditer(text)), default=0)
    return "`" * max(3, max_run + 1)

def format_shell_result_for_ai(
    result: Mapping[str, object],
    *,
    skipped: bool = False,
    explanation: str = "",
) -> str:
    """コマンド実行結果（成功・失敗・スキップ・ブロック）をAI返却用フィードバックテキストへ整形する。"""
    command = str(result.get("command") or "").strip()
    clean_exp = sanitize_console_text(explanation, MAX_EXPLANATION_CHARS)
    lines: List[str] = ["[コマンド実行結果]"]
    if command:
        lines.append(f"コマンド: `{command}`")
    if clean_exp:
        lines.append(f"目的: {clean_exp}")

    if skipped:
        lines.append("ステータス: スキップ（ユーザーが実行をスキップしました）")
        lines.append("このコマンドは実行されていません。必要であれば代替案を提案するか、次の作業へ進んでください。")
        return "\n".join(lines)

    if result.get("blocked") is True:
        reason = str(result.get("tier_reason") or result.get("message") or "安全ポリシーによりブロック")
        lines.append(f"ステータス: ブロック (Tier 3) - {reason}")
        lines.append("安全な代替コマンドを検討してください。")
        return "\n".join(lines)

    ok = bool(result.get("ok"))
    timed_out = bool(result.get("timed_out"))
    exit_code = result.get("exit_code")
    if timed_out:
        lines.append("ステータス: タイムアウト")
    elif ok:
        lines.append(f"ステータス: 成功 (exit_code={exit_code})")
    else:
        lines.append(f"ステータス: 失敗 (exit_code={exit_code})")

    checkpoint = result.get("checkpoint")
    if isinstance(checkpoint, Mapping) and checkpoint.get("created") is True:
        restore_hint = checkpoint.get("restore_hint")
        if isinstance(restore_hint, str) and restore_hint.strip():
            lines.append(f"チェックポイント復元ヒント: `{restore_hint.strip()}`")

    output_body = str(
        result.get("compressed_output")
        if result.get("compressed_output") is not None
        else (result.get("output") or "")
    ).strip()
    if output_body:
        compressed_note = " (要約済み)" if result.get("output_compressed") is True else ""
        fence = _choose_code_fence(output_body)
        lines.append(f"出力{compressed_note}:")
        lines.append(f"{fence}text")
        lines.append(output_body)
        lines.append(fence)
    else:
        msg = str(result.get("message") or "").strip()
        if msg:
            lines.append(f"メッセージ: {msg}")
    return "\n".join(lines)

def _resolve_approval_manager(bridge: Any) -> CommandApprovalManager:
    """ブリッジまたはバインディングマネージャからCommandApprovalManagerを取得する。"""
    binding_mgr = getattr(bridge, "_binding_manager", None)
    getter = getattr(binding_mgr, "get_approval_manager", None)
    if callable(getter):
        mgr = getter()
        if isinstance(mgr, CommandApprovalManager):
            return mgr
    mgr = getattr(bridge, "_approval_manager", None)
    if isinstance(mgr, CommandApprovalManager):
        return mgr
    mgr = CommandApprovalManager()
    try:
        setattr(bridge, "_approval_manager", mgr)
    except Exception:
        pass
    return mgr

def _maybe_enqueue_ai_feedback(
    bridge: Any,
    payload: Dict[str, object],
    feedback_text: str,
) -> Dict[str, object]:
    """auto_feedback指定時のみ紐づけタブの貼り付けキューへAIフィードバックを登録する。"""
    if payload.get("auto_feedback") is not True or not feedback_text.strip():
        return {"feedback_enqueued": False}
    enqueue_fn = getattr(bridge, "enqueue_paste", None)
    if not callable(enqueue_fn):
        binding_mgr = getattr(bridge, "_binding_manager", None)
        enqueue_fn = getattr(binding_mgr, "enqueue_paste", None)
    if not callable(enqueue_fn):
        return {"feedback_enqueued": False}
    auto_run = payload.get("auto_run") is True
    res = enqueue_fn(feedback_text, auto_run=auto_run, source="shell_feedback")
    enqueued = bool(isinstance(res, dict) and res.get("ok") is True and res.get("enqueued") is True)
    return {"feedback_enqueued": enqueued, "feedback_paste": res if isinstance(res, dict) else None}

def handle_run_command_with_approval(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[int, Dict[str, object]]:
    """Tier判定・セッション許可・承認待ち登録・AI向けフィードバック整形を統合してコマンドを実行する。"""
    approval_mgr = _resolve_approval_manager(bridge)
    raw_command = payload.get("command")
    command = raw_command.strip() if isinstance(raw_command, str) else ""
    raw_explanation = payload.get("explanation")
    if not isinstance(raw_explanation, str) or not raw_explanation.strip():
        raw_explanation = payload.get("description")
    explanation = raw_explanation.strip() if isinstance(raw_explanation, str) else ""
    raw_tab_id = payload.get("tab_id")
    tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""

    session_allowed = bool(command and approval_mgr.is_session_allowed(command))
    approved_flag = payload.get("approved") is True
    session_approved_flag = (payload.get("session_approved") is True) or session_allowed

    status_code, body = handle_run_shell_command(
        bridge,
        payload,
        approved=approved_flag,
        session_approved=session_approved_flag,
    )
    enriched: Dict[str, object] = dict(body)
    if explanation:
        enriched["explanation"] = explanation

    if status_code == int(HTTPStatus.ACCEPTED) and body.get("requires_approval") is True:
        raw_timeout = payload.get("timeout_sec", DEFAULT_SHELL_COMMAND_TIMEOUT_SEC)
        timeout_sec = (
            int(raw_timeout)
            if isinstance(raw_timeout, int) and not isinstance(raw_timeout, bool)
            else DEFAULT_SHELL_COMMAND_TIMEOUT_SEC
        )
        pending = approval_mgr.create_pending(
            str(body.get("command") or command),
            explanation=explanation,
            tier=int(body.get("tier") or 2),
            tier_reason=str(body.get("tier_reason") or ""),
            matched_rule=str(body["matched_rule"]) if body.get("matched_rule") is not None else None,
            cwd=str(body.get("cwd") or ""),
            timeout_sec=timeout_sec,
            tab_id=tab_id,
        )
        enriched["approval_id"] = pending.approval_id
        enriched["approval_status"] = pending.status
        enriched["pending_approval"] = pending.to_dict()
        enriched["approval_actions"] = [
            CommandApprovalAction.APPROVE_ONCE.value,
            CommandApprovalAction.APPROVE_SESSION.value,
            CommandApprovalAction.SKIP.value,
        ]
        return status_code, enriched

    if status_code in (int(HTTPStatus.OK), int(HTTPStatus.FORBIDDEN)):
        ai_feedback = format_shell_result_for_ai(enriched, explanation=explanation)
        enriched["ai_feedback"] = ai_feedback
        enriched.update(_maybe_enqueue_ai_feedback(bridge, payload, ai_feedback))
    return status_code, enriched

def handle_command_approval_action(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[int, Dict[str, object]]:
    """承認待ちTier 2コマンドに対して1回許可・セッション内許可・スキップを実行し結果を返す。"""
    binding_mgr = getattr(bridge, "_binding_manager", None)
    validator = getattr(binding_mgr, "validate_execute_payload", None)
    if callable(validator):
        tab_error = validator(payload)
        if tab_error is not None:
            return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    approval_mgr = _resolve_approval_manager(bridge)
    raw_id = payload.get("approval_id")
    approval_id = raw_id.strip() if isinstance(raw_id, str) else ""
    raw_action = payload.get("action")
    raw_prefix = payload.get("session_prefix")
    session_prefix = raw_prefix.strip() if isinstance(raw_prefix, str) and raw_prefix.strip() else None
    raw_tab_id = payload.get("tab_id")
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) and raw_tab_id.strip() else None

    record, action, err = approval_mgr.resolve_pending(
        approval_id,
        raw_action,
        session_prefix=session_prefix,
        tab_id=req_tab_id,
    )
    if err is not None or record is None or action is None:
        code = int(HTTPStatus.CONFLICT) if record is not None else int(HTTPStatus.BAD_REQUEST)
        return code, {
            "ok": False,
            "approval_id": approval_id,
            "approval_status": record.status if record is not None else None,
            "message": err or "承認処理に失敗しました",
        }

    if action == CommandApprovalAction.SKIP:
        skip_body: Dict[str, object] = {
            "ok": True,
            "skipped": True,
            "approval_id": record.approval_id,
            "approval_status": record.status,
            "command": record.command,
            "explanation": record.explanation,
            "tier": record.tier,
            "cwd": record.cwd,
            "message": "コマンドの実行をスキップしました",
        }
        ai_feedback = format_shell_result_for_ai(
            skip_body,
            skipped=True,
            explanation=record.explanation,
        )
        skip_body["ai_feedback"] = ai_feedback
        skip_body.update(_maybe_enqueue_ai_feedback(bridge, payload, ai_feedback))
        return int(HTTPStatus.OK), skip_body

    exec_payload: Dict[str, object] = {
        "command": record.command,
        "cwd": record.cwd,
        "timeout_sec": record.timeout_sec,
        "tab_id": req_tab_id or record.tab_id,
        "explanation": record.explanation,
    }
    status_code, body = handle_run_shell_command(
        bridge,
        exec_payload,
        approved=(action == CommandApprovalAction.APPROVE_ONCE),
        session_approved=(action == CommandApprovalAction.APPROVE_SESSION),
    )
    updated = approval_mgr.record_execution_result(
        record.approval_id,
        body,
        ok=bool(body.get("ok")),
    )
    ai_feedback = format_shell_result_for_ai(body, explanation=record.explanation)
    enriched: Dict[str, object] = {
        **body,
        "approval_id": record.approval_id,
        "approval_status": updated.status if updated is not None else record.status,
        "approval_action": action.value,
        "explanation": record.explanation,
        "ai_feedback": ai_feedback,
    }
    enriched.update(_maybe_enqueue_ai_feedback(bridge, payload, ai_feedback))
    return status_code, enriched

def handle_command_approval_status(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[int, Dict[str, object]]:
    """承認待ちTier 2コマンド一覧およびセッション許可リストを返す。"""
    approval_mgr = _resolve_approval_manager(bridge)
    raw_tab_id = payload.get("tab_id")
    tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) and raw_tab_id.strip() else None
    include_resolved = payload.get("include_resolved") is True
    status = approval_mgr.get_status(tab_id=tab_id, include_resolved=include_resolved)
    return int(HTTPStatus.OK), {"ok": True, **status}

def handle_command_session_allow_clear(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[int, Dict[str, object]]:
    """セッション内許可コマンドリストをクリアする。"""
    _ = payload
    approval_mgr = _resolve_approval_manager(bridge)
    cleared = approval_mgr.clear_session_allows()
    return int(HTTPStatus.OK), {
        "ok": True,
        "cleared_count": cleared,
        "message": f"セッション内許可リストをクリアしました ({cleared}件)",
    }
