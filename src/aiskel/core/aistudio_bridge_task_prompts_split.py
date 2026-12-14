"""Module: @role: ブリッジ経由の自動分割対象ファイル抽出およびプロンプト／引き継ぎハンドラを提供する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize_prompts import ORGANIZE_PHASE_SPLIT
from .aistudio_auto_split import (
    NO_BLOATED_SPLIT_TARGETS_MESSAGE,
    build_split_combined_text,
    collect_bloat_targets_sorted_by_size,
    filter_bloat_targets_by_selection,
    format_bloat_targets_payload,
    validate_split_target_request,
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
    EMPTY_SPLIT_SELECTION_MESSAGE,
    extract_target_selection_filter,
    resolve_bridge_allow_reorganize,
)
from .aistudio_handoff import HandoffKind, load_project_summary_text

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
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    target_info, target_err = validate_split_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err in (EMPTY_SPLIT_SELECTION_MESSAGE, NO_BLOATED_SPLIT_TARGETS_MESSAGE):
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    phase, phase_err = extract_organize_phase_from_payload(payload)
    if phase_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": phase_err}
    if phase is not None and phase != ORGANIZE_PHASE_SPLIT:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": f"コード分割エンドポイントではフェーズ '{phase}' を指定できません",
        }

    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_reorganize,
        default_allow_move=allow_reorganize,
    )
    if phase == ORGANIZE_PHASE_SPLIT:
        # 自動整理のコード分割フェーズではリネーム・階層移動を混在させない
        allow_reorganize = False
        organize_opts = OrganizeOptions(allow_split=True, allow_rename=False, allow_move=False)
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
        reset_tab_state_for_prompt(
            bridge,
            req_tab_id,
            mode=HandoffKind.FILE_SPLIT.value,
            organize_policy=None,
            organize_opts=organize_opts,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ✂ 自動分割開始 ({target_info['file_index']}/{target_info['total_files']}): "
        f"{target_info['rel_path']}",
        flush=True,
    )
    resp: Dict[str, object] = {
        "ok": True,
        "target_file": target_info["rel_path"],
        "allow_reorganize": allow_reorganize,
        "combined_text": combined_text,
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=True)
    return int(HTTPStatus.OK), resp

def handle_split_handoff(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """次の分割対象ファイルを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
    req_tab_id, tab_err_resp = validate_bridge_tab_request(bridge, payload)
    if tab_err_resp is not None or req_tab_id is None:
        return tab_err_resp or (int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id が不正です"})

    target_info, target_err = validate_split_target_request(
        bridge.project_root,
        payload,
        output_dir=bridge.output_dir,
        default_allow_reorganize=resolve_bridge_allow_reorganize(bridge),
    )
    if target_err is not None or target_info is None:
        body: Dict[str, object] = {"ok": False, "message": target_err or "対象ファイル指定が不正です"}
        if target_err in (EMPTY_SPLIT_SELECTION_MESSAGE, NO_BLOATED_SPLIT_TARGETS_MESSAGE):
            body["skipped"] = True
        return int(HTTPStatus.BAD_REQUEST), body

    phase, phase_err = extract_organize_phase_from_payload(payload)
    if phase_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": phase_err}
    if phase is not None and phase != ORGANIZE_PHASE_SPLIT:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": f"コード分割エンドポイントではフェーズ '{phase}' を指定できません",
        }

    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        record_tab_site=True,
    )
    allow_reorganize = bool(target_info.get("allow_reorganize", resolve_bridge_allow_reorganize(bridge)))
    organize_opts = extract_target_info_organize_options(
        target_info,
        default_allow_rename=allow_reorganize,
        default_allow_move=allow_reorganize,
    )
    if phase == ORGANIZE_PHASE_SPLIT:
        # 自動整理のコード分割フェーズではリネーム・階層移動を混在させない
        allow_reorganize = False
        organize_opts = OrganizeOptions(allow_split=True, allow_rename=False, allow_move=False)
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
        reset_tab_state_for_handoff(bridge, req_tab_id, mode=HandoffKind.FILE_SPLIT.value)
        max_tabs = bridge.get_patch_handoff_max_tabs()
        source_notice, source_is_error = extract_source_notice(payload)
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
            "source_site": source_site,
            "source_url": source_url,
        }
        if organize_opts is not None:
            create_kwargs["organize_options"] = organize_opts.to_dict()
        handoff = create_handoff_with_site(bridge._handoff_manager, **create_kwargs)

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ✂ 自動分割引き継ぎ ({target_info['file_index']}/{target_info['total_files']}): "
        f"{target_info['rel_path']} -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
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
        "target_file": target_info["rel_path"],
        "allow_reorganize": allow_reorganize,
        "message": "次ファイルの自動分割を新規タブへ引き継ぎます",
    }
    if phase is not None:
        resp["organize_phase"] = phase
    attach_organize_options_to_response(resp, organize_opts, include_allow_rename=True)
    return int(HTTPStatus.OK), resp
