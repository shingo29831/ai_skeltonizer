"""Module: @role: 拡張機能Background Service Workerのタブ紐づけ・引き継ぎ制御JS互換取得を提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .network import read_extension_source_asset

def build_background_binding_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("background_binding_handlers.js")

def build_background_handoff_handlers_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("background_handoff_handlers.js")

def build_background_state_sync_js() -> str:
    """静的Background Service Worker(background.js)を返す互換ヘルパー。"""
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("background_state_sync.js")
