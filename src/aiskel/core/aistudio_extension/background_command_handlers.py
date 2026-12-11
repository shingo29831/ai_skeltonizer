"""Module: @role: 拡張機能Background Service WorkerのメッセージハンドラJS互換取得を提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .network import read_extension_source_asset

_BACKGROUND_COMMAND_HANDLER_ASSETS = (
    "background_command_handlers.js",
    "background_config_handlers.js",
    "background_mode_reorg_handlers.js",
    "background_auto_version_handlers.js",
    "background_intent_handlers.js",
    "background_prompt_handlers.js",
)

def load_fallback_background_command_handlers_js() -> str:
    """静的ソース不在時のフォールバック用に分割ハンドラJSアセットを結合して返す。"""
    return "\n".join(load_extension_script(name) for name in _BACKGROUND_COMMAND_HANDLER_ASSETS)

def build_background_command_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    # 静的ソース不在時は未展開background.jsテンプレートではなく該当ハンドラアセットを返す
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_fallback_background_command_handlers_js()
