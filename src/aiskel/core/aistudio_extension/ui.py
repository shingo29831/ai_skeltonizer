"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能ポップアップUI(HTML/JS)および通信アダプタの公開ファサードを提供する。"""
from .options import (
    build_options_css,
    build_options_html,
    build_options_js,
)
from .popup import (
    ALLOW_REORGANIZE_DIRTY_KEY,
    ALLOW_REORGANIZE_STORAGE_KEY,
    APP_MODE_DIRTY_KEY,
    APP_MODE_STORAGE_KEY,
    AUTO_VERSION_DIRTY_KEY,
    AUTO_VERSION_ENABLED_STORAGE_KEY,
    AUTO_VERSION_PATH_STORAGE_KEY,
    build_popup_html,
    build_popup_js,
)
from .transport import (
    build_extension_binding_transport_js,
    build_extension_handoff_transport_js,
)
from ..aistudio_userscript_transport import (
    build_userscript_binding_transport_js,
    build_userscript_handoff_transport_js,
)

__all__ = [
    "ALLOW_REORGANIZE_DIRTY_KEY",
    "ALLOW_REORGANIZE_STORAGE_KEY",
    "APP_MODE_DIRTY_KEY",
    "APP_MODE_STORAGE_KEY",
    "AUTO_VERSION_DIRTY_KEY",
    "AUTO_VERSION_ENABLED_STORAGE_KEY",
    "AUTO_VERSION_PATH_STORAGE_KEY",
    "build_extension_binding_transport_js",
    "build_extension_handoff_transport_js",
    "build_userscript_binding_transport_js",
    "build_userscript_handoff_transport_js",
    "build_options_css",
    "build_options_html",
    "build_options_js",
    "build_popup_html",
    "build_popup_js",
]
