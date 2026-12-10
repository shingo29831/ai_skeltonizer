"""Module: @role: 1度目探索応答(<dirs>/<task>)の検証・タスクキュー初期化・初回スコープ限定引き継ぎを担当する。"""
import secrets
import time
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Tuple

from ..config import load_two_stage_config_from_meta
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_types import resolve_bridge_allow_reorganize
from .aistudio_handoff.bridge_session import update_bridge_session_task_state
from .aistudio_handoff.task_checkpoint_sync import (
    create_checkpoint_from_queue,
    create_single_task_checkpoint,
)
from .aistudio_handoff.task_queue import (
    DiscoveryTaskQueue,
    save_pending_task_queue,
)
from .aistudio_handoff.text import (
    extract_discovery_tasks,
    extract_original_user_request,
    format_discovery_handoff_text,
)
from .aistudio_handoff.types import HandoffKind
from .aistudio_prompts import NO_OUTPUT_STOP_SIGNAL, PromptPattern, load_prompt_for_pattern
from .scope_builder import build_scoped_bundle_text

def handle_discovery_handoff(
    bridge: Any,
    payload: Dict[str, object],
    *,
    req_tab_id: str,
    response_text: str,
    new_chat_url: str,
    dedup_key: str,
) -> Tuple[int, Dict[str, object]]:
    """1度目応答の<dirs>/<task>群を解析し、タスクキュー保持の上で先頭タスクの新規タブ引き継ぎを作成する。"""
    tasks = extract_discovery_tasks(response_text)
    if not tasks:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "有効な <dirs>...</dirs> ディレクティブが見つかりません",
        }
    first_task = tasks[0]
    organized_task = first_task.task_text
    dir_targets = list(first_task.dirs)
    total_tasks = len(tasks)
    allow_reorganize = resolve_bridge_allow_reorganize(bridge)
    force_handoff = (payload.get("force") is True) or (payload.get("reverify") is True)
    source_site, source_url, resolved_new_chat_url = resolve_bridge_handoff_target(
        bridge,
        payload,
        tab_id=req_tab_id,
        fallback_new_chat_url=new_chat_url,
        record_tab_site=True,
    )

    with bridge._exec_lock:
        if (not force_handoff) and dedup_key and dedup_key in bridge._recent_keys:
            return int(HTTPStatus.OK), {
                "ok": True,
                "skipped": True,
                "duplicate_skipped": True,
                "discovery_handoff": True,
                "message": "同一ターンの探索引き継ぎは処理済みのためスキップしました",
            }

        try:
            two_stage_cfg = load_two_stage_config_from_meta(bridge.project_root, bridge.output_dir)
            scoped_bundle_text, resolution = build_scoped_bundle_text(
                bridge.project_root,
                dir_targets,
                default_recursive=False,
                include_deps=two_stage_cfg.scope_include_deps,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"スコープ限定バンドルの生成に失敗しました: {e}",
            }

        if not scoped_bundle_text.strip():
            missing_list = ", ".join(resolution.missing_specs or dir_targets)
            err_report = (
                "=== 指定ディレクトリ解決エラー ===\n"
                f"1度目の応答の `<dirs>` で指定されたパスがプロジェクト内に存在しませんでした: {missing_list}\n"
                "先の `<ai_directory_index>` に記載された正確なディレクトリパスまたはファイルパスのみを指定し、"
                "`<task>...</task>` と `<dirs>...</dirs>` を再出力してください。\n"
                f"もし探索・変更が一切不要と判明した場合は、`<task>`/`<dirs>` を出力せず空行を挟んで最末尾の単独行に `{NO_OUTPUT_STOP_SIGNAL}` を出力してください。"
            )
            return int(HTTPStatus.OK), {
                "ok": True,
                "skipped": True,
                "discovery_error": True,
                "apply_attempted": True,
                "applied": False,
                "apply_phase": "discovery_scope",
                "apply_message": f"指定パスが見つかりません: {missing_list}",
                "apply_error_report": err_report,
                "message": f"指定されたディレクトリ・ファイルが見つかりませんでした: {missing_list}",
            }

        bridge_output_dir = getattr(bridge, "output_dir", None)
        try:
            discovery_prompt = load_prompt_for_pattern(
                bridge.project_root,
                PromptPattern.DISCOVERY,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
            )
            second_stage_prompt = load_prompt_for_pattern(
                bridge.project_root,
                PromptPattern.DEFAULT,
                output_dir=bridge_output_dir,
                allow_reorganize=allow_reorganize,
            )
        except (OSError, ValueError, RuntimeError) as e:
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "message": f"プロンプト定義の読み込みに失敗しました: {e}",
            }

        raw_user_prompt = payload.get("user_prompt_text")
        original_request = extract_original_user_request(
            raw_user_prompt if isinstance(raw_user_prompt, str) else "",
            discovery_prompt=discovery_prompt,
        )

        plan_lines = None
        if total_tasks > 1:
            now = time.time()
            queue = DiscoveryTaskQueue(
                queue_id=secrets.token_urlsafe(12),
                project_root=str(bridge.project_root.resolve()),
                original_request=original_request,
                new_chat_url=resolved_new_chat_url,
                tasks=list(tasks),
                current_index=0,
                created_at=now,
                updated_at=now,
                allow_reorganize=allow_reorganize,
            )
            bridge._handoff_manager.set_discovery_queue(queue)
            bridge._handoff_manager.set_pending_external_task_handoff(None)
            if req_tab_id and hasattr(bridge._handoff_manager, "clear_task_handoff_xml"):
                bridge._handoff_manager.clear_task_handoff_xml(req_tab_id)
            save_pending_task_queue(bridge.project_root, queue, bridge.output_dir)
            create_checkpoint_from_queue(
                bridge.project_root,
                queue,
                source_site=source_site,
                requested_files=resolution.resolved_specs or dir_targets,
                output_dir=bridge.output_dir,
            )
            update_bridge_session_task_state(
                bridge.project_root,
                queue_id=queue.queue_id,
                current_index=queue.current_index,
                total_tasks=queue.total_tasks,
                split_count=queue.split_count,
                session_dir=getattr(bridge, "session_dir", None),
            )
            plan_lines = queue.build_plan_lines(0)
        else:
            bridge._handoff_manager.clear_discovery_queue(
                project_root=bridge.project_root,
                output_dir=bridge.output_dir,
                session_dir=getattr(bridge, "session_dir", None),
            )
            create_single_task_checkpoint(
                bridge.project_root,
                checkpoint_id=f"single_{secrets.token_urlsafe(8)}",
                original_request=original_request,
                task=first_task,
                new_chat_url=resolved_new_chat_url,
                source_site=source_site,
                allow_reorganize=allow_reorganize,
                requested_files=resolution.resolved_specs or dir_targets,
                output_dir=bridge.output_dir,
            )

        combined_text = format_discovery_handoff_text(
            second_stage_prompt,
            scoped_bundle_text,
            original_request=original_request,
            organized_task=organized_task,
            missing_specs=resolution.missing_specs,
            task_index=1,
            total_tasks=total_tasks,
            task_plan_lines=plan_lines,
        )

        max_tabs = bridge.get_patch_handoff_max_tabs()
        target_summary = ", ".join(resolution.resolved_specs[:4])
        if len(resolution.resolved_specs) > 4:
            target_summary += f" (+{len(resolution.resolved_specs) - 4})"
        display_target = f"[1/{total_tasks}] {target_summary}" if total_tasks > 1 else target_summary
        notice_prefix = f"タスク 1/{total_tasks} 開始 · " if total_tasks > 1 else ""

        if force_handoff and req_tab_id:
            clear_pending_fn = getattr(bridge._handoff_manager, "clear_pending_handoffs_by_source", None)
            if callable(clear_pending_fn):
                clear_pending_fn(req_tab_id, handoff_kind=HandoffKind.DISCOVERY.value)

        handoff = create_handoff_with_site(
            bridge._handoff_manager,
            source_tab_id=req_tab_id,
            new_chat_url=resolved_new_chat_url,
            response_text="",
            summary_text=scoped_bundle_text,
            remaining_auto_tabs=max_tabs,
            handoff_kind=HandoffKind.DISCOVERY,
            target_file=display_target,
            raw_combined_text=combined_text,
            source_command_notice=(
                f"{notice_prefix}スコープ限定バンドル生成完了: 対象 {len(resolution.primary_files)} 件 + 直接依存 {len(resolution.dependency_files)} 件"
            ),
            source_command_is_error=False,
            source_site=source_site,
            source_url=source_url,
        )
        if req_tab_id and hasattr(bridge._handoff_manager, "reset_no_patch_retries"):
            bridge._handoff_manager.reset_no_patch_retries(req_tab_id)
        clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
        if not callable(clear_stop_fn) and hasattr(bridge, "_binding_manager"):
            clear_stop_fn = getattr(bridge._binding_manager, "clear_recovery_stop", None)
        if callable(clear_stop_fn):
            clear_stop_fn(req_tab_id)
        if dedup_key and dedup_key not in bridge._recent_keys:
            bridge._recent_keys.append(dedup_key)

    timestamp = datetime.now().strftime("%H:%M:%S")
    if total_tasks > 1:
        print(
            f"\n[{timestamp}] 🔎 探索結果(<dirs>)を検知 ({total_tasks} タスクに分割) -> "
            f"タスク 1/{total_tasks} (対象 {len(resolution.primary_files)} + 依存 {len(resolution.dependency_files)} ファイル) で新タブへ引き継ぎます",
            flush=True,
        )
    else:
        print(
            f"\n[{timestamp}] 🔎 探索結果(<dirs>)を検知 -> スコープ限定バンドル "
            f"(対象 {len(resolution.primary_files)} + 依存 {len(resolution.dependency_files)} ファイル) で2度目タブへ引き継ぎます",
            flush=True,
        )
    handoff_site, handoff_url = extract_handoff_site_fields(
        handoff,
        fallback_site=source_site,
        fallback_url=source_url,
    )
    return int(HTTPStatus.OK), {
        "ok": True,
        "skipped": False,
        "discovery_handoff": True,
        "task_index": 1,
        "total_tasks": total_tasks,
        "remaining_auto_tabs": max_tabs,
        "handoff_id": handoff.handoff_id,
        "new_chat_url": handoff.new_chat_url,
        "source_site": handoff_site,
        "source_url": handoff_url,
        "target_file": display_target,
        "scoped_primary_count": len(resolution.primary_files),
        "scoped_dependency_count": len(resolution.dependency_files),
        "message": "スコープ限定バンドルと2度目プロンプトを新規タブへ引き継ぎます",
    }
