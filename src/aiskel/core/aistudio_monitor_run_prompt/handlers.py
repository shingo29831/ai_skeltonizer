"""Module: @role: Runボタンクリック・Ctrl+Enterキー押下イベントの捕捉・紐づけ状態判定・インターセプト分岐のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_monitor_run_prompt_handlers_js() -> str:
    """コンポーザ入力要素解決・タブ紐づけ判定・RunクリックおよびCtrl+EnterイベントハンドラのJSコード群を返す。"""
    return load_client_script("monitor_run_prompt/handlers.js")
