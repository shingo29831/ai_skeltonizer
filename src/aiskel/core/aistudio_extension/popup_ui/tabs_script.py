"""Module: @role: 拡張機能ポップアップのAI Studioタブ一覧描画およびタブ個別操作アクションのJSスニペットを生成する。"""

from aiskel.core.client_scripts import load_extension_script

def build_popup_tabs_js() -> str:
    """AI Studioタブ一覧のカード描画と紐づけ・プロンプト挿入・再検証・設定推論操作JSを返す。"""
    return load_extension_script("popup_tabs.js")
