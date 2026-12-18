"""Module: @role: アプリケーション動作モード（coding/slide等）の定義・検証・循環切替および設定読込を担当する。"""
import json
import re
from enum import Enum
from pathlib import Path
from typing import Dict, Optional, Tuple, Union

from .command_config import (
    DEFAULT_ALLOW_ALL_COMMANDS,
    load_allow_all_commands_from_meta,
    save_allow_all_commands_to_config,
)
from .write_path_policy_loader import iter_meta_config_files as _iter_meta_config_files, tomllib as _tomllib

class AppMode(str, Enum):
    """アプリケーション全体で扱う動作モード種別を定義する。"""

    CODING = "coding"
    SLIDE = "slide"

DEFAULT_APP_MODE: str = AppMode.CODING.value
SUPPORTED_APP_MODES: Tuple[str, ...] = tuple(mode.value for mode in AppMode)
APP_MODE_LABELS: Dict[str, str] = {
    AppMode.CODING.value: "コーディング",
    AppMode.SLIDE.value: "スライド作成",
}
_APP_MODE_KEYS: Tuple[str, ...] = (
    "app_mode",
    "default_mode",
    "mode",
    "aiskel_mode",
)

def validate_app_mode(raw_mode: Union[AppMode, str, None]) -> str:
    """動作モード指定を正規化・検証し、不正時はValueErrorを送出する。"""
    if isinstance(raw_mode, AppMode):
        return raw_mode.value
    if not isinstance(raw_mode, str):
        raise ValueError("動作モードは文字列で指定してください")
    normalized = raw_mode.strip().lower()
    if not normalized or normalized not in SUPPORTED_APP_MODES:
        raise ValueError(
            f"未対応の動作モードです: {raw_mode} (有効値: {', '.join(SUPPORTED_APP_MODES)})"
        )
    return normalized

def normalize_app_mode(
    raw_mode: object,
    *,
    default: Union[AppMode, str] = DEFAULT_APP_MODE,
) -> str:
    """空値時はデフォルトモードへフォールバックしつつ動作モードを検証・正規化する。"""
    valid_default = validate_app_mode(default)
    if raw_mode is None:
        return valid_default
    if isinstance(raw_mode, str) and not raw_mode.strip():
        return valid_default
    return validate_app_mode(raw_mode)  # type: ignore[arg-type]

def is_supported_app_mode(raw_mode: object) -> bool:
    """指定された値がサポート済みの動作モードか判定する。"""
    try:
        validate_app_mode(raw_mode)  # type: ignore[arg-type]
        return True
    except ValueError:
        return False

def list_app_modes() -> Tuple[str, ...]:
    """サポートされている動作モード名一覧を定義順で返す。"""
    return SUPPORTED_APP_MODES

def get_app_mode_info(mode: Union[AppMode, str]) -> Dict[str, str]:
    """指定動作モードの識別子と表示用ラベル辞書を返す。"""
    valid_mode = validate_app_mode(mode)
    return {
        "mode": valid_mode,
        "label": APP_MODE_LABELS.get(valid_mode, valid_mode),
    }

def cycle_app_mode(current_mode: Union[AppMode, str, None], step: int = 1) -> str:
    """動作モード一覧上で現在モードからstep分だけ循環移動した次のモードを返す。"""
    if not isinstance(step, int) or isinstance(step, bool):
        raise ValueError("step は整数で指定してください")
    normalized = normalize_app_mode(current_mode, default=DEFAULT_APP_MODE)
    current_idx = SUPPORTED_APP_MODES.index(normalized)
    next_idx = (current_idx + step) % len(SUPPORTED_APP_MODES)
    return SUPPORTED_APP_MODES[next_idx]

def _extract_mode_from_mapping(data: dict) -> Optional[str]:
    for key in _APP_MODE_KEYS:
        if key in data and isinstance(data[key], str):
            candidate = data[key].strip().lower()
            if candidate in SUPPORTED_APP_MODES:
                return candidate
    return None

def load_default_mode_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> str:
    """ai_meta等の設定ファイルから初期動作モードを取得する（未設定時はcoding）。"""
    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            content = target.read_text(encoding="utf-8").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    mode = _extract_mode_from_mapping(data)
                    if mode is not None:
                        return mode
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    mode = _extract_mode_from_mapping(data)
                    if mode is not None:
                        return mode
                continue
            except Exception:
                continue

        for key in _APP_MODE_KEYS:
            pattern = re.compile(
                rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*([\"']?)([a-zA-Z0-9_-]+)\1[ \t]*(?:[#;].*)?$",
                re.MULTILINE | re.IGNORECASE,
            )
            match = pattern.search(content)
            if match:
                candidate = match.group(2).strip().lower()
                if candidate in SUPPORTED_APP_MODES:
                    return candidate

    return DEFAULT_APP_MODE

def validate_allow_all_commands(raw_value: object) -> bool:
    """任意コマンド全実行モード設定値を真偽値として検証する。"""
    if not isinstance(raw_value, bool):
        raise ValueError("allow_all_commands を真偽値で指定してください")
    return raw_value
