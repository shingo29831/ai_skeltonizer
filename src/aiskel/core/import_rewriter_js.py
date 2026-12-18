"""Module: @role: JS/TSソースコードの相対インポート・エクスポート・require文の解析および自動書き換えを担当する。"""

from __future__ import annotations

from pathlib import PurePosixPath
import posixpath
from typing import Callable, Dict, List, Optional, Set, Tuple

JS_TS_EXTENSIONS: Tuple[str, ...] = (".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs")
JS_TS_INDEX_FILES: Tuple[str, ...] = tuple(f"index{ext}" for ext in JS_TS_EXTENSIONS)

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
    normalize_posix_parts: Callable[[PurePosixPath], str],
) -> Optional[str]:
    spec = raw_specifier.strip().replace("\\", "/")
    if not spec.startswith("."):
        return None
    base_dir = PurePosixPath(source_old_rel).parent
    joined = normalize_posix_parts(base_dir / spec)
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

def rewrite_js_ts_source(
    source: str,
    current_rel: str,
    source_old_rel: str,
    known_old_files: Set[str],
    move_map: Dict[str, str],
    *,
    normalize_posix_parts: Callable[[PurePosixPath], str],
    apply_span_edits: Callable[[str, List[Tuple[int, int, str]]], Tuple[str, int]],
) -> Tuple[str, int]:
    """JS/TSソース内の相対インポート・エクスポート・require指定子を移動マップに従い書き換える。"""
    spans = _extract_js_specifier_spans(source)
    edits: List[Tuple[int, int, str]] = []
    for start, end, raw_spec in spans:
        if not raw_spec.startswith("."):
            continue
        target_old = _resolve_js_relative_target(
            source_old_rel, raw_spec, known_old_files, normalize_posix_parts
        )
        if not target_old:
            continue
        target_new = move_map.get(target_old, target_old)
        if target_old == target_new and source_old_rel == current_rel:
            continue
        new_spec = _compute_js_relative_spec(current_rel, target_new, raw_spec, target_old)
        if new_spec != raw_spec:
            edits.append((start, end, new_spec))
    return apply_span_edits(source, edits)
