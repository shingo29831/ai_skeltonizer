"""Module: @role: プロンプト入力欄への汎用待機貼付・反映検証および要約プロンプト挿入のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script
from .paste_helpers_script import build_handoff_paste_helpers_js

def build_handoff_paste_js() -> str:
    """待機貼付エンジン・テキスト照合・要約プロンプト挿入のJSコード群を返す。"""
    return (
        load_client_script("handoff/paste_state.js")
        + build_handoff_paste_helpers_js()
        + load_client_script("handoff/paste_engine.js")
    )
