"""Module: @role: ブラウザ側での自動階層整理モード開始・進行・プロンプト送信スクリプトの公開ファサードを提供する。"""

from .aistudio_auto_organize_advance_script import build_auto_organize_advance_js
from .aistudio_auto_organize_prompt_script import build_auto_organize_prompt_js
from .aistudio_auto_organize_start_script import build_auto_organize_start_js

def build_auto_organize_js() -> str:
    """ブラウザlocalStorage保持による自動階層整理モード開始・進行・プロンプト制御スクリプトを返す。"""
    return (
        build_auto_organize_start_js()
        + build_auto_organize_advance_js()
        + build_auto_organize_prompt_js()
    )
