"""Module: @role: Google AI StudioのThoughtsターン・消費済みaiskel c応答ターンの識別および削除対象収集のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_cleanup_targets_js() -> str:
    """Thoughtsターン・消費済みaiskel c応答ターンの判定および削除対象収集を行うJSヘルパー群を返す。"""
    return load_client_script("monitor_dom/cleanup_targets.js").rstrip("\n") + "\n\n"
