"""Module: @role: 入力欄および会話履歴内の既存aiskelプロンプト・要約バンドル重複判定とテキスト先頭挿入のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_monitor_run_prompt_detection_js() -> str:
    """要約+プロンプトの定数定義・既存マーカー検出・会話コンテキスト判定・入力欄先頭挿入のJSコード群を返す。"""
    return load_client_script("monitor_run_prompt/detection.js")
