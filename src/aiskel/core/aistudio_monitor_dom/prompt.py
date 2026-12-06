"""Module: @role: Google AI Studioのプロンプト入力欄・添付チップ解析・コンポーザ解決・貼付操作のJSヘルパー群を生成する公開ファサードを提供する。"""

from .prompt_attachments import build_monitor_dom_prompt_attachments_js
from .prompt_composer import build_monitor_dom_prompt_composer_js
from .prompt_paste import build_monitor_dom_prompt_paste_js

def build_monitor_dom_prompt_js() -> str:
    """プロンプト入力欄・添付チップ解析・コンポーザ解決・自動貼付を行うJSヘルパー関数群を返す。"""
    return (
        build_monitor_dom_prompt_attachments_js()
        + build_monitor_dom_prompt_composer_js()
    )

__all__ = [
    "build_monitor_dom_prompt_attachments_js",
    "build_monitor_dom_prompt_composer_js",
    "build_monitor_dom_prompt_js",
    "build_monitor_dom_prompt_paste_js",
]
