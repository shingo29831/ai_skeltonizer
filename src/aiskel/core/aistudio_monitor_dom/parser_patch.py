"""Module: @role: Google AI Studio応答のパッチ構文完結性検証・引き継ぎXML処理・停止合図検知のJSヘルパー群を生成する。"""
import json

from ..aistudio_prompts import PATCH_HANDOFF_STOP_SIGNAL, STOP_SIGNALS
from ..client_scripts import render_client_script

def build_monitor_dom_parser_patch_js() -> str:
    """パッチ構文検証・引き継ぎXML抽出/除去・停止合図検知を行うJSヘルパー関数群を返す。"""
    stop_signal_literal = json.dumps(PATCH_HANDOFF_STOP_SIGNAL)
    stop_signals_literal = json.dumps(list(STOP_SIGNALS))
    rendered = render_client_script(
        "monitor_dom/parser_patch.js",
        replacements={
            "__HANDOFF_STOP_SIGNAL__": stop_signal_literal,
            "__HANDOFF_STOP_SIGNALS__": stop_signals_literal,
        },
    )
    return rendered.rstrip("\n") + "\n\n"
