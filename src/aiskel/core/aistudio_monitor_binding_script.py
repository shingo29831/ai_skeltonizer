"""Module: @role: Google AI Studioタブとローカルブリッジ間の紐づけ同期・自動紐づけ・手動要約プロンプト挿入制御を行うクライアントJavaScriptコード生成の公開ファサードを提供する。"""

from aiskel.core.aistudio_monitor_binding import (
    build_monitor_binding_events_js,
    build_monitor_binding_js as _build_monitor_binding_js,
    build_monitor_binding_summary_js,
    build_monitor_binding_sync_js,
)

def build_monitor_binding_js() -> str:
    """タブ紐づけ状態同期・自動バインド・バインドUIイベント接続処理のJSコードを生成する。"""
    return _build_monitor_binding_js()

__all__ = [
    "build_monitor_binding_events_js",
    "build_monitor_binding_js",
    "build_monitor_binding_summary_js",
    "build_monitor_binding_sync_js",
]
