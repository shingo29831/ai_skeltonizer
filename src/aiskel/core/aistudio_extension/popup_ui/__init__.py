"""Module: @role: Google AI Studio拡張機能ポップアップUIのHTML・スクリプト生成モジュール群および公開ファサードを提供する。"""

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

def build_popup_js() -> str:
    """拡張機能ポップアップでAI Studioタブ一覧を取得・選択・紐づけ制御するスクリプトを生成する。"""
    return (
        build_popup_state_js()
        + build_popup_tabs_js()
        + build_popup_controls_js()
    )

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
