"""Module: @role: AiskelBridgeServerのAPIハンドラ委譲・ジョブディスパッチおよび紐づけ操作メソッド群を提供する。"""
from typing import Any, Dict, List, Optional, Tuple, Union

from .aistudio_bridge_execution import (
    handle_execute_command,
    handle_run_shell_command,
    handle_trigger_run,
)
from .aistudio_bridge_job_dispatch import BridgeServerJobDispatchMixin
from .aistudio_bridge_handoff import (
    get_patch_handoff_max_tabs as _get_patch_handoff_max_tabs,
    handle_handoff_ack as _handle_handoff_ack,
    handle_handoff_claim as _handle_handoff_claim,
    handle_handoff_create as _handle_handoff_create,
    handle_handoff_max_tabs as _handle_handoff_max_tabs,
    handle_reorganize_option as _handle_reorganize_option,
    set_patch_handoff_max_tabs as _set_patch_handoff_max_tabs,
)
from ..mode_config import AppMode
from ..prompt_constraints import OrganizeOptions
from .aistudio_bridge_prompts import (
    get_prompt_response,
    handle_auto_organize_prompt,
    handle_bloat_targets,
    handle_config_handoff,
    handle_config_prompt,
    handle_cycle_mode,
    handle_mode_prompt,
    handle_organize_file_handoff,
    handle_organize_file_prompt,
    handle_organize_files,
    handle_organize_handoff,
    handle_organize_prompt,
    handle_organize_targets,
    handle_set_mode,
    handle_slide_prompt,
    handle_split_handoff,
    handle_split_prompt,
    handle_summary_prompt,
)
from .aistudio_bridge_recovery import (
    handle_recovery_action as _handle_recovery_action,
    handle_recovery_clear as _handle_recovery_clear,
    handle_recovery_report as _handle_recovery_report,
    handle_recovery_status as _handle_recovery_status,
)
from .aistudio_bridge_types import (
    BridgeExecutionResult,
    BridgeStopReason,
)
from .aistudio_handoff.types import infer_handoff_site_from_url
from .aistudio_bridge_version import (
    build_auto_version_status as _build_auto_version_status,
    handle_auto_version_update as _handle_auto_version_update,
)
from .aistudio_discovery_handoff import (
    handle_tasks_advance as _handle_tasks_advance,
    handle_tasks_clear as _handle_tasks_clear,
    handle_tasks_consume_open as _handle_tasks_consume_open,
)
from .aistudio_no_patch_handoff import handle_tasks_no_patch as _handle_tasks_no_patch
from .aistudio_prompts import PromptPattern

class BridgeServerDispatchMixin(BridgeServerJobDispatchMixin):
    """AiskelBridgeServerからHTTP/メインスレッドAPIハンドラへの委譲メソッド群を提供する。"""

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

    def get_organize_options(self) -> Optional[OrganizeOptions]:
        """現在の自動整理オプション（未設定時はNone）を返す。"""
        getter = getattr(self._binding_manager, "get_organize_options", None)
        return getter() if callable(getter) else None

    def set_organize_options(self, organize_options: Optional[OrganizeOptions]) -> Dict[str, object]:
        """自動整理オプションを更新し、最新の紐づけ情報を返す。"""
        return self._enrich_binding_info(self._binding_manager.set_organize_options(organize_options))

    def handle_reorganize_option_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """ブラウザUI等からの階層構造・ファイル名変更許可設定の変更リクエストを検証・反映する。"""
        return _handle_reorganize_option(self, payload)

    def record_auto_version_result(self, result_info: Dict[str, object]) -> None:
        """直近の自動バージョン更新・コミット＆プッシュ結果をスレッドセーフに記録する。"""
        if not isinstance(result_info, dict):
            return
        lock = getattr(self, "_auto_version_lock", None)
        if lock is not None:
            with lock:
                self._last_auto_version_result = dict(result_info)
                self._auto_version_git_cache = None
        else:
            self._last_auto_version_result = dict(result_info)
            self._auto_version_git_cache = None

    def get_last_auto_version_result(self) -> Optional[Dict[str, object]]:
        """直近の自動バージョン更新結果のコピーを返す（未実行時はNone）。"""
        lock = getattr(self, "_auto_version_lock", None)
        if lock is not None:
            with lock:
                raw = getattr(self, "_last_auto_version_result", None)
                return dict(raw) if isinstance(raw, dict) else None
        raw = getattr(self, "_last_auto_version_result", None)
        return dict(raw) if isinstance(raw, dict) else None

    def get_auto_version_status(self, *, use_git_cache: bool = True) -> Dict[str, object]:
        """現在の自動バージョン設定・バージョンファイル状態・現在バージョン数値を返す。"""
        return _build_auto_version_status(
            self.project_root,
            getattr(self, "output_dir", None),
            last_result=self.get_last_auto_version_result(),
            bridge=self,
            use_git_cache=use_git_cache,
        )

    def handle_auto_version_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """ブラウザUI等からの自動バージョン設定変更リクエストを検証・反映する。"""
        return _handle_auto_version_update(self, payload)

    def get_current_mode(self) -> str:
        """現在のアプリケーション動作モードを返す。"""
        return self._binding_manager.get_current_mode()

    def set_current_mode(self, mode: Union[AppMode, str]) -> Dict[str, object]:
        """現在のアプリケーション動作モードを更新し、最新の紐づけ情報を返す。"""
        return self._enrich_binding_info(self._binding_manager.set_current_mode(mode))

    def cycle_mode(self, step: int = 1) -> Dict[str, object]:
        """サポート対象モード一覧上で現在モードをstep分循環切替し、最新の紐づけ情報を返す。"""
        return self._enrich_binding_info(self._binding_manager.cycle_mode(step=step))

    def get_mode_status(self) -> Dict[str, object]:
        """現在の動作モードおよび利用可能モード一覧の詳細を返す。"""
        return self._binding_manager.get_mode_status()

    def get_prompt_payload(
        self,
        pattern: str = PromptPattern.DEFAULT.value,
        *,
        allow_reorganize: Optional[bool] = None,
        organize_options: Optional[OrganizeOptions] = None,
        allow_split: Optional[bool] = None,
        allow_rename: Optional[bool] = None,
        allow_move: Optional[bool] = None,
        mode: Optional[Union[AppMode, str]] = None,
    ) -> Tuple[int, Dict[str, object]]:
        """指定パターンまたは動作モードに対応する自動貼り付け用プロンプト文字列を返す。"""
        effective_organize_options = organize_options
        if (
            effective_organize_options is None
            and allow_split is None
            and allow_rename is None
            and allow_move is None
            and allow_reorganize is None
        ):
            bridge_opts = self.get_organize_options()
            if isinstance(bridge_opts, OrganizeOptions):
                effective_organize_options = bridge_opts
        if allow_reorganize is None:
            resolved_allow = (
                effective_organize_options.allows_reorganize
                if isinstance(effective_organize_options, OrganizeOptions)
                else self.get_allow_reorganize()
            )
        elif isinstance(allow_reorganize, bool):
            resolved_allow = allow_reorganize
        else:
            raise ValueError("allow_reorganize を真偽値で指定してください")
        resolved_mode: Union[AppMode, str] = (
            self.get_current_mode()
            if (mode is None or (isinstance(mode, str) and not mode.strip()))
            else mode
        )
        prompt_kwargs: Dict[str, Any] = {
            "output_dir": self.output_dir,
            "allow_reorganize": resolved_allow,
            "organize_options": effective_organize_options,
            "allow_split": allow_split,
            "allow_rename": allow_rename,
            "allow_move": allow_move,
            "mode": resolved_mode,
        }
        exec_lock = getattr(self, "_exec_lock", None)
        if exec_lock is not None:
            with exec_lock:
                return get_prompt_response(
                    self.project_root,
                    pattern,
                    **prompt_kwargs,
                )
        return get_prompt_response(
            self.project_root,
            pattern,
            **prompt_kwargs,
        )

    def handle_summary_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """最新のプロジェクト要約バンドルと指定パターンのプロンプトを取得し統合テキストを返す。"""
        return handle_summary_prompt(self, payload)

    def handle_mode_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """指定または現在の動作モードに応じた統合プロンプトを構築して返す。"""
        return handle_mode_prompt(self, payload)

    def handle_slide_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """スライド作成モード固定でプロジェクト概要付きスライドプロンプトを返す。"""
        return handle_slide_prompt(self, payload)

    def handle_set_mode_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """動作モード変更リクエストを検証・反映する。"""
        return handle_set_mode(self, payload)

    def handle_cycle_mode_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """動作モード循環切替リクエストを検証・反映する。"""
        return handle_cycle_mode(self, payload)

    def handle_auto_organize_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """選択された自動整理オプションに応じた自動整理プロンプトと最新要約バンドルの統合テキストを返す。"""
        return handle_auto_organize_prompt(self, payload)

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

    def handle_organize_files_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """プロジェクト内の自動整理候補ファイル一覧を返す。"""
        return handle_organize_files(self, payload)

    def handle_organize_file_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """選択された単一ファイルに対する自動整理プロンプトと最新要約テキストを返す。"""
        return handle_organize_file_prompt(self, payload)

    def handle_organize_file_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """次の選択ファイルを新しいチャットタブへ最新要約とともに引き継ぐレコードを作成する。"""
        return handle_organize_file_handoff(self, payload)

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
        suggested_actions: Optional[Tuple[str, ...]] = None,
        tab_mode: str = "",
        turn_id: str = "",
        retry_count: int = 0,
        max_retries: int = 0,
        can_skip_task: bool = False,
        has_pending_patch: bool = False,
    ) -> Dict[str, object]:
        """指定タブの停止状態・停止理由および復旧候補を記録する。"""
        return self._binding_manager.record_recovery_stop(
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
        return self._binding_manager.clear_recovery_stop(tab_id=tab_id)

    def get_recovery_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """現在の停止・復旧状態サマリーを返す。"""
        return self._binding_manager.get_recovery_status(tab_id=tab_id)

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
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
    ) -> Dict[str, object]:
        """指定されたブラウザタブをこのブリッジへ紐づける。"""
        bind_kwargs: Dict[str, Any] = {
            "tab_id": tab_id,
            "tab_title": tab_title,
            "tab_url": tab_url,
            "allow_reorganize": allow_reorganize,
            "current_mode": current_mode,
        }
        if organize_options is not None:
            bind_kwargs["organize_options"] = organize_options
        raw_info = self._binding_manager.bind(**bind_kwargs)
        self._sync_bound_tab_handoff_state(raw_info, tab_id, tab_url, handoff_id)
        return self._enrich_binding_info(raw_info)

    def _sync_bound_tab_handoff_state(
        self,
        raw_info: Dict[str, object],
        tab_id: str,
        tab_url: str,
        handoff_id: Optional[str],
    ) -> None:
        resolved_tid = str(raw_info.get("tab_id") or tab_id).strip()
        # assign_tabで自動生成タブの残り回数を確定させてからサイト情報を記録する
        if handoff_id:
            self._handoff_manager.assign_tab(handoff_id, resolved_tid)
        clean_tab_url = str(raw_info.get("tab_url") or tab_url or "").strip()
        inferred_site = infer_handoff_site_from_url(clean_tab_url)
        if inferred_site is not None and resolved_tid:
            set_site_fn = getattr(self._handoff_manager, "set_tab_site", None)
            if callable(set_site_fn):
                set_site_fn(resolved_tid, inferred_site, source_url=clean_tab_url)

    def bind_tab_if_unbound(
        self,
        tab_id: str,
        tab_title: str = "",
        tab_url: str = "",
        handoff_id: Optional[str] = None,
        *,
        allow_reorganize: Optional[bool] = None,
        current_mode: Optional[Union[AppMode, str]] = None,
        organize_options: Optional[OrganizeOptions] = None,
    ) -> Tuple[bool, Dict[str, object]]:
        """未紐づけの場合のみブラウザタブを紐づけ、(今回新規紐づけしたか, 紐づけ情報) を返す。"""
        bind_kwargs: Dict[str, Any] = {
            "tab_id": tab_id,
            "tab_title": tab_title,
            "tab_url": tab_url,
            "allow_reorganize": allow_reorganize,
            "current_mode": current_mode,
        }
        if organize_options is not None:
            bind_kwargs["organize_options"] = organize_options
        newly_bound, raw_info = self._binding_manager.bind_if_unbound(**bind_kwargs)
        if newly_bound:
            self._sync_bound_tab_handoff_state(raw_info, tab_id, tab_url, handoff_id)
        return newly_bound, self._enrich_binding_info(raw_info)

    def unbind_tab(self, tab_id: Optional[str] = None) -> Tuple[bool, Dict[str, object]]:
        """現在のブラウザタブ紐づけを解除する。"""
        changed, info = self._binding_manager.unbind(tab_id=tab_id)
        return changed, self._enrich_binding_info(info)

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

    def handle_handoff_create(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """<<<< ==== >>>> 出力応答を受領し、応答コピー・要約読込・引き継ぎレコード登録またはaiskel a自動適用を実行する。"""
        return _handle_handoff_create(self, payload)

    def handle_handoff_claim(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """新規タブからの引き継ぎ取得要求を処理し、必要時は新規タブ紐づけも同時に確定する。"""
        return _handle_handoff_claim(self, payload)

    def handle_handoff_ack(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """新規タブへの貼り付け完了通知を受理し、引き継ぎレコードを解放する。"""
        return _handle_handoff_ack(self, payload)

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

    def handle_recovery_status_query(self, query_params: Dict[str, List[str]]) -> Tuple[int, Dict[str, object]]:
        """停止状態・停止理由および復旧候補を返す。"""
        return _handle_recovery_status(self, query_params)

    def handle_recovery_report_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """ブラウザから報告された停止状態を記録する。"""
        return _handle_recovery_report(self, payload)

    def handle_recovery_action_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """停止状態からの復旧アクションを実行する。"""
        return _handle_recovery_action(self, payload)

    def handle_recovery_clear_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        """停止状態をクリアする。"""
        return _handle_recovery_clear(self, payload)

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

    def _dispatch_mode_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="mode_prompt")

    def _dispatch_slide_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="slide_prompt")

    def _dispatch_set_mode_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="set_mode")

    def _dispatch_cycle_mode_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="cycle_mode")

    def _dispatch_auto_organize_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="auto_organize_prompt")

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

    def _dispatch_organize_files_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_files")

    def _dispatch_organize_file_prompt_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_file_prompt")

    def _dispatch_organize_file_handoff_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="organize_file_handoff")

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

    def _dispatch_recovery_report_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="recovery_report")

    def _dispatch_recovery_action_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="recovery_action")

    def _dispatch_recovery_clear_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="recovery_clear")

    def _dispatch_run_command_payload(self, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
        return self._dispatch_job(payload, action="run_command")
