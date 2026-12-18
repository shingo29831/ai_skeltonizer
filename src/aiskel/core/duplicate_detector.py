"""Module: @role: ソースコード内の同一スコープにおける関数・メソッド重複定義を静的解析で検知する。"""
import ast
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Union

_PYTHON_SUFFIXES = frozenset({".py", ".pyi"})
_JS_TS_SUFFIXES = frozenset({".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx"})
_OVERLOAD_DECORATOR_NAMES = frozenset({"overload"})
_PROPERTY_ACCESSOR_ATTRS = frozenset({"setter", "deleter", "getter", "register"})

_JS_FUNC_DECL_RE = re.compile(
    r"^(?:export\s+(?:default\s+)?)?(?:async\s+)?function\s*\*?\s+"
    r"([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>{;]*>\s*)?\("
)

@dataclass(frozen=True)
class DuplicateDefinition:
    """検知された関数・メソッドの重複定義情報。"""

    name: str
    first_line: int
    duplicate_line: int
    scope: str
    file_path: Optional[Path] = None

def _is_exempt_python_function(node: Union[ast.FunctionDef, ast.AsyncFunctionDef]) -> bool:
    # @overload や @<name>.setter / @<name>.deleter 等の正当な同名定義を誤検知から除外する
    for dec in node.decorator_list:
        target = dec.func if isinstance(dec, ast.Call) else dec
        if isinstance(target, ast.Name) and target.id in _OVERLOAD_DECORATOR_NAMES:
            return True
        if isinstance(target, ast.Attribute):
            if target.attr in _OVERLOAD_DECORATOR_NAMES:
                return True
            if target.attr in _PROPERTY_ACCESSOR_ATTRS:
                return True
    return False

def _iter_child_statement_blocks(stmt: ast.stmt) -> List[List[ast.stmt]]:
    blocks: List[List[ast.stmt]] = []
    if isinstance(stmt, (ast.If, ast.For, ast.AsyncFor, ast.While)):
        blocks.append(stmt.body)
        if stmt.orelse:
            blocks.append(stmt.orelse)
    elif isinstance(stmt, (ast.With, ast.AsyncWith)):
        blocks.append(stmt.body)
    elif isinstance(stmt, ast.Try) or (hasattr(ast, "TryStar") and isinstance(stmt, ast.TryStar)):
        blocks.append(stmt.body)
        for handler in stmt.handlers:
            blocks.append(handler.body)
        if stmt.orelse:
            blocks.append(stmt.orelse)
        if stmt.finalbody:
            blocks.append(stmt.finalbody)
    elif hasattr(ast, "Match") and isinstance(stmt, ast.Match):
        for case in stmt.cases:
            blocks.append(case.body)
    return blocks

def _scan_python_block(
    stmts: Sequence[ast.stmt],
    scope: str,
    file_path: Optional[Path],
    duplicates: List[DuplicateDefinition],
) -> None:
    seen: Dict[str, int] = {}
    for stmt in stmts:
        if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if not _is_exempt_python_function(stmt):
                if stmt.name in seen:
                    duplicates.append(
                        DuplicateDefinition(
                            name=stmt.name,
                            first_line=seen[stmt.name],
                            duplicate_line=stmt.lineno,
                            scope=scope,
                            file_path=file_path,
                        )
                    )
                else:
                    seen[stmt.name] = stmt.lineno
            child_scope = stmt.name if scope == "<module>" else f"{scope}.{stmt.name}"
            _scan_python_block(stmt.body, child_scope, file_path, duplicates)
        elif isinstance(stmt, ast.ClassDef):
            child_scope = stmt.name if scope == "<module>" else f"{scope}.{stmt.name}"
            _scan_python_block(stmt.body, child_scope, file_path, duplicates)
        else:
            # 分岐ブロックはブランチごとに独立走査し、条件付き同名定義の誤検知を防ぐ
            for sub_block in _iter_child_statement_blocks(stmt):
                _scan_python_block(sub_block, scope, file_path, duplicates)

def _detect_python_duplicates(
    source: str,
    file_path: Optional[Path],
) -> List[DuplicateDefinition]:
    try:
        tree = ast.parse(source, filename=str(file_path) if file_path else "<string>")
    except (SyntaxError, ValueError):
        return []
    duplicates: List[DuplicateDefinition] = []
    _scan_python_block(tree.body, "<module>", file_path, duplicates)
    return duplicates

def _strip_js_comments_preserving_lines(source: str) -> str:
    # 行番号を維持したまま単行・複数行コメントと文字列中身を除去し誤検知を防ぐ
    out: List[str] = []
    i = 0
    n = len(source)
    while i < n:
        ch = source[i]
        nxt = source[i + 1] if i + 1 < n else ""
        if ch == "/" and nxt == "/":
            while i < n and source[i] != "\n":
                i += 1
        elif ch == "/" and nxt == "*":
            i += 2
            while i < n:
                if source[i] == "*" and i + 1 < n and source[i + 1] == "/":
                    i += 2
                    break
                if source[i] == "\n":
                    out.append("\n")
                i += 1
        elif ch in ("'", '"', "`"):
            quote = ch
            out.append(quote)
            i += 1
            while i < n:
                c = source[i]
                if c == "\\":
                    if i + 1 < n and source[i + 1] == "\n":
                        out.append("\n")
                    i += 2
                    continue
                if c == "\n":
                    out.append("\n")
                if c == quote:
                    out.append(quote)
                    i += 1
                    break
                i += 1
        else:
            out.append(ch)
            i += 1
    return "".join(out)

def _has_function_body(lines: Sequence[str], start_idx: int) -> bool:
    # TypeScriptのオーバーロード宣言（本体 '{' がなく ';' で終わる）を除外する
    paren_depth = 0
    started_paren = False
    for line in lines[start_idx:]:
        for ch in line:
            if ch == "(":
                paren_depth += 1
                started_paren = True
            elif ch == ")":
                paren_depth = max(0, paren_depth - 1)
            elif started_paren and paren_depth == 0:
                if ch == "{":
                    return True
                if ch == ";":
                    return False
    return False

def _detect_js_ts_duplicates(
    source: str,
    file_path: Optional[Path],
) -> List[DuplicateDefinition]:
    cleaned = _strip_js_comments_preserving_lines(source)
    lines = cleaned.splitlines()
    brace_depth = 0
    seen: Dict[str, int] = {}
    duplicates: List[DuplicateDefinition] = []

    for idx, line in enumerate(lines):
        if brace_depth == 0:
            stripped = line.lstrip()
            match = _JS_FUNC_DECL_RE.match(stripped)
            if match and _has_function_body(lines, idx):
                name = match.group(1)
                lineno = idx + 1
                if name in seen:
                    duplicates.append(
                        DuplicateDefinition(
                            name=name,
                            first_line=seen[name],
                            duplicate_line=lineno,
                            scope="<module>",
                            file_path=file_path,
                        )
                    )
                else:
                    seen[name] = lineno
        brace_depth += line.count("{") - line.count("}")
        if brace_depth < 0:
            brace_depth = 0

    return duplicates

def detect_duplicate_functions(
    file_path: Union[str, Path],
    source: str,
) -> List[DuplicateDefinition]:
    """ファイルパスとソースコードから同一スコープ内の関数・メソッド重複定義を検知する。"""
    path = Path(file_path)
    suffix = path.suffix.lower()
    if suffix in _PYTHON_SUFFIXES:
        return _detect_python_duplicates(source, path)
    if suffix in _JS_TS_SUFFIXES:
        return _detect_js_ts_duplicates(source, path)
    return []

def format_duplicate_errors(
    file_path: Union[str, Path],
    duplicates: Sequence[DuplicateDefinition],
) -> str:
    """検知された重複定義一覧を人間可読なエラーメッセージへ整形する。"""
    lines: List[str] = []
    for dup in duplicates:
        scope_label = f"{dup.scope}." if dup.scope != "<module>" else ""
        lines.append(
            f"[関数重複エラー] {file_path}: '{scope_label}{dup.name}' が重複定義されています "
            f"(初回: {dup.first_line}行目, 重複: {dup.duplicate_line}行目)"
        )
    return "\n".join(lines)
