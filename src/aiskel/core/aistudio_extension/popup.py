"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能ポップアップUI(HTML/JS)の公開ファサードを提供する。"""

from .popup_ui import (
    ALLOW_REORGANIZE_DIRTY_KEY,
    ALLOW_REORGANIZE_STORAGE_KEY,
    APP_MODE_DIRTY_KEY,
    APP_MODE_STORAGE_KEY,
    AUTO_VERSION_DIRTY_KEY,
    AUTO_VERSION_ENABLED_STORAGE_KEY,
    AUTO_VERSION_PATH_STORAGE_KEY,
    build_popup_controls_js,
    build_popup_css,
    build_popup_html,
    build_popup_js,
    build_popup_state_js,
    build_popup_tabs_js,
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
