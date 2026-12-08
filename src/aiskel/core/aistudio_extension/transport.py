"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけおよび引き継ぎ通信アダプタJSを提供する。"""
from .handoff_transport import build_extension_handoff_transport_js
from .network import read_extension_source_asset

def build_extension_binding_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけ通信アダプタJSを返す。"""
    return read_extension_source_asset("binding_transport.js")

__all__ = [
    "build_extension_binding_transport_js",
    "build_extension_handoff_transport_js",
]
