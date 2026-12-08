"""Module: @role: 自動Run送信前のGemini向けDOM判定・可視性判定・送信/停止/マイクボタン解決のJS関数群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_autorun_checks_target_gemini_js() -> str:
    """Gemini向けの自動Runコンテキスト判定・可視判定・ボタン解決JS関数群を生成する。"""
    return load_client_script("monitor_autorun/checks_target_gemini.js").rstrip("\n") + "\n\n"

__all__ = ["build_monitor_autorun_checks_target_gemini_js"]
