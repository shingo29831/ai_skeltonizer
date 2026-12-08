"""Module: @role: タブ紐づけUIコントローラ構築・トランスポート通知リスナー登録・定期ポーリング開始のクライアントJavaScriptを生成する。"""

from aiskel.core.client_scripts import load_client_script

def build_monitor_binding_events_js() -> str:
    """バインドUIコントローラのイベント接続・トランスポート受信・状態ポーリング開始JSコード群を返す。"""
    return load_client_script("monitor_binding/events.js")
