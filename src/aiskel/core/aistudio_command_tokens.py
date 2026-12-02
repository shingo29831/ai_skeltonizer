"""Module: @role: Google AI Studio応答内aiskel cコマンドのトークン化・検証例外・共通定数を提供する。"""
import re
from typing import List, Optional

_PROMPT_PREFIX_RE = re.compile(r"^\s*(?:[$>]\s+)?")
_COMMAND_PREFIX_RE = re.compile(r"^(?:aiskel|skelify)\s+(?:c|copy|cp|-c|--copy)(?:\s+|$)", re.IGNORECASE)
_FORBIDDEN_SHELL_META_RE = re.compile(r"[;&|`$<>\r\n]")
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

def _format_display_token(token: str) -> str:
    if any(ch.isspace() for ch in token):
        return f'"{token}"'
    return token
