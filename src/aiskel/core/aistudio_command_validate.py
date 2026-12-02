"""Module: @role: 抽出されたaiskel cコマンドおよび引き継ぎプレースホルダー引数のパス・オプション検証とCLI引数構築を行う。"""
from pathlib import Path
from typing import List, Optional, Set, Tuple

from .aistudio_command_tokens import (
    _ALLOWED_BOOL_FLAGS,
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    CommandValidationError,
    _format_display_token,
    _scan_command_tokens,
    _tokenize_command_line,
    _unwrap_single_outer_backtick,
)
from .code_extractor import parse_target_spec

def _parse_positive_int(raw_val: str, flag_name: str) -> int:
    try:
        parsed = int(raw_val)
    except ValueError as e:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}") from e
    if parsed <= 0:
        raise CommandValidationError(f"{flag_name} には正の整数を指定してください: {raw_val}")
    return parsed

def _validate_spec_within_root(spec: str, project_root: Path) -> str:
    try:
        file_part, _ = parse_target_spec(spec)
    except ValueError as e:
        raise CommandValidationError(f"不正な対象指定です: {spec} ({e})") from e

    cleaned_file = file_part.strip()
    if not cleaned_file or cleaned_file in (".", "./", ".\\", "...", "…"):
        raise CommandValidationError(f"ファイルパスが空または無効です: {spec}")

    resolved_root = project_root.resolve()
    raw_path = Path(cleaned_file)
    candidate = raw_path.resolve() if raw_path.is_absolute() else (resolved_root / raw_path).resolve()

    if not candidate.is_relative_to(resolved_root) or candidate == resolved_root:
        raise CommandValidationError(f"プロジェクトルート外のパス指定は禁止されています: {spec}")
    return spec

def _parse_copy_command(
    command_line: str,
    project_root: Path,
) -> Tuple[List[str], bool, Optional[int], bool, bool, bool]:
    cleaned = _PROMPT_PREFIX_RE.sub("", command_line).strip()
    tokens = _tokenize_command_line(cleaned, allow_outer_backtick=True)
    if len(tokens) < 3:
        raise CommandValidationError(f"対象指定が不足しています: {command_line}")

    prog = tokens[0].lower()
    subcmd = tokens[1].lower()
    if prog not in ("aiskel", "skelify") or subcmd not in ("c", "copy", "cp", "-c", "--copy"):
        raise CommandValidationError(f"aiskel c 以外のコマンドは自動実行できません: {command_line}")

    specs: List[str] = []
    with_deps = False
    max_chars: Optional[int] = None
    cmd_no_focus = False
    cmd_no_paste = False
    cmd_no_error_clipboard = False

    i = 2
    while i < len(tokens):
        # Markdownインライン装飾の外周バッククォートのみ許容し、内部の危険記号は厳密拒否を維持
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            raise CommandValidationError(f"空の対象指定は許可されていません: {command_line}")
        if tok in _ALLOWED_BOOL_FLAGS:
            if tok in ("-d", "--deps", "--dependencies"):
                with_deps = True
            elif tok == "--no-focus":
                cmd_no_focus = True
            elif tok == "--no-paste":
                cmd_no_paste = True
            elif tok == "--no-error-clipboard":
                cmd_no_error_clipboard = True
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
            raise CommandValidationError(f"自動実行で許可されていないオプションです: {tok}")
        else:
            specs.append(_validate_spec_within_root(tok, project_root))
            i += 1

    if not specs:
        raise CommandValidationError(f"コピー対象ファイルが指定されていません: {command_line}")

    return specs, with_deps, max_chars, cmd_no_focus, cmd_no_paste, cmd_no_error_clipboard

def build_safe_copy_argv(
    commands: List[str],
    project_root: Path,
    no_focus: bool = False,
    no_paste: bool = False,
    no_error_clipboard: bool = False,
) -> Tuple[List[str], str]:
    """検証済みのaiskel cコマンド群を安全なCLI引数リストと表示用コマンド文字列へ統合する。"""
    if not commands:
        raise CommandValidationError("実行するコマンドが空です")

    merged_specs: List[str] = []
    seen_specs: Set[str] = set()
    merged_deps = False
    merged_max_chars: Optional[int] = None
    merged_no_focus = no_focus
    merged_no_paste = no_paste
    merged_no_error_clipboard = no_error_clipboard

    for cmd in commands:
        specs, with_deps, max_chars, cmd_nf, cmd_np, cmd_nec = _parse_copy_command(cmd, project_root)
        merged_deps = merged_deps or with_deps
        merged_no_focus = merged_no_focus or cmd_nf
        merged_no_paste = merged_no_paste or cmd_np
        merged_no_error_clipboard = merged_no_error_clipboard or cmd_nec
        if max_chars is not None:
            merged_max_chars = max_chars if merged_max_chars is None else min(merged_max_chars, max_chars)
        for spec in specs:
            if spec not in seen_specs:
                seen_specs.add(spec)
                merged_specs.append(spec)

    argv: List[str] = ["copy", "--dir", str(project_root.resolve())]
    display_parts: List[str] = ["aiskel", "c"]

    if merged_deps:
        argv.append("-d")
        display_parts.append("-d")
    if merged_max_chars is not None:
        argv.extend(["--max-chars", str(merged_max_chars)])
        display_parts.extend(["--max-chars", str(merged_max_chars)])
    if merged_no_focus:
        argv.append("--no-focus")
    if merged_no_paste:
        argv.append("--no-paste")
    if merged_no_error_clipboard:
        argv.append("--no-error-clipboard")

    argv.extend(merged_specs)
    display_parts.extend(_format_display_token(spec) for spec in merged_specs)
    return argv, " ".join(display_parts)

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
