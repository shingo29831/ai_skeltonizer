"""Module: @role: Google AI Studio応答テキストからパッチ・引き継ぎXMLを除外してaiskel cコマンド行を抽出する。"""
import re
from typing import List, Optional, Set

from .aistudio_command_tokens import (
    _ALLOWED_BOOL_FLAGS,
    _COMMAND_PREFIX_RE,
    _FORBIDDEN_SHELL_META_RE,
    _PROMPT_PREFIX_RE,
    _format_display_token,
    _scan_command_tokens,
    _unwrap_single_outer_backtick,
)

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
