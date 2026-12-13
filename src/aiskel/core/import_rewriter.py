"""Module: @role: ファイル移動・リネームに伴うPythonおよびJS/TSのインポート文自動書き換えエンジンを提供する。"""

from __future__ import annotations

import ast
from dataclasses import dataclass, field
import io
from pathlib import Path, PurePosixPath
import posixpath
import tokenize
from typing import Dict, List, Mapping, Optional, Sequence, Set, Tuple

from aiskel.core.scanner import get_target_files

PYTHON_EXTENSIONS: Tuple[str, ...] = (".py",)
JS_TS_EXTENSIONS: Tuple[str, ...] = (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs")
JS_TS_INDEX_FILES: Tuple[str, ...] = tuple(f"index{ext}" for ext in JS_TS_EXTENSIONS)
SUPPORTED_EXTENSIONS: Tuple[str, ...] = PYTHON_EXTENSIONS + JS_TS_EXTENSIONS

_TS_JS_EXT_FALLBACK: Dict[str, Tuple[str, ...]] = {
    ".js": (".ts", ".tsx", ".js", ".jsx"),
    ".jsx": (".tsx", ".jsx", ".ts", ".js"),
    ".mjs": (".mts", ".mjs"),
    ".cjs": (".cts", ".cjs"),
}
_JS_NON_REEXPORT_KEYWORDS: Set[str] = {
    "default", "const", "let", "var", "function", "class",
    "async", "interface", "enum", "abstract", "declare",
}

@dataclass
class RewriteFileChange:
    """単一ファイルに対するインポート書き換え結果。"""

    rel_path: str
    original_content: str
    updated_content: str
    rewrite_count: int

@dataclass
class ImportRewriteResult:
    """プロジェクト全体のインポート書き換え結果サマリー。"""

    changes: Dict[str, RewriteFileChange] = field(default_factory=dict)
    total_rewrites: int = 0
    updated_files: List[str] = field(default_factory=list)

    @property
    def has_changes(self) -> bool:
        return bool(self.changes)

def normalize_rel_path(path_str: str) -> str:
    """プロジェクトルート基準のPOSIX相対パスへ正規化する。"""
    normalized = path_str.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.rstrip("/")

def _normalize_posix_parts(path: PurePosixPath) -> str:
    resolved: List[str] = []
    for part in path.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not resolved:
                return ""
            resolved.pop()
        else:
            resolved.append(part)
    return "/".join(resolved)

def _split_py_module_variants(rel_path: str) -> Tuple[str, Optional[str]]:
    if not rel_path.endswith(".py"):
        return "", None
    mod_path = rel_path[:-3]
    if mod_path.endswith("/__init__"):
        mod_path = mod_path[:-9]
    if not mod_path:
        return "", None
    full_mod = mod_path.replace("/", ".")
    stripped = full_mod[4:] if full_mod.startswith("src.") else None
    return full_mod, stripped

def _build_py_module_index(known_files: Set[str]) -> Dict[str, str]:
    index: Dict[str, str] = {}
    for rel_path in sorted(known_files):
        full_mod, stripped = _split_py_module_variants(rel_path)
        if not full_mod:
            continue
        index.setdefault(full_mod, rel_path)
        if stripped:
            index.setdefault(stripped, rel_path)
    return index

def _format_py_module(target_rel: str, prefer_src_prefix: bool) -> Optional[str]:
    full_mod, stripped = _split_py_module_variants(target_rel)
    if not full_mod:
        return None
    if prefer_src_prefix:
        return full_mod
    return stripped or full_mod

def _py_module_parts(rel_path: str) -> List[str]:
    if not rel_path.endswith(".py"):
        return []
    mod_path = rel_path[:-3]
    if mod_path.endswith("/__init__"):
        mod_path = mod_path[:-9]
    return [p for p in mod_path.split("/") if p]

def _resolve_py_relative_target(
    source_old_rel: str,
    level: int,
    module: Optional[str],
    known_old_files: Set[str],
) -> Optional[str]:
    base_dir = PurePosixPath(source_old_rel).parent
    for _ in range(max(0, level - 1)):
        if not base_dir.parts:
            return None
        base_dir = base_dir.parent

    if module:
        rel_sub = module.replace(".", "/")
        cand_dir = _normalize_posix_parts(base_dir / rel_sub)
    else:
        cand_dir = _normalize_posix_parts(base_dir)

    if not cand_dir:
        return None
    for cand in (f"{cand_dir}.py", f"{cand_dir}/__init__.py"):
        if cand in known_old_files:
            return cand
    return None

def _compute_py_relative_spec(current_rel: str, target_new_rel: str) -> Optional[str]:
    """移動後の現在ファイルから対象ファイルへのPython相対インポート表記を計算する。"""
    cur_dir_parts = list(PurePosixPath(current_rel).parent.parts)
    tgt_parts = _py_module_parts(target_new_rel)
    if not cur_dir_parts or not tgt_parts:
        return None

    min_pkg_depth = 2 if (cur_dir_parts[0] == "src" and tgt_parts[0] == "src") else 1
    common = 0
    for a, b in zip(cur_dir_parts, tgt_parts):
        if a != b:
            break
        common += 1

    # パッケージルートを超える相対インポートは実行時ImportErrorになるため絶対表記へフォールバックさせる
    if common < min_pkg_depth:
        return None

    new_level = len(cur_dir_parts) - common + 1
    tail = ".".join(tgt_parts[common:])
    return ("." * new_level) + tail

def _compute_line_offsets(source: str) -> Tuple[List[str], List[int]]:
    lines = source.splitlines(keepends=True)
    offsets = [0]
    total = 0
    for line in lines:
        total += len(line)
        offsets.append(total)
    return lines, offsets

def _ast_pos_to_char_pos(lines: List[str], lineno: int, byte_col: int) -> Tuple[int, int]:
    # ASTのcol_offsetはUTF-8バイト位置のため非ASCII行でのズレを防ぐため文字位置へ変換する
    if 1 <= lineno <= len(lines):
        raw = lines[lineno - 1].encode("utf-8")
        char_col = len(raw[:byte_col].decode("utf-8", errors="ignore"))
        return lineno, char_col
    return lineno, byte_col

def _pos_to_offset(line_offsets: List[int], pos: Tuple[int, int]) -> int:
    lineno, col = pos
    if lineno - 1 < len(line_offsets):
        return line_offsets[lineno - 1] + col
    return line_offsets[-1]

def _apply_span_edits(source: str, edits: List[Tuple[int, int, str]]) -> Tuple[str, int]:
    if not edits:
        return source, 0
    sorted_edits = sorted(edits, key=lambda item: (item[0], item[1]), reverse=True)
    result = source
    last_start = len(source) + 1
    applied = 0
    for start, end, replacement in sorted_edits:
        if end > last_start or start < 0 or end < start:
            continue
        if result[start:end] == replacement:
            continue
        result = result[:start] + replacement + result[end:]
        last_start = start
        applied += 1
    return result, applied

def _find_token_index(
    tokens: List[tokenize.TokenInfo],
    target_pos: Tuple[int, int],
) -> Optional[int]:
    for idx, tok in enumerate(tokens):
        if tok.start == target_pos:
            return idx
    return None

def _collect_py_import_statement_edits(
    node: ast.Import,
    tokens: List[tokenize.TokenInfo],
    lines: List[str],
    line_offsets: List[int],
    py_old_index: Dict[str, str],
    move_map: Dict[str, str],
) -> List[Tuple[int, int, str]]:
    start_pos = _ast_pos_to_char_pos(lines, node.lineno, node.col_offset)
    start_idx = _find_token_index(tokens, start_pos)
    if start_idx is None or tokens[start_idx].string != "import":
        return []

    edits: List[Tuple[int, int, str]] = []
    idx = start_idx + 1
    n_tokens = len(tokens)
    while idx < n_tokens:
        tok = tokens[idx]
        if tok.type in (tokenize.NEWLINE, tokenize.ENDMARKER) or tok.string == ";":
            break
        if tok.type in (tokenize.NL, tokenize.COMMENT, tokenize.INDENT, tokenize.DEDENT) or tok.string == ",":
            idx += 1
            continue
        if tok.type == tokenize.NAME:
            mod_start = tok.start
            mod_end = tok.end
            parts = [tok.string]
            idx += 1
            while idx < n_tokens and tokens[idx].string == ".":
                idx += 1
                if idx < n_tokens and tokens[idx].type == tokenize.NAME:
                    parts.append(tokens[idx].string)
                    mod_end = tokens[idx].end
                    idx += 1
            mod_name = ".".join(parts)
            target_old = py_old_index.get(mod_name)
            if target_old and target_old in move_map:
                new_mod = _format_py_module(move_map[target_old], mod_name.startswith("src."))
                if new_mod and new_mod != mod_name:
                    edits.append((
                        _pos_to_offset(line_offsets, mod_start),
                        _pos_to_offset(line_offsets, mod_end),
                        new_mod,
                    ))
            while idx < n_tokens:
                cur = tokens[idx]
                if cur.string in (",", ";") or cur.type in (tokenize.NEWLINE, tokenize.ENDMARKER):
                    break
                idx += 1
            continue
        idx += 1
    return edits

def _build_from_import_line(indent: str, module_spec: str, aliases: List[Tuple[str, Optional[str]]]) -> str:
    rendered = [f"{name} as {asname}" if asname else name for name, asname in aliases]
    return f"{indent}from {module_spec} import {', '.join(rendered)}"

def _resolve_py_submod_target(
    source_old_rel: str,
    node: ast.ImportFrom,
    alias_name: str,
    known_old_files: Set[str],
    py_old_index: Dict[str, str],
) -> Optional[str]:
    if node.level > 0:
        sub_mod = f"{node.module}.{alias_name}" if node.module else alias_name
        return _resolve_py_relative_target(source_old_rel, node.level, sub_mod, known_old_files)
    if node.module:
        return py_old_index.get(f"{node.module}.{alias_name}")
    return None

def _compute_from_parent_spec(
    current_rel: str,
    target_new_rel: str,
    was_relative: bool,
    prefer_src_prefix: bool,
) -> Optional[Tuple[str, str]]:
    """サブモジュール単体インポート用の (親モジュール指定子, モジュール名) を計算する。"""
    if not target_new_rel.endswith(".py"):
        return None
    tgt_parts = _py_module_parts(target_new_rel)
    if not tgt_parts:
        return None
    mod_leaf = tgt_parts[-1]
    parent_parts = tgt_parts[:-1]

    if was_relative:
        cur_dir_parts = list(PurePosixPath(current_rel).parent.parts)
        min_pkg_depth = 2 if (cur_dir_parts and cur_dir_parts[0] == "src" and tgt_parts[0] == "src") else 1
        common = 0
        for a, b in zip(cur_dir_parts, parent_parts):
            if a != b:
                break
            common += 1
        if common >= min_pkg_depth:
            new_level = len(cur_dir_parts) - common + 1
            tail = ".".join(parent_parts[common:])
            return ("." * new_level) + tail, mod_leaf

    if not parent_parts:
        return None
    if not prefer_src_prefix and parent_parts[0] == "src" and len(parent_parts) > 1:
        parent_parts = parent_parts[1:]
    return ".".join(parent_parts), mod_leaf

def _collect_py_import_from_edits(
    node: ast.ImportFrom,
    tokens: List[tokenize.TokenInfo],
    lines: List[str],
    line_offsets: List[int],
    current_rel: str,
    source_old_rel: str,
    known_old_files: Set[str],
    py_old_index: Dict[str, str],
    move_map: Dict[str, str],
) -> List[Tuple[int, int, str]]:
    start_pos = _ast_pos_to_char_pos(lines, node.lineno, node.col_offset)
    start_idx = _find_token_index(tokens, start_pos)
    if start_idx is None or tokens[start_idx].string != "from":
        return []

    import_kw_idx: Optional[int] = None
    idx = start_idx + 1
    while idx < len(tokens):
        if tokens[idx].string == "import":
            import_kw_idx = idx
            break
        if tokens[idx].type in (tokenize.NEWLINE, tokenize.ENDMARKER):
            break
        idx += 1
    if import_kw_idx is None:
        return []

    spec_tokens = [
        t for t in tokens[start_idx + 1 : import_kw_idx]
        if t.type not in (tokenize.NL, tokenize.COMMENT)
    ]
    if not spec_tokens:
        return []

    spec_start_off = _pos_to_offset(line_offsets, spec_tokens[0].start)
    spec_end_off = _pos_to_offset(line_offsets, spec_tokens[-1].end)
    old_spec = ("." * node.level) + (node.module or "")
    prefer_src = bool(node.module and node.module.startswith("src."))

    if node.module:
        if node.level > 0:
            target_old = _resolve_py_relative_target(source_old_rel, node.level, node.module, known_old_files)
        else:
            target_old = py_old_index.get(node.module)

        if target_old:
            target_new = move_map.get(target_old, target_old)
            if target_old != target_new or (node.level > 0 and source_old_rel != current_rel):
                if node.level > 0:
                    new_spec = _compute_py_relative_spec(current_rel, target_new)
                    if new_spec is None:
                        new_spec = _format_py_module(target_new, prefer_src)
                else:
                    new_spec = _format_py_module(target_new, prefer_src)
                if new_spec and new_spec != old_spec:
                    return [(spec_start_off, spec_end_off, new_spec)]

    moved_groups: Dict[str, List[Tuple[str, Optional[str]]]] = {}
    remaining_aliases: List[Tuple[str, Optional[str]]] = []
    any_submod_changed = False

    for alias in node.names:
        if alias.name == "*":
            remaining_aliases.append((alias.name, alias.asname))
            continue
        sub_old = _resolve_py_submod_target(source_old_rel, node, alias.name, known_old_files, py_old_index)
        if sub_old:
            sub_new = move_map.get(sub_old, sub_old)
            if sub_old != sub_new or (node.level > 0 and source_old_rel != current_rel):
                computed = _compute_from_parent_spec(current_rel, sub_new, node.level > 0, prefer_src)
                if computed:
                    new_parent_spec, new_leaf = computed
                    if new_parent_spec != old_spec or new_leaf != alias.name:
                        # 元の参照名を壊さないようリネーム時はasエイリアスを補完する
                        effective_as = alias.asname if alias.asname else (alias.name if new_leaf != alias.name else None)
                        moved_groups.setdefault(new_parent_spec, []).append((new_leaf, effective_as))
                        any_submod_changed = True
                        continue
        remaining_aliases.append((alias.name, alias.asname))

    if any_submod_changed and node.end_lineno is not None and node.end_col_offset is not None:
        end_pos = _ast_pos_to_char_pos(lines, node.end_lineno, node.end_col_offset)
        stmt_start = _pos_to_offset(line_offsets, start_pos)
        stmt_end = _pos_to_offset(line_offsets, end_pos)
        raw_line = lines[node.lineno - 1] if 1 <= node.lineno <= len(lines) else ""
        # 同一行の前置文を複製しないよう行頭空白のみをインデントとして抽出する
        indent = raw_line[: len(raw_line) - len(raw_line.lstrip(" \t"))]

        new_lines: List[str] = []
        if remaining_aliases:
            new_lines.append(_build_from_import_line("", old_spec, remaining_aliases))
        for new_parent, aliases in moved_groups.items():
            prefix = "" if not new_lines else indent
            new_lines.append(_build_from_import_line(prefix, new_parent, aliases))
        return [(stmt_start, stmt_end, "\n".join(new_lines))]

    if node.level > 0 and not node.module:
        target_old = _resolve_py_relative_target(source_old_rel, node.level, None, known_old_files)
        if target_old:
            target_new = move_map.get(target_old, target_old)
            if target_old != target_new or source_old_rel != current_rel:
                new_spec = _compute_py_relative_spec(current_rel, target_new)
                if new_spec is None:
                    new_spec = _format_py_module(target_new, prefer_src)
                if new_spec and new_spec != old_spec:
                    return [(spec_start_off, spec_end_off, new_spec)]

    return []

def _rewrite_python_source(
    source: str,
    current_rel: str,
    source_old_rel: str,
    known_old_files: Set[str],
    py_old_index: Dict[str, str],
    move_map: Dict[str, str],
) -> Tuple[str, int]:
    try:
        tree = ast.parse(source, filename=current_rel)
    except SyntaxError:
        return source, 0

    try:
        tokens = list(tokenize.generate_tokens(io.StringIO(source).readline))
    except (tokenize.TokenError, IndentationError):
        return source, 0

    lines, line_offsets = _compute_line_offsets(source)
    edits: List[Tuple[int, int, str]] = []

    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            edits.extend(
                _collect_py_import_statement_edits(node, tokens, lines, line_offsets, py_old_index, move_map)
            )
        elif isinstance(node, ast.ImportFrom):
            edits.extend(
                _collect_py_import_from_edits(
                    node, tokens, lines, line_offsets, current_rel, source_old_rel,
                    known_old_files, py_old_index, move_map,
                )
            )

    return _apply_span_edits(source, edits)

def _tokenize_js_code(source: str) -> List[Tuple[str, str, int, int]]:
    """コメントとテンプレートリテラル本体を除外してJS/TSコードトークンを抽出する。"""
    tokens: List[Tuple[str, str, int, int]] = []
    n = len(source)
    i = 0
    while i < n:
        ch = source[i]
        if ch.isspace():
            i += 1
            continue
        if ch == "/" and i + 1 < n and source[i + 1] == "/":
            i += 2
            while i < n and source[i] != "\n":
                i += 1
            continue
        if ch == "/" and i + 1 < n and source[i + 1] == "*":
            i += 2
            while i + 1 < n and not (source[i] == "*" and source[i + 1] == "/"):
                i += 1
            i += 2
            continue
        if ch in ("'", '"'):
            quote = ch
            start = i
            i += 1
            while i < n:
                if source[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if source[i] == quote:
                    i += 1
                    break
                i += 1
            tokens.append(("STR", source[start:i], start, i))
            continue
        if ch == "`":
            # テンプレートリテラル内の疑似import文字列を誤置換しないため全体をスキップ
            i += 1
            brace_depth = 0
            while i < n:
                if source[i] == "\\" and i + 1 < n:
                    i += 2
                    continue
                if source[i] == "$" and i + 1 < n and source[i + 1] == "{":
                    brace_depth += 1
                    i += 2
                    continue
                if brace_depth > 0:
                    if source[i] == "{":
                        brace_depth += 1
                    elif source[i] == "}":
                        brace_depth -= 1
                    i += 1
                    continue
                if source[i] == "`":
                    i += 1
                    break
                i += 1
            continue
        if ch.isalpha() or ch in ("_", "$"):
            start = i
            i += 1
            while i < n and (source[i].isalnum() or source[i] in ("_", "$")):
                i += 1
            tokens.append(("ID", source[start:i], start, i))
            continue
        tokens.append(("SYM", ch, i, i + 1))
        i += 1
    return tokens

def _extract_js_specifier_spans(source: str) -> List[Tuple[int, int, str]]:
    """JS/TSソースからimport/export/requireの文字列リテラル内部スパンを抽出する。"""
    tokens = _tokenize_js_code(source)
    spans: List[Tuple[int, int, str]] = []
    n = len(tokens)
    in_import_export = False

    for idx, (kind, val, start, end) in enumerate(tokens):
        if kind == "SYM" and val == ";":
            in_import_export = False
            continue
        if kind == "ID" and val in ("import", "export"):
            if val == "import" and idx + 1 < n and tokens[idx + 1][1] == ".":
                continue
            if val == "import" and idx + 2 < n and tokens[idx + 1][1] == "(" and tokens[idx + 2][0] == "STR":
                s_tok = tokens[idx + 2]
                spans.append((s_tok[2] + 1, s_tok[3] - 1, s_tok[1][1:-1]))
                continue
            if val == "import" and idx + 1 < n and tokens[idx + 1][0] == "STR":
                s_tok = tokens[idx + 1]
                spans.append((s_tok[2] + 1, s_tok[3] - 1, s_tok[1][1:-1]))
                continue
            # セミコロン省略時に後続の無関係なfromを誤検出しないよう宣言exportを除外
            if val == "export" and idx + 1 < n and tokens[idx + 1][0] == "ID" and tokens[idx + 1][1] in _JS_NON_REEXPORT_KEYWORDS:
                continue
            in_import_export = True
            continue
        if kind == "ID" and val == "from" and in_import_export:
            if idx + 1 < n and tokens[idx + 1][0] == "STR":
                s_tok = tokens[idx + 1]
                spans.append((s_tok[2] + 1, s_tok[3] - 1, s_tok[1][1:-1]))
                in_import_export = False
            continue
        if kind == "ID" and val == "require":
            prev_is_dot = idx > 0 and tokens[idx - 1][1] == "."
            if not prev_is_dot and idx + 2 < n and tokens[idx + 1][1] == "(" and tokens[idx + 2][0] == "STR":
                s_tok = tokens[idx + 2]
                spans.append((s_tok[2] + 1, s_tok[3] - 1, s_tok[1][1:-1]))
    return spans

def _resolve_js_relative_target(
    source_old_rel: str,
    raw_specifier: str,
    known_old_files: Set[str],
) -> Optional[str]:
    spec = raw_specifier.strip().replace("\\", "/")
    if not spec.startswith("."):
        return None
    base_dir = PurePosixPath(source_old_rel).parent
    joined = _normalize_posix_parts(base_dir / spec)
    if not joined:
        return None

    candidates: List[str] = [joined]
    # TypeScript ESM形式で .js 拡張子指定が .ts/.tsx 実体を指すケースへ対応
    for ext, fallbacks in _TS_JS_EXT_FALLBACK.items():
        if joined.endswith(ext):
            stem = joined[: -len(ext)]
            for fb in fallbacks:
                candidates.append(f"{stem}{fb}")
            break

    for ext in JS_TS_EXTENSIONS:
        if not joined.endswith(ext):
            candidates.append(f"{joined}{ext}")
    for idx_file in JS_TS_INDEX_FILES:
        candidates.append(f"{joined}/{idx_file}")

    for cand in candidates:
        if cand in known_old_files:
            return cand
    return None

def _compute_js_relative_spec(
    current_rel: str,
    target_new_rel: str,
    raw_specifier: str,
    target_old_rel: str,
) -> str:
    cur_dir = PurePosixPath(current_rel).parent.as_posix()
    rel = posixpath.relpath(target_new_rel, start="." if cur_dir in ("", ".") else cur_dir)
    if not rel.startswith("."):
        rel = f"./{rel}"

    raw_clean = raw_specifier.strip().replace("\\", "/")
    raw_ext = PurePosixPath(raw_clean).suffix.lower()
    old_ext = PurePosixPath(target_old_rel).suffix.lower()
    new_ext = PurePosixPath(target_new_rel).suffix.lower()

    if raw_ext in JS_TS_EXTENSIONS:
        # 元の指定子がTS-ESM形式(.jsで.tsを参照)なら指定子拡張子を維持し、通常は移動先の実拡張子を使う
        if raw_ext != old_ext and raw_ext in _TS_JS_EXT_FALLBACK and new_ext in _TS_JS_EXT_FALLBACK[raw_ext]:
            if rel.endswith(new_ext):
                rel = rel[: -len(new_ext)] + raw_ext
        return rel

    if new_ext and rel.endswith(new_ext):
        rel = rel[: -len(new_ext)]
    old_is_index = (
        PurePosixPath(target_old_rel).stem == "index"
        and not raw_clean.rstrip("/").endswith("/index")
        and raw_clean != "./index"
    )
    if old_is_index and rel.endswith("/index"):
        rel = rel[: -len("/index")] or "."
    return rel

def _rewrite_js_ts_source(
    source: str,
    current_rel: str,
    source_old_rel: str,
    known_old_files: Set[str],
    move_map: Dict[str, str],
) -> Tuple[str, int]:
    spans = _extract_js_specifier_spans(source)
    edits: List[Tuple[int, int, str]] = []
    for start, end, raw_spec in spans:
        if not raw_spec.startswith("."):
            continue
        target_old = _resolve_js_relative_target(source_old_rel, raw_spec, known_old_files)
        if not target_old:
            continue
        target_new = move_map.get(target_old, target_old)
        if target_old == target_new and source_old_rel == current_rel:
            continue
        new_spec = _compute_js_relative_spec(current_rel, target_new, raw_spec, target_old)
        if new_spec != raw_spec:
            edits.append((start, end, new_spec))
    return _apply_span_edits(source, edits)

def rewrite_imports_for_moves(
    project_root: Path,
    move_map: Mapping[str, str],
    virtual_files: Optional[Mapping[str, Optional[str]]] = None,
    target_files: Optional[Sequence[Path]] = None,
) -> ImportRewriteResult:
    """ファイル移動マップに基づき、プロジェクト内および移動先自身のインポート文を一括再計算する。"""
    root = project_root.resolve()
    normalized_moves: Dict[str, str] = {}
    for raw_old, raw_new in move_map.items():
        old_rel = normalize_rel_path(raw_old)
        new_rel = normalize_rel_path(raw_new)
        if old_rel and new_rel and old_rel != new_rel:
            normalized_moves[old_rel] = new_rel

    if not normalized_moves:
        return ImportRewriteResult()

    reverse_moves: Dict[str, str] = {new_p: old_p for old_p, new_p in normalized_moves.items()}
    v_files: Dict[str, Optional[str]] = {
        normalize_rel_path(k): v for k, v in (virtual_files or {}).items()
    }

    scanned = list(target_files) if target_files is not None else get_target_files(root)
    disk_files: Dict[str, Path] = {}
    for file_path in scanned:
        try:
            rel = normalize_rel_path(file_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel = normalize_rel_path(file_path.as_posix())
        disk_files[rel] = file_path

    # 移動前後のどのタイミングで呼ばれても解決できるよう、旧ファイル集合を復元する
    known_old_files: Set[str] = set(disk_files.keys())
    known_old_files.update(normalized_moves.keys())
    for v_rel, v_content in v_files.items():
        if v_content is not None and v_rel not in reverse_moves:
            known_old_files.add(v_rel)
    py_old_index = _build_py_module_index(known_old_files)

    active_rel_paths: Set[str] = set(disk_files.keys())
    for old_rel in normalized_moves:
        if old_rel not in reverse_moves:
            active_rel_paths.discard(old_rel)
    for new_rel in normalized_moves.values():
        active_rel_paths.add(new_rel)
    for v_rel, v_content in v_files.items():
        if v_content is None:
            active_rel_paths.discard(v_rel)
        else:
            active_rel_paths.add(v_rel)

    changes: Dict[str, RewriteFileChange] = {}
    total_rewrites = 0

    for current_rel in sorted(active_rel_paths):
        suffix = PurePosixPath(current_rel).suffix.lower()
        if suffix not in SUPPORTED_EXTENSIONS:
            continue

        source_old_rel = reverse_moves.get(current_rel, current_rel)
        original_content: Optional[str] = None
        if current_rel in v_files and v_files[current_rel] is not None:
            original_content = v_files[current_rel]
        elif current_rel in disk_files:
            try:
                original_content = disk_files[current_rel].read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
        elif source_old_rel in disk_files:
            try:
                original_content = disk_files[source_old_rel].read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
        if original_content is None:
            continue

        if suffix in PYTHON_EXTENSIONS:
            updated, count = _rewrite_python_source(
                original_content, current_rel, source_old_rel, known_old_files, py_old_index, normalized_moves
            )
        else:
            updated, count = _rewrite_js_ts_source(
                original_content, current_rel, source_old_rel, known_old_files, normalized_moves
            )

        if count > 0 and updated != original_content:
            changes[current_rel] = RewriteFileChange(
                rel_path=current_rel,
                original_content=original_content,
                updated_content=updated,
                rewrite_count=count,
            )
            total_rewrites += count

    return ImportRewriteResult(
        changes=changes,
        total_rewrites=total_rewrites,
        updated_files=sorted(changes.keys()),
    )

def apply_rewrite_result(project_root: Path, result: ImportRewriteResult) -> List[str]:
    """ImportRewriteResultの書き換え内容をディスクへ反映し、更新した相対パス一覧を返す。"""
    root = project_root.resolve()
    written: List[str] = []
    for rel_path in result.updated_files:
        change = result.changes[rel_path]
        target_path = (root / rel_path).resolve()
        if not target_path.is_relative_to(root):
            raise ValueError(f"書き込み先がプロジェクトルート外を指しています: {rel_path}")
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_text(change.updated_content, encoding="utf-8")
        written.append(rel_path)
    return written
