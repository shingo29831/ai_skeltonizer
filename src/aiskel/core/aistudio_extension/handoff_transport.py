"""Module: @role: Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタJSを生成する。"""
from aiskel.core.client_scripts import load_extension_script

def build_extension_handoff_transport_js() -> str:
    """Chrome/Edge/Firefox拡張機能Content Script用の新規タブ引き継ぎ通信アダプタを生成する。"""
    return load_extension_script("handoff_transport.js")
