"""Module: @role: Google AI Studioの手動再検証(reverify)および実行中ビジー判定を行うクライアントJavaScriptコードを生成する。"""

from .client_scripts import load_client_script

def build_monitor_verify_reverify_js() -> str:
    """手動再検証時のビジー判定および再検証起動(reverifyLatestResponse)のJSコードを生成する。"""
    return "\n".join(
        [
            load_client_script("monitor/verify_reverify_site.js"),
            load_client_script("monitor/verify_reverify.js"),
        ]
    )
