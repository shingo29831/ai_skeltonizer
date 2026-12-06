"""Module: @role: 拡張機能ポップアップのDOM参照・実行状態バナー・メッセージ通信ヘルパーのJSスニペットを生成する。"""
import json

from aiskel.core.client_scripts import load_extension_script
from aiskel.mode_config import DEFAULT_APP_MODE, SUPPORTED_APP_MODES, get_app_mode_info
from aiskel.version_config import DEFAULT_AUTO_VERSION_ENABLED, DEFAULT_VERSION_FILE_PATH

ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize"
ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty"
APP_MODE_STORAGE_KEY = "aiskel_app_mode"
APP_MODE_DIRTY_KEY = "aiskel_app_mode_dirty"
AUTO_VERSION_ENABLED_STORAGE_KEY = "aiskel_auto_version_enabled"
AUTO_VERSION_PATH_STORAGE_KEY = "aiskel_auto_version_path"
AUTO_VERSION_DIRTY_KEY = "aiskel_auto_version_dirty"

def build_popup_state_js() -> str:
    """DOM要素参照・状態変数・コマンド実行バナー表示・Runtime通信ヘルパーJSを返す。"""
    reorg_storage_key_literal = json.dumps(ALLOW_REORGANIZE_STORAGE_KEY)
    reorg_dirty_key_literal = json.dumps(ALLOW_REORGANIZE_DIRTY_KEY)
    mode_storage_key_literal = json.dumps(APP_MODE_STORAGE_KEY)
    mode_dirty_key_literal = json.dumps(APP_MODE_DIRTY_KEY)
    default_mode_literal = json.dumps(DEFAULT_APP_MODE)
    default_modes_literal = json.dumps(
        [get_app_mode_info(mode) for mode in SUPPORTED_APP_MODES],
        ensure_ascii=False,
    )
    av_enabled_key_literal = json.dumps(AUTO_VERSION_ENABLED_STORAGE_KEY)
    av_path_key_literal = json.dumps(AUTO_VERSION_PATH_STORAGE_KEY)
    av_dirty_key_literal = json.dumps(AUTO_VERSION_DIRTY_KEY)
    default_av_enabled_literal = json.dumps(bool(DEFAULT_AUTO_VERSION_ENABLED))
    default_av_path_literal = json.dumps(DEFAULT_VERSION_FILE_PATH)
    return load_extension_script(
        "popup_state.js",
        replacements={
            "__ALLOW_REORGANIZE_STORAGE_KEY__": reorg_storage_key_literal,
            "__ALLOW_REORGANIZE_DIRTY_KEY__": reorg_dirty_key_literal,
            "__APP_MODE_STORAGE_KEY__": mode_storage_key_literal,
            "__APP_MODE_DIRTY_KEY__": mode_dirty_key_literal,
            "__DEFAULT_APP_MODE__": default_mode_literal,
            "__DEFAULT_APP_MODES__": default_modes_literal,
            "__AUTO_VERSION_ENABLED_STORAGE_KEY__": av_enabled_key_literal,
            "__AUTO_VERSION_PATH_STORAGE_KEY__": av_path_key_literal,
            "__AUTO_VERSION_DIRTY_KEY__": av_dirty_key_literal,
            "__DEFAULT_AUTO_VERSION_ENABLED__": default_av_enabled_literal,
            "__DEFAULT_VERSION_FILE_PATH__": default_av_path_literal,
        },
    )
