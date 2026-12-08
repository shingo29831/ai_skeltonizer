"""Module: @role: クライアント側コマンド実行追跡・サーバー側実行状態マージ・実行中高頻度ポーリングのJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_monitor_execution_js() -> str:
    """実行中コマンドの状態追跡・サーバー状態抽出・1秒ポーリング制御のJSコード群を返す。"""
    return load_client_script("monitor/execution.js")
