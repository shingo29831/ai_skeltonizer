"""Module: @role: Google AI Studioの応答テキストから安全なaiskel cコマンドを抽出・検証・正規化する。"""
import re
from pathlib import Path
from typing import List, Optional, Set, Tuple

from .code_extractor import parse_target_spec

_PROMPT_PREFIX_RE = re.compile(r"^\s*(?:[$>]\s+)?")
_COMMAND_PREFIX_RE = re.compile(r"^(?:aiskel|skelify)\s+(?:c|copy|cp|-c|--copy)(?:\s+|$)", re.IGNORECASE)
_FORBIDDEN_SHELL_META_RE = re.compile(r"[;&|`$<>\r\n]")
_UNWRAP_INLINE_BACKTICK_RE = re.compile(r"^`([^`\r\n]+)`$")
_PROSE_PUNCT_RE = re.compile(r"[。、！？「」『』（）]")
_HIRAGANA_RE = re.compile(r"[\u3040-\u309f]")
_PATH_HINT_RE = re.compile(r"[/\\:.]")
_FENCE_BOUNDARY_RE = re.compile(r"^\s*(?:`{3,}|~{3,})")
_PATCH_START_RE = re.compile(r"^\s*<{4,}(?:\s.*)?$")
_PATCH_MID_RE = re.compile(r"^\s*={4,}(?:\s.*)?$")
_PATCH_END_RE = re.compile(r"^\s*>{4,}(?:\s.*)?$")
_TASK_HANDOFF_OPEN_RE = re.compile(r"<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>", re.IGNORECASE)
_TASK_HANDOFF_INLINE_RE = re.compile(
    r"<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>[\s\S]*?</\1>",
    re.IGNORECASE,
)
_ALLOWED_BOOL_FLAGS = {
    "-d",
    "--deps",
    "--dependencies",
    "--no-focus",
    "--no-paste",
    "--no-error-clipboard",
}


class CommandValidationError(ValueError):
    """許可されていないコマンド形式・オプション・パス指定を検出した際の例外。"""


def _find_valid_patch_line_indices(lines: List[str]) -> Set[int]:
    """<<<<〜====〜>>>> が完結するパッチブロック行のみを除外対象として特定する。"""
    excluded: Set[int] = set()
    total = len(lines)
    i = 0
    while i < total:
        if _PATCH_START_RE.match(lines[i]):
            has_mid = False
            end_idx = -1
            for j in range(i + 1, total):
                if _PATCH_START_RE.match(lines[j]):
                    break
                if _PATCH_MID_RE.match(lines[j]):
                    has_mid = True
                    continue
                if _PATCH_END_RE.match(lines[j]):
                    if has_mid:
                        end_idx = j
                    break
            if end_idx != -1:
                excluded.update(range(i, end_idx + 1))
                i = end_idx + 1
                continue
        i += 1
    return excluded

def find_task_handoff_line_indices(
    lines: List[str],
    patch_indices: Optional[Set[int]] = None,
) -> Set[int]:
    """パッチブロック外で完結する専用引き継ぎXML行を除外対象として特定する。"""
    excluded: Set[int] = set()
    blocked = patch_indices or set()
    total = len(lines)
    i = 0
    while i < total:
        if i in blocked:
            i += 1
            continue
        line = lines[i]
        pos = 0
        unclosed_tag: Optional[str] = None
        while True:
            match = _TASK_HANDOFF_OPEN_RE.search(line, pos)
            if not match:
                break
            tag_name = match.group(1)
            close_re = re.compile(rf"</{re.escape(tag_name)}\s*>", re.IGNORECASE)
            close_match = close_re.search(line, match.end())
            if close_match:
                pos = close_match.end()
                continue
            unclosed_tag = tag_name
            break
        if unclosed_tag is None:
            stripped = line.strip()
            if stripped and not _TASK_HANDOFF_INLINE_RE.sub("", stripped).strip():
                excluded.add(i)
            i += 1
            continue
        close_re = re.compile(rf"</{re.escape(unclosed_tag)}\s*>", re.IGNORECASE)
        close_idx = -1
        for j in range(i + 1, total):
            if j in blocked:
                continue
            if close_re.search(lines[j]):
                close_idx = j
                break
        if close_idx != -1:
            for k in range(i, close_idx + 1):
                if k not in blocked:
                    excluded.add(k)
            i = close_idx + 1
            continue
        i += 1
    return excluded

def _unwrap_single_outer_backtick(token: str) -> str:
    if len(token) >= 2 and token.startswith("`") and token.endswith("`") and "`" not in token[1:-1]:
        return token[1:-1]
    return token

def _scan_command_tokens(
    command_line: str,
    strict: bool,
    *,
    allow_outer_backtick: bool = False,
) -> List[str]:
    """Windowsバックスラッシュを保持しつつ部分クォートと行末コメントを処理してトークン化する。"""
    if "\r" in command_line or "\n" in command_line:
        if strict:
            raise CommandValidationError(f"複数行コマンドは許可されていません: {command_line}")
        return []

    tokens: List[str] = []
    buf: List[str] = []
    token_started = False
    in_quote: Optional[str] = None

    for ch in command_line:
        if in_quote is not None:
            if ch == in_quote:
                in_quote = None
            else:
                buf.append(ch)
            continue

        if ch in ("'", '"'):
            in_quote = ch
            token_started = True
            continue

        if ch.isspace():
            if token_started:
                tokens.append("".join(buf))
                buf = []
                token_started = False
            continue

        # クォート外の空白直後の # 以降を行末コメントとして安全に除去
        if ch == "#" and not token_started:
            break

        buf.append(ch)
        token_started = True

    if in_quote is not None and strict:
        raise CommandValidationError(f"コマンドのクォートが閉じられていません: {command_line}")

    if token_started:
        tokens.append("".join(buf))

    if strict:
        for tok in tokens:
            check_tok = _unwrap_single_outer_backtick(tok) if allow_outer_backtick else tok
            if _FORBIDDEN_SHELL_META_RE.search(check_tok):
                raise CommandValidationError(f"危険なシェル記号を含むコマンドは実行できません: {command_line}")

    return tokens

def _tokenize_command_line(command_line: str, *, allow_outer_backtick: bool = False) -> List[str]:
    return _scan_command_tokens(command_line, strict=True, allow_outer_backtick=allow_outer_backtick)

def _unwrap_inline_backtick_line(line: str) -> str:
    match = _UNWRAP_INLINE_BACKTICK_RE.match(line)
    if match:
        return match.group(1).strip()
    return line

def _is_prose_token(tok: str) -> bool:
    """パス記号・拡張子を持たない日本語自然文トークン（DOM連結による誤抽出）か判定する。"""
    if not tok or tok.startswith("-") or _PATH_HINT_RE.search(tok) or tok.isascii():
        return False
    return bool(_PROSE_PUNCT_RE.search(tok) or _HIRAGANA_RE.search(tok))

def _trim_trailing_prose_from_command(command_line: str) -> str:
    """インラインコード直後に連結された説明文を切り離し、自然文のみの言及行を除外する。"""
    if _FORBIDDEN_SHELL_META_RE.search(command_line):
        return command_line
    tokens = _scan_command_tokens(command_line, strict=False)
    if len(tokens) < 3:
        return command_line
    if tokens[0].lower() not in ("aiskel", "skelify"):
        return command_line
    if tokens[1].lower() not in ("c", "copy", "cp", "-c", "--copy"):
        return command_line

    # クォートされていない末尾の自然文トークンのみ安全に除去する
    end_idx = len(tokens)
    while end_idx > 2:
        cand = tokens[end_idx - 1]
        if end_idx - 2 >= 2 and tokens[end_idx - 2] == "--max-chars":
            break
        if _is_prose_token(cand) and f'"{cand}"' not in command_line and f"'{cand}'" not in command_line:
            end_idx -= 1
            continue
        break
    if end_idx == len(tokens):
        return command_line
    if end_idx <= 2:
        return ""
    return " ".join(_format_display_token(tok) for tok in tokens[:end_idx])

def _has_copy_target_argument(command_line: str) -> bool:
    """行末コメントやオプションを除いた上でコピー対象引数が1つ以上含まれるか判定する。"""
    if not _COMMAND_PREFIX_RE.match(command_line):
        return False

    tokens = _scan_command_tokens(command_line, strict=False)
    if len(tokens) < 3:
        return False
    if tokens[0].lower() not in ("aiskel", "skelify"):
        return False
    if tokens[1].lower() not in ("c", "copy", "cp", "-c", "--copy"):
        return False

    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            i += 1
            continue
        if tok in _ALLOWED_BOOL_FLAGS or tok.startswith("--max-chars="):
            i += 1
            continue
        if tok == "--max-chars":
            i += 2
            continue
        if tok.startswith("-"):
            i += 1
            continue
        # プロンプト説明文中の省略記号・プレースホルダー・自然文トークンによる誤抽出を除外
        if tok in ("...", "…") or (tok.startswith("<") and ">" in tok) or _is_prose_token(tok):
            i += 1
            continue
        return True
    return False

def extract_aiskel_copy_commands(text: str) -> List[str]:
    """応答テキストまたはコードブロック文字列からパッチ本体とダミー行を除いたaiskel cコマンド行を抽出する。"""
    if not text or not text.strip():
        return []

    lines = text.splitlines()
    # 閉じ記号のない単独<<<<で後続コマンドが全無視されないよう完結ブロックのみ除外
    patch_indices = _find_valid_patch_line_indices(lines)
    handoff_indices = find_task_handoff_line_indices(lines, patch_indices)

    commands: List[str] = []
    seen: Set[str] = set()
    total = len(lines)
    idx = 0
    while idx < total:
        if idx in patch_indices or idx in handoff_indices:
            idx += 1
            continue
        raw_line = lines[idx]
        line_without_inline_xml = _TASK_HANDOFF_INLINE_RE.sub("", raw_line)
        cleaned = _unwrap_inline_backtick_line(_PROMPT_PREFIX_RE.sub("", line_without_inline_xml).strip())
        if not cleaned or cleaned.startswith("#"):
            idx += 1
            continue
        # 末尾バックスラッシュ継続行を安全に1行へ結合して途中途切れを防止
        if _COMMAND_PREFIX_RE.match(cleaned):
            while cleaned.endswith(" \\") and (idx + 1) < total:
                next_idx = idx + 1
                if next_idx in patch_indices or next_idx in handoff_indices:
                    break
                next_raw = _TASK_HANDOFF_INLINE_RE.sub("", lines[next_idx]).strip()
                if (
                    not next_raw
                    or next_raw.startswith("#")
                    or _FENCE_BOUNDARY_RE.match(next_raw)
                    or _COMMAND_PREFIX_RE.match(next_raw)
                ):
                    break
                cleaned = cleaned[:-1].rstrip() + " " + next_raw
                idx = next_idx
            cleaned = _trim_trailing_prose_from_command(cleaned)
        if cleaned and _has_copy_target_argument(cleaned) and cleaned not in seen:
            seen.add(cleaned)
            commands.append(cleaned)
        idx += 1
    return commands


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


def _format_display_token(token: str) -> str:
    if any(ch.isspace() for ch in token):
        return f'"{token}"'
    return token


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
