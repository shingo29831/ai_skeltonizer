"""Module: @role: ブリッジ経由のプロンプト取得・要約統合・設定推論処理および分割・整理プロンプト公開ファサードを提供する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from ..prompt_constraints import (
    extract_organize_options_from_mapping,
    resolve_organize_options,
)
from .aistudio_auto_organize import build_auto_organize_combined_text
from .aistudio_bridge_mode_prompts import (
    _reset_tab_recovery_for_new_prompt,
    _sync_tab_organize_options,
    get_prompt_response,
    handle_cycle_mode,
    handle_mode_prompt,
    handle_set_mode,
    handle_slide_prompt,
    handle_summary_prompt,
)
from .aistudio_bridge_state import TabBindingManager
from .aistudio_bridge_task_prompts import (
    handle_bloat_targets,
    handle_organize_file_handoff,
    handle_organize_file_prompt,
    handle_organize_files,
    handle_organize_handoff,
    handle_organize_prompt,
    handle_organize_targets,
    handle_split_handoff,
    handle_split_prompt,
)
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_types import (
    DEFAULT_NEW_CHAT_URL,
    extract_allow_reorganize_option,
    resolve_bridge_allow_reorganize,
    resolve_bridge_organize_options,
    validate_optional_tab_id,
)
from .aistudio_config_infer import (
    build_config_infer_combined_text,
    load_project_summary_for_config_infer,
)
from .aistudio_handoff import (
    HandoffKind,
    load_project_summary_text,
)
from .aistudio_prompt_rules import (
    SHELL_COMMAND_EXPLANATION_PREFIX,
    SHELL_COMMAND_RULES_HEADER,
    extract_shell_command_and_explanation,
)
from .aistudio_recovery_prompts import (
    CodeBlockStopAnalysis,
    analyze_code_block_stop_response,
    build_continuation_prompt,
    build_execute_recovery_prompt,
    build_no_patch_recovery_prompt,
)

__all__ = [
    "CodeBlockStopAnalysis",
    "DEFAULT_NEW_CHAT_URL",
    "SHELL_COMMAND_EXPLANATION_PREFIX",
    "SHELL_COMMAND_RULES_HEADER",
    "analyze_code_block_stop_response",
    "extract_shell_command_and_explanation",
    "build_continuation_prompt",
    "build_execute_recovery_prompt",
    "build_no_patch_recovery_prompt",
    "get_prompt_response",
    "handle_auto_organize_prompt",
    "handle_bloat_targets",
    "handle_config_handoff",
    "handle_config_prompt",
    "handle_cycle_mode",
    "handle_mode_prompt",
    "handle_organize_file_handoff",
    "handle_organize_file_prompt",
    "handle_organize_files",
    "handle_organize_handoff",
    "handle_organize_prompt",
    "handle_organize_targets",
    "handle_set_mode",
    "handle_slide_prompt",
    "handle_split_handoff",
    "handle_split_prompt",
    "handle_summary_prompt",
]

def _reset_tab_state_for_auto_organize(bridge: Any, payload: Dict[str, object]) -> None:
    # 同一タブ上で過去のconfig_inferやdir_organize等の残留モードが誤適用されるのを防ぐ
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str) or not raw_tab_id.strip():
        return
    clean_tid = raw_tab_id.strip()
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    if handoff_mgr is None:
        return
    if hasattr(handoff_mgr, "clear_tab_patch"):
        handoff_mgr.clear_tab_patch(clean_tid)
    if hasattr(handoff_mgr, "set_tab_mode"):
        handoff_mgr.set_tab_mode(clean_tid, None)
    if hasattr(handoff_mgr, "set_tab_organize_policy"):
        handoff_mgr.set_tab_organize_policy(clean_tid, None)
    if hasattr(handoff_mgr, "set_tab_config_infer_target"):
        handoff_mgr.set_tab_config_infer_target(clean_tid, None)

def _validate_optional_tab_id_safe(bridge: Any, payload: Dict[str, object]) -> Optional[str]:
    if "tab_id" not in payload:
        return None
    validator = getattr(bridge, "_validate_optional_tab_id", None)
    if callable(validator):
        _, tab_err = validator(payload, required=False)
        return tab_err
    binding_mgr = getattr(bridge, "_binding_manager", None)
    if binding_mgr is not None and callable(getattr(binding_mgr, "validate_tab_id", None)):
        _, tab_err = validate_optional_tab_id(binding_mgr, payload, required=False)
        return tab_err
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str):
        return "tab_id を文字列で指定してください"
    try:
        TabBindingManager.validate_tab_id(raw_tab_id)
    except ValueError as e:
        return str(e)
    return None

def handle_auto_organize_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """選択された自動整理オプションに応じた自動整理プロンプトと最新要約バンドルの統合テキストを返す。"""
    tab_err = _validate_optional_tab_id_safe(bridge, payload)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}

    reorg_opt, reorg_err = extract_allow_reorganize_option(
        payload,
        default=resolve_bridge_allow_reorganize(bridge),
        required=False,
    )
    if reorg_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": reorg_err}
    allow_reorganize = reorg_opt.allow_reorganize

    organize_options, org_err = extract_organize_options_from_mapping(
        payload,
        default_allow_reorganize=allow_reorganize,
    )
    if org_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err}
    if organize_options is None and not reorg_opt.provided:
        organize_options = resolve_bridge_organize_options(bridge)

    effective_allow_reorganize = (
        allow_reorganize
        if reorg_opt.provided
        else (
            organize_options.allows_reorganize
            if organize_options is not None
            else allow_reorganize
        )
    )

    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_auto_organize_combined_text(
                bridge.project_root,
                summary_text,
                output_dir=bridge_output_dir,
                organize_options=organize_options,
                allow_reorganize=effective_allow_reorganize,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"自動整理プロンプトの生成に失敗しました: {e}",
            }

    _reset_tab_recovery_for_new_prompt(bridge, payload)
    _reset_tab_state_for_auto_organize(bridge, payload)
    resolved_options = (
        organize_options
        if organize_options is not None
        else resolve_organize_options(allow_reorganize=effective_allow_reorganize)
    )
    _sync_tab_organize_options(bridge, payload, resolved_options)
    return int(HTTPStatus.OK), {
        "ok": True,
        "allow_reorganize": effective_allow_reorganize,
        "allow_split": resolved_options.allow_split,
        "allow_rename": resolved_options.allow_rename,
        "allow_move": resolved_options.allow_move,
        "organize_options": resolved_options.to_dict(),
        "summary": summary_text,
        "combined_text": combined_text,
    }

def handle_config_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """aiskel同期を実行し、現在の空タブへ設定ファイル推論プロンプト・要約・config.jsonを統合して返す。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_for_config_infer(bridge.project_root, bridge.output_dir)
            combined_text, target_rel_path, config_exists = build_config_infer_combined_text(
                bridge.project_root,
                summary_text,
                output_dir=bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"設定推論プロンプトの生成に失敗しました: {e}",
            }
        if req_tab_id:
            bridge._handoff_manager.clear_tab_patch(req_tab_id)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, target_rel_path)
            bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.CONFIG_INFER.value)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            bridge._handoff_manager.consume_auto_tab_if_tracked(
                req_tab_id,
                bridge.get_patch_handoff_max_tabs(),
            )
        else:
            bridge._handoff_manager.clear_tab_patch("")

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ⚙ 設定推論開始: aiskel 同期完了 -> {target_rel_path} を推論します",
        flush=True,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "target_file": target_rel_path,
        "config_exists": config_exists,
        "combined_text": combined_text,
    }

def handle_config_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """aiskel同期を実行し、設定ファイル推論タスクを新しいチャットタブへ引き継ぐレコードを作成する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        record_tab_site=True,
    )

    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_for_config_infer(bridge.project_root, bridge.output_dir)
            combined_text, target_rel_path, config_exists = build_config_infer_combined_text(
                bridge.project_root,
                summary_text,
                output_dir=bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"設定推論プロンプトの生成に失敗しました: {e}",
            }
        bridge._handoff_manager.clear_tab_patch(req_tab_id)
        bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
        bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.CONFIG_INFER.value)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        handoff = create_handoff_with_site(
            bridge._handoff_manager,
            source_tab_id="",
            new_chat_url=new_chat_url,
            response_text="",
            summary_text=summary_text,
            remaining_auto_tabs=max_tabs,
            handoff_kind=HandoffKind.CONFIG_INFER,
            target_file=target_rel_path,
            raw_combined_text=combined_text,
            config_infer_target=target_rel_path,
            source_site=source_site,
            source_url=source_url,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ⚙ 設定推論引き継ぎ: aiskel 同期完了 -> {target_rel_path} を新規タブで推論します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    handoff_site, handoff_url = extract_handoff_site_fields(
        handoff,
        fallback_site=source_site,
        fallback_url=source_url,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "source_site": handoff_site,
        "source_url": handoff_url,
        "target_file": target_rel_path,
        "config_exists": config_exists,
        "message": "設定ファイル推論を新規タブへ引き継ぎます",
    }
