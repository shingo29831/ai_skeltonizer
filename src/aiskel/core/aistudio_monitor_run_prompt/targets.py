"""Module: @role: 手動送信インターセプト時のコンポーザ・入力欄・送信ボタン要素解決および送信可否判定のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_monitor_run_prompt_targets_js() -> str:
    """コンポーザルート・入力要素・Runボタン解決と送信可否判定のJSコード群を返す。"""
    return load_client_script("monitor_run_prompt/targets.js")
