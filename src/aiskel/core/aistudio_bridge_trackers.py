"""Module: @role: ブリッジ上の実行中コマンド追跡・タブ単位停止状態追跡および関連データモデルを提供する。"""
import re
import threading
import time
from dataclasses import dataclass
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Tuple

from .aistudio_bridge_types import (
    MAX_COMMAND_KIND_CHARS,
    MAX_RECOVERY_COMMAND_CHARS,
    MAX_RECOVERY_SNIPPET_CHARS,
    MAX_RUNNING_COMMAND_CHARS,
    BridgeCommandKind,
    BridgeRecoveryAction,
    BridgeStopReason,
    RecoveryStateInfo,
    RunningCommandInfo,
)

MAX_TAB_ID_CHARS = 128
MAX_TAB_TITLE_CHARS = 200
MAX_TAB_URL_CHARS = 500
_ANSI_ESCAPE_RE = re.compile(r"\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
_CONTROL_CHAR_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]+")

def sanitize_console_text(raw: Optional[str], max_len: int = MAX_TAB_TITLE_CHARS) -> str:
    """ANSIエスケープシーケンスと制御文字を除去し、ログ出力安全な文字列へ正規化する。"""
    cleaned = _ANSI_ESCAPE_RE.sub("", raw or "")
    cleaned = _CONTROL_CHAR_RE.sub(" ", cleaned).strip()
    return cleaned[:max_len]

@dataclass(frozen=True)
class TabBindingInfo:
    """現在ローカルブリッジに紐づけられているブラウザタブの情報を保持する。"""

    tab_id: str
    tab_title: str
    tab_url: str
    bound_at: str

@dataclass(frozen=True)
class TargetSelectionState:
    """自動分割・階層整理等の候補一覧および選択対象ファイル状態を保持する。"""

    mode: str
    candidates: Tuple[str, ...] = ()
    selected_files: Tuple[str, ...] = ()
    selection_provided: bool = False
    updated_at: str = ""

    def to_dict(self) -> Dict[str, object]:
        return {
            "mode": self.mode,
            "candidates": list(self.candidates),
            "selected_files": list(self.selected_files),
            "target_files": list(self.selected_files),
            "selection_provided": self.selection_provided,
            "updated_at": self.updated_at,
        }

class CommandExecutionTracker:
    """現在実行中のコマンド状態（種別・コマンド文字列・開始時刻）をスレッドセーフに追跡する。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq = 0
        self._active: Dict[str, RunningCommandInfo] = {}

    def begin(self, kind: str, command: str, tab_id: str = "") -> str:
        """コマンド実行開始を記録し、終了解除用の一意な実行IDを返す。"""
        kind_raw = kind.value if isinstance(kind, BridgeCommandKind) else str(kind or "")
        safe_kind = sanitize_console_text(kind_raw, MAX_COMMAND_KIND_CHARS) or BridgeCommandKind.RUN_COMMAND.value
        safe_cmd = sanitize_console_text(command, MAX_RUNNING_COMMAND_CHARS)
        safe_tab_id = sanitize_console_text(tab_id, MAX_TAB_ID_CHARS)
        started_at = datetime.now().isoformat(timespec="seconds")
        started_at_ms = int(time.time() * 1000)
        started_monotonic = time.monotonic()
        with self._lock:
            self._seq += 1
            execution_id = f"cmd-{self._seq}"
            self._active[execution_id] = RunningCommandInfo(
                execution_id=execution_id,
                kind=safe_kind,
                command=safe_cmd,
                tab_id=safe_tab_id,
                started_at=started_at,
                started_at_ms=started_at_ms,
                started_monotonic=started_monotonic,
            )
            return execution_id

    def end(self, execution_id: str) -> bool:
        """指定された実行IDのコマンド実行中状態を解除する。"""
        with self._lock:
            return self._active.pop(execution_id, None) is not None

    def clear(self) -> None:
        """追跡中の全実行中状態をクリアする。"""
        with self._lock:
            self._active.clear()

    def get_status(self) -> Dict[str, object]:
        """現在のコマンド実行中サマリーを返す。"""
        with self._lock:
            items = list(self._active.values())
        now_mono = time.monotonic()
        serialized: List[Dict[str, object]] = [item.to_dict(now_monotonic=now_mono) for item in items]
        primary = serialized[0] if serialized else None
        return {
            "running": bool(serialized),
            "count": len(serialized),
            "kind": primary["kind"] if primary is not None else None,
            "command": primary["command"] if primary is not None else "",
            "tab_id": primary["tab_id"] if primary is not None else "",
            "started_at": primary["started_at"] if primary is not None else None,
            "started_at_ms": primary["started_at_ms"] if primary is not None else None,
            "elapsed_ms": primary["elapsed_ms"] if primary is not None else 0,
            "commands": serialized,
        }

def _infer_stop_category(reason: str) -> str:
    if reason in (
        BridgeStopReason.EXECUTE_FAILED.value,
        BridgeStopReason.EXECUTE_VALIDATION_ERROR.value,
        BridgeStopReason.EXECUTE_PASTE_FAILED.value,
    ):
        return "aiskel_c"
    if reason in (
        BridgeStopReason.CODE_BLOCK_INCOMPLETE.value,
        BridgeStopReason.RESPONSE_TRUNCATED.value,
        BridgeStopReason.NO_PATCH_EXHAUSTED.value,
    ):
        return "code_block"
    if reason == BridgeStopReason.HANDOFF_ERROR.value:
        return "handoff"
    return "other"

def _default_suggested_actions(
    reason: str,
    *,
    has_command: bool,
    has_response: bool,
    can_skip_task: bool,
) -> Tuple[str, ...]:
    actions: List[str] = []
    category = _infer_stop_category(reason)
    if reason == BridgeStopReason.RESPONSE_TRUNCATED.value:
        actions.append(BridgeRecoveryAction.CONTINUE_PROMPT.value)
        actions.append(BridgeRecoveryAction.RETRY_PROMPT.value)
    elif category in ("code_block", "aiskel_c", "handoff"):
        actions.append(BridgeRecoveryAction.RETRY_PROMPT.value)
    if category == "aiskel_c" and (has_command or has_response):
        actions.append(BridgeRecoveryAction.FORCE_EXECUTE.value)
    if category in ("code_block", "handoff") and has_response:
        actions.append(BridgeRecoveryAction.FORCE_HANDOFF.value)
    actions.append(BridgeRecoveryAction.RESUME_TASK.value)
    if can_skip_task:
        actions.append(BridgeRecoveryAction.SKIP_TASK.value)
    actions.append(BridgeRecoveryAction.DISMISS.value)
    return tuple(dict.fromkeys(actions))

class RecoveryStateTracker:
    """タブごとの停止状態・停止理由およびブラウザ向け復旧候補をスレッドセーフに追跡する。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._stops: Dict[str, RecoveryStateInfo] = {}

    def record_stop(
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
        """停止状態をタブ単位で記録し、最新のシリアライズ済み状態辞書を返す。"""
        clean_tid = sanitize_console_text(tab_id, MAX_TAB_ID_CHARS)
        clean_reason = sanitize_console_text(reason, MAX_COMMAND_KIND_CHARS) or BridgeStopReason.MANUAL_STOP.value
        clean_cmd = sanitize_console_text(command, MAX_RECOVERY_COMMAND_CHARS)
        clean_mode = sanitize_console_text(tab_mode, MAX_COMMAND_KIND_CHARS)
        clean_turn = sanitize_console_text(turn_id, MAX_TAB_ID_CHARS)
        clipped_resp = (response_text or "")[:MAX_RECOVERY_SNIPPET_CHARS]
        clipped_prompt = (retry_prompt or "")[:MAX_RECOVERY_SNIPPET_CHARS]
        resolved_actions = (
            tuple(str(a) for a in suggested_actions if str(a).strip())
            if suggested_actions is not None
            else _default_suggested_actions(
                clean_reason,
                has_command=bool(clean_cmd),
                has_response=bool(clipped_resp.strip()),
                can_skip_task=bool(can_skip_task),
            )
        )
        info = RecoveryStateInfo(
            stopped=True,
            tab_id=clean_tid,
            reason=clean_reason,
            category=_infer_stop_category(clean_reason),
            message=(message or "").strip(),
            detail=(detail or "").strip(),
            command=clean_cmd,
            response_text=clipped_resp,
            retry_prompt=clipped_prompt,
            suggested_actions=resolved_actions,
            tab_mode=clean_mode,
            turn_id=clean_turn,
            retry_count=max(0, int(retry_count)),
            max_retries=max(0, int(max_retries)),
            can_skip_task=bool(can_skip_task),
            has_pending_patch=bool(has_pending_patch),
            updated_at=datetime.now().isoformat(timespec="seconds"),
            updated_at_ms=int(time.time() * 1000),
        )
        with self._lock:
            self._stops[clean_tid] = info
        return info.to_dict()

    def clear_stop(self, tab_id: Optional[str] = None) -> bool:
        """指定タブ（未指定時は全タブ）の停止状態を解除し、解除されたか返す。"""
        with self._lock:
            if tab_id is None:
                had = bool(self._stops)
                self._stops.clear()
                return had
            clean_tid = sanitize_console_text(tab_id, MAX_TAB_ID_CHARS)
            removed = self._stops.pop(clean_tid, None) is not None
            if clean_tid and "" in self._stops:
                self._stops.pop("", None)
                removed = True
            return removed

    def get_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """指定タブ（または最新停止タブ）の復旧状態サマリーを返す。"""
        with self._lock:
            stops_copy = dict(self._stops)

        selected: Optional[RecoveryStateInfo] = None
        if tab_id is not None:
            clean_tid = sanitize_console_text(tab_id, MAX_TAB_ID_CHARS)
            selected = stops_copy.get(clean_tid) or stops_copy.get("")
        elif stops_copy:
            selected = max(stops_copy.values(), key=lambda item: item.updated_at_ms)

        base = selected.to_dict() if selected is not None else RecoveryStateInfo().to_dict()
        base["active_stops"] = [
            {
                "tab_id": item.tab_id,
                "reason": item.reason,
                "category": item.category,
                "message": item.message,
                "updated_at": item.updated_at,
                "updated_at_ms": item.updated_at_ms,
            }
            for item in sorted(stops_copy.values(), key=lambda x: x.updated_at_ms, reverse=True)
        ]
        return base
