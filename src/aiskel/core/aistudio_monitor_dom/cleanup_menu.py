"""Module: @role: Google AI Studioのターンオプションメニュー操作・CDKオーバーレイ制御・Delete項目探索のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_cleanup_menu_js() -> str:
    """ターンオプションボタン探索・ホバー・CDKメニュー制御・Delete項目検索を行うJSヘルパー群を返す。"""
    return load_client_script("monitor_dom/cleanup_menu.js").rstrip("\n") + "\n\n"
