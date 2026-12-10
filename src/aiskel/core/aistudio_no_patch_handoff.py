"""Module: @role: コードブロックやコマンド未出力時の再試行指示・変更なし完了・安全停止制御を担当する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Tuple

from .aistudio_bridge_handoff_apply import resolve_organize_options_policy
from .aistudio_bridge_prompts import analyze_code_block_stop_response
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_command import extract_aiskel_copy_commands
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    capture_task_handoff_xml_from_response,
    should_advance_discovery_task_for_tab,
)
from .aistudio_handoff.text import (
    extract_discovery_tasks,
    has_applicable_patch_in_text,
    has_handoff_stop_signal_in_text,
)
from .aistudio_handoff.types import HandoffKind
from .aistudio_no_patch_helpers import (
    DEFAULT_NO_PATCH_MAX_RETRIES,
    MAX_NO_PATCH_MAX_RETRIES,
    NON_DISCOVERY_TASK_MODES,
    VALID_NO_PATCH_MODES,
    _DISCOVERY_TASK_TAG_RE,
    _append_recent_key_once,
    _attach_next_task_fields,
    _build_no_patch_retry_report,
    _clear_recovery_stop_safe,
    _clear_tab_task_state,
    _handle_no_patch_completion_mode,
    _handle_no_patch_exhausted,
    _is_organize_task_context,
    _record_recovery_stop_safe,
    _resolve_no_patch_config_target,
    _resolve_no_patch_organize_policy,
)

__all__ = [
    "DEFAULT_NO_PATCH_MAX_RETRIES",
    "MAX_NO_PATCH_MAX_RETRIES",
    "NON_DISCOVERY_TASK_MODES",
    "VALID_NO_PATCH_MODES",
    "_attach_next_task_fields",
    "_build_no_patch_retry_report",
    "_clear_recovery_stop_safe",
    "_clear_tab_task_state",
    "_is_organize_task_context",
    "_record_recovery_stop_safe",
    "_resolve_no_patch_config_target",
    "_resolve_no_patch_organize_policy",
    "handle_tasks_no_patch",
]

def handle_tasks_no_patch(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """コードブロックやコマンド未出力で推論が完了した際の再試行指示・変更なし完了・安全停止を制御する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(
        payload,
        required=bridge._binding_manager.require_binding,
    )
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    raw_mode = str(payload.get("mode") or payload.get("completion_kind") or "auto").strip().lower()
    if raw_mode not in VALID_NO_PATCH_MODES:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": f"不正な mode 指定です: {raw_mode}",
        }

    raw_max_retries = payload.get("max_retries")
    if raw_max_retries is None:
        max_retries = DEFAULT_NO_PATCH_MAX_RETRIES
    elif isinstance(raw_max_retries, bool) or not isinstance(raw_max_retries, int):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "max_retries を整数で指定してください",
        }
    else:
        max_retries = max(0, min(MAX_NO_PATCH_MAX_RETRIES, raw_max_retries))

    raw_response = payload.get("response_text")
    response_text = raw_response if isinstance(raw_response, str) else ""
    if response_text.strip():
        if has_applicable_patch_in_text(response_text):
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": "応答テキストに適用可能なパッチが含まれているため /api/handoff を使用してください",
            }
        if extract_aiskel_copy_commands(response_text):
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "message": "応答テキストに aiskel c コマンドが含まれているため /api/execute を使用してください",
            }

    stop_signal_detected = (payload.get("stop_handoff") is True) or (
        bool(response_text.strip()) and has_handoff_stop_signal_in_text(response_text)
    )
    effective_mode = "no_change" if (raw_mode == "auto" and stop_signal_detected) else raw_mode
    analysis = analyze_code_block_stop_response(
        response_text,
        has_code_blocks=(payload.get("has_code_blocks") is True),
        explicit_truncated=(payload.get("is_truncated") is True),
    )
    has_code_blocks = analysis.has_code_blocks
    has_apply_command_mention = payload.get("has_apply_command_mention") is True
    allow_advance_on_exhausted = payload.get("allow_advance_on_exhausted") is True
    store_pending_external = payload.get("store_pending_external") is True
    force_reverify = (payload.get("force") is True) or (payload.get("reverify") is True)
    turn_id = str(payload.get("turn_id") or "").strip()
    dedup_key = f"NO_PATCH::{req_tab_id}::{effective_mode}::{turn_id}" if turn_id else ""

    with bridge._exec_lock:
        tab_mode = (
            bridge._handoff_manager.get_tab_mode(req_tab_id)
            if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
            else None
        )
        if response_text.strip():
            discovery_allowed_by_mode = (
                payload.get("discovery_mode") is True
                or (
                    payload.get("discovery_mode") is not False
                    and tab_mode not in (HandoffKind.DISCOVERY.value, *NON_DISCOVERY_TASK_MODES)
                )
            )
            if discovery_allowed_by_mode and not stop_signal_detected and extract_discovery_tasks(response_text):
                return int(HTTPStatus.BAD_REQUEST), {
                    "ok": False,
                    "message": "応答テキストに探索ディレクティブ(<dirs>)が含まれているため /api/handoff を使用してください",
                }

        if (not force_reverify) and dedup_key and dedup_key in bridge._recent_keys:
            return int(HTTPStatus.OK), {
                "ok": True,
                "skipped": True,
                "duplicate_skipped": True,
                "message": "同一ターンの未出力完了通知は処理済みのためスキップしました",
            }

        resolved_organize_opts, org_err = resolve_organize_options_policy(bridge, payload, req_tab_id)
        if org_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err}
        is_organize_mode, allow_rename = _resolve_no_patch_organize_policy(bridge, payload, req_tab_id)
        if is_organize_mode and allow_rename is None and resolved_organize_opts is not None:
            allow_rename = resolved_organize_opts.allow_rename
        if is_organize_mode and allow_rename is not None and req_tab_id:
            bridge._handoff_manager.set_tab_organize_policy(req_tab_id, allow_rename)
        if resolved_organize_opts is not None and req_tab_id and hasattr(bridge._handoff_manager, "set_tab_organize_options"):
            bridge._handoff_manager.set_tab_organize_options(req_tab_id, resolved_organize_opts)
        config_infer_target = _resolve_no_patch_config_target(bridge, payload, req_tab_id)
        if config_infer_target and req_tab_id:
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, config_infer_target)

        pending_patch = bridge._handoff_manager.get_last_detected_patch(req_tab_id)
        queue = sync_latest_discovery_queue(bridge)
        has_queue = queue is not None
        has_next_task = bool(queue is not None and queue.has_next())
        is_first_stage_discovery = payload.get("discovery_mode") is True
        is_auto_organize_tab = (tab_mode is None) and (resolved_organize_opts is not None)
        is_discovery_tab_eligible = (
            (tab_mode not in NON_DISCOVERY_TASK_MODES)
            and (not is_organize_mode)
            and (not is_auto_organize_tab)
            and (allow_rename is None)
            and (not config_infer_target)
            and (not is_first_stage_discovery)
        )

        if is_first_stage_discovery and stop_signal_detected:
            # 1度目探索が終了サインで完結した場合は既存キューや旧パッチへ干渉せず正常終了させる
            if req_tab_id and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            _clear_recovery_stop_safe(bridge, req_tab_id)
            _append_recent_key_once(bridge, dedup_key)
            timestamp = datetime.now().strftime("%H:%M:%S")
            print(
                f"\n[{timestamp}] ✅ 1度目探索の終了合図を検知 -> タスク分割を行わず正常終了しました",
                flush=True,
            )
            return int(HTTPStatus.OK), {
                "ok": True,
                "action": "discovery_stopped",
                "skipped": True,
                "should_retry": False,
                "exhausted": False,
                "discovery_mode": True,
                "discovery_stopped": True,
                "stop_signal_detected": True,
                "has_queue": has_queue,
                "message": "終了合図を検知したため1度目探索を終了しました",
            }

        if effective_mode in ("no_change", "skip"):
            can_advance_discovery = is_discovery_tab_eligible and should_advance_discovery_task_for_tab(
                bridge,
                tab_id=req_tab_id,
                tab_mode=tab_mode,
                is_organize_mode=is_organize_mode,
                allow_rename=allow_rename,
                config_infer_target=config_infer_target,
                organize_options=resolved_organize_opts,
                is_first_stage_discovery=is_first_stage_discovery,
                force_reverify=force_reverify,
                raw_mode=raw_mode,
                response_text=response_text,
            )
            return _handle_no_patch_completion_mode(
                bridge,
                payload=payload,
                req_tab_id=req_tab_id,
                effective_mode=effective_mode,
                tab_mode=tab_mode,
                pending_patch=pending_patch,
                has_queue=has_queue,
                can_advance_discovery=can_advance_discovery,
                is_organize_mode=is_organize_mode,
                tab_organize_opts=resolved_organize_opts,
                response_text=response_text,
                stop_signal_detected=stop_signal_detected,
                has_apply_command_mention=has_apply_command_mention,
                store_pending_external=store_pending_external,
                turn_id=turn_id,
                dedup_key=dedup_key,
                force_reverify=force_reverify,
                advance_fn=advance_next_discovery_task_handoff,
                capture_fn=capture_task_handoff_xml_from_response,
            )

        if force_reverify:
            # 再検証時は既存の停止状態を解除し、上限到達済みカウンタもリセットして再出力要求へ復帰させる
            _clear_recovery_stop_safe(bridge, req_tab_id)
            get_retries_fn = getattr(bridge._handoff_manager, "get_no_patch_retries", None)
            cur_retries = get_retries_fn(req_tab_id) if callable(get_retries_fn) else 0
            if max_retries > 0 and cur_retries >= max_retries:
                if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                    bridge._handoff_manager.reset_no_patch_retries(req_tab_id)

        retry_count = (
            bridge._handoff_manager.increment_no_patch_retries(req_tab_id)
            if hasattr(bridge._handoff_manager, "increment_no_patch_retries")
            else 1
        )
        effective_tab_mode = (
            HandoffKind.DIR_ORGANIZE.value
            if (is_organize_mode and not tab_mode)
            else (HandoffKind.CONFIG_INFER.value if (config_infer_target and not tab_mode) else tab_mode)
        )
        active_queue_for_hint = queue if is_discovery_tab_eligible else None
        has_task_tags = bool(response_text.strip() and _DISCOVERY_TASK_TAG_RE.search(response_text))
        recovery_report = _build_no_patch_retry_report(
            tab_mode=effective_tab_mode,
            has_pending_patch=False if is_first_stage_discovery else bool(pending_patch),
            has_code_blocks=has_code_blocks,
            config_infer_target=config_infer_target,
            queue=active_queue_for_hint,
            has_apply_command_mention=has_apply_command_mention,
            is_first_stage_discovery=is_first_stage_discovery,
            has_task_tags=has_task_tags,
            analysis=analysis,
        )
        if retry_count <= max_retries:
            _append_recent_key_once(bridge, dedup_key)
            timestamp = datetime.now().strftime("%H:%M:%S")
            if is_first_stage_discovery:
                detect_label = "1度目探索タスク(<task>/<dirs>)未出力"
            elif analysis.is_truncated:
                detect_label = "出力途中停止"
            elif has_code_blocks or analysis.has_incomplete_patch:
                detect_label = "コードブロック・パッチ形式不備"
            else:
                detect_label = "コードブロック・パッチ未出力"
            print(
                f"\n[{timestamp}] ⚠ {detect_label}を検知 ({retry_count}/{max_retries}) -> 再送指示を返却します",
                flush=True,
            )
            return int(HTTPStatus.OK), {
                "ok": True,
                "action": "retry",
                "should_retry": True,
                "exhausted": False,
                "retry_count": retry_count,
                "max_retries": max_retries,
                "discovery_mode": is_first_stage_discovery,
                "has_code_blocks": has_code_blocks,
                "is_truncated": analysis.is_truncated,
                "has_incomplete_patch": analysis.has_incomplete_patch,
                "stop_reason": analysis.suggested_reason,
                "has_queue": has_queue,
                "has_next_task": has_next_task,
                "has_pending_patch": False if is_first_stage_discovery else bool(pending_patch),
                "tab_mode": effective_tab_mode or "",
                "apply_error_report": recovery_report,
                "retry_prompt": recovery_report,
                "message": f"{detect_label}のため再出力を要求します ({retry_count}/{max_retries})",
            }

        return _handle_no_patch_exhausted(
            bridge,
            req_tab_id=req_tab_id,
            effective_tab_mode=effective_tab_mode,
            pending_patch=pending_patch,
            queue=queue,
            has_queue=has_queue,
            has_next_task=has_next_task,
            is_discovery_tab_eligible=is_discovery_tab_eligible,
            is_first_stage_discovery=is_first_stage_discovery,
            allow_advance_on_exhausted=allow_advance_on_exhausted,
            store_pending_external=store_pending_external,
            force_reverify=force_reverify,
            has_code_blocks=has_code_blocks,
            analysis=analysis,
            recovery_report=recovery_report,
            response_text=response_text,
            turn_id=turn_id,
            retry_count=retry_count,
            max_retries=max_retries,
            dedup_key=dedup_key,
            advance_fn=advance_next_discovery_task_handoff,
            payload=payload,
        )
