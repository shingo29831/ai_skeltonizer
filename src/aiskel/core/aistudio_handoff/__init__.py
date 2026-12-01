"""Module: @role: Google AI Studioの新規タブ引き継ぎ状態管理・テキスト整形・スクリプト生成の公開ファサードを提供する。"""

from .manager import PatchHandoffManager
from .script import build_patch_handoff_js
from .text import (
    expand_task_handoff_placeholders,
    extract_discovery_tasks,
    extract_task_handoff_xml,
    format_handoff_prompt_text,
    format_summary_prompt_text,
    has_applicable_patch_in_text,
    has_handoff_stop_signal_in_text,
    has_move_patch_in_text,
    has_patch_delimiters_in_text,
    load_project_summary_text,
    strip_task_handoff_xml,
)
from .types import (
    DEFAULT_MAX_DYNAMIC_SPLITS,
    DEFAULT_MAX_QUEUE_TASKS,
    DEFAULT_MAX_SPLIT_DEPTH,
    HANDOFF_TTL_SEC,
    MAX_HANDOFF_PAYLOAD_BYTES,
    MAX_PENDING_HANDOFFS,
    MAX_TRACKED_AUTO_TABS,
    DiscoveryTask,
    DynamicSplitResult,
    HandoffKind,
    TabHandoffPayload,
)

__all__ = [
    "DEFAULT_MAX_DYNAMIC_SPLITS",
    "DEFAULT_MAX_QUEUE_TASKS",
    "DEFAULT_MAX_SPLIT_DEPTH",
    "DiscoveryTask",
    "DynamicSplitResult",
    "HANDOFF_TTL_SEC",
    "HandoffKind",
    "MAX_HANDOFF_PAYLOAD_BYTES",
    "MAX_PENDING_HANDOFFS",
    "MAX_TRACKED_AUTO_TABS",
    "PatchHandoffManager",
    "TabHandoffPayload",
    "build_patch_handoff_js",
    "expand_task_handoff_placeholders",
    "extract_discovery_tasks",
    "extract_task_handoff_xml",
    "format_handoff_prompt_text",
    "format_summary_prompt_text",
    "has_applicable_patch_in_text",
    "has_handoff_stop_signal_in_text",
    "has_move_patch_in_text",
    "has_patch_delimiters_in_text",
    "load_project_summary_text",
    "strip_task_handoff_xml",
]
