"""Module: @role: 分割Discoveryタスクキューのデータモデル・動的挿入・シリアライズを担当する。"""
import math
import re
import time
from dataclasses import dataclass, field
from typing import Dict, List, Optional, Sequence, Tuple

from .types import (
    CompletedTaskSummary,
    DEFAULT_MAX_DYNAMIC_SPLITS,
    DEFAULT_MAX_QUEUE_TASKS,
    DEFAULT_MAX_SPLIT_DEPTH,
    DiscoveryTask,
    DynamicSplitResult,
    _normalize_summary_files,
)

PENDING_TASKS_FILENAME = "pending_tasks.json"
TASK_QUEUE_TTL_SEC = 12 * 60 * 60

TASK_OUTCOME_COMPLETED = "completed"
TASK_OUTCOME_NO_CHANGE = "no_change"
TASK_OUTCOME_SKIPPED = "skipped"
TASK_OUTCOME_STOPPED = "stopped"
TASK_OUTCOME_FAILED = "failed"
COMPLETED_TASK_OUTCOMES = frozenset(
    {
        TASK_OUTCOME_COMPLETED,
        TASK_OUTCOME_NO_CHANGE,
        TASK_OUTCOME_SKIPPED,
    }
)
STOPPED_TASK_OUTCOMES = frozenset({TASK_OUTCOME_STOPPED, TASK_OUTCOME_FAILED})
VALID_TASK_OUTCOMES = COMPLETED_TASK_OUTCOMES | STOPPED_TASK_OUTCOMES

QUEUE_STATUS_ACTIVE = "active"
QUEUE_STATUS_STOPPED = "stopped"
QUEUE_STATUS_COMPLETED = "completed"
VALID_QUEUE_STATUSES = frozenset(
    {
        QUEUE_STATUS_ACTIVE,
        QUEUE_STATUS_STOPPED,
        QUEUE_STATUS_COMPLETED,
    }
)

def summarize_task_title(task_text: str, index: int) -> str:
    """タスク本文から表示・計画用の1行サマリーを抽出する。"""
    lines = [ln.strip() for ln in (task_text or "").splitlines() if ln.strip()]
    for prefix in ("- タスク概要:", "タスク概要:", "- 目的:", "目的:"):
        for ln in lines:
            if ln.startswith(prefix):
                val = ln[len(prefix) :].strip()
                if val:
                    return val[:97] + "..." if len(val) > 100 else val
    if lines:
        cleaned = re.sub(r"^[-*•\d.)\s]+", "", lines[0]).strip()
        if cleaned:
            return cleaned[:97] + "..." if len(cleaned) > 100 else cleaned
    return f"タスク {index}"

def _safe_float(raw: object, default: float = 0.0) -> float:
    if raw is None or isinstance(raw, bool):
        return default
    if isinstance(raw, (int, float)):
        return float(raw)
    if isinstance(raw, str):
        try:
            return float(raw.strip())
        except ValueError:
            return default
    return default

def _is_valid_int(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)

@dataclass
class DiscoveryTaskQueue:
    """1度目探索で分割された順次実行タスク群の進行状態を保持する。"""

    queue_id: str
    project_root: str
    original_request: str
    new_chat_url: str
    tasks: List[DiscoveryTask]
    current_index: int = 0
    created_at: float = 0.0
    updated_at: float = 0.0
    task_outcomes: Dict[int, str] = field(default_factory=dict)
    handoff_contexts: Dict[int, str] = field(default_factory=dict)
    completed_summaries: Dict[int, CompletedTaskSummary] = field(default_factory=dict)
    allow_reorganize: Optional[bool] = None
    split_count: int = 0
    status: str = QUEUE_STATUS_ACTIVE
    stop_reason: str = ""

    @property
    def total_tasks(self) -> int:
        return len(self.tasks)

    def has_next(self) -> bool:
        return 0 <= self.current_index < (len(self.tasks) - 1)

    def current_task(self) -> Optional[DiscoveryTask]:
        if 0 <= self.current_index < len(self.tasks):
            return self.tasks[self.current_index]
        return None

    def remaining_tasks(self) -> List[DiscoveryTask]:
        """現在タスクより後に待機中の未処理タスクリストを返す。"""
        if self.current_index < 0:
            return list(self.tasks)
        return list(self.tasks[self.current_index + 1 :])

    def is_task_completed(self, index: Optional[int] = None) -> bool:
        """指定タスク（省略時は現在タスク）が完了済み結果を持つか判定する。"""
        idx = self.current_index if index is None else index
        if idx < 0 or idx >= len(self.tasks):
            return False
        return self.task_outcomes.get(idx) in COMPLETED_TASK_OUTCOMES

    def next_resumable_index(self) -> Optional[int]:
        """現在位置以降で未完了のまま残っている先頭タスクの0始まりインデックスを返す。"""
        if not self.tasks:
            return None
        start = max(0, self.current_index)
        for idx in range(start, len(self.tasks)):
            if self.task_outcomes.get(idx) not in COMPLETED_TASK_OUTCOMES:
                return idx
        return None

    def is_all_completed(self) -> bool:
        """現在位置以降の全タスクが完了しているか返す。"""
        return self.next_resumable_index() is None

    def has_resumable_tasks(self) -> bool:
        """停止または現在タスク完了後に再開・進行可能な未完了タスクが残っているか返す。"""
        return self.next_resumable_index() is not None

    def resumable_tasks(self) -> List[DiscoveryTask]:
        """再開対象タスク以降の未完了タスクリストを返す。"""
        idx = self.next_resumable_index()
        if idx is None:
            return []
        return list(self.tasks[idx:])

    def is_stopped(self) -> bool:
        """キューが停止状態か判定する。"""
        return self.status == QUEUE_STATUS_STOPPED

    def record_completed_task(
        self,
        index: Optional[int] = None,
        *,
        outcome: Optional[str] = None,
        resolution: str = "",
        changed_files: Sequence[str] = (),
        title: Optional[str] = None,
        completed_at: Optional[float] = None,
    ) -> Optional[CompletedTaskSummary]:
        """指定タスク（省略時は現在タスク）の概要と解決内容を完了履歴へ記録する。"""
        idx = self.current_index if index is None else index
        if not (0 <= idx < len(self.tasks)):
            return None
        task = self.tasks[idx]
        existing = self.completed_summaries.get(idx)
        resolved_title = (
            title.strip()
            if isinstance(title, str) and title.strip()
            else (existing.title if existing and existing.title else summarize_task_title(task.task_text, idx + 1))
        )
        resolved_outcome = (
            outcome
            if isinstance(outcome, str) and outcome in VALID_TASK_OUTCOMES
            else self.task_outcomes.get(idx, existing.outcome if existing else TASK_OUTCOME_COMPLETED)
        )
        clean_resolution = resolution.strip() if isinstance(resolution, str) else ""
        if not clean_resolution and existing and existing.resolution:
            clean_resolution = existing.resolution
        clean_files = _normalize_summary_files(changed_files)
        if not clean_files and existing and existing.changed_files:
            clean_files = existing.changed_files
        now = time.time()
        ts = (
            float(completed_at)
            if isinstance(completed_at, (int, float))
            and not isinstance(completed_at, bool)
            and math.isfinite(completed_at)
            and completed_at >= 0.0
            else now
        )
        summary = CompletedTaskSummary(
            task_index=idx,
            task_number=idx + 1,
            title=resolved_title,
            outcome=resolved_outcome,
            resolution=clean_resolution,
            changed_files=clean_files,
            completed_at=ts,
        )
        self.completed_summaries[idx] = summary
        self.updated_at = now
        return summary

    def get_completion_summary(self) -> List[Dict[str, object]]:
        """完了済みタスクの概要・解決内容一覧をシリアライズ可能な辞書リストで返す。"""
        items: List[Dict[str, object]] = []
        for idx, task in enumerate(self.tasks):
            summary = self.completed_summaries.get(idx)
            outcome = self.task_outcomes.get(idx)
            if summary is None and outcome not in COMPLETED_TASK_OUTCOMES:
                continue
            if summary is not None:
                items.append(
                    CompletedTaskSummary(
                        task_index=idx,
                        task_number=idx + 1,
                        title=summary.title or summarize_task_title(task.task_text, idx + 1),
                        outcome=outcome or summary.outcome,
                        resolution=summary.resolution,
                        changed_files=summary.changed_files,
                        completed_at=summary.completed_at,
                    ).to_dict()
                )
            else:
                items.append(
                    CompletedTaskSummary(
                        task_index=idx,
                        task_number=idx + 1,
                        title=summarize_task_title(task.task_text, idx + 1),
                        outcome=outcome or TASK_OUTCOME_COMPLETED,
                    ).to_dict()
                )
        return items

    def mark_current_completed(
        self,
        outcome: str = TASK_OUTCOME_COMPLETED,
        *,
        handoff_xml: Optional[str] = None,
        resolution: str = "",
        changed_files: Sequence[str] = (),
    ) -> bool:
        """現在タスクを完了状態として記録し、全完了時はキュー状態も完了へ更新する。"""
        if outcome not in COMPLETED_TASK_OUTCOMES:
            raise ValueError(f"不正な完了結果です: {outcome}")
        if not (0 <= self.current_index < len(self.tasks)):
            return False
        self.task_outcomes[self.current_index] = outcome
        if outcome == TASK_OUTCOME_SKIPPED:
            self.handoff_contexts.pop(self.current_index, None)
        elif isinstance(handoff_xml, str) and handoff_xml.strip():
            self.handoff_contexts[self.current_index] = handoff_xml.strip()
        self.record_completed_task(
            self.current_index,
            outcome=outcome,
            resolution=resolution,
            changed_files=changed_files,
        )
        self.stop_reason = ""
        self.status = QUEUE_STATUS_COMPLETED if self.is_all_completed() else QUEUE_STATUS_ACTIVE
        return True

    def mark_stopped(
        self,
        reason: str = "",
        *,
        task_outcome: Optional[str] = TASK_OUTCOME_STOPPED,
    ) -> None:
        """キューを停止状態へ遷移させる（既に完了済みの現在タスク結果は上書きしない）。"""
        if task_outcome is not None and task_outcome not in STOPPED_TASK_OUTCOMES:
            raise ValueError(f"不正な停止結果です: {task_outcome}")
        self.status = QUEUE_STATUS_STOPPED
        self.stop_reason = (reason or "").strip()
        if (
            task_outcome in STOPPED_TASK_OUTCOMES
            and 0 <= self.current_index < len(self.tasks)
            and self.task_outcomes.get(self.current_index) not in COMPLETED_TASK_OUTCOMES
        ):
            self.task_outcomes[self.current_index] = task_outcome
        self.updated_at = time.time()

    def prepare_for_resume(self) -> Optional[int]:
        """停止または完了状態から再開対象インデックスを確定し、キューを進行可能状態へリセットする。"""
        target_idx = self.next_resumable_index()
        if target_idx is None:
            self.status = QUEUE_STATUS_COMPLETED
            self.stop_reason = ""
            self.updated_at = time.time()
            return None
        self.current_index = target_idx
        if self.task_outcomes.get(target_idx) in STOPPED_TASK_OUTCOMES:
            self.task_outcomes.pop(target_idx, None)
        self.status = QUEUE_STATUS_ACTIVE
        self.stop_reason = ""
        self.updated_at = time.time()
        return target_idx

    def can_split_current(
        self,
        *,
        max_split_depth: int = DEFAULT_MAX_SPLIT_DEPTH,
        max_dynamic_splits: int = DEFAULT_MAX_DYNAMIC_SPLITS,
        max_total_tasks: int = DEFAULT_MAX_QUEUE_TASKS,
        additional_tasks: int = 1,
    ) -> Tuple[bool, str]:
        """現在タスクが動的分割の上限条件を満たすか判定する。"""
        current = self.current_task()
        if current is None:
            return False, "invalid_current_index"
        if not (
            _is_valid_int(max_split_depth)
            and _is_valid_int(max_dynamic_splits)
            and _is_valid_int(max_total_tasks)
            and _is_valid_int(additional_tasks)
        ):
            return False, "invalid_limits"
        if additional_tasks <= 0:
            return False, "empty_subtasks"
        next_depth = max(0, current.split_depth) + 1
        if max_split_depth < 0 or next_depth > max_split_depth:
            return False, "split_depth_exceeded"
        if max_dynamic_splits < 0 or self.split_count >= max_dynamic_splits:
            return False, "max_dynamic_splits_exceeded"
        if max_total_tasks < 1 or (len(self.tasks) + additional_tasks) > max_total_tasks:
            return False, "max_total_tasks_exceeded"
        return True, ""

    def insert_subtasks_after_current(
        self,
        subtasks: Sequence[DiscoveryTask],
        *,
        max_split_depth: int = DEFAULT_MAX_SPLIT_DEPTH,
        max_dynamic_splits: int = DEFAULT_MAX_DYNAMIC_SPLITS,
        max_total_tasks: int = DEFAULT_MAX_QUEUE_TASKS,
    ) -> DynamicSplitResult:
        """現在タスクの直後（未処理キューの先頭）へサブタスク群を割り込み挿入する。"""
        current = self.current_task()
        if current is None:
            return DynamicSplitResult(
                accepted=False,
                total_tasks=len(self.tasks),
                current_index=self.current_index,
                split_count=self.split_count,
                reason="invalid_current_index",
            )
        cur_depth = max(0, current.split_depth)
        if not (
            _is_valid_int(max_split_depth)
            and _is_valid_int(max_dynamic_splits)
            and _is_valid_int(max_total_tasks)
        ):
            return DynamicSplitResult(
                accepted=False,
                total_tasks=len(self.tasks),
                current_index=self.current_index,
                split_depth=cur_depth,
                split_count=self.split_count,
                reason="invalid_limits",
            )
        if not subtasks or isinstance(subtasks, (str, bytes)):
            return DynamicSplitResult(
                accepted=False,
                total_tasks=len(self.tasks),
                current_index=self.current_index,
                split_depth=cur_depth,
                split_count=self.split_count,
                reason="empty_subtasks",
            )

        next_depth = cur_depth + 1
        normalized: List[DiscoveryTask] = []
        for item in subtasks:
            if (
                not isinstance(item, DiscoveryTask)
                or not isinstance(item.task_text, str)
                or not isinstance(item.dirs, (tuple, list))
            ):
                return DynamicSplitResult(
                    accepted=False,
                    total_tasks=len(self.tasks),
                    current_index=self.current_index,
                    split_depth=cur_depth,
                    split_count=self.split_count,
                    reason="invalid_subtasks",
                )
            clean_text = item.task_text.strip()
            clean_dirs = tuple(
                dict.fromkeys(
                    d.strip()
                    for d in item.dirs
                    if isinstance(d, str) and d.strip()
                )
            )
            if not clean_text or not clean_dirs:
                return DynamicSplitResult(
                    accepted=False,
                    total_tasks=len(self.tasks),
                    current_index=self.current_index,
                    split_depth=cur_depth,
                    split_count=self.split_count,
                    reason="invalid_subtasks",
                )
            raw_depth = item.split_depth if _is_valid_int(item.split_depth) else 0
            effective_depth = max(next_depth, raw_depth)
            if max_split_depth < 0 or effective_depth > max_split_depth:
                return DynamicSplitResult(
                    accepted=False,
                    total_tasks=len(self.tasks),
                    current_index=self.current_index,
                    split_depth=effective_depth,
                    split_count=self.split_count,
                    reason="split_depth_exceeded",
                )
            normalized.append(
                DiscoveryTask(
                    task_text=clean_text,
                    dirs=clean_dirs,
                    split_depth=effective_depth,
                )
            )

        if max_dynamic_splits < 0 or self.split_count >= max_dynamic_splits:
            return DynamicSplitResult(
                accepted=False,
                total_tasks=len(self.tasks),
                current_index=self.current_index,
                split_depth=next_depth,
                split_count=self.split_count,
                reason="max_dynamic_splits_exceeded",
            )
        if max_total_tasks < 1 or (len(self.tasks) + len(normalized)) > max_total_tasks:
            return DynamicSplitResult(
                accepted=False,
                total_tasks=len(self.tasks),
                current_index=self.current_index,
                split_depth=next_depth,
                split_count=self.split_count,
                reason="max_total_tasks_exceeded",
            )

        insert_at = self.current_index + 1
        shift = len(normalized)
        self.tasks = self.tasks[:insert_at] + normalized + self.tasks[insert_at:]
        # 挿入位置以降の既存タスク紐づけインデックスをずらし、完了状態と引き継ぎ文脈の破綻を防ぐ
        if self.task_outcomes:
            self.task_outcomes = {
                (k + shift if k >= insert_at else k): v
                for k, v in self.task_outcomes.items()
            }
        if self.handoff_contexts:
            self.handoff_contexts = {
                (k + shift if k >= insert_at else k): v
                for k, v in self.handoff_contexts.items()
            }
        if self.completed_summaries:
            shifted_summaries: Dict[int, CompletedTaskSummary] = {}
            for k, v in self.completed_summaries.items():
                new_k = k + shift if k >= insert_at else k
                shifted_summaries[new_k] = CompletedTaskSummary(
                    task_index=new_k,
                    task_number=new_k + 1,
                    title=v.title,
                    outcome=v.outcome,
                    resolution=v.resolution,
                    changed_files=v.changed_files,
                    completed_at=v.completed_at,
                )
            self.completed_summaries = shifted_summaries
        if self.status == QUEUE_STATUS_COMPLETED:
            self.status = QUEUE_STATUS_ACTIVE
        self.split_count += 1
        self.updated_at = time.time()
        return DynamicSplitResult(
            accepted=True,
            inserted_count=shift,
            insert_index=insert_at,
            total_tasks=len(self.tasks),
            current_index=self.current_index,
            split_depth=max(t.split_depth for t in normalized),
            split_count=self.split_count,
            reason="",
        )

    def build_plan_lines(self, active_index: int) -> List[str]:
        lines: List[str] = []
        total = len(self.tasks)
        for idx, task in enumerate(self.tasks):
            if idx < active_index:
                outcome = self.task_outcomes.get(idx, TASK_OUTCOME_COMPLETED)
                if outcome == TASK_OUTCOME_NO_CHANGE:
                    status = "変更なし完了"
                elif outcome == TASK_OUTCOME_SKIPPED:
                    status = "スキップ"
                elif outcome == TASK_OUTCOME_STOPPED:
                    status = "停止"
                elif outcome == TASK_OUTCOME_FAILED:
                    status = "失敗"
                else:
                    status = "完了"
            elif idx == active_index:
                status = "今回担当"
            else:
                status = "待機"
            title = summarize_task_title(task.task_text, idx + 1)
            dirs_preview = ", ".join(task.dirs[:3])
            if len(task.dirs) > 3:
                dirs_preview += f" (+{len(task.dirs) - 3})"
            depth_suffix = f", 分割深度:{task.split_depth}" if task.split_depth > 0 else ""
            lines.append(f"- [{status}] {idx + 1}/{total}: {title} (対象: {dirs_preview}{depth_suffix})")
        return lines

    def to_dict(self) -> Dict[str, object]:
        data: Dict[str, object] = {
            "version": 1,
            "queue_id": self.queue_id,
            "project_root": self.project_root,
            "original_request": self.original_request,
            "new_chat_url": self.new_chat_url,
            "current_index": self.current_index,
            "created_at": self.created_at,
            "updated_at": self.updated_at,
            "tasks": [
                (
                    {"task_text": t.task_text, "dirs": list(t.dirs), "split_depth": t.split_depth}
                    if t.split_depth > 0
                    else {"task_text": t.task_text, "dirs": list(t.dirs)}
                )
                for t in self.tasks
            ],
        }
        if self.task_outcomes:
            data["task_outcomes"] = {str(k): v for k, v in sorted(self.task_outcomes.items())}
        if self.handoff_contexts:
            data["handoff_contexts"] = {str(k): v for k, v in sorted(self.handoff_contexts.items())}
        if self.completed_summaries:
            data["completed_summaries"] = {
                str(k): v.to_dict() for k, v in sorted(self.completed_summaries.items())
            }
        if isinstance(self.allow_reorganize, bool):
            data["allow_reorganize"] = self.allow_reorganize
        if self.split_count > 0:
            data["split_count"] = self.split_count
        if self.status and self.status != QUEUE_STATUS_ACTIVE:
            data["status"] = self.status
        if self.stop_reason:
            data["stop_reason"] = self.stop_reason
        return data

    @classmethod
    def from_dict(cls, data: Dict[str, object]) -> Optional["DiscoveryTaskQueue"]:
        if not isinstance(data, dict) or data.get("version") != 1:
            return None
        raw_tasks = data.get("tasks")
        if not isinstance(raw_tasks, list) or not raw_tasks:
            return None
        parsed_tasks: List[DiscoveryTask] = []
        for item in raw_tasks:
            if not isinstance(item, dict):
                return None
            t_text = str(item.get("task_text") or "")
            raw_dirs = item.get("dirs")
            if not isinstance(raw_dirs, list):
                return None
            dirs = tuple(str(d).strip() for d in raw_dirs if isinstance(d, str) and d.strip())
            if not dirs:
                return None
            raw_depth = item.get("split_depth", 0)
            split_depth = max(0, int(raw_depth)) if _is_valid_int(raw_depth) else 0
            parsed_tasks.append(DiscoveryTask(task_text=t_text, dirs=dirs, split_depth=split_depth))
        raw_idx = data.get("current_index", 0)
        idx = int(raw_idx) if _is_valid_int(raw_idx) else 0
        if idx < 0 or idx >= len(parsed_tasks):
            return None
        updated_at = _safe_float(data.get("updated_at"), -1.0)
        if updated_at < 0:
            return None
        if updated_at > 0 and (time.time() - updated_at) > TASK_QUEUE_TTL_SEC:
            return None
        created_at = _safe_float(data.get("created_at"), 0.0)
        parsed_outcomes: Dict[int, str] = {}
        raw_outcomes = data.get("task_outcomes")
        if isinstance(raw_outcomes, dict):
            for k, v in raw_outcomes.items():
                if isinstance(k, (bool, float)):
                    continue
                try:
                    idx_key = int(k)
                except (TypeError, ValueError):
                    continue
                if 0 <= idx_key < len(parsed_tasks) and isinstance(v, str) and v in VALID_TASK_OUTCOMES:
                    parsed_outcomes[idx_key] = v
        parsed_contexts: Dict[int, str] = {}
        raw_contexts = data.get("handoff_contexts")
        if isinstance(raw_contexts, dict):
            for k, v in raw_contexts.items():
                if isinstance(k, (bool, float)):
                    continue
                try:
                    idx_key = int(k)
                except (TypeError, ValueError):
                    continue
                if 0 <= idx_key < len(parsed_tasks) and isinstance(v, str) and v.strip():
                    parsed_contexts[idx_key] = v
        parsed_summaries: Dict[int, CompletedTaskSummary] = {}
        raw_summaries = data.get("completed_summaries")
        if isinstance(raw_summaries, dict):
            for k, v in raw_summaries.items():
                if isinstance(k, (bool, float)):
                    continue
                try:
                    idx_key = int(k)
                except (TypeError, ValueError):
                    continue
                if 0 <= idx_key < len(parsed_tasks) and isinstance(v, dict):
                    parsed_item = CompletedTaskSummary.from_dict(v, default_index=idx_key)
                    if parsed_item is not None:
                        # 辞書キーと内部インデックスの不整合を防ぐためキー基準へ正規化する
                        parsed_summaries[idx_key] = CompletedTaskSummary(
                            task_index=idx_key,
                            task_number=idx_key + 1,
                            title=parsed_item.title,
                            outcome=parsed_item.outcome,
                            resolution=parsed_item.resolution,
                            changed_files=parsed_item.changed_files,
                            completed_at=parsed_item.completed_at,
                        )
        raw_allow_reorg = data.get("allow_reorganize")
        parsed_allow_reorg = raw_allow_reorg if isinstance(raw_allow_reorg, bool) else None
        raw_split_count = data.get("split_count", 0)
        split_count = max(0, int(raw_split_count)) if _is_valid_int(raw_split_count) else 0
        raw_status = data.get("status")
        status = raw_status if isinstance(raw_status, str) and raw_status in VALID_QUEUE_STATUSES else QUEUE_STATUS_ACTIVE
        raw_stop_reason = data.get("stop_reason")
        stop_reason = raw_stop_reason.strip() if isinstance(raw_stop_reason, str) else ""
        return cls(
            queue_id=str(data.get("queue_id") or ""),
            project_root=str(data.get("project_root") or ""),
            original_request=str(data.get("original_request") or ""),
            new_chat_url=str(data.get("new_chat_url") or ""),
            tasks=parsed_tasks,
            current_index=idx,
            created_at=created_at,
            updated_at=updated_at,
            task_outcomes=parsed_outcomes,
            handoff_contexts=parsed_contexts,
            completed_summaries=parsed_summaries,
            allow_reorganize=parsed_allow_reorg,
            split_count=split_count,
            status=status,
            stop_reason=stop_reason,
        )

@dataclass
class TaskResumePreparation:
    """停止・完了状態からの残タスク継続再開準備の結果を保持する。"""

    ok: bool
    queue: Optional[DiscoveryTaskQueue] = None
    task_index: int = 0
    task_number: int = 0
    total_tasks: int = 0
    combined_text: str = ""
    target_summary: str = ""
    primary_file_count: int = 0
    dependency_file_count: int = 0
    all_completed: bool = False
    resumed_same_task: bool = False
    advanced_to_next: bool = False
    error: str = ""
    completion_summary: List[Dict[str, object]] = field(default_factory=list)
