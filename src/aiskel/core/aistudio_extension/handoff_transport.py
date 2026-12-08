"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタJSを提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .network import read_extension_source_asset

def build_extension_handoff_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタJSを返す。"""
    # 静的ソースはcontent/配下、フォールバック用client_scriptsは直下配置のため段階読込
    try:
        return read_extension_source_asset("content/handoff_transport.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("handoff_transport.js")
