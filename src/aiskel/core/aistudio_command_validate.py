"""Module: @role: 抽出されたaiskelコマンド（c/deps/find/refs/outline）および引き継ぎプレースホルダー引数のパス・オプション検証とCLI引数構築を行う。"""
from pathlib import Path
from typing import FrozenSet, List, Optional, Set, Tuple

from .aistudio_command_explore_validate import (
    _CommonFlags,
    _append_common_argv,
    _merge_common_flags,
    _parse_common_flag,
    _parse_positive_int,
    build_explore_command_argv,
)
from .aistudio_command_tier import (
    DEFAULT_TIER1_PREFIXES,
    DEFAULT_TIER2_PREFIXES,
    DEFAULT_TIER3_PATTERNS,
    CommandRiskTier,
    CommandTierDecision,
    classify_command_tier,
)
from .aistudio_command_tokens import (
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    CommandValidationError,
    _format_display_token,
    _scan_command_tokens,
    _tokenize_command_line,
    _unwrap_single_outer_backtick,
    normalize_subcommand_kind,
    split_chained_aiskel_commands,
)
from .code_extractor_target import SELECTOR_KIND_WILDCARD, parse_structured_target_spec

_GLOB_META_CHARS: FrozenSet[str] = frozenset({"*", "?", "[", "]"})

def is_full_file_copy_spec(spec: str) -> bool:
    """ターゲット指定がシンボル・行範囲を絞らないファイル全文取得か判定する。"""
    parsed = parse_structured_target_spec(spec)
    if not parsed.selectors:
        return True
    return all(sel.kind == SELECTOR_KIND_WILDCARD for sel in parsed.selectors)

def _resolve_full_file_spec_rel_path(spec: str, resolved_root: Path) -> Optional[str]:
    if not is_full_file_copy_spec(spec):
        return None
    parsed = parse_structured_target_spec(spec)
    raw_path = Path(parsed.path)
    candidate = raw_path if raw_path.is_absolute() else (resolved_root / raw_path)
    resolved = _safe_resolve_path(candidate, parsed.path)
    return resolved.relative_to(resolved_root).as_posix()

def _expand_chained_commands(commands: List[str]) -> List[str]:
    expanded: List[str] = []
    for raw_cmd in commands:
        expanded.extend(split_chained_aiskel_commands(raw_cmd))
    return expanded

def extract_copy_full_file_paths(commands: List[str], project_root: Path) -> List[str]:
    """copy系コマンド群から全文取得対象となる正規化済み相対ファイルパス一覧を抽出する。"""
    if not commands:
        return []
    expanded_commands = _expand_chained_commands(commands)
    resolved_root = _safe_resolve_path(project_root, str(project_root))
    full_paths: List[str] = []
    seen: Set[str] = set()
    for raw_cmd in expanded_commands:
        cmd_kind, _ = _tokenize_validated_header(raw_cmd)
        if cmd_kind != "copy":
            continue
        specs, _, _, _, _, _ = _parse_copy_command(raw_cmd, project_root)
        for spec in specs:
            rel_path = _resolve_full_file_spec_rel_path(spec, resolved_root)
            if rel_path is not None and rel_path not in seen:
                seen.add(rel_path)
                full_paths.append(rel_path)
    return full_paths

def _has_windows_drive_prefix(path_text: str) -> bool:
    return len(path_text) >= 2 and path_text[0].isalpha() and path_text[1] == ":"

def _safe_resolve_path(path: Path, raw_target: str) -> Path:
    # なぜ必要か: 不正文字や過長パスによるOSError/ValueErrorをCommandValidationErrorへ正規化するため
    try:
        return path.resolve()
    except (OSError, ValueError) as e:
        raise CommandValidationError(f"パス指定の解決に失敗しました: {raw_target}") from e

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
    if "\x00" in raw_target:
        raise CommandValidationError(f"パス指定に不正な文字が含まれています: {raw_target}")
    cleaned = raw_target.strip()
    if not cleaned or cleaned in ("...", "…"):
        raise CommandValidationError(f"パス指定が空または無効です: {raw_target}")
    if (not allow_root) and cleaned in (".", "./", ".\\"):
        raise CommandValidationError(f"ファイルパスが空または無効です: {raw_target}")
    if cleaned == "~" or cleaned.startswith("~/") or cleaned.startswith("~\\"):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
    if cleaned.startswith("//") or cleaned.startswith("\\\\"):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")

    resolved_root = _safe_resolve_path(project_root, raw_target)
    has_glob = allow_glob and any(ch in _GLOB_META_CHARS for ch in cleaned)

    if not has_glob:
        raw_path = Path(cleaned)
        # POSIX上でWindows絶対パスやドライブ相対パスが相対扱いになる脱出を防止
        if _has_windows_drive_prefix(cleaned) and not raw_path.is_absolute():
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        base_candidate = raw_path if raw_path.is_absolute() else (resolved_root / raw_path)
        resolved_candidate = _safe_resolve_path(base_candidate, raw_target)
        if not _is_resolved_within_root(resolved_candidate, resolved_root, allow_root=allow_root):
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        # なぜ必要か: allow_root=Trueのルート指定自体でparentがルート外になり誤拒否されるのを防ぐため
        if resolved_candidate != resolved_root:
            if not _is_resolved_within_root(_safe_resolve_path(base_candidate.parent, raw_target), resolved_root, allow_root=True):
                raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        return raw_target

    normalized_sep = cleaned.replace("\\", "/")
    segments = [seg for seg in normalized_sep.split("/") if seg]
    if any(seg == ".." for seg in segments):
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")

    first_glob_idx = min(idx for idx, ch in enumerate(cleaned) if ch in _GLOB_META_CHARS)
    prefix_norm = cleaned[:first_glob_idx].replace("\\", "/")
    is_abs_like = (
        normalized_sep.startswith("/")
        or _has_windows_drive_prefix(cleaned)
        or Path(cleaned).is_absolute()
    )
    if is_abs_like:
        prefix_dir = prefix_norm.rsplit("/", 1)[0] if "/" in prefix_norm else ""
        if not prefix_dir:
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        # なぜ必要か: Windowsドライブ直下(C:)がドライブ相対扱いになるのを防ぐため
        if _has_windows_drive_prefix(prefix_dir) and len(prefix_dir) == 2:
            prefix_dir = f"{prefix_dir}/"
        raw_prefix = Path(prefix_dir)
        if _has_windows_drive_prefix(prefix_dir) and not raw_prefix.is_absolute():
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        if not _is_resolved_within_root(_safe_resolve_path(raw_prefix, raw_target), resolved_root, allow_root=True):
            raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
        return raw_target

    if "/" in prefix_norm:
        prefix_dir = prefix_norm.rsplit("/", 1)[0]
        if prefix_dir:
            if not _is_resolved_within_root(
                _safe_resolve_path(resolved_root / Path(prefix_dir), raw_target),
                resolved_root,
                allow_root=True,
            ):
                raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {raw_target}")
    return raw_target

def _validate_spec_within_root(spec: str, project_root: Path) -> str:
    if "\x00" in spec:
        raise CommandValidationError(f"不正な対象指定です: {spec}")
    try:
        parsed_spec = parse_structured_target_spec(spec)
    except ValueError as e:
        raise CommandValidationError(f"不正な対象指定です: {spec} ({e})") from e

    _validate_path_within_root(parsed_spec.path, project_root, allow_root=False, allow_glob=False)
    return spec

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

def _validate_total_full_files_limit(
    unique_full_paths: Set[str],
    max_full_files: Optional[int],
) -> None:
    if max_full_files is not None and max_full_files > 0 and len(unique_full_paths) > max_full_files:
        raise CommandValidationError(
            f"全文取得のファイル数が上限（{max_full_files}件）を超えています（{len(unique_full_paths)}件）。"
            "インポート確認や構造把握には `aiskel refs` / `aiskel deps` / `aiskel outline` を使うか、"
            f"全文取得は {max_full_files} ファイル以内またはシンボル/行範囲指定に絞ってください。"
        )

def _build_single_kind_command_argv(
    cmd_kind: str,
    tokenized_commands: List[Tuple[Tuple[str, List[str]], str]],
    project_root: Path,
    base_common: _CommonFlags,
    *,
    max_full_files: Optional[int] = None,
) -> Tuple[List[str], str]:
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

        resolved_root = _safe_resolve_path(project_root, str(project_root))
        if max_full_files is not None and max_full_files > 0:
            # 表記揺れによる重複カウントを防ぐため解決済み相対パス単位で上限判定する
            unique_full_paths = {
                rel_path
                for spec in merged_specs
                if (rel_path := _resolve_full_file_spec_rel_path(spec, resolved_root)) is not None
            }
            _validate_total_full_files_limit(unique_full_paths, max_full_files)

        argv: List[str] = ["copy", "--dir", str(resolved_root)]
        display_parts: List[str] = ["aiskel", "c"]
        if merged_deps:
            argv.append("-d")
            display_parts.append("-d")
        _append_common_argv(argv, display_parts, common)
        argv.extend(merged_specs)
        display_parts.extend(_format_display_token(spec) for spec in merged_specs)
        return argv, " ".join(display_parts)

    return build_explore_command_argv(
        cmd_kind,
        tokenized_commands,
        project_root,
        base_common,
        validate_path=_validate_path_within_root,
    )

def build_safe_command_argv_list(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
    *,
    max_full_files: Optional[int] = None,
) -> List[Tuple[List[str], str]]:
    """&& 連結を含む検証済みaiskelコマンド群を、安全なCLI引数リストと表示文字列の列へ変換する。"""
    if not commands:
        raise CommandValidationError("実行するコマンドが空です")

    expanded_commands = _expand_chained_commands(commands)
    if not expanded_commands:
        raise CommandValidationError("実行するコマンドが空です")

    base_common = _CommonFlags(None, no_focus, no_paste, no_error_clipboard)
    tokenized_commands = [(_tokenize_validated_header(cmd), cmd) for cmd in expanded_commands]

    # 分断されたcopyグループ間で全文取得上限を回避できないよう全体合算で検証する
    if max_full_files is not None and max_full_files > 0:
        all_full_paths = set(extract_copy_full_file_paths(expanded_commands, project_root))
        _validate_total_full_files_limit(all_full_paths, max_full_files)

    grouped: List[Tuple[str, List[Tuple[Tuple[str, List[str]], str]]]] = []
    for item in tokenized_commands:
        kind = item[0][0]
        if grouped and grouped[-1][0] == kind and kind in ("copy", "deps", "outline"):
            grouped[-1][1].append(item)
        else:
            grouped.append((kind, [item]))

    return [
        _build_single_kind_command_argv(
            kind,
            group_items,
            project_root,
            base_common,
            max_full_files=max_full_files,
        )
        for kind, group_items in grouped
    ]

def build_safe_command_argv(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
    *,
    max_full_files: Optional[int] = None,
) -> Tuple[List[str], str]:
    """検証済みのaiskelコマンド群（c/deps/find/refs/outline）を安全なCLI引数リストと表示文字列へ統合する。"""
    if not commands:
        raise CommandValidationError("実行するコマンドが空です")

    expanded_commands = _expand_chained_commands(commands)
    if not expanded_commands:
        raise CommandValidationError("実行するコマンドが空です")

    base_common = _CommonFlags(None, no_focus, no_paste, no_error_clipboard)
    tokenized_commands = [(_tokenize_validated_header(cmd), cmd) for cmd in expanded_commands]
    kinds = {kind for (kind, _), _ in tokenized_commands}
    if len(kinds) > 1:
        raise CommandValidationError(
            "異なる種類の aiskel コマンドを同時に自動実行することはできません（1コマンドに絞ってください）"
        )

    cmd_kind = next(iter(kinds))
    return _build_single_kind_command_argv(
        cmd_kind,
        tokenized_commands,
        project_root,
        base_common,
        max_full_files=max_full_files,
    )

def build_safe_copy_argv(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
    *,
    max_full_files: Optional[int] = None,
) -> Tuple[List[str], str]:
    """検証済みのaiskelコマンド群を安全なCLI引数リストと表示用コマンド文字列へ統合する（後方互換ファサード）。"""
    return build_safe_command_argv(
        commands,
        project_root=project_root,
        no_focus=no_focus,
        no_paste=no_paste,
        no_error_clipboard=no_error_clipboard,
        max_full_files=max_full_files,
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
