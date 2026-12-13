"""Module: @role: Google AI Studio監視用Manifest V3生成・拡張機能出力および関連モジュールの公開ファサードを提供する。"""
import json
import os
from pathlib import Path
from typing import Any, Dict, Optional, Set, Tuple

from .background import build_background_js
from .network import (
    BRIDGE_CONFIG_FILENAME,
    _remove_symlink_safely,
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    EXTENSION_DIR_NAME,
    EXTENSION_VERSION,
    FIREFOX_DIR_SUFFIX,
    TOKEN_FILENAME,
    build_bridge_config_json,
    format_host_for_url,
    get_default_extension_dir,
    get_extension_source_dir,
    get_firefox_extension_dir,
    is_loopback_host,
    load_or_create_bridge_token,
    normalize_bind_host,
    resolve_client_host,
)
from .scripts import build_content_js, build_userscript_js
from .ui import (
    build_extension_binding_transport_js,
    build_extension_handoff_transport_js,
    build_options_css,
    build_options_html,
    build_options_js,
    build_popup_html,
    build_popup_js,
    build_userscript_binding_transport_js,
    build_userscript_handoff_transport_js,
)
from ..aistudio_monitor_script import build_monitor_core_js

FIREFOX_GECKO_ID_PREFIX = "aiskel-aistudio-bridge"
FIREFOX_MIN_VERSION = "112.0"

__all__ = [
    "BRIDGE_CONFIG_FILENAME",
    "DEFAULT_BRIDGE_HOST",
    "DEFAULT_BRIDGE_PORT",
    "EXTENSION_DIR_NAME",
    "EXTENSION_VERSION",
    "FIREFOX_DIR_SUFFIX",
    "FIREFOX_GECKO_ID_PREFIX",
    "FIREFOX_MIN_VERSION",
    "TOKEN_FILENAME",
    "build_background_js",
    "build_bridge_config_json",
    "build_content_js",
    "build_extension_binding_transport_js",
    "build_extension_handoff_transport_js",
    "build_manifest_json",
    "build_monitor_core_js",
    "build_options_css",
    "build_options_html",
    "build_options_js",
    "build_popup_html",
    "build_popup_js",
    "build_userscript_binding_transport_js",
    "build_userscript_handoff_transport_js",
    "build_userscript_js",
    "export_browser_extension",
    "format_host_for_url",
    "get_default_extension_dir",
    "get_extension_source_dir",
    "get_firefox_extension_dir",
    "is_loopback_host",
    "load_or_create_bridge_token",
    "normalize_bind_host",
    "resolve_client_host",
]

def _normalize_browser_target(browser: str) -> str:
    normalized = (browser or "").strip().lower()
    if normalized in ("chrome", "chromium", "edge"):
        return "chrome"
    if normalized == "firefox":
        return "firefox"
    raise ValueError(f"未対応のブラウザ種別です: {browser}")


def build_manifest_json(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    browser: str = "chrome",
) -> str:
    """Google AI Studio監視用のManifest V3マニフェストをブラウザ種別に応じて生成する。"""
    target_browser = _normalize_browser_target(browser)
    url_host = format_host_for_url(resolve_client_host(host))
    normalized_port = int(port)
    name_suffix = "" if normalized_port == DEFAULT_BRIDGE_PORT else f" (:{normalized_port})"
    manifest: Dict[str, Any] = {
        "manifest_version": 3,
        "name": f"aiskel AI Studio Auto-Runner{name_suffix}",
        "version": EXTENSION_VERSION,
        "description": "Google AI Studio / Gemini の対象タブをVSCodeと紐づけ、応答内の aiskel c コマンドをローカルのaiskelブリッジへ送信して自動実行します。",
        "permissions": ["tabs", "storage"],
        "host_permissions": [
            f"http://{url_host}:{normalized_port}/*",
        ],
        "action": {
            "default_title": f"aiskel AI Studio Bridge{name_suffix}",
            "default_popup": "popup.html",
        },
    }
    if target_browser == "firefox":
        # Firefoxでtabs.create({ cookieStoreId })を維持するためcookies権限を付与
        manifest["permissions"] = ["tabs", "cookies", "storage"]
        addon_id = (
            f"{FIREFOX_GECKO_ID_PREFIX}@aiskel.local"
            if normalized_port == DEFAULT_BRIDGE_PORT
            else f"{FIREFOX_GECKO_ID_PREFIX}-{normalized_port}@aiskel.local"
        )
        # Firefox 140未満のエラー回避のためdata_collection_permissionsは含めず、IDと最小バージョンのみ宣言
        manifest["browser_specific_settings"] = {
            "gecko": {
                "id": addon_id,
                "strict_min_version": FIREFOX_MIN_VERSION,
            }
        }
        # MV3デフォルトCSPのupgrade-insecure-requestsによるローカルhttp://通信のhttps://昇格を防止
        manifest["content_security_policy"] = {
            "extension_pages": "script-src 'self'; object-src 'self';"
        }
        manifest["options_ui"] = {
            "page": "options.html",
            "open_in_tab": True,
        }
        manifest["background"] = {
            "scripts": ["background.js"],
            "type": "module",
        }
    else:
        manifest["options_page"] = "options.html"
        manifest["background"] = {
            "service_worker": "background.js",
            "type": "module",
        }
    manifest["content_scripts"] = [
        {
            "matches": [
                "https://aistudio.google.com/*",
                "https://gemini.google.com/*",
            ],
            "js": ["content.js"],
            "run_at": "document_idle",
        }
    ]
    return json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"

_DYNAMIC_EXTENSION_FILES = frozenset({
    "manifest.json",
    BRIDGE_CONFIG_FILENAME,
    TOKEN_FILENAME,
})
_IGNORED_ASSET_NAMES = frozenset({
    ".DS_Store",
    "Thumbs.db",
    "__pycache__",
})

def _ensure_safe_parent_dir(file_path: Path, root_dir: Optional[Path] = None) -> bool:
    """出力先の親ディレクトリ群のシンボリックリンクを解除し、ルート配下の実ディレクトリを保証する。"""
    changed = False
    if root_dir is not None:
        rel_parent = file_path.parent.relative_to(root_dir)
        current = root_dir
        for part in rel_parent.parts:
            current = current / part
            # 親ディレクトリsymlink経由の出力先外書込と後続cleanup削除を防止
            if current.is_symlink():
                _remove_symlink_safely(current)
                changed = True
            current.mkdir(exist_ok=True)
        file_path.parent.resolve().relative_to(root_dir)
        return changed
    file_path.parent.mkdir(parents=True, exist_ok=True)
    return changed

def _write_if_changed(
    file_path: Path,
    content: str,
    *,
    mode: Optional[int] = None,
    root_dir: Optional[Path] = None,
) -> bool:
    parent_changed = _ensure_safe_parent_dir(file_path, root_dir=root_dir)
    # 既存シンボリックリンク経由の外部上書きを防ぐためリンクを解除してから書き込む
    if file_path.is_symlink():
        _remove_symlink_safely(file_path)
    elif file_path.exists():
        try:
            if file_path.read_text(encoding="utf-8") == content:
                return parent_changed
        except OSError:
            pass
    file_path.write_text(content, encoding="utf-8")
    if mode is not None:
        try:
            os.chmod(file_path, mode)
        except OSError:
            pass
    return True

def _copy_file_if_changed(
    src_path: Path,
    dst_path: Path,
    *,
    root_dir: Optional[Path] = None,
) -> bool:
    src_bytes = src_path.read_bytes()
    parent_changed = _ensure_safe_parent_dir(dst_path, root_dir=root_dir)
    # 既存シンボリックリンク経由の外部上書きを防ぐためリンクを解除してから書き込む
    if dst_path.is_symlink():
        _remove_symlink_safely(dst_path)
    elif dst_path.is_file():
        try:
            if dst_path.read_bytes() == src_bytes:
                return parent_changed
        except OSError:
            pass
    dst_path.write_bytes(src_bytes)
    return True

def _should_skip_static_asset(rel_path: Path) -> bool:
    if any(part in _IGNORED_ASSET_NAMES or part.endswith((".pyc", ".pyo")) for part in rel_path.parts):
        return True
    if len(rel_path.parts) == 1 and rel_path.name in _DYNAMIC_EXTENSION_FILES:
        return True
    return False

def export_browser_extension(
    target_dir: Path,
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
    browser: str = "chrome",
    source_dir: Optional[Path] = None,
) -> Tuple[Path, bool]:
    """指定ブラウザ向けManifest V3拡張機能一式を静的アセットコピーと動的設定生成で出力し、(出力ディレクトリ, 内容変更有無)を返す。"""
    target_browser = _normalize_browser_target(browser)
    ext_source_dir = get_extension_source_dir(source_dir)
    resolved_dir = target_dir.resolve()
    resolved_dir.mkdir(parents=True, exist_ok=True)
    changed = False
    expected_rel_paths: Set[Path] = set()

    for src_item in sorted(ext_source_dir.rglob("*")):
        if not src_item.is_file():
            continue
        # ソースディレクトリ外を指すシンボリックリンクの誤コピーを防止
        try:
            src_item.resolve().relative_to(ext_source_dir)
        except (ValueError, OSError):
            continue
        rel_path = src_item.relative_to(ext_source_dir)
        if _should_skip_static_asset(rel_path):
            continue
        expected_rel_paths.add(rel_path)
        changed |= _copy_file_if_changed(src_item, resolved_dir / rel_path, root_dir=resolved_dir)

    expected_rel_paths.add(Path("manifest.json"))
    changed |= _write_if_changed(
        resolved_dir / "manifest.json",
        build_manifest_json(host=host, port=port, browser=target_browser),
        root_dir=resolved_dir,
    )

    expected_rel_paths.add(Path(BRIDGE_CONFIG_FILENAME))
    changed |= _write_if_changed(
        resolved_dir / BRIDGE_CONFIG_FILENAME,
        build_bridge_config_json(host=host, port=port, token=token),
        root_dir=resolved_dir,
    )

    # トークン未指定時は古い認証トークンファイルが残存して設定と不整合になるのを防ぐ
    cleaned_token = token.strip() if isinstance(token, str) else ""
    if cleaned_token:
        expected_rel_paths.add(Path(TOKEN_FILENAME))
        changed |= _write_if_changed(
            resolved_dir / TOKEN_FILENAME,
            cleaned_token + "\n",
            mode=0o600,
            root_dir=resolved_dir,
        )

    # ソース側で削除された旧静的ファイルを出力先から除去
    for existing_item in sorted(resolved_dir.rglob("*"), reverse=True):
        rel_existing = existing_item.relative_to(resolved_dir)
        if existing_item.is_symlink() and rel_existing not in expected_rel_paths:
            try:
                _remove_symlink_safely(existing_item)
                changed = True
            except OSError:
                pass
        elif existing_item.is_file() and rel_existing not in expected_rel_paths:
            try:
                existing_item.unlink()
                changed = True
            except OSError:
                pass
        elif existing_item.is_dir():
            try:
                if not any(existing_item.iterdir()):
                    existing_item.rmdir()
                    changed = True
            except OSError:
                pass

    return resolved_dir, changed
