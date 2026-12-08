"""Module: @role: Google AI Studio / Geminiの認証・アカウント確定・モデル選択・初期ロード・送信可否を診断するJSヘルパー群を生成する公開ファサードを提供する。"""

from ..client_scripts import render_client_script
from .prompt_attachments import (
    INVISIBLE_PROMPT_CHARS_JS_PATTERN,
    build_standalone_placeholder_match_js,
)
from .readiness_checks import build_monitor_dom_readiness_checks_js

def build_monitor_dom_readiness_js() -> str:
    """認証・アカウント確定・モデル読込・初期化・送信可否を診断するJSヘルパー関数群を返す。"""
    standalone_match_js = build_standalone_placeholder_match_js(
        el_var="el", text_var="rawText"
    ).rstrip("\n")
    readiness_js = render_client_script(
        "monitor_dom/readiness.js",
        replacements={
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
            "    /* __STANDALONE_PLACEHOLDER_MATCH_JS__ */": standalone_match_js,
        },
    )
    return build_monitor_dom_readiness_checks_js() + readiness_js.rstrip("\n") + "\n\n"

__all__ = [
    "build_monitor_dom_readiness_checks_js",
    "build_monitor_dom_readiness_js",
]
