"""Module: @role: 自動分割・階層整理モードの終端自動適用結果処理・次対象進行・エラー再試行送信のクライアントJSを生成する。"""
from .client_scripts import load_client_script

def build_auto_split_retry_js() -> str:
    """自動分割/階層整理の終端適用結果処理およびリトライ指示送信のJSコード群を返す。"""
    return load_client_script("auto_split/retry.js")
