"""Module: @role: 推論完了時の未出力通知およびパッチ・探索引き継ぎ送信のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_handoff_dispatch_js() -> str:
    """パッチ未出力通知とパッチ・探索引き継ぎリクエスト送信のJSコード群を返す。"""
    return (
        load_client_script("handoff/session_dispatch_helpers.js")
        + load_client_script("handoff/session_dispatch.js")
    )
