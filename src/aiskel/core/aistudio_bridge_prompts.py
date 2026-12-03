"""Module: @role: ブリッジ経由のプロンプト取得・要約統合・設定推論処理および分割・整理プロンプト公開ファサードを提供する。"""
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple, Union

from ..config import load_two_stage_config_from_meta
from ..mode_config import (
    APP_MODE_LABELS,
    DEFAULT_APP_MODE,
    SUPPORTED_APP_MODES,
    AppMode,
    is_supported_app_mode,
    list_app_modes,
    load_default_mode_from_meta,
    validate_app_mode,
)
from ..prompt_constraints import (
    OrganizeOptions,
    extract_organize_options_from_mapping,
    resolve_organize_options,
)
from .aistudio_auto_organize import build_auto_organize_combined_text
from .aistudio_bridge_task_prompts import (
    handle_bloat_targets,
    handle_organize_handoff,
    handle_organize_prompt,
    handle_organize_targets,
    handle_split_handoff,
    handle_split_prompt,
)
from .aistudio_bridge_types import (
    DEFAULT_ALLOW_REORGANIZE,
    DEFAULT_NEW_CHAT_URL,
    extract_allow_reorganize_option,
    normalize_new_chat_url,
    resolve_bridge_allow_reorganize,
)
from .aistudio_config_infer import (
    build_config_infer_combined_text,
    load_project_summary_for_config_infer,
)
from .aistudio_handoff import (
    HandoffKind,
    format_summary_prompt_text,
    load_project_summary_text,
)
from .aistudio_prompts import (
    SLIDE_PROMPT_KEY,
    PromptPattern,
    list_prompt_patterns,
    load_prompt_for_pattern,
)
from .aistudio_recovery_prompts import (
    CodeBlockStopAnalysis,
    analyze_code_block_stop_response,
    build_continuation_prompt,
    build_execute_recovery_prompt,
    build_no_patch_recovery_prompt,
)
from .scope_builder import build_directory_index_text
from .slide_prompt_context import build_slide_combined_prompt
from .token_counter import estimate_tokens

__all__ = [
    "CodeBlockStopAnalysis",
    "DEFAULT_NEW_CHAT_URL",
    "analyze_code_block_stop_response",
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
    "handle_organize_handoff",
    "handle_organize_prompt",
    "handle_organize_targets",
    "handle_set_mode",
    "handle_slide_prompt",
    "handle_split_handoff",
    "handle_split_prompt",
    "handle_summary_prompt",
]

def _reset_tab_recovery_for_new_prompt(bridge: Any, payload: Dict[str, object]) -> None:
    raw_tab_id = payload.get("tab_id")
    if isinstance(raw_tab_id, str) and raw_tab_id.strip():
        clean_tid = raw_tab_id.strip()
        if hasattr(bridge, "clear_recovery_stop"):
            bridge.clear_recovery_stop(clean_tid)
        elif hasattr(bridge, "_binding_manager") and hasattr(bridge._binding_manager, "clear_recovery_stop"):
            bridge._binding_manager.clear_recovery_stop(clean_tid)
        if hasattr(bridge, "_handoff_manager") and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(clean_tid)

def _sync_tab_organize_options(
    bridge: Any,
    payload: Dict[str, object],
    options: Optional[OrganizeOptions],
) -> None:
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str) or not raw_tab_id.strip():
        return
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    setter = getattr(handoff_mgr, "set_tab_organize_options", None)
    if callable(setter):
        setter(raw_tab_id.strip(), options)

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

def get_prompt_response(
    project_root: Path,
    pattern: str = PromptPattern.DEFAULT.value,
    output_dir: Optional[Path] = None,
    *,
    allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    mode: Optional[Union[AppMode, str]] = None,
) -> Tuple[int, Dict[str, object]]:
    """指定パターンまたは動作モードに対応する自動貼り付け用プロンプト文字列を返す。"""
    if not isinstance(allow_reorganize, bool):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "allow_reorganize を真偽値で指定してください",
        }
    resolved_mode = AppMode.CODING.value
    if mode is not None and not (isinstance(mode, str) and not mode.strip()):
        try:
            resolved_mode = validate_app_mode(mode)
        except ValueError as e:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": str(e),
                "supported_modes": list(list_app_modes()),
            }
    if resolved_mode == AppMode.SLIDE.value:
        slide_res = build_slide_combined_prompt(
            project_root,
            output_dir=output_dir,
            summary_text=None,
            ensure_files=True,
        )
        return int(HTTPStatus.OK), {
            "ok": True,
            "mode": AppMode.SLIDE.value,
            "mode_label": APP_MODE_LABELS[AppMode.SLIDE.value],
            "pattern": SLIDE_PROMPT_KEY,
            "allow_reorganize": allow_reorganize,
            "prompt": slide_res.combined_text,
            "slides_json_path": slide_res.slides_json_rel_path,
            "slides_html_path": slide_res.slides_html_rel_path,
            "available_patterns": list(list_prompt_patterns()),
            "supported_modes": list(list_app_modes()),
        }
    resolved_options: Optional[OrganizeOptions] = None
    if (
        organize_options is not None
        or allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    ):
        try:
            resolved_options = resolve_organize_options(
                organize_options,
                allow_split=allow_split,
                allow_rename=allow_rename,
                allow_move=allow_move,
                allow_reorganize=allow_reorganize,
            )
        except ValueError as e:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": str(e),
            }
    try:
        prompt_text = load_prompt_for_pattern(
            project_root,
            pattern,
            output_dir=output_dir,
            allow_reorganize=allow_reorganize,
            organize_options=resolved_options,
        )
    except ValueError as e:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": str(e),
            "available_patterns": list(list_prompt_patterns()),
        }
    normalized = (pattern or "").strip().lower() or PromptPattern.DEFAULT.value
    result: Dict[str, object] = {
        "ok": True,
        "mode": AppMode.CODING.value,
        "mode_label": APP_MODE_LABELS[AppMode.CODING.value],
        "pattern": normalized,
        "allow_reorganize": allow_reorganize,
        "prompt": prompt_text,
        "available_patterns": list(list_prompt_patterns()),
        "supported_modes": list(list_app_modes()),
    }
    if resolved_options is not None:
        result["organize_options"] = resolved_options.to_dict()
    return int(HTTPStatus.OK), result

def _normalize_two_stage_param(raw_val: object) -> object:
    if raw_val is None:
        return "auto"
    if isinstance(raw_val, bool):
        return raw_val
    if isinstance(raw_val, str):
        low = raw_val.strip().lower()
        if low in ("true", "1", "on", "yes"):
            return True
        if low in ("false", "0", "off", "no"):
            return False
    return "auto"

def _resolve_bridge_prompt_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[Optional[str], Optional[str]]:
    raw_mode = payload.get("mode")
    if raw_mode is None or (isinstance(raw_mode, str) and not raw_mode.strip()):
        raw_mode = payload.get("app_mode")
    if raw_mode is not None and not (isinstance(raw_mode, str) and not raw_mode.strip()):
        try:
            return validate_app_mode(raw_mode), None  # type: ignore[arg-type]
        except ValueError as e:
            return None, str(e)

    getter = getattr(bridge, "get_current_mode", None)
    if callable(getter):
        candidate = getter()
        if isinstance(candidate, (AppMode, str)) and is_supported_app_mode(candidate):
            return validate_app_mode(candidate), None

    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    if isinstance(project_root, Path):
        return load_default_mode_from_meta(project_root, output_dir), None
    return DEFAULT_APP_MODE, None

def _handle_slide_summary_prompt(
    bridge: Any,
    payload: Dict[str, object],
    *,
    allow_reorganize: bool,
    organize_options: Optional[OrganizeOptions],
) -> Tuple[int, Dict[str, object]]:
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            full_summary_text = load_project_summary_text(bridge.project_root)
            slide_res = build_slide_combined_prompt(
                bridge.project_root,
                output_dir=bridge_output_dir,
                summary_text=full_summary_text,
                ensure_files=True,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"スライド作成プロンプトの生成に失敗しました: {e}",
            }

    _reset_tab_recovery_for_new_prompt(bridge, payload)
    _sync_tab_organize_options(bridge, payload, organize_options)
    full_tokens = estimate_tokens(full_summary_text)
    overview_tokens = estimate_tokens(slide_res.overview_text)
    res: Dict[str, object] = {
        "ok": True,
        "mode": AppMode.SLIDE.value,
        "mode_label": APP_MODE_LABELS[AppMode.SLIDE.value],
        "pattern": SLIDE_PROMPT_KEY,
        "two_stage_used": False,
        "allow_reorganize": allow_reorganize,
        "full_tokens": full_tokens,
        "index_tokens": overview_tokens,
        "prompt": slide_res.base_prompt_text,
        "summary": slide_res.overview_text,
        "combined_text": slide_res.combined_text,
        "slides_json_path": slide_res.slides_json_rel_path,
        "slides_html_path": slide_res.slides_html_rel_path,
        "available_patterns": list(list_prompt_patterns()),
        "supported_modes": list(SUPPORTED_APP_MODES),
    }
    if organize_options is not None:
        res["organize_options"] = organize_options.to_dict()
    return int(HTTPStatus.OK), res

def handle_summary_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在モードおよび指定パターンに応じたプロジェクト概要・プロンプトの統合テキストを返す。"""
    resolved_mode, mode_err = _resolve_bridge_prompt_mode(bridge, payload)
    if mode_err is not None or resolved_mode is None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": mode_err or "動作モードが不正です",
            "supported_modes": list(list_app_modes()),
        }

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

    if resolved_mode == AppMode.SLIDE.value:
        return _handle_slide_summary_prompt(
            bridge,
            payload,
            allow_reorganize=allow_reorganize,
            organize_options=organize_options,
        )

    raw_pattern = payload.get("pattern")
    pattern = (
        str(raw_pattern).strip()
        if isinstance(raw_pattern, str) and raw_pattern.strip()
        else PromptPattern.DEFAULT.value
    )
    bridge_output_dir = getattr(bridge, "output_dir", None)
    try:
        requested_prompt_text = load_prompt_for_pattern(
            bridge.project_root,
            pattern,
            output_dir=bridge_output_dir,
            allow_reorganize=allow_reorganize,
            organize_options=organize_options,
        )
    except ValueError as e:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": str(e),
            "available_patterns": list(list_prompt_patterns()),
        }

    two_stage_param = _normalize_two_stage_param(payload.get("two_stage", "auto"))
    two_stage_cfg = load_two_stage_config_from_meta(bridge.project_root, bridge.output_dir)
    explicit_two_stage = getattr(bridge, "_explicit_two_stage", None)
    default_two_stage_enabled = explicit_two_stage if explicit_two_stage is not None else two_stage_cfg.enabled

    with bridge._exec_lock:
        try:
            full_summary_text = load_project_summary_text(bridge.project_root)
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"要約バンドルの取得に失敗しました: {e}",
            }

        full_tokens = estimate_tokens(full_summary_text)
        explicit_pattern = pattern.lower() != PromptPattern.DEFAULT.value
        use_two_stage = False
        if pattern.lower() == PromptPattern.DISCOVERY.value:
            use_two_stage = True
        elif not explicit_pattern:
            if two_stage_param is True:
                use_two_stage = True
            elif two_stage_param is False:
                use_two_stage = False
            elif explicit_two_stage is True:
                use_two_stage = True
            else:
                use_two_stage = default_two_stage_enabled and (full_tokens >= two_stage_cfg.min_tokens)

        if use_two_stage:
            try:
                prompt_text = (
                    requested_prompt_text
                    if pattern.lower() == PromptPattern.DISCOVERY.value
                    else load_prompt_for_pattern(
                        bridge.project_root,
                        PromptPattern.DISCOVERY,
                        output_dir=bridge_output_dir,
                        allow_reorganize=allow_reorganize,
                        organize_options=organize_options,
                    )
                )
                index_text = build_directory_index_text(
                    bridge.project_root,
                    include_files=two_stage_cfg.index_include_files,
                )
            except (OSError, ValueError, RuntimeError) as e:
                return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                    "ok": False,
                    "message": f"軽量インデックスの生成に失敗しました: {e}",
                }
            index_tokens = estimate_tokens(index_text)
            combined_text = format_summary_prompt_text(prompt_text, index_text)
            _reset_tab_recovery_for_new_prompt(bridge, payload)
            _sync_tab_organize_options(bridge, payload, organize_options)
            two_stage_res: Dict[str, object] = {
                "ok": True,
                "mode": AppMode.CODING.value,
                "mode_label": APP_MODE_LABELS[AppMode.CODING.value],
                "pattern": PromptPattern.DISCOVERY.value,
                "two_stage_used": True,
                "allow_reorganize": allow_reorganize,
                "full_tokens": full_tokens,
                "index_tokens": index_tokens,
                "prompt": prompt_text,
                "summary": index_text,
                "combined_text": combined_text,
                "available_patterns": list(list_prompt_patterns()),
                "supported_modes": list(SUPPORTED_APP_MODES),
            }
            if organize_options is not None:
                two_stage_res["organize_options"] = organize_options.to_dict()
            return int(HTTPStatus.OK), two_stage_res

    _reset_tab_recovery_for_new_prompt(bridge, payload)
    _sync_tab_organize_options(bridge, payload, organize_options)
    combined_text = format_summary_prompt_text(requested_prompt_text, full_summary_text)
    res: Dict[str, object] = {
        "ok": True,
        "mode": AppMode.CODING.value,
        "mode_label": APP_MODE_LABELS[AppMode.CODING.value],
        "pattern": pattern.lower(),
        "two_stage_used": False,
        "allow_reorganize": allow_reorganize,
        "full_tokens": full_tokens,
        "index_tokens": full_tokens,
        "prompt": requested_prompt_text,
        "summary": full_summary_text,
        "combined_text": combined_text,
        "available_patterns": list(list_prompt_patterns()),
        "supported_modes": list(SUPPORTED_APP_MODES),
    }
    if organize_options is not None:
        res["organize_options"] = organize_options.to_dict()
    return int(HTTPStatus.OK), res

def handle_mode_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """指定または現在の動作モードに応じた統合プロンプトを構築して返す。"""
    return handle_summary_prompt(bridge, payload)

def handle_slide_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """スライド作成モード固定でプロジェクト概要付きスライドプロンプトとai_metaファイルを生成して返す。"""
    slide_payload = dict(payload)
    slide_payload["mode"] = AppMode.SLIDE.value
    return handle_summary_prompt(bridge, slide_payload)

def handle_set_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """リクエストで指定された動作モードを検証・設定し、最新状態を返す。"""
    raw_mode = payload.get("mode")
    if raw_mode is None:
        raw_mode = payload.get("current_mode")
    if raw_mode is None:
        raw_mode = payload.get("app_mode")
    try:
        valid_mode = validate_app_mode(raw_mode)  # type: ignore[arg-type]
    except ValueError as e:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": str(e),
            "supported_modes": list(list_app_modes()),
        }
    setter = getattr(bridge, "set_current_mode", None)
    if callable(setter):
        return int(HTTPStatus.OK), setter(valid_mode)
    bm = getattr(bridge, "_binding_manager", None)
    bm_setter = getattr(bm, "set_current_mode", None)
    if callable(bm_setter):
        return int(HTTPStatus.OK), bm_setter(valid_mode)
    return int(HTTPStatus.NOT_IMPLEMENTED), {
        "ok": False,
        "message": "動作モード変更に対応していないブリッジです",
    }

def handle_cycle_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在設定されている動作モードをstep分だけ循環切替し、最新状態を返す。"""
    step = payload.get("step", 1)
    if not isinstance(step, int) or isinstance(step, bool):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "step は整数で指定してください",
            "supported_modes": list(list_app_modes()),
        }
    cycler = getattr(bridge, "cycle_mode", None)
    if callable(cycler):
        return int(HTTPStatus.OK), cycler(step=step)
    bm = getattr(bridge, "_binding_manager", None)
    bm_cycler = getattr(bm, "cycle_mode", None)
    if callable(bm_cycler):
        return int(HTTPStatus.OK), bm_cycler(step=step)
    return int(HTTPStatus.NOT_IMPLEMENTED), {
        "ok": False,
        "message": "動作モード切替に対応していないブリッジです",
    }

def handle_auto_organize_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """選択された自動整理オプションに応じた自動整理プロンプトと最新要約バンドルの統合テキストを返す。"""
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

    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_auto_organize_combined_text(
                bridge.project_root,
                summary_text,
                output_dir=bridge_output_dir,
                organize_options=organize_options,
                allow_reorganize=allow_reorganize,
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
        else resolve_organize_options(allow_reorganize=allow_reorganize)
    )
    _sync_tab_organize_options(bridge, payload, resolved_options)
    return int(HTTPStatus.OK), {
        "ok": True,
        "allow_reorganize": allow_reorganize,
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

    new_chat_url = normalize_new_chat_url(payload.get("new_chat_url"))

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
        handoff = bridge._handoff_manager.create(
            source_tab_id="",
            new_chat_url=new_chat_url,
            response_text="",
            summary_text=summary_text,
            remaining_auto_tabs=max_tabs,
            handoff_kind=HandoffKind.CONFIG_INFER,
            target_file=target_rel_path,
            raw_combined_text=combined_text,
            config_infer_target=target_rel_path,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ⚙ 設定推論引き継ぎ: aiskel 同期完了 -> {target_rel_path} を新規タブで推論します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "target_file": target_rel_path,
        "config_exists": config_exists,
        "message": "設定ファイル推論を新規タブへ引き継ぎます",
    }
