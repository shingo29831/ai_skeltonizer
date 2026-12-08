"""Module: @role: 拡張機能Background Service WorkerのメッセージハンドラJS互換取得を提供する。"""
from .network import read_extension_source_asset

def build_background_command_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    return read_extension_source_asset("background.js")
