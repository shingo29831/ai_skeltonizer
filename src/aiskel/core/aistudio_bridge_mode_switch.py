"""Module: @role: ローカルHTTPブリッジの動作モード変更・循環切替ハンドラを提供する。"""
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from ..mode_config import list_app_modes
from .aistudio_bridge_types import (
    build_mode_switch_response,
    extract_app_mode_option,
    extract_mode_cycle_step,
    extract_optional_bool_option,
)

__all__ = [
    "handle_cycle_mode",
    "handle_set_mode",
]

def _extract_response_options(
    payload: Dict[str, object],
) -> Tuple[bool, Optional[str], Optional[Tuple[int, Dict[str, object]]]]:
    include_prompt, inc_err = extract_optional_bool_option(payload, "include_prompt", default=True)
    if inc_err is not None:
        return True, None, (
            int(HTTPStatus.BAD_REQUEST),
            {
                "ok": False,
                "message": inc_err,
                "supported_modes": list(list_app_modes()),
            },
        )
    raw_pattern = payload.get("pattern")
    if raw_pattern is not None and not isinstance(raw_pattern, str):
        return True, None, (
            int(HTTPStatus.BAD_REQUEST),
            {
                "ok": False,
                "message": "pattern は文字列で指定してください",
            },
        )
    return include_prompt, raw_pattern, None

def _apply_mode_update(
    bridge: Any,
    method_name: str,
    arg_value: object,
    *,
    as_keyword: Optional[str] = None,
    include_prompt: bool,
    pattern: Optional[str],
    unsupported_message: str,
) -> Tuple[int, Dict[str, object]]:
    for target in (bridge, getattr(bridge, "_binding_manager", None)):
        updater = getattr(target, method_name, None)
        if not callable(updater):
            continue
        updated_info = updater(**{as_keyword: arg_value}) if as_keyword else updater(arg_value)
        return build_mode_switch_response(
            bridge,
            updated_info,
            include_prompt=include_prompt,
            pattern=pattern,
        )
    return int(HTTPStatus.NOT_IMPLEMENTED), {
        "ok": False,
        "message": unsupported_message,
    }

def handle_set_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """リクエストで指定された動作モードを検証・設定し、最新状態とモード別プロンプトを返す。"""
    valid_mode, mode_err = extract_app_mode_option(payload, required=True)
    if mode_err is not None or valid_mode is None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": mode_err or "動作モードが不正です",
            "supported_modes": list(list_app_modes()),
        }
    include_prompt, raw_pattern, opt_err = _extract_response_options(payload)
    if opt_err is not None:
        return opt_err
    return _apply_mode_update(
        bridge,
        "set_current_mode",
        valid_mode,
        include_prompt=include_prompt,
        pattern=raw_pattern,
        unsupported_message="動作モード変更に対応していないブリッジです",
    )

def handle_cycle_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在設定されている動作モードをstepまたはdirection指定で循環切替し、最新状態とモード別プロンプトを返す。"""
    step, step_err = extract_mode_cycle_step(payload, default=1)
    if step_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": step_err,
            "supported_modes": list(list_app_modes()),
        }
    include_prompt, raw_pattern, opt_err = _extract_response_options(payload)
    if opt_err is not None:
        return opt_err
    return _apply_mode_update(
        bridge,
        "cycle_mode",
        step,
        as_keyword="step",
        include_prompt=include_prompt,
        pattern=raw_pattern,
        unsupported_message="動作モード切替に対応していないブリッジです",
    )
