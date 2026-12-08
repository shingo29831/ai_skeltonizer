"""Module: @role: ブラウザ側での自動階層整理適用後の再スキャン・停滞判定・次ディレクトリ進行のJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_auto_organize_advance_js() -> str:
    """自動階層整理のパッチ適用後再スキャンおよび次対象への進行を行うJS関数を返す。"""
    return load_client_script("auto_organize/advance.js")
