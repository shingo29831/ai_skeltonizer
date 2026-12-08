"""Module: @role: ローカルブリッジ接続先のホスト正規化・URL整形・ループバック判定および出力先・認証トークン管理を担当する。"""
from importlib.resources import files
import ipaddress
import json
import os
import secrets
import site
import sys
import sysconfig
from pathlib import Path
from typing import Any, Dict, List, Optional, Set, Union

from aiskel.core.client_scripts import load_extension_asset

DEFAULT_BRIDGE_HOST = "127.0.0.1"
DEFAULT_BRIDGE_PORT = 18765
EXTENSION_DIR_NAME = "aistudio_bridge"
EXTENSION_VERSION = "1.3.0"
FIREFOX_DIR_SUFFIX = "_firefox"
TOKEN_FILENAME = ".bridge_token"
BRIDGE_CONFIG_FILENAME = "bridge_config.json"

def _parse_ip_without_zone(raw_host: str) -> Optional[Union[ipaddress.IPv4Address, ipaddress.IPv6Address]]:
    """IPリテラルを解析し、ブラウザURLで非対応のIPv6ゾーンID(%...)を拒否する。"""
    try:
        addr = ipaddress.ip_address(raw_host)
    except ValueError:
        return None
    if isinstance(addr, ipaddress.IPv6Address) and getattr(addr, "scope_id", None):
        raise ValueError(f"IPv6ゾーンID付きホストはブラウザ連携URLでサポートされていません: {raw_host}")
    return addr

def normalize_bind_host(host: str) -> str:
    """ソケットbind用にIPv6角括弧を除去し、IPリテラルの表記ゆれを正規化する。"""
    normalized = (host or "").strip()
    if not normalized:
        return ""
    if normalized.startswith("[") and normalized.endswith("]"):
        inner = normalized[1:-1].strip()
        addr = _parse_ip_without_zone(inner)
        if isinstance(addr, ipaddress.IPv6Address):
            return addr.compressed
        return normalized
    addr = _parse_ip_without_zone(normalized)
    if addr is not None:
        return addr.compressed
    return normalized

def format_host_for_url(host: str) -> str:
    """URLホスト部用にIPv6リテラルをRFC 3986準拠の角括弧付きへ整形する。"""
    unwrapped = normalize_bind_host(host)
    if not unwrapped:
        return unwrapped
    addr = _parse_ip_without_zone(unwrapped)
    if isinstance(addr, ipaddress.IPv6Address):
        return f"[{addr.compressed}]"
    return unwrapped

def resolve_client_host(bind_host: str) -> str:
    """ワイルドカード待受ホストをブラウザ接続可能なループバックIPへ変換する。"""
    normalized = normalize_bind_host(bind_host)
    if not normalized:
        return "127.0.0.1"
    addr = _parse_ip_without_zone(normalized)
    if addr is not None:
        if addr.is_unspecified:
            # IPV6_V6ONLY環境でのlocalhost→127.0.0.1解決失敗を防ぐためIPv6は::1へ変換
            return "::1" if isinstance(addr, ipaddress.IPv6Address) else "127.0.0.1"
        return addr.compressed
    return normalized

def is_loopback_host(host: str) -> bool:
    """指定ホストがIPv4/IPv6の表記ゆれを含めループバックに該当するか判定する。"""
    normalized = normalize_bind_host(host)
    if normalized.lower() == "localhost":
        return True
    addr = _parse_ip_without_zone(normalized)
    return bool(addr is not None and addr.is_loopback)

def get_default_extension_dir(
    port: int = DEFAULT_BRIDGE_PORT,
    home_dir: Optional[Path] = None,
) -> Path:
    """ポート競合を避ける拡張機能ファイルのデフォルト出力先パスを返す。"""
    base = home_dir if home_dir is not None else Path.home()
    normalized_port = int(port)
    dir_name = EXTENSION_DIR_NAME if normalized_port == DEFAULT_BRIDGE_PORT else f"{EXTENSION_DIR_NAME}_{normalized_port}"
    return base / ".aiskel" / "extensions" / dir_name

def get_firefox_extension_dir(extension_dir: Path) -> Path:
    """Chrome/Edge用拡張ディレクトリに対応するFirefox用拡張ディレクトリパスを返す。"""
    resolved = extension_dir.resolve()
    if not resolved.name:
        return resolved / "firefox"
    return resolved.parent / f"{resolved.name}{FIREFOX_DIR_SUFFIX}"

def get_extension_source_dir(source_dir: Optional[Path] = None) -> Path:
    """静的ファイルコピー元となるブラウザ拡張機能ソースディレクトリを解決する。"""
    if source_dir is not None:
        resolved = source_dir.resolve()
        if not resolved.is_dir():
            raise FileNotFoundError(f"拡張機能ソースディレクトリが見つかりません: {resolved}")
        return resolved

    candidates: List[Path] = []
    current = Path(__file__).resolve()
    for parent in current.parents:
        candidates.append(parent / "extensions" / EXTENSION_DIR_NAME)

    try:
        pkg_root = Path(str(files("aiskel"))).resolve()
        for base in (pkg_root, *pkg_root.parents):
            candidates.append(base / "extensions" / EXTENSION_DIR_NAME)
    except Exception:
        pass

    # wheel/user/venvインストール環境のdata-files配置先(share/aiskel/extensions/...)も探索
    data_roots = [Path(sys.prefix)]
    base_prefix = getattr(sys, "base_prefix", None)
    if base_prefix and base_prefix != sys.prefix:
        data_roots.append(Path(base_prefix))
    try:
        sc_data = sysconfig.get_path("data")
        if sc_data:
            data_roots.append(Path(sc_data))
    except Exception:
        pass
    try:
        user_base = site.getuserbase()
        if user_base:
            data_roots.append(Path(user_base))
    except Exception:
        pass
    for root in data_roots:
        candidates.append(root / "share" / "aiskel" / "extensions" / EXTENSION_DIR_NAME)

    seen: Set[Path] = set()
    for candidate in candidates:
        try:
            resolved_candidate = candidate.resolve()
        except OSError:
            continue
        if resolved_candidate in seen:
            continue
        seen.add(resolved_candidate)
        # 空ディレクトリ誤認や権限エラー中断を防ぎ有効な静的アセット群のみ採用
        try:
            if resolved_candidate.is_dir() and any(resolved_candidate.iterdir()):
                return resolved_candidate
        except OSError:
            continue

    raise FileNotFoundError(f"拡張機能ソースディレクトリ(extensions/{EXTENSION_DIR_NAME})が見つかりません")

def read_extension_source_asset(
    relative_path: str,
    source_dir: Optional[Path] = None,
    *,
    allow_package_fallback: bool = True,
) -> str:
    """静的ソースディレクトリ(extensions/aistudio_bridge)からアセット文字列を読み込む。"""
    normalized = relative_path.strip().replace("\\", "/").lstrip("/")
    parts = [part for part in normalized.split("/") if part and part != "."]
    # 親参照・ドライブ指定・NUL文字によるルート外アクセスを事前に遮断
    if not parts or any(part == ".." or ":" in part or "\x00" in part for part in parts):
        raise ValueError(f"不正な拡張機能アセットパスです: {relative_path!r}")
    try:
        base_dir = get_extension_source_dir(source_dir)
    except FileNotFoundError:
        if source_dir is not None or not allow_package_fallback:
            raise
        return load_extension_asset("/".join(parts))

    target = (base_dir / Path(*parts)).resolve()
    try:
        target.relative_to(base_dir)
    except ValueError as exc:
        raise ValueError(f"拡張機能ソースディレクトリ外への参照は許可されていません: {relative_path!r}") from exc

    if target.is_file():
        return target.read_text(encoding="utf-8")
    if source_dir is not None or not allow_package_fallback:
        raise FileNotFoundError(f"拡張機能アセットが見つかりません: {target}")
    return load_extension_asset("/".join(parts))

def build_bridge_config_json(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """拡張機能Runtimeが読み込む動的ブリッジ接続設定(bridge_config.json)を生成する。"""
    client_host = resolve_client_host(host)
    url_host = format_host_for_url(client_host)
    normalized_port = int(port)
    name_suffix = "" if normalized_port == DEFAULT_BRIDGE_PORT else f" (:{normalized_port})"
    config: Dict[str, Any] = {
        "bridgeHost": client_host,
        "bridgePort": normalized_port,
        "bridgeBaseUrl": f"http://{url_host}:{normalized_port}",
        "bridgeToken": token.strip() if isinstance(token, str) else "",
        "baseActionTitle": f"aiskel AI Studio Bridge{name_suffix}",
    }
    return json.dumps(config, indent=2, ensure_ascii=False) + "\n"

def _remove_symlink_safely(path: Path) -> None:
    """シンボリックリンクを安全に解除する（Windowsのディレクトリリンクにも対応）。"""
    try:
        path.unlink()
    except OSError:
        # Windowsのディレクトリシンボリックリンクはunlink失敗時にrmdirで安全除去
        if path.is_symlink() and path.is_dir():
            path.rmdir()
        else:
            raise

def _write_token_file(token_path: Path, token_value: str) -> None:
    content = token_value + "\n"
    # 既存シンボリックリンク経由の外部上書きとchmod波及を防止
    if token_path.is_symlink():
        _remove_symlink_safely(token_path)
    elif token_path.is_file():
        try:
            if token_path.read_text(encoding="utf-8") == content:
                return
        except OSError:
            pass
    token_path.write_text(content, encoding="utf-8")
    try:
        os.chmod(token_path, 0o600)
    except OSError:
        pass

def load_or_create_bridge_token(
    extension_dir: Path,
    explicit_token: Optional[str] = None,
) -> str:
    """明示トークンまたは拡張ディレクトリに永続化されたランダム認証トークンを返す。"""
    resolved_dir = extension_dir.resolve()
    resolved_dir.mkdir(parents=True, exist_ok=True)
    token_path = resolved_dir / TOKEN_FILENAME

    # 既存シンボリックリンク経由の外部ファイル誤読込・誤上書きを防止
    if token_path.is_symlink():
        _remove_symlink_safely(token_path)

    # 次回--token省略起動時の不整合を防ぐため明示トークンも永続化
    if explicit_token is not None and explicit_token.strip():
        cleaned = explicit_token.strip()
        _write_token_file(token_path, cleaned)
        return cleaned

    if token_path.is_file():
        try:
            existing = token_path.read_text(encoding="utf-8").strip()
            if existing:
                return existing
        except OSError:
            pass

    generated = secrets.token_urlsafe(24)
    _write_token_file(token_path, generated)
    return generated
