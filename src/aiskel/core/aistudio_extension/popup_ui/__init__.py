"""Module: @role: Google AI Studio拡張機能ポップアップUIのHTML・スクリプト読込モジュール群および公開ファサードを提供する。"""

from .controls_script import build_popup_controls_js
from .html import build_popup_css, build_popup_html
from .state_script import (
    ALLOW_REORGANIZE_DIRTY_KEY,
    ALLOW_REORGANIZE_STORAGE_KEY,
    APP_MODE_DIRTY_KEY,
    APP_MODE_STORAGE_KEY,
    AUTO_VERSION_DIRTY_KEY,
    AUTO_VERSION_ENABLED_STORAGE_KEY,
    AUTO_VERSION_PATH_STORAGE_KEY,
    build_popup_state_js,
)
from .tabs_script import build_popup_tabs_js
from ..network import read_extension_source_asset

def build_popup_js() -> str:
    """静的ファイル(extensions/aistudio_bridge/popup.js)のポップアップスクリプトを返す。"""
    return read_extension_source_asset("popup.js")

__all__ = [
    "ALLOW_REORGANIZE_DIRTY_KEY",
    "ALLOW_REORGANIZE_STORAGE_KEY",
    "APP_MODE_DIRTY_KEY",
    "APP_MODE_STORAGE_KEY",
    "AUTO_VERSION_DIRTY_KEY",
    "AUTO_VERSION_ENABLED_STORAGE_KEY",
    "AUTO_VERSION_PATH_STORAGE_KEY",
    "build_popup_css",
    "build_popup_html",
    "build_popup_js",
    "build_popup_state_js",
    "build_popup_tabs_js",
    "build_popup_controls_js",
]
