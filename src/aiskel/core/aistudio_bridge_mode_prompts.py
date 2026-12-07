"""Module: @role: 動作モード切替・モード別プロンプトおよび要約統合プロンプトの生成・検証を担当する。"""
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
from .aistudio_bridge_mode_switch import (
    handle_cycle_mode,
    handle_set_mode,
)
from .aistudio_bridge_types import (
    DEFAULT_ALLOW_REORGANIZE,
    extract_allow_reorganize_option,
    resolve_bridge_allow_reorganize,
    resolve_bridge_organize_options,
)
from .aistudio_handoff import (
    format_summary_prompt_text,
    load_project_summary_text,
)
from .aistudio_prompts import (
    SLIDE_PROMPT_KEY,
    PromptPattern,
    list_prompt_patterns,
    load_prompt_for_pattern,
)
from .scope_builder import build_directory_index_text
from .slide_prompt_context import build_slide_combined_prompt
from .token_counter import estimate_tokens

__all__ = [
    "get_prompt_response",
    "handle_cycle_mode",
    "handle_mode_prompt",
    "handle_set_mode",
    "handle_slide_prompt",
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
        # モード切替直後や参照系APIでは./slidesやHTMLを作成しないため明示抑止する
        slide_res = build_slide_combined_prompt(
            project_root,
            output_dir=output_dir,
            summary_text=None,
            ensure_files=False,
            ensure_json=False,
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
            # スライド作成リクエスト実行時のみ./slidesとslides.jsonの作成を許可する
            slide_res = build_slide_combined_prompt(
                bridge.project_root,
                output_dir=bridge_output_dir,
                summary_text=full_summary_text,
                ensure_files=True,
                ensure_json=True,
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
    if organize_options is None and not reorg_opt.provided:
        bridge_opts = resolve_bridge_organize_options(bridge)
        if bridge_opts is not None:
            organize_options = bridge_opts
            allow_reorganize = bridge_opts.allows_reorganize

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
    """リクエストで指定された動作モードを検証・設定し、最新状態とモード別プロンプトを返す。"""
    valid_mode, mode_err = extract_app_mode_option(payload, required=True)
    if mode_err is not None or valid_mode is None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": mode_err or "動作モードが不正です",
            "supported_modes": list(list_app_modes()),
        }
    include_prompt, inc_err = extract_optional_bool_option(payload, "include_prompt", default=True)
    if inc_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": inc_err,
            "supported_modes": list(list_app_modes()),
        }
    raw_pattern = payload.get("pattern")
    if raw_pattern is not None and not isinstance(raw_pattern, str):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "pattern は文字列で指定してください",
        }
    setter = getattr(bridge, "set_current_mode", None)
    if callable(setter):
        updated_info = setter(valid_mode)
        return build_mode_switch_response(
            bridge,
            updated_info,
            include_prompt=include_prompt,
            pattern=raw_pattern,
        )
    bm = getattr(bridge, "_binding_manager", None)
    bm_setter = getattr(bm, "set_current_mode", None)
    if callable(bm_setter):
        updated_info = bm_setter(valid_mode)
        return build_mode_switch_response(
            bridge,
            updated_info,
            include_prompt=include_prompt,
            pattern=raw_pattern,
        )
    return int(HTTPStatus.NOT_IMPLEMENTED), {
        "ok": False,
        "message": "動作モード変更に対応していないブリッジです",
    }

def handle_cycle_mode(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在設定されている動作モードをstepまたはdirection指定で循環切替し、最新状態とモード別プロンプトを返す。"""
    step, step_err = extract_mode_cycle_step(payload, default=1)
    if step_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": step_err,
            "supported_modes": list(list_app_modes()),
        }
    include_prompt, inc_err = extract_optional_bool_option(payload, "include_prompt", default=True)
    if inc_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": inc_err,
            "supported_modes": list(list_app_modes()),
        }
    raw_pattern = payload.get("pattern")
    if raw_pattern is not None and not isinstance(raw_pattern, str):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "pattern は文字列で指定してください",
        }
    cycler = getattr(bridge, "cycle_mode", None)
    if callable(cycler):
        updated_info = cycler(step=step)
        return build_mode_switch_response(
            bridge,
            updated_info,
            include_prompt=include_prompt,
            pattern=raw_pattern,
        )
    bm = getattr(bridge, "_binding_manager", None)
    bm_cycler = getattr(bm, "cycle_mode", None)
    if callable(bm_cycler):
        updated_info = bm_cycler(step=step)
        return build_mode_switch_response(
            bridge,
            updated_info,
            include_prompt=include_prompt,
            pattern=raw_pattern,
        )
    return int(HTTPStatus.NOT_IMPLEMENTED), {
        "ok": False,
        "message": "動作モード切替に対応していないブリッジです",
    }
