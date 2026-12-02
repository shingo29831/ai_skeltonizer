"""Module: @role: ブラウザ上で実行するクライアントJavaScriptファイル群を読み込むユーティリティを提供する。"""
from importlib.resources import files

def load_client_script(relative_path: str) -> str:
    """client_scripts配下の相対パスを指定してUTF-8のJSソース文字列を読み込む。"""
    normalized = relative_path.strip().lstrip("/")
    target = files("aiskel.core.client_scripts")
    for part in normalized.split("/"):
        if part:
            target = target.joinpath(part)
    return target.read_text(encoding="utf-8")
