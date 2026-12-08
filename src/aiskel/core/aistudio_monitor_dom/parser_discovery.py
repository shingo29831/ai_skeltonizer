"""Module: @role: Google AI Studioの2段階探索指示(<dirs>/<task>)抽出および探索フェーズコンテキスト判定のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_parser_discovery_js() -> str:
    """2段階探索ディレクティブ抽出・ターンテキスト整形・探索コンテキスト判定を行うJSヘルパー関数群を返す。"""
    return load_client_script("monitor_dom/parser_discovery.js").rstrip("\n") + "\n\n"
