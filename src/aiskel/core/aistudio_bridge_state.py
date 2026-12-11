"""Module: @role: ブラウザタブとローカルブリッジの紐づけ状態管理・コマンド実行中状態追跡およびタブ検証ロジックを提供する。"""
import contextlib
import threading
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, Iterator, Optional, Sequence, Tuple, Union

from ..mode_config import (
    APP_MODE_LABELS,
    DEFAULT_APP_MODE,
    SUPPORTED_APP_MODES,
    AppMode,
    cycle_app_mode,
    get_app_mode_info,
    normalize_app_mode,
    validate_app_mode,
)
from ..prompt_constraints import OrganizeOptions
from .aistudio_bridge_trackers import (
    MAX_TAB_ID_CHARS,
    MAX_TAB_TITLE_CHARS,
    MAX_TAB_URL_CHARS,
    CommandExecutionTracker,
    RecoveryStateTracker,
    TabBindingInfo,
    TargetSelectionState,
    _default_suggested_actions,
    _infer_stop_category,
    sanitize_console_text,
)
if TYPE_CHECKING:
    from .aistudio_bridge_approvals import CommandApprovalManager

from .aistudio_bridge_paste import (
    DEFAULT_PASTE_SOURCE,
    PendingPasteQueue,
    claim_paste_for_binding,
    empty_paste_status,
    enqueue_paste_for_binding,
)
from .aistudio_bridge_types import (
    DEFAULT_ALLOW_REORGANIZE,
    MAX_COMMAND_KIND_CHARS,
    BridgeStopReason,
)
from .aistudio_handoff.task_queue import load_pending_task_queue

__all__ = [
    "CommandExecutionTracker",
    "MAX_TAB_ID_CHARS",
    "MAX_TAB_TITLE_CHARS",
    "MAX_TAB_URL_CHARS",
    "RecoveryStateTracker",
    "TabBindingInfo",
    "TabBindingManager",
    "TargetSelectionState",
    "_default_suggested_actions",
    "_infer_stop_category",
    "bridge_command_scope",
    "sanitize_console_text",
    "sync_latest_discovery_queue",
]

def _is_disk_queue_newer(mem_queue: Any, disk_queue: Any) -> bool:
    """メモリ上のキューより永続化キューが新しいか判定する。"""
    if mem_queue is None:
        return True
    mem_updated = getattr(mem_queue, "updated_at", None)
    disk_updated = getattr(disk_queue, "updated_at", None)
    if (
        isinstance(mem_updated, bool)
        or isinstance(disk_updated, bool)
        or not isinstance(mem_updated, (int, float))
        or not isinstance(disk_updated, (int, float))
    ):
        return False
    mem_id = str(getattr(mem_queue, "queue_id", "") or "")
    disk_id = str(getattr(disk_queue, "queue_id", "") or "")
    if mem_id and disk_id and mem_id != disk_id:
        return disk_updated >= mem_updated
    if disk_updated > mem_updated:
        return True
    if disk_updated == mem_updated:
        mem_total = getattr(mem_queue, "total_tasks", None)
        disk_total = getattr(disk_queue, "total_tasks", None)
        mem_idx = getattr(mem_queue, "current_index", None)
        disk_idx = getattr(disk_queue, "current_index", None)
        mem_split = getattr(mem_queue, "split_count", 0)
        disk_split = getattr(disk_queue, "split_count", 0)
        if (
            isinstance(mem_total, int)
            and not isinstance(mem_total, bool)
            and isinstance(disk_total, int)
            and not isinstance(disk_total, bool)
            and disk_total > mem_total
        ):
            return True
        if (
            isinstance(mem_idx, int)
            and not isinstance(mem_idx, bool)
            and isinstance(disk_idx, int)
            and not isinstance(disk_idx, bool)
            and disk_idx > mem_idx
        ):
            return True
        if (
            isinstance(mem_split, int)
            and not isinstance(mem_split, bool)
            and isinstance(disk_split, int)
            and not isinstance(disk_split, bool)
            and disk_split > mem_split
        ):
            return True
    return False

def sync_latest_discovery_queue(bridge: Any) -> Optional[Any]:
    """メモリキャッシュと永続化タスクキューを比較し、最新状態へ同期して返す。"""
    handoff_mgr = getattr(bridge, "_handoff_manager", None)
    if handoff_mgr is None:
        return None
    mem_queue = handoff_mgr.get_discovery_queue()
    project_root = getattr(bridge, "project_root", None)
    output_dir = getattr(bridge, "output_dir", None)
    disk_queue = None
    if project_root is not None:
        try:
            disk_queue = load_pending_task_queue(project_root, output_dir)
        except (OSError, ValueError, RuntimeError):
            disk_queue = None
    # 動的分割等でディスク側が進んでいる場合も即座に追従させる
    if disk_queue is not None and _is_disk_queue_newer(mem_queue, disk_queue):
        handoff_mgr.set_discovery_queue(disk_queue)
        return disk_queue
    return mem_queue

class TabBindingManager:
    """ブラウザタブの紐づけ・解除およびコマンド実行時のタブ一致検証をスレッドセーフに管理する。"""

    def __init__(
        self,
        project_root: Path,
        require_binding: bool = False,
        allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
    ) -> None:
        if not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        initial_mode = (
            DEFAULT_APP_MODE
            if current_mode is None
            else validate_app_mode(current_mode)
        )
        self.project_root = project_root.resolve()
        self.require_binding = require_binding
        self._lock = threading.Lock()
        self._binding: Optional[TabBindingInfo] = None
        self._execution_tracker = CommandExecutionTracker()
        self._recovery_tracker = RecoveryStateTracker()
        self._paste_queue = PendingPasteQueue()
        # aistudio_bridge_approvals -> shell -> state の循環インポートを回避するため遅延読込
        from .aistudio_bridge_approvals import CommandApprovalManager

        self._approval_manager = CommandApprovalManager()
        self._target_selections: Dict[str, TargetSelectionState] = {}
        self._allow_reorganize: bool = allow_reorganize
        self._organize_options: Optional[OrganizeOptions] = organize_options
        self._current_mode: str = initial_mode

    @classmethod
    def _normalize_tab_id(cls, raw_tab_id: Optional[str]) -> str:
        cleaned = (raw_tab_id or "").strip()
        if not cleaned:
            raise ValueError("tab_id を指定してください")
        if len(cleaned) > MAX_TAB_ID_CHARS:
            raise ValueError("tab_id が長すぎます")
        if any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in cleaned):
            raise ValueError("tab_id に制御文字を含めることはできません")
        return cleaned

    @classmethod
    def validate_tab_id(cls, raw_tab_id: Optional[str]) -> str:
        """外部から渡されたtab_idを正規化・検証し、不正時はValueErrorを送出する。"""
        return cls._normalize_tab_id(raw_tab_id)

    def _build_info_locked(self) -> Dict[str, object]:
        binding = self._binding
        info: Dict[str, object] = {
            "ok": True,
            "bound": binding is not None,
            "tab_id": binding.tab_id if binding is not None else None,
            "tab_title": binding.tab_title if binding is not None else "",
            "tab_url": binding.tab_url if binding is not None else "",
            "bound_at": binding.bound_at if binding is not None else None,
            "project_root": str(self.project_root),
            "project_name": sanitize_console_text(self.project_root.name, MAX_TAB_TITLE_CHARS),
            "allow_reorganize": self._allow_reorganize,
            "current_mode": self._current_mode,
            "mode_label": APP_MODE_LABELS.get(self._current_mode, self._current_mode),
            "supported_modes": list(SUPPORTED_APP_MODES),
        }
        if self._organize_options is not None:
            info["organize_options"] = self._organize_options.to_dict()
        return info

    def _with_execution_status(self, info: Dict[str, object]) -> Dict[str, object]:
        exec_status = self._execution_tracker.get_status()
        info["command_running"] = bool(exec_status["running"])
        info["running_command"] = exec_status
        bound_tab_id = info.get("tab_id") if isinstance(info.get("tab_id"), str) else None
        paste_status = self._paste_queue.get_status(tab_id=bound_tab_id) if bound_tab_id else empty_paste_status()
        info["has_pending_paste"] = bool(paste_status["has_pending_paste"])
        info["pending_paste_count"] = int(paste_status["pending_paste_count"])
        approval_status = self._approval_manager.get_status(tab_id=bound_tab_id)
        info["has_pending_approval"] = bool(approval_status["has_pending_approval"])
        info["pending_approval_count"] = int(approval_status["pending_approval_count"])
        return info

    def get_approval_manager(self) -> "CommandApprovalManager":
        """Tier 2コマンド承認およびセッション許可マネージャを返す。"""
        return self._approval_manager

    def enqueue_paste(
        self,
        text: str,
        *,
        auto_run: bool = False,
        source: str = DEFAULT_PASTE_SOURCE,
    ) -> Dict[str, object]:
        """現在の紐づけタブ宛てに貼り付けリクエストを登録する（未紐づけ時は未配信を返す）。"""
        # タブ切替・解除時のキュークリアとの競合を防ぐため紐づけロック内で登録する
        with self._lock:
            return enqueue_paste_for_binding(
                self._paste_queue,
                self._binding,
                text,
                auto_run=auto_run,
                source=source,
            )

    def claim_paste(self, tab_id: str) -> Dict[str, object]:
        """指定タブが現在の紐づけタブと一致する場合に未消費貼り付けリクエストを1件取り出す。"""
        normalized_id = self._normalize_tab_id(tab_id)
        with self._lock:
            return claim_paste_for_binding(self._paste_queue, self._binding, normalized_id)

    def get_paste_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """指定タブまたは現在の紐づけタブの未消費貼り付け状態を返す。"""
        resolved_tab_id = tab_id
        if resolved_tab_id is None:
            with self._lock:
                if self._binding is not None:
                    resolved_tab_id = self._binding.tab_id
        if not resolved_tab_id:
            return empty_paste_status()
        return self._paste_queue.get_status(tab_id=resolved_tab_id)

    def clear_pending_pastes(self, tab_id: Optional[str] = None) -> int:
        """未消費の貼り付けリクエストをクリアする。"""
        return self._paste_queue.clear(tab_id=tab_id)

    def begin_command(self, kind: str, command: str, tab_id: str = "") -> str:
        """実行中コマンドの開始を登録し、実行IDを返す。"""
        return self._execution_tracker.begin(kind=kind, command=command, tab_id=tab_id)

    def end_command(self, execution_id: str) -> bool:
        """指定された実行IDのコマンド実行中状態を解除する。"""
        return self._execution_tracker.end(execution_id)

    def get_execution_status(self) -> Dict[str, object]:
        """現在のコマンド実行中状態を返す。"""
        return self._execution_tracker.get_status()

    def record_recovery_stop(
        self,
        *,
        tab_id: str = "",
        reason: str = BridgeStopReason.MANUAL_STOP.value,
        message: str = "",
        detail: str = "",
        command: str = "",
        response_text: str = "",
        retry_prompt: str = "",
        suggested_actions: Optional[Sequence[str]] = None,
        tab_mode: str = "",
        turn_id: str = "",
        retry_count: int = 0,
        max_retries: int = 0,
        can_skip_task: bool = False,
        has_pending_patch: bool = False,
    ) -> Dict[str, object]:
        """指定タブの停止状態・停止理由および復旧候補を記録する。"""
        return self._recovery_tracker.record_stop(
            tab_id=tab_id,
            reason=reason,
            message=message,
            detail=detail,
            command=command,
            response_text=response_text,
            retry_prompt=retry_prompt,
            suggested_actions=suggested_actions,
            tab_mode=tab_mode,
            turn_id=turn_id,
            retry_count=retry_count,
            max_retries=max_retries,
            can_skip_task=can_skip_task,
            has_pending_patch=has_pending_patch,
        )

    def clear_recovery_stop(self, tab_id: Optional[str] = None) -> bool:
        """指定タブ（未指定時は全タブ）の停止状態を解除する。"""
        return self._recovery_tracker.clear_stop(tab_id=tab_id)

    def get_recovery_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """指定タブまたは現在の紐づけタブの復旧状態サマリーを返す。"""
        resolved_tab_id = tab_id
        if resolved_tab_id is None:
            with self._lock:
                if self._binding is not None:
                    resolved_tab_id = self._binding.tab_id
        return self._recovery_tracker.get_status(tab_id=resolved_tab_id)

    def get_allow_reorganize(self) -> bool:
        """現在の階層構造・ファイル名変更許可フラグを返す。"""
        with self._lock:
            return self._allow_reorganize

    def set_allow_reorganize(self, allow_reorganize: bool) -> Dict[str, object]:
        """階層構造・ファイル名変更許可フラグを更新し、最新状態を返す。"""
        if not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        with self._lock:
            self._allow_reorganize = allow_reorganize
            if self._organize_options is not None:
                self._organize_options = OrganizeOptions(
                    allow_split=self._organize_options.allow_split,
                    allow_rename=allow_reorganize,
                    allow_move=allow_reorganize,
                )
            built = self._build_info_locked()
        return self._with_execution_status(built)

    def get_organize_options(self) -> Optional[OrganizeOptions]:
        """現在の自動整理オプション（未設定時はNone）を返す。"""
        with self._lock:
            return self._organize_options

    def set_organize_options(self, organize_options: Optional[OrganizeOptions]) -> Dict[str, object]:
        """自動整理オプションを更新し、最新状態を返す。"""
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        with self._lock:
            self._organize_options = organize_options
            if organize_options is not None:
                self._allow_reorganize = organize_options.allows_reorganize
            built = self._build_info_locked()
        return self._with_execution_status(built)

    def get_current_mode(self) -> str:
        """現在のアプリケーション動作モードを返す。"""
        with self._lock:
            return self._current_mode

    def set_current_mode(self, mode: Union[AppMode, str]) -> Dict[str, object]:
        """現在のアプリケーション動作モードを更新し、最新状態を返す。"""
        valid_mode = validate_app_mode(mode)
        with self._lock:
            self._current_mode = valid_mode
            built = self._build_info_locked()
        return self._with_execution_status(built)

    def cycle_mode(self, step: int = 1) -> Dict[str, object]:
        """サポート対象モード一覧上で現在モードをstep分循環切替し、最新状態を返す。"""
        if not isinstance(step, int) or isinstance(step, bool):
            raise ValueError("step は整数で指定してください")
        with self._lock:
            self._current_mode = cycle_app_mode(self._current_mode, step=step)
            built = self._build_info_locked()
        return self._with_execution_status(built)

    def get_mode_status(self) -> Dict[str, object]:
        """現在の動作モードおよび利用可能モード一覧の詳細を返す。"""
        with self._lock:
            current = normalize_app_mode(self._current_mode, default=DEFAULT_APP_MODE)
        return {
            "ok": True,
            "current_mode": current,
            "mode_label": APP_MODE_LABELS.get(current, current),
            "supported_modes": list(SUPPORTED_APP_MODES),
            "modes": [get_app_mode_info(item) for item in SUPPORTED_APP_MODES],
        }

    def get_info(self) -> Dict[str, object]:
        """現在のタブ紐づけ状態を返す。"""
        with self._lock:
            info = self._build_info_locked()
        return self._with_execution_status(info)

    def bind(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        *,
        allow_reorganize: Optional[bool] = None,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
    ) -> Dict[str, object]:
        """指定されたブラウザタブをこのブリッジへ紐づける。"""
        if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        valid_mode = validate_app_mode(current_mode) if current_mode is not None else None
        normalized_id = self._normalize_tab_id(tab_id)
        info = TabBindingInfo(
            tab_id=normalized_id,
            tab_title=sanitize_console_text(tab_title, MAX_TAB_TITLE_CHARS),
            tab_url=sanitize_console_text(tab_url, MAX_TAB_URL_CHARS),
            bound_at=datetime.now().isoformat(timespec="seconds"),
        )
        with self._lock:
            # タブ切り替え時に旧タブの候補選択状態や未消費貼り付けが残留するのを防ぐ
            if self._binding is not None and self._binding.tab_id != normalized_id:
                self._target_selections.clear()
                self._paste_queue.clear()
            self._binding = info
            if organize_options is not None:
                self._organize_options = organize_options
                self._allow_reorganize = (
                    allow_reorganize if allow_reorganize is not None else organize_options.allows_reorganize
                )
            elif allow_reorganize is not None:
                self._allow_reorganize = allow_reorganize
                if self._organize_options is not None:
                    self._organize_options = OrganizeOptions(
                        allow_split=self._organize_options.allow_split,
                        allow_rename=allow_reorganize,
                        allow_move=allow_reorganize,
                    )
            if valid_mode is not None:
                self._current_mode = valid_mode
            built = self._build_info_locked()
        return self._with_execution_status(built)

    def bind_if_unbound(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        *,
        allow_reorganize: Optional[bool] = None,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
    ) -> Tuple[bool, Dict[str, object]]:
        """未紐づけの場合のみ指定タブを紐づけ、(今回新規紐づけしたか, 最新状態) を返す。"""
        if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        valid_mode = validate_app_mode(current_mode) if current_mode is not None else None
        normalized_id = self._normalize_tab_id(tab_id)
        info = TabBindingInfo(
            tab_id=normalized_id,
            tab_title=sanitize_console_text(tab_title, MAX_TAB_TITLE_CHARS),
            tab_url=sanitize_console_text(tab_url, MAX_TAB_URL_CHARS),
            bound_at=datetime.now().isoformat(timespec="seconds"),
        )
        with self._lock:
            if self._binding is not None:
                built = self._build_info_locked()
                changed = False
            else:
                self._binding = info
                if organize_options is not None:
                    self._organize_options = organize_options
                    self._allow_reorganize = (
                        allow_reorganize if allow_reorganize is not None else organize_options.allows_reorganize
                    )
                elif allow_reorganize is not None:
                    self._allow_reorganize = allow_reorganize
                    if self._organize_options is not None:
                        self._organize_options = OrganizeOptions(
                            allow_split=self._organize_options.allow_split,
                            allow_rename=allow_reorganize,
                            allow_move=allow_reorganize,
                        )
                if valid_mode is not None:
                    self._current_mode = valid_mode
                built = self._build_info_locked()
                changed = True
        return changed, self._with_execution_status(built)

    def unbind(self, tab_id: Optional[str] = None) -> Tuple[bool, Dict[str, object]]:
        """紐づけを解除し、(実際に解除されたか, 最新状態) を返す。"""
        target_id = self._normalize_tab_id(tab_id) if tab_id is not None else ""
        with self._lock:
            if self._binding is None:
                built = self._build_info_locked()
                changed = False
            elif target_id and self._binding.tab_id != target_id:
                # 対象tab_id指定時は別タブの解除・終了イベントによる誤解除を防止
                built = self._build_info_locked()
                changed = False
            else:
                self._binding = None
                self._target_selections.clear()
                self._paste_queue.clear()
                built = self._build_info_locked()
                changed = True
        return changed, self._with_execution_status(built)

    def set_target_selection(
        self,
        mode: str,
        *,
        candidates: Optional[Sequence[str]] = None,
        selected_files: Optional[Sequence[str]] = None,
        selection_provided: bool = False,
    ) -> Dict[str, object]:
        """指定モードの候補一覧および選択対象ファイル状態を記録する。"""
        clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
        state = TargetSelectionState(
            mode=clean_mode,
            candidates=tuple(str(item) for item in (candidates or ())),
            selected_files=tuple(str(item) for item in (selected_files or ())),
            selection_provided=bool(selection_provided),
            updated_at=datetime.now().isoformat(timespec="seconds"),
        )
        with self._lock:
            self._target_selections[clean_mode] = state
        return state.to_dict()

    def get_target_selection(self, mode: str) -> Optional[Dict[str, object]]:
        """指定モードに保持されている選択対象ファイル状態を返す。"""
        clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
        with self._lock:
            state = self._target_selections.get(clean_mode)
        return state.to_dict() if state is not None else None

    def clear_target_selection(self, mode: Optional[str] = None) -> None:
        """指定モード（未指定時は全モード）の選択対象ファイル状態をクリアする。"""
        with self._lock:
            if mode is None:
                self._target_selections.clear()
            else:
                clean_mode = sanitize_console_text(mode, MAX_COMMAND_KIND_CHARS) or "default"
                self._target_selections.pop(clean_mode, None)

    def validate_execute_payload(self, payload: Dict[str, object]) -> Optional[str]:
        """実行リクエストが紐づけ済みタブと整合するか検証し、不整合時は理由メッセージを返す。"""
        has_tab_id = "tab_id" in payload
        if not has_tab_id and not self.require_binding:
            return None

        raw_tab_id = payload.get("tab_id") if has_tab_id else None
        req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) else ""
        with self._lock:
            current = self._binding

        if current is None:
            return "タブがVSCodeと紐づけられていません。先に「VSCodeと紐づける」ボタンで紐づけてください"
        if not req_tab_id or req_tab_id != current.tab_id:
            return "別のタブがVSCodeと紐づけられているため実行をスキップしました"
        return None

@contextlib.contextmanager
def bridge_command_scope(
    bridge: Any,
    *,
    kind: str,
    command: str,
    tab_id: str = "",
) -> Iterator[Optional[str]]:
    """コマンド実行中状態をスコープ開始時に登録し、終了時に必ず解除するコンテキストマネージャ。"""
    begin_fn = getattr(bridge, "begin_command", None)
    end_fn = getattr(bridge, "end_command", None)
    if not callable(begin_fn) or not callable(end_fn):
        binding_manager = getattr(bridge, "_binding_manager", None)
        begin_fn = getattr(binding_manager, "begin_command", None)
        end_fn = getattr(binding_manager, "end_command", None)
    execution_id: Optional[str] = None
    if callable(begin_fn):
        execution_id = begin_fn(kind=kind, command=command, tab_id=tab_id)
    try:
        yield execution_id
    finally:
        if execution_id is not None and callable(end_fn):
            end_fn(execution_id)
