"""Module: @role: Google AI Studio推論完了時の応答検証ディスパッチを行うクライアントJavaScriptコードを生成する。"""

from .client_scripts import load_client_script

def build_monitor_verify_execute_js() -> str:
    """推論完了時の応答検証ディスパッチ(executeResponseVerification)のJSコードを生成する。"""
    return load_client_script("monitor/verify_execute.js")
