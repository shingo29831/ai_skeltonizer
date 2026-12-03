"""Module: @role: Google AI Studio手動Run・Ctrl+Enter送信時の要約+プロンプト挿入・再送信JS生成モジュール群および公開ファサードを提供する。"""

from .detection import build_monitor_run_prompt_detection_js
from .handlers import build_monitor_run_prompt_handlers_js
from .intercept import build_monitor_run_prompt_intercept_js
from .targets import build_monitor_run_prompt_targets_js

def build_monitor_run_prompt_js() -> str:
    """手動RunクリックおよびCtrl+Enter押下時の要約+プロンプト自動挿入・検証・再送信ハンドラのJSコードを生成する。"""
    return (
        build_monitor_run_prompt_detection_js()
        + build_monitor_run_prompt_intercept_js()
        + build_monitor_run_prompt_handlers_js()
    )

__all__ = [
    "build_monitor_run_prompt_detection_js",
    "build_monitor_run_prompt_handlers_js",
    "build_monitor_run_prompt_intercept_js",
    "build_monitor_run_prompt_js",
    "build_monitor_run_prompt_targets_js",
]
