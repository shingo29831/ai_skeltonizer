"""Module: @role: スレッド単位の要約プロンプトパターン保持・取得・キャッシュ・チャット欄挿入を行うクライアントJavaScriptを生成する。"""

from aiskel.core.client_scripts import load_client_script

def build_monitor_binding_summary_js() -> str:
    """スレッド別プロンプトパターン管理と要約+プロンプト取得・挿入のJSコード群を返す。"""
    return load_client_script("monitor_binding/summary_prompt.js")
