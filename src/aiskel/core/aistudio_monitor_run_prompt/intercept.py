"""Module: @role: 手動送信インターセプト時の要約+プロンプト非同期取得・挿入検証・Runボタン有効化待機と再送信のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script
from .targets import build_monitor_run_prompt_targets_js

def build_monitor_run_prompt_intercept_js() -> str:
    """Runボタン送信可否判定・有効化ポーリング・要約+プロンプト取得および再送信フローのJSコード群を返す。"""
    return build_monitor_run_prompt_targets_js() + load_client_script("monitor_run_prompt/intercept.js")
