"""Module: @role: Google AI Studioのコンポーザ解決・Runボタン探索・入力要素探索および自動貼付操作のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script
from .prompt_paste import build_monitor_dom_prompt_paste_js

def build_monitor_dom_prompt_composer_js() -> str:
    """コンポーザ解決・Runボタン探索・入力要素探索・送信可否判定および自動貼付を行うJSヘルパー群を返す。"""
    return (
        load_client_script("monitor_dom/prompt_composer.js").rstrip("\n")
        + "\n\n"
        + build_monitor_dom_prompt_paste_js()
    )

__all__ = [
    "build_monitor_dom_prompt_composer_js",
    "build_monitor_dom_prompt_paste_js",
]
