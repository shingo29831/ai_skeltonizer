"""Module: @role: ブラウザタブとローカルブリッジの紐づけ状態管理・コマンド実行中状態追跡およびタブ検証ロジックを提供する。"""
import threading
from datetime import datetime
from pathlib import Path
from typing import TYPE_CHECKING, Dict, Optional, Tuple, Union

from ..command_config import (
    load_allow_all_commands_from_meta,
    save_allow_all_commands_to_config,
)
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

from .aistudio_bridge_intent import LatestIntentTracker
from .aistudio_bridge_paste import (
    PendingPasteQueue,
    empty_paste_status,
)
from .aistudio_bridge_state_helpers import (
    _TabBindingTrackersMixin,
    _is_disk_queue_newer,
    bridge_command_scope,
    sync_latest_discovery_queue,
)
from .aistudio_bridge_types import DEFAULT_ALLOW_REORGANIZE

__all__ = [
    "CommandExecutionTracker",
    "LatestIntentTracker",
    "MAX_TAB_ID_CHARS",
    "MAX_TAB_TITLE_CHARS",
    "MAX_TAB_URL_CHARS",
    "RecoveryStateTracker",
    "TabBindingInfo",
    "TabBindingManager",
    "TargetSelectionState",
    "_default_suggested_actions",
    "_infer_stop_category",
    "_is_disk_queue_newer",
    "bridge_command_scope",
    "sanitize_console_text",
    "sync_latest_discovery_queue",
]

class TabBindingManager(_TabBindingTrackersMixin):
    """ブラウザタブの紐づけ・解除およびコマンド実行時のタブ一致検証をスレッドセーフに管理する。"""

    def __init__(
        self,
        project_root: Path,
        require_binding: bool = False,
        allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
        allow_all_commands: Optional[bool] = None,
    ) -> None:
        if not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        if allow_all_commands is not None and not isinstance(allow_all_commands, bool):
            raise ValueError("allow_all_commands を真偽値で指定してください")
        initial_mode = (
            DEFAULT_APP_MODE
            if current_mode is None
            else validate_app_mode(current_mode)
        )
        self.project_root = project_root.resolve()
        self.require_binding = require_binding
        initial_allow_all_commands = (
            load_allow_all_commands_from_meta(self.project_root)
            if allow_all_commands is None
            else allow_all_commands
        )
        self._lock = threading.Lock()
        self._binding: Optional[TabBindingInfo] = None
        self._execution_tracker = CommandExecutionTracker()
        self._recovery_tracker = RecoveryStateTracker()
        self._intent_tracker = LatestIntentTracker()
        self._paste_queue = PendingPasteQueue()
        # aistudio_bridge_approvals -> shell -> state の循環インポートを回避するため遅延読込
        from .aistudio_bridge_approvals import CommandApprovalManager

        self._approval_manager: CommandApprovalManager = CommandApprovalManager()
        self._target_selections: Dict[str, TargetSelectionState] = {}
        self._allow_reorganize: bool = allow_reorganize
        self._organize_options: Optional[OrganizeOptions] = organize_options
        self._allow_all_commands: bool = initial_allow_all_commands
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
            "allow_all_commands": self._allow_all_commands,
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
        latest_intent = self._intent_tracker.get_latest(tab_id=bound_tab_id)
        info["has_latest_intent"] = latest_intent is not None
        info["latest_intent"] = latest_intent
        return info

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

    def get_allow_all_commands(self) -> bool:
        """現在の任意コマンド全実行モードフラグを返す。"""
        with self._lock:
            return self._allow_all_commands

    def set_allow_all_commands(
        self,
        allow_all_commands: bool,
        *,
        persist: bool = True,
    ) -> Dict[str, object]:
        """任意コマンド全実行モードフラグを更新し、必要に応じて設定ファイルへ永続化する。"""
        if not isinstance(allow_all_commands, bool):
            raise ValueError("allow_all_commands を真偽値で指定してください")
        with self._lock:
            self._allow_all_commands = allow_all_commands
            # 並行更新時のメモリ状態とconfig.jsonの順序逆転を防ぐためロック内で永続化
            if persist:
                save_allow_all_commands_to_config(self.project_root, allow_all_commands)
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

    def _prepare_bind_inputs(
        self,
        tab_id: str,
        tab_title: str,
        tab_url: str,
        allow_reorganize: Optional[bool],
        current_mode: Optional[Union[AppMode, str]],
        organize_options: Optional[OrganizeOptions],
        allow_all_commands: Optional[bool] = None,
    ) -> Tuple[TabBindingInfo, Optional[str]]:
        if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
            raise ValueError("organize_options を OrganizeOptions 型で指定してください")
        if allow_all_commands is not None and not isinstance(allow_all_commands, bool):
            raise ValueError("allow_all_commands を真偽値で指定してください")
        valid_mode = validate_app_mode(current_mode) if current_mode is not None else None
        normalized_id = self._normalize_tab_id(tab_id)
        info = TabBindingInfo(
            tab_id=normalized_id,
            tab_title=sanitize_console_text(tab_title, MAX_TAB_TITLE_CHARS),
            tab_url=sanitize_console_text(tab_url, MAX_TAB_URL_CHARS),
            bound_at=datetime.now().isoformat(timespec="seconds"),
        )
        return info, valid_mode

    def _apply_binding_options_locked(
        self,
        *,
        allow_reorganize: Optional[bool],
        valid_mode: Optional[str],
        organize_options: Optional[OrganizeOptions],
        allow_all_commands: Optional[bool] = None,
    ) -> None:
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
        if allow_all_commands is not None:
            self._allow_all_commands = allow_all_commands
        if valid_mode is not None:
            self._current_mode = valid_mode

    def bind(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        *,
        allow_reorganize: Optional[bool] = None,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
        allow_all_commands: Optional[bool] = None,
    ) -> Dict[str, object]:
        """指定されたブラウザタブをこのブリッジへ紐づける。"""
        info, valid_mode = self._prepare_bind_inputs(
            tab_id,
            tab_title,
            tab_url,
            allow_reorganize,
            current_mode,
            organize_options,
            allow_all_commands,
        )
        with self._lock:
            # タブ切り替え時に旧タブの候補選択状態や未消費貼り付けが残留するのを防ぐ
            if self._binding is not None and self._binding.tab_id != info.tab_id:
                self._target_selections.clear()
                self._paste_queue.clear()
            self._binding = info
            self._apply_binding_options_locked(
                allow_reorganize=allow_reorganize,
                valid_mode=valid_mode,
                organize_options=organize_options,
                allow_all_commands=allow_all_commands,
            )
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
        allow_all_commands: Optional[bool] = None,
    ) -> Tuple[bool, Dict[str, object]]:
        """未紐づけの場合のみ指定タブを紐づけ、(今回新規紐づけしたか, 最新状態) を返す。"""
        info, valid_mode = self._prepare_bind_inputs(
            tab_id,
            tab_title,
            tab_url,
            allow_reorganize,
            current_mode,
            organize_options,
            allow_all_commands,
        )
        with self._lock:
            if self._binding is not None:
                built = self._build_info_locked()
                changed = False
            else:
                self._binding = info
                self._apply_binding_options_locked(
                    allow_reorganize=allow_reorganize,
                    valid_mode=valid_mode,
                    organize_options=organize_options,
                    allow_all_commands=allow_all_commands,
                )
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
