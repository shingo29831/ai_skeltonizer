"""Module: @role: AI Studioタブ紐づけUIの状態描画およびイベントハンドラ統合のJSファイルを読み込む。"""
from .aistudio_tab_binding_candidates_script import build_tab_binding_candidates_render_js
from .aistudio_tab_binding_handlers_script import build_tab_binding_ui_handlers_js
from .client_scripts import load_client_script

def build_tab_binding_ui_state_render_js() -> str:
    """状態に応じたUIレンダリング関数および経過時間インジケータ更新のJSコードを返す。"""
    return (
        load_client_script("tab_binding/ui_state_head.js")
        + build_tab_binding_candidates_render_js()
        + load_client_script("tab_binding/ui_state_tail.js")
    )

def build_tab_binding_ui_render_js() -> str:
    """状態に応じたUIレンダリング関数および各種ボタン・入力イベントハンドラのJSコードを返す。"""
    return build_tab_binding_ui_state_render_js() + build_tab_binding_ui_handlers_js()
