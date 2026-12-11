"""Module: @role: ソースコードから特定ノード（関数・クラス・定数）や行範囲の構文単位抽出およびMarkdownスニペット整形を担当する。"""
import difflib
import os
import re
from pathlib import Path
from typing import TYPE_CHECKING, List, Optional, Sequence, Set, Tuple

from ..bloat_config import load_bloat_config_from_meta
from .bloat_detector import (
    BLOAT_FLAG_MARK,
    DEFAULT_BLOAT_MAX_CHARS,
    DEFAULT_BLOAT_MAX_LINES,
    is_file_bloated,
)
from .code_extractor_target import (
    ExtractedSegment,
    ParsedTargetSpec,
    SELECTOR_KIND_LINE_RANGE,
    SELECTOR_KIND_SYMBOL,
    SELECTOR_KIND_WILDCARD,
    TargetSelector,
    collect_available_symbol_names,
    extract_line_range_code,
    extract_node_code,
    extract_node_range,
    format_line_range,
    parse_structured_target_spec,
    parse_target_selector,
    parse_target_spec,
    split_source_lines,
)
from .patch.applier import _extract_blocks
from .scanner import (
    EXCLUDED_DIR_NAMES,
    EXCLUDED_EXTENSIONS,
    EXCLUDED_FILENAMES,
    build_scanner_ignore_spec,
    is_file_excluded_by_scanner,
)
from .token_counter import estimate_tokens

if TYPE_CHECKING:
    import pathspec

__all__ = [
    "DEFAULT_MAX_CHARS",
    "ExtractedSegment",
    "LANGUAGE_EXTENSIONS",
    "ParsedTargetSpec",
    "SELECTOR_KIND_LINE_RANGE",
    "SELECTOR_KIND_SYMBOL",
    "SELECTOR_KIND_WILDCARD",
    "TargetSelector",
    "detect_language",
    "extract_and_format_snippets",
    "extract_line_range_code",
    "extract_node_code",
    "extract_node_range",
    "format_file_path_header",
    "format_line_range",
    "format_snippet_header",
    "parse_structured_target_spec",
    "parse_target_selector",
    "parse_target_spec",
]

_BINARY_SNIFF_BYTES = 8192
_MAX_SUGGESTED_SYMBOLS = 20

DEFAULT_MAX_CHARS = 1_000_000

LANGUAGE_EXTENSIONS = {
    ".py": "python",
    ".ts": "typescript",
    ".tsx": "tsx",
    ".js": "javascript",
    ".jsx": "jsx",
    ".cpp": "cpp",
    ".hpp": "cpp",
    ".cc": "cpp",
    ".cxx": "cpp",
    ".c": "c",
    ".h": "c",
    ".rs": "rust",
    ".go": "go",
    ".java": "java",
    ".rb": "ruby",
    ".php": "php",
    ".cs": "csharp",
    ".dart": "dart",
    ".swift": "swift",
    ".html": "html",
    ".css": "css",
    ".scss": "scss",
    ".json": "json",
    ".yaml": "yaml",
    ".yml": "yaml",
    ".toml": "toml",
    ".md": "markdown",
    ".sh": "bash",
    ".sql": "sql",
}

def detect_language(path: Path) -> str:
    ext = path.suffix.lower()
    return LANGUAGE_EXTENSIONS.get(ext, "")

def format_file_path_header(rel_display_path: str, is_bloated: bool = False) -> str:
    """ファイルパスヘッダー文字列を生成し、肥大化ファイルには短いフラグマークを付与する。"""
    flag_suffix = f" {BLOAT_FLAG_MARK}" if is_bloated else ""
    return f"ファイルパス: {rel_display_path}{flag_suffix}"

def format_snippet_header(
    rel_display_path: str,
    *,
    is_bloated: bool = False,
    segments: Optional[Sequence[ExtractedSegment]] = None,
) -> str:
    """元ファイルパス・対象シンボル・切り出し行範囲が分かる軽量ヘッダを生成する。"""
    base = format_file_path_header(rel_display_path, is_bloated=is_bloated)
    if not segments:
        return base

    all_symbols = all(seg.kind == SELECTOR_KIND_SYMBOL and seg.symbol for seg in segments)
    if all_symbols:
        names = ", ".join(seg.symbol or "" for seg in segments)
        ranges = ", ".join(format_line_range(seg.start_line, seg.end_line) for seg in segments)
        return f"{base} ({names}) [{ranges}]"

    all_ranges = all(seg.kind == SELECTOR_KIND_LINE_RANGE for seg in segments)
    if all_ranges:
        ranges = ", ".join(format_line_range(seg.start_line, seg.end_line) for seg in segments)
        return f"{base} ({ranges})"

    mixed_labels: List[str] = []
    for seg in segments:
        line_label = format_line_range(seg.start_line, seg.end_line)
        if seg.kind == SELECTOR_KIND_SYMBOL and seg.symbol:
            mixed_labels.append(f"{seg.symbol}: {line_label}")
        else:
            mixed_labels.append(line_label)
    return f"{base} ({', '.join(mixed_labels)})"

def _is_covered_by_segments(
    start_line: int,
    end_line: int,
    existing_ranges: Sequence[Tuple[int, int]],
) -> bool:
    return any(s <= start_line and end_line <= e for s, e in existing_ranges)

def _resolve_dependencies_for_segments(
    lines: List[str],
    initial_segments: List[ExtractedSegment],
    *,
    language: str = "",
) -> List[ExtractedSegment]:
    """抽出済みセグメントから同一ファイル内の依存シンボルを自動解決して追加する。"""
    blocks = _extract_blocks(lines)
    block_names = [b[1] for b in blocks]

    resolved: List[ExtractedSegment] = list(initial_segments)
    covered_ranges: List[Tuple[int, int]] = [(s.start_line, s.end_line) for s in initial_segments]
    visited_symbols: Set[str] = {s.symbol for s in initial_segments if s.symbol}
    queue: List[ExtractedSegment] = list(initial_segments)

    while queue:
        current = queue.pop(0)
        node_text = current.code

        candidate_names: List[str] = []
        if current.symbol and "." in current.symbol:
            class_prefix = current.symbol.rsplit(".", 1)[0]
            for attr in re.findall(r"\b(?:self|cls|this)\.([a-zA-Z_][a-zA-Z0-9_]*)\b", node_text):
                candidate_names.append(f"{class_prefix}.{attr}")
        for name in block_names:
            # なぜ必要か: 単語境界で照合し、部分一致による無関係なノードの誤抽出を防止
            if re.search(rf"\b{re.escape(name)}\b", node_text):
                candidate_names.append(name)

        for dep_name in candidate_names:
            if dep_name in visited_symbols:
                continue
            visited_symbols.add(dep_name)
            dep_seg = extract_node_range(lines, dep_name, language=language)
            if dep_seg is None:
                continue
            if _is_covered_by_segments(dep_seg.start_line, dep_seg.end_line, covered_ranges):
                continue
            resolved.append(dep_seg)
            covered_ranges.append((dep_seg.start_line, dep_seg.end_line))
            queue.append(dep_seg)

    return resolved

def _resolve_display_path(target_path: Path, resolved_root: Path) -> str:
    try:
        return target_path.relative_to(resolved_root).as_posix()
    except ValueError:
        return target_path.as_posix()

def _resolve_target_path(path_str: str, resolved_root: Path) -> Path:
    raw_path = Path(path_str)
    return raw_path.resolve() if raw_path.is_absolute() else (resolved_root / raw_path).resolve()

def _try_resolve_existing_literal_path(cleaned: str, resolved_root: Path) -> Optional[Path]:
    """パス自体にコロンを含む実在パスを判定する（Windowsの不正パスOSErrorは非実在扱い）。"""
    try:
        candidate = _resolve_target_path(cleaned, resolved_root)
        return candidate if candidate.exists() else None
    except OSError:
        return None

def _collect_directory_files(
    dir_path: Path,
    resolved_root: Path,
    scanner_spec: Optional["pathspec.PathSpec"],
) -> List[Path]:
    """ディレクトリ配下から無視リスト適用後の対象ファイル一覧をソート済みで取得する。"""
    local_spec = build_scanner_ignore_spec(dir_path) if dir_path != resolved_root else None
    collected: List[Path] = []
    for root_str, dirs, files in os.walk(dir_path):
        current_dir = Path(root_str)
        pruned_dirs: List[str] = []
        for d in dirs:
            if d in EXCLUDED_DIR_NAMES:
                continue
            subdir = current_dir / d
            if local_spec is not None and local_spec.match_file(subdir.relative_to(dir_path).as_posix() + "/"):
                continue
            if scanner_spec is not None:
                try:
                    root_rel = subdir.resolve().relative_to(resolved_root).as_posix() + "/"
                    if scanner_spec.match_file(root_rel):
                        continue
                except (ValueError, OSError):
                    pass
            pruned_dirs.append(d)
        dirs[:] = pruned_dirs

        for filename in files:
            if filename in EXCLUDED_FILENAMES:
                continue
            file_path = current_dir / filename
            if file_path.suffix.lower() in EXCLUDED_EXTENSIONS:
                continue
            if local_spec is not None and local_spec.match_file(file_path.relative_to(dir_path).as_posix()):
                continue
            if is_file_excluded_by_scanner(file_path, resolved_root, ignore_spec=scanner_spec):
                continue
            collected.append(file_path)

    return sorted(collected, key=lambda p: _resolve_display_path(p, resolved_root))

def _read_text_file(target_path: Path, display_path: str) -> str:
    # なぜ必要か: 巨大バイナリの全量読込を避けるため先頭チャンクでNUL判定してから全体を読込む
    with target_path.open("rb") as f:
        head = f.read(_BINARY_SNIFF_BYTES)
        if b"\x00" in head:
            raise ValueError(f"バイナリファイルは抽出できません: '{display_path}'")
        rest = f.read()
    raw_bytes = head + rest
    try:
        return raw_bytes.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise ValueError(f"UTF-8テキストとして読み込めませんでした: '{display_path}'") from exc

def _extract_single_file_snippet(
    target_path: Path,
    selectors: Sequence[TargetSelector],
    resolved_root: Path,
    *,
    bloat_max_lines: int,
    bloat_max_chars: int,
    meta_excludes: Set[str],
    scanner_spec: Optional["pathspec.PathSpec"],
    with_deps: bool,
) -> Tuple[str, int]:
    rel_display_path = _resolve_display_path(target_path, resolved_root)
    lang = detect_language(target_path)
    content = _read_text_file(target_path, rel_display_path)
    lines = split_source_lines(content)
    file_bloated = is_file_bloated(
        target_path,
        resolved_root,
        max_lines=bloat_max_lines,
        max_chars=bloat_max_chars,
        exclude_paths=meta_excludes,
        lines=len(lines),
        chars=len(content),
        scanner_ignore_spec=scanner_spec,
    )
    file_header = format_file_path_header(rel_display_path, is_bloated=file_bloated)

    # ワイルドカード指定 (*): 定義されている関数・クラス・定数の一覧リストを出力
    if len(selectors) == 1 and selectors[0].kind == SELECTOR_KIND_WILDCARD:
        blocks = _extract_blocks(lines)
        if not blocks:
            text = f"{file_header} (定義ノード一覧: 0件)\n(定義されている関数・クラス・定数はありません)"
            return text, 1
        items_text = []
        for b_type, b_name, s_start, s_end in blocks:
            type_name = (
                "class"
                if b_type in ("class", "interface", "struct", "record", "enum", "protocol", "actor", "extension")
                else ("constant" if b_type == "constant" else "function")
            )
            items_text.append(f"  - [{type_name}] {b_name} (L{s_start + 1}-L{s_end})")
        summary_list = "\n".join(items_text)
        header = f"{file_header} (定義ノード一覧: {len(blocks)}件)"
        return f"{header}\n```text\n{summary_list}\n```", len(blocks)

    if not selectors:
        code_block = f"```{lang}\n{content.strip()}\n```" if content.strip() else f"```{lang}\n```"
        return f"{file_header}\n{code_block}", 1

    segments: List[ExtractedSegment] = []
    covered_ranges: List[Tuple[int, int]] = []

    for selector in selectors:
        if selector.kind == SELECTOR_KIND_WILDCARD:
            raise ValueError(f"ワイルドカード '*' は他のセレクタと同時指定できません: '{rel_display_path}'")

        if selector.kind == SELECTOR_KIND_LINE_RANGE:
            assert selector.start_line is not None
            seg = extract_line_range_code(
                lines,
                selector.start_line,
                selector.end_line,
                display_path=rel_display_path,
            )
        else:
            node_name = selector.symbol or selector.raw
            seg = extract_node_range(lines, node_name, language=lang)
            if seg is None:
                class_prefix = node_name.split(".", 1)[0] if "." in node_name else None
                available_names = collect_available_symbol_names(
                    lines,
                    language=lang,
                    class_prefix=class_prefix,
                )
                close_matches = difflib.get_close_matches(node_name, available_names, n=3, cutoff=0.5)
                if close_matches:
                    suggestion = f"もしかして: {', '.join(repr(m) for m in close_matches)} ですか？"
                elif available_names:
                    shown_names = available_names[:_MAX_SUGGESTED_SYMBOLS]
                    overflow = len(available_names) - len(shown_names)
                    suffix = f", ...他{overflow}件" if overflow > 0 else ""
                    suggestion = f"(利用可能なノード: {', '.join(shown_names)}{suffix})"
                else:
                    suggestion = "(定義されている関数・クラス・定数はありません)"
                raise KeyError(
                    f"ファイル '{rel_display_path}' 内に関数、クラス、または定数 '{node_name}' が見つかりませんでした。{suggestion}"
                )

        # なぜ必要か: 指定順序に依存せず包含関係にあるセレクタの重複出力を防止
        if not _is_covered_by_segments(seg.start_line, seg.end_line, covered_ranges):
            segments = [
                existing
                for existing in segments
                if not (seg.start_line <= existing.start_line and existing.end_line <= seg.end_line)
            ]
            covered_ranges = [
                (s, e)
                for s, e in covered_ranges
                if not (seg.start_line <= s and e <= seg.end_line)
            ]
            covered_ranges.append((seg.start_line, seg.end_line))
            segments.append(seg)

    if with_deps:
        segments = _resolve_dependencies_for_segments(lines, segments, language=lang)

    header = format_snippet_header(rel_display_path, is_bloated=file_bloated, segments=segments)
    merged_code = "\n\n".join(seg.code for seg in segments)
    code_block = f"```{lang}\n{merged_code}\n```"
    return f"{header}\n{code_block}", len(segments)

def extract_and_format_snippets(
    specs: List[str],
    project_root: Path,
    max_chars: int = DEFAULT_MAX_CHARS,
    with_deps: bool = False,
) -> Tuple[str, int, int]:
    """ファイル・ディレクトリ・シンボル・行範囲指定からコードを抽出しMarkdownスニペットへ整形する。"""
    if not specs:
        raise ValueError("コピー対象のファイルまたは要素が指定されていません。")

    resolved_root = project_root.resolve()
    meta_max_lines, meta_max_chars, meta_excludes = load_bloat_config_from_meta(resolved_root)
    bloat_max_lines = (
        int(meta_max_lines)
        if isinstance(meta_max_lines, int) and not isinstance(meta_max_lines, bool) and meta_max_lines > 0
        else DEFAULT_BLOAT_MAX_LINES
    )
    bloat_max_chars = (
        int(meta_max_chars)
        if isinstance(meta_max_chars, int) and not isinstance(meta_max_chars, bool) and meta_max_chars > 0
        else DEFAULT_BLOAT_MAX_CHARS
    )
    scanner_spec = build_scanner_ignore_spec(resolved_root)

    snippet_blocks: List[str] = []
    seen_full_files: Set[Path] = set()
    accumulated_chars = 0
    total_items = 0

    for spec in specs:
        cleaned = spec.strip()
        if not cleaned:
            raise ValueError("対象の指定が空です。")

        literal_path = _try_resolve_existing_literal_path(cleaned, resolved_root)
        if literal_path is not None:
            parsed = ParsedTargetSpec(path=cleaned, selectors=())
            target_path = literal_path
        else:
            parsed = parse_structured_target_spec(cleaned)
            try:
                target_path = _resolve_target_path(parsed.path, resolved_root)
                target_exists = target_path.exists()
            except OSError as exc:
                raise FileNotFoundError(f"ファイルが見つかりません: {parsed.path}") from exc
            if not target_exists:
                raise FileNotFoundError(f"ファイルが見つかりません: {target_path}")

        if target_path.is_dir():
            rel_dir = _resolve_display_path(target_path, resolved_root)
            if parsed.selectors:
                raise ValueError(
                    f"ディレクトリ '{rel_dir}' に対して行範囲またはシンボル指定はできません: '{cleaned}'"
                )
            dir_files = _collect_directory_files(target_path, resolved_root, scanner_spec)
            extracted_dir_count = 0
            for file_path in dir_files:
                resolved_file = file_path.resolve()
                if resolved_file in seen_full_files:
                    extracted_dir_count += 1
                    continue
                try:
                    block_text, item_count = _extract_single_file_snippet(
                        file_path,
                        (),
                        resolved_root,
                        bloat_max_lines=bloat_max_lines,
                        bloat_max_chars=bloat_max_chars,
                        meta_excludes=meta_excludes,
                        scanner_spec=scanner_spec,
                        with_deps=False,
                    )
                except (ValueError, OSError):
                    # なぜ必要か: ディレクトリ一括抽出時はバイナリ・非UTF-8・読込不可ファイルをスキップ
                    continue
                sep_len = 2 if snippet_blocks else 0
                accumulated_chars += sep_len + len(block_text)
                if accumulated_chars > max_chars:
                    raise ValueError(
                        f"抽出されたコードの総文字数 ({accumulated_chars:,} 文字) が上限 ({max_chars:,} 文字) を超えています。"
                        "--max-chars オプションで上限を引き上げるか、対象を絞り込んでください。"
                    )
                seen_full_files.add(resolved_file)
                snippet_blocks.append(block_text)
                total_items += item_count
                extracted_dir_count += 1
            if extracted_dir_count == 0:
                raise FileNotFoundError(
                    f"ディレクトリ '{rel_dir}' 内に抽出可能なテキストファイルが見つかりません。"
                )
            continue

        if not target_path.is_file():
            raise FileNotFoundError(f"ファイルが見つかりません: {target_path}")

        # なぜ必要か: 既に全文抽出済みの同一ファイル再指定による重複出力を防止
        if not parsed.selectors and target_path in seen_full_files:
            continue

        block_text, item_count = _extract_single_file_snippet(
            target_path,
            parsed.selectors,
            resolved_root,
            bloat_max_lines=bloat_max_lines,
            bloat_max_chars=bloat_max_chars,
            meta_excludes=meta_excludes,
            scanner_spec=scanner_spec,
            with_deps=with_deps,
        )
        if not parsed.selectors:
            seen_full_files.add(target_path)
        sep_len = 2 if snippet_blocks else 0
        accumulated_chars += sep_len + len(block_text)
        snippet_blocks.append(block_text)
        total_items += item_count

    formatted_result = "\n\n".join(snippet_blocks)
    char_count = len(formatted_result)

    if char_count > max_chars:
        raise ValueError(
            f"抽出されたコードの総文字数 ({char_count:,} 文字) が上限 ({max_chars:,} 文字) を超えています。"
            "--max-chars オプションで上限を引き上げるか、対象を絞り込んでください。"
        )

    estimated_tokens = estimate_tokens(formatted_result)
    return formatted_result, estimated_tokens, total_items
