"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけおよび引き継ぎ通信アダプタJSを生成する。"""
from aiskel.core.client_scripts import load_extension_script

from .handoff_transport import build_extension_handoff_transport_js

def build_extension_binding_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用のタブ紐づけ通信アダプタを生成する。"""
    return load_extension_script("binding_transport.js")

__all__ = [
    "build_extension_binding_transport_js",
    "build_extension_handoff_transport_js",
]
