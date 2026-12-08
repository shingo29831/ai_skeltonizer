"""Module: @role: 拡張機能Background Service Workerのタブ紐づけ・引き継ぎ制御JS互換取得を提供する。"""
from .network import read_extension_source_asset

def build_background_binding_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    return read_extension_source_asset("background.js")

def build_background_handoff_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    return read_extension_source_asset("background.js")
