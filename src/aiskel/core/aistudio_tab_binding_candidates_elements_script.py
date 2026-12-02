"""Module: @role: Studioタブ紐づけUIの自動整理メニュー向けCSS・DOM要素構築・イベントリスナー登録のJSファイルを読み込む。"""
from .client_scripts import load_client_script

def build_tab_binding_candidates_css_js() -> str:
    """自動整理メニュー内の候補一覧・チェックボックス・一括選択操作用CSS定義文字列を返す。"""
    return load_client_script("tab_binding/candidates_css.js")

def build_tab_binding_candidates_elements_js() -> str:
    """自動整理メニューおよび分割・階層整理候補セクションのDOM要素構築JSコードを返す。"""
    return load_client_script("tab_binding/candidates_elements.js")

def build_tab_binding_candidates_handlers_js() -> str:
    """自動整理メニューの一括選択・再読込ボタンのイベントリスナー登録JSコードを返す。"""
    return load_client_script("tab_binding/candidates_handlers.js")
