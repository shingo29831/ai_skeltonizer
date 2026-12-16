"""Module: @role: Google AI Studio応答テキストからパッチ・引き継ぎXMLを除外してaiskelコマンド（c/deps/find/refs/outline）行を抽出する。"""
import re
from typing import List, Optional, Set

from .aistudio_command_tokens import (
    _ALLOWED_BOOL_FLAGS,
    _COMMAND_PREFIX_RE,
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    _SUBCOMMAND_BOOL_FLAGS,
    _SUBCOMMAND_VALUE_FLAGS,
    CommandValidationError,
    _format_display_token,
    _has_unquoted_forbidden_shell_meta,
    _scan_command_tokens,
    _unwrap_single_outer_backtick,
    normalize_subcommand_kind,
    split_chained_aiskel_commands,
)
from .patch.applier_types import SINGLE_SECTION_OP_MODES
from .patch.parser import DELIMITER_START, clean_delimiter_line, parse_op_mode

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

def _find_valid_patch_line_indices(lines: List[str]) -> Set[int]:
    """完結するパッチブロック行（====省略可能な単一セクション形式を含む）を除外対象として特定する。"""
    excluded: Set[int] = set()
    total = len(lines)
    i = 0
    while i < total:
        cleaned_start = clean_delimiter_line(lines[i])
        start_match = DELIMITER_START.match(cleaned_start)
        if start_match or _PATCH_START_RE.match(cleaned_start):
            allow_single_section = bool(
                start_match
                and parse_op_mode(start_match.group("flag")) in SINGLE_SECTION_OP_MODES
            )
            has_mid = False
            end_idx = -1
            for j in range(i + 1, total):
                cleaned_line = clean_delimiter_line(lines[j])
                if DELIMITER_START.match(cleaned_line) or _PATCH_START_RE.match(cleaned_line):
                    break
                if _PATCH_MID_RE.match(cleaned_line):
                    has_mid = True
                    continue
                if _PATCH_END_RE.match(cleaned_line):
                    if has_mid or allow_single_section:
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

def _is_quoted_token(tok: str, command_line: str) -> bool:
    return f'"{tok}"' in command_line or f"'{tok}'" in command_line

def _is_placeholder_or_ellipsis(tok: str) -> bool:
    return tok in ("...", "…") or (tok.startswith("<") and ">" in tok)

def _format_command_token_preserving_quote(tok: str, original_line: str) -> str:
    # なぜ必要か: トリム再結合で日本語や#始まりのクォート済みクエリが裸になり誤除外されるのを防ぐため
    if _is_quoted_token(tok, original_line) or tok.startswith("#") or any(ch.isspace() for ch in tok):
        if '"' not in tok:
            return f'"{tok}"'
        if "'" not in tok:
            return f"'{tok}'"
        return '\'"\''.join(f'"{part}"' for part in tok.split('"'))
    return _format_display_token(tok)

def _trim_trailing_prose_from_command(command_line: str) -> str:
    """インラインコード直後に連結された説明文を切り離し、自然文のみの言及行を除外する。"""
    if _has_unquoted_forbidden_shell_meta(command_line):
        return command_line
    tokens = _scan_command_tokens(command_line, strict=False)
    if len(tokens) < 3:
        return command_line
    if tokens[0].lower() not in ("aiskel", "skelify"):
        return command_line
    cmd_kind = normalize_subcommand_kind(tokens[1])
    if cmd_kind is None:
        return command_line

    value_flags = _SUBCOMMAND_VALUE_FLAGS.get(cmd_kind, frozenset())
    # クォートされていない末尾の自然文トークンのみ安全に除去する
    end_idx = len(tokens)
    while end_idx > 2:
        cand = tokens[end_idx - 1]
        if end_idx - 2 >= 2 and tokens[end_idx - 2] in value_flags:
            break
        if _is_prose_token(cand) and not _is_quoted_token(cand, command_line):
            end_idx -= 1
            continue
        break
    if end_idx == len(tokens):
        return command_line
    if end_idx <= 2:
        return ""
    return " ".join(_format_command_token_preserving_quote(tok, command_line) for tok in tokens[:end_idx])

def _has_valid_command_arguments(command_line: str) -> bool:
    """許可されたaiskelコマンド（c/deps/find/refs/outline）として実行可能な引数構成か判定する。"""
    if not _COMMAND_PREFIX_RE.match(command_line):
        return False

    tokens = _scan_command_tokens(command_line, strict=False)
    if len(tokens) < 2:
        return False
    if tokens[0].lower() not in ("aiskel", "skelify"):
        return False
    cmd_kind = normalize_subcommand_kind(tokens[1])
    if cmd_kind is None:
        return False

    bool_flags = _SUBCOMMAND_BOOL_FLAGS.get(cmd_kind, frozenset())
    value_flags = _SUBCOMMAND_VALUE_FLAGS.get(cmd_kind, frozenset())
    value_flag_prefixes = tuple(f"{flag}=" for flag in value_flags if flag.startswith("--"))

    # outline は引数なし実行が有効なため、ダミー/プレースホルダーが含まれる説明行のみ除外する
    if cmd_kind == "outline":
        if len(tokens) == 2:
            return True
        i = 2
        while i < len(tokens):
            tok = _unwrap_single_outer_backtick(tokens[i])
            if not tok:
                i += 1
                continue
            if tok in bool_flags:
                i += 1
                continue
            if tok.startswith(value_flag_prefixes):
                eq_val = _unwrap_single_outer_backtick(tok.split("=", 1)[1].strip())
                if _is_placeholder_or_ellipsis(eq_val):
                    return False
                i += 1
                continue
            if tok in value_flags:
                if i + 1 < len(tokens) and _is_placeholder_or_ellipsis(_unwrap_single_outer_backtick(tokens[i + 1])):
                    return False
                i += 2
                continue
            if tok.startswith("-"):
                i += 1
                continue
            if _is_placeholder_or_ellipsis(tok) or (_is_prose_token(tok) and not _is_quoted_token(tok, command_line)):
                return False
            i += 1
        return True

    if len(tokens) < 3:
        return False

    query_captured_after_dash = False
    has_target = False
    i = 2
    while i < len(tokens):
        tok = _unwrap_single_outer_backtick(tokens[i])
        if not tok:
            i += 1
            continue
        # findで--直後に検索クエリを1つ取得した後は後続オプションも通常解析へ戻す
        if tok == "--" and cmd_kind == "find" and not query_captured_after_dash:
            if i + 1 >= len(tokens):
                return False
            q_tok = _unwrap_single_outer_backtick(tokens[i + 1])
            if not q_tok or _is_placeholder_or_ellipsis(q_tok):
                return False
            query_captured_after_dash = True
            i += 2
            continue
        if tok in bool_flags:
            i += 1
            continue
        if tok.startswith(value_flag_prefixes):
            eq_val = _unwrap_single_outer_backtick(tok.split("=", 1)[1].strip())
            if _is_placeholder_or_ellipsis(eq_val):
                return False
            i += 1
            continue
        if tok in value_flags:
            if i + 1 < len(tokens) and _is_placeholder_or_ellipsis(_unwrap_single_outer_backtick(tokens[i + 1])):
                return False
            i += 2
            continue
        if tok.startswith("-"):
            i += 1
            continue
        # プロンプト説明文中の省略記号・プレースホルダー・自然文トークンによる誤抽出を除外
        if _is_placeholder_or_ellipsis(tok):
            i += 1
            continue
        if _is_prose_token(tok) and not (cmd_kind == "find" and _is_quoted_token(tok, command_line)):
            i += 1
            continue
        has_target = True
        i += 1
    return has_target or query_captured_after_dash

def _has_copy_target_argument(command_line: str) -> bool:
    """行末コメントやオプションを除いた上で実行対象引数が含まれるか判定する（後方互換）。"""
    return _has_valid_command_arguments(command_line)

def extract_aiskel_commands(text: str) -> List[str]:
    """応答テキストからパッチ本体とダミー行を除いた安全なaiskelコマンド（c/deps/find/refs/outline）を抽出する。"""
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
            if "&&" in cleaned:
                try:
                    chained_segments = split_chained_aiskel_commands(cleaned)
                except CommandValidationError:
                    chained_segments = []
                if len(chained_segments) > 1:
                    # 各セグメントを個別にトリム・検証し、全セグメント有効時のみ連結コマンドとして採用する
                    normalized_segments: List[str] = []
                    all_valid = True
                    for seg in chained_segments:
                        seg_clean = _trim_trailing_prose_from_command(
                            _PROMPT_PREFIX_RE.sub("", seg).strip()
                        )
                        if not seg_clean or not _has_valid_command_arguments(seg_clean):
                            all_valid = False
                            break
                        normalized_segments.append(seg_clean)
                    cleaned = " && ".join(normalized_segments) if all_valid else ""
                else:
                    cleaned = _trim_trailing_prose_from_command(cleaned)
            else:
                cleaned = _trim_trailing_prose_from_command(cleaned)
        if cleaned and (
            (" && " in cleaned) or _has_valid_command_arguments(cleaned)
        ) and cleaned not in seen:
            seen.add(cleaned)
            commands.append(cleaned)
        idx += 1
    return commands

def extract_aiskel_copy_commands(text: str) -> List[str]:
    """応答テキストからaiskel cおよび探索コマンド行を抽出する（後方互換ファサード）。"""
    return extract_aiskel_commands(text)
