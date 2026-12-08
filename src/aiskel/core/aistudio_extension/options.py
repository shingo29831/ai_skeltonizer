"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能設定画面(HTML/CSS/JS)の静的アセット読込を提供する。"""
from .network import read_extension_source_asset

__all__ = [
    "build_options_css",
    "build_options_html",
    "build_options_js",
]

def build_options_html() -> str:
    """拡張機能の設定画面用HTML(options.html)を返す。"""
    return read_extension_source_asset("options.html")

def build_options_css() -> str:
    """拡張機能の設定画面用CSS(options.css)を返す。"""
    return read_extension_source_asset("options.css")

def build_options_js() -> str:
    """拡張機能の設定画面用JavaScript(options.js)を返す。"""
    return read_extension_source_asset("options.js")
