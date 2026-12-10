"""Module: @role: ターゲット指定（パス・行範囲・シンボル）の解析および行範囲・構文ノード切り出しを担当する。"""
import ast
import re
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from .syntax_block_editor import extract_blocks, find_block_range

SELECTOR_KIND_WILDCARD = "wildcard"
SELECTOR_KIND_LINE_RANGE = "line_range"
SELECTOR_KIND_SYMBOL = "symbol"

_HYPHEN_RANGE_RE = re.compile(r"^(?:[Ll]?(\d+))?\s*-\s*(?:[Ll]?(\d+))?$")
_SINGLE_LINE_RE = re.compile(r"^\d+$")
_MALFORMED_RANGE_RE = re.compile(r"^[Ll]?\d*\s*-")

@dataclass(frozen=True)
class TargetSelector:
    """ファイル内の単一抽出対象（行範囲・シンボル・ワイルドカード）を表す。"""

    raw: str
    kind: str
    symbol: Optional[str] = None
    start_line: Optional[int] = None
    end_line: Optional[int] = None

@dataclass(frozen=True)
class ParsedTargetSpec:
    """パス文字列と抽出セレクタ列に分解されたターゲット指定を保持する。"""

    path: str
    selectors: Tuple[TargetSelector, ...]

@dataclass(frozen=True)
class ExtractedSegment:
    """切り出された単一コード断片と1始まり行範囲・対象シンボル情報を保持する。"""

    code: str
    start_line: int
    end_line: int
    symbol: Optional[str] = None
    kind: str = SELECTOR_KIND_SYMBOL

def split_source_lines(content: str) -> List[str]:
    """Python ASTおよびエディタ行番号と一致する規則(\\r\\n/\\r/\\nのみ)で行分割する。"""
    if not content:
        return []
    normalized = content.replace("\r\n", "\n").replace("\r", "\n")
    if normalized.endswith("\n"):
        normalized = normalized[:-1]
    return normalized.split("\n")

def parse_target_spec(spec: str) -> Tuple[str, List[str]]:
    """ターゲット指定文字列をファイルパスとカンマ区切りセレクタ一覧へ分解する。"""
    cleaned_spec = spec.strip()
    if not cleaned_spec:
        raise ValueError("対象の指定が空です。")

    # なぜ必要か: Windowsドライブレター(例: C:\...)のコロンをセレクタ区切りと誤認しないため
    start_search_idx = 0
    if len(cleaned_spec) >= 2 and cleaned_spec[1] == ":" and cleaned_spec[0].isalpha():
        start_search_idx = 2

    colon_idx = cleaned_spec.find(":", start_search_idx)
    if colon_idx == -1:
        return cleaned_spec, []

    path_part = cleaned_spec[:colon_idx].strip()
    if not path_part:
        raise ValueError(f"ファイルパスが空です: '{cleaned_spec}'")

    nodes_part = cleaned_spec[colon_idx + 1:].strip()
    nodes = [n.strip() for n in nodes_part.split(",") if n.strip()]
    return path_part, nodes

def parse_target_selector(token: str) -> TargetSelector:
    """単一のセレクタ文字列をワイルドカード・行範囲・シンボルのいずれかへ解析する。"""
    cleaned = token.strip()
    if not cleaned:
        raise ValueError("抽出対象のセレクタが空です。")

    if cleaned == "*":
        return TargetSelector(raw=cleaned, kind=SELECTOR_KIND_WILDCARD)

    range_match = _HYPHEN_RANGE_RE.match(cleaned)
    if range_match:
        start_str, end_str = range_match.group(1), range_match.group(2)
        if not start_str and not end_str:
            raise ValueError(f"無効な行範囲指定です: '{cleaned}'")
        start_line = int(start_str) if start_str else 1
        end_line = int(end_str) if end_str else None
        if start_line < 1 or (end_line is not None and end_line < 1):
            raise ValueError(f"行番号は1以上で指定してください: '{cleaned}'")
        if end_line is not None and end_line < start_line:
            raise ValueError(
                f"無効な行範囲指定です: '{cleaned}' (開始行 {start_line} が終了行 {end_line} を超えています)"
            )
        return TargetSelector(
            raw=cleaned,
            kind=SELECTOR_KIND_LINE_RANGE,
            start_line=start_line,
            end_line=end_line,
        )

    if _SINGLE_LINE_RE.match(cleaned):
        line_no = int(cleaned)
        if line_no < 1:
            raise ValueError(f"行番号は1以上で指定してください: '{cleaned}'")
        return TargetSelector(
            raw=cleaned,
            kind=SELECTOR_KIND_LINE_RANGE,
            start_line=line_no,
            end_line=line_no,
        )

    if _MALFORMED_RANGE_RE.match(cleaned):
        raise ValueError(f"無効な行範囲指定です: '{cleaned}'")

    return TargetSelector(raw=cleaned, kind=SELECTOR_KIND_SYMBOL, symbol=cleaned)

def parse_structured_target_spec(spec: str) -> ParsedTargetSpec:
    """ターゲット指定文字列をパスと構造化セレクタ列へ変換する。"""
    path_part, raw_tokens = parse_target_spec(spec)
    selectors = tuple(parse_target_selector(tok) for tok in raw_tokens)
    return ParsedTargetSpec(path=path_part, selectors=selectors)

def format_line_range(start_line: int, end_line: int) -> str:
    """1始まり閉区間の行範囲を軽量ラベル（例: L10-L50 / L42）へ整形する。"""
    if start_line == end_line:
        return f"L{start_line}"
    return f"L{start_line}-L{end_line}"

def extract_line_range_code(
    lines: List[str],
    start_line: int,
    end_line: Optional[int] = None,
    *,
    display_path: str = "",
) -> ExtractedSegment:
    """1始まり閉区間で行範囲を切り出し、実際の開始/終了行付きセグメントを返す。"""
    total_lines = len(lines)
    path_label = f" '{display_path}'" if display_path else ""
    if total_lines == 0:
        raise ValueError(f"ファイル{path_label}は空のため行範囲を抽出できません。")
    if start_line < 1:
        raise ValueError(f"行番号は1以上で指定してください: {start_line}")
    if start_line > total_lines:
        raise ValueError(
            f"指定された開始行 {start_line} はファイル{path_label}の総行数 ({total_lines}行) を超えています。"
        )
    if end_line is not None and end_line < start_line:
        raise ValueError(
            f"開始行 {start_line} が終了行 {end_line} を超えています。"
        )

    actual_end = total_lines if end_line is None else min(end_line, total_lines)
    selected_lines = lines[start_line - 1:actual_end]
    return ExtractedSegment(
        code="\n".join(selected_lines),
        start_line=start_line,
        end_line=actual_end,
        symbol=None,
        kind=SELECTOR_KIND_LINE_RANGE,
    )

def _trim_trailing_blank_end(lines: List[str], start_idx: int, end_idx: int) -> int:
    """切り出し終端の余剰空行を除外し、実効コード最終行の次インデックスを返す。"""
    trimmed = min(end_idx, len(lines))
    while trimmed > start_idx + 1 and not lines[trimmed - 1].strip():
        trimmed -= 1
    return trimmed

def _advance_past_class_header(lines: List[str], start_idx: int, end_idx: int) -> int:
    """先頭デコレータ・属性およびクラス宣言行を飛ばし、クラス本体先頭行インデックスを返す。"""
    idx = start_idx
    while idx < end_idx:
        stripped = lines[idx].strip()
        if stripped.startswith("@") or (stripped.startswith("[") and stripped.endswith("]")):
            idx += 1
            continue
        break
    return min(idx + 1, end_idx)

def _collect_assign_target_names(target: ast.AST) -> List[str]:
    if isinstance(target, ast.Name):
        return [target.id]
    if isinstance(target, (ast.Tuple, ast.List)):
        names: List[str] = []
        for elt in target.elts:
            names.extend(_collect_assign_target_names(elt))
        return names
    return []

def _find_python_ast_node_in_body(
    body: Sequence[ast.stmt],
    name: str,
    *,
    containers_only: bool = False,
) -> Optional[ast.stmt]:
    """AST文リストから定義ノードを検索する（型・関数定義を定数代入より優先）。"""
    for stmt in body:
        if isinstance(stmt, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)) and stmt.name == name:
            return stmt
    if containers_only:
        return None
    for stmt in body:
        if isinstance(stmt, ast.Assign):
            for target in stmt.targets:
                if name in _collect_assign_target_names(target):
                    return stmt
        elif isinstance(stmt, ast.AnnAssign):
            if name in _collect_assign_target_names(stmt.target):
                return stmt
    return None

def _python_ast_node_to_segment(
    lines: List[str],
    node: ast.stmt,
    symbol_name: str,
) -> Optional[ExtractedSegment]:
    end_lineno = getattr(node, "end_lineno", None)
    if end_lineno is None:
        return None
    decorators = getattr(node, "decorator_list", None) or []
    start_lineno = min((d.lineno for d in decorators), default=node.lineno)
    if start_lineno < 1 or end_lineno < start_lineno or end_lineno > len(lines):
        return None
    trimmed_end = _trim_trailing_blank_end(lines, start_lineno - 1, end_lineno)
    return ExtractedSegment(
        code="\n".join(lines[start_lineno - 1:trimmed_end]).rstrip(),
        start_line=start_lineno,
        end_line=trimmed_end,
        symbol=symbol_name,
        kind=SELECTOR_KIND_SYMBOL,
    )

def _extract_python_ast_segment(
    lines: List[str],
    node_name: str,
) -> Tuple[Optional[ExtractedSegment], bool]:
    """Python ASTでシンボルを厳密抽出し、(抽出結果, 親クラス実在で未検出フラグ)を返す。"""
    raw_parts = node_name.split(".")
    if any(not p.strip() for p in raw_parts):
        return None, False
    parts = [p.strip() for p in raw_parts]

    source = "\n".join(lines)
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return None, False

    if len(parts) == 1:
        target_name = parts[0]
        top_node = _find_python_ast_node_in_body(tree.body, target_name)
        if top_node is not None:
            return _python_ast_node_to_segment(lines, top_node, node_name), False
        # なぜ必要か: トップレベルにない場合にクラス内メソッド単体指定との後方互換を維持
        for stmt in tree.body:
            if isinstance(stmt, ast.ClassDef):
                member = _find_python_ast_node_in_body(stmt.body, target_name)
                if member is not None:
                    return _python_ast_node_to_segment(lines, member, node_name), False
        return None, False

    current_body: Sequence[ast.stmt] = tree.body
    parent_matched = False
    for part in parts[:-1]:
        container = _find_python_ast_node_in_body(current_body, part, containers_only=True)
        if container is None:
            if not parent_matched:
                # なぜ必要か: クラス名不一致時に同名関数・メソッドへフォールバックする既存挙動を維持
                leaf = parts[-1]
                fallback_node = _find_python_ast_node_in_body(tree.body, leaf)
                if fallback_node is None:
                    for stmt in tree.body:
                        if isinstance(stmt, ast.ClassDef):
                            fallback_node = _find_python_ast_node_in_body(stmt.body, leaf)
                            if fallback_node is not None:
                                break
                if fallback_node is not None:
                    return _python_ast_node_to_segment(lines, fallback_node, node_name), False
            return None, parent_matched
        parent_matched = True
        current_body = getattr(container, "body", [])

    leaf_node = _find_python_ast_node_in_body(current_body, parts[-1])
    if leaf_node is not None:
        return _python_ast_node_to_segment(lines, leaf_node, node_name), False
    return None, parent_matched

def _extract_regex_symbol_segment(
    lines: List[str],
    node_name: str,
) -> Optional[ExtractedSegment]:
    """汎用構文ブロック検出器を用いてシンボルとその1始まり行範囲を抽出する。"""
    if "." not in node_name:
        for block_type in ("class", "def", "function", "constant"):
            start_idx, end_idx = find_block_range(lines, node_name, block_type)
            if start_idx != -1 and end_idx != -1:
                trimmed_end = _trim_trailing_blank_end(lines, start_idx, end_idx)
                return ExtractedSegment(
                    code="\n".join(lines[start_idx:trimmed_end]).rstrip(),
                    start_line=start_idx + 1,
                    end_line=trimmed_end,
                    symbol=node_name,
                    kind=SELECTOR_KIND_SYMBOL,
                )
        return None

    raw_parts = node_name.split(".")
    if any(not p.strip() for p in raw_parts):
        return None
    parts = [p.strip() for p in raw_parts]

    scope_start = 0
    scope_end = len(lines)
    parent_found = False

    for part in parts[:-1]:
        scope_lines = lines[scope_start:scope_end]
        rel_start, rel_end = find_block_range(scope_lines, part, "class")
        if rel_start == -1 or rel_end == -1:
            parent_found = False
            break
        parent_found = True
        abs_class_start = scope_start + rel_start
        abs_class_end = scope_start + rel_end
        # なぜ必要か: デコレータ・クラス宣言行への誤再マッチを防ぎクラス本体のみを対象化
        scope_start = _advance_past_class_header(lines, abs_class_start, abs_class_end)
        scope_end = abs_class_end

    if parent_found:
        member_scope = lines[scope_start:scope_end]
        for block_type in ("class", "def", "function", "constant"):
            rel_start, rel_end = find_block_range(member_scope, parts[-1], block_type)
            if rel_start != -1 and rel_end != -1:
                abs_start = scope_start + rel_start
                abs_end = _trim_trailing_blank_end(lines, abs_start, scope_start + rel_end)
                return ExtractedSegment(
                    code="\n".join(lines[abs_start:abs_end]).rstrip(),
                    start_line=abs_start + 1,
                    end_line=abs_end,
                    symbol=node_name,
                    kind=SELECTOR_KIND_SYMBOL,
                )
        return None

    # なぜ必要か: クラス名が不一致でも同名メソッドが存在すればフォールバック取得して作業中断を防止
    leaf = parts[-1]
    for block_type in ("def", "function", "constant"):
        start_idx, end_idx = find_block_range(lines, leaf, block_type)
        if start_idx != -1 and end_idx != -1:
            trimmed_end = _trim_trailing_blank_end(lines, start_idx, end_idx)
            return ExtractedSegment(
                code="\n".join(lines[start_idx:trimmed_end]).rstrip(),
                start_line=start_idx + 1,
                end_line=trimmed_end,
                symbol=node_name,
                kind=SELECTOR_KIND_SYMBOL,
            )
    return None

def extract_node_range(
    lines: List[str],
    node_name: str,
    *,
    language: str = "",
) -> Optional[ExtractedSegment]:
    """指定シンボル（Class / Class.method / function / constant）の切り出し断片と行範囲を返す。"""
    cleaned_name = node_name.strip()
    if not cleaned_name:
        return None

    if language in ("python", ""):
        ast_segment, parent_matched_missing = _extract_python_ast_segment(lines, cleaned_name)
        if ast_segment is not None:
            return ast_segment
        if parent_matched_missing and language == "python":
            return None

    return _extract_regex_symbol_segment(lines, cleaned_name)

def extract_node_code(lines: List[str], node_name: str) -> Optional[List[str]]:
    """指定シンボルのコード行リストを返す（既存呼び出しとの後方互換インターフェース）。"""
    segment = extract_node_range(lines, node_name)
    if segment is None:
        return None
    return lines[segment.start_line - 1:segment.end_line]

def collect_available_symbol_names(
    lines: List[str],
    *,
    language: str = "",
    class_prefix: Optional[str] = None,
) -> List[str]:
    """エラー時の候補サジェスト用にファイル内の利用可能シンボル名一覧を収集する。"""
    names: List[str] = []
    seen = set()

    def _add(name: str) -> None:
        if name and name not in seen:
            seen.add(name)
            names.append(name)

    if language in ("python", ""):
        try:
            tree = ast.parse("\n".join(lines))
            for stmt in tree.body:
                if isinstance(stmt, ast.ClassDef):
                    _add(stmt.name)
                    if class_prefix == stmt.name:
                        for member in stmt.body:
                            if isinstance(member, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
                                _add(f"{stmt.name}.{member.name}")
                            elif isinstance(member, ast.Assign):
                                for target in member.targets:
                                    for attr in _collect_assign_target_names(target):
                                        _add(f"{stmt.name}.{attr}")
                            elif isinstance(member, ast.AnnAssign):
                                for attr in _collect_assign_target_names(member.target):
                                    _add(f"{stmt.name}.{attr}")
                elif isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    _add(stmt.name)
                elif isinstance(stmt, ast.Assign):
                    for target in stmt.targets:
                        for attr in _collect_assign_target_names(target):
                            _add(attr)
                elif isinstance(stmt, ast.AnnAssign):
                    for attr in _collect_assign_target_names(stmt.target):
                        _add(attr)
            if names:
                return names
        except SyntaxError:
            pass

    for _, block_name, _, _ in extract_blocks(lines):
        _add(block_name)
    return names
