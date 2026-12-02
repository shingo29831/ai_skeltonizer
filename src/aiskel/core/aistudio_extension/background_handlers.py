"""Module: @role: 拡張機能Background Service Workerのタブ紐づけ・引き継ぎ制御メッセージハンドラJSスニペットを生成する。"""

from aiskel.core.client_scripts import load_extension_script

def build_background_binding_handlers_js() -> str:
    """タブ紐づけ・解除・一覧・フォーカス・新規タブ起動のメッセージハンドラJSを返す。"""
    return load_extension_script("background_binding_handlers.js")

def build_background_handoff_handlers_js() -> str:
    """パッチ/分割引き継ぎの新規タブ生成・取得・完了通知のメッセージハンドラJSを返す。"""
    return load_extension_script("background_handoff_handlers.js")
