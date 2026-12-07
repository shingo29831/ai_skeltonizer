"""Module: @role: 拡張機能ポップアップの自動タブ設定・任意コマンド実行・全体更新およびイベント登録のJSスニペットを生成する。"""

from aiskel.core.client_scripts import load_extension_script

def build_popup_controls_js() -> str:
    """自動新タブ上限更新・自動整理・カスタムコマンド実行・全体リフレッシュ・DOM/Runtimeリスナー登録JSを返す。"""
    return (
        load_extension_script("popup_controls.js")
        + "\n"
        + load_extension_script("popup_auto_organize_controls.js")
        + "\n"
        + load_extension_script("popup_auto_version_controls.js")
        + "\n"
        + load_extension_script("popup_events.js")
    )
