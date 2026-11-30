"""Module: @role: ブラウザ監視クライアントからの通知を受信し、検証済みaiskelコマンドをメインスレッド上で安全に自動実行するローカルHTTPブリッジを提供する。"""
import queue
import sys
import threading
from collections import deque
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any, Callable, Deque, Dict, List, Optional, Set, Tuple

from .aistudio_auto_apply import (
    AutoApplyOutcome,
    execute_auto_apply_patch,
    execute_auto_apply_patch_detailed,
    execute_auto_check_patch_detailed,
)

_DEFAULT_EXECUTE_AUTO_APPLY_PATCH = execute_auto_apply_patch
from .aistudio_bridge_execution import (
    _terminate_process_tree,
    handle_execute_command,
    handle_run_shell_command,
    handle_trigger_run,
    normalize_incoming_commands,
)
from .aistudio_bridge_handler import build_bridge_request_handler_class
from .aistudio_bridge_handoff import (
    get_patch_handoff_max_tabs as _get_patch_handoff_max_tabs,
    handle_handoff_ack as _handle_handoff_ack,
    handle_handoff_claim as _handle_handoff_claim,
    handle_handoff_create as _handle_handoff_create,
    handle_handoff_max_tabs as _handle_handoff_max_tabs,
    handle_reorganize_option as _handle_reorganize_option,
    run_terminal_auto_apply as _run_terminal_auto_apply_impl,
    set_patch_handoff_max_tabs as _set_patch_handoff_max_tabs,
)
from .aistudio_bridge_prompts import (
    get_prompt_response,
    handle_bloat_targets,
    handle_config_handoff,
    handle_config_prompt,
    handle_organize_handoff,
    handle_organize_prompt,
    handle_organize_targets,
    handle_split_handoff,
    handle_split_prompt,
    handle_summary_prompt,
)
from .aistudio_bridge_runner import run_bridge_lifecycle
from .aistudio_bridge_runtime import (
    IPv6ThreadingHTTPServer as _IPv6ThreadingHTTPServer,
    bind_bridge_server,
    dispatch_bridge_job,
    drain_pending_jobs_locked,
    execute_bridge_action,
    is_ipv6_literal as _is_ipv6_literal,
    serve_bridge_forever,
    shutdown_bridge_server,
)
from .aistudio_bridge_state import TabBindingManager
from .aistudio_discovery_handoff import (
    handle_tasks_advance as _handle_tasks_advance,
    handle_tasks_clear as _handle_tasks_clear,
    handle_tasks_consume_open as _handle_tasks_consume_open,
)
from .aistudio_no_patch_handoff import handle_tasks_no_patch as _handle_tasks_no_patch
from .aistudio_handoff.task_queue import load_pending_task_queue, summarize_task_title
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
    is_allowed_origin,
    make_bridge_job_result,
    resolve_target_title_keywords,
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
from ..config import load_two_stage_config_from_meta
from .aistudio_prompts import PromptPattern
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


class AiskelBridgeServer:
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
        self._binding_manager = TabBindingManager(
            self.project_root,
            require_binding=require_tab_binding,
            allow_reorganize=resolved_allow_reorg,
        )
        self._handoff_manager = PatchHandoffManager()
        self._exec_lock = threading.Lock()
        self._shell_cmd_lock = threading.Lock()
        self._active_shell_procs_lock = threading.Lock()
        self._active_shell_procs: Set[Any] = set()
        self._queue_state_lock = threading.Lock()
        self._terminal_apply_lock = threading.Lock()
        self._terminal_apply_depth = 0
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

    def get_patch_handoff_max_tabs(self) -> int:
        """非自動生成タブにおけるパッチ検知時の新規タブ自動作成上限回数を返す。"""
        return _get_patch_handoff_max_tabs(self)

    def set_patch_handoff_max_tabs(self, max_tabs: int) -> Dict[str, object]:
        """パッチ検知時の新規タブ自動作成上限回数を動的に更新し、最新の紐づけ情報を返す。"""
        return _set_patch_handoff_max_tabs(self, max_tabs)

    def handle_handoff_max_tabs_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """ブラウザUI等からの新規タブ自動作成上限回数の変更リクエストを検証・反映する。"""
        return _handle_handoff_max_tabs(self, payload)

    def get_allow_reorganize(self) -> bool:
        """現在の階層構造・ファイル名変更許可フラグを返す。"""
        return self._binding_manager.get_allow_reorganize()

    def set_allow_reorganize(self, allow_reorganize: bool) -> Dict[str, object]:
        """階層構造・ファイル名変更許可フラグを更新し、最新の紐づけ情報を返す。"""
        return self._enrich_binding_info(self._binding_manager.set_allow_reorganize(allow_reorganize))

    def handle_reorganize_option_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """ブラウザUI等からの階層構造・ファイル名変更許可設定の変更リクエストを検証・反映する。"""
        return _handle_reorganize_option(self, payload)

    def _enrich_binding_info(self, info: Dict[str, object]) -> Dict[str, object]:
        enriched = dict(info)
        if not isinstance(enriched.get("allow_reorganize"), bool):
            enriched["allow_reorganize"] = self.get_allow_reorganize()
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
        if bound_tab_id:
            enriched["remaining_auto_tabs"] = self._handoff_manager.get_remaining_auto_tabs(
                bound_tab_id,
                default_limit=max_tabs,
            )
            enriched["is_auto_generated_tab"] = is_auto_tab
        else:
            enriched["remaining_auto_tabs"] = max_tabs
            enriched["is_auto_generated_tab"] = False
        queue = self._handoff_manager.get_discovery_queue()
        if queue is None:
            queue = load_pending_task_queue(self.project_root, self.output_dir)
            if queue is not None:
                self._handoff_manager.set_discovery_queue(queue)
        if queue is not None and queue.total_tasks > 1:
            cur_idx = min(queue.current_index, queue.total_tasks - 1)
            enriched["discovery_task_active"] = True
            enriched["discovery_task_index"] = cur_idx + 1
            enriched["discovery_task_total"] = queue.total_tasks
            enriched["discovery_task_title"] = summarize_task_title(
                queue.tasks[cur_idx].task_text,
                cur_idx + 1,
            )
        else:
            enriched["discovery_task_active"] = False
            enriched["discovery_task_index"] = 0
            enriched["discovery_task_total"] = 0
            enriched["discovery_task_title"] = ""
        enriched["pending_task_handoff"] = self._handoff_manager.get_pending_external_task_handoff()
        return enriched

    def get_prompt_payload(
        self,
        pattern: str = PromptPattern.DEFAULT.value,
        *,
        allow_reorganize: Optional[bool] = None,
    ) -> Tuple[int, Dict[str, object]]:
        """指定パターンに対応する自動貼り付け用プロンプト文字列を返す。"""
        if allow_reorganize is None:
            resolved_allow = self.get_allow_reorganize()
        elif isinstance(allow_reorganize, bool):
            resolved_allow = allow_reorganize
        else:
            raise ValueError("allow_reorganize を真偽値で指定してください")
        return get_prompt_response(
            self.project_root,
            pattern,
            output_dir=self.output_dir,
            allow_reorganize=resolved_allow,
        )

    def handle_summary_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """最新のプロジェクト要約バンドルと指定パターンのプロンプトを取得し統合テキストを返す。"""
        return handle_summary_prompt(self, payload)

    def handle_bloat_targets_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """aiskel b 基準でプロジェクト内の肥大化ファイルを検出し、ファイルサイズ降順の一覧を返す。"""
        return handle_bloat_targets(self, payload)

    def handle_split_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """現在の空タブで自動分割を開始するための対象1ファイル分割指示+最新要約テキストを返す。"""
        return handle_split_prompt(self, payload)

    def handle_split_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """次の分割対象ファイルを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
        return handle_split_handoff(self, payload)

    def handle_organize_targets_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """同一階層のファイル数が多い整理対象ディレクトリ一覧をファイル数降順で返す。"""
        return handle_organize_targets(self, payload)

    def handle_organize_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """現在の空タブで階層整理を開始するための対象ディレクトリ整理指示+最新要約テキストを返す。"""
        return handle_organize_prompt(self, payload)

    def handle_organize_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """次の階層整理対象ディレクトリを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
        return handle_organize_handoff(self, payload)

    def handle_config_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """aiskel同期を実行し、現在の空タブへ設定ファイル推論プロンプト・要約・config.jsonを統合して返す。"""
        return handle_config_prompt(self, payload)

    def handle_config_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """aiskel同期を実行し、設定ファイル推論タスクを新しいチャットタブへ引き継ぐレコードを作成する。"""
        return handle_config_handoff(self, payload)

    def begin_command(self, kind: str, command: str, tab_id: str = "") -> str:
        """実行中コマンドの開始を登録し、実行IDを返す。"""
        return self._binding_manager.begin_command(kind=kind, command=command, tab_id=tab_id)

    def end_command(self, execution_id: str) -> bool:
        """指定された実行IDのコマンド実行中状態を解除する。"""
        return self._binding_manager.end_command(execution_id)

    def get_execution_status(self) -> Dict[str, object]:
        """現在のコマンド実行中状態を返す。"""
        return self._binding_manager.get_execution_status()

    def get_binding_info(self) -> Dict[str, object]:
        """現在のブラウザタブ紐づけ状態を返す。"""
        return self._enrich_binding_info(self._binding_manager.get_info())

    def bind_tab(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        handoff_id: Optional[str] = None,
        *,
        allow_reorganize: Optional[bool] = None,
    ) -> Dict[str, object]:
        """指定されたブラウザタブをこのブリッジへ紐づける。"""
        raw_info = self._binding_manager.bind(
            tab_id=tab_id,
            tab_title=tab_title,
            tab_url=tab_url,
            allow_reorganize=allow_reorganize,
        )
        # assign_tabで自動生成タブの残り回数を確定させてからbinding情報を拡張する
        if handoff_id:
            self._handoff_manager.assign_tab(handoff_id, str(raw_info.get("tab_id") or tab_id))
        return self._enrich_binding_info(raw_info)

    def bind_tab_if_unbound(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        handoff_id: Optional[str] = None,
        *,
        allow_reorganize: Optional[bool] = None,
    ) -> Tuple[bool, Dict[str, object]]:
        """未紐づけの場合のみブラウザタブを紐づけ、(今回新規紐づけしたか, 紐づけ情報) を返す。"""
        newly_bound, raw_info = self._binding_manager.bind_if_unbound(
            tab_id=tab_id,
            tab_title=tab_title,
            tab_url=tab_url,
            allow_reorganize=allow_reorganize,
        )
        if newly_bound and handoff_id:
            self._handoff_manager.assign_tab(handoff_id, str(raw_info.get("tab_id") or tab_id))
        return newly_bound, self._enrich_binding_info(raw_info)

    def unbind_tab(self, tab_id: Optional[str] = None) -> Tuple[bool, Dict[str, object]]:
        """現在のブラウザタブ紐づけを解除する。"""
        changed, info = self._binding_manager.unbind(tab_id=tab_id)
        return changed, self._enrich_binding_info(info)

    def _resolve_target_title_keywords(self, payload: Dict[str, object]) -> Tuple[str, ...]:
        return resolve_target_title_keywords(self._binding_manager, payload)

    def _normalize_incoming_commands(self, payload: Dict[str, object]) -> List[str]:
        return normalize_incoming_commands(payload)

    def handle_execute_payload(self, payload: Dict[str, object]) -> Tuple[int, BridgeExecutionResult]:
        """受信JSONペイロードを検証し、安全なaiskel cコマンドを排他実行する。"""
        return handle_execute_command(self, payload)

    def handle_trigger_run_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """JS側のクリック送信が反応しない場合のOSネイティブCtrl+Enter送信フォールバックを実行する。"""
        return handle_trigger_run(self, payload)

    def handle_run_command_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """拡張機能等からの任意コマンドをaiskel起動パス上で排他実行する。"""
        return handle_run_shell_command(self, payload)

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
    ) -> Tuple[int, Dict[str, object]]:
        return _run_terminal_auto_apply_impl(
            self,
            req_tab_id=req_tab_id,
            target_patch=target_patch,
            has_patch=has_patch,
            stop_signal_detected=stop_signal_detected,
            limit_reached=limit_reached,
            remaining_auto_tabs=remaining_auto_tabs,
            success_message=success_message,
            log_banner=log_banner,
            allow_rename=allow_rename,
            config_infer_target=config_infer_target,
        )

    def handle_handoff_create(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """<<<< ==== >>>> 出力応答を受領し、応答コピー・要約読込・引き継ぎレコード登録またはaiskel a自動適用を実行する。"""
        return _handle_handoff_create(self, payload)

    def handle_handoff_claim(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """新規タブからの引き継ぎ取得要求を処理し、必要時は新規タブ紐づけも同時に確定する。"""
        return _handle_handoff_claim(self, payload)

    def handle_handoff_ack(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """新規タブへの貼り付け完了通知を受理し、引き継ぎレコードを解放する。"""
        return _handle_handoff_ack(self, payload)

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

    def handle_tasks_advance_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """外部CLIからのaiskel a成功通知を受理し、次タスクの新タブ引き継ぎを生成する。"""
        return _handle_tasks_advance(self, payload)

    def handle_tasks_consume_open_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """保留中の外部次タスク起動通知を1度だけ原子的に取得して返す。"""
        return _handle_tasks_consume_open(self, payload)

    def handle_tasks_clear_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """保持中の分割タスクキューを破棄する。"""
        return _handle_tasks_clear(self, payload)

    def handle_tasks_no_patch_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """コードブロックやコマンド未出力で推論が完了した際の再試行・完了制御を実行する。"""
        return _handle_tasks_no_patch(self, payload)

    def _execute_action(self, action: str, payload: Dict[str, object]) -> Tuple[int, Any]:
        return execute_bridge_action(self, action, payload)

    def _dispatch_job(self, payload: Dict[str, object], action: str) -> Tuple[int, Any]:
        return dispatch_bridge_job(self, payload, action)

    def _dispatch_execute_payload(self, payload: Dict[str, object]) -> Tuple[int, BridgeExecutionResult]:
        return self._dispatch_job(payload, action="execute")

    def _dispatch_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="handoff")

    def _dispatch_trigger_run_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="trigger_run")

    def _dispatch_summary_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="summary_prompt")

    def _dispatch_bloat_targets_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="bloat_targets")

    def _dispatch_split_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="split_prompt")

    def _dispatch_split_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="split_handoff")

    def _dispatch_organize_targets_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_targets")

    def _dispatch_organize_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_prompt")

    def _dispatch_organize_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_handoff")

    def _dispatch_config_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="config_prompt")

    def _dispatch_config_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="config_handoff")

    def _dispatch_tasks_advance_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        # 終端自動適用中のサブプロセス呼び出しによるメインスレッドデッドロックを防止するため直接処理する
        return self.handle_tasks_advance_payload(payload)

    def _dispatch_tasks_consume_open_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self.handle_tasks_consume_open_payload(payload)

    def _dispatch_tasks_clear_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self.handle_tasks_clear_payload(payload)

    def _dispatch_tasks_no_patch_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="tasks_no_patch")

    def _dispatch_run_command_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="run_command")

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
