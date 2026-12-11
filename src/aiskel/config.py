"""Module: @role: フルコード保存対象、関数の保護リスト、およびバンドル出力に関する設定ファサードを提供する。"""
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional, Set

from .bloat_config import load_bloat_config_from_meta
from .command_config import (
    _STATIC_ANALYSIS_COMMAND_KEYS,
    _STATIC_ANALYSIS_TXT_FILES,
    _extract_commands_from_mapping,
    _extract_commands_from_structured_text,
    _extract_commands_from_val,
    _parse_command_file,
    _strip_unquoted_comment,
    load_preflight_command_from_meta,
    load_static_analysis_command_from_meta,
    load_test_command_from_meta,
)
from .meta_config import (
    DEFAULT_ORGANIZE_MAX_FILES,
    DEFAULT_PATCH_HANDOFF_MAX_TABS,
    _ORGANIZE_MAX_FILES_KEYS,
    _PATCH_HANDOFF_MAX_TABS_KEYS,
    ensure_default_config_file,
    load_bundle_filename_from_meta,
    load_organize_config_from_meta,
    load_patch_handoff_max_tabs_from_meta,
)
from .mode_config import (
    APP_MODE_LABELS,
    DEFAULT_APP_MODE,
    SUPPORTED_APP_MODES,
    AppMode,
    cycle_app_mode,
    get_app_mode_info,
    is_supported_app_mode,
    list_app_modes,
    load_default_mode_from_meta,
    normalize_app_mode,
    validate_app_mode,
)
from .project_config_io import (
    DEFAULT_PROJECT_CONFIG,
    PROJECT_CONFIG_SCHEMA,
    WRITE_PATHS_MODE_CHOICES,
    load_project_config_json,
    save_project_config_json,
    validate_project_config_updates,
)
from .prompt_constraints import (
    SplitTargetFile,
    SplitTargetPolicyInfo,
    format_split_targets_prompt,
    load_prompt_constraints_from_meta,
    load_split_target_info_from_meta,
)
from .two_stage_config import (
    DEFAULT_INDEX_INCLUDE_FILES,
    DEFAULT_SCOPE_INCLUDE_DEPS,
    DEFAULT_TWO_STAGE_MIN_TOKENS,
    TwoStageConfig,
    load_two_stage_config_from_meta,
)
from .version_config import (
    AUTO_VERSION_ENABLED_KEY,
    DEFAULT_AUTO_VERSION_ENABLED,
    DEFAULT_VERSION_FILE_PATH,
    VERSION_FILE_PATH_KEY,
    AutoVersionConfig,
    load_auto_version_config_from_meta,
    normalize_version_file_path,
    parse_auto_version_enabled,
    resolve_meta_config_write_path,
    resolve_version_file_path,
    save_auto_version_config_to_meta,
    validate_version_file_path,
)
from .write_path_policy import (
    WritePathMode,
    WritePathPolicy,
    format_write_path_policy_prompt,
    is_write_path_allowed,
    resolve_allowed_write_paths,
    strip_matching_quotes as _strip_matching_quotes,
)
from .write_path_policy_loader import (
    ALLOWED_WRITE_PATHS_KEYS as _ALLOWED_WRITE_PATHS_KEYS,
    ALLOWED_WRITE_PATH_TXT_FILES,
    DENIED_WRITE_PATH_TXT_FILES,
    META_CANDIDATE_CONFIG_FILES,
    WRITE_PATHS_SAMPLE_FILENAME,
    _collect_meta_dirs,
    ensure_write_paths_sample_file,
    extract_paths_from_val as _extract_paths_from_val,
    iter_meta_config_files as _iter_meta_config_files,
    load_allowed_write_paths_from_meta,
    load_write_path_policy_constraints_text,
    load_write_path_policy_from_meta,
    parse_allowed_write_paths_from_text as _parse_allowed_write_paths_from_text,
    split_inline_list_items as _split_inline_list_items,
    tomllib as _tomllib,
)

_META_CANDIDATE_CONFIG_FILES = META_CANDIDATE_CONFIG_FILES
PENDING_COMMIT_FILENAME = "pending_commit.json"


@dataclass
class SkeletonConfig:
    full_code_paths: Set[Path] = field(default_factory=set)
    keep_functions: Set[str] = field(default_factory=set)
    only_nodes: Set[str] = field(default_factory=set)
    create_bundle: bool = True
    bundle_format: str = "txt"  # "txt", "xml" または "markdown"
    policy_path: Optional[Path] = None
    bundle_filename: Optional[str] = None

    def is_full_code_path(self, target_path: Path) -> bool:
        for full_path in self.full_code_paths:
            if target_path == full_path or full_path in target_path.parents:
                return True
        return False



def _strip_unquoted_comment(text: str) -> str:
    quote: Optional[str] = None
    escaped = False
    for i, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and quote == '"':
            escaped = True
            continue
        if quote is not None:
            if ch == quote:
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
            continue
        if ch in ("#", ";") and (i == 0 or text[i - 1].isspace()):
            return text[:i].strip()
    return text.strip()
