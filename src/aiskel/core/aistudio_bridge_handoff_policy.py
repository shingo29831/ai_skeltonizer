"""Module: @role: 引き継ぎパッチの整理・設定推論ポリシー解決および停止状態記録補助を提供する。"""
from pathlib import Path
from typing import Any, Dict, Mapping, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize import (
    validate_patch_against_organize_options,
    validate_patch_against_rename_policy,
)
from .aistudio_bridge_types import (
    extract_allow_reorganize_option,
    extract_organize_options_payload,
    resolve_bridge_allow_reorganize,
)
from .aistudio_config_infer import resolve_target_config_file, validate_config_infer_patch

def resolve_organize_allow_rename(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[bool, Optional[bool]]:
    """階層整理モードフラグおよびファイル名変更許可設定をリクエストとタブ記録から解決する。"""
    raw_allow = payload.get("allow_rename")
    is_organize_mode = bool(payload.get("organize_mode"))
    if isinstance(raw_allow, bool):
        return True, raw_allow
    tracked = bridge._handoff_manager.get_tab_organize_policy(req_tab_id)
    if tracked is not None:
        return True, tracked
    return is_organize_mode, None

def resolve_organize_options_policy(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Tuple[Optional[OrganizeOptions], Optional[str]]:
    """リクエストペイロードとタブ記録から自動整理オプション(OrganizeOptions)を解決する。"""
    reorg_opt, reorg_err = extract_allow_reorganize_option(
        payload,
        default=resolve_bridge_allow_reorganize(bridge),
        required=False,
    )
    if reorg_err is not None:
        return None, reorg_err

    # なぜ必要か: 従来のallow_rename単独指定(dir_organize)を3オプションモードへ誤変換しないため
    has_explicit_opts = (
        ("organize_options" in payload and payload.get("organize_options") is not None)
        or ("allow_split" in payload and payload.get("allow_split") is not None)
        or ("allow_move" in payload and payload.get("allow_move") is not None)
    )
    if has_explicit_opts:
        return extract_organize_options_payload(
            payload,
            default_allow_reorganize=reorg_opt.allow_reorganize,
            flat_keys=("allow_split", "allow_move"),
        )

    getter = getattr(bridge._handoff_manager, "get_tab_organize_options", None)
    tracked_opts = getter(req_tab_id) if (req_tab_id and callable(getter)) else None
    if isinstance(tracked_opts, OrganizeOptions):
        raw_allow_rename = payload.get("allow_rename")
        if isinstance(raw_allow_rename, bool) and raw_allow_rename != tracked_opts.allow_rename:
            return OrganizeOptions(
                allow_split=tracked_opts.allow_split,
                allow_rename=raw_allow_rename,
                allow_move=tracked_opts.allow_move,
            ), None
        return tracked_opts, None
    return None, None

def resolve_config_infer_target(
    bridge: Any,
    payload: Dict[str, object],
    req_tab_id: str,
) -> Optional[str]:
    """設定ファイル推論モードの対象config.json相対パスをリクエストとタブ記録から解決する。"""
    # クライアントが設定推論モードを明示停止した場合はサーバー側の残留記録も解除する
    if payload.get("config_infer_mode") is False:
        if req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        return None
    tracked = bridge._handoff_manager.get_tab_config_infer_target(req_tab_id)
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

def record_recovery_stop_safe(bridge: Any, **kwargs: object) -> Optional[Dict[str, object]]:
    """bridgeまたはbinding_manager経由で停止・復旧状態を安全に記録する。"""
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

def clear_recovery_stop_safe(bridge: Any, req_tab_id: str) -> None:
    """bridgeまたはbinding_manager経由で停止・復旧状態を安全に解除する。"""
    clear_fn = getattr(bridge, "clear_recovery_stop", None)
    if callable(clear_fn):
        clear_fn(req_tab_id)
        return
    bm = getattr(bridge, "_binding_manager", None)
    bm_clear = getattr(bm, "clear_recovery_stop", None)
    if callable(bm_clear):
        bm_clear(req_tab_id)

def validate_handoff_patch_policy(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    config_infer_target: Optional[str] = None,
) -> Optional[Tuple[str, str]]:
    """設定推論対象外変更またはファイル名変更・階層移動禁止ポリシーへの違反を検査する。"""
    if config_infer_target:
        return validate_config_infer_patch(patch_text, project_root, target_rel_path=config_infer_target)
    if organize_options is not None:
        effective_rename = allow_rename if allow_rename is not None else organize_options.allow_rename
        effective_move = allow_move if allow_move is not None else organize_options.allow_move
        if effective_rename and effective_move:
            return None
        return validate_patch_against_organize_options(
            patch_text,
            project_root,
            allow_rename=effective_rename,
            allow_move=effective_move,
        )
    if allow_move is False:
        return validate_patch_against_organize_options(
            patch_text,
            project_root,
            allow_rename=(allow_rename if allow_rename is not None else True),
            allow_move=False,
        )
    if allow_rename is False:
        return validate_patch_against_rename_policy(patch_text, project_root, allow_rename=False)
    return None

DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB = True
_OPEN_NEW_TAB_PAYLOAD_KEYS = (
    "patch_handoff_open_new_tab",
    "open_new_tab",
    "verify_open_new_tab",
)

def resolve_handoff_open_new_tab(
    bridge: Any,
    payload: Optional[Mapping[str, object]] = None,
) -> Tuple[bool, Optional[str]]:
    """パッチ検証時に新タブを開くかどうかをリクエストとブリッジ設定から解決する。"""
    if isinstance(payload, Mapping):
        for key in _OPEN_NEW_TAB_PAYLOAD_KEYS:
            if key in payload and payload.get(key) is not None:
                raw_val = payload.get(key)
                if not isinstance(raw_val, bool):
                    return DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB, f"{key} を真偽値で指定してください"
                return raw_val, None
    getter = getattr(bridge, "get_patch_handoff_open_new_tab", None)
    if callable(getter):
        val = getter()
        if isinstance(val, bool):
            return val, None
    explicit = getattr(bridge, "_explicit_patch_handoff_open_new_tab", None)
    if isinstance(explicit, bool):
        return explicit, None
    return DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB, None
