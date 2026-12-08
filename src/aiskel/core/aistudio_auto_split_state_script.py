"""Module: @role: 自動分割・階層整理モードの状態永続化・許可設定解決・UI要約・送信ペイロード生成のクライアントJSを生成する。"""
from .client_scripts import load_client_script

def build_auto_split_state_js() -> str:
    """自動分割/階層整理の状態管理・貼付実行・リクエストペイロード生成のJSコード群を返す。"""
    return load_client_script("auto_split/state.js")
