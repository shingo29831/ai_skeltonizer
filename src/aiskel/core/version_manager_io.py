"""Module: @role: バージョン管理ファイルの生成・読込・書込およびコミットメッセージの整形・解析を担当する。"""
from pathlib import Path
import re
from typing import Optional, Pattern

from ..version_config import AutoVersionConfig
from .version_manager_types import (
    DEFAULT_INITIAL_VERSION,
    VERSION_COMMIT_PATTERN,
    VERSION_COMMIT_PREFIX,
    VersionFileResult,
    resolve_effective_config,
    validate_version_number,
    write_text_atomic,
)

_VERSION_TEXT_PATTERN: Pattern[str] = re.compile(r"^[vV]?([0-9]+)$", re.ASCII)

def format_version_commit_message(version: int, summary: Optional[str] = None) -> str:
    """バージョン番号を含む一貫した形式のコミットメッセージを生成する。"""
    valid_ver = validate_version_number(version)
    base = f"{VERSION_COMMIT_PREFIX} v{valid_ver}"
    if summary is not None:
        if not isinstance(summary, str):
            raise ValueError("コミット要約は文字列で指定してください")
        sanitized = "".join(
            " " if ch in ("\r", "\n", "\t") else ch
            for ch in summary
            if ch in ("\r", "\n", "\t") or (ord(ch) >= 32 and ord(ch) != 127)
        )
        clean_summary = " ".join(sanitized.split())
        if clean_summary:
            return f"{base}: {clean_summary}"
    return base

def parse_version_from_commit_message(message: str) -> Optional[int]:
    """コミットメッセージ文字列から自動バージョン番号を抽出する。"""
    if not isinstance(message, str) or not message.strip():
        return None
    match = VERSION_COMMIT_PATTERN.match(message)
    if not match:
        return None
    try:
        return int(match.group(1))
    except ValueError:
        return None

def parse_version_text(raw_text: str) -> Optional[int]:
    """バージョン管理ファイル内の文字列から非負整数バージョンを解析する。"""
    if not isinstance(raw_text, str):
        return None
    stripped = raw_text.lstrip("\ufeff").strip()
    if not stripped:
        return None
    match = _VERSION_TEXT_PATTERN.fullmatch(stripped)
    if not match:
        return None
    try:
        return int(match.group(1))
    except ValueError:
        return None

def read_version(version_file: Path) -> int:
    """バージョン管理ファイルから現在の整数バージョンを読み込む。"""
    if not version_file.exists():
        raise FileNotFoundError(f"バージョン管理ファイルが存在しません: {version_file}")
    if version_file.is_dir():
        raise ValueError(f"バージョン管理ファイルのパスがディレクトリです: {version_file}")
    raw_text = version_file.read_text(encoding="utf-8-sig")
    parsed = parse_version_text(raw_text)
    if parsed is None:
        raise ValueError(
            f"バージョン管理ファイルの内容が不正な数値です: {version_file} ({raw_text.strip()!r})"
        )
    return parsed

def write_version(version_file: Path, version: int) -> Path:
    """親ディレクトリを自動作成しつつバージョン番号をファイルへ安全に書き込む。"""
    valid_ver = validate_version_number(version)
    if version_file.exists() and version_file.is_dir():
        raise ValueError(f"バージョン管理ファイルのパスがディレクトリです: {version_file}")
    write_text_atomic(version_file, f"{valid_ver}\n")
    return version_file

def ensure_version_file(
    project_root: Path,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
    initial_version: int = DEFAULT_INITIAL_VERSION,
    only_if_enabled: bool = False,
) -> VersionFileResult:
    """バージョン管理ファイルが存在しない場合に親ディレクトリごと作成し初期値を書き込む。"""
    try:
        valid_initial = validate_version_number(initial_version)
        resolved_root = project_root.resolve()
        if not resolved_root.exists() or not resolved_root.is_dir():
            return VersionFileResult(
                ok=False,
                file_path=None,
                relative_path=None,
                version=None,
                error=f"プロジェクトディレクトリが存在しません: {resolved_root}",
            )
        cfg, target_path, rel_posix = resolve_effective_config(
            resolved_root,
            config=config,
            version_file_path=version_file_path,
            output_dir=output_dir,
        )
    except (ValueError, OSError) as exc:
        return VersionFileResult(
            ok=False,
            file_path=None,
            relative_path=None,
            version=None,
            error=str(exc),
        )

    if only_if_enabled and not cfg.enabled:
        return VersionFileResult(
            ok=True,
            file_path=target_path,
            relative_path=rel_posix,
            version=None,
            created=False,
            skipped=True,
            reason="disabled",
        )

    if target_path.exists():
        try:
            current = read_version(target_path)
            return VersionFileResult(
                ok=True,
                file_path=target_path,
                relative_path=rel_posix,
                version=current,
                created=False,
            )
        except (ValueError, OSError) as exc:
            return VersionFileResult(
                ok=False,
                file_path=target_path,
                relative_path=rel_posix,
                version=None,
                created=False,
                error=str(exc),
            )

    try:
        write_version(target_path, valid_initial)
        return VersionFileResult(
            ok=True,
            file_path=target_path,
            relative_path=rel_posix,
            version=valid_initial,
            created=True,
        )
    except (ValueError, OSError) as exc:
        return VersionFileResult(
            ok=False,
            file_path=target_path,
            relative_path=rel_posix,
            version=None,
            created=False,
            error=str(exc),
        )
