"""Module: @role: Google AI Studioの推論サイクル監視・完了確定・DOM MutationObserver制御を行うクライアントJavaScript生成の公開ファサードを提供する。"""

from .aistudio_monitor_lifecycle_cycle_script import build_monitor_lifecycle_cycle_js
from .aistudio_monitor_lifecycle_observer_script import build_monitor_lifecycle_observer_js
from .aistudio_monitor_run_prompt_script import build_monitor_run_prompt_js
from .aistudio_monitor_verify_script import build_monitor_verify_js

def build_monitor_lifecycle_js() -> str:
    """推論サイクル管理・応答変化検知・イベントリスナー・MutationObserver起動処理のJSコードを生成する。"""
    run_prompt_js = build_monitor_run_prompt_js()
    verify_js = build_monitor_verify_js()
    cycle_js = build_monitor_lifecycle_cycle_js()
    observer_js = build_monitor_lifecycle_observer_js()
    return f"{run_prompt_js}{verify_js}{cycle_js}{observer_js}"
