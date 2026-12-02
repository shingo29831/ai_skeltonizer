"""Module: @role: ブリッジ経由の自動分割・自動階層整理ターゲット抽出およびプロンプト／引き継ぎ処理を担当する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

from ..prompt_constraints import OrganizeOptions, resolve_organize_options
from .aistudio_auto_organize import (
    build_organize_combined_text,
    collect_organize_targets_sorted_by_count,
    extract_organize_selection_filters,
    filter_organize_targets_by_selection,
    format_organize_targets_payload,
    validate_organize_target_request,
)
from .aistudio_auto_split import (
    build_split_combined_text,
    collect_bloat_targets_sorted_by_size,
    filter_bloat_targets_by_selection,
    format_bloat_targets_payload,
    validate_split_target_request,
)
from .aistudio_bridge_types import (
    DEFAULT_NEW_CHAT_URL,
    EMPTY_ORGANIZE_SELECTION_MESSAGE,
    EMPTY_SPLIT_SELECTION_MESSAGE,
    extract_target_selection_filter,
    resolve_bridge_allow_reorganize,
)
from .aistudio_handoff import HandoffKind, load_project_summary_text

def _normalize_new_chat_url(raw_url: object) -> str:
    new_chat_url = str(raw_url or DEFAULT_NEW_CHAT_URL).strip()
    parsed_url = urlsplit(new_chat_url)
    if parsed_url.scheme.lower() != "https" or (parsed_url.hostname or "").lower() != "aistudio.google.com":
        return DEFAULT_NEW_CHAT_URL
    return new_chat_url

def _extract_source_notice(payload: Dict[str, object]) -> Tuple[str, bool]:
    raw_notice = payload.get("source_command_notice")
    cleaned_notice = raw_notice.strip() if isinstance(raw_notice, str) else ""
    source_notice = (cleaned_notice[:357] + "...") if len(cleaned_notice) > 360 else cleaned_notice
    return source_notice, bool(payload.get("source_command_is_error"))

def _extract_target_info_organize_options(
    target_info: Dict[str, Any],
    *,
    default_allow_rename: Optional[bool] = None,
    default_allow_move: Optional[bool] = None,
) -> Optional[OrganizeOptions]:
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

def handle_bloat_targets(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """aiskel b 基準でプロジェクト内の肥大化ファイルを検出し、ファイルサイズ降順の一覧を返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    selection, sel_err = extract_target_selection_filter(payload, bridge.project_root, allow_dot=False)
    if sel_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": sel_err}
    if selection.is_empty_selection:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "skipped": True,
            "message": EMPTY_SPLIT_SELECTION_MESSAGE,
        }

    selected_arg = selection.items if selection.provided else None
    with bridge._exec_lock:
        try:
            all_bloated, max_lines, max_chars = collect_bloat_targets_sorted_by_size(
                bridge.project_root,
                bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"肥大化ファイルの検出に失敗しました: {e}",
            }

    all_candidates = [item.rel_path for item in all_bloated]
    bloated = (
        filter_bloat_targets_by_selection(all_bloated, selected_arg, project_root=bridge.project_root)
        if selected_arg is not None
        else all_bloated
    )
    matched_paths = [item.rel_path for item in bloated]
    if hasattr(bridge._binding_manager, "set_target_selection"):
        bridge._binding_manager.set_target_selection(
            "split",
            candidates=all_candidates,
            selected_files=matched_paths,
            selection_provided=selection.provided,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] 📊 自動分割対象抽出 (aiskel b): {len(bloated)} 件 "
        f"(基準: 行数 >= {max_lines}, 文字数 >= {max_chars:,})",
        flush=True,
    )
    return int(HTTPStatus.OK), format_bloat_targets_payload(
        bridge.project_root,
        bloated,
        max_lines=max_lines,
        max_chars=max_chars,
        selected_files=selected_arg,
    )

def handle_split_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在の空タブで自動分割を開始するための対象1ファイル分割指示+最新要約テキストを返す。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    target_info, target_err = validate_split_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err == EMPTY_SPLIT_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = _extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_reorganize,
        default_allow_move=allow_reorganize,
    )
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_split_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
                organize_options=organize_opts,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"分割プロンプトの生成に失敗しました: {e}",
            }
        if req_tab_id:
            bridge._handoff_manager.clear_tab_patch(req_tab_id)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
            if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, organize_opts)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.FILE_SPLIT.value)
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
        f"\n[{timestamp}] ✂ 自動分割開始 ({target_info['file_index']}/{target_info['total_files']}): "
        f"{target_info['rel_path']}",
        flush=True,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "target_file": target_info["rel_path"],
        "allow_reorganize": bool(target_info["allow_reorganize"]),
        "combined_text": combined_text,
    }
    if organize_opts is not None:
        resp["allow_split"] = organize_opts.allow_split
        resp["allow_rename"] = organize_opts.allow_rename
        resp["allow_move"] = organize_opts.allow_move
        resp["organize_options"] = organize_opts.to_dict()
    return int(HTTPStatus.OK), resp

def handle_split_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """次の分割対象ファイルを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    target_info, target_err = validate_split_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err == EMPTY_SPLIT_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    new_chat_url = _normalize_new_chat_url(payload.get("new_chat_url"))
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = _extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_reorganize,
        default_allow_move=allow_reorganize,
    )
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_split_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
                organize_options=organize_opts,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"分割プロンプトの生成に失敗しました: {e}",
            }
        bridge._handoff_manager.clear_tab_patch(req_tab_id)
        bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
        bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.FILE_SPLIT.value)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        source_notice, source_is_error = _extract_source_notice(payload)
        create_kwargs: Dict[str, Any] = {
            "source_tab_id": "",
            "new_chat_url": new_chat_url,
            "response_text": "",
            "summary_text": summary_text,
            "remaining_auto_tabs": max_tabs,
            "handoff_kind": HandoffKind.FILE_SPLIT,
            "target_file": str(target_info["rel_path"]),
            "raw_combined_text": combined_text,
            "source_command_notice": source_notice,
            "source_command_is_error": source_is_error,
        }
        if organize_opts is not None:
            create_kwargs["organize_options"] = organize_opts.to_dict()
        handoff = bridge._handoff_manager.create(**create_kwargs)

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ✂ 自動分割引き継ぎ ({target_info['file_index']}/{target_info['total_files']}): "
        f"{target_info['rel_path']} -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "target_file": target_info["rel_path"],
        "allow_reorganize": bool(target_info["allow_reorganize"]),
        "message": "次ファイルの自動分割を新規タブへ引き継ぎます",
    }
    if organize_opts is not None:
        resp["allow_split"] = organize_opts.allow_split
        resp["allow_rename"] = organize_opts.allow_rename
        resp["allow_move"] = organize_opts.allow_move
        resp["organize_options"] = organize_opts.to_dict()
    return int(HTTPStatus.OK), resp

def handle_organize_targets(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """同一階層のファイル数が多いディレクトリを検出し、ファイル数降順の一覧を返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    dir_selection, file_selection, sel_err = extract_organize_selection_filters(payload, bridge.project_root)
    if sel_err is not None:
        body: Dict[str, object] = {"ok": False, "message": sel_err}
        if dir_selection.is_empty_selection or file_selection.is_empty_selection:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    selected_dirs_arg = dir_selection.items if dir_selection.provided else None
    selected_targets_arg = file_selection.items if file_selection.provided else None
    with bridge._exec_lock:
        try:
            all_dirs, max_files = collect_organize_targets_sorted_by_count(
                bridge.project_root,
                bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理対象ディレクトリの検出に失敗しました: {e}",
            }

    all_candidate_dirs = [item.rel_dir for item in all_dirs]
    selection_provided = dir_selection.provided or file_selection.provided
    dirs = (
        filter_organize_targets_by_selection(
            all_dirs,
            selected_targets=selected_targets_arg,
            project_root=bridge.project_root,
            selected_dirs=selected_dirs_arg,
        )
        if selection_provided
        else all_dirs
    )
    response_payload = format_organize_targets_payload(
        bridge.project_root,
        dirs,
        max_files=max_files,
        selected_targets=selected_targets_arg,
        selected_dirs=selected_dirs_arg,
    )
    matched_dirs = [item.rel_dir for item in dirs]
    matched_selected: List[str] = (
        [str(x) for x in (response_payload.get("selected_files") or ())]
        if file_selection.provided
        else matched_dirs
    )
    if hasattr(bridge._binding_manager, "set_target_selection"):
        bridge._binding_manager.set_target_selection(
            "organize",
            candidates=all_candidate_dirs,
            selected_files=matched_selected,
            selection_provided=selection_provided,
        )

    total_target_files = sum(item.file_count for item in dirs)
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] 📁 階層整理対象抽出: 対象ファイル {total_target_files} 件 "
        f"({len(dirs)} 階層, 基準: 同一階層ファイル数 >= {max_files})",
        flush=True,
    )
    return int(HTTPStatus.OK), response_payload

def handle_organize_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """現在の空タブで自動階層整理を開始するための対象ディレクトリ整理指示+最新要約テキストを返す。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    target_info, target_err = validate_organize_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ディレクトリ指定が不正です"}
        if target_err == EMPTY_ORGANIZE_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    if int(target_info["file_count"]) == 0:
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped_empty": True,
            "target_dir": target_info["rel_dir"],
            "file_count": 0,
            "allow_reorganize": bool(target_info["allow_reorganize"]),
            "message": f"対象ディレクトリ直下に整理対象ファイルが残っていません: {target_info['rel_dir']}",
        }

    allow_rename = bool(target_info["allow_rename"])
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = _extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_rename,
        default_allow_move=allow_reorganize,
    )
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
                organize_options=organize_opts,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理プロンプトの生成に失敗しました: {e}",
            }
        if req_tab_id:
            bridge._handoff_manager.clear_tab_patch(req_tab_id)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, allow_rename)
            if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, organize_opts)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.DIR_ORGANIZE.value)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            bridge._handoff_manager.consume_auto_tab_if_tracked(
                req_tab_id,
                bridge.get_patch_handoff_max_tabs(),
            )
        else:
            bridge._handoff_manager.clear_tab_patch("")

    timestamp = datetime.now().strftime("%H:%M:%S")
    rename_label = "リネーム許可" if allow_rename else "リネーム禁止"
    print(
        f"\n[{timestamp}] 📁 階層整理開始 ({target_info['dir_index']}/{target_info['total_dirs']} · ステップ {target_info['batch_index']}): "
        f"{target_info['rel_dir']} ({target_info['file_count']} ファイル / {rename_label})",
        flush=True,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "target_dir": target_info["rel_dir"],
        "file_count": target_info["file_count"],
        "max_files": target_info["max_files"],
        "batch_index": target_info["batch_index"],
        "allow_rename": allow_rename,
        "allow_reorganize": bool(target_info["allow_reorganize"]),
        "combined_text": combined_text,
    }
    if organize_opts is not None:
        resp["allow_split"] = organize_opts.allow_split
        resp["allow_move"] = organize_opts.allow_move
        resp["organize_options"] = organize_opts.to_dict()
    return int(HTTPStatus.OK), resp

def handle_organize_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """次の階層整理対象ディレクトリを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    target_info, target_err = validate_organize_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ディレクトリ指定が不正です"}
        if target_err == EMPTY_ORGANIZE_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    if int(target_info["file_count"]) == 0:
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped_empty": True,
            "target_dir": target_info["rel_dir"],
            "file_count": 0,
            "message": f"対象ディレクトリ直下に整理対象ファイルが残っていません: {target_info['rel_dir']}",
        }

    new_chat_url = _normalize_new_chat_url(payload.get("new_chat_url"))
    allow_rename = bool(target_info["allow_rename"])
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = _extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_rename,
        default_allow_move=allow_reorganize,
    )
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
                organize_options=organize_opts,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理プロンプトの生成に失敗しました: {e}",
            }
        bridge._handoff_manager.clear_tab_patch(req_tab_id)
        bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
        bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
        bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.DIR_ORGANIZE.value)
        if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        source_notice, source_is_error = _extract_source_notice(payload)
        create_kwargs: Dict[str, Any] = {
            "source_tab_id": "",
            "new_chat_url": new_chat_url,
            "response_text": "",
            "summary_text": summary_text,
            "remaining_auto_tabs": max_tabs,
            "handoff_kind": HandoffKind.DIR_ORGANIZE,
            "target_file": str(target_info["rel_dir"]),
            "raw_combined_text": combined_text,
            "source_command_notice": source_notice,
            "source_command_is_error": source_is_error,
            "allow_rename": allow_rename,
        }
        if organize_opts is not None:
            create_kwargs["organize_options"] = organize_opts.to_dict()
        handoff = bridge._handoff_manager.create(**create_kwargs)

    timestamp = datetime.now().strftime("%H:%M:%S")
    rename_label = "リネーム許可" if allow_rename else "リネーム禁止"
    print(
        f"\n[{timestamp}] 📁 階層整理引き継ぎ ({target_info['dir_index']}/{target_info['total_dirs']} · ステップ {target_info['batch_index']}): "
        f"{target_info['rel_dir']} ({target_info['file_count']} ファイル / {rename_label}) -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "target_dir": target_info["rel_dir"],
        "file_count": target_info["file_count"],
        "max_files": target_info["max_files"],
        "batch_index": target_info["batch_index"],
        "allow_rename": allow_rename,
        "allow_reorganize": bool(target_info["allow_reorganize"]),
        "message": "階層整理の次ステップを新規タブへ引き継ぎます",
    }
    if organize_opts is not None:
        resp["allow_split"] = organize_opts.allow_split
        resp["allow_move"] = organize_opts.allow_move
        resp["organize_options"] = organize_opts.to_dict()
    return int(HTTPStatus.OK), resp
