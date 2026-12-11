"""Module: @role: クライアント側コマンド実行追跡・AI実行内容インテント結線・コマンド承認制御のJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_monitor_execution_js() -> str:
    """実行中コマンドの状態追跡・AI実行内容インテント結線・コマンド承認制御のJSコード群を返す。"""
    parts = [
        load_client_script("monitor/execution.js").rstrip("\r\n"),
        load_client_script("monitor/execution_intent.js").rstrip("\r\n"),
        load_client_script("monitor/execution_approval.js").rstrip("\r\n"),
    ]
    return "\n\n".join(part for part in parts if part) + "\n"
