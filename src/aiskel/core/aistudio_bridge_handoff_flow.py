"""Module: @role: パッチ引き継ぎ時のURL正規化・レビュープロンプト構築・無変更完了および自動新タブ上限処理を提供する。"""
import sys
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
from typing import Any, Dict, List, Mapping, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_version import attach_auto_version_to_response
from .aistudio_bridge_completion import (
    build_single_task_completion_summary,
    build_task_resolution_details,
    is_single_task_completion_ready,
    record_queue_task_completion_before_advance,
)
from .aistudio_bridge_handoff_apply import clear_recovery_stop_safe, record_recovery_stop_safe
from .aistudio_bridge_handoff_resume import (
    get_bridge_discovery_task_status,
    resume_discovery_task_handoff,
)
from .aistudio_bridge_state import sync_latest_discovery_queue
from .aistudio_bridge_types import (
    DEFAULT_NEW_CHAT_URL,
    BridgeStopReason,
    normalize_new_chat_url,
)
from .aistudio_discovery_handoff import (
    advance_next_discovery_task_handoff,
    should_advance_discovery_task_for_tab,
)
from .aistudio_handoff import HandoffKind
from .aistudio_handoff.task_checkpoint_sync import (
    delete_checkpoint_for_queue,
    mark_checkpoint_interrupted,
)
from .aistudio_prompts import (
    PATCH_HANDOFF_STOP_SIGNAL,
    PromptPattern,
    load_prompt_for_pattern,
)

__all__ = [
    "DEFAULT_NEW_CHAT_URL",
    "_can_skip_discovery_task",
    "_handle_auto_tab_limit_reached",
    "_handle_stop_without_patch",
    "build_handoff_review_prompt",
    "get_bridge_discovery_task_status",
    "normalize_new_chat_url",
    "resume_discovery_task_handoff",
]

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
    payload: Optional[Mapping[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    tab_mode = (
        bridge._handoff_manager.get_tab_mode(req_tab_id)
        if req_tab_id and hasattr(bridge._handoff_manager, "get_tab_mode")
        else None
    )
    task_title, task_resolution, _ = build_task_resolution_details(
        bridge=bridge,
        req_tab_id=req_tab_id,
        response_text=response_text,
        apply_message="変更なし完了（完了合図検知）",
        default_title="変更なし完了",
        config_infer_target=config_infer_target,
        is_organize_mode=(is_organize_mode or organize_options is not None),
    )
    pre_completion_summary: List[Dict[str, object]] = []
    single_task_completed = False
    single_completion_summary: List[Dict[str, object]] = []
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
        pre_completion_summary = record_queue_task_completion_before_advance(
            bridge,
            outcome="no_change",
            resolution=task_resolution,
            changed_files=(),
            force_reverify=force_reverify,
        )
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
            if payload is not None:
                try:
                    next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs, payload=payload)
                except TypeError:
                    next_task_info = advance_next_discovery_task_handoff(bridge, **adv_kwargs)
            else:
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
        if not next_task_info.get("advanced") and not next_task_info.get("all_tasks_completed"):
            active_queue = sync_latest_discovery_queue(bridge)
            has_active_queue = bool(
                active_queue is not None and getattr(active_queue, "total_tasks", 0) > 0
            )
            if is_single_task_completion_ready(
                bridge,
                tab_mode=tab_mode,
                is_organize_mode=is_organize_mode,
                organize_options=organize_options,
            ):
                single_task_completed = True
                single_completion_summary = build_single_task_completion_summary(
                    title=task_title,
                    outcome="no_change",
                    resolution=task_resolution,
                    changed_files=(),
                )
            project_root = getattr(bridge, "project_root", None)
            if not has_active_queue and project_root is not None:
                delete_checkpoint_for_queue(project_root, output_dir=getattr(bridge, "output_dir", None))
        if dedup_key and dedup_key not in bridge._recent_keys:
            bridge._recent_keys.append(dedup_key)
    else:
        err_text = str(next_task_info["error"])
        project_root = getattr(bridge, "project_root", None)
        if project_root is not None:
            mark_checkpoint_interrupted(
                project_root,
                stop_reason=f"next_task_handoff_error: {err_text}",
                output_dir=getattr(bridge, "output_dir", None),
            )
        mark_stopped_fn = getattr(bridge._handoff_manager, "mark_discovery_task_stopped", None)
        if callable(mark_stopped_fn):
            mark_stopped_fn(
                project_root=project_root,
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
        if next_task_info.get("source_site"):
            resp_body["source_site"] = next_task_info.get("source_site")
        if "source_url" in next_task_info:
            resp_body["source_url"] = next_task_info.get("source_url")
        resp_body["task_index"] = task_idx
        resp_body["total_tasks"] = task_tot
        resp_body["target_file"] = next_task_info.get("target_file")
        resp_body["message"] = f"完了合図により変更なし完了とし、次タスク ({task_idx}/{task_tot}) へ引き継ぎます"
    elif next_task_info.get("all_tasks_completed"):
        resp_body["no_change_completed"] = True
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = next_task_info.get("total_tasks")
        raw_summary = next_task_info.get("completion_summary")
        resp_body["completion_summary"] = (
            raw_summary
            if isinstance(raw_summary, list) and raw_summary
            else pre_completion_summary
        )
        resp_body["message"] = "完了合図により変更なし完了とし、全分割タスクが完了しました"
        attach_auto_version_to_response(resp_body, next_task_info.get("auto_version"))
    elif single_task_completed:
        resp_body["all_tasks_completed"] = True
        resp_body["total_tasks"] = 1
        resp_body["completion_summary"] = single_completion_summary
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
    payload: Optional[Mapping[str, object]] = None,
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
    extra_kwargs: Dict[str, Any] = {}
    if payload is not None:
        extra_kwargs["payload"] = payload
    if force_reverify:
        extra_kwargs["force_reverify"] = True
    try:
        status_code, body = bridge._run_terminal_auto_apply(**apply_kwargs, **extra_kwargs)
    except TypeError:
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
