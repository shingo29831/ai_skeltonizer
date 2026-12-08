"""Module: @role: Google AI Studioブリッジ連携用のブラウザ拡張機能設定画面(HTML/CSS/JS)の静的アセット読込を提供する。"""
from aiskel.core.client_scripts import load_extension_script

from .network import read_extension_source_asset

_OPTIONS_CONTROLS_PLACEHOLDER = "/* __OPTIONS_CONTROLS_JS__ */"

__all__ = [
    "build_options_css",
    "build_options_html",
    "build_options_js",
]

def _load_options_controls_replacement() -> str:
    return f"  {load_extension_script('options_controls.js')}"

def _expand_options_js_placeholders(script: str) -> str:
    if _OPTIONS_CONTROLS_PLACEHOLDER not in script:
        return script
    return script.replace(_OPTIONS_CONTROLS_PLACEHOLDER, _load_options_controls_replacement())

def _build_fallback_options_js() -> str:
    """静的ソース不在時にclient_scripts/extension配下のJSアセットからoptions.jsを展開する。"""
    return load_extension_script(
        "options.js",
        replacements={
            _OPTIONS_CONTROLS_PLACEHOLDER: _load_options_controls_replacement(),
        },
    )

def build_options_html() -> str:
    """拡張機能の設定画面用HTML(options.html)を返す。"""
    return read_extension_source_asset("options.html")

def build_options_css() -> str:
    """拡張機能の設定画面用CSS(options.css)を返す。"""
    return read_extension_source_asset("options.css")

def build_options_js() -> str:
    """拡張機能の設定画面用JavaScript(options.js)を返す。"""
    # 静的ソース不在時は未置換テンプレート誤返却を防ぐため分割アセットを展開して返す
    try:
        options_js = read_extension_source_asset("options.js", allow_package_fallback=False)
    except FileNotFoundError:
        return _build_fallback_options_js()
    return _expand_options_js_placeholders(options_js)
