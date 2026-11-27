"""Module: @role: Google AI Studioの自動Run送信・貼付反映判定・フォールバック制御を行うクライアントJavaScript生成モジュールの公開ファサードを提供する。"""

from .checks import build_monitor_autorun_checks_js
from .poll import build_monitor_autorun_poll_js
from .submit import build_monitor_autorun_submit_js

def build_monitor_autorun_js() -> str:
    """自動Runタイマー管理・貼付反映検証・Ctrl+Enterフォールバック処理のJS関数群を生成する。"""
    return (
        build_monitor_autorun_checks_js()
        + build_monitor_autorun_submit_js()
        + build_monitor_autorun_poll_js()
    )

__all__ = [
    "build_monitor_autorun_checks_js",
    "build_monitor_autorun_js",
    "build_monitor_autorun_poll_js",
    "build_monitor_autorun_submit_js",
]
