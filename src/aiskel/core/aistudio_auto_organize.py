"""Module: @role: 自動階層整理モード向けの過密ディレクトリ抽出・対象検証・リネーム制約検証・プロンプト統合の公開ファサードを提供する。"""
from .aistudio_auto_organize_policy import (
    validate_patch_against_organize_options,
    validate_patch_against_rename_policy,
)
from .aistudio_auto_organize_file_targets import (
    OrganizeFileInfo,
    OrganizeFileQueue,
    build_organize_file_queue,
    collect_organize_candidate_files,
    collect_organize_split_targets,
    format_organize_candidate_files_payload,
    is_non_organizable_file,
    validate_organize_file_request,
)
from .aistudio_auto_organize_prompts import (
    _format_target_dir_files_section,
    _resolve_target_info_organize_options,
    build_auto_organize_combined_text,
    build_organize_combined_text,
    build_organize_file_combined_text,
    build_organize_options_rules_and_format_section,
)
from .aistudio_auto_organize_targets import (
    _META_DIR_NAMES,
    OrganizeDirInfo,
    _build_normalized_selection_set,
    _collect_direct_files_in_dir,
    _is_meta_or_packaging_path,
    _resolve_fallback_organize_target,
    collect_organize_targets_sorted_by_count,
    extract_organize_selection_filters,
    filter_organize_targets_by_selection,
    format_organize_targets_payload,
    validate_organize_target_request,
)

__all__ = [
    "OrganizeDirInfo",
    "OrganizeFileInfo",
    "OrganizeFileQueue",
    "extract_organize_selection_filters",
    "filter_organize_targets_by_selection",
    "collect_organize_targets_sorted_by_count",
    "format_organize_targets_payload",
    "validate_organize_target_request",
    "is_non_organizable_file",
    "collect_organize_candidate_files",
    "collect_organize_split_targets",
    "format_organize_candidate_files_payload",
    "build_organize_file_queue",
    "validate_organize_file_request",
    "build_organize_options_rules_and_format_section",
    "build_organize_combined_text",
    "build_organize_file_combined_text",
    "build_auto_organize_combined_text",
    "validate_patch_against_rename_policy",
    "validate_patch_against_organize_options",
]
