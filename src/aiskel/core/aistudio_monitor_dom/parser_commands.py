"""Module: @role: Google AI Studio応答テキストからのaiskel c / applyコマンド抽出・検証のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_parser_commands_js() -> str:
    """aiskel cコマンドおよびaiskel aコマンドの抽出・判定を行うJSヘルパー関数群を返す。"""
    return load_client_script("monitor_dom/parser_commands.js").rstrip("\n") + "\n\n"
