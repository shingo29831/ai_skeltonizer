"""Module: @role: 新規タブでの引き継ぎ取得・貼り付け・自動Run起動のクライアントJavaScriptを生成する。"""

from ..client_scripts import load_client_script

def build_handoff_claim_js() -> str:
    """新規タブ遷移時の引き継ぎclaim・貼り付け待機・自動RunスケジュールのJSコード群を返す。"""
    return load_client_script("handoff/session_claim.js")
