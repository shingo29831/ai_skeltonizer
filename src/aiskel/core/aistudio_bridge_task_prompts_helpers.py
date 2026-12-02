"""Module: @role: 自動分割・自動階層整理プロンプトハンドラで共有する検証・タブ状態制御・オプション整形補助を提供する。"""
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlsplit

from ..prompt_constraints import OrganizeOptions, resolve_organize_options
from .aistudio_bridge_types import DEFAULT_NEW_CHAT_URL

def normalize_new_chat_url(raw_url: object) -> str:
    """new_chat_urlがGoogle AI StudioのHTTPS URLであるか検証・正規化する。"""
    new_chat_url = str(raw_url or DEFAULT_NEW_CHAT_URL).strip()
    parsed_url = urlsplit(new_chat_url)
    if parsed_url.scheme.lower() != "https" or (parsed_url.hostname or "").lower() != "aistudio.google.com":
        return DEFAULT_NEW_CHAT_URL
    return new_chat_url

def extract_source_notice(payload: Dict[str, object]) -> Tuple[str, bool]:
    """ペイロードから引き継ぎ元コマンド通知文言とエラーフラグを抽出・正規化する。"""
    raw_notice = payload.get("source_command_notice")
    cleaned_notice = raw_notice.strip() if isinstance(raw_notice, str) else ""
    source_notice = (cleaned_notice[:357] + "...") if len(cleaned_notice) > 360 else cleaned_notice
    return source_notice, bool(payload.get("source_command_is_error"))

def extract_target_info_organize_options(
    target_info: Dict[str, Any],
    *,
    default_allow_rename: Optional[bool] = None,
    default_allow_move: Optional[bool] = None,
) -> Optional[OrganizeOptions]:
    """検証済みtarget_info辞書から自動整理オプション(OrganizeOptions)を解決する。"""
    raw_opts = target_info.get("organize_options")
    if not isinstance(raw_opts, dict):
        return None
    raw_split = raw_opts.get("allow_split")
    raw_rename = raw_opts.get("allow_rename")
    raw_move = raw_opts.get("allow_move")
    return resolve_organize_options(
        allow_split=raw_split if raw_split is not None else False,
        allow_rename=(
            raw_rename
            if raw_rename is not None
            else (default_allow_rename if default_allow_rename is not None else False)
        ),
        allow_move=(
            raw_move
            if raw_move is not None
            else (default_allow_move if default_allow_move is not None else False)
        ),
    )

def validate_bridge_tab_request(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[Optional[str], Optional[Tuple[int, Dict[str, object]]]]:
    """リクエストのtab_idおよび紐づけ整合性を検証し、(req_tab_id, エラー応答)を返す。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(
        payload,
        required=bridge._binding_manager.require_binding,
    )
    if tab_err is not None or req_tab_id is None:
        return None, (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"})

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return None, (int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error})
    return req_tab_id, None

def reset_tab_state_for_prompt(
    bridge: Any,
    req_tab_id: str,
    *,
    mode: str,
    organize_policy: Optional[bool],
    organize_opts: Optional[OrganizeOptions],
) -> None:
    """現在タブでタスクプロンプトを開始する際のタブ状態と自動タブ残数を初期化する。"""
    if req_tab_id:
        bridge._handoff_manager.clear_tab_patch(req_tab_id)
        bridge._handoff_manager.set_tab_organize_policy(req_tab_id, organize_policy)
        if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
            bridge._handoff_manager.set_tab_organize_options(req_tab_id, organize_opts)
        bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        bridge._handoff_manager.set_tab_mode(req_tab_id, mode)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        bridge._handoff_manager.consume_auto_tab_if_tracked(
            req_tab_id,
            bridge.get_patch_handoff_max_tabs(),
        )
    else:
        bridge._handoff_manager.clear_tab_patch("")

def reset_tab_state_for_handoff(bridge: Any, req_tab_id: str, *, mode: str) -> None:
    """新規タブへタスクを引き継ぐ前に引き継ぎ元タブの状態をリセットする。"""
    bridge._handoff_manager.clear_tab_patch(req_tab_id)
    bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
    bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
    bridge._handoff_manager.set_tab_mode(req_tab_id, mode)
    if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
        bridge._handoff_manager.reset_no_patch_retries(req_tab_id)

def attach_organize_options_to_response(
    resp: Dict[str, object],
    organize_opts: Optional[OrganizeOptions],
    *,
    include_allow_rename: bool = True,
) -> None:
    """解決済みのOrganizeOptionsが存在する場合、API応答辞書へ各種フラグを付与する。"""
    if organize_opts is None:
        return
    resp["allow_split"] = organize_opts.allow_split
    if include_allow_rename:
        resp["allow_rename"] = organize_opts.allow_rename
    resp["allow_move"] = organize_opts.allow_move
    resp["organize_options"] = organize_opts.to_dict()
