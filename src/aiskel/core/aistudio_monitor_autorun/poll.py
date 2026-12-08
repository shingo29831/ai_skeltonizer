"""Module: @role: 貼付後のRunボタン待機ポーリング・送信前ターン整理および自動RunスケジューリングのJS関数群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_autorun_poll_js() -> str:
    """貼付後のRun送信待機ポーリング・ターン削除連携・スケジューリング処理のJS関数群を生成する。"""
    return load_client_script("monitor_autorun/poll.js").rstrip("\n") + "\n\n"
