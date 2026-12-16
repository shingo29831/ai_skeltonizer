"""Module: @role: AIの修正理由と対象ファイル一覧を画面中央に表示するShadow DOM隔離ポップアップのクライアントJavaScriptを生成する。"""

import json

from .client_scripts import load_client_asset, load_client_script, render_client_script

def build_intent_popup_ui_js() -> str:
    """AIの実行内容（修正理由・修正対象ファイル一覧）を画面中央に表示するShadow DOMポップアップのスクリプトを返す。"""
    css_text = load_client_asset("monitor/intent_popup.css")
    format_js = load_client_script("monitor/intent_popup_format.js").rstrip("\r\n") + "\n"
    popup_js = (
        render_client_script(
            "monitor/intent_popup.js",
            replacements={"'__INTENT_POPUP_CSS__'": json.dumps(css_text)},
        ).rstrip("\r\n")
        + "\n"
    )
    completion_js = load_client_script("monitor/completion_popup.js").rstrip("\r\n") + "\n"
    return format_js + popup_js + completion_js
