"""Module: @role: Google AI Studioの応答テキストから安全なaiskel cコマンドを抽出・検証・正規化する公開ファサードを提供する。"""
from .aistudio_command_extract import (
    _FENCE_BOUNDARY_RE,
    _HIRAGANA_RE,
    _PATCH_END_RE,
    _PATCH_MID_RE,
    _PATCH_START_RE,
    _PATH_HINT_RE,
    _PROSE_PUNCT_RE,
    _TASK_HANDOFF_INLINE_RE,
    _TASK_HANDOFF_OPEN_RE,
    _UNWRAP_INLINE_BACKTICK_RE,
    _find_valid_patch_line_indices,
    _has_copy_target_argument,
    _is_prose_token,
    _trim_trailing_prose_from_command,
    _unwrap_inline_backtick_line,
    extract_aiskel_copy_commands,
    find_task_handoff_line_indices,
)
from .aistudio_command_tokens import (
    _ALLOWED_BOOL_FLAGS,
    _COMMAND_PREFIX_RE,
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    CommandValidationError,
    _format_display_token,
    _scan_command_tokens,
    _tokenize_command_line,
    _unwrap_single_outer_backtick,
)
from .aistudio_command_validate import (
    _parse_copy_command,
    _parse_positive_int,
    _validate_spec_within_root,
    build_safe_copy_argv,
    parse_aiskel_copy_placeholder_args,
)

__all__ = [
    "CommandValidationError",
    "find_task_handoff_line_indices",
    "extract_aiskel_copy_commands",
    "build_safe_copy_argv",
    "parse_aiskel_copy_placeholder_args",
]
