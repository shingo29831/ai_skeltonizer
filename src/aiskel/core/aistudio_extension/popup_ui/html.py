"""Module: @role: Google AI Studio拡張機能ポップアップのHTML構造およびCSSスタイル定義を生成する。"""

from aiskel.core.client_scripts import load_extension_css, load_extension_html

def build_popup_css() -> str:
    """拡張機能ツールバーアイコン用ポップアップのCSSスタイル定義を返す。"""
    return load_extension_css("popup.css")

def build_popup_html() -> str:
    """拡張機能ツールバーアイコン用のタブ選択・紐づけポップアップHTMLを生成する。"""
    popup_css = build_popup_css().rstrip("\r\n")
    return load_extension_html(
        "popup.html",
        replacements={"__POPUP_CSS__": popup_css},
    )
