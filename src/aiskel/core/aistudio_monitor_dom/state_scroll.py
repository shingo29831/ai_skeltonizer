"""Module: @role: Google AI Studio / Geminiのチャット領域スクロールコンテナ探索と最下部スクロール制御のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_state_scroll_js() -> str:
    """チャット領域の垂直スクロールコンテナ探索と最下部スクロール制御を行うJSヘルパー関数群を返す。"""
    return load_client_script("monitor_dom/state_scroll.js").rstrip("\n") + "\n\n"
