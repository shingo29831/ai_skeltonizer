"""Module: @role: エラー詳細の表示とワンクリックコピーを提供するShadow DOM隔離パネルのクライアントJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_error_notice_ui_js() -> str:
    """エラー詳細の表示とワンクリックコピーを提供するShadow DOM隔離パネルのスクリプトを返す。"""
    return load_client_script("monitor/error_notice.js")
