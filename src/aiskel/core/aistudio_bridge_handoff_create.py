"""Module: @role: パッチ引き継ぎ生成時の探索分岐・完了合図処理・レビュープロンプト構築および新規タブ引き継ぎレコード登録を担当する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple
from urllib.parse import urlsplit

from .aistudio_bridge_handoff_apply import (
    clear_recovery_stop_safe,
    execute_handoff_precheck,
    record_recovery_stop_safe,
    resolve_config_infer_target,
    resolve_organize_allow_rename,
    validate_handoff_patch_policy,
)
from .aistudio_bridge_types import BridgeStopReason, resolve_bridge_allow_reorganize
from .aistudio_handoff.task_queue import load_pending_task_queue
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    capture_task_handoff_xml_from_response,
    handle_discovery_handoff,
)
from .aistudio_handoff import (
    HandoffKind,
    has_applicable_patch_in_text,
    has_handoff_stop_signal_in_text,
    load_project_summary_text,
)
from .aistudio_handoff.text import extract_discovery_tasks
from .aistudio_prompts import (
    PATCH_HANDOFF_STOP_SIGNAL,
    PromptPattern,
    load_prompt_for_pattern,
)

DEFAULT_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"

def normalize_new_chat_url(raw_url: object) -> str:
    """new_chat_urlがGoogle AI StudioのHTTPS URLであるか検証・正規化する。"""
    new_chat_url = str(raw_url or DEFAULT_NEW_CHAT_URL).strip()
    parsed = urlsplit(new_chat_url)
    if parsed.scheme.lower() != "https" or (parsed.hostname or "").lower() != "aistudio.google.com":
        return DEFAULT_NEW_CHAT_URL
    return new_chat_url

def build_handoff_review_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    is_organize_mode: bool = False,
    allow_rename: Optional[bool] = None,
    config_infer_target: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
) -> str:
    """パッチレビュー用プロンプトを読み込み、設定推論や階層整理モードの補足指示を付与する。"""
    # なぜ必要か: 階層整理や設定推論時は一般パッチ用の移動禁止制約を重複・矛盾注入させないため
    effective_reorg = None if (is_organize_mode or config_infer_target) else allow_reorganize
    review_prompt = load_prompt_for_pattern(
        project_root,
        PromptPattern.PATCH_REVIEW,
        output_dir=output_dir,
        include_constraints=not bool(config_infer_target),
        allow_reorganize=effective_reorg,
    )
    if config_infer_target:
        config_note = (
            f"=== 設定ファイル推論モード補足 ({config_infer_target}) ===\n"
            f"現在は `{config_infer_target}` のみを更新する設定推論モードです。"
            "有効なJSON構文であること、プロジェクトに実在しない架空のテスト/静的解析コマンドを設定していないこと、"
            "および他ファイルへの変更が含まれていないことを必ず確認してください。"
        )
        return f"{review_prompt}\n\n{config_note}"
    if is_organize_mode:
        if allow_rename is True:
            policy_title = "ファイル名変更許可・段階的整理"
            policy_detail = (
                "現在は**段階的階層整理モード（ファイル名変更許可）**です。"
                "移動・リネームに伴うimport・参照更新漏れがないか確認してください。"
            )
        elif allow_rename is False:
            policy_title = "ファイル名変更禁止・段階的整理"
            policy_detail = (
                "現在は**段階的階層整理モード（ファイル名変更禁止）**です。"
                "ファイル名（basename）を変更せずディレクトリ移動のみになっているか必ず確認してください。"
            )
        else:
            policy_title = "段階的整理"
            policy_detail = "現在は**段階的階層整理モード**です。"
        # レビューAIが未選択の残存ファイルまで一括移動させようとする暴走を防止
        incremental_note = (
            "対象ディレクトリの負荷とトークン消費を抑えるため、AIが**1つの責務グループのみを選択して少しずつ整理する段階的整理**を行っています。\n"
            "- 対象ディレクトリ直下に未選択のファイルが多数残っていてもそれは意図通り（後続ステップで整理）であるため、未選択ファイルを勝手に追加移動させないでください。\n"
            "- 今回選択されたファイル群の移動先の妥当性、新規サブディレクトリ直下の `__init__.py`（`@role` 記述）、およびプロジェクト全体の `import`・参照更新漏れがないかのみを厳密に検証してください。"
        )
        policy_note = f"=== 階層整理モード補足（{policy_title}）===\n{policy_detail}\n{incremental_note}"
        return f"{review_prompt}\n\n{policy_note}"
    return review_prompt

def _can_skip_discovery_task(
    bridge: Any,
    *,
    tab_mode: Optional[str],
    is_organize_mode: bool,
    allow_rename: Optional[bool],
    config_infer_target: Optional[str],
) -> bool:
    if config_infer_target or is_organize_mode or allow_rename is not None:
        return False
    if tab_mode in (
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    ):
        return False
    queue = bridge._handoff_manager.get_discovery_queue()
    if queue is None:
        try:
            queue = load_pending_task_queue(bridge.project_root, getattr(bridge, "output_dir", None))
        except Exception:
            queue = None
    return queue is not None

def _handle_stop_without_patch(
    bridge: Any,
    *,
    req_tab_id: str,
    remaining_before: int,
    allow_rename: Optional[bool],
    config_infer_target: Optional[str],
    dedup_key: str,
    is_organize_mode: bool = False,
    response_text: str = "",
    turn_id: str = "",
) -> Tuple[int, Dict[str, object]]:
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else None
    )
    next_task_info: Dict[str, object] = {}
    if (
        not config_infer_target
        and not is_organize_mode
        and allow_rename is None
        and tab_mode == HandoffKind.DISCOVERY.value
    ):
        try:
            next_task_info = advance_next_discovery_task_handoff(
                bridge,
                source_tab_id=req_tab_id,
                prev_apply_message="変更なし完了（完了合図検知）",
                prev_test_failed=False,
                store_pending_external=False,
                prev_task_outcome="no_change",
            )
        except Exception as e:
            next_task_info = {
                "has_queue": True,
                "advanced": False,
                "all_tasks_completed": False,
                "error": str(e).strip() or type(e).__name__,
            }
    recovery_state: Optional[Dict[str, object]] = None
    if not next_task_info.get("error"):
        if req_tab_id:
            if hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(req_tab_id, None)
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, None)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
                bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)
        clear_recovery_stop_safe(bridge, req_tab_id)
        if dedup_key:
            bridge._recent_keys.append(dedup_key)
    else:
        err_text = str(next_task_info["error"])
        recovery_state = record_recovery_stop_safe(
            bridge,
            tab_id=req_tab_id,
            reason=BridgeStopReason.HANDOFF_ERROR.value,
            message=f"次タスク引き継ぎに失敗しました: {err_text}",
            detail=err_text,
            response_text=response_text,
            tab_mode=tab_mode or "",
            turn_id=turn_id,
            can_skip_task=True,
            has_pending_patch=False,
        )
    timestamp = datetime.now().strftime("%H:%M:%S")
    if next_task_info.get("error"):
        print(
            f"⚠ 次タスクの引き継ぎ生成に失敗しました: {next_task_info['error']}",
            file=sys.stderr,
            flush=True,
        )
    elif not next_task_info.get("advanced") and not next_task_info.get("all_tasks_completed"):
        print(
            f"\n[{timestamp}] ✅ 欠陥なし完了合図({PATCH_HANDOFF_STOP_SIGNAL})を検知 -> 適用対象の置換コードがないため新規タブは作成しません",
            flush=True,
        )
    resp_body: Dict[str, object] = {
        "ok": True,
        "skipped": True,
        "stop_signal_detected": True,
        "has_patch": False,
        "has_target_patch": False,
        "limit_reached": False,
        "remaining_auto_tabs": remaining_before,
        "copied_to_clipboard": False,
        "apply_attempted": False,
        "applied": False,
        "apply_exit_code": None,
        "apply_message": "",
        "message": "完了合図を検知したため新規タブは作成しませんでした（適用対象の置換コードなし）",
    }
    if next_task_info.get("advanced"):
        task_idx = next_task_info.get("task_index")
        task_tot = next_task_info.get("total_tasks")
        resp_body["no_change_completed"] = True
        resp_body["next_task_handoff"] = True
        resp_body["handoff_id"] = next_task_info.get("handoff_id")
        resp_body["new_chat_url"] = next_task_info.get("new_chat_url")
        resp_body["task_index"] = task_idx
        resp_body["total_tasks"] = task_tot
        resp_body["target_file"] = next_task_info.get("target_file")
        resp_body["message"] = f"完了合図により変更なし完了とし、次タスク ({task_idx}/{task_tot}) へ引き継ぎます"
    elif next_task_info.get("all_tasks_completed"):
        resp_body["no_change_completed"] = True
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
        resp_body["message"] = "完了合図により変更なし完了とし、全分割タスクが完了しました"
    elif next_task_info.get("error"):
        err_text = str(next_task_info["error"])
        resp_body["next_task_error"] = err_text
        resp_body["can_skip_task"] = True
        resp_body["message"] = f"完了合図を検知しましたが、次タスクの引き継ぎ生成に失敗しました: {err_text}"
        if recovery_state is not None:
            resp_body["recovery"] = recovery_state
    return int(HTTPStatus.OK), resp_body

def _handle_auto_tab_limit_reached(
    bridge: Any,
    *,
    req_tab_id: str,
    response_text: str,
    ignored_self_stop: bool,
    allow_rename: Optional[bool],
    config_infer_target: Optional[str],
    dedup_key: str,
) -> Tuple[int, Dict[str, object]]:
    if ignored_self_stop:
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(
            f"\n[{timestamp}] ⚠ 修正パッチを含む応答内の終了合図は無効化しました（自動新タブ上限到達のため適用へ進みます）",
            flush=True,
        )
    bridge._handoff_manager.record_detected_patch(response_text, tab_id=req_tab_id)
    status_code, body = bridge._run_terminal_auto_apply(
        req_tab_id=req_tab_id,
        target_patch=response_text,
        has_patch=True,
        stop_signal_detected=False,
        limit_reached=True,
        remaining_auto_tabs=0,
        success_message="新規タブ自動作成の回数制限に達したため最後に検知した置換コードを aiskel a で適用しました",
        log_banner="📋 パッチ出力(<<<< ==== >>>>)を検知（新規タブ自動作成の回数制限到達） -> 最後に検知した置換コードを aiskel a で実行します",
        allow_rename=allow_rename,
        config_infer_target=config_infer_target,
    )
    body["self_stop_ignored"] = ignored_self_stop
    if dedup_key and not body.get("next_task_error"):
        bridge._recent_keys.append(dedup_key)
    return status_code, body

def handle_handoff_create(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """<<<< ==== >>>> 出力応答を受領し、応答コピー・要約読込・引き継ぎレコード登録またはaiskel a自動適用を実行する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    raw_response = payload.get("response_text")
    response_text = raw_response if isinstance(raw_response, str) else ""
    stop_requested = (payload.get("stop_handoff") is True) or has_handoff_stop_signal_in_text(response_text)
    has_patch = bool(response_text.strip() and has_applicable_patch_in_text(response_text))
    current_tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else None
    )
    discovery_allowed_by_mode = (
        payload.get("discovery_mode") is True
        or (
            payload.get("discovery_mode") is not False
            and current_tab_mode not in (
                HandoffKind.DISCOVERY.value,
                HandoffKind.FILE_SPLIT.value,
                HandoffKind.DIR_ORGANIZE.value,
                HandoffKind.CONFIG_INFER.value,
            )
        )
    )
    has_discovery = bool(
        not has_patch
        and not stop_requested
        and discovery_allowed_by_mode
        and extract_discovery_tasks(response_text)
    )

    turn_id = str(payload.get("turn_id") or "").strip()
    new_chat_url = normalize_new_chat_url(payload.get("new_chat_url"))

    if has_discovery:
        discovery_dedup_key = f"DISCOVERY::{req_tab_id}::{turn_id}" if turn_id else ""
        return handle_discovery_handoff(
            bridge,
            payload,
            req_tab_id=req_tab_id,
            response_text=response_text,
            new_chat_url=new_chat_url,
            dedup_key=discovery_dedup_key,
        )

    if payload.get("discovery_mode") is True and stop_requested and not has_patch:
        if req_tab_id and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
        if callable(clear_stop_fn):
            clear_stop_fn(req_tab_id)
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(
            f"\n[{timestamp}] ✅ 1度目探索の終了合図を検知 -> タスク分割を行わず正常終了しました",
            flush=True,
        )
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped": True,
            "discovery_stopped": True,
            "stop_signal_detected": True,
            "has_patch": False,
            "has_target_patch": False,
            "limit_reached": False,
            "apply_attempted": False,
            "applied": False,
            "message": "終了合図を検知したため1度目探索を終了しました",
        }

    if not has_patch and not stop_requested:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "パッチ区切り記号(<<<< ==== >>>>)または有効な移動・名前変更ディレクティブを含む応答テキストがありません",
        }

    # コード修正パッチを出力したAI自身の終了判断は無効化し、次タブのAIへ判定を委ねる
    ignored_self_stop = False
    if has_patch and stop_requested:
        stop_requested = False
        ignored_self_stop = True

    dedup_key = f"HANDOFF::{req_tab_id}::{turn_id}" if turn_id else ""
    force_handoff = payload.get("force") is True

    with bridge._exec_lock:
        if (not force_handoff) and dedup_key and dedup_key in bridge._recent_keys:
            return int(HTTPStatus.OK), {
                "ok": True,
                "skipped": True,
                "duplicate_skipped": True,
                "stop_signal_detected": stop_requested,
                "has_patch": has_patch,
                "message": "同一ターンのパッチ引き継ぎは処理済みのためスキップしました",
            }

        is_organize_mode, allow_rename = resolve_organize_allow_rename(bridge, payload, req_tab_id)
        if is_organize_mode and allow_rename is not None and req_tab_id:
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, allow_rename)
        # _run_terminal_auto_apply互換維持のため整理モード時はtab_modeをDIR_ORGANIZEへ正規化
        if is_organize_mode and req_tab_id and current_tab_mode != HandoffKind.DIR_ORGANIZE.value:
            if hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.DIR_ORGANIZE.value)
        config_infer_target = resolve_config_infer_target(bridge, payload, req_tab_id)
        if config_infer_target and req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, config_infer_target)

        if response_text.strip() and not config_infer_target and not is_organize_mode and allow_rename is None:
            if current_tab_mode in (None, HandoffKind.DISCOVERY.value):
                try:
                    capture_task_handoff_xml_from_response(
                        bridge,
                        tab_id=req_tab_id,
                        response_text=response_text,
                    )
                except Exception as e:
                    print(f"⚠ task_handoff XMLの保存に失敗しました: {e}", file=sys.stderr, flush=True)

        max_tabs = bridge.get_patch_handoff_max_tabs()
        remaining_before = bridge._handoff_manager.get_remaining_auto_tabs(req_tab_id, default_limit=max_tabs)
        if stop_requested:
            if has_patch:
                bridge._handoff_manager.record_detected_patch(response_text, tab_id=req_tab_id)
            target_patch = response_text if has_patch else bridge._handoff_manager.get_last_detected_patch(req_tab_id)
            if not target_patch:
                return _handle_stop_without_patch(
                    bridge,
                    req_tab_id=req_tab_id,
                    remaining_before=remaining_before,
                    allow_rename=allow_rename,
                    config_infer_target=config_infer_target,
                    dedup_key=dedup_key,
                    is_organize_mode=is_organize_mode,
                    response_text=response_text,
                    turn_id=turn_id,
                )
            # 最終適用フェーズ到達後は適用失敗リトライ時に再度レビュー新タブを開かないよう残数を確定消費
            bridge._handoff_manager.consume_auto_tab_if_tracked(req_tab_id, 0)
            status_code, body = bridge._run_terminal_auto_apply(
                req_tab_id=req_tab_id,
                target_patch=target_patch,
                has_patch=has_patch,
                stop_signal_detected=True,
                limit_reached=False,
                remaining_auto_tabs=0,
                success_message="完了合図を検知したため最後に検知した置換コードを aiskel a で適用しました",
                log_banner=f"✅ 欠陥なし完了合図({PATCH_HANDOFF_STOP_SIGNAL})を検知 -> 最後に検知した置換コードを aiskel a で実行します",
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
            )
            if dedup_key and not body.get("next_task_error"):
                bridge._recent_keys.append(dedup_key)
            return status_code, body

        if remaining_before <= 0:
            return _handle_auto_tab_limit_reached(
                bridge,
                req_tab_id=req_tab_id,
                response_text=response_text,
                ignored_self_stop=ignored_self_stop,
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
                dedup_key=dedup_key,
            )

        check_outcome = execute_handoff_precheck(
            bridge,
            req_tab_id=req_tab_id,
            response_text=response_text,
            config_infer_target=config_infer_target,
        )
        check_attempted = check_outcome is not None
        check_passed = True if check_outcome is None else (check_outcome.exit_code == 0)
        check_exit_code: Optional[int] = None if check_outcome is None else check_outcome.exit_code
        check_message = "" if check_outcome is None else check_outcome.message
        check_error_report = ""
        if check_outcome is not None and check_outcome.exit_code != 0:
            check_error_report = check_outcome.error_report or check_outcome.message

        try:
            policy_violation = validate_handoff_patch_policy(
                response_text,
                bridge.project_root,
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
            )
        except Exception as e:
            err_msg = str(e).strip() or type(e).__name__
            policy_violation = (err_msg, err_msg)
        if policy_violation is not None:
            policy_short, policy_report = policy_violation
            check_passed = False
            check_exit_code = 1 if (check_exit_code is None or check_exit_code == 0) else check_exit_code
            check_message = f"{check_message} / {policy_short}" if check_message else policy_short
            check_error_report = f"{check_error_report}\n\n{policy_report}".strip()

        can_skip_task = _can_skip_discovery_task(
            bridge,
            tab_mode=current_tab_mode,
            is_organize_mode=is_organize_mode,
            allow_rename=allow_rename,
            config_infer_target=config_infer_target,
        )
        try:
            summary_text = load_project_summary_text(bridge.project_root)
        except (OSError, ValueError, RuntimeError) as e:
            err_msg = f"要約バンドルの取得に失敗しました: {e}"
            recovery_state = record_recovery_stop_safe(
                bridge,
                tab_id=req_tab_id,
                reason=BridgeStopReason.HANDOFF_ERROR.value,
                message=err_msg,
                detail=str(e),
                response_text=response_text,
                tab_mode=current_tab_mode or "",
                turn_id=turn_id,
                can_skip_task=can_skip_task,
                has_pending_patch=True,
            )
            resp: Dict[str, object] = {"ok": False, "message": err_msg}
            if recovery_state is not None:
                resp["recovery"] = recovery_state
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), resp

        copied_to_clipboard = False
        try:
            bridge.clipboard_writer(response_text)
            copied_to_clipboard = True
        except Exception as e:
            print(f"⚠ 応答のクリップボードコピーに失敗しました: {e}", file=sys.stderr, flush=True)

        bridge._handoff_manager.record_detected_patch(response_text, tab_id=req_tab_id)
        next_remaining = remaining_before - 1
        try:
            review_prompt = build_handoff_review_prompt(
                bridge.project_root,
                output_dir=getattr(bridge, "output_dir", None),
                is_organize_mode=is_organize_mode,
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
                allow_reorganize=resolve_bridge_allow_reorganize(bridge),
            )
            handoff = bridge._handoff_manager.create(
                source_tab_id=req_tab_id,
                new_chat_url=new_chat_url,
                response_text=response_text,
                summary_text=summary_text,
                review_prompt=review_prompt,
                remaining_auto_tabs=next_remaining,
                check_error=check_error_report or None,
                source_command_notice=check_message if (check_attempted or policy_violation is not None) else "",
                source_command_is_error=(check_attempted or policy_violation is not None) and (not check_passed),
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
            )
        except (OSError, ValueError, RuntimeError) as e:
            err_msg = f"新規タブ引き継ぎの生成に失敗しました: {e}"
            recovery_state = record_recovery_stop_safe(
                bridge,
                tab_id=req_tab_id,
                reason=BridgeStopReason.HANDOFF_ERROR.value,
                message=err_msg,
                detail=str(e),
                response_text=response_text,
                tab_mode=current_tab_mode or "",
                turn_id=turn_id,
                can_skip_task=can_skip_task,
                has_pending_patch=True,
            )
            status = int(HTTPStatus.BAD_REQUEST) if isinstance(e, ValueError) else int(HTTPStatus.INTERNAL_SERVER_ERROR)
            resp = {"ok": False, "message": err_msg}
            if recovery_state is not None:
                resp["recovery"] = recovery_state
            return status, resp
        bridge._handoff_manager.consume_auto_tab_if_tracked(req_tab_id, next_remaining)
        clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
        if callable(clear_stop_fn):
            clear_stop_fn(req_tab_id)
        if dedup_key:
            bridge._recent_keys.append(dedup_key)

        timestamp = datetime.now().strftime("%H:%M:%S")
        if ignored_self_stop:
            print(
                f"\n[{timestamp}] ⚠ 修正パッチを含む応答内の終了合図は無効化しました（次タブのAIが終了可否を判定します）",
                flush=True,
            )
        if check_attempted and not check_passed:
            print(
                f"\n[{timestamp}] ⚠ aiskel a --check でエラーを検出しました (終了コード: {check_exit_code}) -> 応答をコピーし、エラー結果を含めて新規タブへ引き継ぎます (新規タブ残り回数: {next_remaining})",
                flush=True,
            )
        else:
            print(
                f"\n[{timestamp}] 📋 パッチ出力(<<<< ==== >>>>)を検知 -> 応答をコピーし、新規タブへ要約とともに引き継ぎます (新規タブ残り回数: {next_remaining})",
                flush=True,
            )
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped": False,
            "limit_reached": False,
            "self_stop_ignored": ignored_self_stop,
            "remaining_auto_tabs": next_remaining,
            "copied_to_clipboard": copied_to_clipboard,
            "check_attempted": check_attempted,
            "check_passed": check_passed,
            "check_exit_code": check_exit_code,
            "check_message": check_message,
            "check_error_report": check_error_report,
            "handoff_id": handoff.handoff_id,
            "new_chat_url": handoff.new_chat_url,
            "message": "パッチ応答をコピーし、新規タブ引き継ぎを準備しました",
        }
