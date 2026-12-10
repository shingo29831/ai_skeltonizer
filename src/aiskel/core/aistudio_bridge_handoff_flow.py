"""Module: @role: パッチ引き継ぎ時のURL正規化・レビュープロンプト構築・無変更完了および自動新タブ上限処理を提供する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_version import attach_auto_version_to_response, run_auto_version_on_completion
from .aistudio_bridge_handoff_apply import clear_recovery_stop_safe, record_recovery_stop_safe
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_bridge_types import (
    DEFAULT_NEW_CHAT_URL,
    BridgeStopReason,
    normalize_new_chat_url,
    resolve_bridge_allow_reorganize,
)
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    should_advance_discovery_task_for_tab,
)
from .aistudio_handoff import HandoffKind
from .aistudio_prompts import (
    PATCH_HANDOFF_STOP_SIGNAL,
    PromptPattern,
    load_prompt_for_pattern,
)

def build_handoff_review_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    is_organize_mode: bool = False,
    allow_rename: Optional[bool] = None,
    config_infer_target: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
) -> str:
    """パッチレビュー用プロンプトを読み込み、設定推論や階層整理モードの補足指示を付与する。"""
    # なぜ必要か: 階層整理や設定推論時は一般パッチ用の移動禁止制約を重複・矛盾注入させないため
    effective_reorg = None if (is_organize_mode or config_infer_target) else allow_reorganize
    effective_opts = None if config_infer_target else organize_options
    review_prompt = load_prompt_for_pattern(
        project_root,
        PromptPattern.PATCH_REVIEW,
        output_dir=output_dir,
        include_constraints=not bool(config_infer_target),
        allow_reorganize=effective_reorg,
        organize_options=effective_opts,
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
        effective_rename = (
            allow_rename
            if allow_rename is not None
            else (organize_options.allow_rename if organize_options is not None else None)
        )
        if organize_options is not None and not organize_options.allow_move:
            rename_title = "ファイル名変更許可" if effective_rename else "ファイル名変更禁止"
            policy_title = f"{rename_title}・階層移動禁止・段階的整理"
            policy_detail = (
                f"現在は**段階的階層整理モード（{rename_title}／ディレクトリ移動禁止）**です。"
                "別ディレクトリへの移動が含まれていないか確認してください。"
            )
        elif effective_rename is True:
            policy_title = "ファイル名変更許可・段階的整理"
            policy_detail = (
                "現在は**段階的階層整理モード（ファイル名変更許可）**です。"
                "移動・リネームに伴うimport・参照更新漏れがないか確認してください。"
            )
        elif effective_rename is False:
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
    organize_options: Optional[OrganizeOptions] = None,
) -> bool:
    if config_infer_target or is_organize_mode or allow_rename is not None:
        return False
    if tab_mode is None and organize_options is not None:
        return False
    if tab_mode in (
        HandoffKind.FILE_SPLIT.value,
        HandoffKind.DIR_ORGANIZE.value,
        HandoffKind.CONFIG_INFER.value,
    ):
        return False
    queue = sync_latest_discovery_queue(bridge)
    return queue is not None and getattr(queue, "total_tasks", 0) > 0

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
    force_reverify: bool = False,
    organize_options: Optional[OrganizeOptions] = None,
) -> Tuple[int, Dict[str, object]]:
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else None
    )
    next_task_info: Dict[str, object] = {}
    if should_advance_discovery_task_for_tab(
        bridge,
        tab_id=req_tab_id,
        tab_mode=tab_mode,
        is_organize_mode=is_organize_mode,
        allow_rename=allow_rename,
        config_infer_target=config_infer_target,
        organize_options=organize_options,
        force_reverify=force_reverify,
        response_text=response_text,
    ):
        try:
            adv_kwargs: Dict[str, Any] = {
                "source_tab_id": req_tab_id,
                "prev_apply_message": "変更なし完了（完了合図検知）",
                "prev_test_failed": False,
                "store_pending_external": False,
                "prev_task_outcome": "no_change",
            }
            if force_reverify:
                adv_kwargs["reuse_existing_handoff"] = True
            next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs)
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
            if hasattr(bridge._handoff_manager, "set_tab_organize_options"):
                bridge._handoff_manager.set_tab_organize_options(req_tab_id, None)
            bridge._handoff_manager.set_tab_config_infer_target(req_tab_id, None)
            if hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
                bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
            if hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
                bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)
        clear_recovery_stop_safe(bridge, req_tab_id)
        if dedup_key and dedup_key not in bridge._recent_keys:
            bridge._recent_keys.append(dedup_key)
    else:
        err_text = str(next_task_info["error"])
        mark_stopped_fn = getattr(bridge._handoff_manager, "mark_discovery_task_stopped", None)
        if callable(mark_stopped_fn):
            mark_stopped_fn(
                project_root=getattr(bridge, "project_root", None),
                output_dir=getattr(bridge, "output_dir", None),
                tab_id=req_tab_id,
                reason=f"next_task_handoff_error: {err_text}",
            )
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
        attach_auto_version_to_response(resp_body, next_task_info.get("auto_version"))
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
    organize_options: Optional[OrganizeOptions] = None,
    is_organize_mode: bool = False,
    force_reverify: bool = False,
) -> Tuple[int, Dict[str, object]]:
    if ignored_self_stop:
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(
            f"\n[{timestamp}] ⚠ 修正パッチを含む応答内の終了合図は無効化しました（自動新タブ上限到達のため適用へ進みます）",
            flush=True,
        )
    bridge._handoff_manager.record_detected_patch(response_text, tab_id=req_tab_id)
    apply_kwargs: Dict[str, Any] = {
        "req_tab_id": req_tab_id,
        "target_patch": response_text,
        "has_patch": True,
        "stop_signal_detected": False,
        "limit_reached": True,
        "remaining_auto_tabs": 0,
        "success_message": "新規タブ自動作成の回数制限に達したため最後に検知した置換コードを aiskel a で適用しました",
        "log_banner": "📋 パッチ出力(<<<< ==== >>>>)を検知（新規タブ自動作成の回数制限到達） -> 最後に検知した置換コードを aiskel a で実行します",
        "allow_rename": allow_rename,
        "config_infer_target": config_infer_target,
    }
    if is_organize_mode:
        apply_kwargs["is_organize_mode"] = True
    if organize_options is not None:
        apply_kwargs["organize_options"] = organize_options
    if force_reverify:
        try:
            status_code, body = bridge._run_terminal_auto_apply(**apply_kwargs, force_reverify=True)
        except TypeError:
            status_code, body = bridge._run_terminal_auto_apply(**apply_kwargs)
    else:
        status_code, body = bridge._run_terminal_auto_apply(**apply_kwargs)
    body["self_stop_ignored"] = ignored_self_stop
    if body.get("next_task_error"):
        mark_stopped_fn = getattr(bridge._handoff_manager, "mark_discovery_task_stopped", None)
        if callable(mark_stopped_fn):
            mark_stopped_fn(
                project_root=getattr(bridge, "project_root", None),
                output_dir=getattr(bridge, "output_dir", None),
                tab_id=req_tab_id,
                reason=f"next_task_handoff_error: {body['next_task_error']}",
            )
    if dedup_key and not body.get("next_task_error") and dedup_key not in bridge._recent_keys:
        bridge._recent_keys.append(dedup_key)
    return status_code, body

def _resolve_auto_tab_limit(bridge: Any) -> Optional[int]:
    get_max_tabs_fn = getattr(bridge, "get_patch_handoff_max_tabs", None)
    if callable(get_max_tabs_fn):
        try:
            return max(0, int(get_max_tabs_fn()))
        except (TypeError, ValueError):
            return None
    raw_limit = getattr(bridge, "patch_handoff_max_tabs", None)
    if raw_limit is None:
        return None
    try:
        return max(0, int(raw_limit))
    except (TypeError, ValueError):
        return None

def get_bridge_discovery_task_status(bridge: Any) -> Dict[str, object]:
    """ブリッジが保持するDiscoveryタスクキューの実行・停止・再開可否状態を返す。"""
    handoff_manager = getattr(bridge, "_handoff_manager", None)
    if handoff_manager is None:
        return {
            "execution_active": False,
            "resume_in_progress": False,
            "has_active_handoff": False,
            "has_resumable_tasks": False,
            "can_resume": False,
            "can_force_resume": False,
            "total_tasks": 0,
        }
    sync_latest_discovery_queue(bridge)
    state_fn = getattr(handoff_manager, "get_discovery_execution_state", None)
    if callable(state_fn):
        state = state_fn()
        if isinstance(state, dict):
            return state
    return {
        "execution_active": False,
        "resume_in_progress": False,
        "has_active_handoff": False,
        "has_resumable_tasks": False,
        "can_resume": False,
        "can_force_resume": False,
        "total_tasks": 0,
    }

def resume_discovery_task_handoff(
    bridge: Any,
    payload: Optional[Dict[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """停止または完了状態にある残タスクキューの継続再開（次タスクまたは現在タスク再実行）をディスパッチする。"""
    req_payload = payload if isinstance(payload, dict) else {}
    binding_manager = getattr(bridge, "_binding_manager", None)
    if binding_manager is not None:
        tab_error = binding_manager.validate_execute_payload(req_payload)
        if tab_error is not None:
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "skipped": True,
                "resumed": False,
                "message": tab_error,
            }

    handoff_manager = getattr(bridge, "_handoff_manager", None)
    begin_resume_fn = getattr(handoff_manager, "begin_discovery_resume", None) if handoff_manager else None
    if not callable(begin_resume_fn):
        return int(HTTPStatus.NOT_IMPLEMENTED), {
            "ok": False,
            "resumed": False,
            "message": "タスク継続再開機能はこのブリッジ構成では利用できません",
        }

    raw_tab_id = req_payload.get("tab_id")
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
    force_resume = (req_payload.get("force") is True) or (req_payload.get("reverify") is True)
    clear_patch = req_payload.get("clear_patch") is True
    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    auto_tab_limit = _resolve_auto_tab_limit(bridge)

    # 完了済みキューをstoppedへ誤上書きせず停滞フラグ・未消費ハンドオフのみ原子解除するためforceを渡す
    resume_kwargs: Dict[str, object] = {
        "project_root": project_root,
        "output_dir": output_dir,
        "tab_id": req_tab_id,
        "allow_reorganize": resolve_bridge_allow_reorganize(bridge),
        "auto_tab_limit": auto_tab_limit,
        "clear_patch": clear_patch,
        "clear_when_done": True,
    }
    try:
        prep = begin_resume_fn(**resume_kwargs, force=force_resume)
    except TypeError:
        prep = begin_resume_fn(**resume_kwargs)

    if not prep.ok:
        err = str(prep.error or "resume_failed")
        if err == "no_pending_queue":
            return int(HTTPStatus.OK), {
                "ok": True,
                "has_queue": False,
                "resumed": False,
                "all_tasks_completed": False,
                "message": "再開可能な残タスクキューはありません",
            }
        if err in ("task_already_running", "resume_in_progress", "handoff_in_progress"):
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "has_queue": True,
                "resumed": False,
                "error": err,
                "message": "タスクが実行中または引き継ぎ処理中のため再開をスキップしました",
            }
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "has_queue": prep.queue is not None,
            "resumed": False,
            "error": err,
            "message": f"タスク継続の準備に失敗しました: {err}",
        }

    if prep.all_completed:
        clear_recovery_stop_safe(bridge, req_tab_id)
        resp_body: Dict[str, object] = {
            "ok": True,
            "has_queue": True,
            "resumed": False,
            "all_tasks_completed": True,
            "total_tasks": prep.total_tasks,
            "message": "すべての分割タスクは完了しています",
        }
        if project_root is not None:
            auto_ver = run_auto_version_on_completion(
                project_root,
                output_dir=output_dir,
                commit_summary="全分割タスク完了",
                bridge=bridge,
                tab_id=req_tab_id,
            )
            attach_auto_version_to_response(resp_body, auto_ver)
        return int(HTTPStatus.OK), resp_body

    raw_url = req_payload.get("new_chat_url")
    queue_url = getattr(prep.queue, "new_chat_url", "") if prep.queue is not None else ""
    new_chat_url = normalize_new_chat_url(
        raw_url if isinstance(raw_url, str) and raw_url.strip() else (queue_url or DEFAULT_NEW_CHAT_URL)
    )
    default_tabs = auto_tab_limit if auto_tab_limit is not None else 0
    if prep.resumed_same_task and req_tab_id and hasattr(handoff_manager, "get_remaining_auto_tabs"):
        # 同一タスク再開時は自動新タブ残数をリセットせず現在タブの残数を維持する
        remaining_tabs = handoff_manager.get_remaining_auto_tabs(req_tab_id, default_limit=default_tabs)
    else:
        remaining_tabs = default_tabs
    try:
        created = handoff_manager.create(
            source_tab_id=req_tab_id,
            new_chat_url=new_chat_url,
            response_text="",
            summary_text="",
            remaining_auto_tabs=remaining_tabs,
            handoff_kind=HandoffKind.DISCOVERY.value,
            target_file=prep.target_summary,
            raw_combined_text=prep.combined_text,
        )
    except Exception as exc:
        abort_fn = getattr(handoff_manager, "abort_discovery_resume", None)
        if callable(abort_fn):
            abort_fn(
                project_root=project_root,
                output_dir=output_dir,
                tab_id=req_tab_id,
                reason=f"handoff_create_failed: {exc}",
            )
        err_text = str(exc).strip() or type(exc).__name__
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "has_queue": True,
            "resumed": False,
            "error": err_text,
            "message": f"継続タスクの引き継ぎ作成に失敗しました: {err_text}",
        }

    complete_fn = getattr(handoff_manager, "complete_discovery_resume", None)
    if callable(complete_fn):
        complete_fn(
            tab_id=req_tab_id,
            queue_id=prep.queue.queue_id if prep.queue is not None else None,
            task_index=prep.task_index,
            mark_running=False,
        )
    clear_recovery_stop_safe(bridge, req_tab_id)
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(
        f"\n[{timestamp}] ▶ 分割タスク ({prep.task_number}/{prep.total_tasks}) の継続実行を引き継ぎます: {prep.target_summary}",
        flush=True,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "has_queue": True,
        "resumed": True,
        "next_task_handoff": True,
        "handoff_id": created.handoff_id,
        "new_chat_url": created.new_chat_url,
        "task_index": prep.task_number,
        "total_tasks": prep.total_tasks,
        "target_file": prep.target_summary,
        "resumed_same_task": prep.resumed_same_task,
        "advanced_to_next": prep.advanced_to_next,
        "message": f"タスク ({prep.task_number}/{prep.total_tasks}) の継続実行を開始します",
    }
