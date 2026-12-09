"""Module: @role: プロジェクト内の順・逆インポート依存グラフの構築、循環安全な深さ指定探索、および軽量ツリー整形を担当する。"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
import re
from typing import Dict, List, Optional, Sequence, Set, Tuple

from aiskel.core.scanner import get_target_files
from aiskel.parsers.language_detector import get_parser_for_file
from aiskel.parsers.python_ast.dependency_analyzer import extract_dependencies_from_ast

DEFAULT_TRAVERSE_DEPTH = 1
_JS_TS_EXTENSIONS = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs")
_JS_TS_INDEX_FILES = tuple(f"index{ext}" for ext in _JS_TS_EXTENSIONS)
_JS_EXTRA_IMPORT_RE = re.compile(
    r"""(?:require\s*\(\s*|export\s+[^;]*?\s+from\s+|import\s*\(\s*)['"]([^'"]+)['"]"""
)

@dataclass
class DependencyGraph:
    project_root: Path
    files: Set[str] = field(default_factory=set)
    imports: Dict[str, List[str]] = field(default_factory=dict)
    imported_by: Dict[str, List[str]] = field(default_factory=dict)
    external_imports: Dict[str, List[str]] = field(default_factory=dict)

@dataclass
class DependencyNode:
    path: str
    depth: int
    children: List[DependencyNode] = field(default_factory=list)
    is_cycle: bool = False
    is_truncated: bool = False

def _normalize_rel_path(path_str: str) -> str:
    normalized = path_str.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.rstrip("/")

def _build_python_module_index(known_files: Set[str]) -> Dict[str, str]:
    """Pythonファイル群からモジュール表記（src有無・パッケージ含む）-> 相対パスの逆引き辞書を構築する。"""
    index: Dict[str, str] = {}
    for rel_path in sorted(known_files):
        if not rel_path.endswith(".py"):
            continue
        mod_path = rel_path[:-3]
        if mod_path.endswith("/__init__"):
            mod_path = mod_path[:-9]
        if not mod_path:
            continue
        full_mod = mod_path.replace("/", ".")
        index.setdefault(full_mod, rel_path)
        if full_mod.startswith("src."):
            index.setdefault(full_mod[4:], rel_path)
    return index

def _resolve_python_internal_dep(
    mod_name: str,
    module_index: Dict[str, str],
) -> Optional[str]:
    if mod_name in module_index:
        return module_index[mod_name]
    # from pkg.mod import symbol のように末尾にシンボル名が含まれる場合に親モジュールへフォールバック
    parts = mod_name.split(".")
    while len(parts) > 1:
        parts.pop()
        candidate = ".".join(parts)
        if candidate in module_index:
            return module_index[candidate]
    return None

def _resolve_relative_file_path(
    current_rel_path: str,
    raw_specifier: str,
    known_files: Set[str],
    extensions: Tuple[str, ...] = _JS_TS_EXTENSIONS,
    index_files: Tuple[str, ...] = _JS_TS_INDEX_FILES,
) -> Optional[str]:
    spec = raw_specifier.strip().replace("\\", "/")
    if not spec:
        return None

    base_dir = PurePosixPath(current_rel_path).parent
    if spec.startswith("."):
        joined = _normalize_posix_parts(base_dir / spec)
    elif spec.startswith("/"):
        joined = _normalize_posix_parts(PurePosixPath(spec.lstrip("/")))
    else:
        return None

    if not joined:
        return None

    candidates = [joined]
    for ext in extensions:
        if not joined.endswith(ext):
            candidates.append(f"{joined}{ext}")
    for idx in index_files:
        candidates.append(f"{joined}/{idx}")

    for cand in candidates:
        if cand in known_files:
            return cand
    return None

def _normalize_posix_parts(path: PurePosixPath) -> str:
    resolved_parts: List[str] = []
    for part in path.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not resolved_parts:
                return ""
            resolved_parts.pop()
        else:
            resolved_parts.append(part)
    return "/".join(resolved_parts)

def _extract_file_dependencies(
    file_path: Path,
    rel_path: str,
    known_files: Set[str],
    py_module_index: Dict[str, str],
) -> Tuple[List[str], List[str]]:
    try:
        source_code = file_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return [], []

    suffix = file_path.suffix.lower()
    if suffix == ".py":
        try:
            tree = ast.parse(source_code, filename=rel_path)
        except SyntaxError:
            return [], []
        entry = extract_dependencies_from_ast(tree, rel_path, known_project_files=known_files)
        internal_files: Set[str] = set()
        external_pkgs: Set[str] = set(entry.external_imports)
        for mod in entry.internal_imports:
            resolved = _resolve_python_internal_dep(mod, py_module_index)
            if resolved and resolved != rel_path:
                internal_files.add(resolved)
        return sorted(internal_files), sorted(external_pkgs)

    parser = get_parser_for_file(file_path)
    raw_modules: Set[str] = set()
    if parser is not None:
        try:
            _, _, entry = parser.parse_and_process(source_code, rel_path, set(), set())
            raw_modules.update(entry.imported_modules)
        except Exception:
            pass

    if suffix in _JS_TS_EXTENSIONS:
        raw_modules.update(_JS_EXTRA_IMPORT_RE.findall(source_code))

    internal_files = set()
    external_pkgs = set()
    for mod in raw_modules:
        resolved = _resolve_relative_file_path(rel_path, mod, known_files)
        if resolved and resolved != rel_path:
            internal_files.add(resolved)
        elif not mod.startswith("."):
            external_pkgs.add(mod)
    return sorted(internal_files), sorted(external_pkgs)

def build_dependency_graph(
    project_root: Path,
    target_files: Optional[List[Path]] = None,
) -> DependencyGraph:
    """プロジェクト全体のファイル走査と依存解析を実行し、順・逆インポートグラフを構築する。"""
    root = project_root.resolve()
    files = target_files if target_files is not None else get_target_files(root)

    rel_to_abs: Dict[str, Path] = {}
    for file_path in files:
        try:
            rel_str = _normalize_rel_path(file_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel_str = _normalize_rel_path(file_path.as_posix())
        rel_to_abs[rel_str] = file_path

    known_files = set(rel_to_abs.keys())
    py_module_index = _build_python_module_index(known_files)

    imports_map: Dict[str, List[str]] = {rel: [] for rel in known_files}
    imported_by_sets: Dict[str, Set[str]] = {rel: set() for rel in known_files}
    external_map: Dict[str, List[str]] = {}

    for rel_path, abs_path in sorted(rel_to_abs.items()):
        internal_deps, external_deps = _extract_file_dependencies(
            abs_path, rel_path, known_files, py_module_index
        )
        imports_map[rel_path] = internal_deps
        if external_deps:
            external_map[rel_path] = external_deps
        for dep in internal_deps:
            if dep in imported_by_sets:
                imported_by_sets[dep].add(rel_path)

    imported_by_map = {rel: sorted(callers) for rel, callers in imported_by_sets.items()}
    return DependencyGraph(
        project_root=root,
        files=known_files,
        imports=imports_map,
        imported_by=imported_by_map,
        external_imports=external_map,
    )

def resolve_target_path(graph: DependencyGraph, target: str) -> Optional[str]:
    """ユーザー指定パスまたはモジュール表記をグラフ内の正規化済み相対パスへ解決する。"""
    raw = target.strip()
    if not raw:
        return None

    candidate_path = Path(raw)
    if candidate_path.is_absolute():
        try:
            rel_abs = _normalize_rel_path(
                candidate_path.resolve().relative_to(graph.project_root.resolve()).as_posix()
            )
        except ValueError:
            return None
        return rel_abs if rel_abs in graph.files else None

    normalized = _normalize_rel_path(raw)
    if normalized in graph.files:
        return normalized

    # モジュール表記 (例: aiskel.core.scanner) からのフォールバック解決
    py_index = _build_python_module_index(graph.files)
    if normalized in py_index:
        return py_index[normalized]

    for ext in (".py", *_JS_TS_EXTENSIONS):
        candidate = f"{normalized}{ext}"
        if candidate in graph.files:
            return candidate
    return None

def traverse_dependencies(
    graph: DependencyGraph,
    target_path: str,
    reverse: bool = False,
    depth: int = DEFAULT_TRAVERSE_DEPTH,
) -> DependencyNode:
    """指定ファイルから順方向または逆方向の依存ツリーを深さ制限・循環検知付きで探索する。"""
    max_depth = max(0, depth)
    adjacency = graph.imported_by if reverse else graph.imports

    def _walk(current: str, current_depth: int, ancestors: Set[str]) -> DependencyNode:
        neighbors = adjacency.get(current, [])
        if current_depth >= max_depth:
            return DependencyNode(path=current, depth=current_depth, is_truncated=bool(neighbors))
        node = DependencyNode(path=current, depth=current_depth)
        next_ancestors = ancestors | {current}
        for neighbor in neighbors:
            if neighbor in next_ancestors:
                # 循環参照による無限再帰を防止し、循環エッジとして明示する
                node.children.append(DependencyNode(path=neighbor, depth=current_depth + 1, is_cycle=True))
                continue
            node.children.append(_walk(neighbor, current_depth + 1, next_ancestors))
        return node

    return _walk(target_path, 0, set())

def format_dependency_tree(
    root_node: DependencyNode,
    reverse: bool = False,
    include_external: bool = False,
    external_imports: Optional[Dict[str, List[str]]] = None,
) -> str:
    """依存ツリーをAI向けの高密度・省トークン形式テキストへ整形する。"""
    direction_label = "imported_by (reverse)" if reverse else "imports"
    lines: List[str] = [f"[{root_node.path}] ({direction_label})"]

    def _render_children(children: List[DependencyNode], prefix: str) -> None:
        total = len(children)
        for idx, child in enumerate(children):
            is_last = idx == total - 1
            branch = "└── " if is_last else "├── "
            if child.is_cycle:
                suffix = " (cycle)"
            elif child.is_truncated:
                suffix = " (...)"
            else:
                suffix = ""
            lines.append(f"{prefix}{branch}{child.path}{suffix}")
            if child.children:
                child_prefix = f"{prefix}{'    ' if is_last else '│   '}"
                _render_children(child.children, child_prefix)

    if root_node.children:
        _render_children(root_node.children, "")
    else:
        lines.append("  (none)")

    if include_external and not reverse and external_imports:
        ext_list = external_imports.get(root_node.path, [])
        if ext_list:
            lines.append(f"  external: {', '.join(ext_list)}")

    return "\n".join(lines)

def extract_deps_report(
    project_root: Path,
    targets: Sequence[str],
    reverse: bool = False,
    depth: int = DEFAULT_TRAVERSE_DEPTH,
    include_external: bool = False,
    both: bool = False,
    target_files: Optional[List[Path]] = None,
) -> str:
    """指定ターゲット群の順・逆インポート依存レポートを一括生成する。"""
    graph = build_dependency_graph(project_root, target_files=target_files)
    sections: List[str] = []

    for raw_target in targets:
        resolved = resolve_target_path(graph, raw_target)
        if resolved is None:
            sections.append(f"[{raw_target}]\n  (not found in project)")
            continue

        if both:
            fwd = traverse_dependencies(graph, resolved, reverse=False, depth=depth)
            rev = traverse_dependencies(graph, resolved, reverse=True, depth=depth)
            sections.append(
                format_dependency_tree(
                    fwd,
                    reverse=False,
                    include_external=include_external,
                    external_imports=graph.external_imports,
                )
            )
            sections.append(format_dependency_tree(rev, reverse=True))
        else:
            node = traverse_dependencies(graph, resolved, reverse=reverse, depth=depth)
            sections.append(
                format_dependency_tree(
                    node,
                    reverse=reverse,
                    include_external=include_external,
                    external_imports=graph.external_imports,
                )
            )

    return "\n\n".join(sections)
