"""Module: @role: Google AI Studio拡張機能ポップアップの静的HTML/CSSアセット読込を提供する。"""
import re

from ..network import read_extension_source_asset

def build_popup_css() -> str:
    """拡張機能ツールバーアイコン用ポップアップのCSSスタイル定義を返す。"""
    popup_html = read_extension_source_asset("popup.html")
    match = re.search(r"<style>\s*([\s\S]*?)\s*</style>", popup_html, flags=re.IGNORECASE)
    if match:
        return match.group(1) + "\n"
    return read_extension_source_asset("popup.css")

def build_popup_html() -> str:
    """拡張機能ツールバーアイコン用のタブ選択・紐づけポップアップHTMLを返す。"""
    return read_extension_source_asset("popup.html")
