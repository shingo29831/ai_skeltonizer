"""Module: @role: Google AI Studioの応答テキスト収集・ターン署名生成・MarkdownシリアライズのJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_response_js() -> str:
    """応答テキスト収集・ターン署名生成・DOMのMarkdownシリアライズを行うJSヘルパー関数群を返す。"""
    return load_client_script("monitor_dom/response.js").rstrip("\n") + "\n\n"
