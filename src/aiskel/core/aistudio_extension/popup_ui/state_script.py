"""Module: @role: 拡張機能ポップアップのDOM参照・実行状態バナー・メッセージ通信ヘルパーのJSスニペットを生成する。"""
import json

from aiskel.core.client_scripts import load_extension_script

ALLOW_REORGANIZE_STORAGE_KEY = "aiskel_allow_reorganize"
ALLOW_REORGANIZE_DIRTY_KEY = "aiskel_allow_reorganize_dirty"

def build_popup_state_js() -> str:
    """DOM要素参照・状態変数・コマンド実行バナー表示・Runtime通信ヘルパーJSを返す。"""
    reorg_storage_key_literal = json.dumps(ALLOW_REORGANIZE_STORAGE_KEY)
    reorg_dirty_key_literal = json.dumps(ALLOW_REORGANIZE_DIRTY_KEY)
    return load_extension_script(
        "popup_state.js",
        replacements={
            "__ALLOW_REORGANIZE_STORAGE_KEY__": reorg_storage_key_literal,
            "__ALLOW_REORGANIZE_DIRTY_KEY__": reorg_dirty_key_literal,
        },
    )
