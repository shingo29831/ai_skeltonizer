"""Module: @role: Studioタブ紐づけUIの自動整理対象候補の状態管理・描画のJSファイルを読み込む。"""
from .client_scripts import load_client_script

def build_tab_binding_candidates_state_js() -> str:
    """自動整理対象候補の状態管理・リストDOM再構築・一括選択・取得関数のJSコードを返す。"""
    return load_client_script("tab_binding/candidates_state.js")

def build_tab_binding_candidates_render_js() -> str:
    """ポーリング再描画時に候補選択状態を維持しつつプロジェクト切替時のみリセットするJSコードを返す。"""
    return load_client_script("tab_binding/candidates_render.js")
