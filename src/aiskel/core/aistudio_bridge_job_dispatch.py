"""Module: @role: AiskelBridgeServerのジョブキュー投入およびアクションディスパッチ用ミックスインを提供する。"""
from typing import Any, Dict, List, Tuple

from .aistudio_bridge_execution import normalize_incoming_commands
from .aistudio_bridge_runtime import dispatch_bridge_job, execute_bridge_action
from .aistudio_bridge_types import BridgeExecutionResult, resolve_target_title_keywords

class BridgeServerJobDispatchMixin:
    """AiskelBridgeServerの内部ジョブキュー投入および実行ディスパッチメソッド群を提供する。"""

    def _resolve_target_title_keywords(self, payload: Dict[str, object]) -> Tuple[str, ...]:
        return resolve_target_title_keywords(self._binding_manager, payload)

    def _normalize_incoming_commands(self, payload: Dict[str, object]) -> List[str]:
        return normalize_incoming_commands(payload)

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
