"""Module: @role: 中断チェックポイントの検知・フェーズ別復帰およびGitロールバック付き破棄処理を担当する。"""
from contextlib import nullcontext
from datetime import datetime
from http import HTTPStatus
from pathlib import Path
import time
from typing import Any, Dict, List, Optional, Tuple

from .aistudio_bridge_handoff_apply import clear_recovery_stop_safe
from .aistudio_bridge_handoff_site import (
    create_handoff_with_site,
    extract_handoff_site_fields,
    resolve_bridge_handoff_target,
)
from .aistudio_bridge_types import resolve_bridge_allow_reorganize
from .aistudio_bridge_version import invalidate_bridge_auto_version_cache
from .aistudio_handoff import HandoffKind, load_project_summary_text
from .aistudio_handoff.task_checkpoint import (
    CheckpointTaskItem,
    TaskCheckpoint,
    TaskCheckpointPhase,
    TaskCheckpointStatus,
    clear_all_task_checkpoints,
    delete_task_checkpoint,
    detect_interrupted_task,
    load_task_checkpoint,
    update_task_checkpoint,
)
from .aistudio_handoff.task_checkpoint_sync import (
    mark_checkpoint_interrupted,
    record_checkpoint_verification,
)
from .aistudio_handoff.task_queue import (
    clear_pending_task_queue,
    save_pending_task_queue,
)
from .aistudio_handoff.task_queue_model import (
    QUEUE_STATUS_STOPPED,
    DiscoveryTaskQueue,
)
from .version_manager_git import rollback_to_commit

__all__ = [
    "get_interrupted_task_status",
    "resume_interrupted_task",
    "discard_interrupted_task",
]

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

def _is_bridge_task_busy(bridge: Any) -> Tuple[bool, str]:
    """コマンド実行中またはタスク・ハンドオフ処理中かを判定する。"""
    binding_manager = getattr(bridge, "_binding_manager", None)
    if binding_manager is not None:
        exec_status = binding_manager.get_execution_status()
        if isinstance(exec_status, dict) and exec_status.get("running") is True:
            return True, "command_running"
    handoff_manager = getattr(bridge, "_handoff_manager", None)
    if handoff_manager is not None:
        state_fn = getattr(handoff_manager, "get_discovery_execution_state", None)
        if callable(state_fn):
            state = state_fn()
            if isinstance(state, dict):
                if state.get("execution_active") is True:
                    return True, "task_already_running"
                if state.get("resume_in_progress") is True:
                    return True, "resume_in_progress"
                if state.get("has_active_handoff") is True:
                    return True, "handoff_in_progress"
    return False, ""

def _resolve_target_checkpoint(
    project_root: Path,
    payload: Dict[str, object],
    *,
    output_dir: Optional[Path] = None,
) -> Tuple[Optional[TaskCheckpoint], Optional[str]]:
    raw_id = payload.get("checkpoint_id")
    if raw_id is not None and not isinstance(raw_id, str):
        return None, "checkpoint_id を文字列で指定してください"
    checkpoint_id = raw_id.strip() if isinstance(raw_id, str) else ""
    if checkpoint_id:
        return load_task_checkpoint(project_root, checkpoint_id, output_dir=output_dir), None
    return detect_interrupted_task(project_root, has_active_session=False, output_dir=output_dir), None

def _restore_queue_from_checkpoint(
    bridge: Any,
    project_root: Path,
    checkpoint: TaskCheckpoint,
    *,
    output_dir: Optional[Path] = None,
) -> Optional[DiscoveryTaskQueue]:
    """チェックポイントからDiscoveryTaskQueueを復元し永続化・メモリ同期する。"""
    if not checkpoint.tasks:
        return None
    valid_entries: List[Tuple[int, CheckpointTaskItem]] = [
        (orig_idx, item) for orig_idx, item in enumerate(checkpoint.tasks) if item.dirs
    ]
    if not valid_entries:
        return None
    tasks = [item.to_discovery_task() for _, item in valid_entries]
    orig_current = max(0, int(checkpoint.current_index))
    mapped_idx = len(tasks) - 1
    for new_idx, (orig_idx, _) in enumerate(valid_entries):
        if orig_idx >= orig_current:
            mapped_idx = new_idx
            break
    task_outcomes: Dict[int, str] = {}
    handoff_contexts: Dict[int, str] = {}
    for new_idx, (_, item) in enumerate(valid_entries):
        if item.outcome:
            task_outcomes[new_idx] = item.outcome
        if item.handoff_context:
            handoff_contexts[new_idx] = item.handoff_context
    now = time.time()
    queue = DiscoveryTaskQueue(
        queue_id=checkpoint.checkpoint_id,
        project_root=str(project_root.resolve()),
        original_request=checkpoint.original_request,
        new_chat_url=checkpoint.new_chat_url,
        tasks=tasks,
        current_index=mapped_idx,
        created_at=checkpoint.created_at or now,
        updated_at=now,
        task_outcomes=task_outcomes,
        handoff_contexts=handoff_contexts,
        allow_reorganize=checkpoint.allow_reorganize,
        status=QUEUE_STATUS_STOPPED,
        stop_reason=checkpoint.stop_reason or "interrupted_checkpoint_resume",
    )
    save_pending_task_queue(project_root, queue, output_dir=output_dir)
    handoff_manager = getattr(bridge, "_handoff_manager", None)
    set_queue_fn = getattr(handoff_manager, "set_discovery_queue", None) if handoff_manager else None
    if callable(set_queue_fn):
        set_queue_fn(queue)
    return queue

def _clear_persisted_and_memory_task_state(
    bridge: Any,
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    tab_id: str = "",
) -> None:
    """インメモリおよび永続化のタスクキュー・未消費引き継ぎ・停止状態を完全クリアする。"""
    handoff_manager = getattr(bridge, "_handoff_manager", None)
    session_dir = getattr(bridge, "session_dir", None)
    if handoff_manager is not None:
        clear_queue_fn = getattr(handoff_manager, "clear_discovery_queue", None)
        if callable(clear_queue_fn):
            try:
                clear_queue_fn(
                    project_root=project_root,
                    output_dir=output_dir,
                    session_dir=session_dir,
                )
            except TypeError:
                try:
                    clear_queue_fn()
                except Exception:
                    pass
            except Exception:
                pass
        if tab_id:
            clear_pending_fn = getattr(handoff_manager, "clear_pending_handoffs_by_source", None)
            if callable(clear_pending_fn):
                try:
                    clear_pending_fn(tab_id)
                except Exception:
                    pass
        for method_name, args in (
            ("clear_tab_patch", (tab_id,)),
            ("reset_no_patch_retries", (tab_id,)),
            ("clear_task_handoff_xml", (tab_id,)),
            ("set_tab_mode", (tab_id, None)),
            ("set_tab_organize_policy", (tab_id, None)),
            ("set_tab_organize_options", (tab_id, None)),
            ("set_tab_config_infer_target", (tab_id, None)),
        ):
            fn = getattr(handoff_manager, method_name, None)
            if callable(fn):
                try:
                    fn(*args)
                except Exception:
                    pass
    clear_pending_task_queue(project_root, output_dir=output_dir)
    if tab_id:
        clear_recovery_stop_safe(bridge, tab_id)
    else:
        clear_stop_fn = getattr(bridge, "clear_recovery_stop", None)
        if not callable(clear_stop_fn):
            bm = getattr(bridge, "_binding_manager", None)
            clear_stop_fn = getattr(bm, "clear_recovery_stop", None) if bm is not None else None
        if callable(clear_stop_fn):
            clear_stop_fn(None)

def get_interrupted_task_status(bridge: Any) -> Dict[str, object]:
    """実行中でない場合にai_meta一時ファイルから中断タスクを検知してサマリーを返す。"""
    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    if project_root is None:
        return {"has_interrupted_task": False, "interrupted_task": None}
    busy, _ = _is_bridge_task_busy(bridge)
    checkpoint = detect_interrupted_task(
        Path(project_root),
        has_active_session=busy,
        output_dir=output_dir,
    )
    if checkpoint is None:
        return {"has_interrupted_task": False, "interrupted_task": None}
    return {
        "has_interrupted_task": True,
        "interrupted_task": checkpoint.to_summary_dict(),
    }

def resume_interrupted_task(
    bridge: Any,
    payload: Optional[Dict[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """一時ファイルから中断時点のタスク番号・フェーズを復元し、適切なフローで作業を再開する。"""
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

    project_root_raw = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    if project_root_raw is None:
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "resumed": False,
            "error": "missing_project_root",
            "message": "プロジェクトルートが未設定のため復帰できません",
        }

    handoff_manager = getattr(bridge, "_handoff_manager", None)
    if handoff_manager is None:
        return int(HTTPStatus.NOT_IMPLEMENTED), {
            "ok": False,
            "resumed": False,
            "message": "引き継ぎマネージャーが利用できないため復帰できません",
        }

    raw_tab_id = req_payload.get("tab_id")
    if raw_tab_id is not None and not isinstance(raw_tab_id, str):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "resumed": False,
            "message": "tab_id を文字列で指定してください",
        }
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
    project_root = Path(project_root_raw).resolve()
    exec_lock = getattr(bridge, "_exec_lock", None)

    with (exec_lock if exec_lock is not None else nullcontext()):
        busy, busy_reason = _is_bridge_task_busy(bridge)
        if busy:
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "resumed": False,
                "error": busy_reason,
                "message": "タスクまたはコマンドが実行中のため中断タスクを復帰できません",
            }

        checkpoint, cp_err = _resolve_target_checkpoint(project_root, req_payload, output_dir=output_dir)
        if cp_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "resumed": False,
                "message": cp_err,
            }
        if checkpoint is None:
            return int(HTTPStatus.NOT_FOUND), {
                "ok": False,
                "found": False,
                "resumed": False,
                "message": "復帰可能な中断タスクが見つかりませんでした",
            }

        restored_queue = _restore_queue_from_checkpoint(
            bridge,
            project_root,
            checkpoint,
            output_dir=output_dir,
        )

        current_item = checkpoint.current_item()
        generated_code = (
            (current_item.generated_code if current_item is not None else "")
            or checkpoint.generated_code
        ).strip()
        phase = checkpoint.phase
        effective_verify_count = max(
            0,
            int(checkpoint.verify_count),
            int(current_item.verify_count) if current_item is not None else 0,
        )

        # コード生成済みかつ検証・適用フェーズで中断していた場合は新タブのAI検証フェーズを再開する
        if phase in (TaskCheckpointPhase.VERIFYING.value, TaskCheckpointPhase.APPLYING.value) and generated_code:
            # 循環インポート回避のため遅延参照
            from .aistudio_bridge_handoff_flow import build_handoff_review_prompt

            allow_reorg = (
                checkpoint.allow_reorganize
                if isinstance(checkpoint.allow_reorganize, bool)
                else resolve_bridge_allow_reorganize(bridge)
            )
            review_prompt = build_handoff_review_prompt(
                project_root,
                output_dir=output_dir,
                allow_reorganize=allow_reorg,
            )
            try:
                summary_text = load_project_summary_text(project_root)
            except (OSError, ValueError, RuntimeError) as exc:
                err_text = str(exc).strip() or type(exc).__name__
                return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                    "ok": False,
                    "resumed": False,
                    "error": err_text,
                    "message": f"検証再開用の要約バンドル取得に失敗しました: {err_text}",
                }

            task_label = (
                f"タスク ({checkpoint.current_task_number}/{checkpoint.total_tasks})"
                if checkpoint.total_tasks > 0
                else "単一タスク"
            )
            source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
                bridge,
                req_payload,
                tab_id=req_tab_id,
                fallback_new_chat_url=checkpoint.new_chat_url,
                record_tab_site=True,
            )
            auto_tab_limit = _resolve_auto_tab_limit(bridge)
            effective_limit = auto_tab_limit if auto_tab_limit is not None else 1
            remaining_tabs = max(0, effective_limit - effective_verify_count - 1)
            try:
                created = create_handoff_with_site(
                    handoff_manager,
                    source_tab_id=req_tab_id,
                    new_chat_url=new_chat_url,
                    response_text=generated_code,
                    summary_text=summary_text,
                    review_prompt=review_prompt,
                    remaining_auto_tabs=remaining_tabs,
                    handoff_kind=HandoffKind.PATCH_REVIEW.value,
                    target_file=task_label,
                    source_site=source_site,
                    source_url=source_url,
                )
            except Exception as exc:
                err_text = str(exc).strip() or type(exc).__name__
                return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                    "ok": False,
                    "resumed": False,
                    "error": err_text,
                    "message": f"検証フェーズの復帰引き継ぎ作成に失敗しました: {err_text}",
                }

            record_checkpoint_verification(
                project_root,
                checkpoint_id=checkpoint.checkpoint_id,
                generated_code=generated_code,
                output_dir=output_dir,
            )
            clear_recovery_stop_safe(bridge, req_tab_id)
            created_site, created_url = extract_handoff_site_fields(
                created,
                fallback_site=source_site,
                fallback_url=source_url,
            )
            timestamp = datetime.now().strftime("%H:%M:%S")
            print(f"\n[{timestamp}] ▶ 中断タスクのAI検証フェーズを再開します: {task_label}", flush=True)
            return int(HTTPStatus.OK), {
                "ok": True,
                "resumed": True,
                "resumed_phase": TaskCheckpointPhase.VERIFYING.value,
                "checkpoint_id": checkpoint.checkpoint_id,
                "handoff_id": created.handoff_id,
                "new_chat_url": created.new_chat_url,
                "source_site": created_site,
                "source_url": created_url,
                "task_index": checkpoint.current_task_number,
                "total_tasks": checkpoint.total_tasks,
                "verify_count": effective_verify_count + 1,
                "message": f"{task_label} のAI検証フェーズを再開します",
            }

        # 生成・ファイル要求・待機フェーズで中断していた場合は該当タスクの生成を再開する
        if restored_queue is not None:
            from .aistudio_bridge_handoff_resume import resume_discovery_task_handoff

            update_task_checkpoint(
                project_root,
                checkpoint.checkpoint_id,
                phase=TaskCheckpointPhase.GENERATING.value,
                status=TaskCheckpointStatus.RUNNING.value,
                stop_reason="",
                output_dir=output_dir,
            )
            resume_payload = dict(req_payload)
            resume_payload["force"] = True
            status_code, body = resume_discovery_task_handoff(bridge, resume_payload)
            if isinstance(body, dict):
                body["checkpoint_id"] = checkpoint.checkpoint_id
                body["resumed_phase"] = TaskCheckpointPhase.GENERATING.value
                if not body.get("ok"):
                    mark_checkpoint_interrupted(
                        project_root,
                        checkpoint_id=checkpoint.checkpoint_id,
                        stop_reason=str(body.get("error") or body.get("message") or "resume_failed"),
                        output_dir=output_dir,
                    )
            return status_code, body

        # 単一タスク（キュー無し）の場合は元のリクエストで新規タブ引き継ぎを再開する
        request_text = checkpoint.original_request.strip()
        if not request_text:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "resumed": False,
                "checkpoint_id": checkpoint.checkpoint_id,
                "message": "再開元のタスク情報またはリクエスト内容が空のため復帰できません",
            }

        source_site, source_url, new_chat_url = resolve_bridge_handoff_target(
            bridge,
            req_payload,
            tab_id=req_tab_id,
            fallback_new_chat_url=checkpoint.new_chat_url,
            record_tab_site=True,
        )
        auto_tab_limit = _resolve_auto_tab_limit(bridge)
        try:
            created = create_handoff_with_site(
                handoff_manager,
                source_tab_id=req_tab_id,
                new_chat_url=new_chat_url,
                response_text="",
                summary_text="",
                remaining_auto_tabs=auto_tab_limit if auto_tab_limit is not None else 0,
                handoff_kind=checkpoint.handoff_kind or HandoffKind.DISCOVERY.value,
                target_file="単一タスク復帰",
                raw_combined_text=request_text,
                source_site=source_site,
                source_url=source_url,
            )
        except Exception as exc:
            err_text = str(exc).strip() or type(exc).__name__
            return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                "ok": False,
                "resumed": False,
                "error": err_text,
                "message": f"中断タスクの復帰引き継ぎ作成に失敗しました: {err_text}",
            }

        update_task_checkpoint(
            project_root,
            checkpoint.checkpoint_id,
            phase=TaskCheckpointPhase.GENERATING.value,
            status=TaskCheckpointStatus.RUNNING.value,
            stop_reason="",
            output_dir=output_dir,
        )
        clear_recovery_stop_safe(bridge, req_tab_id)
        created_site, created_url = extract_handoff_site_fields(
            created,
            fallback_site=source_site,
            fallback_url=source_url,
        )
        return int(HTTPStatus.OK), {
            "ok": True,
            "resumed": True,
            "resumed_phase": TaskCheckpointPhase.GENERATING.value,
            "checkpoint_id": checkpoint.checkpoint_id,
            "handoff_id": created.handoff_id,
            "new_chat_url": created.new_chat_url,
            "source_site": created_site,
            "source_url": created_url,
            "task_index": checkpoint.current_task_number,
            "total_tasks": checkpoint.total_tasks,
            "message": "中断タスクのコード生成フェーズを再開します",
        }

def discard_interrupted_task(
    bridge: Any,
    payload: Optional[Dict[str, object]] = None,
) -> Tuple[int, Dict[str, object]]:
    """中断タスクを削除し、開始前ベースコミットへのGitロールバックおよび一時ファイル・状態クリアを行う。"""
    req_payload = payload if isinstance(payload, dict) else {}
    binding_manager = getattr(bridge, "_binding_manager", None)
    if binding_manager is not None:
        tab_error = binding_manager.validate_execute_payload(req_payload)
        if tab_error is not None:
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "skipped": True,
                "discarded": False,
                "message": tab_error,
            }

    project_root_raw = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    if project_root_raw is None:
        return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
            "ok": False,
            "discarded": False,
            "error": "missing_project_root",
            "message": "プロジェクトルートが未設定のため削除できません",
        }

    raw_tab_id = req_payload.get("tab_id")
    if raw_tab_id is not None and not isinstance(raw_tab_id, str):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "discarded": False,
            "message": "tab_id を文字列で指定してください",
        }
    req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
    project_root = Path(project_root_raw).resolve()
    exec_lock = getattr(bridge, "_exec_lock", None)

    with (exec_lock if exec_lock is not None else nullcontext()):
        busy, busy_reason = _is_bridge_task_busy(bridge)
        if busy:
            return int(HTTPStatus.CONFLICT), {
                "ok": False,
                "discarded": False,
                "error": busy_reason,
                "message": "タスクまたはコマンドが実行中のため中断タスクを削除・ロールバックできません",
            }

        checkpoint, cp_err = _resolve_target_checkpoint(project_root, req_payload, output_dir=output_dir)
        if cp_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {
                "ok": False,
                "discarded": False,
                "message": cp_err,
            }
        if checkpoint is None:
            return int(HTTPStatus.NOT_FOUND), {
                "ok": False,
                "found": False,
                "discarded": False,
                "message": "削除対象の中断タスクが見つかりませんでした",
            }

        base_commit = (checkpoint.base_commit_hash or "").strip()
        rolled_back = False
        if base_commit:
            ok_rb, rb_err = rollback_to_commit(
                project_root,
                base_commit,
                output_dir=output_dir,
                clean_untracked=True,
            )
            if not ok_rb:
                return int(HTTPStatus.INTERNAL_SERVER_ERROR), {
                    "ok": False,
                    "discarded": False,
                    "rolled_back": False,
                    "base_commit_hash": base_commit,
                    "error": rb_err or "rollback_failed",
                    "message": f"開始前コミットへのロールバックに失敗しました: {rb_err}",
                }
            rolled_back = True
            invalidate_bridge_auto_version_cache(bridge)

        deleted = delete_task_checkpoint(project_root, checkpoint.checkpoint_id, output_dir=output_dir)
        deleted_count = (1 if deleted else 0) + clear_all_task_checkpoints(project_root, output_dir=output_dir)

        _clear_persisted_and_memory_task_state(
            bridge,
            project_root,
            output_dir=output_dir,
            tab_id=req_tab_id,
        )

    timestamp = datetime.now().strftime("%H:%M:%S")
    rb_note = (
        f"（ベースコミット {base_commit[:8]} へ復元済み）"
        if rolled_back
        else "（ベースコミット未記録のため一時ファイルのみ削除）"
    )
    print(f"\n[{timestamp}] 🗑 中断タスクを削除し状態をリセットしました {rb_note}", flush=True)
    return int(HTTPStatus.OK), {
        "ok": True,
        "discarded": True,
        "rolled_back": rolled_back,
        "base_commit_hash": base_commit,
        "checkpoint_id": checkpoint.checkpoint_id,
        "deleted_checkpoints": deleted_count,
        "message": f"中断タスクを削除しました{rb_note}",
    }
