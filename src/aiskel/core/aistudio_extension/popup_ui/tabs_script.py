"""Module: @role: 拡張機能ポップアップのAI Studioタブ一覧操作JS互換取得を提供する。"""
from ..network import read_extension_source_asset

def build_popup_tabs_js() -> str:
    """静的ポップアップスクリプト(popup.js)を返す互換ヘルパー。"""
    return read_extension_source_asset("popup.js")
