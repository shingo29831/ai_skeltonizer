"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能ポップアップUI(HTML/JS)の公開ファサードを提供する。"""

from .popup_ui import (
    build_popup_controls_js,
    build_popup_html,
    build_popup_js,
    build_popup_state_js,
    build_popup_tabs_js,
)

__all__ = [
    "build_popup_html",
    "build_popup_js",
    "build_popup_state_js",
    "build_popup_tabs_js",
    "build_popup_controls_js",
]
