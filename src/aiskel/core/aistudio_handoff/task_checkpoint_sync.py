"""Module: @role: タスクキュー進行・リクエストファイル取得・完了処理とTaskCheckpointストアの連動同期を担当する。"""

from __future__ import annotations

import re
import subprocess
import time
from pathlib import Path
from typing import List, Optional, Sequence

_COMMIT_TAG_RE = re.compile(r"<commit>\s*(.*?)\s*</commit>", re.DOTALL | re.IGNORECASE)

from .task_checkpoint import (
    CheckpointTaskItem,
    TaskCheckpoint,
    TaskCheckpointPhase,
    TaskCheckpointStatus,
    clear_all_task_checkpoints,
    delete_task_checkpoint,
    list_task_checkpoints,
    load_task_checkpoint,
    save_task_checkpoint,
    update_task_checkpoint,
)
from .task_queue_model import (
    QUEUE_STATUS_COMPLETED,
    QUEUE_STATUS_STOPPED,
    DiscoveryTaskQueue,
)
from .types import DiscoveryTask, HandoffKind

def resolve_current_git_head(project_root: Path) -> str:
    """ロールバック基準点となる現在のGit HEADコミットハッシュを安全に取得する。"""
    try:
        completed = subprocess.run(
            ["git", "rev-parse", "HEAD"],
            cwd=str(project_root.resolve()),
            capture_output=True,
            text=True,
            timeout=5.0,
            check=False,
        )
        if completed.returncode == 0:
            return completed.stdout.strip()
    except (OSError, subprocess.SubprocessError):
        pass
    return ""

def _build_checkpoint_items_from_queue(
    queue: DiscoveryTaskQueue,
    existing: Optional[TaskCheckpoint] = None,
) -> List[CheckpointTaskItem]:
    existing_by_idx = {item.index: item for item in existing.tasks} if existing is not None else {}
    items: List[CheckpointTaskItem] = []
    for idx, task in enumerate(queue.tasks):
        prev = existing_by_idx.get(idx)
        item = CheckpointTaskItem.from_discovery_task(idx, task)
        item.outcome = str(queue.task_outcomes.get(idx, "") or "")
        item.handoff_context = str(queue.handoff_contexts.get(idx, "") or "")
        if prev is not None and prev.task_text == item.task_text:
            item.requested_files = list(prev.requested_files)
            item.generated_code = prev.generated_code
            item.commit_hash = prev.commit_hash
            item.commit_message = prev.commit_message
            item.verify_count = prev.verify_count
        items.append(item)
    return items

def _dedupe_files(files: Sequence[str]) -> List[str]:
    result: List[str] = []
    seen = set()
    for raw in files:
        text = str(raw or "").strip()
        if text and text not in seen:
            seen.add(text)
            result.append(text)
    return result

def create_checkpoint_from_queue(
    project_root: Path,
    queue: DiscoveryTaskQueue,
    *,
    source_site: str = "",
    handoff_kind: str = HandoffKind.DISCOVERY.value,
    phase: str = TaskCheckpointPhase.GENERATING.value,
    status: str = TaskCheckpointStatus.RUNNING.value,
    stop_reason: str = "",
    requested_files: Sequence[str] = (),
    base_commit_hash: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """分割タスクキューの開始時にベースコミット付きの初期チェックポイントを作成・保存する。"""
    resolved_root = project_root.resolve()
    resolved_base = (
        base_commit_hash.strip()
        if isinstance(base_commit_hash, str) and base_commit_hash.strip()
        else resolve_current_git_head(resolved_root)
    )
    items = _build_checkpoint_items_from_queue(queue)
    deduped_files = _dedupe_files(requested_files)
    if deduped_files and 0 <= queue.current_index < len(items):
        items[queue.current_index].requested_files = list(deduped_files)
    now = time.time()
    checkpoint = TaskCheckpoint(
        checkpoint_id=queue.queue_id,
        project_root=str(resolved_root),
        original_request=queue.original_request,
        new_chat_url=queue.new_chat_url,
        source_site=source_site,
        allow_reorganize=queue.allow_reorganize,
        tasks=items,
        current_index=queue.current_index,
        phase=phase,
        status=status,
        base_commit_hash=resolved_base,
        requested_files=deduped_files,
        handoff_kind=handoff_kind,
        stop_reason=stop_reason,
        created_at=queue.created_at or now,
        updated_at=now,
    )
    try:
        save_task_checkpoint(resolved_root, checkpoint, output_dir=output_dir)
        return checkpoint
    except OSError:
        return None

def create_single_task_checkpoint(
    project_root: Path,
    *,
    checkpoint_id: str,
    original_request: str,
    task: DiscoveryTask,
    new_chat_url: str = "",
    source_site: str = "",
    allow_reorganize: Optional[bool] = None,
    requested_files: Sequence[str] = (),
    base_commit_hash: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """単一タスクのディスカバリー開始時にチェックポイントを作成・保存する。"""
    resolved_root = project_root.resolve()
    resolved_base = (
        base_commit_hash.strip()
        if isinstance(base_commit_hash, str) and base_commit_hash.strip()
        else resolve_current_git_head(resolved_root)
    )
    deduped_files = _dedupe_files(requested_files)
    item = CheckpointTaskItem.from_discovery_task(0, task)
    item.requested_files = list(deduped_files)
    now = time.time()
    checkpoint = TaskCheckpoint(
        checkpoint_id=checkpoint_id,
        project_root=str(resolved_root),
        original_request=original_request,
        new_chat_url=new_chat_url,
        source_site=source_site,
        allow_reorganize=allow_reorganize,
        tasks=[item],
        current_index=0,
        phase=TaskCheckpointPhase.GENERATING.value,
        status=TaskCheckpointStatus.RUNNING.value,
        base_commit_hash=resolved_base,
        requested_files=deduped_files,
        handoff_kind=HandoffKind.DISCOVERY.value,
        created_at=now,
        updated_at=now,
    )
    try:
        save_task_checkpoint(resolved_root, checkpoint, output_dir=output_dir)
        return checkpoint
    except OSError:
        return None

def sync_checkpoint_from_queue(
    project_root: Path,
    queue: DiscoveryTaskQueue,
    *,
    phase: Optional[str] = None,
    status: Optional[str] = None,
    requested_files: Optional[Sequence[str]] = None,
    append_requested_files: Optional[Sequence[str]] = None,
    stop_reason: Optional[str] = None,
    source_site: str = "",
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """既存チェックポイントをタスクキューの最新状態と同期する（未作成時は新規作成）。"""
    resolved_root = project_root.resolve()
    resolved_status = status
    if resolved_status is None:
        if queue.status == QUEUE_STATUS_STOPPED:
            resolved_status = TaskCheckpointStatus.INTERRUPTED.value
        elif queue.status == QUEUE_STATUS_COMPLETED:
            resolved_status = TaskCheckpointStatus.COMPLETED.value
        else:
            resolved_status = TaskCheckpointStatus.RUNNING.value
    resolved_stop_reason = stop_reason if stop_reason is not None else queue.stop_reason
    existing = load_task_checkpoint(resolved_root, queue.queue_id, output_dir=output_dir)
    if existing is None:
        return create_checkpoint_from_queue(
            resolved_root,
            queue,
            source_site=source_site,
            phase=phase or TaskCheckpointPhase.GENERATING.value,
            status=resolved_status,
            stop_reason=resolved_stop_reason,
            requested_files=requested_files or append_requested_files or (),
            output_dir=output_dir,
        )
    updated_items = _build_checkpoint_items_from_queue(queue, existing=existing)
    try:
        return update_task_checkpoint(
            resolved_root,
            queue.queue_id,
            phase=phase,
            status=resolved_status,
            current_index=queue.current_index,
            requested_files=requested_files,
            append_requested_files=append_requested_files,
            stop_reason=resolved_stop_reason,
            tasks=updated_items,
            output_dir=output_dir,
        )
    except OSError:
        return None

def _resolve_active_checkpoint_id(
    project_root: Path,
    checkpoint_id: Optional[str] = None,
    *,
    output_dir: Optional[Path] = None,
) -> str:
    target_id = (checkpoint_id or "").strip()
    if target_id:
        return target_id
    for cp in list_task_checkpoints(project_root, output_dir=output_dir):
        if cp.status != TaskCheckpointStatus.COMPLETED.value:
            return cp.checkpoint_id
    return ""

def extract_commit_message_from_patch(patch_text: str) -> str:
    """パッチテキスト内の末尾<commit>タグからコミットメッセージを抽出する。"""
    if not patch_text:
        return ""
    # 差分本文中の<commit>例示を誤抽出しないよう末尾の非空タグを採用する
    matched_msg = ""
    for match in _COMMIT_TAG_RE.finditer(patch_text):
        candidate = match.group(1).strip()
        if candidate:
            matched_msg = candidate
    return matched_msg

def record_checkpoint_requested_files(
    project_root: Path,
    files: Sequence[str],
    *,
    checkpoint_id: Optional[str] = None,
    phase: Optional[str] = TaskCheckpointPhase.REQUESTING_FILES.value,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """aiskel c等でリクエストされたファイル一覧をアクティブなチェックポイントへ追記する。"""
    deduped = _dedupe_files(files)
    if not deduped:
        return None
    resolved_root = project_root.resolve()
    target_id = _resolve_active_checkpoint_id(resolved_root, checkpoint_id, output_dir=output_dir)
    if not target_id:
        return None
    try:
        return update_task_checkpoint(
            resolved_root,
            target_id,
            phase=phase,
            append_requested_files=deduped,
            output_dir=output_dir,
        )
    except OSError:
        return None

def record_checkpoint_generated_code(
    project_root: Path,
    generated_code: str,
    *,
    checkpoint_id: Optional[str] = None,
    phase: Optional[str] = TaskCheckpointPhase.APPLYING.value,
    commit_message: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """AIが生成したパッチコードとコミットメッセージをチェックポイントへ記録する。"""
    resolved_root = project_root.resolve()
    target_id = _resolve_active_checkpoint_id(resolved_root, checkpoint_id, output_dir=output_dir)
    if not target_id:
        return None
    resolved_commit_msg = (
        commit_message.strip()
        if isinstance(commit_message, str)
        else extract_commit_message_from_patch(generated_code)
    )
    try:
        return update_task_checkpoint(
            resolved_root,
            target_id,
            phase=phase,
            status=TaskCheckpointStatus.RUNNING.value,
            generated_code=generated_code,
            commit_message=resolved_commit_msg or None,
            output_dir=output_dir,
        )
    except OSError:
        return None

def record_checkpoint_applied_result(
    project_root: Path,
    *,
    generated_code: str = "",
    commit_hash: Optional[str] = None,
    commit_message: Optional[str] = None,
    checkpoint_id: Optional[str] = None,
    phase: Optional[str] = TaskCheckpointPhase.APPLYING.value,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """パッチ適用完了時の生成コード・コミットハッシュ・コミットメッセージを記録する。"""
    resolved_root = project_root.resolve()
    target_id = _resolve_active_checkpoint_id(resolved_root, checkpoint_id, output_dir=output_dir)
    if not target_id:
        return None
    resolved_hash = (
        commit_hash.strip()
        if isinstance(commit_hash, str) and commit_hash.strip()
        else resolve_current_git_head(resolved_root)
    )
    resolved_msg = (
        commit_message.strip()
        if isinstance(commit_message, str)
        else extract_commit_message_from_patch(generated_code)
    )
    try:
        return update_task_checkpoint(
            resolved_root,
            target_id,
            phase=phase,
            generated_code=generated_code or None,
            commit_hash=resolved_hash or None,
            commit_message=resolved_msg or None,
            output_dir=output_dir,
        )
    except OSError:
        return None

def record_checkpoint_verification(
    project_root: Path,
    *,
    checkpoint_id: Optional[str] = None,
    generated_code: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """AI検証フェーズへの遷移と検証回数(verify_count)のインクリメントを記録する。"""
    resolved_root = project_root.resolve()
    target_id = _resolve_active_checkpoint_id(resolved_root, checkpoint_id, output_dir=output_dir)
    if not target_id:
        return None
    commit_msg = extract_commit_message_from_patch(generated_code) if generated_code else None
    try:
        return update_task_checkpoint(
            resolved_root,
            target_id,
            phase=TaskCheckpointPhase.VERIFYING.value,
            status=TaskCheckpointStatus.RUNNING.value,
            generated_code=generated_code,
            commit_message=commit_msg or None,
            increment_verify_count=True,
            output_dir=output_dir,
        )
    except OSError:
        return None

def mark_checkpoint_interrupted(
    project_root: Path,
    *,
    stop_reason: str = "",
    checkpoint_id: Optional[str] = None,
    phase: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """適用失敗や引き継ぎエラー等で中断した際にチェックポイントを中断状態へ更新する。"""
    resolved_root = project_root.resolve()
    target_id = _resolve_active_checkpoint_id(resolved_root, checkpoint_id, output_dir=output_dir)
    if not target_id:
        return None
    try:
        return update_task_checkpoint(
            resolved_root,
            target_id,
            phase=phase,
            status=TaskCheckpointStatus.INTERRUPTED.value,
            stop_reason=stop_reason,
            output_dir=output_dir,
        )
    except OSError:
        return None

def delete_checkpoint_for_queue(
    project_root: Path,
    *,
    checkpoint_id: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> bool:
    """タスク完了またはキュー解放時にチェックポイント一時ファイルを削除する。"""
    resolved_root = project_root.resolve()
    target_id = (checkpoint_id or "").strip()
    if target_id:
        return delete_task_checkpoint(resolved_root, target_id, output_dir=output_dir)
    return clear_all_task_checkpoints(resolved_root, output_dir=output_dir) > 0
