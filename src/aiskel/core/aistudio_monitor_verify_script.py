"""Module: @role: Google AI Studioの応答検証実行および手動再検証制御を行うクライアントJavaScriptコードを生成する。"""

from .aistudio_monitor_turn_cleanup_script import build_monitor_turn_cleanup_js
from .aistudio_monitor_verify_execute_script import build_monitor_verify_execute_js
from .aistudio_monitor_verify_reverify_script import build_monitor_verify_reverify_js

def build_monitor_verify_js() -> str:
    """推論完了時の応答検証ディスパッチおよび手動再検証(reverify)のJSコードを生成する。"""
    turn_cleanup_js = build_monitor_turn_cleanup_js()
    verify_execute_js = build_monitor_verify_execute_js()
    reverify_js = build_monitor_verify_reverify_js()
    return f"{turn_cleanup_js}{verify_execute_js}{reverify_js}"
