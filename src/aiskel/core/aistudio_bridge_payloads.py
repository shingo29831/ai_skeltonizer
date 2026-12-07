"""Module: @role: ローカルHTTPブリッジのOrigin検証・tab_id検証・選択対象パス正規化・再編成設定抽出を提供する。"""
import re
from pathlib import Path, PurePosixPath
from typing import Any, Dict, List, Mapping, Optional, Set, Tuple
from urllib.parse import urlsplit

from ..prompt_constraints import (
    OrganizeOptions,
    extract_organize_options_from_mapping,
    resolve_organize_options,
)
from .aistudio_bridge_mode_payloads import (
    APP_MODE_PAYLOAD_KEYS,
    build_mode_switch_response,
    extract_app_mode_option,
    extract_mode_cycle_step,
    extract_optional_bool_option,
    parse_optional_app_mode_query_param,
    resolve_bridge_mode,
    resolve_bridge_mode_status,
)
from .aistudio_bridge_version import (
    AUTO_VERSION_ENABLED_PAYLOAD_KEYS,
    VERSION_FILE_PATH_PAYLOAD_KEYS,
    build_auto_version_status,
    build_auto_version_summary_fields,
    extract_auto_version_update_payload,
    invalidate_bridge_auto_version_cache,
    resolve_bridge_auto_version_status,
)

DEFAULT_ALLOW_REORGANIZE = False
MAX_SELECTED_TARGET_ITEMS = 5000
ALLOW_REORGANIZE_PAYLOAD_KEYS: Tuple[str, ...] = ("allow_reorganize",)
ORGANIZE_OPTIONS_PAYLOAD_KEYS: Tuple[str, ...] = ("allow_split", "allow_rename", "allow_move")
SELECTED_FILES_PAYLOAD_KEYS: Tuple[str, ...] = ("selected_files", "target_files")
ALLOWED_EXTENSION_SCHEMES = frozenset({"chrome-extension", "moz-extension", "edge-extension"})
ALLOWED_CHAT_HOSTS = frozenset({"aistudio.google.com", "gemini.google.com"})
DEFAULT_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"
_TARGET_PATH_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]")

def is_allowed_origin(origin: Optional[str], allow_missing: bool = False) -> bool:
    """OriginヘッダがGoogle AI Studio / Geminiまたはブラウザ拡張機能に厳密一致するか判定する。"""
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
        return (parsed.hostname or "").lower() in ALLOWED_CHAT_HOSTS and parsed.port in (None, 443)

    if scheme in ALLOWED_EXTENSION_SCHEMES:
        return bool(parsed.netloc)

    return False

def normalize_new_chat_url(raw_url: object) -> str:
    """new_chat_urlがGoogle AI Studio / GeminiのHTTPS URLであるか検証・正規化する。"""
    new_chat_url = str(raw_url or DEFAULT_NEW_CHAT_URL).strip()
    parsed = urlsplit(new_chat_url)
    if (
        parsed.scheme.lower() != "https"
        or parsed.username is not None
        or parsed.password is not None
        or (parsed.hostname or "").lower() not in ALLOWED_CHAT_HOSTS
        or parsed.port not in (None, 443)
    ):
        return DEFAULT_NEW_CHAT_URL
    return new_chat_url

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
    raw_url = payload.get("tab_url")
    url_str = raw_url.strip() if isinstance(raw_url, str) else ""
    if not url_str:
        binding_url = binding_manager.get_info().get("tab_url")
        url_str = binding_url.strip() if isinstance(binding_url, str) else ""
    if url_str and (urlsplit(url_str).hostname or "").lower() == "gemini.google.com":
        return ("gemini", "google gemini")
    return ("google ai studio", "aistudio")

class TargetSelectionFilter:
    """リクエストペイロードから抽出された選択対象候補一覧を保持する。"""

    def __init__(self, provided: bool = False, items: Tuple[str, ...] = ()) -> None:
        self.provided = provided
        self.items = items

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, TargetSelectionFilter):
            return NotImplemented
        return self.provided == other.provided and self.items == other.items

    def __repr__(self) -> str:
        return f"TargetSelectionFilter(provided={self.provided!r}, items={self.items!r})"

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

class ReorganizeOptionValue:
    """ペイロードから抽出された階層構造・ファイル名変更許可設定を保持する。"""

    def __init__(self, provided: bool = False, allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE) -> None:
        self.provided = provided
        self.allow_reorganize = allow_reorganize

    def __eq__(self, other: object) -> bool:
        if not isinstance(other, ReorganizeOptionValue):
            return NotImplemented
        return self.provided == other.provided and self.allow_reorganize == other.allow_reorganize

    def __repr__(self) -> str:
        return f"ReorganizeOptionValue(provided={self.provided!r}, allow_reorganize={self.allow_reorganize!r})"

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

def resolve_bridge_organize_options(bridge: Any) -> Optional[OrganizeOptions]:
    """ブリッジまたは状態マネージャから現在の自動整理オプション設定を安全に取得する。"""
    getter = getattr(bridge, "get_organize_options", None)
    if callable(getter):
        val = getter()
        if isinstance(val, OrganizeOptions):
            return val
    binding_manager = getattr(bridge, "_binding_manager", None)
    bm_getter = getattr(binding_manager, "get_organize_options", None)
    if callable(bm_getter):
        val = bm_getter()
        if isinstance(val, OrganizeOptions):
            return val
    return None

def extract_organize_options_payload(
    payload: Mapping[str, object],
    *,
    default_allow_reorganize: Optional[bool] = None,
    flat_keys: Tuple[str, ...] = ORGANIZE_OPTIONS_PAYLOAD_KEYS,
) -> Tuple[Optional[OrganizeOptions], Optional[str]]:
    """ペイロードからネスト形式またはフラット形式の自動整理オプションを抽出・検証する。"""
    return extract_organize_options_from_mapping(
        payload,
        default_allow_reorganize=default_allow_reorganize,
        flat_keys=flat_keys,
    )

def parse_optional_organize_options_query_params(
    query: Mapping[str, List[str]],
    *,
    default_allow_reorganize: Optional[bool] = None,
) -> Tuple[Optional[OrganizeOptions], Optional[str]]:
    """クエリパラメータから自動整理オプション(allow_split/allow_rename/allow_move)を抽出・検証する。"""
    parsed: Dict[str, Optional[bool]] = {}
    any_provided = False
    for key in ORGANIZE_OPTIONS_PAYLOAD_KEYS:
        raw_val = (query.get(key) or [None])[0]
        val, err = parse_optional_bool_query_param(raw_val, name=key)
        if err is not None:
            return None, err
        if val is not None:
            any_provided = True
        parsed[key] = val
    if not any_provided:
        return None, None
    return resolve_organize_options(
        allow_split=parsed["allow_split"],
        allow_rename=parsed["allow_rename"],
        allow_move=parsed["allow_move"],
        allow_reorganize=default_allow_reorganize,
    ), None

def extract_app_mode_option(
    payload: Mapping[str, object],
    *,
    required: bool = False,
    keys: Tuple[str, ...] = APP_MODE_PAYLOAD_KEYS,
) -> Tuple[Optional[str], Optional[str]]:
    """ペイロードから動作モード指定を抽出・検証し、(正規化済みモード, エラー文言)を返す。"""
    matched_raw: object = None
    found_non_empty = False
    for key in keys:
        if key not in payload:
            continue
        candidate = payload.get(key)
        if candidate is None:
            continue
        if isinstance(candidate, str) and not candidate.strip():
            continue
        matched_raw = candidate
        found_non_empty = True
        break

    if not found_non_empty:
        if required:
            return None, f"動作モードを指定してください ({', '.join(list_app_modes())})"
        return None, None

    try:
        return validate_app_mode(matched_raw), None  # type: ignore[arg-type]
    except ValueError as e:
        return None, str(e)

def parse_optional_app_mode_query_param(
    raw_value: Optional[str],
    *,
    name: str = "mode",
) -> Tuple[Optional[str], Optional[str]]:
    """クエリ文字列の動作モードパラメータを検証・正規化する。"""
    if raw_value is None or not raw_value.strip():
        return None, None
    try:
        return validate_app_mode(raw_value), None
    except ValueError as e:
        return None, f"{name}: {e}"

def extract_mode_cycle_step(
    payload: Mapping[str, object],
    *,
    default: int = 1,
) -> Tuple[int, Optional[str]]:
    """サイクル切替ペイロードからstep整数またはdirection(prev/next等)を抽出・検証する。"""
    if "step" in payload and payload.get("step") is not None:
        raw_step = payload.get("step")
        if isinstance(raw_step, bool) or not isinstance(raw_step, int):
            return default, "step は整数で指定してください"
        return raw_step, None

    if "direction" in payload and payload.get("direction") is not None:
        raw_dir = payload.get("direction")
        if not isinstance(raw_dir, str) or not raw_dir.strip():
            return default, "direction は 'prev' または 'next' で指定してください"
        step_val = _CYCLE_DIRECTION_STEPS.get(raw_dir.strip().lower())
        if step_val is None:
            return default, "direction は 'prev' または 'next' で指定してください"
        return step_val, None

    return default, None

def extract_optional_bool_option(
    payload: Mapping[str, object],
    key: str,
    *,
    default: bool = True,
) -> Tuple[bool, Optional[str]]:
    """ペイロード内の任意真偽値オプションを検証・抽出する。"""
    if key not in payload or payload.get(key) is None:
        return default, None
    raw_val = payload.get(key)
    if not isinstance(raw_val, bool):
        return default, f"{key} を真偽値で指定してください"
    return raw_val, None

def resolve_bridge_mode(bridge: Any) -> str:
    """ブリッジまたは状態マネージャから現在の動作モードを安全に取得する。"""
    getter = getattr(bridge, "get_current_mode", None)
    if callable(getter):
        val = getter()
        if isinstance(val, (AppMode, str)) and is_supported_app_mode(val):
            return validate_app_mode(val)
    binding_manager = getattr(bridge, "_binding_manager", None)
    bm_getter = getattr(binding_manager, "get_current_mode", None)
    if callable(bm_getter):
        val = bm_getter()
        if isinstance(val, (AppMode, str)) and is_supported_app_mode(val):
            return validate_app_mode(val)
    return DEFAULT_APP_MODE

def resolve_bridge_mode_status(bridge: Any) -> Dict[str, object]:
    """ブリッジまたは状態マネージャから現在の動作モード詳細辞書を安全に構築して返す。"""
    raw_status: Optional[Dict[str, object]] = None
    getter = getattr(bridge, "get_mode_status", None)
    if callable(getter):
        candidate = getter()
        if isinstance(candidate, dict):
            raw_status = dict(candidate)
    if raw_status is None:
        binding_manager = getattr(bridge, "_binding_manager", None)
        bm_getter = getattr(binding_manager, "get_mode_status", None)
        if callable(bm_getter):
            candidate = bm_getter()
            if isinstance(candidate, dict):
                raw_status = dict(candidate)

    current_raw = raw_status.get("current_mode") if raw_status is not None else None
    if isinstance(current_raw, (AppMode, str)) and is_supported_app_mode(current_raw):
        current_mode = validate_app_mode(current_raw)
    else:
        current_mode = resolve_bridge_mode(bridge)

    modes = (
        raw_status["modes"]
        if raw_status is not None and isinstance(raw_status.get("modes"), list)
        else [get_app_mode_info(item) for item in SUPPORTED_APP_MODES]
    )
    supported = (
        raw_status["supported_modes"]
        if raw_status is not None and isinstance(raw_status.get("supported_modes"), list)
        else list(SUPPORTED_APP_MODES)
    )
    label = (
        raw_status["mode_label"]
        if raw_status is not None and isinstance(raw_status.get("mode_label"), str)
        else APP_MODE_LABELS.get(current_mode, current_mode)
    )
    return {
        "ok": True,
        "mode": current_mode,
        "current_mode": current_mode,
        "mode_label": label,
        "supported_modes": supported,
        "modes": modes,
    }

def build_mode_switch_response(
    bridge: Any,
    updated_info: Mapping[str, object],
    *,
    include_prompt: bool = True,
    pattern: object = None,
) -> Tuple[int, Dict[str, object]]:
    """モード更新後の最新状態辞書にモード一覧および選択中モードのプロンプト情報を統合して返す。"""
    if pattern is not None and not isinstance(pattern, str):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "pattern は文字列で指定してください",
        }

    response: Dict[str, object] = dict(updated_info)
    response.setdefault("ok", True)
    raw_current = response.get("current_mode") or response.get("mode")
    if isinstance(raw_current, (AppMode, str)) and is_supported_app_mode(raw_current):
        current_mode = validate_app_mode(raw_current)
    else:
        current_mode = resolve_bridge_mode(bridge)

    response["mode"] = current_mode
    response["current_mode"] = current_mode
    response.setdefault("mode_label", APP_MODE_LABELS.get(current_mode, current_mode))
    response.setdefault("supported_modes", list(SUPPORTED_APP_MODES))
    response.setdefault("modes", [get_app_mode_info(item) for item in SUPPORTED_APP_MODES])

    if not include_prompt:
        return int(HTTPStatus.OK), response

    prompt_getter = getattr(bridge, "get_prompt_payload", None)
    if not callable(prompt_getter):
        return int(HTTPStatus.OK), response

    pattern_str = pattern.strip() if isinstance(pattern, str) and pattern.strip() else "default"
    try:
        prompt_status, prompt_body = prompt_getter(pattern_str, mode=current_mode)
    except TypeError:
        # 旧シグネチャのテストダブルがmode引数未対応時、既定モードの場合のみmodeなしで取得する
        if current_mode != DEFAULT_APP_MODE:
            return int(HTTPStatus.OK), response
        try:
            prompt_status, prompt_body = prompt_getter(pattern_str)
        except TypeError:
            return int(HTTPStatus.OK), response

    if prompt_status != int(HTTPStatus.OK):
        if isinstance(prompt_body, dict):
            return prompt_status, dict(prompt_body)
        return prompt_status, {"ok": False, "message": "プロンプトの取得に失敗しました"}

    if isinstance(prompt_body, dict):
        if "prompt" in prompt_body:
            response["prompt"] = prompt_body["prompt"]
        if "pattern" in prompt_body:
            response["pattern"] = prompt_body["pattern"]
        for extra_key in ("slides_json_path", "slides_html_path", "available_patterns", "organize_options"):
            if extra_key in prompt_body:
                response[extra_key] = prompt_body[extra_key]
    return int(HTTPStatus.OK), response
