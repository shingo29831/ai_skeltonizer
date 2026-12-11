"""Module: @role: ローカルブリッジHTTPサーバーのGETおよびPOST各APIエンドポイント処理の公開ファサードを提供する。"""
from .aistudio_bridge_handler_get import handle_bridge_get_request
from .aistudio_bridge_handler_post import handle_bridge_post_request

__all__ = [
    "handle_bridge_get_request",
    "handle_bridge_post_request",
]
