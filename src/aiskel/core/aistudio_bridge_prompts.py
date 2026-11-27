"""Module: @role: ブリッジ経由のプロンプト取得・要約統合・肥大化ファイル抽出および自動分割リクエスト処理を担当する。"""
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlsplit

from .aistudio_auto_organize import (
    build_organize_combined_text,
    collect_organize_targets_sorted_by_count,
    format_organize_targets_payload,
    validate_organize_target_request,
)
from .aistudio_auto_split import (
    build_split_combined_text,
    collect_bloat_targets_sorted_by_size,
    format_bloat_targets_payload,
    validate_split_target_request,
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
from ..config import load_two_stage_config_from_meta
from .aistudio_prompts import (
    PromptPattern,
    list_prompt_patterns,
    load_prompt_for_pattern,
)
from .scope_builder import build_directory_index_text
from .token_counter import estimate_tokens

DEFAULT_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"

def get_prompt_response(
    project_root: Path,
    pattern: str = PromptPattern.DEFAULT.value,
    output_dir: Optional[Path] = None,
) -> Tuple[int, Dict[str, object]]:
    """指定パターンに対応する自動貼り付け用プロンプト文字列を返す。"""
    try:
        prompt_text = load_prompt_for_pattern(project_root, pattern, output_dir=output_dir)
    except ValueError as e:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": str(e),
            "available_patterns": list(list_prompt_patterns()),
        }
    normalized = (pattern or "").strip().lower() or PromptPattern.DEFAULT.value
    return int(HTTPStatus.OK), {
        "ok": True,
        "pattern": normalized,
        "prompt": prompt_text,
        "available_patterns": list(list_prompt_patterns()),
    }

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

def handle_summary_prompt(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """最新のプロジェクト要約バンドル(または2段階探索インデックス)と指定パターンのプロンプトを取得し統合テキストを返す。"""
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
            return int(HTTPStatus.OK), {
                "ok": True,
                "pattern": PromptPattern.DISCOVERY.value,
                "two_stage_used": True,
                "full_tokens": full_tokens,
                "index_tokens": index_tokens,
                "prompt": prompt_text,
                "summary": index_text,
                "combined_text": combined_text,
                "available_patterns": list(list_prompt_patterns()),
            }

    combined_text = format_summary_prompt_text(requested_prompt_text, full_summary_text)
    return int(HTTPStatus.OK), {
        "ok": True,
        "pattern": pattern.lower(),
        "two_stage_used": False,
        "full_tokens": full_tokens,
        "index_tokens": full_tokens,
        "prompt": requested_prompt_text,
        "summary": full_summary_text,
        "combined_text": combined_text,
        "available_patterns": list(list_prompt_patterns()),
    }

def handle_bloat_targets(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """aiskel b 基準でプロジェクト内の肥大化ファイルを検出し、ファイルサイズ降順の一覧を返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    with bridge._exec_lock:
        try:
            bloated, max_lines, max_chars = collect_bloat_targets_sorted_by_size(
                bridge.project_root,
                bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"肥大化ファイルの検出に失敗しました: {e}",
            }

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
    )
    if target_err is not None or target_info is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": target_err or "対象ファイル指定が不正です"}

    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_split_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"分割プロンプトの生成に失敗しました: {e}",
            }
        if req_tab_id:
            bridge._handoff_manager.clear_tab_patch(req_tab_id)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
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
    return int(HTTPStatus.OK), {
        "ok": True,
        "target_file": target_info["rel_path"],
        "combined_text": combined_text,
    }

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
    )
    if target_err is not None or target_info is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": target_err or "対象ファイル指定が不正です"}

    new_chat_url = str(payload.get("new_chat_url") or DEFAULT_NEW_CHAT_URL).strip()
    parsed_url = urlsplit(new_chat_url)
    if parsed_url.scheme.lower() != "https" or (parsed_url.hostname or "").lower() != "aistudio.google.com":
        new_chat_url = DEFAULT_NEW_CHAT_URL

    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_split_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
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
        raw_notice = payload.get("source_command_notice")
        cleaned_notice = raw_notice.strip() if isinstance(raw_notice, str) else ""
        source_notice = (cleaned_notice[:357] + "...") if len(cleaned_notice) > 360 else cleaned_notice
        source_is_error = bool(payload.get("source_command_is_error"))
        handoff = bridge._handoff_manager.create(
            source_tab_id="",
            new_chat_url=new_chat_url,
            response_text="",
            summary_text=summary_text,
            remaining_auto_tabs=max_tabs,
            handoff_kind=HandoffKind.FILE_SPLIT,
            target_file=str(target_info["rel_path"]),
            raw_combined_text=combined_text,
            source_command_notice=source_notice,
            source_command_is_error=source_is_error,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ✂ 自動分割引き継ぎ ({target_info['file_index']}/{target_info['total_files']}): "
        f"{target_info['rel_path']} -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "skipped": False,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "target_file": target_info["rel_path"],
        "message": "次ファイルの自動分割を新規タブへ引き継ぎます",
    }

def handle_organize_targets(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """同一階層のファイル数が多いディレクトリを検出し、ファイル数降順の一覧を返す。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    with bridge._exec_lock:
        try:
            dirs, max_files = collect_organize_targets_sorted_by_count(
                bridge.project_root,
                bridge.output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理対象ディレクトリの検出に失敗しました: {e}",
            }

    total_target_files = sum(item.file_count for item in dirs)
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] 📁 階層整理対象抽出: 対象ファイル {total_target_files} 件 "
        f"({len(dirs)} 階層, 基準: 同一階層ファイル数 >= {max_files})",
        flush=True,
    )
    return int(HTTPStatus.OK), format_organize_targets_payload(
        bridge.project_root,
        dirs,
        max_files=max_files,
    )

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
    )
    if target_err is not None or target_info is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": target_err or "対象ディレクトリ指定が不正です"}

    if int(target_info["file_count"]) == 0:
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped_empty": True,
            "target_dir": target_info["rel_dir"],
            "file_count": 0,
            "message": f"対象ディレクトリ直下に整理対象ファイルが残っていません: {target_info['rel_dir']}",
        }

    allow_rename = bool(target_info["allow_rename"])
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"階層整理プロンプトの生成に失敗しました: {e}",
            }
        if req_tab_id:
            bridge._handoff_manager.clear_tab_patch(req_tab_id)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, allow_rename)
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
    return int(HTTPStatus.OK), {
        "ok": True,
        "target_dir": target_info["rel_dir"],
        "file_count": target_info["file_count"],
        "max_files": target_info["max_files"],
        "batch_index": target_info["batch_index"],
        "allow_rename": allow_rename,
        "combined_text": combined_text,
    }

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
    )
    if target_err is not None or target_info is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": target_err or "対象ディレクトリ指定が不正です"}

    if int(target_info["file_count"]) == 0:
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped_empty": True,
            "target_dir": target_info["rel_dir"],
            "file_count": 0,
            "message": f"対象ディレクトリ直下に整理対象ファイルが残っていません: {target_info['rel_dir']}",
        }

    new_chat_url = str(payload.get("new_chat_url") or DEFAULT_NEW_CHAT_URL).strip()
    parsed_url = urlsplit(new_chat_url)
    if parsed_url.scheme.lower() != "https" or (parsed_url.hostname or "").lower() != "aistudio.google.com":
        new_chat_url = DEFAULT_NEW_CHAT_URL

    allow_rename = bool(target_info["allow_rename"])
    bridge_output_dir = getattr(bridge, "output_dir", None)
    with bridge._exec_lock:
        try:
            summary_text = load_project_summary_text(bridge.project_root)
            combined_text = build_organize_combined_text(
                bridge.project_root,
                target_info,
                summary_text,
                output_dir=bridge_output_dir,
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
        raw_notice = payload.get("source_command_notice")
        cleaned_notice = raw_notice.strip() if isinstance(raw_notice, str) else ""
        source_notice = (cleaned_notice[:357] + "...") if len(cleaned_notice) > 360 else cleaned_notice
        source_is_error = bool(payload.get("source_command_is_error"))
        handoff = bridge._handoff_manager.create(
            source_tab_id="",
            new_chat_url=new_chat_url,
            response_text="",
            summary_text=summary_text,
            remaining_auto_tabs=max_tabs,
            handoff_kind=HandoffKind.DIR_ORGANIZE,
            target_file=str(target_info["rel_dir"]),
            raw_combined_text=combined_text,
            source_command_notice=source_notice,
            source_command_is_error=source_is_error,
            allow_rename=allow_rename,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    rename_label = "リネーム許可" if allow_rename else "リネーム禁止"
    print(
        f"\n[{timestamp}] 📁 階層整理引き継ぎ ({target_info['dir_index']}/{target_info['total_dirs']} · ステップ {target_info['batch_index']}): "
        f"{target_info['rel_dir']} ({target_info['file_count']} ファイル / {rename_label}) -> 新規タブへ移行します (自動新タブ上限: {max_tabs})",
        flush=True,
    )
    return int(HTTPStatus.OK), {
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
        "message": "階層整理の次ステップを新規タブへ引き継ぎます",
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

    new_chat_url = str(payload.get("new_chat_url") or DEFAULT_NEW_CHAT_URL).strip()
    parsed_url = urlsplit(new_chat_url)
    if parsed_url.scheme.lower() != "https" or (parsed_url.hostname or "").lower() != "aistudio.google.com":
        new_chat_url = DEFAULT_NEW_CHAT_URL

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
