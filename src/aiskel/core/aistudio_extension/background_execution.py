"""Module: @role: 拡張機能Background Service Workerの実行状態追跡・マージ・バッジ表示・タイマー制御JSスニペットを生成する。"""

from aiskel.core.client_scripts import load_extension_script

def build_background_execution_js() -> str:
    """ローカル/ブリッジ実行状態の正規化・統合・ツールバーバッジ更新・通知制御のJSコード群を返す。"""
    return load_extension_script("background_execution.js")
