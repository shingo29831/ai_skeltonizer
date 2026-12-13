"""Module: @role: ブリッジ経由のaiskel cコマンド抽出・安全実行およびOSネイティブ自動送信フォールバック処理を担当する。"""
import contextlib
import sys
import time
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, List, Optional, Tuple

from .aistudio_bridge_approvals import (
    CommandApprovalAction,
    CommandApprovalManager,
    format_shell_result_for_ai,
    handle_command_approval_action,
    handle_command_approval_status,
    handle_command_session_allow_clear,
    handle_run_command_with_approval,
)
from .aistudio_bridge_shell import (
    DEFAULT_SHELL_COMMAND_TIMEOUT_SEC,
    MAX_SHELL_COMMAND_CHARS,
    MAX_SHELL_COMMAND_TIMEOUT_SEC,
    MAX_SHELL_OUTPUT_CHARS,
    _SHELL_CAPTURE_HEAD_BYTES,
    _SHELL_CAPTURE_TAIL_BYTES,
    _decode_process_output,
    _drain_process_stdout,
    _format_captured_output,
    _is_utf8_with_trimmed_edges,
    _safe_print_line,
    _safe_write_console,
    _terminate_process_tree,
    _truncate_shell_output,
    handle_run_shell_command,
)
from .aistudio_auto_apply import extract_apply_error_detail
from .aistudio_bridge_execution_guards import (
    append_import_recovery_context,
    build_copy_guard_blocked_response,
    evaluate_copy_request_guard,
    resolve_copy_full_file_limit,
    validate_execute_selection_and_options,
)
from .aistudio_bridge_intent import (
    extract_intent_summary_payload,
    record_bridge_intent,
    update_bridge_intent_status,
)
from .aistudio_bridge_prompts import build_execute_recovery_prompt
from .aistudio_bridge_state import bridge_command_scope, sync_latest_discovery_queue
from .aistudio_bridge_types import (
    BridgeCommandKind,
    BridgeExecutionResult,
    BridgeStopReason,
    TeeTextIO,
    extract_error_detail,
    normalize_system_exit_code,
)
from .aistudio_command import (
    CommandValidationError,
    build_safe_command_argv_list,
    extract_aiskel_commands,
)
from .aistudio_discovery_handoff import capture_task_handoff_xml_from_response
from .aistudio_handoff.task_queue import save_pending_task_queue
from .aistudio_handoff.task_queue_model import QUEUE_STATUS_ACTIVE, STOPPED_TASK_OUTCOMES
from .aistudio_handoff.types import HandoffKind

def normalize_incoming_commands(payload: Dict[str, object]) -> List[str]:
    """受信ペイロードから実行対象となるaiskelコマンド（c/deps/find/refs/outline）一覧を抽出・正規化する。"""
    raw_commands = payload.get("commands")
    extracted: List[str] = []
    if isinstance(raw_commands, list):
        for item in raw_commands:
            if isinstance(item, str):
                extracted.extend(extract_aiskel_commands(item))
    if not extracted and isinstance(payload.get("command"), str):
        extracted.extend(extract_aiskel_commands(str(payload["command"])))
    if not extracted and isinstance(payload.get("response_text"), str):
        extracted.extend(extract_aiskel_commands(str(payload["response_text"])))
    # 配列要素間の重複コマンドを排除し、重複パースやエラー文字列の肥大化を防ぐ
    return list(dict.fromkeys(extracted))

def handle_execute_command(bridge: Any, payload: Dict[str, object]) -> Tuple[int, BridgeExecutionResult]:
    """受信JSONペイロードを検証し、安全なaiskel cコマンドを排他実行する。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), BridgeExecutionResult(
            ok=False,
            exit_code=1,
            command="",
            argv=(),
            message=tab_error,
            skipped=True,
        )

    organize_options, pre_err_resp = validate_execute_selection_and_options(bridge, payload)
    if pre_err_resp is not None:
        return pre_err_resp

    turn_id = str(payload.get("turn_id") or "").strip()
    raw_tab_id = payload.get("tab_id")
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
    raw_resp_text = payload.get("response_text")
    response_text = raw_resp_text if isinstance(raw_resp_text, str) else ""
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else ""
    ) or ""
    rec_stop_fn = getattr(bridge, "record_recovery_stop", None)
    if not callable(rec_stop_fn) and hasattr(bridge, "_binding_manager"):
        rec_stop_fn = getattr(bridge._binding_manager, "record_recovery_stop", None)
    clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
    if not callable(clear_stop_fn) and hasattr(bridge, "_binding_manager"):
        clear_stop_fn = getattr(bridge._binding_manager, "clear_recovery_stop", None)

    commands = bridge._normalize_incoming_commands(payload)
    if not commands:
        err_msg = "実行可能な aiskel c / 探索コマンド（deps / find / refs / outline）が含まれていません"
        retry_prompt = build_execute_recovery_prompt(
            "",
            err_msg,
            exit_code=1,
            validation_error=True,
        )
        recovery_state = (
            rec_stop_fn(
                tab_id=req_tab_id,
                reason=BridgeStopReason.EXECUTE_VALIDATION_ERROR.value,
                message=err_msg,
                detail=err_msg,
                response_text=response_text,
                retry_prompt=retry_prompt,
                tab_mode=tab_mode,
                turn_id=turn_id,
            )
            if callable(rec_stop_fn)
            else None
        )
        return int(HTTPStatus.BAD_REQUEST), BridgeExecutionResult(
            ok=False,
            exit_code=1,
            command="",
            argv=(),
            message=err_msg,
            error_report=retry_prompt,
            retry_prompt=retry_prompt,
            recovery=recovery_state if isinstance(recovery_state, dict) else None,
        )

    # 別ウィンドウ作業中のフォーカス奪取・誤ペースト・クリップボード破壊を防ぐため非フォーカス時は自動無効化
    page_focused = payload.get("page_focused")
    effective_no_focus = bridge.no_focus or (page_focused is False)
    effective_no_paste = bridge.no_paste or (page_focused is False)
    # --no-focus起動時でもフォーカス中ならエラー詳細のクリップボード保存を維持するため非フォーカス時のみ抑止
    effective_no_error_clipboard = page_focused is False
    force_exec = (payload.get("force") is True) or (payload.get("reverify") is True)

    tab_organize_opts_pre = (
        bridge._handoff_manager.get_tab_organize_options(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_organize_options")
        else None
    )
    is_auto_organize_context = (organize_options is not None) or (tab_organize_opts_pre is not None)
    guard_decision = evaluate_copy_request_guard(
        commands,
        bridge.project_root,
        tab_mode=tab_mode,
        is_auto_organize_context=is_auto_organize_context,
        force_exec=force_exec,
    )
    if guard_decision.blocked:
        return build_copy_guard_blocked_response(
            guard_decision,
            commands=commands,
            paste_suppressed=(effective_no_focus or effective_no_paste),
            rec_stop_fn=rec_stop_fn,
            req_tab_id=req_tab_id,
            response_text=response_text,
            tab_mode=tab_mode,
            turn_id=turn_id,
        )

    try:
        argv_list = build_safe_command_argv_list(
            commands,
            project_root=bridge.project_root,
            no_focus=effective_no_focus,
            no_paste=effective_no_paste,
            no_error_clipboard=effective_no_error_clipboard,
            max_full_files=resolve_copy_full_file_limit(
                tab_mode=tab_mode,
                is_auto_organize_context=is_auto_organize_context,
                force_exec=force_exec,
            ),
        )
    except CommandValidationError as e:
        cmd_str = " ; ".join(commands)
        err_msg = str(e)
        retry_prompt = build_execute_recovery_prompt(
            cmd_str,
            err_msg,
            exit_code=1,
            validation_error=True,
        )
        recovery_state = (
            rec_stop_fn(
                tab_id=req_tab_id,
                reason=BridgeStopReason.EXECUTE_VALIDATION_ERROR.value,
                message=err_msg,
                detail=err_msg,
                command=cmd_str,
                response_text=response_text,
                retry_prompt=retry_prompt,
                tab_mode=tab_mode,
                turn_id=turn_id,
            )
            if callable(rec_stop_fn)
            else None
        )
        return int(HTTPStatus.BAD_REQUEST), BridgeExecutionResult(
            ok=False,
            exit_code=1,
            command=cmd_str,
            argv=(),
            message=err_msg,
            error_report=retry_prompt,
            retry_prompt=retry_prompt,
            recovery=recovery_state if isinstance(recovery_state, dict) else None,
        )

    is_chained_multi = len(argv_list) > 1
    argv = argv_list[0][0] if not is_chained_multi else [tok for cmd_argv, _ in argv_list for tok in cmd_argv]
    display_cmd = " && ".join(disp for _, disp in argv_list)
    force_exec = (payload.get("force") is True) or (payload.get("reverify") is True)
    # タブ切替直後の同一ターン位置・同一コマンドの誤スキップを防ぐためtab_idで重複キーを分離
    dedup_key = f"{req_tab_id}::{turn_id}::{display_cmd}" if turn_id else ""

    target_title_keywords = bridge._resolve_target_title_keywords(payload)
    # タブ側が既にフォアグラウンドのときは別ブラウザ・別ウィンドウへのフォーカス奪取を防ぐ
    focus_browser = (not effective_no_focus) and (page_focused is not True)

    with bridge._exec_lock:
        # 強制再検証時は排他ロック内で停止状態を解除してから再実行する
        if force_exec and callable(clear_stop_fn):
            clear_stop_fn(req_tab_id)
        if (not force_exec) and dedup_key and dedup_key in bridge._recent_keys:
            return int(HTTPStatus.OK), BridgeExecutionResult(
                ok=True,
                exit_code=0,
                command=display_cmd,
                argv=tuple(argv),
                message="同一ターンのコマンドは実行済みのためスキップしました",
                skipped=True,
            )

        # 明示的にintent_summaryが送られた実行のみ最新AI実行内容へ保持する（単発aiskel c探索では上書きしない）
        recorded_intent: Optional[Dict[str, object]] = None
        if payload.get("intent_summary") is not None or payload.get("intentSummary") is not None:
            explicit_intent = extract_intent_summary_payload(
                payload,
                default_status_label="コマンド実行中",
                tab_id=req_tab_id,
                source="execute",
                allow_reason_only=True,
            )
            if explicit_intent is not None:
                recorded_intent = record_bridge_intent(
                    bridge,
                    explicit_intent,
                    tab_id=req_tab_id,
                    source="execute",
                    allow_reason_only=True,
                )

        timestamp = datetime.now().strftime("%H:%M:%S")
        print(f"\n[{timestamp}] 🤖 AI Studio 推論完了を検知 -> 自動実行: {display_cmd}", flush=True)

        tee_stdout = TeeTextIO(sys.stdout)
        tee_stderr = TeeTextIO(sys.stderr)
        system_exit_note = ""
        exec_pasted = False
        exec_paste_reason = ""
        exec_paste_text = ""
        exec_error_message = ""
        with bridge_command_scope(
            bridge,
            kind=BridgeCommandKind.EXECUTE.value,
            command=display_cmd,
            tab_id=req_tab_id,
        ):
            with contextlib.redirect_stdout(tee_stdout), contextlib.redirect_stderr(tee_stderr):
                try:
                    if not is_chained_multi:
                        if bridge.structured_command_runner is not None:
                            raw_res = bridge.structured_command_runner(
                                argv,
                                focus_browser=focus_browser,
                                allowed_title_keywords=target_title_keywords,
                            )
                        else:
                            raw_res = bridge.command_runner(argv)

                        if isinstance(raw_res, int):
                            exit_code = int(raw_res)
                        else:
                            exit_code = int(getattr(raw_res, "exit_code", 1))
                            exec_pasted = bool(getattr(raw_res, "pasted", False))
                            exec_paste_reason = str(getattr(raw_res, "paste_reason", "") or "")
                            exec_error_message = str(getattr(raw_res, "error_message", "") or "").strip()
                            exec_paste_text = str(
                                getattr(raw_res, "clipboard_text", "")
                                or getattr(raw_res, "output_text", "")
                                or ""
                            )
                    else:
                        # 連結コマンド時は途中貼り付けを抑止し、全成功後に結合テキストを一括コピー・貼り付けする
                        exit_code = 0
                        collected_outputs: List[str] = []
                        for sub_argv, _ in argv_list:
                            run_argv = list(sub_argv)
                            if "--no-focus" not in run_argv:
                                run_argv.append("--no-focus")
                            if "--no-paste" not in run_argv:
                                run_argv.append("--no-paste")
                            if bridge.structured_command_runner is not None:
                                sub_res = bridge.structured_command_runner(
                                    run_argv,
                                    focus_browser=False,
                                    allowed_title_keywords=target_title_keywords,
                                )
                            else:
                                sub_res = bridge.command_runner(run_argv)

                            if isinstance(sub_res, int):
                                sub_code = int(sub_res)
                                sub_text = ""
                                sub_err = ""
                            else:
                                sub_code = int(getattr(sub_res, "exit_code", 1))
                                sub_text = str(
                                    getattr(sub_res, "clipboard_text", "")
                                    or getattr(sub_res, "output_text", "")
                                    or ""
                                )
                                sub_err = str(getattr(sub_res, "error_message", "") or "").strip()

                            if sub_code != 0:
                                exit_code = sub_code
                                exec_error_message = sub_err
                                if sub_text:
                                    exec_paste_text = sub_text
                                break
                            if sub_text.strip():
                                collected_outputs.append(sub_text.rstrip())

                        if exit_code == 0 and collected_outputs:
                            exec_paste_text = "\n\n".join(collected_outputs)
                            clip_writer = getattr(bridge, "clipboard_writer", None)
                            if callable(clip_writer):
                                try:
                                    clip_writer(exec_paste_text)
                                except Exception:
                                    pass
                            if not (effective_no_focus or effective_no_paste):
                                from ..cli_copy import focus_and_paste_clipboard

                                exec_pasted, exec_paste_reason = focus_and_paste_clipboard(
                                    no_focus=effective_no_focus,
                                    no_paste=effective_no_paste,
                                    focus_browser=focus_browser,
                                    allowed_title_keywords=target_title_keywords,
                                    paste_text=exec_paste_text,
                                    project_root=bridge.project_root,
                                )
                except SystemExit as e:
                    # argparse等のSystemExitでブリッジワーカーループが崩壊するのを防止
                    exit_code = normalize_system_exit_code(e)
                    if isinstance(e.code, str) and e.code.strip():
                        system_exit_note = e.code.strip()
                except Exception as e:
                    exit_code = 1
                    exec_error_message = str(e).strip() or type(e).__name__

        is_auto_organize_tab = False
        if exit_code == 0:
            if dedup_key and dedup_key not in bridge._recent_keys:
                bridge._recent_keys.append(dedup_key)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            if (
                organize_options is not None
                and req_tab_id
                and hasattr(bridge._handoff_manager, "set_tab_organize_options")
            ):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, organize_options)
            tab_organize_opts = (
                bridge._handoff_manager.get_tab_organize_options(req_tab_id)
                if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_organize_options")
                else None
            )
            is_auto_organize_tab = (tab_mode == "") and (tab_organize_opts is not None)
            raw_handoff_source = payload.get("task_handoff_xml")
            if not isinstance(raw_handoff_source, str) or not raw_handoff_source.strip():
                raw_handoff_source = payload.get("response_text")
            if isinstance(raw_handoff_source, str) and raw_handoff_source.strip():
                if tab_mode in ("", HandoffKind.DISCOVERY.value) and not is_auto_organize_tab:
                    try:
                        capture_task_handoff_xml_from_response(
                            bridge,
                            tab_id=req_tab_id,
                            response_text=raw_handoff_source,
                        )
                    except Exception as e:
                        print(f"⚠ task_handoff XMLの保存に失敗しました: {e}", file=sys.stderr, flush=True)

        # なぜ必要か: aiskel c失敗時に自動コピーされたエラー内容も成功時同様に貼り付け・自動送信可能にするため
        paste_suppressed = effective_no_focus or effective_no_paste
        pasted = (not paste_suppressed) and exec_pasted
        paste_reason = "" if (pasted or paste_suppressed) else exec_paste_reason
        auto_run_allowed = pasted and (bridge._auto_run_mode != "disabled")
        is_auto_tab = bool(req_tab_id and bridge._handoff_manager.is_auto_generated_tab(req_tab_id))
        auto_run = pasted and (
            (bridge._auto_run_mode == "enabled")
            or (bridge._auto_run_mode != "disabled" and is_auto_tab)
        )

        recovery_state: Optional[Dict[str, object]] = None
        error_report = ""
        retry_prompt = ""
        paste_text = "" if paste_suppressed else exec_paste_text

        if exit_code == 0:
            status_msg = "コマンドを実行しました"
            if (not paste_suppressed) and (not pasted) and exec_paste_reason:
                if tab_mode == HandoffKind.DISCOVERY.value:
                    mark_stopped_fn = getattr(bridge._handoff_manager, "mark_discovery_task_stopped", None)
                    if callable(mark_stopped_fn):
                        mark_stopped_fn(
                            project_root=getattr(bridge, "project_root", None),
                            output_dir=getattr(bridge, "output_dir", None),
                            tab_id=req_tab_id,
                            reason=f"execute_paste_failed: {exec_paste_reason}",
                        )
                if callable(rec_stop_fn):
                    res_rec = rec_stop_fn(
                        tab_id=req_tab_id,
                        reason=BridgeStopReason.EXECUTE_PASTE_FAILED.value,
                        message=f"コマンド実行後の貼り付けに失敗しました: {exec_paste_reason}",
                        detail=exec_paste_reason,
                        command=display_cmd,
                        response_text=response_text,
                        tab_mode=tab_mode,
                        turn_id=turn_id,
                    )
                    if isinstance(res_rec, dict):
                        recovery_state = res_rec
            else:
                finish_exec_fn = getattr(bridge._handoff_manager, "finish_discovery_task_execution", None)
                if callable(finish_exec_fn):
                    finish_exec_fn(tab_id=req_tab_id)
                if tab_mode in ("", HandoffKind.DISCOVERY.value) and not is_auto_organize_tab:
                    # 再検証コマンド成功時に前回エラーで停止扱いとなったキュー状態をactiveへ復帰
                    queue = sync_latest_discovery_queue(bridge)
                    if (
                        queue is not None
                        and callable(getattr(queue, "is_stopped", None))
                        and queue.is_stopped()
                        and 0 <= getattr(queue, "current_index", -1) < getattr(queue, "total_tasks", 0)
                    ):
                        if queue.task_outcomes.get(queue.current_index) in STOPPED_TASK_OUTCOMES:
                            queue.task_outcomes.pop(queue.current_index, None)
                        queue.status = QUEUE_STATUS_ACTIVE
                        queue.stop_reason = ""
                        queue.updated_at = time.time()
                        save_pending_task_queue(
                            bridge.project_root,
                            queue,
                            getattr(bridge, "output_dir", None),
                        )
                if callable(clear_stop_fn):
                    clear_stop_fn(req_tab_id)
        else:
            detail = (
                extract_error_detail(tee_stderr.getvalue())
                or extract_apply_error_detail(
                    tee_stderr.getvalue(),
                    tee_stdout.getvalue(),
                    fallback_note=exec_error_message or system_exit_note,
                )
                or exec_error_message
                or system_exit_note
            )
            status_msg = (
                f"コマンドが終了コード {exit_code} で失敗しました: {detail}"
                if detail
                else f"コマンドが終了コード {exit_code} で失敗しました"
            )
            retry_prompt = append_import_recovery_context(
                bridge.project_root,
                build_execute_recovery_prompt(
                    display_cmd,
                    detail,
                    exit_code=exit_code,
                    validation_error=False,
                ),
                detail=detail,
                message=status_msg,
                response_text=response_text,
                command=display_cmd,
            )
            error_report = retry_prompt
            if (not paste_suppressed) and (not paste_text):
                paste_text = retry_prompt
            if tab_mode == HandoffKind.DISCOVERY.value:
                mark_stopped_fn = getattr(bridge._handoff_manager, "mark_discovery_task_stopped", None)
                if callable(mark_stopped_fn):
                    mark_stopped_fn(
                        project_root=getattr(bridge, "project_root", None),
                        output_dir=getattr(bridge, "output_dir", None),
                        tab_id=req_tab_id,
                        reason=f"execute_failed: {detail or exit_code}",
                    )
            if callable(rec_stop_fn):
                res_rec = rec_stop_fn(
                    tab_id=req_tab_id,
                    reason=BridgeStopReason.EXECUTE_FAILED.value,
                    message=status_msg,
                    detail=detail,
                    command=display_cmd,
                    response_text=response_text,
                    retry_prompt=retry_prompt,
                    tab_mode=tab_mode,
                    turn_id=turn_id,
                )
                if isinstance(res_rec, dict):
                    recovery_state = res_rec

        if recorded_intent is not None:
            updated_intent = update_bridge_intent_status(
                bridge,
                "コマンド実行完了" if exit_code == 0 else "コマンド実行失敗",
                tab_id=req_tab_id or None,
            )
            if updated_intent is not None:
                recorded_intent = updated_intent

        return int(HTTPStatus.OK), BridgeExecutionResult(
            ok=(exit_code == 0),
            exit_code=exit_code,
            command=display_cmd,
            argv=tuple(argv),
            message=status_msg,
            pasted=pasted,
            auto_run=auto_run,
            auto_run_allowed=auto_run_allowed,
            paste_reason=paste_reason,
            paste_text=paste_text,
            error_report=error_report,
            retry_prompt=retry_prompt,
            paste_suppressed=paste_suppressed,
            recovery=recovery_state,
            intent_summary=recorded_intent,
        )

def handle_trigger_run(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """JS側のクリック送信が反応しない場合のOSネイティブCtrl+Enter送信フォールバックを実行する。"""
    tab_error = bridge._binding_manager.validate_execute_payload(payload)
    if tab_error is not None:
        return int(HTTPStatus.CONFLICT), {"ok": False, "skipped": True, "message": tab_error}

    if bridge._auto_run_mode == "disabled" or bridge.no_focus or bridge.no_paste:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "自動送信は無効化されています"}
    # page_focused欠落時の誤爆を防ぐため明示的にTrueのときのみ許可する
    if payload.get("page_focused") is not True:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "タブが非アクティブのため自動送信を中止しました"}

    target_title_keywords = bridge._resolve_target_title_keywords(payload)
    with bridge._exec_lock:
        res = bridge.prompt_run_trigger(
            interactive_only=True,
            allowed_title_keywords=target_title_keywords,
        )
        ok = bool(getattr(res, "success", False))
        reason = str(getattr(res, "reason", "") or "")
        return int(HTTPStatus.OK), {
            "ok": ok,
            "message": "Ctrl+Enterを送信しました" if ok else (reason or "OSショートカット送信に失敗しました"),
        }
