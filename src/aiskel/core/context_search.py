"""Module: @role: 関数・クラス文脈付きの軽量キーワード検索と1行形式レポート生成を担当する。"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
import fnmatch
from pathlib import Path
import re
from typing import List, Optional, Pattern, Sequence, Tuple

from aiskel.core.scanner import get_target_files

DEFAULT_MAX_RESULTS = 50
DEFAULT_MAX_SNIPPET_CHARS = 120
MODULE_SCOPE = "<module>"
_BINARY_CHECK_BYTES = 8192
_NON_CLOSING_SCOPE_PREFIXES = (")", "public:", "private:", "protected:", "where ")

_GENERIC_CLASS_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(
        r"^\s*(?:export\s+)?(?:default\s+)?(?:pub(?:\([^)]*\))?\s+)?"
        r"(?:abstract\s+|final\s+|public\s+|private\s+|protected\s+|internal\s+|open\s+|data\s+|sealed\s+|static\s+|partial\s+|unsafe\s+)*"
        r"(?:class|interface|struct|enum|trait|protocol|extension|record)\s+([A-Za-z_][A-Za-z0-9_]*)"
    ),
    re.compile(
        r"^\s*(?:unsafe\s+)?impl(?:<[^>]*>)?\s+(?:[^\n{]+?\s+for\s+)?(?:[A-Za-z_][A-Za-z0-9_]*::)*([A-Za-z_][A-Za-z0-9_]*)"
    ),
    re.compile(r"^\s*type\s+([A-Za-z_][A-Za-z0-9_]*)(?:\[[^\]]*\])?\s+(?:struct|interface)\b"),
)

_GENERIC_FUNC_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\("),
    re.compile(
        r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\("
    ),
    re.compile(
        r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)(?:\s*:[^=\n]+)?\s*=\s*"
        r"(?:async\s+)?(?:<[^>]*>\s*)?(?:\([^)]*\)(?:\s*:\s*[^=\n]+)?|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>"
    ),
    re.compile(r"^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]*\])?\s*\("),
    re.compile(
        r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe)\s+)*fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]"
    ),
    re.compile(
        r"^\s*(?:(?:public|private|protected|internal|override|suspend|inline|open|final|abstract|operator|infix)\s+)*"
        r"fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_.]+\.)?([A-Za-z_][A-Za-z0-9_]*)\s*\("
    ),
    re.compile(
        r"^\s*(?:public|private|protected|internal|static|final|abstract|override|virtual|async|suspend|synchronized|inline|extern|constexpr)\s+"
        r"(?:[^\n=;(]*?\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*(?:\([^;]*\)\s*(?:\{|=>|->|where\b|throws\b|:|$)|\([^;)]*$)"
    ),
    re.compile(
        r"^\s*(?:(?:static|async|get|set)\s+){0,3}([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^{;\n]+)?\{"
    ),
)

_NON_FUNC_KEYWORDS = frozenset({
    "if", "else", "elif", "for", "while", "switch", "case", "catch", "try",
    "finally", "return", "throw", "new", "delete", "typeof", "sizeof",
    "await", "yield", "do", "with", "using", "lock", "synchronized",
    "match", "when", "guard", "repeat", "defer", "assert", "super", "this",
})

@dataclass
class SearchMatch:
    file_path: str
    line_number: int
    scope: str
    snippet: str

@dataclass
class SearchResult:
    query: str
    matches: List[SearchMatch] = field(default_factory=list)
    truncated: bool = False
    total_files_searched: int = 0

def _normalize_rel_path(path_str: str) -> str:
    normalized = path_str.replace("\\", "/").strip()
    is_abs = normalized.startswith("/")
    parts = [part for part in normalized.split("/") if part and part != "."]
    joined = "/".join(parts)
    if is_abs:
        return f"/{joined}" if joined else "/"
    return joined

def _read_text_if_not_binary(file_path: Path) -> Optional[str]:
    try:
        with file_path.open("rb") as fh:
            head = fh.read(_BINARY_CHECK_BYTES)
            if b"\x00" in head:
                return None
            rest = fh.read()
    except OSError:
        return None
    if b"\x00" in rest:
        return None
    # UTF-8 BOM除去によりast.parseのSyntaxErrorを防ぐ
    return (head + rest).decode("utf-8-sig", errors="replace")

def _split_source_lines(source_code: str) -> List[str]:
    # ast.parseの行番号と一致させるため\fや\u2028等では分割しない
    if not source_code:
        return []
    normalized = source_code.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")

def _path_basename(rel_path: str) -> str:
    return rel_path.rsplit("/", 1)[-1]

def _matches_path_filter(rel_path: str, path_filter: Optional[str]) -> bool:
    if not path_filter:
        return True
    norm_filter = _normalize_rel_path(path_filter).lstrip("/")
    if not norm_filter:
        return True
    norm_rel = rel_path.lstrip("/")
    # [id]等の実パス名をglob誤解釈させないためリテラル一致を優先する
    if f"/{norm_filter}/" in f"/{norm_rel}/":
        return True
    if any(ch in norm_filter for ch in ("*", "?", "[")):
        return fnmatch.fnmatchcase(norm_rel, norm_filter) or fnmatch.fnmatchcase(
            _path_basename(norm_rel), norm_filter
        )
    return False

def _compile_query_pattern(query: str, regex: bool, case_sensitive: bool) -> Pattern[str]:
    flags = 0 if case_sensitive else re.IGNORECASE
    pattern_text = query if regex else re.escape(query)
    try:
        return re.compile(pattern_text, flags)
    except re.error as exc:
        raise ValueError(f"Invalid regex pattern: {exc}") from exc

def _truncate_snippet(line: str, max_chars: int) -> str:
    compact = re.sub(r"\s+", " ", line.strip())
    if max_chars <= 0 or len(compact) <= max_chars:
        return compact
    if max_chars <= 3:
        return compact[:max_chars]
    return f"{compact[: max_chars - 3].rstrip()}..."

def _collect_python_scopes(source_code: str, rel_path: str) -> Optional[List[Tuple[int, int, str]]]:
    try:
        tree = ast.parse(source_code, filename=rel_path)
    except (SyntaxError, ValueError):
        return None

    spans: List[Tuple[int, int, str]] = []

    def _visit(node: ast.AST, prefix: List[str]) -> None:
        for child in ast.iter_child_nodes(node):
            if isinstance(child, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                start = getattr(child, "lineno", 0)
                end = getattr(child, "end_lineno", start) or start
                next_prefix = [*prefix, child.name]
                spans.append((start, end, ".".join(next_prefix)))
                _visit(child, next_prefix)
            else:
                _visit(child, prefix)

    _visit(tree, [])
    return spans

def _resolve_python_scope(spans: Sequence[Tuple[int, int, str]], line_number: int) -> str:
    best_scope = MODULE_SCOPE
    best_span_len: Optional[int] = None
    for start, end, scope_name in spans:
        if start <= line_number <= end:
            span_len = end - start
            # 同一行を含む最も狭い（深い）スコープを優先する
            if best_span_len is None or span_len <= best_span_len:
                best_span_len = span_len
                best_scope = scope_name
    return best_scope

def _indent_width(line: str) -> int:
    expanded = line.expandtabs(4)
    return len(expanded) - len(expanded.lstrip(" "))

def _match_class_name(line: str) -> Optional[str]:
    for pattern in _GENERIC_CLASS_PATTERNS:
        m = pattern.match(line)
        if m and m.group(1) not in _NON_FUNC_KEYWORDS:
            return m.group(1)
    return None

def _match_func_name(line: str) -> Optional[str]:
    for pattern in _GENERIC_FUNC_PATTERNS:
        m = pattern.match(line)
        if m and m.group(1) not in _NON_FUNC_KEYWORDS:
            return m.group(1)
    return None

def _resolve_generic_scope(lines: Sequence[str], line_index: int) -> str:
    if line_index < 0 or line_index >= len(lines):
        return MODULE_SCOPE

    target_line = lines[line_index]
    min_indent = _indent_width(target_line)
    scopes: List[str] = []

    direct_scope = _match_class_name(target_line) or _match_func_name(target_line)
    if direct_scope:
        scopes.append(direct_scope)

    for idx in range(line_index - 1, -1, -1):
        if min_indent == 0:
            break
        raw = lines[idx]
        stripped = raw.strip()
        if not stripped or stripped.startswith(("//", "#", "/*", "*", "--")):
            continue

        indent = _indent_width(raw)
        if indent >= min_indent:
            continue
        # Allman波括弧・複数行シグネチャ終端・アクセス指定子で親境界を閉じない
        if stripped in ("{", "where") or stripped.startswith(_NON_CLOSING_SCOPE_PREFIXES):
            continue

        matched_scope = _match_class_name(raw) or _match_func_name(raw)
        if matched_scope:
            scopes.append(matched_scope)
        min_indent = indent

    if scopes:
        return ".".join(reversed(scopes))
    return MODULE_SCOPE

def search_with_context(
    project_root: Path,
    query: str,
    *,
    path_filter: Optional[str] = None,
    regex: bool = False,
    case_sensitive: bool = False,
    max_results: int = DEFAULT_MAX_RESULTS,
    max_snippet_chars: int = DEFAULT_MAX_SNIPPET_CHARS,
    target_files: Optional[List[Path]] = None,
) -> SearchResult:
    """プロジェクト内をキーワード検索し、各ヒット行の所属クラス/関数文脈付き結果を返す。"""
    if not query:
        return SearchResult(query=query)

    pattern = _compile_query_pattern(query, regex=regex, case_sensitive=case_sensitive)
    root = project_root.resolve()
    files = target_files if target_files is not None else get_target_files(root)
    limit = max(1, max_results)

    rel_entries: List[Tuple[str, Path]] = []
    for file_path in files:
        abs_path = file_path if file_path.is_absolute() else (root / file_path)
        try:
            rel_str = _normalize_rel_path(abs_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel_str = _normalize_rel_path(abs_path.as_posix())
        if _matches_path_filter(rel_str, path_filter):
            rel_entries.append((rel_str, abs_path))
    rel_entries.sort(key=lambda item: item[0])

    matches: List[SearchMatch] = []
    truncated = False
    searched_count = 0

    for rel_path, abs_path in rel_entries:
        source_code = _read_text_if_not_binary(abs_path)
        if source_code is None:
            continue

        searched_count += 1
        lines = _split_source_lines(source_code)
        hit_indices = [idx for idx, line in enumerate(lines) if pattern.search(line)]
        if not hit_indices:
            continue

        py_spans: Optional[List[Tuple[int, int, str]]] = None
        if abs_path.suffix.lower() == ".py":
            py_spans = _collect_python_scopes(source_code, rel_path)

        for idx in hit_indices:
            if len(matches) >= limit:
                truncated = True
                break
            line_no = idx + 1
            if py_spans is not None:
                scope = _resolve_python_scope(py_spans, line_no)
            else:
                scope = _resolve_generic_scope(lines, idx)
            snippet = _truncate_snippet(lines[idx], max_snippet_chars)
            matches.append(
                SearchMatch(
                    file_path=rel_path,
                    line_number=line_no,
                    scope=scope,
                    snippet=snippet,
                )
            )

        if truncated:
            break

    return SearchResult(
        query=query,
        matches=matches,
        truncated=truncated,
        total_files_searched=searched_count,
    )

def format_search_results(result: SearchResult) -> str:
    """検索結果を省トークンな1行形式（file :: Scope (L行番号): snippet）へ整形する。"""
    if not result.matches:
        return f'(no matches for "{result.query}")'

    lines = [
        f"{m.file_path} :: {m.scope} (L{m.line_number}): {m.snippet}"
        for m in result.matches
    ]
    if result.truncated:
        lines.append(f"... (truncated at {len(result.matches)} matches; narrow with path filter or increase max_results)")
    return "\n".join(lines)

def extract_find_report(
    project_root: Path,
    query: str,
    *,
    path_filter: Optional[str] = None,
    regex: bool = False,
    case_sensitive: bool = False,
    max_results: int = DEFAULT_MAX_RESULTS,
    max_snippet_chars: int = DEFAULT_MAX_SNIPPET_CHARS,
    target_files: Optional[List[Path]] = None,
) -> str:
    """キーワード検索の実行から1行形式レポート文字列の生成までを一括実行する。"""
    result = search_with_context(
        project_root,
        query,
        path_filter=path_filter,
        regex=regex,
        case_sensitive=case_sensitive,
        max_results=max_results,
        max_snippet_chars=max_snippet_chars,
        target_files=target_files,
    )
    return format_search_results(result)
