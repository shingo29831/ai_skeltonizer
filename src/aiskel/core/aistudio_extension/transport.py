"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけおよび引き継ぎ通信アダプタJSを提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .handoff_transport import build_extension_handoff_transport_js
from .network import read_extension_source_asset

def build_extension_binding_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけ通信アダプタJSを返す。"""
    # 静的ソースはcontent/配下、フォールバック用client_scriptsは直下配置のため段階読込
    try:
        return read_extension_source_asset("content/binding_transport.js", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_script("binding_transport.js")

__all__ = [
    "build_extension_binding_transport_js",
    "build_extension_handoff_transport_js",
]
