"""Module: @role: Google AI StudioのThoughtsターン・消費済みaiskel c応答ターンの削除オーケストレーションおよび統合JSヘルパー生成を担当する。"""

from ..client_scripts import load_client_script
from .cleanup_menu import build_monitor_dom_cleanup_menu_js
from .cleanup_targets import build_monitor_dom_cleanup_targets_js

def _build_cleanup_execution_js() -> str:
    """ホバーメニュー経由の単体/順次ターン削除オーケストレーションを行うJS関数群を返す。"""
    return load_client_script("monitor_dom/cleanup_execution.js").rstrip("\n") + "\n\n"

def build_monitor_dom_cleanup_js() -> str:
    """Thoughtsターン・aiskel c応答ターンの判定およびホバーメニュー経由Delete削除を行うJSヘルパー群を返す。"""
    return (
        build_monitor_dom_cleanup_targets_js()
        + build_monitor_dom_cleanup_menu_js()
        + _build_cleanup_execution_js()
    )
