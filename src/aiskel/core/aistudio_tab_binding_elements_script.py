"""Module: @role: AI Studio / Geminiタブ紐づけUIのTrusted Types安全なShadow DOM要素構築およびマウント制御のクライアントJavaScriptを生成する。"""
from .aistudio_tab_binding_candidates_script import build_tab_binding_candidates_dom_js
from .aistudio_tab_binding_css_script import build_tab_binding_ui_css_js
from .client_scripts import load_client_script

def build_tab_binding_ui_dom_js() -> str:
    """Trusted Types安全なShadow DOM要素構築・マウント制御・最小化管理のJSコードを返す。"""
    return (
        load_client_script("tab_binding/ui_elements_head.js").rstrip("\n")
        + "\n\n"
        + build_tab_binding_ui_css_js().rstrip("\n")
        + "\n\n"
        + load_client_script("tab_binding/ui_elements_mid.js").rstrip("\n")
        + "\n\n"
        + build_tab_binding_candidates_dom_js().rstrip("\n")
        + "\n\n"
        + load_client_script("tab_binding/ui_elements_tail.js").rstrip("\n")
        + "\n\n"
    )
