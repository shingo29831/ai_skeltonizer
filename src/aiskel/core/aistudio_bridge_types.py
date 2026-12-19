"""Module: @role: ローカルHTTPブリッジで共有する定数・実行結果モデル・ジョブ定義・Origin検証および入出力ヘルパーを提供する。"""
import io
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from http import HTTPStatus
from typing import Any, Dict, List, Optional, TextIO, Tuple

from .aistudio_bridge_payloads import (
    ALLOWED_CHAT_HOSTS,
    ALLOWED_EXTENSION_SCHEMES,
    ALLOW_ALL_COMMANDS_PAYLOAD_KEYS,
    ALLOW_REORGANIZE_PAYLOAD_KEYS,
    APP_MODE_PAYLOAD_KEYS,
    AUTO_VERSION_ENABLED_PAYLOAD_KEYS,
    DEFAULT_ALLOW_ALL_COMMANDS,
    DEFAULT_ALLOW_REORGANIZE,
    DEFAULT_NEW_CHAT_URL,
    MAX_SELECTED_TARGET_ITEMS,
    ORGANIZE_OPTIONS_PAYLOAD_KEYS,
    SELECTED_FILES_PAYLOAD_KEYS,
    VERSION_FILE_PATH_PAYLOAD_KEYS,
    ReorganizeOptionValue,
    TargetSelectionFilter,
    build_auto_version_status,
    build_auto_version_summary_fields,
    build_mode_switch_response,
    copy_intent_summary_dict,
    extract_allow_all_commands_option,
    extract_allow_reorganize_option,
    extract_app_mode_option,
    extract_auto_version_update_payload,
    extract_intent_summary_payload,
    extract_mode_cycle_step,
    extract_optional_bool_option,
    extract_organize_options_payload,
    extract_target_selection_filter,
    invalidate_bridge_auto_version_cache,
    is_allowed_origin,
    normalize_new_chat_url,
    normalize_target_rel_path,
    parse_optional_app_mode_query_param,
    parse_optional_bool_query_param,
    parse_optional_organize_options_query_params,
    record_bridge_intent,
    resolve_bridge_allow_all_commands,
    resolve_bridge_allow_reorganize,
    resolve_bridge_auto_version_status,
    resolve_bridge_latest_intent,
    resolve_bridge_mode,
    resolve_bridge_mode_status,
    resolve_bridge_organize_options,
    resolve_target_title_keywords,
    sanitize_intent_summary,
    update_bridge_intent_status,
    validate_optional_tab_id,
)

MAX_PAYLOAD_BYTES = 65536
MAX_DEDUP_HISTORY = 100
EXECUTION_WAIT_TIMEOUT_SEC = 120.0
SOCKET_TIMEOUT_SEC = 10.0
MAX_ERROR_DETAIL_CHARS = 240
MAX_COMMAND_KIND_CHARS = 64
MAX_RUNNING_COMMAND_CHARS = 240
MAX_RECOVERY_COMMAND_CHARS = 4096
MAX_RECOVERY_SNIPPET_CHARS = 16000
MAX_PATCH_HANDOFF_MAX_TABS = 999
SELECTED_DIRS_PAYLOAD_KEYS: Tuple[str, ...] = ("selected_dirs", "target_dirs")
EMPTY_SPLIT_SELECTION_MESSAGE = "実行対象ファイルが1件も選択されていません"
EMPTY_ORGANIZE_SELECTION_MESSAGE = "実行対象の整理候補が1件も選択されていません"

class BridgeCommandKind(str, Enum):
    """ブリッジ上で実行されるコマンド種別を表す列挙型。"""

    EXECUTE = "execute"
    RUN_COMMAND = "run_command"
    AUTO_APPLY = "auto_apply"
    AUTO_CHECK = "auto_check"

class BridgeStopReason(str, Enum):
    """ブリッジ監視・実行フローで停止が発生した理由コードを表す列挙型。"""

    CODE_BLOCK_INCOMPLETE = "code_block_incomplete"
    RESPONSE_TRUNCATED = "response_truncated"
    NO_PATCH_EXHAUSTED = "no_patch_exhausted"
    EXECUTE_FAILED = "execute_failed"
    EXECUTE_VALIDATION_ERROR = "execute_validation_error"
    EXECUTE_PASTE_FAILED = "execute_paste_failed"
    HANDOFF_ERROR = "handoff_error"
    MANUAL_STOP = "manual_stop"

class BridgeRecoveryAction(str, Enum):
    """停止状態からブラウザUIまたはスクリプトが実行できる復旧アクションを表す列挙型。"""

    RETRY_PROMPT = "retry_prompt"
    CONTINUE_PROMPT = "continue_prompt"
    FORCE_EXECUTE = "force_execute"
    FORCE_HANDOFF = "force_handoff"
    RESUME_TASK = "resume_task"
    SKIP_TASK = "skip_task"
    DISMISS = "dismiss"

@dataclass(frozen=True)
class RecoveryStateInfo:
    """タブ単位の停止状態・停止理由および利用可能な復旧候補情報を保持する。"""

    stopped: bool = False
    tab_id: str = ""
    reason: str = ""
    category: str = ""
    message: str = ""
    detail: str = ""
    command: str = ""
    response_text: str = ""
    retry_prompt: str = ""
    suggested_actions: Tuple[str, ...] = ()
    tab_mode: str = ""
    turn_id: str = ""
    retry_count: int = 0
    max_retries: int = 0
    can_skip_task: bool = False
    has_pending_patch: bool = False
    updated_at: str = ""
    updated_at_ms: int = 0

    def to_dict(self) -> Dict[str, object]:
        return {
            "stopped": self.stopped,
            "tab_id": self.tab_id,
            "reason": self.reason,
            "category": self.category,
            "message": self.message,
            "detail": self.detail,
            "command": self.command,
            "response_text": self.response_text,
            "retry_prompt": self.retry_prompt,
            "suggested_actions": list(self.suggested_actions),
            "tab_mode": self.tab_mode,
            "turn_id": self.turn_id,
            "retry_count": self.retry_count,
            "max_retries": self.max_retries,
            "can_skip_task": self.can_skip_task,
            "has_pending_patch": self.has_pending_patch,
            "updated_at": self.updated_at,
            "updated_at_ms": self.updated_at_ms,
        }

@dataclass(frozen=True)
class RunningCommandInfo:
    """現在実行中のブリッジコマンド情報を保持する。"""

    execution_id: str
    kind: str
    command: str
    tab_id: str = ""
    started_at: str = ""
    started_at_ms: int = 0
    started_monotonic: Optional[float] = None

    def to_dict(self, now_monotonic: Optional[float] = None) -> Dict[str, object]:
        if self.started_monotonic is None:
            elapsed_ms = 0
        else:
            current_mono = time.monotonic() if now_monotonic is None else now_monotonic
            elapsed_ms = max(0, int((current_mono - self.started_monotonic) * 1000))
        return {
            "execution_id": self.execution_id,
            "kind": self.kind,
            "command": self.command,
            "tab_id": self.tab_id,
            "started_at": self.started_at,
            "started_at_ms": self.started_at_ms,
            "elapsed_ms": elapsed_ms,
        }

_DICT_RESPONSE_ACTIONS = frozenset(
    {
        "handoff",
        "trigger_run",
        "summary_prompt",
        "mode_prompt",
        "slide_prompt",
        "set_mode",
        "cycle_mode",
        "auto_organize_prompt",
        "bloat_targets",
        "split_prompt",
        "split_handoff",
        "organize_targets",
        "organize_prompt",
        "organize_handoff",
        "organize_files",
        "organize_file_prompt",
        "organize_file_handoff",
        "config_prompt",
        "config_handoff",
        "tasks_advance",
        "tasks_consume_open",
        "tasks_clear",
        "tasks_no_patch",
        "recovery_report",
        "recovery_action",
        "recovery_clear",
        "run_command",
        "set_allow_all_commands",
    }
)

@dataclass(frozen=True)
class BridgeExecutionResult:
    """ブリッジ経由コマンド実行の結果を保持する。"""

    ok: bool
    exit_code: int
    command: str
    argv: Tuple[str, ...]
    message: str
    skipped: bool = False
    pasted: bool = False
    auto_run: bool = False
    auto_run_allowed: bool = False
    paste_reason: str = ""
    paste_text: str = ""
    error_report: str = ""
    retry_prompt: str = ""
    paste_suppressed: bool = False
    recovery: Optional[Dict[str, object]] = None
    intent_summary: Optional[Dict[str, object]] = None

    def to_dict(self) -> Dict[str, object]:
        payload: Dict[str, object] = {
            "ok": self.ok,
            "exit_code": self.exit_code,
            "command": self.command,
            "message": self.message,
            "skipped": self.skipped,
            "pasted": self.pasted,
            "auto_run": self.auto_run,
            "auto_run_allowed": self.auto_run_allowed,
            "paste_reason": self.paste_reason,
        }
        if self.paste_text:
            payload["paste_text"] = self.paste_text
        if self.error_report:
            payload["error_report"] = self.error_report
        if self.retry_prompt:
            payload["retry_prompt"] = self.retry_prompt
        if self.paste_suppressed:
            payload["paste_suppressed"] = True
        if self.recovery is not None:
            payload["recovery"] = self.recovery
        copied_intent = copy_intent_summary_dict(self.intent_summary)
        if copied_intent is not None:
            payload["intent_summary"] = copied_intent
        return payload

@dataclass
class ExecutionJob:
    """メインスレッド上で排他実行されるブリッジ処理ジョブを保持する。"""

    payload: Dict[str, object]
    action: str = "execute"
    done_event: threading.Event = field(default_factory=threading.Event)
    status_code: int = int(HTTPStatus.INTERNAL_SERVER_ERROR)
    result: Any = None
    error: Optional[BaseException] = None
    timed_out: bool = False

class TeeTextIO:
    """元のstderrへリアルタイム出力しつつ、ブラウザ通知用にエラー内容を同時捕捉するストリーム。"""

    def __init__(self, wrapped: TextIO) -> None:
        self._wrapped = wrapped
        self._buffer = io.StringIO()

    def write(self, text: str) -> int:
        self._buffer.write(text)
        return self._wrapped.write(text)

    def flush(self) -> None:
        self._wrapped.flush()

    def isatty(self) -> bool:
        return getattr(self._wrapped, "isatty", lambda: False)()

    def __getattr__(self, name: str) -> object:
        return getattr(self._wrapped, name)

    def getvalue(self) -> str:
        return self._buffer.getvalue()

def normalize_system_exit_code(exc: SystemExit) -> int:
    """SystemExit例外の終了コードを整数へ正規化する。"""
    if exc.code is None:
        return 0
    if isinstance(exc.code, int):
        return int(exc.code)
    return 1

def extract_error_detail(stderr_text: str) -> str:
    """標準エラー出力から通知用の要約エラー文字列を抽出する。"""
    lines: List[str] = []
    for raw in stderr_text.splitlines():
        cleaned = raw.strip()
        if not cleaned or cleaned.startswith("📋"):
            continue
        lines.append(cleaned)
    detail = " / ".join(lines)
    if len(detail) > MAX_ERROR_DETAIL_CHARS:
        return detail[: MAX_ERROR_DETAIL_CHARS - 3] + "..."
    return detail

def make_bridge_job_result(action: str, ok: bool, message: str, exit_code: int = 1) -> Any:
    """アクション種別に応じたジョブエラー・終了時応答オブジェクトを生成する。"""
    # dict応答APIはJSON直列化するため、actionに応じて戻り値型を厳密に揃える
    if action in _DICT_RESPONSE_ACTIONS:
        return {"ok": ok, "message": message}
    return BridgeExecutionResult(
        ok=ok,
        exit_code=exit_code,
        command="",
        argv=(),
        message=message,
    )
