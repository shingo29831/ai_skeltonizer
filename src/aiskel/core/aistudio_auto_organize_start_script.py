"""Module: @role: ブラウザ側での自動階層整理モード開始・対象ディレクトリスキャン・初期状態登録のJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_auto_organize_start_js() -> str:
    """自動階層整理モードの開始検証・スキャン・初期状態登録を行うJS関数群を返す。"""
    return load_client_script("auto_organize/start.js")
