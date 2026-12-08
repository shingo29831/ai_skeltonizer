"""Module: @role: 自動Runの送信可否判定・Runボタン押下・Ctrl+Enterネイティブ送信フォールバックのJS関数群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_autorun_submit_js() -> str:
    """送信可否判定・Runボタン押下・OSネイティブCtrl+Enterフォールバック処理のJS関数群を生成する。"""
    return load_client_script("monitor_autorun/submit.js").rstrip("\n") + "\n\n"
