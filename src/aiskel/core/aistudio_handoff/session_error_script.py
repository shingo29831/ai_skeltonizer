"""Module: @role: 自動適用エラー再送・終端適用通知・未出力結果処理のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_handoff_error_js() -> str:
    """自動適用エラーのチャット再送・終端適用通知・未出力タスク結果処理のJSコード群を返す。"""
    return load_client_script("handoff/session_error.js")
