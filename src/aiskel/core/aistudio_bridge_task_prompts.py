"""Module: @role: ブリッジ経由の自動分割・自動階層整理ターゲット抽出およびプロンプト／引き継ぎ処理の公開ファサードを提供する。"""
from .aistudio_bridge_task_prompts_helpers import (
    extract_source_notice as _extract_source_notice,
    extract_target_info_organize_options as _extract_target_info_organize_options,
    normalize_new_chat_url as _normalize_new_chat_url,
)
from .aistudio_bridge_task_prompts_organize import (
    handle_organize_file_handoff,
    handle_organize_file_prompt,
    handle_organize_files,
    handle_organize_handoff,
    handle_organize_prompt,
    handle_organize_targets,
)
from .aistudio_bridge_task_prompts_split import (
    handle_bloat_targets,
    handle_split_handoff,
    handle_split_prompt,
)

__all__ = [
    "handle_bloat_targets",
    "handle_split_prompt",
    "handle_split_handoff",
    "handle_organize_targets",
    "handle_organize_prompt",
    "handle_organize_handoff",
    "handle_organize_files",
    "handle_organize_file_prompt",
    "handle_organize_file_handoff",
    "_normalize_new_chat_url",
    "_extract_source_notice",
    "_extract_target_info_organize_options",
]
