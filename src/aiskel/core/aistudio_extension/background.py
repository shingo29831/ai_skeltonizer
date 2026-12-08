"""Module: @role: Google AI Studio拡張機能のBackground Service Worker用JavaScriptを提供する。"""
from typing import Optional

from .network import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    read_extension_source_asset,
)

def build_background_js(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """静的ファイル(extensions/aistudio_bridge/background.js)のService Workerコードを返す。"""
    _ = (host, port, token)
    return read_extension_source_asset("background.js")
