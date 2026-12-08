"""Module: @role: 自動Run送信前の送信ボタン/入力要素探索・認証/初期化状態判定のJS関数群を生成する。"""

from ..client_scripts import render_client_script
from .checks_target_gemini import build_monitor_autorun_checks_target_gemini_js

def build_monitor_autorun_checks_target_js() -> str:
    """自動Run送信前のターゲット解決・Ready判定・送信可否判定のJS関数群を生成する。"""
    rendered = render_client_script(
        "monitor_autorun/checks_target.js",
        replacements={
            "__CHECKS_TARGET_GEMINI_JS__": build_monitor_autorun_checks_target_gemini_js().rstrip("\n"),
        },
    )
    return rendered.rstrip("\n") + "\n\n"

__all__ = [
    "build_monitor_autorun_checks_target_gemini_js",
    "build_monitor_autorun_checks_target_js",
]
