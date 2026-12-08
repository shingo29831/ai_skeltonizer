"""Module: @role: Gemini (gemini.google.com) の会話DOM取得・応答文字数増加監視による生成中判定のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_state_gemini_js() -> str:
    """Geminiの会話ルート取得・応答文字数カウント・文字数増加監視による生成中判定JSヘルパーを返す。"""
    return load_client_script("monitor_dom/state_gemini.js").rstrip("\n") + "\n\n"
