"""Module: @role: 抽出されたaiskelコマンド（c/deps/find/refs/outline）および引き継ぎプレースホルダー引数のパス・オプション検証とCLI引数構築を行う。"""
from dataclasses import dataclass
from pathlib import Path
from typing import FrozenSet, List, Optional, Sequence, Set, Tuple

from .aistudio_command_tokens import (
    _ALLOWED_BOOL_FLAGS,
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    CommandValidationError,
    _format_display_token,
    _scan_command_tokens,
    _tokenize_command_line,
    _unwrap_single_outer_backtick,
    normalize_subcommand_kind,
)
from .code_extractor_target import parse_structured_target_spec

_GLOB_META_CHARS = frozenset({"*", "?", "[", "]"})
_DEPS_SHORT_BOOL_CHARS = frozenset({"r", "b", "e"})
_FIND_SHORT_BOOL_CHARS = frozenset({"r", "E", "s"})

@dataclass(frozen=True)
class _CommonFlags:
    max_chars: Optional[int] = None
    no_focus: bool = False
    no_paste: bool = False
    no_error_clipboard: bool = False

@dataclass(frozen=True)
class _ParsedDepsCommand:
    targets: Tuple[str, ...]
    reverse: bool
    both: bool
    depth: Optional[int]
    include_external: bool
    common: _CommonFlags

@dataclass(frozen=True)
class _ParsedFindCommand:
    query: str
    path_arg: Optional[str]
    path_filter: Optional[str]
    regex: bool
    case_sensitive: bool
    max_results: Optional[int]
    max_snippet_chars: Optional[int]
    common: _CommonFlags

@dataclass(frozen=True)
class _ParsedRefsCommand:
    symbol: str
    path_arg: Optional[str]
    path_filter: Optional[str]
    max_results: Optional[int]
    max_snippet_chars: Optional[int]
    common: _CommonFlags

@dataclass(frozen=True)
class _ParsedOutlineCommand:
    targets: Tuple[str, ...]
    include_private: bool
    compact: Optional[bool]
    no_cache: bool
    max_files: Optional[int]
    common: _CommonFlags

def _parse_positive_int(raw_val: str, flag_name: str) -> int:
    try:
        parsed = int(raw_val)
    except ValueError as e:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}") from e
    if parsed <= 0:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}")
    return parsed

def _has_windows_drive_prefix(path_text: str) -> bool:
    return len(path_text) >= 2 and path_text[0].isalpha() and path_text[1] == ":"

def _is_resolved_within_root(candidate: Path, resolved_root: Path, *, allow_root: bool) -> bool:
    if not candidate.is_relative_to(resolved_root):
        return False
    if not allow_root and candidate == resolved_root:
        return False
    return True

def _validate_path_within_root(
    raw_target: str,
    project_root: Path,
    *,
    allow_root: bool = False,
    allow_glob: bool = False,
) -> str:
    """パス・モジュール名・globフィルタがプロジェクトルート外へ脱出しないことを厳密検証する。"""
    cleaned = raw_target.strip()
    if not cleaned or cleaned in ("...", "…"):
        raise CommandValidationError(f"パス指定が空または無効です: {raw_target}")
    if (not allow_root) and cleaned in (".", "./", ".\\"):
        raise CommandValidationError(f"ファイルパスが空または無効です: {raw_target}")
    if cleaned == "~" or cleaned.startswith("~/") or cleaned.startswith("~\\"):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
    if cleaned.startswith("//") or cleaned.startswith("\\\\"):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")

    resolved_root = project_root.resolve()
    has_glob = allow_glob and any(ch in _GLOB_META_CHARS for ch in cleaned)

    if not has_glob:
        raw_path = Path(cleaned)
        # POSIX上でWindows絶対パスやドライブ相対パスが相対扱いになる脱出を防止
        if _has_windows_drive_prefix(cleaned) and not raw_path.is_absolute():
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        base_candidate = raw_path if raw_path.is_absolute() else (resolved_root / raw_path)
        if not _is_resolved_within_root(base_candidate.resolve(), resolved_root, allow_root=allow_root):
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        # 末端が未存在でも親ディレクトリがルート外シンボリックリンクを指すケースを遮断
        if not _is_resolved_within_root(base_candidate.parent.resolve(), resolved_root, allow_root=True):
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        return raw_target

    normalized_sep = cleaned.replace("\\", "/")
    segments = [seg for seg in normalized_sep.split("/") if seg]
    if any(seg == ".." for seg in segments):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")

    first_glob_idx = min(idx for idx, ch in enumerate(cleaned) if ch in _GLOB_META_CHARS)
    prefix_raw = cleaned[:first_glob_idx]
    is_abs_like = (
        normalized_sep.startswith("/")
        or _has_windows_drive_prefix(cleaned)
        or Path(cleaned).is_absolute()
    )
    if is_abs_like:
        prefix_dir = prefix_raw.rsplit("/", 1)[0] if "/" in prefix_raw.replace("\\", "/") else ""
        if not prefix_dir:
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        raw_prefix = Path(prefix_dir)
        if _has_windows_drive_prefix(prefix_dir) and not raw_prefix.is_absolute():
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        if not _is_resolved_within_root(raw_prefix.resolve(), resolved_root, allow_root=True):
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        return raw_target

    prefix_norm = prefix_raw.replace("\\", "/")
    if "/" in prefix_norm:
        prefix_dir = prefix_norm.rsplit("/", 1)[0]
        if prefix_dir:
            if not _is_resolved_within_root((resolved_root / Path(prefix_dir)).resolve(), resolved_root, allow_root=True):
                raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
    return raw_target

def _validate_spec_within_root(spec: str, project_root: Path) -> str:
    try:
        parsed_spec = parse_structured_target_spec(spec)
    except ValueError as e:
        raise CommandValidationError(f"不正な対象指定です: {spec} ({e})") from e

    _validate_path_within_root(parsed_spec.path, project_root, allow_root=False, allow_glob=False)
    return spec

def _expand_combined_short_flags(tok: str, allowed_chars: FrozenSet[str]) -> Optional[List[str]]:
    if len(tok) <= 2 or not tok.startswith("-") or tok.startswith("--"):
        return None
    chars = tok[1:]
    if all(ch in allowed_chars for ch in chars):
        return [f"-{ch}" for ch in chars]
    return None

def _consume_option_value(tokens: Sequence[str], idx: int, flag_name: str) -> Tuple[str, int]:
    if idx + 1 >= len(tokens):
        raise CommandValidationError(f"{flag_name} の値が指定されていません")
    val = _unwrap_single_outer_backtick(tokens[idx + 1])
    if not val:
        raise CommandValidationError(f"{flag_name} の値が空です")
    return val, idx + 2

def _split_long_option_value(tok: str, names: Sequence[str]) -> Optional[Tuple[str, str]]:
    for name in names:
        prefix = f"{name}="
        if tok.startswith(prefix):
            return name, tok[len(prefix):].strip()
    return None

def _parse_common_flag(
    tok: str,
    tokens: Sequence[str],
    idx: int,
    common: _CommonFlags,
) -> Optional[Tuple[_CommonFlags, int]]:
    if tok == "--no-focus":
        return _CommonFlags(common.max_chars, True, common.no_paste, common.no_error_clipboard), idx + 1
    if tok == "--no-paste":
        return _CommonFlags(common.max_chars, common.no_focus, True, common.no_error_clipboard), idx + 1
    if tok == "--no-error-clipboard":
        return _CommonFlags(common.max_chars, common.no_focus, common.no_paste, True), idx + 1
    if tok == "--max-chars":
        raw_val, next_idx = _consume_option_value(tokens, idx, "--max-chars")
        val = _parse_positive_int(raw_val, "--max-chars")
        return _CommonFlags(val, common.no_focus, common.no_paste, common.no_error_clipboard), next_idx
    if tok.startswith("--max-chars="):
        raw_val = tok.split("=", 1)[1].strip()
        val = _parse_positive_int(raw_val, "--max-chars")
        return _CommonFlags(val, common.no_focus, common.no_paste, common.no_error_clipboard), idx + 1
    return None

def _merge_common_flags(base: _CommonFlags, extra: _CommonFlags) -> _CommonFlags:
    max_chars = base.max_chars
    if extra.max_chars is not None:
        max_chars = extra.max_chars if max_chars is None else min(max_chars, extra.max_chars)
    return _CommonFlags(
        max_chars=max_chars,
        no_focus=base.no_focus or extra.no_focus,
        no_paste=base.no_paste or extra.no_paste,
        no_error_clipboard=base.no_error_clipboard or extra.no_error_clipboard,
    )

def _append_common_argv(argv: List[str], display_parts: List[str], common: _CommonFlags) -> None:
    if common.max_chars is not None:
        argv.extend(["--max-chars", str(common.max_chars)])
        display_parts.extend(["--max-chars", str(common.max_chars)])
    if common.no_focus:
        argv.append("--no-focus")
    if common.no_paste:
        argv.append("--no-paste")
    if common.no_error_clipboard:
        argv.append("--no-error-clipboard")

def _tokenize_validated_header(command_line: str) -> Tuple[str, List[str]]:
    cleaned = _PROMPT_PREFIX_RE.sub("", command_line).strip()
    tokens = _tokenize_command_line(cleaned, allow_outer_backtick=True)
    if len(tokens) < 2:
        raise CommandValidationError(f"対象指定が不足しています: {command_line}")

    prog = tokens[0].lower()
    cmd_kind = normalize_subcommand_kind(tokens[1])
    if prog not in ("aiskel", "skelify") or cmd_kind is None:
        raise CommandValidationError(
            f"aiskel c / deps / find / refs / outline 以外のコマンドは自動実行できません: {command_line}"
        )
    return cmd_kind, tokens

def _parse_copy_command(
    command_line: str,
    project_root: Path,
) -> Tuple[List[str], bool, Optional[int], bool, bool, bool]:
    cmd_kind, tokens = _tokenize_validated_header(command_line)
    if cmd_kind != "copy":
        raise CommandValidationError(f"aiskel c 以外のコマンドは自動実行できません: {command_line}")
    if len(tokens) < 3:
        raise CommandValidationError(f"対象指定が不足しています: {command_line}")

    specs: List[str] = []
    with_deps = False
    common = _CommonFlags()

    i = 2
    while i < len(tokens):
        # Markdownインライン装飾の外周バッククォートのみ許容し、内部の危険記号は厳密拒否を維持
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の対象指定は許可されていません: {command_line}")
        if tok in ("-d", "--deps", "--dependencies"):
            with_deps = True
            i += 1
        else:
            common_res = _parse_common_flag(tok, tokens, i, common)
            if common_res is not None:
                common, i = common_res
            elif tok.startswith("-"):
                raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
            else:
                specs.append(_validate_spec_within_root(tok, project_root))
                i += 1

    if not specs:
        raise CommandValidationError(f"コピー対象ファイルが指定されていません: {command_line}")

    return specs, with_deps, common.max_chars, common.no_focus, common.no_paste, common.no_error_clipboard

def _parse_deps_command(tokens: Sequence[str], command_line: str, project_root: Path) -> _ParsedDepsCommand:
    targets: List[str] = []
    reverse = False
    both = False
    depth: Optional[int] = None
    include_external = False
    common = _CommonFlags()

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の対象指定は許可されていません: {command_line}")
        expanded = _expand_combined_short_flags(tok, _DEPS_SHORT_BOOL_CHARS)
        if expanded is not None:
            for flag in expanded:
                if flag == "-r":
                    reverse = True
                elif flag == "-b":
                    both = True
                elif flag == "-e":
                    include_external = True
            i += 1
            continue
        if tok in ("-r", "--reverse"):
            reverse = True
            i += 1
        elif tok in ("-b", "--both"):
            both = True
            i += 1
        elif tok in ("-e", "--external"):
            include_external = True
            i += 1
        elif tok in ("-d", "--depth"):
            raw_val, i = _consume_option_value(tokens, i, tok)
            depth = _parse_positive_int(raw_val, "--depth")
        elif tok.startswith("--depth="):
            depth = _parse_positive_int(tok.split("=", 1)[1].strip(), "--depth")
            i += 1
        else:
            common_res = _parse_common_flag(tok, tokens, i, common)
            if common_res is not None:
                common, i = common_res
            elif tok.startswith("-"):
                raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
            else:
                targets.append(_validate_path_within_root(tok, project_root, allow_root=False, allow_glob=False))
                i += 1

    if not targets:
        raise CommandValidationError(f"deps の対象ファイルまたはモジュールが指定されていません: {command_line}")
    return _ParsedDepsCommand(tuple(targets), reverse, both, depth, include_external, common)

def _parse_find_option_or_flag(
    tok: str,
    tokens: Sequence[str],
    idx: int,
    project_root: Path,
    state: dict,
) -> Optional[int]:
    expanded = _expand_combined_short_flags(tok, _FIND_SHORT_BOOL_CHARS)
    if expanded is not None:
        for flag in expanded:
            if flag in ("-r", "-E"):
                state["regex"] = True
            elif flag == "-s":
                state["case_sensitive"] = True
        return idx + 1
    if tok in ("-r", "-E", "--regex"):
        state["regex"] = True
        return idx + 1
    if tok in ("-s", "--case-sensitive"):
        state["case_sensitive"] = True
        return idx + 1
    if tok in ("-p", "--path"):
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state["path_filter"] = _validate_path_within_root(raw_val, project_root, allow_root=True, allow_glob=True)
        return next_idx
    path_eq = _split_long_option_value(tok, ("--path",))
    if path_eq is not None:
        state["path_filter"] = _validate_path_within_root(path_eq[1], project_root, allow_root=True, allow_glob=True)
        return idx + 1
    if tok in ("-n", "--max-results", "--limit"):
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state["max_results"] = _parse_positive_int(raw_val, "--max-results")
        return next_idx
    max_res_eq = _split_long_option_value(tok, ("--max-results", "--limit"))
    if max_res_eq is not None:
        state["max_results"] = _parse_positive_int(max_res_eq[1], "--max-results")
        return idx + 1
    if tok == "--max-snippet-chars":
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state["max_snippet_chars"] = _parse_positive_int(raw_val, "--max-snippet-chars")
        return next_idx
    snip_eq = _split_long_option_value(tok, ("--max-snippet-chars",))
    if snip_eq is not None:
        state["max_snippet_chars"] = _parse_positive_int(snip_eq[1], "--max-snippet-chars")
        return idx + 1
    common_res = _parse_common_flag(tok, tokens, idx, state["common"])
    if common_res is not None:
        state["common"], next_idx = common_res
        return next_idx
    return None

def _parse_find_command(tokens: Sequence[str], command_line: str, project_root: Path) -> _ParsedFindCommand:
    positionals: List[str] = []
    state: dict = {
        "path_filter": None,
        "regex": False,
        "case_sensitive": False,
        "max_results": None,
        "max_snippet_chars": None,
        "common": _CommonFlags(),
    }
    consume_next_as_query = False

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の引数指定は許可されていません: {command_line}")
        if consume_next_as_query:
            positionals.append(tok)
            consume_next_as_query = False
            i += 1
            continue
        if tok == "--":
            consume_next_as_query = True
            i += 1
            continue
        next_idx = _parse_find_option_or_flag(tok, tokens, i, project_root, state)
        if next_idx is not None:
            i = next_idx
            continue
        if tok.startswith("-"):
            raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
        positionals.append(tok)
        i += 1

    if consume_next_as_query:
        raise CommandValidationError(f"-- の後に検索クエリが指定されていません: {command_line}")
    if not positionals:
        raise CommandValidationError(f"find の検索クエリが指定されていません: {command_line}")
    if len(positionals) > 2:
        raise CommandValidationError(f"find の位置引数が多すぎます: {command_line}")
    query = positionals[0].strip()
    if not query or query in ("...", "…"):
        raise CommandValidationError(f"find の検索クエリが無効です: {command_line}")
    path_arg = (
        _validate_path_within_root(positionals[1], project_root, allow_root=True, allow_glob=True)
        if len(positionals) == 2
        else None
    )
    return _ParsedFindCommand(
        query=query,
        path_arg=path_arg,
        path_filter=state["path_filter"],
        regex=state["regex"],
        case_sensitive=state["case_sensitive"],
        max_results=state["max_results"],
        max_snippet_chars=state["max_snippet_chars"],
        common=state["common"],
    )

def _parse_refs_command(tokens: Sequence[str], command_line: str, project_root: Path) -> _ParsedRefsCommand:
    positionals: List[str] = []
    path_filter: Optional[str] = None
    max_results: Optional[int] = None
    max_snippet_chars: Optional[int] = None
    common = _CommonFlags()

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の引数指定は許可されていません: {command_line}")
        if tok in ("-p", "--path"):
            raw_val, i = _consume_option_value(tokens, i, tok)
            path_filter = _validate_path_within_root(raw_val, project_root, allow_root=True, allow_glob=True)
        elif tok.startswith("--path="):
            path_filter = _validate_path_within_root(
                tok.split("=", 1)[1].strip(), project_root, allow_root=True, allow_glob=True
            )
            i += 1
        elif tok in ("-n", "--max-results", "--limit"):
            raw_val, i = _consume_option_value(tokens, i, tok)
            max_results = _parse_positive_int(raw_val, "--max-results")
        elif _split_long_option_value(tok, ("--max-results", "--limit")) is not None:
            eq_res = _split_long_option_value(tok, ("--max-results", "--limit"))
            assert eq_res is not None
            max_results = _parse_positive_int(eq_res[1], "--max-results")
            i += 1
        elif tok == "--max-snippet-chars":
            raw_val, i = _consume_option_value(tokens, i, tok)
            max_snippet_chars = _parse_positive_int(raw_val, "--max-snippet-chars")
        elif tok.startswith("--max-snippet-chars="):
            max_snippet_chars = _parse_positive_int(tok.split("=", 1)[1].strip(), "--max-snippet-chars")
            i += 1
        else:
            common_res = _parse_common_flag(tok, tokens, i, common)
            if common_res is not None:
                common, i = common_res
            elif tok.startswith("-"):
                raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
            else:
                positionals.append(tok)
                i += 1

    if not positionals:
        raise CommandValidationError(f"refs の対象シンボルが指定されていません: {command_line}")
    if len(positionals) > 2:
        raise CommandValidationError(f"refs の位置引数が多すぎます: {command_line}")
    symbol = positionals[0].strip()
    if not symbol or symbol in ("...", "…"):
        raise CommandValidationError(f"refs の対象シンボルが無効です: {command_line}")
    path_arg = (
        _validate_path_within_root(positionals[1], project_root, allow_root=True, allow_glob=True)
        if len(positionals) == 2
        else None
    )
    return _ParsedRefsCommand(symbol, path_arg, path_filter, max_results, max_snippet_chars, common)

def _parse_outline_command(tokens: Sequence[str], command_line: str, project_root: Path) -> _ParsedOutlineCommand:
    targets: List[str] = []
    include_private = False
    compact: Optional[bool] = None
    no_cache = False
    max_files: Optional[int] = None
    common = _CommonFlags()

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の対象指定は許可されていません: {command_line}")
        if tok in ("-a", "--all", "--private", "--include-private"):
            include_private = True
            i += 1
        elif tok == "--compact":
            compact = True
            i += 1
        elif tok == "--no-compact":
            compact = False
            i += 1
        elif tok in ("--no-cache", "--force"):
            no_cache = True
            i += 1
        elif tok in ("-n", "--max-files", "--limit"):
            raw_val, i = _consume_option_value(tokens, i, tok)
            max_files = _parse_positive_int(raw_val, "--max-files")
        elif _split_long_option_value(tok, ("--max-files", "--limit")) is not None:
            eq_res = _split_long_option_value(tok, ("--max-files", "--limit"))
            assert eq_res is not None
            max_files = _parse_positive_int(eq_res[1], "--max-files")
            i += 1
        else:
            common_res = _parse_common_flag(tok, tokens, i, common)
            if common_res is not None:
                common, i = common_res
            elif tok.startswith("-"):
                raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
            else:
                targets.append(_validate_path_within_root(tok, project_root, allow_root=True, allow_glob=True))
                i += 1

    return _ParsedOutlineCommand(tuple(targets), include_private, compact, no_cache, max_files, common)

def _build_deps_argv(
    parsed_list: Sequence[_ParsedDepsCommand],
    project_root: Path,
    base_common: _CommonFlags,
) -> Tuple[List[str], str]:
    first = parsed_list[0]
    merged_targets: List[str] = []
    seen: Set[str] = set()
    common = base_common
    for item in parsed_list:
        if (
            item.reverse != first.reverse
            or item.both != first.both
            or item.depth != first.depth
            or item.include_external != first.include_external
        ):
            raise CommandValidationError("異なるオプションの aiskel deps コマンドは同時に自動実行できません")
        common = _merge_common_flags(common, item.common)
        for target in item.targets:
            if target not in seen:
                seen.add(target)
                merged_targets.append(target)

    argv: List[str] = ["deps", "--dir", str(project_root.resolve())]
    display_parts: List[str] = ["aiskel", "deps"]
    if first.reverse:
        argv.append("-r")
        display_parts.append("-r")
    if first.both:
        argv.append("-b")
        display_parts.append("-b")
    if first.depth is not None:
        argv.extend(["-d", str(first.depth)])
        display_parts.extend(["-d", str(first.depth)])
    if first.include_external:
        argv.append("-e")
        display_parts.append("-e")
    _append_common_argv(argv, display_parts, common)
    argv.extend(merged_targets)
    display_parts.extend(_format_display_token(t) for t in merged_targets)
    return argv, " ".join(display_parts)

def _build_find_argv(
    parsed_list: Sequence[_ParsedFindCommand],
    project_root: Path,
    base_common: _CommonFlags,
) -> Tuple[List[str], str]:
    first = parsed_list[0]
    common = base_common
    for item in parsed_list:
        if (
            item.query != first.query
            or item.path_arg != first.path_arg
            or item.path_filter != first.path_filter
            or item.regex != first.regex
            or item.case_sensitive != first.case_sensitive
            or item.max_results != first.max_results
            or item.max_snippet_chars != first.max_snippet_chars
        ):
            raise CommandValidationError("複数の異なる aiskel find コマンドは1回の応答で1つに絞ってください")
        common = _merge_common_flags(common, item.common)

    argv: List[str] = ["find", "--dir", str(project_root.resolve())]
    display_parts: List[str] = ["aiskel", "find"]
    if first.regex:
        argv.append("-r")
        display_parts.append("-r")
    if first.case_sensitive:
        argv.append("-s")
        display_parts.append("-s")
    if first.path_filter is not None:
        argv.extend(["-p", first.path_filter])
        display_parts.extend(["-p", _format_display_token(first.path_filter)])
    if first.max_results is not None:
        argv.extend(["-n", str(first.max_results)])
        display_parts.extend(["-n", str(first.max_results)])
    if first.max_snippet_chars is not None:
        argv.extend(["--max-snippet-chars", str(first.max_snippet_chars)])
        display_parts.extend(["--max-snippet-chars", str(first.max_snippet_chars)])
    _append_common_argv(argv, display_parts, common)
    if first.query.startswith("-") or (first.path_arg and first.path_arg.startswith("-")):
        argv.append("--")
        display_parts.append("--")
    argv.append(first.query)
    display_parts.append(_format_display_token(first.query))
    if first.path_arg is not None:
        argv.append(first.path_arg)
        display_parts.append(_format_display_token(first.path_arg))
    return argv, " ".join(display_parts)

def _build_refs_argv(
    parsed_list: Sequence[_ParsedRefsCommand],
    project_root: Path,
    base_common: _CommonFlags,
) -> Tuple[List[str], str]:
    first = parsed_list[0]
    common = base_common
    for item in parsed_list:
        if (
            item.symbol != first.symbol
            or item.path_arg != first.path_arg
            or item.path_filter != first.path_filter
            or item.max_results != first.max_results
            or item.max_snippet_chars != first.max_snippet_chars
        ):
            raise CommandValidationError("複数の異なる aiskel refs コマンドは1回の応答で1つに絞ってください")
        common = _merge_common_flags(common, item.common)

    argv: List[str] = ["refs", "--dir", str(project_root.resolve())]
    display_parts: List[str] = ["aiskel", "refs"]
    if first.path_filter is not None:
        argv.extend(["-p", first.path_filter])
        display_parts.extend(["-p", _format_display_token(first.path_filter)])
    if first.max_results is not None:
        argv.extend(["-n", str(first.max_results)])
        display_parts.extend(["-n", str(first.max_results)])
    if first.max_snippet_chars is not None:
        argv.extend(["--max-snippet-chars", str(first.max_snippet_chars)])
        display_parts.extend(["--max-snippet-chars", str(first.max_snippet_chars)])
    _append_common_argv(argv, display_parts, common)
    argv.append(first.symbol)
    display_parts.append(_format_display_token(first.symbol))
    if first.path_arg is not None:
        argv.append(first.path_arg)
        display_parts.append(_format_display_token(first.path_arg))
    return argv, " ".join(display_parts)

def _build_outline_argv(
    parsed_list: Sequence[_ParsedOutlineCommand],
    project_root: Path,
    base_common: _CommonFlags,
) -> Tuple[List[str], str]:
    first = parsed_list[0]
    merged_targets: List[str] = []
    seen: Set[str] = set()
    has_empty_targets = False
    max_files: Optional[int] = None
    common = base_common
    for item in parsed_list:
        if (
            item.include_private != first.include_private
            or item.compact != first.compact
            or item.no_cache != first.no_cache
        ):
            raise CommandValidationError("異なるオプションの aiskel outline コマンドは同時に自動実行できません")
        if item.max_files is not None:
            max_files = item.max_files if max_files is None else min(max_files, item.max_files)
        common = _merge_common_flags(common, item.common)
        if not item.targets:
            has_empty_targets = True
        for target in item.targets:
            if target not in seen:
                seen.add(target)
                merged_targets.append(target)

    if has_empty_targets and merged_targets:
        raise CommandValidationError("全体指定と個別指定の aiskel outline コマンドは同時に自動実行できません")

    argv: List[str] = ["outline", "--dir", str(project_root.resolve())]
    display_parts: List[str] = ["aiskel", "outline"]
    if first.include_private:
        argv.append("-a")
        display_parts.append("-a")
    if first.compact is True:
        argv.append("--compact")
        display_parts.append("--compact")
    elif first.compact is False:
        argv.append("--no-compact")
        display_parts.append("--no-compact")
    if first.no_cache:
        argv.append("--no-cache")
        display_parts.append("--no-cache")
    if max_files is not None:
        argv.extend(["-n", str(max_files)])
        display_parts.extend(["-n", str(max_files)])
    _append_common_argv(argv, display_parts, common)
    argv.extend(merged_targets)
    display_parts.extend(_format_display_token(t) for t in merged_targets)
    return argv, " ".join(display_parts)

def build_safe_command_argv(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
) -> Tuple[List[str], str]:
    """検証済みのaiskelコマンド群（c/deps/find/refs/outline）を安全なCLI引数リストと表示文字列へ統合する。"""
    if not commands:
        raise CommandValidationError("実行するコマンドが空です")

    base_common = _CommonFlags(None, no_focus, no_paste, no_error_clipboard)
    tokenized_commands = [(_tokenize_validated_header(cmd), cmd) for cmd in commands]
    kinds = {kind for (kind, _), _ in tokenized_commands}
    if len(kinds) > 1:
        raise CommandValidationError(
            "異なる種類の aiskel コマンドを同時に自動実行することはできません（1コマンドに絞ってください）"
        )

    cmd_kind = next(iter(kinds))
    if cmd_kind == "copy":
        merged_specs: List[str] = []
        seen_specs: Set[str] = set()
        merged_deps = False
        common = base_common
        for _, raw_cmd in tokenized_commands:
            specs, with_deps, max_chars, cmd_nf, cmd_np, cmd_nec = _parse_copy_command(raw_cmd, project_root)
            merged_deps = merged_deps or with_deps
            common = _merge_common_flags(common, _CommonFlags(max_chars, cmd_nf, cmd_np, cmd_nec))
            for spec in specs:
                if spec not in seen_specs:
                    seen_specs.add(spec)
                    merged_specs.append(spec)

        argv: List[str] = ["copy", "--dir", str(project_root.resolve())]
        display_parts: List[str] = ["aiskel", "c"]
        if merged_deps:
            argv.append("-d")
            display_parts.append("-d")
        _append_common_argv(argv, display_parts, common)
        argv.extend(merged_specs)
        display_parts.extend(_format_display_token(spec) for spec in merged_specs)
        return argv, " ".join(display_parts)

    if cmd_kind == "deps":
        parsed_deps = [_parse_deps_command(tokens, raw_cmd, project_root) for (_, tokens), raw_cmd in tokenized_commands]
        return _build_deps_argv(parsed_deps, project_root, base_common)
    if cmd_kind == "find":
        parsed_find = [_parse_find_command(tokens, raw_cmd, project_root) for (_, tokens), raw_cmd in tokenized_commands]
        return _build_find_argv(parsed_find, project_root, base_common)
    if cmd_kind == "refs":
        parsed_refs = [_parse_refs_command(tokens, raw_cmd, project_root) for (_, tokens), raw_cmd in tokenized_commands]
        return _build_refs_argv(parsed_refs, project_root, base_common)
    if cmd_kind == "outline":
        parsed_outline = [
            _parse_outline_command(tokens, raw_cmd, project_root) for (_, tokens), raw_cmd in tokenized_commands
        ]
        return _build_outline_argv(parsed_outline, project_root, base_common)

    raise CommandValidationError(f"未対応のコマンド種別です: {cmd_kind}")

def build_safe_copy_argv(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
) -> Tuple[List[str], str]:
    """検証済みのaiskelコマンド群を安全なCLI引数リストと表示用コマンド文字列へ統合する（後方互換ファサード）。"""
    return build_safe_command_argv(
        commands,
        project_root=project_root,
        no_focus=no_focus,
        no_paste=no_paste,
        no_error_clipboard=no_error_clipboard,
    )

def parse_aiskel_copy_placeholder_args(
    raw_args: str,
    project_root: Path,
) -> Tuple[List[str], bool, Optional[int]]:
    """引き継ぎXML内のaiskel_cプレースホルダー引数を検証・解析し、(specs, with_deps, max_chars)を返す。"""
    normalized = " ".join((raw_args or "").splitlines()).strip()
    if not normalized:
        raise CommandValidationError("aiskel_c プレースホルダーの指定が空です")

    raw_tokens = _scan_command_tokens(normalized, strict=False)
    if not raw_tokens:
        raise CommandValidationError(f"対象指定が不足しています: {normalized}")

    tokens: List[str] = []
    for raw_tok in raw_tokens:
        # Markdown装飾由来の外周バッククォートのみ許容し、危険なシェル記号は厳密拒否する
        stripped_tok = raw_tok.strip("`")
        if not stripped_tok:
            continue
        if _FORBIDDEN_SHELL_META_RE.search(stripped_tok):
            raise CommandValidationError(f"危険なシェル記号を含む指定は展開できません: {normalized}")
        tokens.append(stripped_tok)

    if len(tokens) >= 2 and tokens[0].lower() in ("aiskel", "skelify") and tokens[1].lower() in (
        "c",
        "copy",
        "cp",
        "-c",
        "--copy",
    ):
        tokens = tokens[2:]

    specs: List[str] = []
    with_deps = False
    max_chars: Optional[int] = None
    i = 0
    while i < len(tokens):
        tok = tokens[i]
        if tok in ("-d", "--deps", "--dependencies"):
            with_deps = True
            i += 1
        elif tok == "--max-chars":
            if i + 1 >= len(tokens):
                raise CommandValidationError("--max-chars の値が指定されていません")
            max_chars = _parse_positive_int(tokens[i + 1], "--max-chars")
            i += 2
        elif tok.startswith("--max-chars="):
            raw_val = tok.split("=", 1)[1].strip()
            max_chars = _parse_positive_int(raw_val, "--max-chars")
            i += 1
        elif tok.startswith("-"):
            raise CommandValidationError(f"引き継ぎ展開で許可されていないオプションです: {tok}")
        elif tok in ("...", "…"):
            i += 1
        else:
            validated = _validate_spec_within_root(tok, project_root)
            if validated not in specs:
                specs.append(validated)
            i += 1

    if not specs:
        raise CommandValidationError(f"展開対象のファイル指定がありません: {normalized}")
    return specs, with_deps, max_chars
