"""Module: @role: 拡張機能ポップアップのストレージキー定数および静的JS互換取得を提供する。"""
from ..network import read_extension_source_asset

ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize"
ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty"
APP_MODE_STORAGE_KEY = "aiskel_app_mode"
APP_MODE_DIRTY_KEY = "aiskel_app_mode_dirty"
AUTO_VERSION_ENABLED_STORAGE_KEY = "aiskel_auto_version_enabled"
AUTO_VERSION_PATH_STORAGE_KEY = "aiskel_auto_version_path"
AUTO_VERSION_DIRTY_KEY = "aiskel_auto_version_dirty"

def build_popup_state_js() -> str:
    """静的ポップアップスクリプト(popup.js)を返す互換ヘルパー。"""
    return read_extension_source_asset("popup.js")
