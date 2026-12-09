"""Module: @role: ブラウザ監視クライアントからの通知を受信し、検証済みaiskelコマンドをメインスレッド上で安全に自動実行するローカルHTTPブリッジを提供する。"""
import queue
import sys
import threading
from collections import deque
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Set, Tuple, Union

from .aistudio_auto_apply import (
    AutoApplyOutcome,
    execute_auto_apply_patch,
    execute_auto_apply_patch_detailed,
    execute_auto_check_patch_detailed,
)

_DEFAULT_EXECUTE_AUTO_APPLY_PATCH = execute_auto_apply_patch
from .aistudio_bridge_dispatch import BridgeServerDispatchMixin
from .aistudio_bridge_execution import _terminate_process_tree
from .aistudio_bridge_handler import build_bridge_request_handler_class
from .aistudio_bridge_handoff import run_terminal_auto_apply as _run_terminal_auto_apply_impl
from .aistudio_bridge_runner import run_bridge_lifecycle
from .aistudio_bridge_runtime import (
    IPv6ThreadingHTTPServer as _IPv6ThreadingHTTPServer,
    bind_bridge_server,
    drain_pending_jobs_locked,
    is_ipv6_literal as _is_ipv6_literal,
    serve_bridge_forever,
    shutdown_bridge_server,
)
from .aistudio_bridge_state import TabBindingManager, sync_latest_discovery_queue
from .aistudio_handoff.task_queue import summarize_task_title
from .aistudio_bridge_types import (
    ALLOWED_EXTENSION_SCHEMES,
    DEFAULT_ALLOW_REORGANIZE,
    EXECUTION_WAIT_TIMEOUT_SEC,
    MAX_DEDUP_HISTORY,
    MAX_ERROR_DETAIL_CHARS,
    MAX_PATCH_HANDOFF_MAX_TABS,
    MAX_PAYLOAD_BYTES,
    SOCKET_TIMEOUT_SEC,
    BridgeExecutionResult,
    ExecutionJob as _ExecutionJob,
    build_auto_version_summary_fields,
    is_allowed_origin,
    make_bridge_job_result,
    validate_optional_tab_id,
)
from .aistudio_extension import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    normalize_bind_host,
)
from .aistudio_handoff import (
    MAX_HANDOFF_PAYLOAD_BYTES,
    PatchHandoffManager,
)
from ..config import (
    APP_MODE_LABELS,
    SUPPORTED_APP_MODES,
    AppMode,
    load_default_mode_from_meta,
    load_two_stage_config_from_meta,
    validate_app_mode,
)
from ..prompt_constraints import OrganizeOptions
from .browser_paste import trigger_browser_prompt_run
from .clipboard import set_clipboard_text

__all__ = [
    "ALLOWED_EXTENSION_SCHEMES",
    "AiskelBridgeServer",
    "BridgeExecutionResult",
    "EXECUTION_WAIT_TIMEOUT_SEC",
    "MAX_DEDUP_HISTORY",
    "MAX_ERROR_DETAIL_CHARS",
    "MAX_PATCH_HANDOFF_MAX_TABS",
    "MAX_PAYLOAD_BYTES",
    "SOCKET_TIMEOUT_SEC",
    "is_allowed_origin",
    "run_bridge_server",
]


class AiskelBridgeServer(BridgeServerDispatchMixin):
    """Google AI Studio監視クライアントからの通知を受理し、メインスレッドでaiskel cを自動実行するHTTPサーバー。"""

    def __init__(
        self,
        project_root: Path,
        command_runner: Callable[[List[str]], int],
        host: str = DEFAULT_BRIDGE_HOST,
        port: int = DEFAULT_BRIDGE_PORT,
        token: Optional[str] = None,
        no_focus: bool = False,
        no_paste: bool = False,
        require_tab_binding: bool = False,
        auto_run: Optional[bool] = None,
        structured_command_runner: Optional[Callable[..., Any]] = None,
        clipboard_writer: Optional[Callable[[str], None]] = None,
        prompt_run_trigger: Optional[Callable[..., Any]] = None,
        output_dir: Optional[Path] = None,
        patch_handoff_max_tabs: Optional[int] = None,
        command_cwd: Optional[Path] = None,
        two_stage: Optional[bool] = None,
        allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
        current_mode: Optional[Union[AppMode, str]] = None,
    ) -> None:
        self.project_root = project_root.resolve()
        self.command_cwd = command_cwd.resolve() if command_cwd is not None else self.project_root
        self.output_dir = output_dir.resolve() if output_dir is not None else None
        self._explicit_two_stage: Optional[bool] = two_stage if isinstance(two_stage, bool) else None
        self._explicit_patch_handoff_max_tabs: Optional[int] = (
            max(0, min(MAX_PATCH_HANDOFF_MAX_TABS, int(patch_handoff_max_tabs)))
            if patch_handoff_max_tabs is not None and not isinstance(patch_handoff_max_tabs, bool)
            else None
        )
        self.command_runner = command_runner
        self.structured_command_runner = structured_command_runner
        self.clipboard_writer: Callable[[str], None] = clipboard_writer or set_clipboard_text
        self.prompt_run_trigger: Callable[..., Any] = prompt_run_trigger or trigger_browser_prompt_run
        self.host = host
        self.port = port
        self._token: Optional[str] = None
        self.token = token
        self.no_focus = no_focus
        self.no_paste = no_paste
        if no_focus or no_paste or auto_run is False:
            self._auto_run_mode = "disabled"
        elif auto_run is True:
            self._auto_run_mode = "enabled"
        else:
            self._auto_run_mode = "manual"
        resolved_allow_reorg = DEFAULT_ALLOW_REORGANIZE if allow_reorganize is None else allow_reorganize
        if not isinstance(resolved_allow_reorg, bool):
            raise ValueError("allow_reorganize を真偽値で指定してください")
        initial_mode = (
            validate_app_mode(current_mode)
            if current_mode is not None
            else load_default_mode_from_meta(self.project_root, self.output_dir)
        )
        self._binding_manager = TabBindingManager(
            self.project_root,
            require_binding=require_tab_binding,
            allow_reorganize=resolved_allow_reorg,
            current_mode=initial_mode,
        )
        self._handoff_manager = PatchHandoffManager()
        self._exec_lock = threading.Lock()
        self._shell_cmd_lock = threading.Lock()
        self._active_shell_procs_lock = threading.Lock()
        self._active_shell_procs: Set[Any] = set()
        self._queue_state_lock = threading.Lock()
        self._terminal_apply_lock = threading.Lock()
        self._terminal_apply_depth = 0
        self._auto_version_lock = threading.RLock()
        self._last_auto_version_result: Optional[Dict[str, object]] = None
        self._auto_version_git_cache: Optional[Tuple[Tuple[str, object], Optional[int], Any]] = None
        self._recent_keys: Deque[str] = deque(maxlen=MAX_DEDUP_HISTORY)
        self._httpd: Optional[ThreadingHTTPServer] = None
        self._http_thread: Optional[threading.Thread] = None
        self._job_queue: "queue.Queue[_ExecutionJob]" = queue.Queue()
        self._stop_event = threading.Event()
        self._use_main_thread_queue = False
        self._shutting_down = False
        self._startup_ready_in_progress = False

    @staticmethod
    def _normalize_token(token: Optional[str]) -> Optional[str]:
        if token is None:
            return None
        cleaned = token.strip()
        return cleaned if cleaned else None

    @property
    def token(self) -> Optional[str]:
        return self._token

    @token.setter
    def token(self, value: Optional[str]) -> None:
        self._token = self._normalize_token(value)

    @property
    def server_address(self) -> Tuple[str, int]:
        if self._httpd is not None:
            addr = self._httpd.server_address
            return str(addr[0]), int(addr[1])
        return normalize_bind_host(self.host), self.port

    def _enrich_binding_info(self, info: Dict[str, object]) -> Dict[str, object]:
        enriched = dict(info)
        if not isinstance(enriched.get("allow_reorganize"), bool):
            enriched["allow_reorganize"] = self.get_allow_reorganize()
        if not isinstance(enriched.get("current_mode"), str) or not enriched.get("current_mode"):
            cur_mode = self.get_current_mode()
            enriched["current_mode"] = cur_mode
            enriched["mode_label"] = APP_MODE_LABELS.get(cur_mode, cur_mode)
            enriched["supported_modes"] = list(SUPPORTED_APP_MODES)
        bound_tab_id = str(enriched.get("tab_id") or "") if enriched.get("bound") else ""
        is_auto_tab = self._handoff_manager.is_auto_generated_tab(bound_tab_id) if bound_tab_id else False
        # 自動生成タブはmanualモードでも自動送信ONで開始する
        enriched["auto_run_default"] = (self._auto_run_mode == "enabled") or (
            is_auto_tab and self._auto_run_mode != "disabled"
        )
        enriched["auto_run_allowed"] = self._auto_run_mode != "disabled"
        enriched["command_cwd"] = str(self.command_cwd)
        max_tabs = self.get_patch_handoff_max_tabs()
        enriched["patch_handoff_max_tabs"] = max_tabs
        two_stage_cfg = load_two_stage_config_from_meta(self.project_root, self.output_dir)
        enriched["two_stage_enabled"] = (
            self._explicit_two_stage if self._explicit_two_stage is not None else two_stage_cfg.enabled
        )
        enriched["two_stage_min_tokens"] = two_stage_cfg.min_tokens
        auto_version_status = self.get_auto_version_status(use_git_cache=True)
        enriched.update(build_auto_version_summary_fields(auto_version_status))
        if bound_tab_id:
            enriched["remaining_auto_tabs"] = self._handoff_manager.get_remaining_auto_tabs(
                bound_tab_id,
                default_limit=max_tabs,
            )
            enriched["is_auto_generated_tab"] = is_auto_tab
        else:
            enriched["remaining_auto_tabs"] = max_tabs
            enriched["is_auto_generated_tab"] = False
        queue = sync_latest_discovery_queue(self)
        discovery_state_fn = getattr(self._handoff_manager, "get_discovery_execution_state", None)
        raw_discovery_state = discovery_state_fn() if callable(discovery_state_fn) else {}
        discovery_state: Dict[str, object] = (
            dict(raw_discovery_state) if isinstance(raw_discovery_state, dict) else {}
        )
        enriched["discovery_tasks"] = discovery_state
        queue_status = str(discovery_state.get("queue_status") or "").strip().lower()
        stop_reason = str(discovery_state.get("stop_reason") or "").strip()
        has_resumable = bool(discovery_state.get("has_resumable_tasks"))
        can_resume = bool(discovery_state.get("can_resume"))
        can_force_resume = bool(discovery_state.get("can_force_resume"))
        is_stopped = (queue_status == "stopped") or bool(stop_reason)
        if queue is not None and queue.total_tasks > 0 and (queue.total_tasks > 1 or has_resumable or is_stopped):
            cur_idx = max(0, min(queue.current_index, queue.total_tasks - 1))
            # 非bool型を返すモックによる誤判定・比較例外を防ぐため厳密型チェックを行う
            is_task_done_fn = getattr(queue, "is_task_completed", None)
            if callable(is_task_done_fn) and is_task_done_fn(cur_idx) is True:
                next_idx_fn = getattr(queue, "next_resumable_index", None)
                next_idx = next_idx_fn() if callable(next_idx_fn) else None
                if isinstance(next_idx, int) and not isinstance(next_idx, bool) and 0 <= next_idx < queue.total_tasks:
                    cur_idx = next_idx
            is_all_done_fn = getattr(queue, "is_all_completed", None)
            is_all_done = (is_all_done_fn() is True) if callable(is_all_done_fn) else False
            enriched["discovery_task_active"] = bool(queue.total_tasks > 1 and (has_resumable or not is_all_done))
            enriched["discovery_task_index"] = cur_idx + 1
            enriched["discovery_task_total"] = queue.total_tasks
            enriched["discovery_task_split_count"] = int(getattr(queue, "split_count", 0) or 0)
            tasks_seq = getattr(queue, "tasks", None)
            task_text = (
                tasks_seq[cur_idx].task_text
                if isinstance(tasks_seq, (list, tuple)) and cur_idx < len(tasks_seq)
                else ""
            )
            enriched["discovery_task_title"] = summarize_task_title(
                task_text,
                cur_idx + 1,
            )
        else:
            enriched["discovery_task_active"] = False
            enriched["discovery_task_index"] = 0
            enriched["discovery_task_total"] = 0
            enriched["discovery_task_split_count"] = 0
            enriched["discovery_task_title"] = ""
        enriched["discovery_task_status"] = queue_status
        enriched["discovery_task_stopped"] = is_stopped
        enriched["discovery_task_stop_reason"] = stop_reason
        enriched["discovery_task_can_resume"] = can_resume
        enriched["discovery_task_can_force_resume"] = can_force_resume
        enriched["discovery_task_has_resumable"] = has_resumable
        enriched["pending_task_handoff"] = self._handoff_manager.get_pending_external_task_handoff()
        recovery_status = self.get_recovery_status(tab_id=bound_tab_id or None)
        enriched["recovery_stopped"] = bool(recovery_status.get("stopped"))
        enriched["recovery"] = recovery_status
        return enriched

    def _register_shell_proc(self, proc: Any) -> None:
        with self._active_shell_procs_lock:
            self._active_shell_procs.add(proc)

    def _unregister_shell_proc(self, proc: Any) -> None:
        with self._active_shell_procs_lock:
            self._active_shell_procs.discard(proc)

    def _terminate_active_shell_procs(self) -> None:
        with self._active_shell_procs_lock:
            procs = list(self._active_shell_procs)
        for proc in procs:
            _terminate_process_tree(proc)

    @staticmethod
    def _make_job_result(action: str, ok: bool, message: str, exit_code: int = 1) -> Any:
        return make_bridge_job_result(action, ok, message, exit_code=exit_code)

    def _validate_optional_tab_id(self, payload: Dict[str, object], required: bool = False) -> Tuple[Optional[str], Optional[str]]:
        return validate_optional_tab_id(self._binding_manager, payload, required=required)

    def _execute_auto_check(
        self,
        patch_text: str,
        *,
        allow_config_write: bool = False,
        config_target: Optional[str] = None,
    ) -> AutoApplyOutcome:
        return execute_auto_check_patch_detailed(
            project_root=self.project_root,
            patch_text=patch_text,
            command_runner=self.command_runner,
            max_error_chars=MAX_ERROR_DETAIL_CHARS,
            allow_config_write=allow_config_write,
            config_target=config_target,
        )

    def _execute_auto_apply(self, patch_text: str) -> Tuple[int, str]:
        return execute_auto_apply_patch(
            project_root=self.project_root,
            patch_text=patch_text,
            command_runner=self.command_runner,
            max_error_chars=MAX_ERROR_DETAIL_CHARS,
        )

    def _execute_auto_apply_detailed(
        self,
        patch_text: str,
        *,
        no_test: bool = False,
        no_static_analysis: bool = False,
        allow_config_write: bool = False,
        config_target: Optional[str] = None,
    ) -> AutoApplyOutcome:
        # テストモック等で _execute_auto_apply や execute_auto_apply_patch が差し替えられている場合は互換性を維持
        if (
            getattr(self._execute_auto_apply, "__func__", None) is not AiskelBridgeServer._execute_auto_apply
            or execute_auto_apply_patch is not _DEFAULT_EXECUTE_AUTO_APPLY_PATCH
        ):
            code, msg = self._execute_auto_apply(patch_text)
            return AutoApplyOutcome(exit_code=code, message=msg, phase="apply", error_report="" if code == 0 else msg)
        return execute_auto_apply_patch_detailed(
            project_root=self.project_root,
            patch_text=patch_text,
            command_runner=self.command_runner,
            max_error_chars=MAX_ERROR_DETAIL_CHARS,
            no_test=no_test,
            no_static_analysis=no_static_analysis,
            allow_config_write=allow_config_write,
            config_target=config_target,
        )

    def _run_terminal_auto_apply(
        self,
        *,
        req_tab_id: str,
        target_patch: str,
        has_patch: bool,
        stop_signal_detected: bool,
        limit_reached: bool,
        remaining_auto_tabs: int,
        success_message: str,
        log_banner: str,
        allow_rename: Optional[bool] = None,
        config_infer_target: Optional[str] = None,
        organize_options: Optional[OrganizeOptions] = None,
        is_organize_mode: bool = False,
        force_reverify: bool = False,
    ) -> Tuple[int, Dict[str, object]]:
        kwargs: Dict[str, object] = {
            "req_tab_id": req_tab_id,
            "target_patch": target_patch,
            "has_patch": has_patch,
            "stop_signal_detected": stop_signal_detected,
            "limit_reached": limit_reached,
            "remaining_auto_tabs": remaining_auto_tabs,
            "success_message": success_message,
            "log_banner": log_banner,
            "allow_rename": allow_rename,
            "config_infer_target": config_infer_target,
        }
        if organize_options is not None:
            kwargs["organize_options"] = organize_options
        if is_organize_mode:
            kwargs["is_organize_mode"] = True
        if force_reverify:
            kwargs["force_reverify"] = True
        return _run_terminal_auto_apply_impl(self, **kwargs)

    def begin_terminal_apply(self) -> None:
        """終端自動適用実行中フラグを開始する。"""
        with self._terminal_apply_lock:
            self._terminal_apply_depth += 1

    def end_terminal_apply(self) -> None:
        """終端自動適用実行中フラグを終了する。"""
        with self._terminal_apply_lock:
            if self._terminal_apply_depth > 0:
                self._terminal_apply_depth -= 1

    def is_terminal_apply_in_progress(self) -> bool:
        """ブリッジ主導の終端自動適用が現在実行中か返す。"""
        with self._terminal_apply_lock:
            return self._terminal_apply_depth > 0

    def _drain_pending_jobs_locked(self) -> None:
        drain_pending_jobs_locked(self)

    def _build_handler_class(self):
        return build_bridge_request_handler_class(
            bridge=self,
            max_payload_bytes=MAX_PAYLOAD_BYTES,
            socket_timeout_sec=SOCKET_TIMEOUT_SEC,
            is_allowed_origin_fn=is_allowed_origin,
            max_handoff_payload_bytes=MAX_HANDOFF_PAYLOAD_BYTES,
        )

    def bind(self) -> Tuple[str, int]:
        """ソケットをバインドしてサーバーインスタンスを初期化する(IPv4/IPv6対応)。"""
        return bind_bridge_server(
            self,
            ipv4_server_cls=ThreadingHTTPServer,
            ipv6_server_cls=_IPv6ThreadingHTTPServer,
        )

    def serve_forever(self, on_ready: Optional[Callable[[threading.Event], None]] = None) -> None:
        """HTTP待受を専用スレッドで稼働させ、起動後処理とコマンド実行はCOM/UI安全なメインスレッドで処理する。"""
        serve_bridge_forever(self, on_ready=on_ready)

    def shutdown(self) -> None:
        """起動中サーバーを安全に停止・クローズする。"""
        shutdown_bridge_server(self)


def run_bridge_server(
    project_root: Path,
    on_run_command: Callable[[List[str]], int],
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    explicit_token: Optional[str] = None,
    extension_dir_arg: Optional[Path] = None,
    no_focus: bool = False,
    no_paste: bool = False,
    on_ready: Optional[Callable[[threading.Event], None]] = None,
    require_tab_binding: bool = True,
    auto_run: Optional[bool] = None,
    structured_command_runner: Optional[Callable[..., Any]] = None,
    output_dir: Optional[Path] = None,
    patch_handoff_max_tabs: Optional[int] = None,
    command_cwd: Optional[Path] = None,
    two_stage: Optional[bool] = None,
    allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
    current_mode: Optional[Union[AppMode, str]] = None,
) -> int:
    """ローカルブリッジサーバーと拡張機能を準備し、ブラウザからの推論完了通知を待機する。"""
    if not project_root.exists() or not project_root.is_dir():
        print(f"エラー: 指定されたプロジェクトディレクトリが存在しません: {project_root}", file=sys.stderr)
        return 1

    if not isinstance(port, int) or isinstance(port, bool) or not (0 <= port <= 65535):
        print(f"エラー: ポート番号は 0〜65535 の範囲で指定してください: {port}", file=sys.stderr)
        return 1

    server = AiskelBridgeServer(
        project_root=project_root,
        command_runner=on_run_command,
        host=host,
        port=port,
        token=None,
        no_focus=no_focus,
        no_paste=no_paste,
        require_tab_binding=require_tab_binding,
        auto_run=auto_run,
        structured_command_runner=structured_command_runner,
        output_dir=output_dir,
        patch_handoff_max_tabs=patch_handoff_max_tabs,
        command_cwd=command_cwd,
        two_stage=two_stage,
        allow_reorganize=allow_reorganize,
        current_mode=current_mode,
    )

    return run_bridge_lifecycle(
        server,
        host=host,
        port=port,
        display_project_root=project_root,
        explicit_token=explicit_token,
        extension_dir_arg=extension_dir_arg,
        on_ready=on_ready,
    )
