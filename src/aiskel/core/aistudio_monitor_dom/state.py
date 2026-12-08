"""Module: @role: Google AI StudioのDOM可視性・推論状態・Runボタン・スレッドURL/アカウント判定のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script
from .state_gemini import build_monitor_dom_state_gemini_js
from .state_scroll import build_monitor_dom_state_scroll_js

def build_monitor_dom_state_js() -> str:
    """DOM可視性・推論状態・スレッドURL・アカウント判定を行うJSヘルパー関数群を返す。"""
    return (
        load_client_script("monitor_dom/state_core.js").rstrip("\n")
        + "\n\n"
        + build_monitor_dom_state_scroll_js()
        + load_client_script("monitor_dom/state_account.js").rstrip("\n")
        + "\n\n"
        + build_monitor_dom_state_gemini_js()
    )
