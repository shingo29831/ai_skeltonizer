"""Module: @role: プロンプト入力欄へのテキスト貼付およびQuill/contenteditableフォールバック反映のJSヘルパーを生成する。"""

from ..client_scripts import render_client_script
from .prompt_attachments import INVISIBLE_PROMPT_CHARS_JS_PATTERN

def build_monitor_dom_prompt_paste_js() -> str:
    """プロンプト入力欄へテキストを貼り付け同期イベントを発火するJSヘルパー関数を返す。"""
    rendered = render_client_script(
        "monitor_dom/prompt_paste.js",
        replacements={
            "__INVISIBLE_PROMPT_CHARS_JS_PATTERN__": INVISIBLE_PROMPT_CHARS_JS_PATTERN,
        },
    )
    return rendered.rstrip("\n") + "\n\n"

__all__ = ["build_monitor_dom_prompt_paste_js"]
