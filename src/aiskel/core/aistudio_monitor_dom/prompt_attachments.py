"""Module: @role: Google AI Studioのプロンプト入力テキスト・添付チップ解析・読込状態判定および入力スナップショット構築のJSヘルパー群を生成する。"""

import json
from typing import Tuple

from ..client_scripts import load_client_script, render_client_script

INVISIBLE_PROMPT_CHARS_JS_PATTERN: str = r"[\u00AD\u200B-\u200F\u2060\uFEFF]"
KNOWN_GEMINI_PROMPT_PLACEHOLDERS: Tuple[str, ...] = (
    "Gemini に相談",
    "Geminiに相談",
    "Ask Gemini",
    "Gemini へのプロンプトを入力",
    "Enter a prompt here",
)

def build_standalone_placeholder_match_js(
    el_var: str = "el",
    text_var: str = "rawText",
    indent: str = "    ",
) -> str:
    """isPlaceholderOnlyInputText未定義時でも同等のプレースホルダ判定を行うJS本体を生成する。"""
    known_js = json.dumps(list(KNOWN_GEMINI_PROMPT_PLACEHOLDERS), ensure_ascii=False)
    rendered = render_client_script(
        "monitor_dom/prompt_standalone_placeholder.js",
        replacements={
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
            "__TEXT_VAR__": text_var,
            "__EL_VAR__": el_var,
            "__KNOWN_GEMINI_PROMPT_PLACEHOLDERS__": known_js,
        },
    )
    return "".join(f"{indent}{line}\n" for line in rendered.splitlines())

def build_monitor_dom_prompt_attachments_js() -> str:
    """プロンプト入力テキスト取得・添付チップ解析・読込状態判定・入力スナップショット構築のJSヘルパー群を返す。"""
    known_placeholders_js = json.dumps(list(KNOWN_GEMINI_PROMPT_PLACEHOLDERS), ensure_ascii=False)
    input_text_js = render_client_script(
        "monitor_dom/prompt_input_text.js",
        replacements={
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
            "__KNOWN_GEMINI_PROMPT_PLACEHOLDERS__": known_placeholders_js,
        },
    )
    attachments_js = load_client_script("monitor_dom/prompt_attachments.js")
    return input_text_js.rstrip("\n") + "\n\n" + attachments_js.rstrip("\n") + "\n\n"

__all__ = [
    "INVISIBLE_PROMPT_CHARS_JS_PATTERN",
    "KNOWN_GEMINI_PROMPT_PLACEHOLDERS",
    "build_monitor_dom_prompt_attachments_js",
    "build_standalone_placeholder_match_js",
]
