"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能設定画面(HTML/CSS/JS)のビルダーを提供する。"""
from ..client_scripts import (
    load_extension_css,
    load_extension_html,
    load_extension_script,
)

__all__ = [
    "build_options_css",
    "build_options_html",
    "build_options_js",
]

def build_options_html() -> str:
    """拡張機能の設定画面用HTML(options.html)を返す。"""
    return load_extension_html("options.html")

def build_options_css() -> str:
    """拡張機能の設定画面用CSS(options.css)を返す。"""
    return load_extension_css("options.css")

def build_options_js() -> str:
    """拡張機能の設定画面用JavaScript(options.js)を返す。"""
    return load_extension_script(
        "options.js",
        replacements={
            "/* __OPTIONS_CONTROLS_JS__ */": load_extension_script("options_controls.js"),
        },
    )
