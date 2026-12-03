"""Module: @role: コア解析エンジン、ファイル走査、バンドル生成、差分適用を統括するコアレイヤー。"""
from .slide_studio import (
    DEFAULT_SLIDES_HTML_FILENAME,
    DEFAULT_SLIDES_JSON_FILENAME,
    SUPPORTED_ELEMENT_KINDS,
    SlideStudioFilesResult,
    ensure_slide_studio_files,
    ensure_slides_html,
    ensure_slides_json,
    validate_slides_data,
)
from .slide_studio_template import build_default_slides_data, render_slide_studio_html

__all__ = [
    "DEFAULT_SLIDES_HTML_FILENAME",
    "DEFAULT_SLIDES_JSON_FILENAME",
    "SUPPORTED_ELEMENT_KINDS",
    "SlideStudioFilesResult",
    "build_default_slides_data",
    "ensure_slide_studio_files",
    "ensure_slides_html",
    "ensure_slides_json",
    "render_slide_studio_html",
    "validate_slides_data",
]
