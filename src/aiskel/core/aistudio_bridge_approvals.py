"""Module: @role: Tier 2コマンドの承認APIハンドラ・AI向け結果フィードバック整形および承認ストア公開ファサードを提供する。"""
import re
from http import HTTPStatus
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .aistudio_bridge_approval_store import (
    DEFAULT_APPROVAL_TTL_SEC,
    MAX_EXPLANATION_CHARS,
    MAX_PENDING_APPROVALS,
    MAX_SESSION_ALLOW_ENTRIES,
    CommandApprovalAction,
    CommandApprovalManager,
    CommandApprovalStatus,
    PendingCommandApproval,
    normalize_approval_action,
    normalize_shell_command_key,
)
from .aistudio_bridge_intent import (
    copy_intent_summary_dict,
    extract_intent_summary_payload,
    record_bridge_intent,
    sanitize_intent_summary,
)
from .aistudio_bridge_shell import (
    DEFAULT_SHELL_COMMAND_TIMEOUT_SEC,
    handle_run_shell_command,
    resolve_bridge_allow_all_commands,
)
from .aistudio_bridge_trackers import sanitize_console_text

_BACKTICK_RUN_RE = re.compile(r"`+")

__all__ = [
    "CommandApprovalAction",
    "CommandApprovalManager",
    "CommandApprovalStatus",
    "DEFAULT_APPROVAL_TTL_SEC",
    "MAX_EXPLANATION_CHARS",
    "MAX_PENDING_APPROVALS",
    "MAX_SESSION_ALLOW_ENTRIES",
    "PendingCommandApproval",
    "format_shell_result_for_ai",
    "handle_command_approval_action",
    "handle_command_approval_status",
    "handle_command_session_allow_clear",
    "handle_run_command_with_approval",
    "normalize_approval_action",
    "normalize_shell_command_key",
]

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

def _resolve_command_result_status_label(body: Mapping[str, object]) -> str:
    if body.get("blocked") is True:
        return "コマンドブロック"
    if body.get("timed_out") is True:
        return "コマンドタイムアウト"
    return "コマンド実行完了" if body.get("ok") is True else "コマンド実行失敗"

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
    incoming_intent = extract_intent_summary_payload(
        payload,
        fallback_explanation=explanation,
        default_status_label="コマンド実行中",
        tab_id=tab_id,
        source="run_command",
        allow_reason_only=True,
    )

    allow_all_commands = resolve_bridge_allow_all_commands(bridge)
    session_allowed = bool(command and approval_mgr.is_session_allowed(command))
    approved_flag = payload.get("approved") is True
    session_approved_flag = (payload.get("session_approved") is True) or session_allowed

    status_code, body = handle_run_shell_command(
        bridge,
        payload,
        approved=approved_flag,
        session_approved=session_approved_flag,
        allow_all_commands=allow_all_commands,
    )
    enriched: Dict[str, object] = dict(body)
    enriched["allow_all_commands"] = allow_all_commands
    if explanation:
        enriched["explanation"] = explanation

    if status_code == int(HTTPStatus.ACCEPTED) and body.get("requires_approval") is True:
        raw_timeout = payload.get("timeout_sec", DEFAULT_SHELL_COMMAND_TIMEOUT_SEC)
        timeout_sec = (
            int(raw_timeout)
            if isinstance(raw_timeout, int) and not isinstance(raw_timeout, bool)
            else DEFAULT_SHELL_COMMAND_TIMEOUT_SEC
        )
        pending_intent = (
            sanitize_intent_summary(
                {**incoming_intent, "status_label": "コマンド承認待ち"},
                tab_id=tab_id,
                source="approval",
                allow_reason_only=True,
                refresh_timestamp=True,
            )
            if incoming_intent is not None
            else None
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
            intent_summary=pending_intent,
        )
        pending_copied_intent = copy_intent_summary_dict(pending.intent_summary)
        if pending_copied_intent is not None:
            record_bridge_intent(
                bridge,
                pending_copied_intent,
                tab_id=tab_id,
                source="approval",
                allow_reason_only=True,
            )
            enriched["intent_summary"] = pending_copied_intent
        enriched["approval_id"] = pending.approval_id
        enriched["approval_status"] = pending.status
        enriched["pending_approval"] = pending.to_dict()
        enriched["approval_actions"] = [
            CommandApprovalAction.APPROVE_ONCE.value,
            CommandApprovalAction.APPROVE_SESSION.value,
            CommandApprovalAction.SKIP.value,
        ]
        return status_code, enriched

    if incoming_intent is not None and status_code in (int(HTTPStatus.OK), int(HTTPStatus.FORBIDDEN)):
        recorded_intent = record_bridge_intent(
            bridge,
            {
                **incoming_intent,
                "status_label": _resolve_command_result_status_label(enriched),
            },
            tab_id=tab_id,
            source="run_command",
            allow_reason_only=True,
            refresh_timestamp=True,
        )
        if recorded_intent is not None:
            enriched["intent_summary"] = recorded_intent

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

    effective_tab_id = req_tab_id or record.tab_id
    explicit_intent = extract_intent_summary_payload(
        payload,
        fallback_explanation=record.explanation,
        tab_id=effective_tab_id,
        source="approval",
        allow_reason_only=True,
    )
    base_intent = explicit_intent if explicit_intent is not None else copy_intent_summary_dict(record.intent_summary)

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
        if base_intent is not None:
            recorded_skip_intent = record_bridge_intent(
                bridge,
                {**base_intent, "status_label": "コマンドスキップ"},
                tab_id=effective_tab_id,
                source="approval",
                allow_reason_only=True,
                refresh_timestamp=True,
            )
            if recorded_skip_intent is not None:
                approval_mgr.update_intent_summary(record.approval_id, recorded_skip_intent)
                skip_body["intent_summary"] = recorded_skip_intent
        ai_feedback = format_shell_result_for_ai(
            skip_body,
            skipped=True,
            explanation=record.explanation,
        )
        skip_body["ai_feedback"] = ai_feedback
        skip_body.update(_maybe_enqueue_ai_feedback(bridge, payload, ai_feedback))
        return int(HTTPStatus.OK), skip_body

    if base_intent is not None:
        record_bridge_intent(
            bridge,
            {**base_intent, "status_label": "コマンド実行中"},
            tab_id=effective_tab_id,
            source="approval",
            allow_reason_only=True,
            refresh_timestamp=True,
        )

    exec_payload: Dict[str, object] = {
        "command": record.command,
        "cwd": record.cwd,
        "timeout_sec": record.timeout_sec,
        "tab_id": effective_tab_id,
        "explanation": record.explanation,
    }
    status_code, body = handle_run_shell_command(
        bridge,
        exec_payload,
        approved=(action == CommandApprovalAction.APPROVE_ONCE),
        session_approved=(action == CommandApprovalAction.APPROVE_SESSION),
    )
    final_intent: Optional[Dict[str, object]] = None
    if base_intent is not None:
        final_intent = record_bridge_intent(
            bridge,
            {
                **base_intent,
                "status_label": _resolve_command_result_status_label(body),
            },
            tab_id=effective_tab_id,
            source="approval",
            allow_reason_only=True,
            refresh_timestamp=True,
        )
    updated = approval_mgr.record_execution_result(
        record.approval_id,
        body,
        ok=bool(body.get("ok")),
        intent_summary=final_intent,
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
    if final_intent is not None:
        enriched["intent_summary"] = final_intent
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
