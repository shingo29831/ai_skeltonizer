"""Module: @role: Google AI Studio応答テキストからのaiskel cコマンド抽出・パッチ完結性検証・停止合図検知・AI実行内容サマリー抽出のJSヘルパー群を生成する公開ファサードを提供する。"""

from ..aistudio_prompts import PATCH_HANDOFF_STOP_SIGNAL, STOP_SIGNALS
from .parser_action_summary import build_monitor_dom_parser_action_summary_js
from .parser_commands import build_monitor_dom_parser_commands_js
from .parser_discovery import build_monitor_dom_parser_discovery_js
from .parser_patch import build_monitor_dom_parser_patch_js

__all__ = [
    'PATCH_HANDOFF_STOP_SIGNAL',
    'STOP_SIGNALS',
    'build_monitor_dom_parser_action_summary_js',
    'build_monitor_dom_parser_commands_js',
    'build_monitor_dom_parser_discovery_js',
    'build_monitor_dom_parser_js',
    'build_monitor_dom_parser_patch_js',
]

def build_monitor_dom_parser_js() -> str:
    """コマンド抽出・パッチ構文検出・AI実行内容サマリー抽出・引き継ぎ停止合図検知を行うJSヘルパー関数群を返す。"""
    return (
        build_monitor_dom_parser_patch_js()
        + build_monitor_dom_parser_action_summary_js()
        + build_monitor_dom_parser_commands_js()
        + build_monitor_dom_parser_discovery_js()
    )
