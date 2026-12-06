"""Module: @role: ブラウザ上で実行するクライアントアセット（HTML/CSS/JS）を読み込むユーティリティを提供する。"""
from collections.abc import Mapping
from importlib.resources import files
import re
from typing import Optional

EXTENSION_SCRIPTS_DIR = "extension"
EXTENSION_ASSETS_DIR = EXTENSION_SCRIPTS_DIR

__all__ = [
    "EXTENSION_ASSETS_DIR",
    "EXTENSION_SCRIPTS_DIR",
    "load_client_asset",
    "load_client_script",
    "load_extension_asset",
    "load_extension_css",
    "load_extension_html",
    "load_extension_script",
    "render_client_asset",
    "render_client_script",
]

def _normalize_relative_path(relative_path: str) -> list[str]:
    # OS差異と親ディレクトリ参照によるパッケージ外アクセスを防ぐ
    normalized = relative_path.strip().replace("\\", "/").lstrip("/")
    parts = [part for part in normalized.split("/") if part and part != "."]
    if not parts or any(part == ".." for part in parts):
        raise ValueError(f"Invalid client asset path: {relative_path!r}")
    return parts

def load_client_asset(relative_path: str) -> str:
    """client_scripts配下の相対パスを指定してUTF-8のアセット（HTML/CSS/JS等）を読み込む。"""
    target = files("aiskel.core.client_scripts")
    for part in _normalize_relative_path(relative_path):
        target = target.joinpath(part)
    return target.read_text(encoding="utf-8")

def render_client_asset(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts配下のアセットを読み込み、プレースホルダ置換を適用して返す。"""
    content = load_client_asset(relative_path)
    if not replacements:
        return content
    valid_replacements = {key: value for key, value in replacements.items() if key}
    if not valid_replacements:
        return content
    # 置換値内の再置換と短縮キーの部分一致を防ぐため最長一致1パスで置換
    ordered_keys = sorted(valid_replacements.keys(), key=len, reverse=True)
    pattern = re.compile("|".join(re.escape(key) for key in ordered_keys))
    return pattern.sub(lambda match: valid_replacements[match.group(0)], content)

def load_extension_asset(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts/extension配下の拡張機能向けアセット（HTML/CSS/JS）を読み込み置換して返す。"""
    parts = _normalize_relative_path(relative_path)
    return render_client_asset(f"{EXTENSION_ASSETS_DIR}/{'/'.join(parts)}", replacements=replacements)

def load_extension_html(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts/extension配下の拡張機能向けHTMLファイルを読み込み、必要に応じ置換して返す。"""
    return load_extension_asset(relative_path, replacements=replacements)

def load_extension_css(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts/extension配下の拡張機能向けCSSファイルを読み込み、必要に応じ置換して返す。"""
    return load_extension_asset(relative_path, replacements=replacements)

def load_client_script(relative_path: str) -> str:
    """client_scripts配下の相対パスを指定してUTF-8のJSソース文字列を読み込む。"""
    return load_client_asset(relative_path)

def render_client_script(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts配下のJSファイルを読み込み、プレースホルダ置換を適用して返す。"""
    return render_client_asset(relative_path, replacements=replacements)

def load_extension_script(
    relative_path: str,
    replacements: Optional[Mapping[str, str]] = None,
) -> str:
    """client_scripts/extension配下の拡張機能向けJSファイルを読み込み、必要に応じ置換して返す。"""
    return load_extension_asset(relative_path, replacements=replacements)
