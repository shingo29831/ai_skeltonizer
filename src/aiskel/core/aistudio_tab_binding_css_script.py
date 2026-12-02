"""Module: @role: AI Studioタブ紐づけUIのShadow DOM用CSSスタイル定義および適用処理のJSファイルを読み込む。"""
from .aistudio_tab_binding_candidates_script import build_tab_binding_candidates_css_js
from .client_scripts import load_client_script

def build_tab_binding_ui_css_js() -> str:
    """ページCSS干渉を防ぐShadow DOM用スタイル定義および適用処理のJSコードを返す。"""
    return (
        load_client_script("tab_binding/ui_css_head.js")
        + build_tab_binding_candidates_css_js()
        + load_client_script("tab_binding/ui_css_tail.js")
    )
