"""Module: @role: 拡張機能Background Service Workerのコマンド実行・プロンプト取得・タブ転送メッセージハンドラJSスニペットを生成する。"""

from aiskel.core.client_scripts import load_extension_script

def build_background_command_handlers_js() -> str:
    """コマンド実行・状態取得・プロンプト取得・設定変更・タブ操作中継のメッセージハンドラJSを返す。"""
    return (
        load_extension_script("background_command_handlers.js")
        + "\n"
        + load_extension_script("background_mode_reorg_handlers.js")
        + "\n"
        + load_extension_script("background_prompt_handlers.js")
        + "\n"
        + load_extension_script("background_auto_version_handlers.js")
        + "\n"
        + load_extension_script("background_config_handlers.js")
    )
