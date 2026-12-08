"""Module: @role: ブラウザ側でのai_meta/config.json設定推論モード開始・状態管理・自動送信・エラーリトライ制御のJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_config_infer_js() -> str:
    """ブラウザlocalStorage保持による設定ファイル推論モード制御スクリプトを返す。"""
    return load_client_script("monitor/config_infer.js")
