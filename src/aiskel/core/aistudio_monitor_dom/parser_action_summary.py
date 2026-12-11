"""Module: @role: Google AI Studio応答からコードブロック外の修正理由・対象ファイル一覧・コミットメッセージを抽出するJSヘルパー群を生成する。"""
from ..client_scripts import render_client_script

def build_monitor_dom_parser_action_summary_js() -> str:
    """AI実行内容サマリー（修正理由・対象ファイル一覧・コミットメッセージ）抽出のJSヘルパー関数群を返す。"""
    rendered = render_client_script("monitor_dom/parser_action_summary.js")
    return rendered.rstrip("\n") + "\n\n"
