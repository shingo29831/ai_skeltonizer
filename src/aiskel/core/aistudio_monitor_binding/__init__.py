"""Module: @role: Google AI Studioタブ紐づけ同期・要約プロンプト挿入・UIイベント結線JS生成モジュール群および公開ファサードを提供する。"""

from aiskel.core.aistudio_monitor_binding.events import build_monitor_binding_events_js
from aiskel.core.aistudio_monitor_binding.summary_prompt import build_monitor_binding_summary_js
from aiskel.core.aistudio_monitor_binding.sync import build_monitor_binding_sync_js

def build_monitor_binding_js() -> str:
    """タブ紐づけ状態同期・自動バインド・バインドUIイベント接続処理のJSコードを生成する。"""
    return (
        build_monitor_binding_summary_js()
        + build_monitor_binding_sync_js()
        + build_monitor_binding_events_js()
    )

__all__ = [
    "build_monitor_binding_events_js",
    "build_monitor_binding_js",
    "build_monitor_binding_summary_js",
    "build_monitor_binding_sync_js",
]
