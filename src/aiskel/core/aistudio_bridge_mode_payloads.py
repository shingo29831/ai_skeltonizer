"""Module: @role: ローカルHTTPブリッジの動作モード検証・循環切替ステップ抽出・状態構築および切替応答生成を提供する。"""
from http import HTTPStatus
from typing import Any, Dict, Mapping, Optional, Tuple

from ..mode_config import (
    APP_MODE_LABELS,
    DEFAULT_APP_MODE,
    SUPPORTED_APP_MODES,
    AppMode,
    get_app_mode_info,
    is_supported_app_mode,
    list_app_modes,
    validate_app_mode,
)

APP_MODE_PAYLOAD_KEYS: Tuple[str, ...] = ("mode", "current_mode", "app_mode")
_CYCLE_DIRECTION_STEPS: Dict[str, int] = {
    "next": 1,
    "right": 1,
    "forward": 1,
    "prev": -1,
    "previous": -1,
    "left": -1,
    "back": -1,
    "backward": -1,
}

__all__ = [
    "APP_MODE_PAYLOAD_KEYS",
    "build_mode_switch_response",
    "extract_app_mode_option",
    "extract_mode_cycle_step",
    "extract_optional_bool_option",
    "parse_optional_app_mode_query_param",
    "resolve_bridge_mode",
    "resolve_bridge_mode_status",
]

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
