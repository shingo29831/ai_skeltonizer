"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタJSを提供する。"""
from .network import read_extension_source_asset

def build_extension_handoff_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタJSを返す。"""
    return read_extension_source_asset("handoff_transport.js")
