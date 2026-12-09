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
_BINARY_CHECK_BYTES = 4096

_GENERIC_CLASS_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(
        r"^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+|final\s+|public\s+|private\s+|protected\s+|internal\s+|open\s+|data\s+|sealed\s+|static\s+)*"
        r"(?:class|interface|struct|enum|trait|protocol|extension|record)\s+([A-Za-z_][A-Za-z0-9_]*)"
    ),
)

_GENERIC_FUNC_PATTERNS: Tuple[Pattern[str], ...] = (
    re.compile(r"^\s*(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\("),
    re.compile(r"^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*\("),
    re.compile(
        r"^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][A-Za-z0-9_$]*)\s*=>"
    ),
    re.compile(r"^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_][A-Za-z0-9_]*)\s*\("),
    re.compile(r"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:<[^>]*>)?\s*\("),
    re.compile(
        r"^\s*(?:public|private|protected|internal|static|final|abstract|override|virtual|async|synchronized|inline|extern|constexpr)\s+"
        r"(?:[\w<>\[\]?*&,:\s]+\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:\{|=>|where\b|throws\b|:)"
    ),
    re.compile(r"^\s*(?:async\s+)?([A-Za-z_$][A-Za-z0-9_$]*)\s*\([^;]*\)\s*\{"),
)

_NON_FUNC_KEYWORDS = frozenset(
    {"if", "for", "while", "switch", "catch", "else", "return", "throw", "new", "sizeof", "typeof", "match", "when"}
)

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
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.rstrip("/")

def _is_binary_file(file_path: Path) -> bool:
    try:
        with file_path.open("rb") as fh:
            chunk = fh.read(_BINARY_CHECK_BYTES)
    except OSError:
        return True
    return b"\x00" in chunk

def _matches_path_filter(rel_path: str, path_filter: Optional[str]) -> bool:
    if not path_filter:
        return True
    norm_filter = _normalize_rel_path(path_filter)
    if not norm_filter:
        return True
    if any(ch in norm_filter for ch in ("*", "?", "[")):
        return fnmatch.fnmatch(rel_path, norm_filter) or fnmatch.fnmatch(PurePathName(rel_path), norm_filter)
    return rel_path == norm_filter or rel_path.startswith(f"{norm_filter}/") or norm_filter in rel_path

def PurePathName(rel_path: str) -> str:
    return rel_path.rsplit("/", 1)[-1]

def _compile_query_pattern(query: str, regex: bool, case_sensitive: bool) -> Pattern[str]:
    flags = 0 if case_sensitive else re.IGNORECASE
    pattern_text = query if regex else re.escape(query)
    return re.compile(pattern_text, flags)

def _truncate_snippet(line: str, max_chars: int) -> str:
    compact = line.strip()
    if max_chars > 0 and len(compact) > max_chars:
        return f"{compact[: max(1, max_chars - 3)].rstrip()}..."
    return compact

def _collect_python_scopes(source_code: str, rel_path: str) -> Optional[List[Tuple[int, int, str]]]:
    try:
        tree = ast.parse(source_code, filename=rel_path)
    except SyntaxError:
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

def _resolve_generic_scope(lines: Sequence[str], line_index: int) -> str:
    target_line = lines[line_index]
    target_indent = len(target_line) - len(target_line.lstrip())
    found_func: Optional[str] = None
    found_func_indent: Optional[int] = None
    found_class: Optional[str] = None

    for idx in range(line_index, -1, -1):
        raw = lines[idx]
        stripped = raw.strip()
        if not stripped or stripped.startswith(("//", "#", "/*", "*", "--")):
            continue
        indent = len(raw) - len(raw.lstrip())

        if found_func is None and indent <= target_indent:
            for pattern in _GENERIC_FUNC_PATTERNS:
                m = pattern.match(raw)
                if m and m.group(1) not in _NON_FUNC_KEYWORDS:
                    found_func = m.group(1)
                    found_func_indent = indent
                    break

        class_indent_limit = found_func_indent if found_func_indent is not None else target_indent
        if indent <= class_indent_limit:
            for pattern in _GENERIC_CLASS_PATTERNS:
                m = pattern.match(raw)
                if m:
                    found_class = m.group(1)
                    break
            if found_class is not None:
                break

    if found_class and found_func and found_class != found_func:
        return f"{found_class}.{found_func}"
    if found_func:
        return found_func
    if found_class:
        return found_class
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
        try:
            rel_str = _normalize_rel_path(file_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel_str = _normalize_rel_path(file_path.as_posix())
        if _matches_path_filter(rel_str, path_filter):
            rel_entries.append((rel_str, file_path))
    rel_entries.sort(key=lambda item: item[0])

    matches: List[SearchMatch] = []
    truncated = False
    searched_count = 0

    for rel_path, abs_path in rel_entries:
        if _is_binary_file(abs_path):
            continue
        try:
            source_code = abs_path.read_text(encoding="utf-8", errors="replace")
        except OSError:
            continue

        searched_count += 1
        lines = source_code.splitlines()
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
    )
    return format_search_results(result)
