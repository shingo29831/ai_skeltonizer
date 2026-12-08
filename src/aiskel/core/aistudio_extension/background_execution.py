"""Module: @role: 拡張機能Background Service Workerの実行状態追跡JS互換取得を提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .network import read_extension_source_asset

def build_background_execution_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    # 静的ソース不在時は未展開background.jsテンプレートではなく実行追跡アセットを返す
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("background_execution.js")
