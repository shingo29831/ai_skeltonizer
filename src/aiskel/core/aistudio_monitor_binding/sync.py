"""Module: @role: Google AI Studioタブとローカルブリッジ間の紐づけ状態同期・自動紐づけ・外部タスク起動を行うクライアントJavaScriptを生成する。"""

from aiskel.core.client_scripts import load_client_script

def build_monitor_binding_sync_js() -> str:
    """タブ紐づけ状態同期・自動バインド判定・外部タスク引き継ぎ検知のJSコード群を返す。"""
    return load_client_script("monitor_binding/sync.js")
