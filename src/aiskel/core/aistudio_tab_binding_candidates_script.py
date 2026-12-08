"""Module: @role: AI Studioタブ紐づけUIの自動整理メニュー向け対象候補リスト・チェックボックス・一括選択制御の公開ファサードを提供する。"""

from .aistudio_tab_binding_candidates_elements_script import (
    build_tab_binding_candidates_css,
    build_tab_binding_candidates_css_js,
    build_tab_binding_candidates_elements_js,
    build_tab_binding_candidates_handlers_js,
    format_css_as_js_array_entries,
)
from .aistudio_tab_binding_candidates_state_script import (
    build_tab_binding_candidates_render_js,
    build_tab_binding_candidates_state_js,
)

def build_tab_binding_candidates_dom_js() -> str:
    """自動整理メニューおよび対象候補チェックボックスUI構築と選択状態管理関数のJSコードを返す。"""
    return (
        build_tab_binding_candidates_elements_js()
        + build_tab_binding_candidates_state_js()
    )

__all__ = [
    "build_tab_binding_candidates_css",
    "build_tab_binding_candidates_css_js",
    "build_tab_binding_candidates_dom_js",
    "build_tab_binding_candidates_render_js",
    "build_tab_binding_candidates_handlers_js",
    "format_css_as_js_array_entries",
]
