"""Module: @role: 自動整理・自動分割向けに低トークンのインポート依存関係・参照シンボル・行番号付きアウトライン要約を生成する。"""

from __future__ import annotations

import ast
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
import re
from typing import List, Optional, Sequence, Set, Tuple

from .dependency_graph import (
    DependencyGraph,
    build_dependency_graph,
    resolve_target_path,
)
from .outline_extractor import extract_outline, format_outline

DEFAULT_MAX_SUMMARY_CHARS = 6000
DEFAULT_MAX_IMPORT_SNIPPET_CHARS = 3000
DEFAULT_MAX_TARGETS = 12
DEFAULT_MAX_IMPORTS_PER_FILE = 20
DEFAULT_MAX_IMPORTERS_PER_FILE = 15
DEFAULT_MAX_IMPORT_LINES_PER_IMPORTER = 3
DEFAULT_MAX_SYMBOLS_PER_FILE = 25
DEFAULT_MAX_LINE_CHARS = 140

_NON_PY_IMPORT_LINE_RE = re.compile(
    r"""^\s*(?:import\b|export\b[^;]*\bfrom\b|const\b.*=\s*require\s*\(|let\b.*=\s*require\s*\(|var\b.*=\s*require\s*\()"""
)

@dataclass(frozen=True)
class OrganizeContextLimits:
    """低トークン要約コンテキストの出力上限設定を保持する。"""

    max_chars: int = DEFAULT_MAX_SUMMARY_CHARS
    max_targets: int = DEFAULT_MAX_TARGETS
    max_imports_per_file: int = DEFAULT_MAX_IMPORTS_PER_FILE
    max_importers_per_file: int = DEFAULT_MAX_IMPORTERS_PER_FILE
    max_import_lines_per_importer: int = DEFAULT_MAX_IMPORT_LINES_PER_IMPORTER
    max_symbols_per_file: int = DEFAULT_MAX_SYMBOLS_PER_FILE
    include_outline: bool = True
    include_importer_lines: bool = True
    include_external_imports: bool = False

@dataclass(frozen=True)
class ImporterReference:
    """単一の被参照元ファイルにおける参照シンボルとインポート行を保持する。"""

    importer_path: str
    symbols: Tuple[str, ...] = ()
    import_lines: Tuple[str, ...] = ()

@dataclass(frozen=True)
class SymbolLineRange:
    """ファイル内トップレベルシンボルの種別・行番号範囲・簡易シグネチャを保持する。"""

    kind: str
    name: str
    start_line: int
    end_line: int
    signature: str

@dataclass
class FileOrganizeContext:
    """自動整理・分割に必要な単一ファイルの依存・アウトライン要約データ。"""

    rel_path: str
    total_lines: int = 0
    imports: Tuple[str, ...] = ()
    external_imports: Tuple[str, ...] = ()
    importers: Tuple[ImporterReference, ...] = ()
    total_importers: int = 0
    symbol_ranges: Tuple[SymbolLineRange, ...] = ()
    total_symbols: int = 0
    outline_fallback: str = ""

def _truncate_line(text: str, max_chars: int = DEFAULT_MAX_LINE_CHARS) -> str:
    compact = " ".join(text.strip().split())
    if len(compact) <= max_chars:
        return compact
    return compact[: max(1, max_chars - 3)] + "..."

def _python_module_candidates(rel_path: str) -> Set[str]:
    """Python相対パスからインポート照合用のモジュール名候補集合を生成する。"""
    if not rel_path.endswith(".py"):
        return set()
    mod_path = rel_path[:-3]
    if mod_path.endswith("/__init__"):
        mod_path = mod_path[:-9]
    if not mod_path:
        return set()
    full_mod = mod_path.replace("/", ".")
    candidates = {full_mod}
    if full_mod.startswith("src."):
        candidates.add(full_mod[4:])
    return candidates

def _resolve_relative_python_module(
    importer_rel_path: str,
    level: int,
    module: Optional[str],
) -> Optional[str]:
    """Pythonの相対インポート(level >= 1)を絶対モジュール表記へ解決する。"""
    if level <= 0 or not importer_rel_path.endswith(".py"):
        return module
    parts = list(PurePosixPath(importer_rel_path[:-3]).parts)
    if parts:
        parts.pop()
    up_count = level - 1
    if up_count > len(parts):
        return None
    base_parts = parts[: len(parts) - up_count] if up_count > 0 else parts
    if module:
        base_parts.extend(module.split("."))
    if not base_parts:
        return None
    return ".".join(base_parts)

def _match_python_module(candidate: Optional[str], target_mods: Set[str]) -> bool:
    if not candidate:
        return False
    if candidate in target_mods:
        return True
    if candidate.startswith("src.") and candidate[4:] in target_mods:
        return True
    return False

def _extract_python_importer_reference(
    importer_rel_path: str,
    source_code: str,
    target_rel_path: str,
    max_lines: int,
) -> ImporterReference:
    target_mods = _python_module_candidates(target_rel_path)
    if not target_mods:
        return ImporterReference(importer_path=importer_rel_path)
    try:
        tree = ast.parse(source_code, filename=importer_rel_path)
    except SyntaxError:
        return ImporterReference(importer_path=importer_rel_path)

    src_lines = source_code.splitlines()
    symbols: List[str] = []
    seen_symbols: Set[str] = set()
    matched_lines: List[str] = []

    # 行番号昇順で走査し、上限打ち切り時にファイル上部の主要インポートを優先保持する
    import_nodes = sorted(
        (n for n in ast.walk(tree) if isinstance(n, (ast.Import, ast.ImportFrom))),
        key=lambda n: (getattr(n, "lineno", 0), getattr(n, "col_offset", 0)),
    )

    for node in import_nodes:
        if isinstance(node, ast.Import):
            matched = False
            for alias in node.names:
                if _match_python_module(alias.name, target_mods):
                    matched = True
                    sym = alias.asname or alias.name
                    if sym not in seen_symbols:
                        seen_symbols.add(sym)
                        symbols.append(sym)
            if matched and len(matched_lines) < max_lines:
                lineno = getattr(node, "lineno", 0)
                if 1 <= lineno <= len(src_lines):
                    matched_lines.append(f"L{lineno}: {_truncate_line(src_lines[lineno - 1])}")
        elif isinstance(node, ast.ImportFrom):
            resolved_mod = (
                _resolve_relative_python_module(importer_rel_path, node.level, node.module)
                if node.level > 0
                else node.module
            )
            direct_match = _match_python_module(resolved_mod, target_mods)
            matched_aliases: List[str] = []
            for alias in node.names:
                if direct_match:
                    matched_aliases.append(alias.name)
                elif resolved_mod:
                    combined = f"{resolved_mod}.{alias.name}"
                    if _match_python_module(combined, target_mods):
                        matched_aliases.append(alias.name)
            if matched_aliases:
                for sym in matched_aliases:
                    if sym not in seen_symbols:
                        seen_symbols.add(sym)
                        symbols.append(sym)
                if len(matched_lines) < max_lines:
                    lineno = getattr(node, "lineno", 0)
                    end_lineno = getattr(node, "end_lineno", None) or lineno
                    if 1 <= lineno <= len(src_lines):
                        snippet = " ".join(
                            line.strip()
                            for line in src_lines[lineno - 1 : min(len(src_lines), end_lineno)]
                        )
                        matched_lines.append(f"L{lineno}: {_truncate_line(snippet)}")

    return ImporterReference(
        importer_path=importer_rel_path,
        symbols=tuple(symbols[:12]),
        import_lines=tuple(matched_lines),
    )

def _extract_non_python_importer_reference(
    importer_rel_path: str,
    source_code: str,
    target_rel_path: str,
    max_lines: int,
) -> ImporterReference:
    target_path = PurePosixPath(target_rel_path)
    target_stem = target_path.stem
    target_name = target_path.name
    # 短いファイル名の部分一致誤検知を防ぐためパス区切り・クォート境界で照合する
    target_pattern = re.compile(
        rf"""(?:['"/\\]){re.escape(target_name)}['"]|(?:['"/\\]){re.escape(target_stem)}(?:\.[^'"/\s]+)?['"]"""
    )
    matched_lines: List[str] = []
    for idx, line in enumerate(source_code.splitlines(), start=1):
        if len(matched_lines) >= max_lines:
            break
        if _NON_PY_IMPORT_LINE_RE.match(line) and target_pattern.search(line):
            matched_lines.append(f"L{idx}: {_truncate_line(line)}")
    return ImporterReference(
        importer_path=importer_rel_path,
        import_lines=tuple(matched_lines),
    )

def extract_importer_reference(
    project_root: Path,
    importer_rel_path: str,
    target_rel_path: str,
    *,
    max_lines: int = DEFAULT_MAX_IMPORT_LINES_PER_IMPORTER,
) -> ImporterReference:
    """被参照元ファイルから対象ファイルへのインポート行と参照シンボルを抽出する。"""
    abs_path = project_root / importer_rel_path
    try:
        source_code = abs_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ImporterReference(importer_path=importer_rel_path)

    if importer_rel_path.endswith(".py") and target_rel_path.endswith(".py"):
        return _extract_python_importer_reference(
            importer_rel_path,
            source_code,
            target_rel_path,
            max_lines=max(0, max_lines),
        )
    return _extract_non_python_importer_reference(
        importer_rel_path,
        source_code,
        target_rel_path,
        max_lines=max(0, max_lines),
    )

def _format_python_arg_names(args: ast.arguments) -> str:
    names = [a.arg for a in args.posonlyargs] + [a.arg for a in args.args]
    if args.vararg:
        names.append(f"*{args.vararg.arg}")
    names.extend(a.arg for a in args.kwonlyargs)
    if args.kwarg:
        names.append(f"**{args.kwarg.arg}")
    if len(names) > 4:
        return ", ".join(names[:4]) + ", ..."
    return ", ".join(names)

def _extract_python_symbol_ranges(
    source_code: str,
    rel_path: str,
    max_symbols: int,
) -> Tuple[List[SymbolLineRange], int]:
    try:
        tree = ast.parse(source_code, filename=rel_path)
    except SyntaxError:
        return [], 0

    all_symbols: List[SymbolLineRange] = []
    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            start = getattr(node, "lineno", 0)
            end = getattr(node, "end_lineno", None) or start
            method_names = [
                child.name
                for child in node.body
                if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef))
            ]
            methods_suffix = ""
            if method_names:
                shown = method_names[:5]
                extra = f", +{len(method_names) - 5}" if len(method_names) > 5 else ""
                methods_suffix = f" [{', '.join(shown)}{extra}]"
            all_symbols.append(
                SymbolLineRange(
                    kind="class",
                    name=node.name,
                    start_line=start,
                    end_line=end,
                    signature=f"class {node.name}{methods_suffix}",
                )
            )
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            start = getattr(node, "lineno", 0)
            end = getattr(node, "end_lineno", None) or start
            prefix = "async def" if isinstance(node, ast.AsyncFunctionDef) else "def"
            arg_text = _format_python_arg_names(node.args)
            all_symbols.append(
                SymbolLineRange(
                    kind="func",
                    name=node.name,
                    start_line=start,
                    end_line=end,
                    signature=f"{prefix} {node.name}({arg_text})",
                )
            )

    return all_symbols[:max_symbols], len(all_symbols)

def collect_organize_context(
    project_root: Path,
    target_paths: Sequence[str],
    *,
    graph: Optional[DependencyGraph] = None,
    target_files: Optional[List[Path]] = None,
    limits: Optional[OrganizeContextLimits] = None,
) -> List[FileOrganizeContext]:
    """対象ファイル群の依存関係・被参照シンボル・軽量アウトラインを収集する。"""
    cfg = limits or OrganizeContextLimits()
    root = project_root.resolve()
    dep_graph = graph if graph is not None else build_dependency_graph(root, target_files=target_files)

    resolved_targets: List[str] = []
    seen_targets: Set[str] = set()
    for raw_target in target_paths:
        resolved = resolve_target_path(dep_graph, raw_target)
        if resolved is None or resolved in seen_targets:
            continue
        seen_targets.add(resolved)
        resolved_targets.append(resolved)
        if len(resolved_targets) >= max(1, cfg.max_targets):
            break

    contexts: List[FileOrganizeContext] = []
    for rel_path in resolved_targets:
        abs_path = root / rel_path
        total_lines = 0
        source_code = ""
        try:
            source_code = abs_path.read_text(encoding="utf-8", errors="replace")
            total_lines = len(source_code.splitlines())
        except OSError:
            pass

        imports_list = dep_graph.imports.get(rel_path, [])
        external_list = dep_graph.external_imports.get(rel_path, []) if cfg.include_external_imports else []
        raw_importers = dep_graph.imported_by.get(rel_path, [])

        importer_refs: List[ImporterReference] = []
        for importer_path in raw_importers[: max(0, cfg.max_importers_per_file)]:
            if cfg.include_importer_lines:
                importer_refs.append(
                    extract_importer_reference(
                        root,
                        importer_path,
                        rel_path,
                        max_lines=cfg.max_import_lines_per_importer,
                    )
                )
            else:
                importer_refs.append(ImporterReference(importer_path=importer_path))

        symbol_ranges: List[SymbolLineRange] = []
        total_symbols = 0
        outline_fallback = ""
        if cfg.include_outline:
            if rel_path.endswith(".py") and source_code:
                symbol_ranges, total_symbols = _extract_python_symbol_ranges(
                    source_code,
                    rel_path,
                    max_symbols=max(1, cfg.max_symbols_per_file),
                )
            else:
                # 非Pythonファイルは既存のoutline_extractorを再利用して重複実装を避ける
                outline_res = extract_outline(
                    root,
                    target=rel_path,
                    include_private=False,
                    use_cache=True,
                    max_files=1,
                    target_files=target_files,
                )
                if outline_res.files:
                    outline_text = format_outline(outline_res, compact=True)
                    outline_lines = [
                        line for line in outline_text.splitlines() if not line.startswith("# Outline:")
                    ]
                    outline_fallback = "\n".join(outline_lines[:10])

        contexts.append(
            FileOrganizeContext(
                rel_path=rel_path,
                total_lines=total_lines,
                imports=tuple(imports_list[: max(0, cfg.max_imports_per_file)]),
                external_imports=tuple(external_list[:10]),
                importers=tuple(importer_refs),
                total_importers=len(raw_importers),
                symbol_ranges=tuple(symbol_ranges),
                total_symbols=total_symbols,
                outline_fallback=outline_fallback,
            )
        )

    return contexts

def format_organize_context(
    contexts: Sequence[FileOrganizeContext],
    *,
    limits: Optional[OrganizeContextLimits] = None,
    header: str = "### Pre-fetched Dependency & Outline Summary",
) -> str:
    """収集済みのFileOrganizeContext一覧を低トークンかつ文字数上限付きテキストへ整形する。"""
    if not contexts:
        return ""

    cfg = limits or OrganizeContextLimits()
    max_chars = max(400, cfg.max_chars)
    blocks: List[str] = [header]
    used_chars = len(header)
    omitted_files = 0

    for idx, ctx in enumerate(contexts):
        file_lines: List[str] = [
            f"[{ctx.rel_path}] ({ctx.total_lines} lines)" if ctx.total_lines > 0 else f"[{ctx.rel_path}]"
        ]
        if ctx.imports:
            file_lines.append(f"  imports: {', '.join(ctx.imports)}")
        else:
            file_lines.append("  imports: (none)")

        if cfg.include_external_imports and ctx.external_imports:
            file_lines.append(f"  external: {', '.join(ctx.external_imports)}")

        if ctx.importers:
            file_lines.append(f"  imported_by ({ctx.total_importers}):")
            for ref in ctx.importers:
                sym_part = f" [symbols: {', '.join(ref.symbols)}]" if ref.symbols else ""
                file_lines.append(f"    - {ref.importer_path}{sym_part}")
                for imp_line in ref.import_lines:
                    file_lines.append(f"        {imp_line}")
            if ctx.total_importers > len(ctx.importers):
                file_lines.append(
                    f"    ... (+{ctx.total_importers - len(ctx.importers)} more importers)"
                )
        else:
            file_lines.append("  imported_by: (none)")

        if cfg.include_outline:
            if ctx.symbol_ranges:
                file_lines.append("  outline:")
                for sym in ctx.symbol_ranges:
                    file_lines.append(
                        f"    - L{sym.start_line}-L{sym.end_line}: {_truncate_line(sym.signature, 110)}"
                    )
                if ctx.total_symbols > len(ctx.symbol_ranges):
                    file_lines.append(
                        f"    ... (+{ctx.total_symbols - len(ctx.symbol_ranges)} more symbols)"
                    )
            elif ctx.outline_fallback:
                file_lines.append("  outline:")
                for line in ctx.outline_fallback.splitlines():
                    file_lines.append(f"    {line}")

        block_text = "\n".join(file_lines)
        # 1件目だけは上限超過でも最低限の先頭切り詰めで出力し、空出力を防ぐ
        if used_chars + len(block_text) + 2 > max_chars:
            if idx == 0:
                remaining = max(120, max_chars - used_chars - 60)
                blocks.append(block_text[:remaining].rstrip() + "\n  ... (truncated)")
                omitted_files = len(contexts) - 1
            else:
                omitted_files = len(contexts) - idx
            break

        blocks.append(block_text)
        used_chars += len(block_text) + 2

    if omitted_files > 0:
        blocks.append(f"... ({omitted_files} more target file(s) omitted to save tokens)")

    return "\n\n".join(blocks)

def build_organize_context_summary(
    project_root: Path,
    target_paths: Sequence[str],
    *,
    graph: Optional[DependencyGraph] = None,
    target_files: Optional[List[Path]] = None,
    limits: Optional[OrganizeContextLimits] = None,
    header: str = "### Pre-fetched Dependency & Outline Summary",
) -> str:
    """対象ファイル群の低トークン依存関係・アウトライン要約を一括生成する。"""
    contexts = collect_organize_context(
        project_root,
        target_paths,
        graph=graph,
        target_files=target_files,
        limits=limits,
    )
    return format_organize_context(contexts, limits=limits, header=header)

def build_import_relations_snippet(
    project_root: Path,
    target_paths: Sequence[str],
    *,
    graph: Optional[DependencyGraph] = None,
    target_files: Optional[List[Path]] = None,
    max_chars: int = DEFAULT_MAX_IMPORT_SNIPPET_CHARS,
    max_importers_per_file: int = 10,
) -> str:
    """インポート関係（import元・被参照元・参照シンボル行）のみを極小トークンで動的補完用に生成する。"""
    limits = OrganizeContextLimits(
        max_chars=max_chars,
        max_importers_per_file=max_importers_per_file,
        max_import_lines_per_importer=2,
        include_outline=False,
        include_importer_lines=True,
        include_external_imports=False,
    )
    return build_organize_context_summary(
        project_root,
        target_paths,
        graph=graph,
        target_files=target_files,
        limits=limits,
        header="### Dynamic Import Relations Summary",
    )
