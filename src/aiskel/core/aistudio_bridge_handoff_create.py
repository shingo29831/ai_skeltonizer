"""Module: @role: パッチ引き継ぎ生成時の探索分岐・完了合図処理・レビュープロンプト構築および新規タブ引き継ぎレコード登録を担当する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from .aistudio_bridge_handoff_apply import (
    clear_recovery_stop_safe,
    execute_handoff_precheck,
    record_recovery_stop_safe,
    resolve_config_infer_target,
    resolve_organize_allow_rename,
    resolve_organize_options_policy,
    validate_handoff_patch_policy,
)
from .aistudio_bridge_handoff_flow import (
    DEFAULT_NEW_CHAT_URL,
    _can_skip_discovery_task,
    _handle_auto_tab_limit_reached,
    _handle_stop_without_patch,
    build_handoff_review_prompt,
    normalize_new_chat_url,
)
from .aistudio_bridge_handoff_policy import resolve_handoff_open_new_tab
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_intent import (
    extract_intent_summary_payload,
    record_bridge_intent,
    update_bridge_intent_status,
)
from .aistudio_bridge_types import BridgeStopReason, resolve_bridge_allow_reorganize
from .aistudio_discovery_handoff import (
    capture_task_handoff_xml_from_response,
    handle_discovery_handoff,
)
from .aistudio_handoff import (
    HandoffKind,
    has_applicable_patch_in_text,
    has_handoff_stop_signal_in_text,
    load_project_summary_text,
)
from .aistudio_handoff.task_checkpoint_sync import record_checkpoint_verification
from .aistudio_handoff.text import extract_discovery_tasks
from .aistudio_prompts import PATCH_HANDOFF_STOP_SIGNAL

__all__ = [
    "DEFAULT_NEW_CHAT_URL",
    "_can_skip_discovery_task",
    "_handle_auto_tab_limit_reached",
    "_handle_stop_without_patch",
    "build_handoff_review_prompt",
    "handle_handoff_create",
    "normalize_new_chat_url",
]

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
    source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        record_tab_site=True,
    )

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
        clear_recovery_stop_safe(bridge, req_tab_id)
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
    force_handoff = (payload.get("force") is True) or (payload.get("reverify") is True)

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

        organize_options, org_err = resolve_organize_options_policy(bridge, payload, req_tab_id)
        if org_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err}
        is_organize_mode, allow_rename = resolve_organize_allow_rename(bridge, payload, req_tab_id)
        if is_organize_mode and allow_rename is None and organize_options is not None:
            allow_rename = organize_options.allow_rename
        if is_organize_mode and allow_rename is not None and req_tab_id:
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, allow_rename)
        if organize_options is not None and req_tab_id and hasattr(bridge._handoff_manager, "set_tab_organize_options"):
            bridge._handoff_manager.set_tab_organize_options(req_tab_id, organize_options)
        # _run_terminal_auto_apply互換維持のため整理モード時はtab_modeをDIR_ORGANIZEへ正規化
        if is_organize_mode and req_tab_id and current_tab_mode != HandoffKind.DIR_ORGANIZE.value:
            if hasattr(bridge._handoff_manager, "set_tab_mode"):
                bridge._handoff_manager.set_tab_mode(req_tab_id, HandoffKind.DIR_ORGANIZE.value)
        config_infer_target = resolve_config_infer_target(bridge, payload, req_tab_id)
        if config_infer_target and req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, config_infer_target)

        is_auto_organize_tab = (current_tab_mode is None) and (organize_options is not None)
        if (
            response_text.strip()
            and not config_infer_target
            and not is_organize_mode
            and not is_auto_organize_tab
            and allow_rename is None
        ):
            if current_tab_mode in (None, HandoffKind.DISCOVERY.value):
                try:
                    capture_task_handoff_xml_from_response(
                        bridge,
                        tab_id=req_tab_id,
                        response_text=response_text,
                    )
                except Exception as e:
                    print(f"⚠ task_handoff XMLの保存に失敗しました: {e}", file=sys.stderr, flush=True)

        open_new_tab, open_new_tab_err = resolve_handoff_open_new_tab(bridge, payload)
        if open_new_tab_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": open_new_tab_err}

        max_tabs = bridge.get_patch_handoff_max_tabs()
        remaining_before = bridge._handoff_manager.get_remaining_auto_tabs(req_tab_id, default_limit=max_tabs)
        if config_infer_target:
            default_handoff_status = "設定推論パッチ適用中" if (stop_requested or remaining_before <= 0) else "設定推論パッチ検証中"
        elif is_organize_mode or organize_options is not None:
            default_handoff_status = "階層整理パッチ適用中" if (stop_requested or remaining_before <= 0) else "階層整理パッチ検証中"
        else:
            default_handoff_status = "パッチ適用中" if (stop_requested or remaining_before <= 0) else "パッチ検証・引き継ぎ中"
        handoff_intent_recorded = False
        if has_patch or payload.get("intent_summary") is not None or payload.get("intentSummary") is not None:
            incoming_handoff_intent = extract_intent_summary_payload(
                payload,
                fallback_response_text=response_text if has_patch else "",
                default_status_label=default_handoff_status,
                tab_id=req_tab_id,
                source="handoff",
                allow_reason_only=has_patch,
            )
            if incoming_handoff_intent is not None:
                handoff_intent_recorded = (
                    record_bridge_intent(
                        bridge,
                        incoming_handoff_intent,
                        tab_id=req_tab_id,
                        source="handoff",
                        allow_reason_only=has_patch,
                    )
                    is not None
                )

        if stop_requested:
            if has_patch:
                bridge._handoff_manager.record_detected_patch(response_text, tab_id=req_tab_id)
            target_patch = response_text if has_patch else bridge._handoff_manager.get_last_detected_patch(req_tab_id)
            if not target_patch:
                stop_kwargs: Dict[str, object] = {
                    "req_tab_id": req_tab_id,
                    "remaining_before": remaining_before,
                    "allow_rename": allow_rename,
                    "config_infer_target": config_infer_target,
                    "dedup_key": dedup_key,
                    "is_organize_mode": is_organize_mode,
                    "response_text": response_text,
                    "turn_id": turn_id,
                }
                if force_handoff:
                    stop_kwargs["force_reverify"] = True
                if organize_options is not None:
                    stop_kwargs["organize_options"] = organize_options
                try:
                    return _handle_stop_without_patch(bridge, **stop_kwargs, payload=payload)
                except TypeError:
                    return _handle_stop_without_patch(bridge, **stop_kwargs)
            # 最終適用フェーズ到達後は適用失敗リトライ時に再度レビュー新タブを開かないよう残数を確定消費
            bridge._handoff_manager.consume_auto_tab_if_tracked(req_tab_id, 0)
            terminal_kwargs: Dict[str, object] = {
                "req_tab_id": req_tab_id,
                "target_patch": target_patch,
                "has_patch": has_patch,
                "stop_signal_detected": True,
                "limit_reached": False,
                "remaining_auto_tabs": 0,
                "success_message": "完了合図を検知したため最後に検知した置換コードを aiskel a で適用しました",
                "log_banner": f"✅ 欠陥なし完了合図({PATCH_HANDOFF_STOP_SIGNAL})を検知 -> 最後に検知した置換コードを aiskel a で実行します",
                "allow_rename": allow_rename,
                "config_infer_target": config_infer_target,
            }
            if is_organize_mode:
                terminal_kwargs["is_organize_mode"] = True
            if organize_options is not None:
                terminal_kwargs["organize_options"] = organize_options
            extra_kwargs: Dict[str, object] = {"payload": payload}
            if force_handoff:
                extra_kwargs["force_reverify"] = True
            try:
                status_code, body = bridge._run_terminal_auto_apply(**terminal_kwargs, **extra_kwargs)
            except TypeError:
                if force_handoff:
                    try:
                        status_code, body = bridge._run_terminal_auto_apply(**terminal_kwargs, force_reverify=True)
                    except TypeError:
                        status_code, body = bridge._run_terminal_auto_apply(**terminal_kwargs)
                else:
                    status_code, body = bridge._run_terminal_auto_apply(**terminal_kwargs)
            if dedup_key and not body.get("next_task_error") and dedup_key not in bridge._recent_keys:
                bridge._recent_keys.append(dedup_key)
            return status_code, body

        if remaining_before <= 0:
            limit_kwargs: Dict[str, object] = {
                "req_tab_id": req_tab_id,
                "response_text": response_text,
                "ignored_self_stop": ignored_self_stop,
                "allow_rename": allow_rename,
                "config_infer_target": config_infer_target,
                "dedup_key": dedup_key,
                "organize_options": organize_options,
            }
            if is_organize_mode:
                limit_kwargs["is_organize_mode"] = True
            if force_handoff:
                limit_kwargs["force_reverify"] = True
            try:
                return _handle_auto_tab_limit_reached(bridge, **limit_kwargs, payload=payload)
            except TypeError:
                return _handle_auto_tab_limit_reached(bridge, **limit_kwargs)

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
                organize_options=organize_options,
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
            organize_options=organize_options,
        )
        try:
            summary_text = load_project_summary_text(bridge.project_root)
        except (OSError, ValueError, RuntimeError) as e:
            if handoff_intent_recorded:
                update_bridge_intent_status(bridge, "パッチ引き継ぎ失敗", tab_id=req_tab_id)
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
                organize_options=organize_options,
            )
            create_kwargs: Dict[str, object] = {
                "source_tab_id": req_tab_id,
                "new_chat_url": new_chat_url,
                "response_text": response_text,
                "summary_text": summary_text,
                "review_prompt": review_prompt,
                "remaining_auto_tabs": next_remaining,
                "check_error": check_error_report or None,
                "source_command_notice": check_message if (check_attempted or policy_violation is not None) else "",
                "source_command_is_error": (check_attempted or policy_violation is not None) and (not check_passed),
                "allow_rename": allow_rename,
                "config_infer_target": config_infer_target,
                "source_site": source_site,
                "source_url": source_url,
            }
            if organize_options is not None:
                create_kwargs["organize_options"] = organize_options
            if force_handoff and req_tab_id:
                clear_pending_fn = getattr(bridge._handoff_manager, "clear_pending_handoffs_by_source", None)
                if callable(clear_pending_fn):
                    clear_pending_fn(req_tab_id, handoff_kind=HandoffKind.PATCH_REVIEW.value)
            handoff = create_handoff_with_site(bridge._handoff_manager, **create_kwargs)
        except (OSError, ValueError, RuntimeError) as e:
            if handoff_intent_recorded:
                update_bridge_intent_status(bridge, "パッチ引き継ぎ失敗", tab_id=req_tab_id)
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
        # 新タブ引き継ぎ確定後に検証フェーズ・生成コード・検証回数を永続化する
        project_root = getattr(bridge, "project_root", None)
        if project_root is not None:
            record_checkpoint_verification(
                project_root,
                generated_code=response_text,
                output_dir=getattr(bridge, "output_dir", None),
            )
        bridge._handoff_manager.consume_auto_tab_if_tracked(req_tab_id, next_remaining)
        if req_tab_id and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        clear_recovery_stop_safe(bridge, req_tab_id)
        if dedup_key and dedup_key not in bridge._recent_keys:
            bridge._recent_keys.append(dedup_key)

        timestamp = datetime.now().strftime("%H:%M:%S")
        if ignored_self_stop:
            print(
                f"\n[{timestamp}] ⚠ 修正パッチを含む応答内の終了合図は無効化しました（次タブのAIが終了可否を判定します）",
                flush=True,
            )
        target_label = "新規タブ" if open_new_tab else "同一タブの新規チャット"
        if check_attempted and not check_passed:
            print(
                f"\n[{timestamp}] ⚠ aiskel a --check でエラーを検出しました (終了コード: {check_exit_code}) -> 応答をコピーし、エラー結果を含めて{target_label}へ引き継ぎます (検証残り回数: {next_remaining})",
                flush=True,
            )
        else:
            print(
                f"\n[{timestamp}] 📋 パッチ出力(<<<< ==== >>>>)を検知 -> 応答をコピーし、{target_label}へ要約とともに引き継ぎます (検証残り回数: {next_remaining})",
                flush=True,
            )
        if (check_attempted or policy_violation is not None) and not check_passed:
            update_bridge_intent_status(bridge, "事前検証エラー（レビューへ引き継ぎ）", tab_id=req_tab_id)
        elif open_new_tab:
            update_bridge_intent_status(bridge, "レビュータブへ引き継ぎ済み", tab_id=req_tab_id)
        else:
            update_bridge_intent_status(bridge, "同一タブの新規チャットで検証へ引き継ぎ済み", tab_id=req_tab_id)
        handoff_site, handoff_url = extract_handoff_site_fields(
            handoff,
            fallback_site=source_site,
            fallback_url=source_url,
        )
        return int(HTTPStatus.OK), {
            "ok": True,
            "skipped": False,
            "limit_reached": False,
            "self_stop_ignored": ignored_self_stop,
            "remaining_auto_tabs": next_remaining,
            "open_new_tab": open_new_tab,
            "same_tab_new_chat": not open_new_tab,
            "copied_to_clipboard": copied_to_clipboard,
            "check_attempted": check_attempted,
            "check_passed": check_passed,
            "check_exit_code": check_exit_code,
            "check_message": check_message,
            "check_error_report": check_error_report,
            "handoff_id": handoff.handoff_id,
            "new_chat_url": handoff.new_chat_url,
            "source_site": handoff_site,
            "source_url": handoff_url,
            "message": (
                "パッチ応答をコピーし、新規タブ引き継ぎを準備しました"
                if open_new_tab
                else "パッチ応答をコピーし、同一タブでの新規チャット検証を準備しました"
            ),
        }
