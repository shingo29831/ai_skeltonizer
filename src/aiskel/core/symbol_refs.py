"""Module: @role: AST解析および軽量フォールバックによるシンボル定義・参照箇所の逆引き抽出とレポート生成を担当する。"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import List, Optional, Sequence, Set, Tuple

from aiskel.core.scanner import get_target_files
from aiskel.core.search_common import (
    DEFAULT_MAX_RESULTS,
    DEFAULT_MAX_SNIPPET_CHARS,
    MODULE_SCOPE,
    collect_filtered_entries,
    read_text_if_not_binary,
    split_source_lines,
    truncate_snippet,
)
from aiskel.core.symbol_refs_fallback import (
    build_fallback_patterns,
    extract_fallback_refs,
)

_PYTHON_EXTENSIONS = frozenset({".py", ".pyi"})

class RefKind(str, Enum):
    """シンボル出現箇所の分類種別。"""

    CLASS = "class"
    FUNCTION = "function"
    ASYNC_FUNCTION = "async_function"
    ASSIGNMENT = "assignment"
    NAME = "name"
    ATTRIBUTE = "attribute"
    IMPORT = "import"
    DEFINITION = "definition"
    REFERENCE = "reference"

@dataclass
class SymbolOccurrence:
    file_path: str
    line_number: int
    scope: str
    snippet: str
    kind: RefKind

@dataclass
class SymbolRefsResult:
    symbol: str
    definitions: List[SymbolOccurrence] = field(default_factory=list)
    references: List[SymbolOccurrence] = field(default_factory=list)
    definitions_truncated: bool = False
    references_truncated: bool = False
    total_files_searched: int = 0

    @property
    def truncated(self) -> bool:
        return self.definitions_truncated or self.references_truncated

def _extract_attr_chain(node: ast.Attribute) -> Optional[str]:
    parts: List[str] = [node.attr]
    current: ast.AST = node.value
    while isinstance(current, ast.Attribute):
        parts.append(current.attr)
        current = current.value
    if isinstance(current, ast.Name):
        parts.append(current.id)
        return ".".join(reversed(parts))
    return None

def _iter_assigned_names(target: ast.AST) -> List[ast.Name]:
    names: List[ast.Name] = []
    if isinstance(target, ast.Name):
        names.append(target)
    elif isinstance(target, (ast.Tuple, ast.List)):
        for elt in target.elts:
            names.extend(_iter_assigned_names(elt))
    elif isinstance(target, ast.Starred):
        names.extend(_iter_assigned_names(target.value))
    return names

class _PythonSymbolVisitor(ast.NodeVisitor):
    """Python ASTから対象シンボルの定義と参照をスコープ付きで分離収集する。"""

    def __init__(
        self,
        symbol: str,
        rel_path: str,
        lines: Sequence[str],
        max_snippet_chars: int,
    ) -> None:
        self._symbol = symbol
        self._is_qualified = "." in symbol
        self._rel_path = rel_path
        self._lines = lines
        self._max_snippet_chars = max_snippet_chars
        self._scope_stack: List[str] = []
        self._scope_is_class: List[bool] = []
        self._definition_name_ids: Set[int] = set()
        self._handled_name_ids: Set[int] = set()
        self._seen_def_lines: Set[int] = set()
        self._seen_ref_lines: Set[int] = set()
        self.definitions: List[SymbolOccurrence] = []
        self.references: List[SymbolOccurrence] = []

    def _current_scope(self) -> str:
        return ".".join(self._scope_stack) if self._scope_stack else MODULE_SCOPE

    def _is_class_scope(self) -> bool:
        return bool(self._scope_is_class) and self._scope_is_class[-1]

    def _matches_qualified(self, full_name: str) -> bool:
        return full_name == self._symbol or full_name.endswith(f".{self._symbol}")

    def _record_definition(self, line_no: int, kind: RefKind) -> None:
        if line_no < 1 or line_no > len(self._lines) or line_no in self._seen_def_lines:
            return
        self._seen_def_lines.add(line_no)
        self.definitions.append(
            SymbolOccurrence(
                file_path=self._rel_path,
                line_number=line_no,
                scope=self._current_scope(),
                snippet=truncate_snippet(self._lines[line_no - 1], self._max_snippet_chars),
                kind=kind,
            )
        )

    def _record_reference(self, line_no: int, kind: RefKind) -> None:
        if line_no < 1 or line_no > len(self._lines) or line_no in self._seen_ref_lines:
            return
        self._seen_ref_lines.add(line_no)
        self.references.append(
            SymbolOccurrence(
                file_path=self._rel_path,
                line_number=line_no,
                scope=self._current_scope(),
                snippet=truncate_snippet(self._lines[line_no - 1], self._max_snippet_chars),
                kind=kind,
            )
        )

    def _record_assigned_name_if_definition(self, name_node: ast.Name) -> None:
        if not self._is_qualified:
            if not self._scope_stack and name_node.id == self._symbol:
                self._definition_name_ids.add(id(name_node))
                self._record_definition(name_node.lineno, RefKind.ASSIGNMENT)
        elif self._is_class_scope():
            full_name = f"{'.'.join(self._scope_stack)}.{name_node.id}"
            if self._matches_qualified(full_name):
                self._definition_name_ids.add(id(name_node))
                self._record_definition(name_node.lineno, RefKind.ASSIGNMENT)

    def _visit_def_node(self, node: ast.AST, name: str, kind: RefKind, *, is_class: bool) -> None:
        for decorator in getattr(node, "decorator_list", ()):
            self.visit(decorator)

        self._scope_stack.append(name)
        self._scope_is_class.append(is_class)
        full_name = ".".join(self._scope_stack)
        matched = self._matches_qualified(full_name) if self._is_qualified else (name == self._symbol)
        if matched:
            self._record_definition(getattr(node, "lineno", 0), kind)

        for field_name, value in ast.iter_fields(node):
            if field_name == "decorator_list":
                continue
            if isinstance(value, list):
                for item in value:
                    if isinstance(item, ast.AST):
                        self.visit(item)
            elif isinstance(value, ast.AST):
                self.visit(value)
        self._scope_stack.pop()
        self._scope_is_class.pop()

    def visit_ClassDef(self, node: ast.ClassDef) -> None:
        self._visit_def_node(node, node.name, RefKind.CLASS, is_class=True)

    def visit_FunctionDef(self, node: ast.FunctionDef) -> None:
        self._visit_def_node(node, node.name, RefKind.FUNCTION, is_class=False)

    def visit_AsyncFunctionDef(self, node: ast.AsyncFunctionDef) -> None:
        self._visit_def_node(node, node.name, RefKind.ASYNC_FUNCTION, is_class=False)

    def visit_Assign(self, node: ast.Assign) -> None:
        self.visit(node.value)
        for target in node.targets:
            for name_node in _iter_assigned_names(target):
                self._record_assigned_name_if_definition(name_node)
        for target in node.targets:
            self.visit(target)

    def visit_AnnAssign(self, node: ast.AnnAssign) -> None:
        self.visit(node.annotation)
        if node.value is not None:
            self.visit(node.value)
        if isinstance(node.target, ast.Name):
            self._record_assigned_name_if_definition(node.target)
        self.visit(node.target)

    def visit_AugAssign(self, node: ast.AugAssign) -> None:
        # 複合代入の左辺は読み書き双方を伴うためStoreでも参照に含める
        if not self._is_qualified and isinstance(node.target, ast.Name) and node.target.id == self._symbol:
            self._handled_name_ids.add(id(node.target))
            self._record_reference(node.target.lineno, RefKind.NAME)
        self.visit(node.target)
        self.visit(node.value)

    def visit_TypeAlias(self, node: ast.AST) -> None:
        target = getattr(node, "name", None)
        if isinstance(target, ast.Name):
            self._record_assigned_name_if_definition(target)
        self.generic_visit(node)

    def visit_ImportFrom(self, node: ast.ImportFrom) -> None:
        module_name = node.module or ""
        for alias in node.names:
            line_no = getattr(alias, "lineno", None) or node.lineno
            if self._is_qualified:
                full = f"{module_name}.{alias.name}" if module_name else alias.name
                if self._matches_qualified(full):
                    self._record_reference(line_no, RefKind.IMPORT)
            else:
                if alias.name == self._symbol or alias.asname == self._symbol:
                    self._record_reference(line_no, RefKind.IMPORT)

    def visit_Import(self, node: ast.Import) -> None:
        for alias in node.names:
            line_no = getattr(alias, "lineno", None) or node.lineno
            if self._is_qualified:
                if self._matches_qualified(alias.name):
                    self._record_reference(line_no, RefKind.IMPORT)
            else:
                leaf = alias.name.split(".")[-1]
                if alias.name == self._symbol or leaf == self._symbol or alias.asname == self._symbol:
                    self._record_reference(line_no, RefKind.IMPORT)

    def visit_Global(self, node: ast.Global) -> None:
        if not self._is_qualified and self._symbol in node.names:
            self._record_reference(node.lineno, RefKind.NAME)

    def visit_Nonlocal(self, node: ast.Nonlocal) -> None:
        if not self._is_qualified and self._symbol in node.names:
            self._record_reference(node.lineno, RefKind.NAME)

    def visit_Attribute(self, node: ast.Attribute) -> None:
        line_no = getattr(node, "end_lineno", None) or node.lineno
        if self._is_qualified:
            chain = _extract_attr_chain(node)
            if chain and self._matches_qualified(chain):
                self._record_reference(line_no, RefKind.ATTRIBUTE)
        elif node.attr == self._symbol:
            self._record_reference(line_no, RefKind.ATTRIBUTE)
        self.generic_visit(node)

    def visit_Name(self, node: ast.Name) -> None:
        node_id = id(node)
        if node_id in self._definition_name_ids or node_id in self._handled_name_ids:
            return
        if not self._is_qualified and isinstance(node.ctx, (ast.Load, ast.Del)) and node.id == self._symbol:
            self._record_reference(node.lineno, RefKind.NAME)

def _extract_python_refs(
    source_code: str,
    rel_path: str,
    lines: Sequence[str],
    symbol: str,
    max_snippet_chars: int,
) -> Optional[Tuple[List[SymbolOccurrence], List[SymbolOccurrence]]]:
    try:
        tree = ast.parse(source_code, filename=rel_path)
    except (SyntaxError, ValueError):
        return None
    visitor = _PythonSymbolVisitor(symbol, rel_path, lines, max_snippet_chars)
    visitor.visit(tree)
    return visitor.definitions, visitor.references

def find_symbol_refs(
    project_root: Path,
    symbol: str,
    *,
    path_filter: Optional[str] = None,
    max_results: int = DEFAULT_MAX_RESULTS,
    max_snippet_chars: int = DEFAULT_MAX_SNIPPET_CHARS,
    target_files: Optional[List[Path]] = None,
) -> SymbolRefsResult:
    """指定シンボルの定義箇所と参照箇所をプロジェクト全体から抽出する。"""
    cleaned_symbol = symbol.strip()
    if not cleaned_symbol:
        return SymbolRefsResult(symbol=cleaned_symbol)

    root = project_root.resolve()
    files = target_files if target_files is not None else get_target_files(root)
    limit = max(1, max_results)
    rel_entries = collect_filtered_entries(root, files, path_filter)

    fallback_patterns = build_fallback_patterns(cleaned_symbol)
    fast_needle = fallback_patterns.leaf if fallback_patterns.leaf else cleaned_symbol

    definitions: List[SymbolOccurrence] = []
    references: List[SymbolOccurrence] = []
    definitions_truncated = False
    references_truncated = False
    searched_count = 0

    for rel_path, abs_path in rel_entries:
        # 定義が上限超過し、かつ残余参照枠も埋まりきった場合のみ早期終了する
        if definitions_truncated and (
            references_truncated or len(references) > max(0, limit - len(definitions))
        ):
            break

        source_code = read_text_if_not_binary(abs_path)
        if source_code is None:
            continue

        searched_count += 1
        if fast_needle not in source_code:
            continue

        lines = split_source_lines(source_code)
        ext = abs_path.suffix.lower()

        extracted: Optional[Tuple[List[SymbolOccurrence], List[SymbolOccurrence]]] = None
        if ext in _PYTHON_EXTENSIONS:
            extracted = _extract_python_refs(
                source_code, rel_path, lines, cleaned_symbol, max_snippet_chars
            )
        if extracted is None:
            raw_defs, raw_refs = extract_fallback_refs(
                source_code, ext, lines, fallback_patterns, max_snippet_chars
            )
            extracted = (
                [
                    SymbolOccurrence(
                        file_path=rel_path,
                        line_number=line_no,
                        scope=scope,
                        snippet=snippet,
                        kind=RefKind.DEFINITION,
                    )
                    for line_no, scope, snippet in raw_defs
                ],
                [
                    SymbolOccurrence(
                        file_path=rel_path,
                        line_number=line_no,
                        scope=scope,
                        snippet=snippet,
                        kind=RefKind.REFERENCE,
                    )
                    for line_no, scope, snippet in raw_refs
                ],
            )

        file_defs, file_refs = extracted
        for item in file_defs:
            if len(definitions) >= limit:
                definitions_truncated = True
                break
            definitions.append(item)

        for item in file_refs:
            if len(references) >= limit:
                references_truncated = True
                break
            references.append(item)

    # 定義を優先保持した上で合計件数をmax_results以内に収める
    remaining_for_refs = max(0, limit - len(definitions))
    if len(references) > remaining_for_refs:
        references = references[:remaining_for_refs]
        references_truncated = True

    return SymbolRefsResult(
        symbol=cleaned_symbol,
        definitions=definitions,
        references=references,
        definitions_truncated=definitions_truncated,
        references_truncated=references_truncated,
        total_files_searched=searched_count,
    )

def format_symbol_refs(result: SymbolRefsResult) -> str:
    """シンボル定義・参照結果を省トークンなセクション付き1行形式へ整形する。"""
    lines: List[str] = ["[definitions]"]
    if result.definitions:
        lines.extend(
            f"{item.file_path} :: {item.scope} (L{item.line_number}): {item.snippet}"
            for item in result.definitions
        )
    elif not result.definitions_truncated:
        lines.append("(none)")
    if result.definitions_truncated:
        lines.append(
            f"... (definitions truncated at {len(result.definitions)}; "
            "narrow with path filter or increase max_results)"
        )

    lines.append("")
    lines.append("[references]")
    if result.references:
        lines.extend(
            f"{item.file_path} :: {item.scope} (L{item.line_number}): {item.snippet}"
            for item in result.references
        )
    elif not result.references_truncated:
        lines.append("(none)")
    if result.references_truncated:
        lines.append(
            f"... (references truncated at {len(result.references)}; "
            "narrow with path filter or increase max_results)"
        )
    return "\n".join(lines)

def extract_refs_report(
    project_root: Path,
    symbol: str,
    *,
    path_filter: Optional[str] = None,
    max_results: int = DEFAULT_MAX_RESULTS,
    max_snippet_chars: int = DEFAULT_MAX_SNIPPET_CHARS,
    target_files: Optional[List[Path]] = None,
) -> str:
    """シンボル定義・参照の抽出からレポート文字列生成までを一括実行する。"""
    result = find_symbol_refs(
        project_root,
        symbol,
        path_filter=path_filter,
        max_results=max_results,
        max_snippet_chars=max_snippet_chars,
        target_files=target_files,
    )
    return format_symbol_refs(result)
