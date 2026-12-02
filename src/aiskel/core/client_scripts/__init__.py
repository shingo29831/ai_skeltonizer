"""Module: @role: ブラウザ上で実行するクライアントJavaScriptファイル群を読み込むユーティリティを提供する。"""
from collections.abc import Mapping
from importlib.resources import files
import re
from typing import Optional

EXTENSION_SCRIPTS_DIR = "extension"

def load_client_script(relative_path: str) -> str:
    """client_scripts配下の相対パスを指定してUTF-8のJSソース文字列を読み込む。"""
    normalized = relative_path.strip().lstrip("/")
    target = files("aiskel.core.client_scripts")
    for part in normalized.split("/"):
        if part:
            target = target.joinpath(part)
    return target.read_text(encoding="utf-8")

def render_client_script(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts配下のJSファイルを読み込み、プレースホルダ置換を適用して返す。"""
    script = load_client_script(relative_path)
    if not replacements:
        return script
    valid_replacements = {key: value for key, value in replacements.items() if key}
    if not valid_replacements:
        return script
    # 置換値内の再置換と短縮キーの部分一致を防ぐため最長一致1パスで置換
    ordered_keys = sorted(valid_replacements.keys(), key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(key) for key in ordered_keys))
    return pattern.sub(lambda match: valid_replacements[match.group(0)], script)

def load_extension_script(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts/extension配下の拡張機能向けJSファイルを読み込み、必要に応じ置換して返す。"""
    normalized = relative_path.strip().lstrip("/")
    return render_client_script(f"{EXTENSION_SCRIPTS_DIR}/{normalized}", replacements=replacements)
