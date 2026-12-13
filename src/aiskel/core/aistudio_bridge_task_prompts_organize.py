"""Module: @role: ブリッジ経由の自動階層整理対象ディレクトリ抽出およびプロンプト／引き継ぎハンドラを提供する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize import (
    build_organize_combined_text,
    collect_organize_targets_sorted_by_count,
    extract_organize_selection_filters,
    filter_organize_targets_by_selection,
    format_organize_targets_payload,
    validate_organize_target_request,
)
from .aistudio_auto_organize_file_targets import (
    collect_organize_candidate_files,
    format_organize_candidate_files_payload,
    validate_organize_file_request,
)
from .aistudio_auto_organize_prompts import (
    ORGANIZE_PHASE_SPLIT,
    build_organize_file_combined_text,
    resolve_phase_organize_options,
)
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_task_prompts_helpers import (
    attach_organize_options_to_response,
    extract_organize_phase_from_payload,
    extract_source_notice,
    extract_target_info_organize_options,
    reset_tab_state_for_handoff,
    reset_tab_state_for_prompt,
    validate_bridge_tab_request,
)
from .aistudio_bridge_types import (
    EMPTY_ORGANIZE_SELECTION_MESSAGE,
    resolve_bridge_allow_reorganize,
)
from .aistudio_handoff import HandoffKind, load_project_summary_text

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
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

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

    phase, phase_err = extract_organize_phase_from_payload(payload)
    if phase_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": phase_err}

    allow_rename = bool(target_info["allow_rename"])
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_rename,
        default_allow_move=allow_reorganize,
    )
    if phase is not None:
        if organize_opts is None and phase == ORGANIZE_PHASE_SPLIT:
            organize_opts = OrganizeOptions(allow_split=True, allow_rename=False, allow_move=False)
        elif organize_opts is not None:
            organize_opts = resolve_phase_organize_options(organize_opts, phase)
            if not organize_opts.any_enabled:
                return int(HTTPStatus.BAD_REQUEST), {
                    "ok": False,
                    "message": f"指定フェーズ({phase})で有効な自動整理オプションがありません",
                }
        if organize_opts is not None:
            allow_rename = organize_opts.allow_rename
            allow_reorganize = organize_opts.allows_reorganize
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
                phase=phase,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理プロンプトの生成に失敗しました: {e}",
            }
        reset_tab_state_for_prompt(
            bridge,
            req_tab_id,
            mode=HandoffKind.DIR_ORGANIZE.value,
            organize_policy=allow_rename,
            organize_opts=organize_opts,
        )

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
        "allow_reorganize": allow_reorganize,
        "combined_text": combined_text,
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=False)
    return int(HTTPStatus.OK), resp

def handle_organize_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """次の階層整理対象ディレクトリを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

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

    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        record_tab_site=True,
    )
    allow_rename = bool(target_info["allow_rename"])
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = extract_target_info_organize_options(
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
        reset_tab_state_for_handoff(bridge, req_tab_id, mode=HandoffKind.DIR_ORGANIZE.value)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        source_notice, source_is_error = extract_source_notice(payload)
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
            "source_site": source_site,
            "source_url": source_url,
        }
        if organize_opts is not None:
            create_kwargs["organize_options"] = organize_opts.to_dict()
        handoff = create_handoff_with_site(bridge._handoff_manager, **create_kwargs)

    timestamp = datetime.now().strftime("%H:%M:%S")
    rename_label = "リネーム許可" if allow_rename else "リネーム禁止"
    print(
        f"\n[{timestamp}] 📁 階層整理引き継ぎ ({target_info['dir_index']}/{target_info['total_dirs']} · ステップ {target_info['batch_index']}): "
        f"{target_info['rel_dir']} ({target_info['file_count']} ファイル / {rename_label}) -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    handoff_site, handoff_url = extract_handoff_site_fields(
        handoff,
        fallback_site=source_site,
        fallback_url=source_url,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "source_site": handoff_site,
        "source_url": handoff_url,
        "target_dir": target_info["rel_dir"],
        "file_count": target_info["file_count"],
        "max_files": target_info["max_files"],
        "batch_index": target_info["batch_index"],
        "allow_rename": allow_rename,
        "allow_reorganize": allow_reorganize,
        "message": "階層整理の次ステップを新規タブへ引き継ぎます",
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=False)
    return int(HTTPStatus.OK), resp

def handle_organize_files(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """プロジェクト内の自動整理候補ファイル一覧を返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    _, file_selection, sel_err = extract_organize_selection_filters(payload, bridge.project_root)
    if sel_err is not None:
        body: Dict[str, object] = {"ok": False, "message": sel_err}
        if file_selection.is_empty_selection:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    selected_arg = file_selection.items if file_selection.provided else None
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            files = collect_organize_candidate_files(
                bridge.project_root,
                bridge_output_dir,
                selected_files=selected_arg,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"自動整理候補ファイル一覧の取得に失敗しました: {e}",
            }

    resp = format_organize_candidate_files_payload(
        bridge.project_root,
        files,
        selected_files=selected_arg,
    )
    return int(HTTPStatus.OK), resp

def handle_organize_file_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """選択された1ファイルに対する自動整理プロンプトと最新要約テキストを返す。"""
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    bridge_output_dir = getattr(bridge, "output_dir", None)
    target_info, target_err = validate_organize_file_request(
        bridge.project_root,
        payload,
        output_dir=bridge_output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err == EMPTY_ORGANIZE_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    phase, phase_err = extract_organize_phase_from_payload(payload)
    if phase_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": phase_err}

    organize_opts = extract_target_info_organize_options(target_info)
    if organize_opts is not None and phase is not None:
        organize_opts = resolve_phase_organize_options(organize_opts, phase)
        if not organize_opts.any_enabled:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": f"指定フェーズ({phase})で有効な自動整理オプションがありません",
            }
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_file_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                organize_options=organize_opts,
                phase=phase,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"自動整理プロンプトの生成に失敗しました: {e}",
            }
        reset_tab_state_for_prompt(
            bridge,
            req_tab_id,
            mode=HandoffKind.DIR_ORGANIZE.value,
            organize_policy=bool(organize_opts.allow_rename if organize_opts is not None else target_info["allow_rename"]),
            organize_opts=organize_opts,
        )

    resp: Dict[str, object] = {
        "ok": True,
        "target_file": target_info["rel_path"],
        "lines": target_info["lines"],
        "chars": target_info["chars"],
        "file_index": target_info["file_index"],
        "total_files": target_info["total_files"],
        "remaining_files": target_info["remaining_files"],
        "allow_reorganize": bool(
            organize_opts.allows_reorganize if organize_opts is not None else target_info["allow_reorganize"]
        ),
        "combined_text": combined_text,
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=True)
    return int(HTTPStatus.OK), resp

def handle_organize_file_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """次の選択ファイルを新規チャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    bridge_output_dir = getattr(bridge, "output_dir", None)
    target_info, target_err = validate_organize_file_request(
        bridge.project_root,
        payload,
        output_dir=bridge_output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err == EMPTY_ORGANIZE_SELECTION_MESSAGE:
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        record_tab_site=True,
    )
    phase, phase_err = extract_organize_phase_from_payload(payload)
    if phase_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": phase_err}

    organize_opts = extract_target_info_organize_options(target_info)
    if organize_opts is not None and phase is not None:
        organize_opts = resolve_phase_organize_options(organize_opts, phase)
        if not organize_opts.any_enabled:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": f"指定フェーズ({phase})で有効な自動整理オプションがありません",
            }
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_file_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
                organize_options=organize_opts,
                phase=phase,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"自動整理プロンプトの生成に失敗しました: {e}",
            }
        reset_tab_state_for_handoff(bridge, req_tab_id, mode=HandoffKind.DIR_ORGANIZE.value)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        source_notice, source_is_error = extract_source_notice(payload)
        create_kwargs: Dict[str, Any] = {
            "source_tab_id": "",
            "new_chat_url": new_chat_url,
            "response_text": "",
            "summary_text": summary_text,
            "remaining_auto_tabs": max_tabs,
            "handoff_kind": HandoffKind.DIR_ORGANIZE,
            "target_file": str(target_info["rel_path"]),
            "raw_combined_text": combined_text,
            "source_command_notice": source_notice,
            "source_command_is_error": source_is_error,
            "allow_rename": bool(
                organize_opts.allow_rename if organize_opts is not None else target_info["allow_rename"]
            ),
            "source_site": source_site,
            "source_url": source_url,
        }
        if organize_opts is not None:
            create_kwargs["organize_options"] = organize_opts.to_dict()
        handoff = create_handoff_with_site(bridge._handoff_manager, **create_kwargs)

    handoff_site, handoff_url = extract_handoff_site_fields(
        handoff,
        fallback_site=source_site,
        fallback_url=source_url,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "source_site": handoff_site,
        "source_url": handoff_url,
        "target_file": target_info["rel_path"],
        "file_index": target_info["file_index"],
        "total_files": target_info["total_files"],
        "remaining_files": target_info["remaining_files"],
        "allow_reorganize": bool(
            organize_opts.allows_reorganize if organize_opts is not None else target_info["allow_reorganize"]
        ),
        "message": "次の選択ファイルの自動整理を新規タブへ引き継ぎます",
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=True)
    return int(HTTPStatus.OK), resp
