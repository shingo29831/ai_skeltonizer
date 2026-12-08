"""Module: @role: AI Studioタブ紐づけUIのShadow DOM用CSSアセット読み込みおよび適用処理JSを生成する。"""
from .aistudio_tab_binding_candidates_script import (
    build_tab_binding_candidates_css,
    build_tab_binding_candidates_css_js,
    format_css_as_js_array_entries,
)
from .client_scripts import load_client_asset, render_client_script

def _ensure_trailing_newline(text: str) -> str:
    return text if not text or text.endswith("\n") else text + "\n"

def _normalize_css_part(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n").strip("\n")

def build_tab_binding_ui_css() -> str:
    """ページCSS干渉を防ぐShadow DOM用CSSテキスト全文を返す。"""
    parts = [
        _normalize_css_part(load_client_asset("tab_binding/ui_head.css")),
        _normalize_css_part(build_tab_binding_candidates_css()),
        _normalize_css_part(load_client_asset("tab_binding/ui_tail.css")),
    ]
    non_empty = [part for part in parts if part]
    if not non_empty:
        return ""
    return "\n".join(non_empty) + "\n"

def build_tab_binding_ui_css_js() -> str:
    """ページCSS干渉を防ぐShadow DOM用スタイル定義および適用処理のJSコードを返す。"""
    head_js = render_client_script(
        "tab_binding/ui_css_head.js",
        {
            "__TAB_BINDING_UI_HEAD_CSS_ENTRIES__": format_css_as_js_array_entries(
                load_client_asset("tab_binding/ui_head.css")
            )
        },
    )
    candidates_js = build_tab_binding_candidates_css_js()
    tail_js = render_client_script(
        "tab_binding/ui_css_tail.js",
        {
            "__TAB_BINDING_UI_TAIL_CSS_ENTRIES__": format_css_as_js_array_entries(
                load_client_asset("tab_binding/ui_tail.css")
            )
        },
    )
    return (
        _ensure_trailing_newline(head_js)
        + _ensure_trailing_newline(candidates_js)
        + tail_js
    )

__all__ = [
    "build_tab_binding_ui_css",
    "build_tab_binding_ui_css_js",
]
