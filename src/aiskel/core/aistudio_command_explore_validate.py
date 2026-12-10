"""Module: @role: 探索系aiskelコマンド（deps/find/refs/outline）の引数検証と安全なCLI引数構築を行う。"""
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, FrozenSet, List, Optional, Sequence, Set, Tuple

from .aistudio_command_tokens import (
    CommandValidationError,
    _format_display_token,
    _unwrap_single_outer_backtick,
)

_DEPS_SHORT_BOOL_CHARS: FrozenSet[str] = frozenset({"r", "b", "e"})
_FIND_SHORT_BOOL_CHARS: FrozenSet[str] = frozenset({"r", "E", "s"})

PathValidator = Callable[..., str]

@dataclass(frozen=True)
class _CommonFlags:
    max_chars: Optional[int] = None
    no_focus: bool = False
    no_paste: bool = False
    no_error_clipboard: bool = False

@dataclass
class _SearchFilterState:
    path_filter: Optional[str] = None
    max_results: Optional[int] = None
    max_snippet_chars: Optional[int] = None
    common: _CommonFlags = field(default_factory=_CommonFlags)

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

def _resolve_root_str(project_root: Path) -> str:
    try:
        return str(project_root.resolve())
    except (OSError, ValueError) as e:
        raise CommandValidationError(f"プロジェクトルートの解決に失敗しました: {project_root}") from e

def _parse_positive_int(raw_val: str, flag_name: str) -> int:
    try:
        parsed = int(raw_val)
    except ValueError as e:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}") from e
    if parsed <= 0:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}")
    return parsed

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

def _parse_search_filter_flag(
    tok: str,
    tokens: Sequence[str],
    idx: int,
    project_root: Path,
    state: _SearchFilterState,
    validate_path: PathValidator,
) -> Optional[int]:
    if tok in ("-p", "--path"):
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state.path_filter = validate_path(raw_val, project_root, allow_root=True, allow_glob=True)
        return next_idx
    path_eq = _split_long_option_value(tok, ("--path",))
    if path_eq is not None:
        state.path_filter = validate_path(path_eq[1], project_root, allow_root=True, allow_glob=True)
        return idx + 1
    if tok in ("-n", "--max-results", "--limit"):
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state.max_results = _parse_positive_int(raw_val, "--max-results")
        return next_idx
    max_res_eq = _split_long_option_value(tok, ("--max-results", "--limit"))
    if max_res_eq is not None:
        state.max_results = _parse_positive_int(max_res_eq[1], "--max-results")
        return idx + 1
    if tok == "--max-snippet-chars":
        raw_val, next_idx = _consume_option_value(tokens, idx, tok)
        state.max_snippet_chars = _parse_positive_int(raw_val, "--max-snippet-chars")
        return next_idx
    snip_eq = _split_long_option_value(tok, ("--max-snippet-chars",))
    if snip_eq is not None:
        state.max_snippet_chars = _parse_positive_int(snip_eq[1], "--max-snippet-chars")
        return idx + 1
    common_res = _parse_common_flag(tok, tokens, idx, state.common)
    if common_res is not None:
        state.common, next_idx = common_res
        return next_idx
    return None

def _parse_deps_command(
    tokens: Sequence[str],
    command_line: str,
    project_root: Path,
    validate_path: PathValidator,
) -> _ParsedDepsCommand:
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
                targets.append(validate_path(tok, project_root, allow_root=False, allow_glob=False))
                i += 1

    if not targets:
        raise CommandValidationError(f"deps の対象ファイルまたはモジュールが指定されていません: {command_line}")
    return _ParsedDepsCommand(tuple(targets), reverse, both, depth, include_external, common)

def _parse_find_command(
    tokens: Sequence[str],
    command_line: str,
    project_root: Path,
    validate_path: PathValidator,
) -> _ParsedFindCommand:
    positionals: List[str] = []
    state = _SearchFilterState()
    regex = False
    case_sensitive = False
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
        expanded = _expand_combined_short_flags(tok, _FIND_SHORT_BOOL_CHARS)
        if expanded is not None:
            for flag in expanded:
                if flag in ("-r", "-E"):
                    regex = True
                elif flag == "-s":
                    case_sensitive = True
            i += 1
            continue
        if tok in ("-r", "-E", "--regex"):
            regex = True
            i += 1
            continue
        if tok in ("-s", "--case-sensitive"):
            case_sensitive = True
            i += 1
            continue
        next_idx = _parse_search_filter_flag(tok, tokens, i, project_root, state, validate_path)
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
        validate_path(positionals[1], project_root, allow_root=True, allow_glob=True)
        if len(positionals) == 2
        else None
    )
    return _ParsedFindCommand(
        query=query,
        path_arg=path_arg,
        path_filter=state.path_filter,
        regex=regex,
        case_sensitive=case_sensitive,
        max_results=state.max_results,
        max_snippet_chars=state.max_snippet_chars,
        common=state.common,
    )

def _parse_refs_command(
    tokens: Sequence[str],
    command_line: str,
    project_root: Path,
    validate_path: PathValidator,
) -> _ParsedRefsCommand:
    positionals: List[str] = []
    state = _SearchFilterState()

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の引数指定は許可されていません: {command_line}")
        next_idx = _parse_search_filter_flag(tok, tokens, i, project_root, state, validate_path)
        if next_idx is not None:
            i = next_idx
            continue
        if tok.startswith("-"):
            raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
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
        validate_path(positionals[1], project_root, allow_root=True, allow_glob=True)
        if len(positionals) == 2
        else None
    )
    return _ParsedRefsCommand(
        symbol=symbol,
        path_arg=path_arg,
        path_filter=state.path_filter,
        max_results=state.max_results,
        max_snippet_chars=state.max_snippet_chars,
        common=state.common,
    )

def _parse_outline_command(
    tokens: Sequence[str],
    command_line: str,
    project_root: Path,
    validate_path: PathValidator,
) -> _ParsedOutlineCommand:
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
        else:
            eq_res = _split_long_option_value(tok, ("--max-files", "--limit"))
            if eq_res is not None:
                max_files = _parse_positive_int(eq_res[1], "--max-files")
                i += 1
                continue
            common_res = _parse_common_flag(tok, tokens, i, common)
            if common_res is not None:
                common, i = common_res
            elif tok.startswith("-"):
                raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
            else:
                targets.append(validate_path(tok, project_root, allow_root=True, allow_glob=True))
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

    argv: List[str] = ["deps", "--dir", _resolve_root_str(project_root)]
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

    argv: List[str] = ["find", "--dir", _resolve_root_str(project_root)]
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

    argv: List[str] = ["refs", "--dir", _resolve_root_str(project_root)]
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

    argv: List[str] = ["outline", "--dir", _resolve_root_str(project_root)]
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

def build_explore_command_argv(
    cmd_kind: str,
    tokenized_commands: Sequence[Tuple[Tuple[str, List[str]], str]],
    project_root: Path,
    base_common: _CommonFlags,
    *,
    validate_path: PathValidator,
) -> Tuple[List[str], str]:
    """検証済みの探索コマンド群（deps/find/refs/outline）をCLI引数リストと表示文字列へ統合する。"""
    if cmd_kind == "deps":
        parsed_deps = [
            _parse_deps_command(tokens, raw_cmd, project_root, validate_path)
            for (_, tokens), raw_cmd in tokenized_commands
        ]
        return _build_deps_argv(parsed_deps, project_root, base_common)
    if cmd_kind == "find":
        parsed_find = [
            _parse_find_command(tokens, raw_cmd, project_root, validate_path)
            for (_, tokens), raw_cmd in tokenized_commands
        ]
        return _build_find_argv(parsed_find, project_root, base_common)
    if cmd_kind == "refs":
        parsed_refs = [
            _parse_refs_command(tokens, raw_cmd, project_root, validate_path)
            for (_, tokens), raw_cmd in tokenized_commands
        ]
        return _build_refs_argv(parsed_refs, project_root, base_common)
    if cmd_kind == "outline":
        parsed_outline = [
            _parse_outline_command(tokens, raw_cmd, project_root, validate_path)
            for (_, tokens), raw_cmd in tokenized_commands
        ]
        return _build_outline_argv(parsed_outline, project_root, base_common)
    raise CommandValidationError(f"未対応のコマンド種別です: {cmd_kind}")
