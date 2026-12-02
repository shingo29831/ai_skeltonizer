"""Module: @role: パッチ・停止合図のテキスト検出、引き継ぎ用プロンプト整形、および要約バンドル読込の公開ファサードを提供する。"""
from .text_detection import (
    TASK_HANDOFF_TAG,
    extract_task_handoff_xml,
    has_applicable_patch_in_text,
    has_delete_patch_in_text,
    has_handoff_stop_signal_in_text,
    has_move_patch_in_text,
    has_patch_delimiters_in_text,
    strip_task_handoff_xml,
)
from .text_discovery import (
    extract_discovery_directives,
    extract_discovery_tasks,
    extract_original_user_request,
    has_valid_discovery_dirs_in_text,
)
from .text_formatting import (
    TASK_HANDOFF_PLACEHOLDER_RE,
    expand_task_handoff_placeholders,
    format_discovery_handoff_text,
    format_handoff_prompt_text,
    format_summary_prompt_text,
    load_project_summary_text,
)

__all__ = [
    "TASK_HANDOFF_PLACEHOLDER_RE",
    "TASK_HANDOFF_TAG",
    "expand_task_handoff_placeholders",
    "extract_discovery_directives",
    "extract_discovery_tasks",
    "extract_original_user_request",
    "extract_task_handoff_xml",
    "format_discovery_handoff_text",
    "format_handoff_prompt_text",
    "format_summary_prompt_text",
    "has_applicable_patch_in_text",
    "has_delete_patch_in_text",
    "has_handoff_stop_signal_in_text",
    "has_move_patch_in_text",
    "has_patch_delimiters_in_text",
    "has_valid_discovery_dirs_in_text",
    "load_project_summary_text",
    "strip_task_handoff_xml",
]
