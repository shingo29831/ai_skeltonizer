"""Module: @role: パッチ未出力時のポリシー解決・復旧プロンプト構築・タブ状態クリーンアップ補助を提供する。"""
import re
from typing import Any, Dict, Optional, Tuple

from .aistudio_auto_version import attach_auto_version_to_response
from .aistudio_bridge_prompts import CodeBlockStopAnalysis, build_no_patch_recovery_prompt
from .aistudio_config_infer import resolve_target_config_file
from .aistudio_handoff.task_queue import DiscoveryTaskQueue
from .aistudio_handoff.types import HandoffKind

DEFAULT_NO_PATCH_MAX_RETRIES = 2
MAX_NO_PATCH_MAX_RETRIES = 5
VALID_NO_PATCH_MODES = frozenset({"auto", "no_change", "skip"})
NON_DISCOVERY_TASK_MODES = frozenset(
    {
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    }
)
_DISCOVERY_TASK_TAG_RE = re.compile(r"<task>\s*[\s\S]*?\s*</task>", re.IGNORECASE)

def _resolve_no_patch_organize_policy(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[bool, Optional[bool]]:
    raw_allow = payload.get("allow_rename")
    is_organize_mode = bool(payload.get("organize_mode"))
    if isinstance(raw_allow, bool):
        return True, raw_allow
    tracked = bridge._handoff_manager.get_tab_organize_policy(req_tab_id) if req_tab_id else None
    if tracked is not None:
        return True, tracked
    return is_organize_mode, None

def _is_organize_task_context(
    *,
    tab_mode: Optional[str],
    is_organize_mode: bool,
    tab_organize_opts: Optional[object],
    payload: Dict[str, object],
) -> bool:
    """自動整理モード（ディレクトリ整理・単一ファイル整理）の実行コンテキストか判定する。"""
    return bool(
        tab_mode == HandoffKind.DIR_ORGANIZE.value
        or is_organize_mode
        or tab_organize_opts is not None
        or isinstance(payload.get("organize_options"), dict)
    )

def _resolve_no_patch_config_target(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Optional[str]:
    if payload.get("config_infer_mode") is False:
        if req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        return None
    tracked = bridge._handoff_manager.get_tab_config_infer_target(req_tab_id) if req_tab_id else None
    if tracked:
        return tracked
    if payload.get("config_infer_mode") is True:
        raw_target = payload.get("config_infer_target")
        if isinstance(raw_target, str) and raw_target.strip():
            resolved_root = bridge.project_root.resolve()
            try:
                candidate = (resolved_root / raw_target.strip()).resolve()
                if candidate.is_relative_to(resolved_root) and candidate.name == "config.json":
                    return candidate.relative_to(resolved_root).as_posix()
            except (OSError, ValueError):
                pass
        _, default_rel = resolve_target_config_file(bridge.project_root, bridge.output_dir)
        return default_rel
    return None

def _build_no_patch_retry_report(
    *,
    tab_mode: Optional[str],
    has_pending_patch: bool,
    has_code_blocks: bool,
    config_infer_target: Optional[str],
    queue: Optional[DiscoveryTaskQueue],
    has_apply_command_mention: bool = False,
    is_first_stage_discovery: bool = False,
    has_task_tags: bool = False,
    analysis: Optional[CodeBlockStopAnalysis] = None,
) -> str:
    task_index = (queue.current_index + 1) if queue is not None else None
    total_tasks = queue.total_tasks if queue is not None else None
    return build_no_patch_recovery_prompt(
        tab_mode=tab_mode,
        has_pending_patch=has_pending_patch,
        has_code_blocks=has_code_blocks,
        config_infer_target=config_infer_target,
        task_index=task_index,
        total_tasks=total_tasks,
        has_apply_command_mention=has_apply_command_mention,
        is_first_stage_discovery=is_first_stage_discovery,
        has_task_tags=has_task_tags,
        analysis=analysis,
    )

def _clear_recovery_stop_safe(bridge: Any, req_tab_id: str) -> None:
    clear_fn = getattr(bridge, "clear_recovery_stop", None)
    if callable(clear_fn):
        clear_fn(req_tab_id)
        return
    bm = getattr(bridge, "_binding_manager", None)
    bm_clear = getattr(bm, "clear_recovery_stop", None)
    if callable(bm_clear):
        bm_clear(req_tab_id)

def _record_recovery_stop_safe(bridge: Any, **kwargs: object) -> Optional[Dict[str, object]]:
    rec_fn = getattr(bridge, "record_recovery_stop", None)
    if callable(rec_fn):
        res = rec_fn(**kwargs)
        return res if isinstance(res, dict) else None
    bm = getattr(bridge, "_binding_manager", None)
    bm_rec = getattr(bm, "record_recovery_stop", None)
    if callable(bm_rec):
        res = bm_rec(**kwargs)
        return res if isinstance(res, dict) else None
    return None

def _clear_tab_task_state(bridge: Any, req_tab_id: str) -> None:
    if not req_tab_id:
        return
    if hasattr(bridge._handoff_manager, "set_tab_mode"):
        bridge._handoff_manager.set_tab_mode(req_tab_id, None)
    bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
    if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
        bridge._handoff_manager.set_tab_organize_options(req_tab_id, None)
    bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
    if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
        bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
    if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
        bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)

def _attach_next_task_fields(resp_body: Dict[str, object], next_info: Dict[str, object]) -> None:
    if next_info.get("advanced"):
        resp_body["handoff_id"] = next_info.get("handoff_id")
        resp_body["new_chat_url"] = next_info.get("new_chat_url")
        resp_body["task_index"] = next_info.get("task_index")
        resp_body["total_tasks"] = next_info.get("total_tasks")
        resp_body["target_file"] = next_info.get("target_file")
    elif next_info.get("all_tasks_completed"):
        resp_body["total_tasks"] = next_info.get("total_tasks")
        attach_auto_version_to_response(resp_body, next_info.get("auto_version"))
    elif next_info.get("error"):
        resp_body["next_task_error"] = str(next_info["error"])
