"""Module: @role: AI Studioタブ紐づけUIのコマンド送信・設定変更および各種ボタン操作イベントハンドラのJSファイルを読み込む。"""
from .aistudio_tab_binding_candidates_script import build_tab_binding_candidates_handlers_js
from .client_scripts import load_client_script

def build_tab_binding_ui_handlers_js() -> str:
    """タブ紐づけUIのコマンド実行・自動タブ上限更新および各種DOMイベントリスナー登録のJSコードを返す。"""
    return (
        load_client_script("tab_binding/ui_handlers_head.js")
        + build_tab_binding_candidates_handlers_js()
        + load_client_script("tab_binding/ui_handlers_tail.js")
    )
