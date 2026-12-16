"""Module: @role: Google AI Studio応答内aiskel cコマンドのトークン化・検証例外・共通定数を提供する。"""
import re
from typing import List, Optional

from typing import FrozenSet, Tuple

COPY_SUBCOMMANDS: Tuple[str, ...] = ("c", "copy", "cp", "-c", "--copy")
EXPLORE_SUBCOMMANDS: Tuple[str, ...] = ("deps", "find", "refs", "outline")
ALLOWED_SUBCOMMANDS: Tuple[str, ...] = COPY_SUBCOMMANDS + EXPLORE_SUBCOMMANDS

_COPY_SUBCOMMAND_SET: FrozenSet[str] = frozenset(COPY_SUBCOMMANDS)
_EXPLORE_SUBCOMMAND_SET: FrozenSet[str] = frozenset(EXPLORE_SUBCOMMANDS)
_ALLOWED_SUBCOMMAND_SET: FrozenSet[str] = frozenset(ALLOWED_SUBCOMMANDS)

_PROMPT_PREFIX_RE = re.compile(r"^\s*(?:[$>]\s+)?")
_COMMAND_PREFIX_RE = re.compile(
    r"^(?:aiskel|skelify)\s+(?:c|copy|cp|-c|--copy|deps|find|refs|outline)(?:\s+|$)",
    re.IGNORECASE,
)
_FORBIDDEN_SHELL_META_RE = re.compile(r"[;&|`$<>\r\n]")
_COMMON_BOOL_FLAGS: FrozenSet[str] = frozenset({
    "--no-focus",
    "--no-paste",
    "--no-error-clipboard",
})
_ALLOWED_BOOL_FLAGS = {
    "-d",
    "--deps",
    "--dependencies",
    "--no-focus",
    "--no-paste",
    "--no-error-clipboard",
}
_SUBCOMMAND_BOOL_FLAGS = {
    "copy": frozenset(_ALLOWED_BOOL_FLAGS),
    "deps": _COMMON_BOOL_FLAGS | {"-r", "--reverse", "-b", "--both", "-e", "--external"},
    "find": _COMMON_BOOL_FLAGS | {"-r", "-E", "--regex", "-s", "--case-sensitive"},
    "refs": _COMMON_BOOL_FLAGS,
    "outline": _COMMON_BOOL_FLAGS | {
        "-a",
        "--all",
        "--private",
        "--include-private",
        "--compact",
        "--no-compact",
        "--no-cache",
        "--force",
    },
}
_SUBCOMMAND_VALUE_FLAGS = {
    "copy": frozenset({"--max-chars"}),
    "deps": frozenset({"-d", "--depth", "--max-chars"}),
    "find": frozenset({"-p", "--path", "-n", "--max-results", "--limit", "--max-snippet-chars", "--max-chars"}),
    "refs": frozenset({"-p", "--path", "-n", "--max-results", "--limit", "--max-snippet-chars", "--max-chars"}),
    "outline": frozenset({"-n", "--max-files", "--limit", "--max-chars"}),
}

def normalize_subcommand_kind(raw_subcmd: str) -> Optional[str]:
    """サブコマンド表記を正規種別（copy / deps / find / refs / outline）へ変換する。"""
    lowered = raw_subcmd.lower()
    if lowered in _COPY_SUBCOMMAND_SET:
        return "copy"
    if lowered in _EXPLORE_SUBCOMMAND_SET:
        return lowered
    return None

class CommandValidationError(ValueError):
    """許可されていないコマンド形式・オプション・パス指定を検出した際の例外。"""

def _unwrap_single_outer_backtick(token: str) -> str:
    if len(token) >= 2 and token.startswith("`") and token.endswith("`") and "`" not in token[1:-1]:
        return token[1:-1]
    return token

def _has_unquoted_forbidden_shell_meta(command_line: str) -> bool:
    """クォート外（行末コメント除く）に危険なシェル記号が含まれるか判定する。"""
    in_quote: Optional[str] = None
    prev_is_space = True
    for ch in command_line:
        if in_quote is not None:
            if ch == in_quote:
                in_quote = None
            prev_is_space = False
            continue
        if ch in ("'", '"'):
            in_quote = ch
            prev_is_space = False
            continue
        if ch == "#" and prev_is_space:
            break
        if _FORBIDDEN_SHELL_META_RE.search(ch):
            return True
        prev_is_space = ch.isspace()
    return False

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
    unquoted_parts: List[str] = []
    buf: List[str] = []
    unquoted_buf: List[str] = []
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
                unquoted_parts.append("".join(unquoted_buf))
                buf = []
                unquoted_buf = []
                token_started = False
            continue

        # クォート外の空白直後の # 以降を行末コメントとして安全に除去
        if ch == "#" and not token_started:
            break

        buf.append(ch)
        unquoted_buf.append(ch)
        token_started = True

    if in_quote is not None and strict:
        raise CommandValidationError(f"コマンドのクォートが閉じられていません: {command_line}")

    if token_started:
        tokens.append("".join(buf))
        unquoted_parts.append("".join(unquoted_buf))

    if strict:
        # クォート内リテラル（正規表現の | 等）を許容しつつクォート外の危険記号のみ厳格拒否
        for tok, unquoted in zip(tokens, unquoted_parts):
            check_tok = (
                _unwrap_single_outer_backtick(unquoted)
                if (allow_outer_backtick and unquoted == tok)
                else unquoted
            )
            if _FORBIDDEN_SHELL_META_RE.search(check_tok):
                raise CommandValidationError(f"危険なシェル記号を含むコマンドは実行できません: {command_line}")

    return tokens

def split_chained_aiskel_commands(command_line: str) -> List[str]:
    """クォート外の厳密な && のみを区切りとしてコマンド文字列を分割する。"""
    if "\r" in command_line or "\n" in command_line:
        raise CommandValidationError(f"複数行コマンドは許可されていません: {command_line}")

    segments: List[str] = []
    buf: List[str] = []
    in_quote: Optional[str] = None
    i = 0
    n = len(command_line)

    while i < n:
        ch = command_line[i]
        if in_quote is not None:
            buf.append(ch)
            if ch == in_quote:
                in_quote = None
            i += 1
            continue

        if ch in ("'", '"'):
            in_quote = ch
            buf.append(ch)
            i += 1
            continue

        # クォート外の空白直後の # 以降を行末コメントとして扱う
        if ch == "#" and (not buf or buf[-1].isspace()):
            break

        # 3連続以上の & や単一 & は分割せず後段の危険記号検証で確実に拒否する
        if ch == "&" and i + 1 < n and command_line[i + 1] == "&":
            prev_is_amp = i > 0 and command_line[i - 1] == "&"
            next_is_amp = i + 2 < n and command_line[i + 2] == "&"
            if not prev_is_amp and not next_is_amp:
                seg = "".join(buf).strip()
                if not seg:
                    raise CommandValidationError(f"&& の前後に有効なコマンドが必要です: {command_line}")
                segments.append(seg)
                buf = []
                i += 2
                continue

        buf.append(ch)
        i += 1

    if in_quote is not None:
        raise CommandValidationError(f"コマンドのクォートが閉じられていません: {command_line}")

    tail = "".join(buf).strip()
    if segments and not tail:
        raise CommandValidationError(f"&& の後に有効なコマンドが必要です: {command_line}")
    if tail:
        segments.append(tail)
    return segments

def _tokenize_command_line(command_line: str, *, allow_outer_backtick: bool = False) -> List[str]:
    return _scan_command_tokens(command_line, strict=True, allow_outer_backtick=allow_outer_backtick)

def _format_display_token(token: str) -> str:
    if any(ch.isspace() for ch in token):
        return f'"{token}"'
    return token
