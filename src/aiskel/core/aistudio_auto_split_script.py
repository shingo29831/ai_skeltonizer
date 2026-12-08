"""Module: @role: ブラウザ側での自動分割対象ファイル保持・順次実行・次ファイル移行・適用失敗リトライ制御のJavaScriptを生成する。"""
from .aistudio_auto_split_retry_script import build_auto_split_retry_js
from .aistudio_auto_split_state_script import build_auto_split_state_js
from .client_scripts import load_client_script

def build_auto_split_js() -> str:
    """ブラウザlocalStorage保持による自動分割モード制御スクリプトを返す。"""
    state_js = build_auto_split_state_js()
    dispatch_js = load_client_script("auto_split/dispatch.js")
    retry_js = build_auto_split_retry_js()
    storage_js = load_client_script("auto_split/storage.js")
    return state_js + dispatch_js + retry_js + storage_js
