"""Module: @role: Studioタブ紐づけUIの自動整理メニュー向けCSS・DOM要素構築・イベントリスナー登録のアセットを読み込む。"""
from .client_scripts import load_client_asset, load_client_script, render_client_script

def format_css_as_js_array_entries(css_text: str) -> str:
    """CSSテキストの各行をシングルクォートのJS文字列配列要素へ変換する。"""
    normalized = css_text.replace("\r\n", "\n").replace("\r", "\n")
    entries: list[str] = []
    # Unicode行区切りを誤分割せず確実にエスケープする
    for raw_line in normalized.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        escaped = (
            line.replace("\\", "\\\\")
            .replace("'", "\\'")
            .replace("\u2028", "\\u2028")
            .replace("\u2029", "\\u2029")
        )
        entries.append(f"      '{escaped}',")
    return "\n".join(entries)

def build_tab_binding_candidates_css() -> str:
    """自動整理メニュー内の候補一覧・チェックボックス・一括選択操作用CSSを返す。"""
    return load_client_asset("tab_binding/candidates.css")

def build_tab_binding_candidates_css_js() -> str:
    """自動整理メニュー内の候補一覧・チェックボックス・一括選択操作用CSS定義文字列を返す。"""
    return render_client_script(
        "tab_binding/candidates_css.js",
        {
            "__TAB_BINDING_CANDIDATES_CSS_ENTRIES__": format_css_as_js_array_entries(
                build_tab_binding_candidates_css()
            )
        },
    )

def build_tab_binding_candidates_elements_js() -> str:
    """自動整理メニューおよび分割・階層整理候補セクションのDOM要素構築JSコードを返す。"""
    return load_client_script("tab_binding/candidates_elements.js")

def build_tab_binding_candidates_handlers_js() -> str:
    """自動整理メニューの一括選択・再読込ボタンのイベントリスナー登録JSコードを返す。"""
    return load_client_script("tab_binding/candidates_handlers.js")
