"""Module: @role: Google AI Studio拡張機能ポップアップの静的HTML/CSSアセット読込を提供する。"""
import re

from aiskel.core.client_scripts import load_extension_asset

from ..network import read_extension_source_asset

_POPUP_CSS_PLACEHOLDER = "__POPUP_CSS__"

def _load_standalone_popup_css() -> str:
    try:
        css = read_extension_source_asset("popup.css", allow_package_fallback=False)
    except FileNotFoundError:
        return load_extension_asset("popup.css")
    if css.strip() and _POPUP_CSS_PLACEHOLDER not in css:
        return css
    return load_extension_asset("popup.css")

def _build_fallback_popup_html() -> str:
    """静的ソース不在時にclient_scripts/extension配下のHTML/CSSアセットからpopup.htmlを展開する。"""
    css = load_extension_asset("popup.css").rstrip("\r\n")
    return load_extension_asset("popup.html", replacements={_POPUP_CSS_PLACEHOLDER: css})

def build_popup_css() -> str:
    """拡張機能ツールバーアイコン用ポップアップのCSSスタイル定義を返す。"""
    # popup.htmlのインラインstyleを正本として優先抽出し、未展開・不在時のみ単体CSSへフォールバックする
    try:
        popup_html = read_extension_source_asset("popup.html", allow_package_fallback=False)
    except FileNotFoundError:
        popup_html = ""
    if popup_html:
        match = re.search(r"<style>\s*([\s\S]*?)\s*</style>", popup_html, flags=re.IGNORECASE)
        if match:
            extracted = match.group(1).strip()
            # 未展開テンプレートのプレースホルダをCSSとして誤返却しない
            if extracted and _POPUP_CSS_PLACEHOLDER not in extracted:
                return extracted + "\n"
    return _load_standalone_popup_css()

def build_popup_html() -> str:
    """拡張機能ツールバーアイコン用のタブ選択・紐づけポップアップHTMLを返す。"""
    # 静的ソース不在時は未置換テンプレート誤返却を防ぐためCSSプレースホルダを展開して返す
    try:
        popup_html = read_extension_source_asset("popup.html", allow_package_fallback=False)
    except FileNotFoundError:
        return _build_fallback_popup_html()
    if _POPUP_CSS_PLACEHOLDER in popup_html:
        return popup_html.replace(_POPUP_CSS_PLACEHOLDER, _load_standalone_popup_css().rstrip("\r\n"))
    return popup_html
