"""Module: @role: ai_meta設定ファイル群からの肥大化検査閾値および除外パス設定の読込を担当する。"""
import json
import re
from pathlib import Path
from typing import Optional, Set, Tuple

from .write_path_policy_loader import (
    extract_paths_from_val as _extract_paths_from_val,
    iter_meta_config_files as _iter_meta_config_files,
    tomllib as _tomllib,
)
from .write_path_policy_parser import _parse_path_list_from_text

_BLOAT_MAX_LINES_KEYS = ("bloat_max_lines", "max_lines", "bloat_lines")
_BLOAT_MAX_CHARS_KEYS = ("bloat_max_chars", "max_chars", "bloat_chars")
_BLOAT_EXCLUDE_KEYS = ("exclude_paths", "ignore_paths", "bloat_exclude", "exclude", "ignore")
_EMPTY_TEXT_LITERALS = {"~", "null", "none", '""', "''"}

def _extract_positive_int_from_text(content: str, keys: Tuple[str, ...]) -> Optional[int]:
    for key in keys:
        pattern = re.compile(
            rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*([\"']?)(\d+)\1[ \t]*(?:[#;].*)?$",
            re.MULTILINE | re.IGNORECASE,
        )
        m = pattern.search(content)
        if m:
            try:
                val = int(m.group(2))
                if val > 0:
                    return val
            except ValueError:
                pass
    return None

def _extract_bloat_from_mapping(
    data: dict,
    max_lines: Optional[int],
    max_chars: Optional[int],
    exclude_paths: Set[str],
) -> Tuple[Optional[int], Optional[int]]:
    # 高優先度ファイルで確定した閾値を後続ファイルで上書きしない
    if max_lines is None:
        for l_key in _BLOAT_MAX_LINES_KEYS:
            if l_key in data:
                val = data[l_key]
                if isinstance(val, int) and not isinstance(val, bool) and val > 0:
                    max_lines = val
                    break
    if max_chars is None:
        for c_key in _BLOAT_MAX_CHARS_KEYS:
            if c_key in data:
                val = data[c_key]
                if isinstance(val, int) and not isinstance(val, bool) and val > 0:
                    max_chars = val
                    break
    for ex_key in _BLOAT_EXCLUDE_KEYS:
        if ex_key in data and data[ex_key] is not None:
            for item in _extract_paths_from_val(data[ex_key]):
                if item.lower() not in _EMPTY_TEXT_LITERALS:
                    exclude_paths.add(item)
    return max_lines, max_chars

def load_bloat_config_from_meta(
    project_root: Path, output_dir: Optional[Path] = None
) -> Tuple[Optional[int], Optional[int], Set[str]]:
    """ai_meta等の設定ファイルから肥大化判定の閾値(lines, chars)および除外パスを取得する"""
    max_lines: Optional[int] = None
    max_chars: Optional[int] = None
    exclude_paths: Set[str] = set()

    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            content = target.read_text(encoding="utf-8").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    max_lines, max_chars = _extract_bloat_from_mapping(
                        data, max_lines, max_chars, exclude_paths
                    )
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    max_lines, max_chars = _extract_bloat_from_mapping(
                        data, max_lines, max_chars, exclude_paths
                    )
                continue
            except Exception:
                continue

        if max_lines is None:
            parsed_lines = _extract_positive_int_from_text(content, _BLOAT_MAX_LINES_KEYS)
            if parsed_lines is not None:
                max_lines = parsed_lines
        if max_chars is None:
            parsed_chars = _extract_positive_int_from_text(content, _BLOAT_MAX_CHARS_KEYS)
            if parsed_chars is not None:
                max_chars = parsed_chars
        for ex_key in _BLOAT_EXCLUDE_KEYS:
            parsed_excludes, is_disabled = _parse_path_list_from_text(content, (ex_key,))
            if parsed_excludes and not is_disabled:
                for item in parsed_excludes:
                    if item.lower() not in _EMPTY_TEXT_LITERALS:
                        exclude_paths.add(item)

    return max_lines, max_chars, exclude_paths
