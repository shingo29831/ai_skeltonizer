"""Module: @role: ai_meta配下の未完了タスク一時ファイルのデータモデル・原子的永続化・削除・中断検知を担当する。"""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import Enum
import json
import os
from pathlib import Path
import re
import tempfile
import time
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ...meta_config import resolve_pending_task_file, resolve_pending_tasks_dir
from .types import DiscoveryTask

CHECKPOINT_SCHEMA_VERSION = 1
_SAFE_ID_PATTERN = re.compile(r"[^A-Za-z0-9_.-]+")

class TaskCheckpointPhase(str, Enum):
    """未完了タスクの実行フェーズを定義する。"""

    QUEUED = "queued"
    GENERATING = "generating"
    REQUESTING_FILES = "requesting_files"
    APPLYING = "applying"
    VERIFYING = "verifying"
    PAUSED = "paused"
    COMPLETED = "completed"

class TaskCheckpointStatus(str, Enum):
    """未完了タスクチェックポイントの全体状態を定義する。"""

    RUNNING = "running"
    INTERRUPTED = "interrupted"
    COMPLETED = "completed"

def _as_str(value: object) -> str:
    if value is None:
        return ""
    return str(value)

def _normalize_phase(raw_phase: object) -> str:
    if isinstance(raw_phase, TaskCheckpointPhase):
        return raw_phase.value
    text = _as_str(raw_phase).strip().lower()
    valid = {item.value for item in TaskCheckpointPhase}
    return text if text in valid else TaskCheckpointPhase.GENERATING.value

def _normalize_status(raw_status: object) -> str:
    if isinstance(raw_status, TaskCheckpointStatus):
        return raw_status.value
    text = _as_str(raw_status).strip().lower()
    valid = {item.value for item in TaskCheckpointStatus}
    return text if text in valid else TaskCheckpointStatus.RUNNING.value

def _dedupe_str_list(items: Sequence[object]) -> List[str]:
    result: List[str] = []
    seen = set()
    for raw in items:
        text = _as_str(raw).strip()
        if text and text not in seen:
            seen.add(text)
            result.append(text)
    return result

@dataclass
class CheckpointTaskItem:
    """チェックポイント内に保存する個別タスクの要件・生成コード・コミット・検証回数を保持する。"""

    index: int
    task_text: str
    dirs: Tuple[str, ...] = ()
    split_depth: int = 0
    outcome: str = ""
    handoff_context: str = ""
    requested_files: List[str] = field(default_factory=list)
    generated_code: str = ""
    commit_hash: str = ""
    commit_message: str = ""
    verify_count: int = 0

    @classmethod
    def from_discovery_task(cls, index: int, task: DiscoveryTask) -> "CheckpointTaskItem":
        return cls(
            index=index,
            task_text=task.task_text,
            dirs=tuple(task.dirs),
            split_depth=int(task.split_depth),
        )

    def to_discovery_task(self) -> DiscoveryTask:
        return DiscoveryTask(
            task_text=self.task_text,
            dirs=tuple(self.dirs),
            split_depth=int(self.split_depth),
        )

    def to_dict(self) -> Dict[str, Any]:
        return {
            "index": int(self.index),
            "task_text": self.task_text,
            "dirs": list(self.dirs),
            "split_depth": int(self.split_depth),
            "outcome": self.outcome,
            "handoff_context": self.handoff_context,
            "requested_files": list(self.requested_files),
            "generated_code": self.generated_code,
            "commit_hash": self.commit_hash,
            "commit_message": self.commit_message,
            "verify_count": max(0, int(self.verify_count)),
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any], default_index: int = 0) -> "CheckpointTaskItem":
        raw_dirs = data.get("dirs")
        dirs = (
            tuple(_as_str(d).strip() for d in raw_dirs if _as_str(d).strip())
            if isinstance(raw_dirs, list)
            else ()
        )
        raw_req = data.get("requested_files")
        requested_files = _dedupe_str_list(raw_req) if isinstance(raw_req, list) else []
        try:
            index = int(data.get("index", default_index))
        except (TypeError, ValueError):
            index = default_index
        try:
            split_depth = int(data.get("split_depth", 0))
        except (TypeError, ValueError):
            split_depth = 0
        try:
            verify_count = max(0, int(data.get("verify_count", 0)))
        except (TypeError, ValueError):
            verify_count = 0
        return cls(
            index=index,
            task_text=_as_str(data.get("task_text")),
            dirs=dirs,
            split_depth=split_depth,
            outcome=_as_str(data.get("outcome")),
            handoff_context=_as_str(data.get("handoff_context")),
            requested_files=requested_files,
            generated_code=_as_str(data.get("generated_code")),
            commit_hash=_as_str(data.get("commit_hash")),
            commit_message=_as_str(data.get("commit_message")),
            verify_count=verify_count,
        )

@dataclass
class TaskCheckpoint:
    """ai_meta一時ファイルに永続化する未完了タスク群の全体状態を保持する。"""

    checkpoint_id: str
    project_root: str
    original_request: str = ""
    new_chat_url: str = ""
    source_site: str = ""
    allow_reorganize: Optional[bool] = None
    tasks: List[CheckpointTaskItem] = field(default_factory=list)
    current_index: int = 0
    phase: str = TaskCheckpointPhase.GENERATING.value
    status: str = TaskCheckpointStatus.RUNNING.value
    base_commit_hash: str = ""
    commit_hashes: Dict[int, str] = field(default_factory=dict)
    requested_files: List[str] = field(default_factory=list)
    generated_code: str = ""
    commit_message: str = ""
    verify_count: int = 0
    handoff_kind: str = ""
    stop_reason: str = ""
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    schema_version: int = CHECKPOINT_SCHEMA_VERSION

    @property
    def total_tasks(self) -> int:
        return len(self.tasks)

    @property
    def current_task_number(self) -> int:
        if not self.tasks:
            return 0
        return min(max(0, self.current_index), len(self.tasks) - 1) + 1

    def current_item(self) -> Optional[CheckpointTaskItem]:
        if 0 <= self.current_index < len(self.tasks):
            return self.tasks[self.current_index]
        return None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "schema_version": int(self.schema_version),
            "checkpoint_id": self.checkpoint_id,
            "project_root": self.project_root,
            "original_request": self.original_request,
            "new_chat_url": self.new_chat_url,
            "source_site": self.source_site,
            "allow_reorganize": self.allow_reorganize,
            "tasks": [item.to_dict() for item in self.tasks],
            "current_index": int(self.current_index),
            "phase": _normalize_phase(self.phase),
            "status": _normalize_status(self.status),
            "base_commit_hash": self.base_commit_hash,
            "commit_hashes": {
                str(k): _as_str(v).strip()
                for k, v in self.commit_hashes.items()
                if _as_str(v).strip()
            },
            "requested_files": list(self.requested_files),
            "generated_code": self.generated_code,
            "commit_message": self.commit_message,
            "verify_count": max(0, int(self.verify_count)),
            "handoff_kind": self.handoff_kind,
            "stop_reason": self.stop_reason,
            "created_at": float(self.created_at),
            "updated_at": float(self.updated_at),
        }

    def to_summary_dict(self) -> Dict[str, Any]:
        """拡張機能通知やAPIレスポンス向けの軽量サマリー辞書を返す。"""
        current = self.current_item()
        current_title = ""
        if current is not None:
            stripped = current.task_text.strip()
            first_line = stripped.splitlines()[0] if stripped else ""
            current_title = first_line[:120]
        return {
            "checkpoint_id": self.checkpoint_id,
            "project_root": self.project_root,
            "current_index": int(self.current_index),
            "current_task_number": self.current_task_number,
            "total_tasks": self.total_tasks,
            "current_task_title": current_title,
            "phase": _normalize_phase(self.phase),
            "status": _normalize_status(self.status),
            "verify_count": max(0, int(self.verify_count)),
            "has_generated_code": bool(self.generated_code.strip()),
            "base_commit_hash": self.base_commit_hash,
            "requested_files_count": len(self.requested_files),
            "updated_at": float(self.updated_at),
        }

    @classmethod
    def from_dict(cls, data: Dict[str, Any]) -> Optional["TaskCheckpoint"]:
        if not isinstance(data, dict):
            return None
        checkpoint_id = _as_str(data.get("checkpoint_id")).strip()
        project_root = _as_str(data.get("project_root")).strip()
        if not checkpoint_id:
            return None
        raw_tasks = data.get("tasks")
        tasks: List[CheckpointTaskItem] = []
        if isinstance(raw_tasks, list):
            for idx, item in enumerate(raw_tasks):
                if isinstance(item, dict):
                    tasks.append(CheckpointTaskItem.from_dict(item, default_index=idx))
        raw_commits = data.get("commit_hashes")
        commit_hashes: Dict[int, str] = {}
        if isinstance(raw_commits, dict):
            for k, v in raw_commits.items():
                cleaned_v = _as_str(v).strip()
                if not cleaned_v:
                    continue
                try:
                    commit_hashes[int(k)] = cleaned_v
                except (TypeError, ValueError):
                    continue
        raw_req = data.get("requested_files")
        requested_files = _dedupe_str_list(raw_req) if isinstance(raw_req, list) else []
        allow_reorg_raw = data.get("allow_reorganize")
        allow_reorganize = allow_reorg_raw if isinstance(allow_reorg_raw, bool) else None
        try:
            current_index = max(0, int(data.get("current_index", 0)))
        except (TypeError, ValueError):
            current_index = 0
        try:
            verify_count = max(0, int(data.get("verify_count", 0)))
        except (TypeError, ValueError):
            verify_count = 0
        now = time.time()
        try:
            created_at = float(data.get("created_at", now))
        except (TypeError, ValueError):
            created_at = now
        try:
            updated_at = float(data.get("updated_at", created_at))
        except (TypeError, ValueError):
            updated_at = created_at
        try:
            schema_version = int(data.get("schema_version", CHECKPOINT_SCHEMA_VERSION))
        except (TypeError, ValueError):
            schema_version = CHECKPOINT_SCHEMA_VERSION
        return cls(
            checkpoint_id=checkpoint_id,
            project_root=project_root,
            original_request=_as_str(data.get("original_request")),
            new_chat_url=_as_str(data.get("new_chat_url")),
            source_site=_as_str(data.get("source_site")),
            allow_reorganize=allow_reorganize,
            tasks=tasks,
            current_index=current_index,
            phase=_normalize_phase(data.get("phase")),
            status=_normalize_status(data.get("status")),
            base_commit_hash=_as_str(data.get("base_commit_hash")).strip(),
            commit_hashes=commit_hashes,
            requested_files=requested_files,
            generated_code=_as_str(data.get("generated_code")),
            commit_message=_as_str(data.get("commit_message")),
            verify_count=verify_count,
            handoff_kind=_as_str(data.get("handoff_kind")),
            stop_reason=_as_str(data.get("stop_reason")),
            created_at=created_at,
            updated_at=updated_at,
            schema_version=schema_version,
        )

def _sanitize_checkpoint_id(checkpoint_id: str) -> str:
    cleaned = _SAFE_ID_PATTERN.sub("_", _as_str(checkpoint_id).strip()).strip("._")
    return cleaned or "active_task"

def get_checkpoint_file_path(
    project_root: Path,
    checkpoint_id: str,
    output_dir: Optional[Path] = None,
) -> Path:
    """チェックポイントIDに対応する一時JSONファイルパスを返す。"""
    safe_id = _sanitize_checkpoint_id(checkpoint_id)
    filename = safe_id if safe_id.endswith(".json") else f"{safe_id}.json"
    return resolve_pending_task_file(project_root, output_dir=output_dir, filename=filename)

def save_task_checkpoint(
    project_root: Path,
    checkpoint: TaskCheckpoint,
    output_dir: Optional[Path] = None,
) -> Path:
    """チェックポイントを原子的書き込みでai_meta配下の一時ファイルへ保存する。"""
    target_path = get_checkpoint_file_path(project_root, checkpoint.checkpoint_id, output_dir=output_dir)
    target_path.parent.mkdir(parents=True, exist_ok=True)
    checkpoint.updated_at = time.time()
    payload = json.dumps(checkpoint.to_dict(), ensure_ascii=False, indent=2)

    # 途中中断によるJSON破損を防ぐため同一ディレクトリの一時ファイル経由で原子置換する
    fd, tmp_name = tempfile.mkstemp(prefix=".chk_", suffix=".tmp", dir=str(target_path.parent))
    tmp_path = Path(tmp_name)
    fd_closed = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            fd_closed = True
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target_path)
    except Exception:
        if not fd_closed:
            try:
                os.close(fd)
            except OSError:
                pass
        try:
            tmp_path.unlink(missing_ok=True)
        except OSError:
            pass
        raise
    return target_path

def load_task_checkpoint(
    project_root: Path,
    checkpoint_id: str,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """指定IDのチェックポイントを読み込む。存在しない・破損時はNoneを返す。"""
    target_path = get_checkpoint_file_path(project_root, checkpoint_id, output_dir=output_dir)
    if not target_path.is_file():
        return None
    try:
        data = json.loads(target_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return None
    return TaskCheckpoint.from_dict(data)

def list_task_checkpoints(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> List[TaskCheckpoint]:
    """ai_meta配下の全チェックポイントを更新日時降順で返す。"""
    pending_dir = resolve_pending_tasks_dir(project_root, output_dir=output_dir)
    if not pending_dir.is_dir():
        return []
    checkpoints: List[TaskCheckpoint] = []
    for path in pending_dir.glob("*.json"):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        parsed = TaskCheckpoint.from_dict(data)
        if parsed is not None:
            checkpoints.append(parsed)
    checkpoints.sort(key=lambda item: item.updated_at, reverse=True)
    return checkpoints

def update_task_checkpoint(
    project_root: Path,
    checkpoint_id: str,
    *,
    phase: Optional[str] = None,
    status: Optional[str] = None,
    current_index: Optional[int] = None,
    requested_files: Optional[Sequence[str]] = None,
    append_requested_files: Optional[Sequence[str]] = None,
    generated_code: Optional[str] = None,
    commit_hash: Optional[str] = None,
    commit_message: Optional[str] = None,
    base_commit_hash: Optional[str] = None,
    verify_count: Optional[int] = None,
    increment_verify_count: bool = False,
    stop_reason: Optional[str] = None,
    tasks: Optional[Sequence[CheckpointTaskItem]] = None,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """既存チェックポイントを部分更新し原子的に再保存する。"""
    checkpoint = load_task_checkpoint(project_root, checkpoint_id, output_dir=output_dir)
    if checkpoint is None:
        return None

    if tasks is not None:
        checkpoint.tasks = list(tasks)
    if current_index is not None:
        checkpoint.current_index = max(0, int(current_index))
    if phase is not None:
        checkpoint.phase = _normalize_phase(phase)
    if status is not None:
        checkpoint.status = _normalize_status(status)
    if base_commit_hash is not None and base_commit_hash.strip():
        checkpoint.base_commit_hash = base_commit_hash.strip()
    if stop_reason is not None:
        checkpoint.stop_reason = stop_reason

    current_item = checkpoint.current_item()

    if requested_files is not None:
        normalized_files = _dedupe_str_list(requested_files)
        checkpoint.requested_files = normalized_files
        if current_item is not None:
            current_item.requested_files = list(normalized_files)
    elif append_requested_files is not None:
        merged = _dedupe_str_list([*checkpoint.requested_files, *append_requested_files])
        checkpoint.requested_files = merged
        if current_item is not None:
            current_item.requested_files = _dedupe_str_list(
                [*current_item.requested_files, *append_requested_files]
            )

    if generated_code is not None:
        checkpoint.generated_code = generated_code
        if current_item is not None:
            current_item.generated_code = generated_code

    if commit_message is not None:
        checkpoint.commit_message = commit_message
        if current_item is not None:
            current_item.commit_message = commit_message

    if commit_hash is not None and commit_hash.strip():
        cleaned_hash = commit_hash.strip()
        checkpoint.commit_hashes[checkpoint.current_index] = cleaned_hash
        if current_item is not None:
            current_item.commit_hash = cleaned_hash

    if verify_count is not None:
        checkpoint.verify_count = max(0, int(verify_count))
        if current_item is not None:
            current_item.verify_count = checkpoint.verify_count
    elif increment_verify_count:
        checkpoint.verify_count = max(0, int(checkpoint.verify_count)) + 1
        if current_item is not None:
            current_item.verify_count = checkpoint.verify_count

    save_task_checkpoint(project_root, checkpoint, output_dir=output_dir)
    return checkpoint

def delete_task_checkpoint(
    project_root: Path,
    checkpoint_id: str,
    output_dir: Optional[Path] = None,
) -> bool:
    """タスク終了時または削除要求時にチェックポイント一時ファイルを削除する。"""
    target_path = get_checkpoint_file_path(project_root, checkpoint_id, output_dir=output_dir)
    if not target_path.exists():
        return False
    try:
        target_path.unlink()
        return True
    except OSError:
        return False

def clear_all_task_checkpoints(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> int:
    """ai_meta配下の全チェックポイント一時ファイルを削除し、削除件数を返す。"""
    pending_dir = resolve_pending_tasks_dir(project_root, output_dir=output_dir)
    if not pending_dir.is_dir():
        return 0
    deleted = 0
    for path in pending_dir.glob("*.json"):
        try:
            path.unlink()
            deleted += 1
        except OSError:
            continue
    return deleted

def detect_interrupted_task(
    project_root: Path,
    *,
    has_active_session: bool = False,
    output_dir: Optional[Path] = None,
) -> Optional[TaskCheckpoint]:
    """実行中セッションが無い状態で残存する未完了チェックポイントを中断タスクとして検知・返却する。"""
    if has_active_session:
        return None
    for checkpoint in list_task_checkpoints(project_root, output_dir=output_dir):
        if checkpoint.status != TaskCheckpointStatus.COMPLETED.value:
            return checkpoint
    return None
