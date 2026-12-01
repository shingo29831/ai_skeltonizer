"""Module: @role: ローカルHTTPブリッジで共有する定数・実行結果モデル・ジョブ定義・Origin検証および入出力ヘルパーを提供する。"""
import io
import threading
import time
from dataclasses import dataclass, field
from enum import Enum
from http import HTTPStatus
from typing import Any, Dict, List, Optional, TextIO, Tuple

from .aistudio_bridge_payloads import (
    ALLOWED_EXTENSION_SCHEMES,
    ALLOW_REORGANIZE_PAYLOAD_KEYS,
    DEFAULT_ALLOW_REORGANIZE,
    MAX_SELECTED_TARGET_ITEMS,
    SELECTED_FILES_PAYLOAD_KEYS,
    ReorganizeOptionValue,
    TargetSelectionFilter,
    extract_allow_reorganize_option,
    extract_target_selection_filter,
    is_allowed_origin,
    normalize_target_rel_path,
    parse_optional_bool_query_param,
    resolve_bridge_allow_reorganize,
    resolve_target_title_keywords,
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
DEFAULT_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"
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
        "bloat_targets",
        "split_prompt",
        "split_handoff",
        "organize_targets",
        "organize_prompt",
        "organize_handoff",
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

def is_allowed_origin(origin: Optional[str], allow_missing: bool = False) -> bool:
    """OriginヘッダがGoogle AI Studioまたはブラウザ拡張機能に厳密一致するか判定する。"""
    normalized = (origin or "").strip()
    # Userscript等のサンドボックス環境から送られるOrigin: nullはトークン認証済み時のみ許可
    if not normalized or normalized.lower() == "null":
        return allow_missing

    parsed = urlsplit(normalized)
    if parsed.path not in ("", "/") or parsed.query or parsed.fragment:
        return False

    scheme = parsed.scheme.lower()
    if scheme == "https":
        if parsed.username is not None or parsed.password is not None:
            return False
        return (parsed.hostname or "").lower() == "aistudio.google.com" and parsed.port in (None, 443)

    if scheme in ALLOWED_EXTENSION_SCHEMES:
        return bool(parsed.netloc)

    return False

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

def validate_optional_tab_id(
    binding_manager: Any,
    payload: Dict[str, object],
    required: bool = False,
) -> Tuple[Optional[str], Optional[str]]:
    """ペイロード内の任意または必須のtab_idを検証し、(正規化済みtab_id, エラー文言)を返す。"""
    if "tab_id" not in payload:
        if required:
            return None, "tab_id を指定してください"
        return "", None
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str):
        return None, "tab_id を文字列で指定してください"
    try:
        return binding_manager.validate_tab_id(raw_tab_id), None
    except ValueError as e:
        return None, str(e)

def resolve_target_title_keywords(binding_manager: Any, payload: Dict[str, object]) -> Tuple[str, ...]:
    """ペイロードまたは紐づけ済みタブ情報からフォーカス対象のウィンドウタイトルキーワードを解決する。"""
    raw_title = payload.get("tab_title")
    title_str = " ".join(str(raw_title).split()) if isinstance(raw_title, str) else ""
    if not title_str:
        binding_title = binding_manager.get_info().get("tab_title")
        title_str = " ".join(str(binding_title).split()) if isinstance(binding_title, str) else ""
    normalized = title_str[:80].strip().lower()
    if len(normalized) >= 4:
        return (normalized,)
    return ("google ai studio", "aistudio")

@dataclass(frozen=True)
class TargetSelectionFilter:
    """リクエストペイロードから抽出された選択対象候補一覧を保持する。"""

    provided: bool = False
    items: Tuple[str, ...] = ()

    @property
    def is_empty_selection(self) -> bool:
        return self.provided and len(self.items) == 0

    def to_set(self) -> Set[str]:
        return set(self.items)

def normalize_target_rel_path(
    raw_path: str,
    project_root: Optional[Path] = None,
    *,
    allow_dot: bool = False,
) -> Tuple[Optional[str], Optional[str]]:
    """選択対象として渡された相対パスをPOSIX相対パスへ検証・正規化する。"""
    if not isinstance(raw_path, str):
        return None, "選択対象パスを文字列で指定してください"
    if _TARGET_PATH_CONTROL_RE.search(raw_path):
        return None, "選択対象パスに不正な制御文字が含まれています"
    cleaned = raw_path.strip()
    if not cleaned:
        return None, "選択対象パスに空文字列は指定できません"
    if cleaned.startswith("\\\\") or Path(cleaned).is_absolute():
        return None, f"選択対象パスはプロジェクトルートからの相対パスで指定してください: {cleaned}"

    posix_raw = cleaned.replace("\\", "/")
    if posix_raw.startswith("/") or Path(posix_raw).is_absolute():
        return None, f"選択対象パスはプロジェクトルートからの相対パスで指定してください: {cleaned}"

    collapsed = re.sub(r"/+", "/", posix_raw)
    stripped = collapsed.rstrip("/")
    if not stripped:
        return None, f"不正な選択対象パスです: {cleaned}"
    while stripped.startswith("./"):
        stripped = stripped[2:]
    if not stripped or stripped == ".":
        if allow_dot:
            return ".", None
        return None, f"不正な選択対象パスです: {cleaned}"

    pure = PurePosixPath(stripped)
    if pure.is_absolute() or ".." in pure.parts:
        return None, f"プロジェクト外のパスは選択対象に指定できません: {cleaned}"
    if len(pure.parts) > 0 and len(pure.parts[0]) >= 2 and pure.parts[0][1] == ":":
        return None, f"選択対象パスはプロジェクトルートからの相対パスで指定してください: {cleaned}"

    normalized = pure.as_posix()
    if project_root is not None:
        resolved_root = project_root.resolve()
        try:
            resolved_target = (resolved_root / normalized).resolve()
        except OSError:
            return None, f"選択対象パスの解決に失敗しました: {cleaned}"
        if not resolved_target.is_relative_to(resolved_root):
            return None, f"プロジェクト外のパスは選択対象に指定できません: {cleaned}"
        rel = resolved_target.relative_to(resolved_root).as_posix()
        if rel == ".":
            return (".", None) if allow_dot else (None, f"不正な選択対象パスです: {cleaned}")
        return rel, None

    return normalized, None

def extract_target_selection_filter(
    payload: Dict[str, object],
    project_root: Optional[Path] = None,
    *,
    keys: Tuple[str, ...] = SELECTED_FILES_PAYLOAD_KEYS,
    allow_dot: bool = False,
) -> Tuple[TargetSelectionFilter, Optional[str]]:
    """ペイロードから選択対象リストを抽出・検証し、(TargetSelectionFilter, エラー文言)を返す。"""
    matched_key: Optional[str] = None
    raw_value: object = None
    for key in keys:
        if key in payload and payload.get(key) is not None:
            matched_key = key
            raw_value = payload.get(key)
            break

    if matched_key is None:
        return TargetSelectionFilter(provided=False, items=()), None

    if not isinstance(raw_value, (list, tuple, set)):
        return TargetSelectionFilter(provided=True, items=()), f"{matched_key} は配列で指定してください"

    # set入力時の先頭フォールバック順序を決定的に保つためソートして扱う
    raw_list = sorted(raw_value, key=str) if isinstance(raw_value, set) else list(raw_value)
    if len(raw_list) > MAX_SELECTED_TARGET_ITEMS:
        return (
            TargetSelectionFilter(provided=True, items=()),
            f"{matched_key} の指定件数が上限({MAX_SELECTED_TARGET_ITEMS})を超えています",
        )

    normalized_items: List[str] = []
    seen: Set[str] = set()
    for entry in raw_list:
        if not isinstance(entry, str):
            return TargetSelectionFilter(provided=True, items=()), f"{matched_key} の要素はすべて文字列で指定してください"
        norm, err = normalize_target_rel_path(entry, project_root=project_root, allow_dot=allow_dot)
        if err is not None or norm is None:
            return TargetSelectionFilter(provided=True, items=()), err or f"{matched_key} のパスが不正です"
        if norm not in seen:
            seen.add(norm)
            normalized_items.append(norm)

    return TargetSelectionFilter(provided=True, items=tuple(normalized_items)), None

@dataclass(frozen=True)
class ReorganizeOptionValue:
    """ペイロードから抽出された階層構造・ファイル名変更許可設定を保持する。"""

    provided: bool = False
    allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE

    def to_dict(self) -> Dict[str, object]:
        return {
            "provided": self.provided,
            "allow_reorganize": self.allow_reorganize,
        }

def extract_allow_reorganize_option(
    payload: Dict[str, object],
    *,
    default: bool = DEFAULT_ALLOW_REORGANIZE,
    required: bool = False,
    keys: Tuple[str, ...] = ALLOW_REORGANIZE_PAYLOAD_KEYS,
) -> Tuple[ReorganizeOptionValue, Optional[str]]:
    """ペイロードから階層構造・ファイル名変更許可フラグを抽出・検証し、(ReorganizeOptionValue, エラー文言)を返す。"""
    matched_key: Optional[str] = None
    raw_value: object = None
    for key in keys:
        if key in payload and payload.get(key) is not None:
            matched_key = key
            raw_value = payload.get(key)
            break

    default_flag = default if isinstance(default, bool) else DEFAULT_ALLOW_REORGANIZE
    if matched_key is None:
        if required:
            key_label = keys[0] if keys else "allow_reorganize"
            return (
                ReorganizeOptionValue(provided=False, allow_reorganize=default_flag),
                f"{key_label} を真偽値で指定してください",
            )
        return ReorganizeOptionValue(provided=False, allow_reorganize=default_flag), None

    if not isinstance(raw_value, bool):
        return (
            ReorganizeOptionValue(provided=True, allow_reorganize=default_flag),
            f"{matched_key} を真偽値で指定してください",
        )

    return ReorganizeOptionValue(provided=True, allow_reorganize=raw_value), None

def parse_optional_bool_query_param(
    raw_value: Optional[str],
    *,
    name: str = "allow_reorganize",
) -> Tuple[Optional[bool], Optional[str]]:
    """クエリ文字列の真偽値パラメータを検証・変換する。"""
    if raw_value is None or not raw_value.strip():
        return None, None
    low = raw_value.strip().lower()
    if low in ("true", "1", "yes", "on"):
        return True, None
    if low in ("false", "0", "no", "off"):
        return False, None
    return None, f"{name} を真偽値で指定してください"

def resolve_bridge_allow_reorganize(bridge: Any) -> bool:
    """ブリッジまたは状態マネージャから現在の階層構造・ファイル名変更許可フラグを安全に取得する。"""
    getter = getattr(bridge, "get_allow_reorganize", None)
    if callable(getter):
        val = getter()
        if isinstance(val, bool):
            return val
    binding_manager = getattr(bridge, "_binding_manager", None)
    bm_getter = getattr(binding_manager, "get_allow_reorganize", None)
    if callable(bm_getter):
        val = bm_getter()
        if isinstance(val, bool):
            return val
    return DEFAULT_ALLOW_REORGANIZE
