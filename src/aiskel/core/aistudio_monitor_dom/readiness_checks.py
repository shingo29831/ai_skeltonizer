"""Module: @role: Google AI Studio / Geminiの認証・アカウント確定・モデル選択・初期ロード診断のJSヘルパー群を生成する。"""

from ..client_scripts import load_client_script

def build_monitor_dom_readiness_checks_js() -> str:
    """認証・アカウント確定・モデル読込・初期化を診断するJSヘルパー関数群を返す。"""
    return (
        load_client_script("monitor_dom/readiness_auth.js").rstrip("\n")
        + "\n\n"
        + load_client_script("monitor_dom/readiness_model_loader.js").rstrip("\n")
        + "\n\n"
    )
