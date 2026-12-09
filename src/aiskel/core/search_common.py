"""Module: @role: コンテキスト検索とシンボル参照抽出で共有するファイル走査・パスフィルタ・汎用スコープ解決を担当する。"""

from __future__ import annotations

import fnmatch
from pathlib import Path
import re
from typing import List, Optional, Pattern, Sequence, Tuple

DEFAULT_MAX_RESULTS = 50
DEFAULT_MAX_SNIPPET_CHARS = 120
MODULE_SCOPE = "<module>"
BINARY_CHECK_BYTES = 8192
NON_CLOSING_SCOPE_PREFIXES = (")", "public:", "private:", "protected:", "where ")

GENERIC_CLASS_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(
        r"^\s*(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?"
        r"(?:abstract\s+|final\s+|public\s+|private\s+|protected\s+|internal\s+|open\s+|data\s+|sealed\s+|static\s+|partial\s+|unsafe\s+)*"
        r"(?:class|interface|struct|enum|trait|protocol|extension|record)\s+([A-Za-z_$][A-Za-z0-9_$]*)"
    ),
    re.compile(
        r"^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[^\n{]+?\s+for\s+)?(?:[A-Za-z_][A-Za-z0-9_]*::)*([A-Za-z_][A-Za-z0-9_]*)"
    ),
    re.compile(r"^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s+(?:struct|interface)\b"),
)

GENERIC_FUNC_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\("),
    re.compile(
        r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\("
    ),
    re.compile(
        r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=\n]+)?\s*=\s*"
        r"(?:async\s+)?(?:<[^>]*>\s*)?(?:\([^)]*\)(?:\s*:\s*[^=\n]+)?|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>"
    ),
    re.compile(
        r"^\s*(?:(?:public|private|fileprivate|internal|open|static|class|final|override|mutating|nonmutating|async)\s+)*"
        r"func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:[\[<][^\])>]*[\]>])?\s*\("
    ),
    re.compile(
        r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]"
    ),
    re.compile(
        r"^\s*(?:(?:public|private|protected|internal|override|suspend|inline|open|final|abstract|operator|infix)\s+)*"
        r"fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_.]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*[<(]"
    ),
    re.compile(
        r"^\s*(?:public|private|protected|internal|static|final|abstract|override|virtual|async|suspend|synchronized|inline|extern|constexpr)\s+"
        r"(?:[^\n=;(]*?\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*(?:\([^;]*\)\s*(?:\{|=>|->|where\b|throws\b|:|$)|\([^;)]*$)"
    ),
    re.compile(
        r"^\s*(?:(?:static|async|get|set)\s+){0,3}([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{;\n]+)?\{"
    ),
)

NON_FUNC_KEYWORDS = frozenset({
    "if", "else", "elif", "for", "while", "switch", "case", "catch", "try",
    "finally", "return", "throw", "new", "delete", "typeof", "sizeof",
    "await", "yield", "do", "with", "using", "lock", "synchronized",
    "match", "when", "guard", "repeat", "defer", "assert", "super", "this",
})

def normalize_rel_path(path_str: str) -> str:
    """相対パス表記をPOSIX形式へ正規化する。"""
    normalized = path_str.replace("\\", "/").strip()
    is_abs = normalized.startswith("/")
    parts = [part for part in normalized.split("/") if part and part != "."]
    joined = "/".join(parts)
    if is_abs:
        return f"/{joined}" if joined else "/"
    return joined

def read_text_if_not_binary(file_path: Path) -> Optional[str]:
    """バイナリでないテキストファイルをUTF-8 BOM除去付きで読み込む。"""
    try:
        with file_path.open("rb") as fh:
            head = fh.read(BINARY_CHECK_BYTES)
            if b"\x00" in head:
                return None
            rest = fh.read()
    except OSError:
        return None
    if b"\x00" in rest:
        return None
    # UTF-8 BOM除去によりast.parseのSyntaxErrorを防ぐ
    return (head + rest).decode("utf-8-sig", errors="replace")

def split_source_lines(source_code: str) -> List[str]:
    """ast.parseの行番号と一致する規則でソースコードを行分割する。"""
    # \fや\u2028等では分割せずCRLF/CRのみLFへ統一する
    if not source_code:
        return []
    normalized = source_code.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")

def path_basename(rel_path: str) -> str:
    """POSIX相対パスのファイル名部分を返す。"""
    return rel_path.rsplit("/", 1)[-1]

def matches_path_filter(rel_path: str, path_filter: Optional[str]) -> bool:
    """相対パスがリテラル部分一致またはglobパターンに一致するか判定する。"""
    if not path_filter:
        return True
    norm_filter = normalize_rel_path(path_filter).lstrip("/")
    if not norm_filter:
        return True
    norm_rel = rel_path.lstrip("/")
    # [id]等の実パス名をglob誤解釈させないためリテラル一致を優先する
    if f"/{norm_filter}/" in f"/{norm_rel}/":
        return True
    if any(ch in norm_filter for ch in ("*", "?", "[")):
        return fnmatch.fnmatchcase(norm_rel, norm_filter) or fnmatch.fnmatchcase(
            path_basename(norm_rel), norm_filter
        )
    return False

def collect_filtered_entries(
    root: Path,
    files: Sequence[Path],
    path_filter: Optional[str] = None,
) -> List[Tuple[str, Path]]:
    """対象ファイル一覧を相対パスで絞り込みソートして返す。"""
    rel_entries: List[Tuple[str, Path]] = []
    for file_path in files:
        abs_path = file_path if file_path.is_absolute() else (root / file_path)
        try:
            rel_str = normalize_rel_path(abs_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel_str = normalize_rel_path(abs_path.as_posix())
        if matches_path_filter(rel_str, path_filter):
            rel_entries.append((rel_str, abs_path))
    rel_entries.sort(key=lambda item: item[0])
    return rel_entries

def truncate_snippet(line: str, max_chars: int) -> str:
    """1行スニペットの余剰空白を圧縮し指定文字数以内に切り詰める。"""
    compact = re.sub(r"\s+", " ", line.strip())
    if max_chars <= 0 or len(compact) <= max_chars:
        return compact
    if max_chars <= 3:
        return compact[:max_chars]
    return f"{compact[: max_chars - 3].rstrip()}..."

def indent_width(line: str) -> int:
    """タブを4空白換算した行頭インデント幅を返す。"""
    expanded = line.expandtabs(4)
    return len(expanded) - len(expanded.lstrip(" "))

def match_class_name(line: str) -> Optional[str]:
    """行からクラス・構造体・型定義の識別子名を抽出する。"""
    for pattern in GENERIC_CLASS_PATTERNS:
        m = pattern.match(line)
        if m and m.group(1) not in NON_FUNC_KEYWORDS:
            return m.group(1)
    return None

def match_func_name(line: str) -> Optional[str]:
    """行から関数・メソッド定義の識別子名を抽出する。"""
    for pattern in GENERIC_FUNC_PATTERNS:
        m = pattern.match(line)
        if m and m.group(1) not in NON_FUNC_KEYWORDS:
            return m.group(1)
    return None

def resolve_generic_scope(lines: Sequence[str], line_index: int) -> str:
    """インデント構造と汎用構文パターンから指定行の所属スコープ名を推定する。"""
    if line_index < 0 or line_index >= len(lines):
        return MODULE_SCOPE

    target_line = lines[line_index]
    min_indent = indent_width(target_line)
    scopes: List[str] = []

    direct_scope = match_class_name(target_line) or match_func_name(target_line)
    if direct_scope:
        scopes.append(direct_scope)

    for idx in range(line_index - 1, -1, -1):
        if min_indent == 0:
            break
        raw = lines[idx]
        stripped = raw.strip()
        if not stripped or stripped.startswith(("//", "#", "/*", "*", "--")):
            continue

        indent = indent_width(raw)
        if indent >= min_indent:
            continue
        # Allman波括弧・複数行シグネチャ終端・アクセス指定子で親境界を閉じない
        if stripped in ("{", "where") or stripped.startswith(NON_CLOSING_SCOPE_PREFIXES):
            continue

        matched_scope = match_class_name(raw) or match_func_name(raw)
        if matched_scope:
            scopes.append(matched_scope)
        min_indent = indent

    if scopes:
        return ".".join(reversed(scopes))
    return MODULE_SCOPE
