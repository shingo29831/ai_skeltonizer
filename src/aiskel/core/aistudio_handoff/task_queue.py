"""Module: @role: 分割された複数Discoveryタスクのキュー状態管理・永続化・次タスク引き継ぎ準備を担当する。"""
import contextlib
import contextvars
import json
import os
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable, Dict, Iterator, List, Optional, Sequence, Tuple

from ...cli_sync import ensure_gitignore_updated
from ...config import load_two_stage_config_from_meta
from ..aistudio_auto_version import is_auto_version_enabled, run_auto_version_on_completion
from ..aistudio_prompts import PromptPattern, load_prompt_for_pattern
from ..scope_builder import build_directory_index_text, build_scoped_bundle_text
from .bridge_session import (
    BRIDGE_SESSION_DIRNAME,
    _get_bridge_session_file,
    load_bridge_session,
    load_bridge_session_task_state,
    register_bridge_session,
    unregister_bridge_session,
    update_bridge_session_task_state,
)
from .task_checkpoint import TaskCheckpointPhase, TaskCheckpointStatus
from .task_checkpoint_sync import (
    delete_checkpoint_for_queue,
    sync_checkpoint_from_queue,
)
from .task_queue_model import (
    COMPLETED_TASK_OUTCOMES,
    PENDING_TASKS_FILENAME,
    QUEUE_STATUS_ACTIVE,
    TASK_OUTCOME_COMPLETED,
    TASK_OUTCOME_SKIPPED,
    TASK_OUTCOME_STOPPED,
    TASK_QUEUE_TTL_SEC,
    DiscoveryTaskQueue,
    TaskResumePreparation,
    summarize_task_title,
)
from .text import (
    expand_task_handoff_placeholders,
    extract_task_handoff_xml,
    format_discovery_handoff_text,
)
from .types import (
    DEFAULT_MAX_DYNAMIC_SPLITS,
    DEFAULT_MAX_QUEUE_TASKS,
    DEFAULT_MAX_SPLIT_DEPTH,
    DiscoveryTask,
    DynamicSplitResult,
)

AUTO_VERSION_BRIDGE_NOTIFY_TIMEOUT_SEC: float = 125.0

_IN_BRIDGE_TERMINAL_APPLY: contextvars.ContextVar[bool] = contextvars.ContextVar(
    "aiskel_in_bridge_terminal_apply",
    default=False,
)
_TASK_QUEUE_FILE_LOCK = threading.Lock()

@contextlib.contextmanager
def bridge_terminal_apply_scope() -> Iterator[None]:
    """ブリッジ内部の終端自動適用中であることをCLI側へ通知するスコープコンテキスト。"""
    token = _IN_BRIDGE_TERMINAL_APPLY.set(True)
    try:
        yield
    finally:
        _IN_BRIDGE_TERMINAL_APPLY.reset(token)

def is_in_bridge_terminal_apply() -> bool:
    """現在ブリッジ内部の終端自動適用コンテキスト内で実行中か返す。"""
    return bool(_IN_BRIDGE_TERMINAL_APPLY.get())

def _get_pending_tasks_candidates(project_root: Path, output_dir: Optional[Path] = None) -> List[Path]:
    resolved = project_root.resolve()
    candidates: List[Path] = []
    if output_dir is not None:
        candidates.append(output_dir.resolve() / PENDING_TASKS_FILENAME)
    for meta_name in ("ai_meta", ".ai_meta"):
        cand = resolved / meta_name / PENDING_TASKS_FILENAME
        if cand not in candidates:
            candidates.append(cand)
    return candidates

def _write_queue_json_atomic(target: Path, payload: Dict[str, object]) -> None:
    content = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target.name}.",
        suffix=".tmp",
        dir=str(target.parent),
    )
    tmp_path = Path(tmp_name)
    fd_closed = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fd_closed = True
            fh.write(content)
        os.replace(tmp_path, target)
    except Exception:
        if not fd_closed:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise

def save_pending_task_queue(
    project_root: Path,
    queue: DiscoveryTaskQueue,
    output_dir: Optional[Path] = None,
) -> Optional[Path]:
    """分割タスクキューをプロジェクトのメタディレクトリへ永続化する。"""
    resolved = project_root.resolve()
    target = (output_dir.resolve() / PENDING_TASKS_FILENAME) if output_dir is not None else (resolved / "ai_meta" / PENDING_TASKS_FILENAME)
    try:
        with _TASK_QUEUE_FILE_LOCK:
            target.parent.mkdir(parents=True, exist_ok=True)
            ensure_gitignore_updated(resolved, target.parent)
            # 並行読込で不完全JSONを読んでキュー消失扱いになるのを防ぐため原子置換する
            _write_queue_json_atomic(target, queue.to_dict())
        return target
    except OSError:
        return None

def load_pending_task_queue(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> Optional[DiscoveryTaskQueue]:
    """永続化された分割タスクキューを読み込む（期限切れ・不整合時は削除）。"""
    resolved = project_root.resolve()
    with _TASK_QUEUE_FILE_LOCK:
        for cand in _get_pending_tasks_candidates(resolved, output_dir=output_dir):
            if not cand.is_file():
                continue
            try:
                data = json.loads(cand.read_text(encoding="utf-8"))
            except Exception:
                continue
            queue = DiscoveryTaskQueue.from_dict(data)
            if queue is None:
                try:
                    cand.unlink()
                except OSError:
                    pass
                continue
            if queue.project_root:
                try:
                    if Path(queue.project_root).resolve() != resolved:
                        continue
                except (OSError, ValueError):
                    continue
            return queue
    return None

def clear_pending_task_queue(project_root: Path, output_dir: Optional[Path] = None) -> None:
    """永続化された分割タスクキューを削除する。"""
    with _TASK_QUEUE_FILE_LOCK:
        for cand in _get_pending_tasks_candidates(project_root, output_dir=output_dir):
            if cand.is_file():
                try:
                    cand.unlink()
                except OSError:
                    pass
    delete_checkpoint_for_queue(project_root, output_dir=output_dir)

def notify_bridge_advance_task(
    project_root: Path,
    *,
    session_dir: Optional[Path] = None,
    timeout_sec: float = 5.0,
    reason: Optional[str] = None,
    task_handoff_xml: Optional[str] = None,
) -> Optional[Dict[str, object]]:
    """稼働中ローカルブリッジへ次タスク進行をHTTP通知する。"""
    session = load_bridge_session(project_root, session_dir=session_dir)
    if not session:
        return None
    endpoint = f"{session['url'].rstrip('/')}/api/tasks/advance"
    headers = {"Content-Type": "application/json"}
    if session.get("token"):
        headers["X-Aiskel-Token"] = session["token"]
    payload: Dict[str, object] = {"project_root": str(project_root.resolve())}
    if reason:
        payload["reason"] = reason
    if isinstance(task_handoff_xml, str) and task_handoff_xml.strip():
        payload["task_handoff_xml"] = task_handoff_xml.strip()
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(endpoint, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            if 200 <= resp.status < 300:
                parsed = json.loads(resp.read().decode("utf-8"))
                return parsed if isinstance(parsed, dict) else None
    except (urllib.error.URLError, OSError, ValueError):
        return None
    return None

def prepare_task_combined_text(
    project_root: Path,
    output_dir: Optional[Path],
    queue: DiscoveryTaskQueue,
    task_index_0: int,
    *,
    allow_reorganize: Optional[bool] = None,
) -> Tuple[str, str, int, int]:
    """指定タスク番号の最新スコープ限定バンドルとプロンプトを統合して返す。"""
    if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")
    task = queue.tasks[task_index_0]
    two_stage_cfg = load_two_stage_config_from_meta(project_root, output_dir)
    scoped_bundle_text, resolution = build_scoped_bundle_text(
        project_root,
        list(task.dirs),
        default_recursive=False,
        include_deps=two_stage_cfg.scope_include_deps,
    )
    if not scoped_bundle_text.strip():
        # 先行タスク後のパス不整合時は軽量インデックスを添付しaiskel cで追従可能にする
        scoped_bundle_text = build_directory_index_text(
            project_root,
            include_files=two_stage_cfg.index_include_files,
        )
    raw_prev_handoff = queue.handoff_contexts.get(task_index_0 - 1, "") if task_index_0 > 0 else ""
    expanded_handoff = (
        expand_task_handoff_placeholders(raw_prev_handoff, project_root)
        if raw_prev_handoff.strip()
        else ""
    )
    resolved_allow_reorganize = (
        allow_reorganize
        if isinstance(allow_reorganize, bool)
        else queue.allow_reorganize
    )
    second_stage_prompt = load_prompt_for_pattern(
        project_root,
        PromptPattern.DEFAULT,
        output_dir=output_dir,
        allow_reorganize=resolved_allow_reorganize,
    )
    combined_text = format_discovery_handoff_text(
        second_stage_prompt,
        scoped_bundle_text,
        original_request=queue.original_request,
        organized_task=task.task_text,
        missing_specs=resolution.missing_specs,
        task_index=task_index_0 + 1,
        total_tasks=queue.total_tasks,
        task_plan_lines=queue.build_plan_lines(task_index_0),
        prev_task_handoff=expanded_handoff,
    )
    resolved_list: Sequence[str] = resolution.resolved_specs or task.dirs
    target_summary = ", ".join(resolved_list[:4])
    if len(resolved_list) > 4:
        target_summary += f" (+{len(resolved_list) - 4})"
    return (
        combined_text,
        target_summary,
        len(resolution.primary_files),
        len(resolution.dependency_files),
    )

def advance_task_queue_after_cli_apply(
    project_root: Path,
    *,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    session_dir: Optional[Path] = None,
    task_handoff_xml: Optional[str] = None,
) -> bool:
    """CLIのaiskel a成功時に分割タスクキューを次タスクへ進め、ブリッジ通知またはクリップボード保存を行う。"""
    if is_in_bridge_terminal_apply():
        return False
    session = load_bridge_session(project_root, session_dir=session_dir)
    session_output_dir = Path(session["output_dir"]) if session and session.get("output_dir") else None
    queue = load_pending_task_queue(project_root, output_dir=session_output_dir)
    if queue is None and session is None:
        return False

    notify_kwargs: Dict[str, object] = {"session_dir": session_dir}
    if isinstance(task_handoff_xml, str) and task_handoff_xml.strip():
        notify_kwargs["task_handoff_xml"] = task_handoff_xml.strip()
    if queue is not None and not queue.has_next() and is_auto_version_enabled(project_root, session_output_dir):
        # ブリッジ側のgit commit & push完了を待てるよう通知タイムアウトを延長する
        notify_kwargs["timeout_sec"] = AUTO_VERSION_BRIDGE_NOTIFY_TIMEOUT_SEC
    bridge_res = notify_bridge_advance_task(project_root, **notify_kwargs)
    if bridge_res and bridge_res.get("ok"):
        if bridge_res.get("skipped_bridge_apply"):
            return False
        if bridge_res.get("advanced"):
            idx = bridge_res.get("task_index")
            tot = bridge_res.get("total_tasks")
            print(f"\n🚀 実行中のブリッジへ次のタスク ({idx}/{tot}) の新規タブ引き継ぎを通知しました。", flush=True)
            return True
        if bridge_res.get("all_tasks_completed"):
            tot = bridge_res.get("total_tasks")
            print(f"\n🎉 分割タスク全 {tot} 件が完了しました！", flush=True)
            av_info = bridge_res.get("auto_version")
            if isinstance(av_info, dict) and av_info.get("message"):
                av_stream = sys.stdout if av_info.get("ok") else sys.stderr
                av_icon = "🏷" if av_info.get("ok") else "⚠"
                print(f"{av_icon} {av_info['message']}", file=av_stream, flush=True)
            return True
        if not bridge_res.get("no_bound_tab"):
            return False

    if bridge_res is None and session is not None and queue is not None:
        # タイムアウト等でブリッジ応答を得られなくても処理済みなら二重完了・二重プッシュを防ぐ
        fresh_queue = load_pending_task_queue(project_root, output_dir=session_output_dir)
        if (
            fresh_queue is None
            or fresh_queue.queue_id != queue.queue_id
            or fresh_queue.current_index != queue.current_index
        ):
            return False
        queue = fresh_queue

    if queue is None:
        return False

    if not queue.has_next():
        total = queue.total_tasks
        clear_pending_task_queue(project_root, output_dir=session_output_dir)
        update_bridge_session_task_state(
            project_root,
            clear_task_state=True,
            session_dir=session_dir,
        )
        print(f"\n🎉 分割タスク全 {total} 件が完了しました！", flush=True)
        run_auto_version_on_completion(
            project_root,
            output_dir=session_output_dir,
            commit_summary=f"全タスク完了 ({total}件)",
        )
        return True

    if isinstance(task_handoff_xml, str) and task_handoff_xml.strip():
        extracted_xml = extract_task_handoff_xml(task_handoff_xml)
        if extracted_xml:
            queue.handoff_contexts[queue.current_index] = extracted_xml

    next_index_0 = queue.current_index + 1
    try:
        combined_text, target_summary, _, _ = prepare_task_combined_text(
            project_root,
            session_output_dir,
            queue,
            next_index_0,
        )
    except Exception as exc:
        print(f"\n⚠️ 次タスク ({next_index_0 + 1}/{queue.total_tasks}) の準備に失敗しました: {exc}", file=sys.stderr, flush=True)
        return False

    if clipboard_writer is not None:
        try:
            clipboard_writer(combined_text)
        except Exception as exc:
            print(f"\n⚠️ 次タスク ({next_index_0 + 1}/{queue.total_tasks}) のクリップボードコピーに失敗しました: {exc}", file=sys.stderr, flush=True)
            return False

    prev_index_0 = queue.current_index
    prev_status = queue.status
    prev_stop_reason = queue.stop_reason
    prev_updated_at = queue.updated_at
    prev_outcomes = dict(queue.task_outcomes)
    if queue.task_outcomes.get(prev_index_0) not in COMPLETED_TASK_OUTCOMES:
        queue.task_outcomes[prev_index_0] = TASK_OUTCOME_COMPLETED
    queue.current_index = next_index_0
    queue.status = QUEUE_STATUS_ACTIVE
    queue.stop_reason = ""
    queue.updated_at = time.time()
    saved = save_pending_task_queue(project_root, queue, output_dir=session_output_dir)
    if saved is None:
        queue.current_index = prev_index_0
        queue.status = prev_status
        queue.stop_reason = prev_stop_reason
        queue.updated_at = prev_updated_at
        queue.task_outcomes = prev_outcomes
        print(f"\n⚠️ 次タスク ({next_index_0 + 1}/{queue.total_tasks}) のキュー状態保存に失敗しました。", file=sys.stderr, flush=True)
        return False
    sync_checkpoint_from_queue(
        project_root,
        queue,
        phase=TaskCheckpointPhase.GENERATING.value,
        status=TaskCheckpointStatus.RUNNING.value,
        output_dir=session_output_dir,
    )
    update_bridge_session_task_state(
        project_root,
        queue_id=queue.queue_id,
        current_index=queue.current_index,
        total_tasks=queue.total_tasks,
        split_count=queue.split_count,
        session_dir=session_dir,
    )

    if clipboard_writer is not None:
        task_num = next_index_0 + 1
        print(
            f"\n📋 次のタスク ({task_num}/{queue.total_tasks}: {target_summary}) の"
            "スコープ限定バンドルとプロンプトをクリップボードにコピーしました。",
            flush=True,
        )
    return True

def insert_discovery_subtasks(
    queue: DiscoveryTaskQueue,
    subtasks: Sequence[DiscoveryTask],
    *,
    project_root: Optional[Path] = None,
    output_dir: Optional[Path] = None,
    session_dir: Optional[Path] = None,
    max_split_depth: int = DEFAULT_MAX_SPLIT_DEPTH,
    max_dynamic_splits: int = DEFAULT_MAX_DYNAMIC_SPLITS,
    max_total_tasks: int = DEFAULT_MAX_QUEUE_TASKS,
    persist: Optional[bool] = None,
) -> DynamicSplitResult:
    """キュー現在位置直後へ動的サブタスク群を挿入し、必要に応じ永続化とセッション状態を整合更新する。"""
    should_persist = persist if persist is not None else (project_root is not None)
    resolved_root = project_root if project_root is not None else (
        Path(queue.project_root) if queue.project_root.strip() else None
    )
    if should_persist and resolved_root is None:
        return DynamicSplitResult(
            accepted=False,
            total_tasks=queue.total_tasks,
            current_index=queue.current_index,
            split_count=queue.split_count,
            reason="missing_project_root",
        )
    prev_tasks = list(queue.tasks)
    prev_outcomes = dict(queue.task_outcomes)
    prev_contexts = dict(queue.handoff_contexts)
    prev_summaries = dict(queue.completed_summaries)
    prev_split_count = queue.split_count
    prev_updated_at = queue.updated_at

    result = queue.insert_subtasks_after_current(
        subtasks,
        max_split_depth=max_split_depth,
        max_dynamic_splits=max_dynamic_splits,
        max_total_tasks=max_total_tasks,
    )
    if not result.accepted:
        return result
    if should_persist and resolved_root is not None:
        saved_path = save_pending_task_queue(resolved_root, queue, output_dir=output_dir)
        if saved_path is None:
            queue.tasks = prev_tasks
            queue.task_outcomes = prev_outcomes
            queue.handoff_contexts = prev_contexts
            queue.completed_summaries = prev_summaries
            queue.split_count = prev_split_count
            queue.updated_at = prev_updated_at
            return DynamicSplitResult(
                accepted=False,
                total_tasks=queue.total_tasks,
                current_index=queue.current_index,
                split_depth=result.split_depth,
                split_count=queue.split_count,
                reason="persist_failed",
            )
        sync_checkpoint_from_queue(
            resolved_root,
            queue,
            output_dir=output_dir,
        )
        update_bridge_session_task_state(
            resolved_root,
            queue_id=queue.queue_id,
            current_index=queue.current_index,
            total_tasks=queue.total_tasks,
            split_count=queue.split_count,
            session_dir=session_dir,
        )
    return result

def mark_task_queue_stopped(
    project_root: Path,
    queue: DiscoveryTaskQueue,
    *,
    reason: str = "",
    task_outcome: Optional[str] = TASK_OUTCOME_STOPPED,
    output_dir: Optional[Path] = None,
    session_dir: Optional[Path] = None,
    persist: bool = True,
) -> bool:
    """タスクキューを停止状態へ遷移させ、必要に応じて永続化・セッション同期する。"""
    prev_status = queue.status
    prev_stop_reason = queue.stop_reason
    prev_outcomes = dict(queue.task_outcomes)
    prev_updated_at = queue.updated_at
    queue.mark_stopped(reason=reason, task_outcome=task_outcome)
    if persist:
        resolved_root = project_root.resolve()
        if save_pending_task_queue(resolved_root, queue, output_dir=output_dir) is None:
            queue.status = prev_status
            queue.stop_reason = prev_stop_reason
            queue.task_outcomes = prev_outcomes
            queue.updated_at = prev_updated_at
            return False
        sync_checkpoint_from_queue(
            resolved_root,
            queue,
            phase=TaskCheckpointPhase.PAUSED.value,
            status=TaskCheckpointStatus.INTERRUPTED.value,
            stop_reason=reason,
            output_dir=output_dir,
        )
        update_bridge_session_task_state(
            resolved_root,
            queue_id=queue.queue_id,
            current_index=queue.current_index,
            total_tasks=queue.total_tasks,
            split_count=queue.split_count,
            session_dir=session_dir,
        )
    return True

def mark_current_task_completed(
    project_root: Path,
    queue: DiscoveryTaskQueue,
    *,
    outcome: str = TASK_OUTCOME_COMPLETED,
    handoff_xml: Optional[str] = None,
    resolution: str = "",
    changed_files: Sequence[str] = (),
    output_dir: Optional[Path] = None,
    session_dir: Optional[Path] = None,
    persist: bool = True,
) -> bool:
    """現在タスクを完了状態として記録し、必要に応じて永続化・セッション同期する。"""
    prev_status = queue.status
    prev_stop_reason = queue.stop_reason
    prev_outcomes = dict(queue.task_outcomes)
    prev_contexts = dict(queue.handoff_contexts)
    prev_summaries = dict(queue.completed_summaries)
    prev_updated_at = queue.updated_at
    extracted_xml = (
        extract_task_handoff_xml(handoff_xml)
        if outcome != TASK_OUTCOME_SKIPPED and isinstance(handoff_xml, str) and handoff_xml.strip()
        else None
    )
    if not queue.mark_current_completed(
        outcome=outcome,
        handoff_xml=extracted_xml,
        resolution=resolution,
        changed_files=changed_files,
    ):
        return False
    if persist:
        resolved_root = project_root.resolve()
        if save_pending_task_queue(resolved_root, queue, output_dir=output_dir) is None:
            queue.status = prev_status
            queue.stop_reason = prev_stop_reason
            queue.task_outcomes = prev_outcomes
            queue.handoff_contexts = prev_contexts
            queue.completed_summaries = prev_summaries
            queue.updated_at = prev_updated_at
            return False
        sync_checkpoint_from_queue(
            resolved_root,
            queue,
            output_dir=output_dir,
        )
        update_bridge_session_task_state(
            resolved_root,
            queue_id=queue.queue_id,
            current_index=queue.current_index,
            total_tasks=queue.total_tasks,
            split_count=queue.split_count,
            session_dir=session_dir,
        )
    return True

def prepare_resume_task_queue(
    project_root: Path,
    *,
    queue: Optional[DiscoveryTaskQueue] = None,
    output_dir: Optional[Path] = None,
    session_dir: Optional[Path] = None,
    allow_reorganize: Optional[bool] = None,
    persist: Optional[bool] = None,
    clear_when_done: bool = True,
) -> TaskResumePreparation:
    """停止または現在タスク完了後のキューから未完了タスクを特定し、継続再開の準備を行う。"""
    resolved_root = project_root.resolve()
    target_queue = queue if queue is not None else load_pending_task_queue(resolved_root, output_dir=output_dir)
    if target_queue is None:
        return TaskResumePreparation(ok=False, error="no_pending_queue")

    should_persist = persist if persist is not None else True
    prev_index = target_queue.current_index
    prev_status = target_queue.status
    prev_stop_reason = target_queue.stop_reason
    prev_outcomes = dict(target_queue.task_outcomes)
    prev_updated_at = target_queue.updated_at

    def _rollback() -> None:
        target_queue.current_index = prev_index
        target_queue.status = prev_status
        target_queue.stop_reason = prev_stop_reason
        target_queue.task_outcomes = prev_outcomes
        target_queue.updated_at = prev_updated_at

    target_idx = target_queue.prepare_for_resume()
    if target_idx is None:
        if should_persist:
            if clear_when_done:
                clear_pending_task_queue(resolved_root, output_dir=output_dir)
                update_bridge_session_task_state(
                    resolved_root,
                    clear_task_state=True,
                    session_dir=session_dir,
                )
            else:
                if save_pending_task_queue(resolved_root, target_queue, output_dir=output_dir) is None:
                    _rollback()
                    return TaskResumePreparation(ok=False, queue=target_queue, error="persist_failed")
                sync_checkpoint_from_queue(
                    resolved_root,
                    target_queue,
                    phase=TaskCheckpointPhase.COMPLETED.value,
                    status=TaskCheckpointStatus.COMPLETED.value,
                    output_dir=output_dir,
                )
                update_bridge_session_task_state(
                    resolved_root,
                    queue_id=target_queue.queue_id,
                    current_index=target_queue.current_index,
                    total_tasks=target_queue.total_tasks,
                    split_count=target_queue.split_count,
                    session_dir=session_dir,
                )
        return TaskResumePreparation(
            ok=True,
            queue=target_queue,
            total_tasks=target_queue.total_tasks,
            all_completed=True,
            completion_summary=target_queue.get_completion_summary(),
        )

    try:
        combined_text, target_summary, primary_cnt, dep_cnt = prepare_task_combined_text(
            resolved_root,
            output_dir,
            target_queue,
            target_idx,
            allow_reorganize=allow_reorganize,
        )
    except Exception as exc:
        _rollback()
        return TaskResumePreparation(ok=False, queue=target_queue, error=f"prepare_failed: {exc}")

    if should_persist:
        if save_pending_task_queue(resolved_root, target_queue, output_dir=output_dir) is None:
            _rollback()
            return TaskResumePreparation(ok=False, queue=target_queue, error="persist_failed")
        sync_checkpoint_from_queue(
            resolved_root,
            target_queue,
            phase=TaskCheckpointPhase.GENERATING.value,
            status=TaskCheckpointStatus.RUNNING.value,
            output_dir=output_dir,
        )
        update_bridge_session_task_state(
            resolved_root,
            queue_id=target_queue.queue_id,
            current_index=target_queue.current_index,
            total_tasks=target_queue.total_tasks,
            split_count=target_queue.split_count,
            session_dir=session_dir,
        )

    return TaskResumePreparation(
        ok=True,
        queue=target_queue,
        task_index=target_idx,
        task_number=target_idx + 1,
        total_tasks=target_queue.total_tasks,
        combined_text=combined_text,
        target_summary=target_summary,
        primary_file_count=primary_cnt,
        dependency_file_count=dep_cnt,
        all_completed=False,
        resumed_same_task=(target_idx == prev_index),
        advanced_to_next=(target_idx > prev_index),
    )
