"""Module: @role: 自動Run送信前のタイマー解除・貼付反映確認およびスレッド整合検証のJS関数群と準備状態判定ファサードを提供する。"""

from ..aistudio_monitor_dom.prompt_attachments import (
    INVISIBLE_PROMPT_CHARS_JS_PATTERN,
    build_standalone_placeholder_match_js,
)
from ..client_scripts import render_client_script
from .checks_target import build_monitor_autorun_checks_target_js

def build_monitor_autorun_checks_js() -> str:
    """準備状態判定・タイマー管理・貼付反映検証・スレッド整合判定のJS関数群を生成する。"""
    standalone_placeholder_js = build_standalone_placeholder_match_js(
        el_var="el",
        text_var="cleanText",
    ).rstrip("\n")
    rendered = render_client_script(
        "monitor_autorun/checks.js",
        replacements={
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
            "__STANDALONE_PLACEHOLDER_MATCH_JS__": standalone_placeholder_js,
        },
    )
    return build_monitor_autorun_checks_target_js() + rendered.rstrip("\n") + "\n\n"

__all__ = [
    "build_monitor_autorun_checks_js",
    "build_monitor_autorun_checks_target_js",
]
