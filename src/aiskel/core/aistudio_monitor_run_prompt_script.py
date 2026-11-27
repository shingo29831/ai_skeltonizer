"""Module: @role: Runボタン手動送信・Ctrl+Enter送信前に要約+プロンプトを挿入・再送信するクライアントJavaScriptを生成する。"""

from .aistudio_monitor_run_prompt import build_monitor_run_prompt_detection_js, build_monitor_run_prompt_handlers_js, build_monitor_run_prompt_intercept_js
from .aistudio_monitor_run_prompt import build_monitor_run_prompt_js as _build_monitor_run_prompt_js

def build_monitor_run_prompt_js() -> str:
    """手動RunクリックおよびCtrl+Enter押下時の要約+プロンプト自動挿入・検証・再送信ハンドラのJSコードを生成する。"""
    return _build_monitor_run_prompt_js()

__all__ = [
    "build_monitor_run_prompt_detection_js",
    "build_monitor_run_prompt_handlers_js",
    "build_monitor_run_prompt_intercept_js",
    "build_monitor_run_prompt_js",
]
