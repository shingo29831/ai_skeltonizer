"""Module: @role: 非Python言語および構文エラーファイル向けのコメント・文字列マスク付きシンボル定義・参照フォールバック抽出を担当する。"""

from __future__ import annotations

from dataclasses import dataclass
import re
from typing import List, Optional, Pattern, Sequence, Tuple

from aiskel.core.search_common import (
    NON_FUNC_KEYWORDS,
    resolve_generic_scope,
    split_source_lines,
    truncate_snippet,
)

_HASH_COMMENT_EXTENSIONS = frozenset({
    ".py", ".pyi", ".sh", ".bash", ".zsh", ".rb", ".pl", ".yaml", ".yml",
    ".toml", ".r", ".ps1", ".fish", ".conf", ".ini", ".mk",
})
_SLASH_COMMENT_EXTENSIONS = frozenset({
    ".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts",
    ".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".hxx",
    ".cs", ".dart", ".java", ".swift", ".go", ".rs", ".kt", ".kts",
    ".php", ".scala", ".groovy", ".css", ".scss", ".less", ".jsonc",
})
_DASH_COMMENT_EXTENSIONS = frozenset({".sql", ".lua", ".hs"})
_HTML_COMMENT_EXTENSIONS = frozenset({".html", ".htm", ".xml", ".svg", ".vue", ".svelte", ".md"})
_TEMPLATE_LITERAL_EXTENSIONS = frozenset({".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs", ".mts", ".cts"})
_NO_SINGLE_QUOTE_EXTENSIONS = frozenset({".rs", ".md", ".txt"})
_TRIPLE_QUOTE_EXTENSIONS = frozenset({".py", ".pyi", ".dart", ".kt", ".kts", ".java", ".swift", ".scala"})
_CPP_EXTENSIONS = frozenset({".c", ".h", ".cpp", ".hpp", ".cc", ".cxx", ".hxx"})
_HEX_DIGITS = frozenset("0123456789abcdefABCDEF")

@dataclass(frozen=True)
class FallbackPatterns:
    symbol: str
    is_qualified: bool
    leaf: str
    word_pattern: Pattern[str]
    leaf_word_pattern: Optional[Pattern[str]]
    def_patterns: Tuple[Pattern[str], ...]

def _find_closing_quote_on_line(source: str, start: int, quote: str) -> int:
    n = len(source)
    i = start
    while i < n:
        ch = source[i]
        if ch == "\n":
            return -1
        if ch == "\\" and i + 1 < n and source[i + 1] != "\n":
            i += 2
            continue
        if ch == quote:
            return i
        i += 1
    return -1

def _is_cpp_digit_separator(source: str, idx: int, ext: str) -> bool:
    if ext not in _CPP_EXTENSIONS or idx <= 0 or idx + 1 >= len(source):
        return False
    # u8'a'等の文字リテラル接頭辞を桁区切りと誤認しない
    if idx >= 2 and source[idx - 2 : idx] == "u8":
        return False
    return source[idx - 1] in _HEX_DIGITS and source[idx + 1] in _HEX_DIGITS

def mask_comments_and_strings(source_code: str, ext: str) -> str:
    """行番号を維持したままコメントおよび文字列リテラルの中身を空白へ置換する。"""
    # CR単独やCRLFでもsplit_source_linesと厳密な1対1行対応を保つ
    normalized = source_code.replace("\r\n", "\n").replace("\r", "\n")

    use_slash = ext in _SLASH_COMMENT_EXTENSIONS
    use_hash = ext in _HASH_COMMENT_EXTENSIONS
    use_dash = ext in _DASH_COMMENT_EXTENSIONS
    use_html = ext in _HTML_COMMENT_EXTENSIONS
    use_template = ext in _TEMPLATE_LITERAL_EXTENSIONS
    use_single_quote = ext not in _NO_SINGLE_QUOTE_EXTENSIONS
    use_triple_quote = ext in _TRIPLE_QUOTE_EXTENSIONS

    out: List[str] = []
    n = len(normalized)
    i = 0
    in_template = False
    template_brace_stack: List[int] = []

    while i < n:
        ch = normalized[i]

        if in_template:
            if ch == "\\" and i + 1 < n:
                out.append(" ")
                out.append("\n" if normalized[i + 1] == "\n" else " ")
                i += 2
                continue
            if ch == "`":
                out.append(" ")
                in_template = False
                i += 1
                continue
            if ch == "$" and i + 1 < n and normalized[i + 1] == "{":
                out.extend((" ", " "))
                template_brace_stack.append(0)
                in_template = False
                i += 2
                continue
            out.append("\n" if ch == "\n" else " ")
            i += 1
            continue

        if template_brace_stack:
            if ch == "{":
                template_brace_stack[-1] += 1
                out.append(ch)
                i += 1
                continue
            if ch == "}":
                if template_brace_stack[-1] == 0:
                    template_brace_stack.pop()
                    out.append(" ")
                    in_template = True
                else:
                    template_brace_stack[-1] -= 1
                    out.append(ch)
                i += 1
                continue

        if use_slash and ch == "/" and i + 1 < n:
            nxt = normalized[i + 1]
            if nxt == "/":
                while i < n and normalized[i] != "\n":
                    out.append(" ")
                    i += 1
                continue
            if nxt == "*":
                out.extend((" ", " "))
                i += 2
                while i < n:
                    if normalized[i] == "*" and i + 1 < n and normalized[i + 1] == "/":
                        out.extend((" ", " "))
                        i += 2
                        break
                    out.append("\n" if normalized[i] == "\n" else " ")
                    i += 1
                continue

        if use_hash and ch == "#":
            while i < n and normalized[i] != "\n":
                out.append(" ")
                i += 1
            continue

        if use_dash and ch == "-" and i + 1 < n and normalized[i + 1] == "-":
            while i < n and normalized[i] != "\n":
                out.append(" ")
                i += 1
            continue

        if use_html and ch == "<" and normalized.startswith("<!--", i):
            out.extend((" ", " ", " ", " "))
            i += 4
            while i < n:
                if normalized.startswith("-->", i):
                    out.extend((" ", " ", " "))
                    i += 3
                    break
                out.append("\n" if normalized[i] == "\n" else " ")
                i += 1
            continue

        if use_triple_quote and ch in ('"', "'") and normalized[i : i + 3] == ch * 3:
            delim = ch * 3
            out.extend((" ", " ", " "))
            i += 3
            while i < n:
                if normalized[i] == "\\" and i + 1 < n:
                    out.append(" ")
                    out.append("\n" if normalized[i + 1] == "\n" else " ")
                    i += 2
                    continue
                if normalized[i : i + 3] == delim:
                    out.extend((" ", " ", " "))
                    i += 3
                    break
                out.append("\n" if normalized[i] == "\n" else " ")
                i += 1
            continue

        if ch == '"' or (use_single_quote and ch == "'" and not _is_cpp_digit_separator(normalized, i, ext)):
            close_idx = _find_closing_quote_on_line(normalized, i + 1, ch)
            if close_idx != -1:
                out.extend(" " for _ in range(close_idx - i + 1))
                i = close_idx + 1
                continue

        if ch == "`":
            if use_template:
                out.append(" ")
                in_template = True
                i += 1
                continue
            if ext == ".go":
                out.append(" ")
                i += 1
                while i < n:
                    cur = normalized[i]
                    out.append("\n" if cur == "\n" else " ")
                    i += 1
                    if cur == "`":
                        break
                continue

        out.append(ch)
        i += 1

    return "".join(out)

def compile_word_boundary_pattern(symbol: str) -> Pattern[str]:
    """識別子文字（$を含む）の単語境界付き検索パターンを生成する。"""
    escaped = re.escape(symbol)
    return re.compile(rf"(?<![A-Za-z0-9_$]){escaped}(?![A-Za-z0-9_$])")

def _build_generic_def_patterns(leaf: str) -> Tuple[Pattern[str], ...]:
    escaped = re.escape(leaf)
    end_boundary = r"(?![A-Za-z0-9_$])"
    return (
        re.compile(
            rf"^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:pub(?:\([^)]*\))?\s+)?"
            rf"(?:(?:abstract|final|public|private|protected|internal|open|data|sealed|static|partial|unsafe|readonly)\s+)*"
            rf"(?:class|interface|struct|enum|trait|protocol|extension|record|namespace|module)\s+{escaped}{end_boundary}"
        ),
        re.compile(
            rf"^\s*(?:export\s+)?(?:declare\s+)?(?:pub(?:\([^)]*\))?\s+)?type\s+{escaped}"
            rf"(?:\s*<|\s*\[|\s*=|\s+(?:struct|interface)\b)"
        ),
        re.compile(rf"^\s*(?:async\s+)?def\s+{escaped}\s*\("),
        re.compile(
            rf"^\s*(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?function\s*\*?\s+{escaped}\s*(?:<[^>]*>)?\s*\("
        ),
        re.compile(
            rf"^\s*(?:(?:public|private|fileprivate|internal|open|static|class|final|override|mutating|nonmutating|async)\s+)*"
            rf"func\s+(?:\([^)]*\)\s*)?{escaped}\s*[\[(<]"
        ),
        re.compile(
            rf"^\s*(?:pub(?:\([^)]*\))?\s+)?(?:(?:async|const|unsafe)\s+)*fn\s+{escaped}\s*[<(]"
        ),
        re.compile(
            rf"^\s*(?:(?:public|private|protected|internal|override|suspend|inline|open|final|abstract|operator|infix)\s+)*"
            rf"fun\s+(?:<[^>]*>\s+)?(?:[A-Za-z0-9_.]+\.)?{escaped}\s*[<(]"
        ),
        re.compile(
            rf"^\s*(?:(?:public|private|protected|internal|static|final|abstract|override|virtual|async|suspend|synchronized|inline|extern|constexpr|mutating|nonmutating|open|fileprivate|required|convenience)\s+)+"
            rf"(?:[^\n=;(]*?\s+)?{escaped}\s*(?:<[^>]*>)?\s*(?:\([^;]*\)\s*(?:\{{|=>|->|where\b|throws\b|:|$)|\([^;)]*$)"
        ),
        re.compile(
            rf"^\s*(?:(?:static|async|get|set)\s+){{0,3}}{escaped}\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^\{{;\n]+)?\{{"
        ),
        re.compile(
            rf"^(?:export\s+(?:default\s+)?(?:declare\s+)?|declare\s+|pub(?:\([^)]*\))?\s+)?"
            rf"(?:const|let|var|val|static)\s+{escaped}{end_boundary}(?:\s*:[^=\n]+)?\s*="
        ),
        re.compile(rf"^\s*#\s*define\s+{escaped}{end_boundary}"),
    )

def build_fallback_patterns(symbol: str) -> FallbackPatterns:
    """対象シンボルに対応するフォールバック検索・定義判定用パターン群を構築する。"""
    is_qualified = "." in symbol
    parts = symbol.split(".")
    # 空セグメントを含む不正な修飾指定で定義パターンが誤一致するのを防ぐ
    has_valid_segments = all(bool(part) for part in parts)
    leaf = parts[-1] if has_valid_segments else ""
    word_pattern = compile_word_boundary_pattern(symbol)
    leaf_word_pattern = (
        compile_word_boundary_pattern(leaf) if (is_qualified and leaf) else None
    )
    def_patterns = _build_generic_def_patterns(leaf) if leaf else ()
    return FallbackPatterns(
        symbol=symbol,
        is_qualified=is_qualified,
        leaf=leaf,
        word_pattern=word_pattern,
        leaf_word_pattern=leaf_word_pattern,
        def_patterns=def_patterns,
    )

def _is_generic_definition_line(
    masked_line: str,
    patterns: FallbackPatterns,
    scope: str,
) -> bool:
    if not patterns.leaf or patterns.leaf in NON_FUNC_KEYWORDS or not patterns.def_patterns:
        return False
    if patterns.is_qualified and scope != patterns.symbol and not scope.endswith(f".{patterns.symbol}"):
        return False
    return any(pattern.match(masked_line) for pattern in patterns.def_patterns)

def extract_fallback_refs(
    source_code: str,
    ext: str,
    lines: Sequence[str],
    patterns: FallbackPatterns,
    max_snippet_chars: int,
) -> Tuple[List[Tuple[int, str, str]], List[Tuple[int, str, str]]]:
    """コメント・文字列をマスクした上でシンボルの定義候補行と参照候補行を抽出する。"""
    masked_source = mask_comments_and_strings(source_code, ext)
    masked_lines = split_source_lines(masked_source)
    definitions: List[Tuple[int, str, str]] = []
    references: List[Tuple[int, str, str]] = []

    for idx, masked_line in enumerate(masked_lines):
        if idx >= len(lines):
            break
        has_full_match = bool(patterns.word_pattern.search(masked_line))
        has_leaf_match = (
            patterns.leaf_word_pattern is not None
            and bool(patterns.leaf_word_pattern.search(masked_line))
        )
        if not has_full_match and not has_leaf_match:
            continue

        # 複数行コメントや文字列内の疑似宣言を誤認しないようマスク済み行でスコープ解決する
        scope = resolve_generic_scope(masked_lines, idx)
        snippet = truncate_snippet(lines[idx], max_snippet_chars)
        line_no = idx + 1
        if _is_generic_definition_line(masked_line, patterns, scope):
            definitions.append((line_no, scope, snippet))
        elif has_full_match:
            references.append((line_no, scope, snippet))

    return definitions, references
