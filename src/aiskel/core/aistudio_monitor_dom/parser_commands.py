"""Module: @role: Google AI Studio応答テキストからのaiskel探索コマンド（c/deps/find/refs/outline）およびapplyコマンド抽出・検証のJSヘルパー群を生成する。"""
import json

from ..aistudio_command_tokens import (
    COPY_SUBCOMMANDS,
    EXPLORE_SUBCOMMANDS,
    _SUBCOMMAND_BOOL_FLAGS,
    _SUBCOMMAND_VALUE_FLAGS,
)
from ..client_scripts import render_client_script

def build_monitor_dom_parser_commands_js() -> str:
    """aiskel探索コマンド（c/deps/find/refs/outline）およびaiskel aコマンドの抽出・判定を行うJSヘルパー関数群を返す。"""
    bool_flags_map = {kind: sorted(flags) for kind, flags in _SUBCOMMAND_BOOL_FLAGS.items()}
    value_flags_map = {kind: sorted(flags) for kind, flags in _SUBCOMMAND_VALUE_FLAGS.items()}
    rendered = render_client_script(
        "monitor_dom/parser_commands.js",
        replacements={
            "__COPY_SUBCOMMANDS__": json.dumps(list(COPY_SUBCOMMANDS)),
            "__EXPLORE_SUBCOMMANDS__": json.dumps(list(EXPLORE_SUBCOMMANDS)),
            "__SUBCOMMAND_BOOL_FLAGS__": json.dumps(bool_flags_map),
            "__SUBCOMMAND_VALUE_FLAGS__": json.dumps(value_flags_map),
        },
    )
    return rendered.rstrip("\n") + "\n\n"
