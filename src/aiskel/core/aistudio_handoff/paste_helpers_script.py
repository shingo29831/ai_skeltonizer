"""Module: @role: プロンプト貼付時のテキスト正規化照合・Quill入力補完・対象検証のクライアントJavaScriptを生成する。"""

from ..aistudio_monitor_dom.prompt_attachments import (
    INVISIBLE_PROMPT_CHARS_JS_PATTERN,
    build_standalone_placeholder_match_js,
)
from ..client_scripts import render_client_script

def build_handoff_paste_helpers_js() -> str:
    """テキスト照合・Quill入力補完・Gemini新UI同期判定のJSヘルパー関数群を返す。"""
    return render_client_script(
        "handoff/paste_helpers.js",
        {
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
            "    /* __STANDALONE_PLACEHOLDER_MATCH_JS__ */\n": build_standalone_placeholder_match_js(
                el_var="el",
                text_var="rawText",
            ),
        },
    )
