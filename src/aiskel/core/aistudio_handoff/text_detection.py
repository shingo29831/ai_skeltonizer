"""Module: @role: パッチ構文・移動/削除ディレクティブ・停止合図の検出、および引き継ぎXMLの抽出・除去を担当する。"""
import re
from typing import List, Optional, Set, Tuple

from ..aistudio_command import find_task_handoff_line_indices
from ..aistudio_prompts import STOP_SIGNALS
from ..patch.applier_types import SINGLE_SECTION_OP_MODES
from ..patch.parser import (
    DELIMITER_END,
    DELIMITER_MID,
    DELIMITER_START,
    MOVE_HEADER_PATTERN,
    clean_delimiter_line,
    has_patch_delimiters,
    is_file_deletion_patch,
    is_file_move_patch,
    parse_op_mode,
)

_COMMIT_TAG_OPEN = "<" + "commit>"
_COMMIT_TAG_LINE_RE = re.compile(
    r"^[ \t]*" + re.escape(_COMMIT_TAG_OPEN) + r"[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
_PATCH_STRUCTURE_HINT_RE = re.compile(
    r"^[ \t]*(?:ファイルパス|File(?:\s+path)?|Path|削除|移動|名前変更|リネーム|ファイル移動|move|mv|rename)[ \t]*[:：]|^[ \t]*"
    + re.escape(_COMMIT_TAG_OPEN)
    + r"[ \t]*$",
    re.IGNORECASE | re.MULTILINE,
)
_FENCE_OPEN_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$")
_STOP_SIGNAL_ALT = "|".join(re.escape(sig) for sig in STOP_SIGNALS)
_STOP_SIGNAL_LINE_RE = re.compile(
    rf"^[ \t]*(?:[-*•][ \t]+)?\**`?(?:{_STOP_SIGNAL_ALT})`?\**[ \t。.]*$"
)
# AI Studioの単一改行段落結合で末尾文と連結した場合のみ救済（例示・指示文中の引用を誤検知しない）
_STOP_SIGNAL_TRAILING_RE = re.compile(
    rf"(?:^|\s)\**(?:{_STOP_SIGNAL_ALT})\**[ \t。.]*$"
)
_STOP_SIGNAL_EXAMPLE_HINT_RE = re.compile(
    r"(?:出力してください|出力せよ|記述せよ|ではなく|例[:：])"
)
TASK_HANDOFF_TAG = "task_handoff"
_TASK_HANDOFF_BLOCK_RE = re.compile(
    r"<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>([\s\S]*?)</\1>",
    re.IGNORECASE,
)

def _find_valid_patch_line_indices(lines: List[str]) -> Set[int]:
    excluded: Set[int] = set()
    total = len(lines)
    i = 0
    while i < total:
        start_match = DELIMITER_START.match(clean_delimiter_line(lines[i]))
        if start_match:
            allow_single_section = (
                parse_op_mode(start_match.group("flag")) in SINGLE_SECTION_OP_MODES
            )
            has_mid = False
            end_idx = -1
            for j in range(i + 1, total):
                cleaned_line = clean_delimiter_line(lines[j])
                if DELIMITER_START.match(cleaned_line):
                    break
                if DELIMITER_MID.match(cleaned_line):
                    has_mid = True
                    continue
                if DELIMITER_END.match(cleaned_line):
                    if has_mid or allow_single_section:
                        end_idx = j
                    break
            if end_idx != -1:
                excluded.update(range(i, end_idx + 1))
                i = end_idx + 1
                continue
        i += 1
    return excluded

def _split_patch_segments(text: str) -> List[Tuple[bool, str]]:
    lines = text.splitlines(keepends=True)
    patch_indices = _find_valid_patch_line_indices([ln.rstrip("\r\n") for ln in lines])
    if not patch_indices:
        return [(False, text)]
    segments: List[Tuple[bool, str]] = []
    buf: List[str] = []
    current_is_patch: Optional[bool] = None
    for idx, line in enumerate(lines):
        is_patch = idx in patch_indices
        if current_is_patch is None:
            current_is_patch = is_patch
        elif is_patch != current_is_patch:
            segments.append((current_is_patch, "".join(buf)))
            buf = []
            current_is_patch = is_patch
        buf.append(line)
    if buf and current_is_patch is not None:
        segments.append((current_is_patch, "".join(buf)))
    return segments

def strip_task_handoff_xml(text: str) -> str:
    """有効なパッチブロック外に記述された専用引き継ぎXMLブロックを除去する。"""
    if not text or ("task_handoff" not in text.lower() and "aiskel_handoff" not in text.lower()):
        return text
    parts: List[str] = []
    for is_patch, segment in _split_patch_segments(text):
        if is_patch:
            parts.append(segment)
        else:
            parts.append(_TASK_HANDOFF_BLOCK_RE.sub("", segment))
    return "".join(parts)

def extract_task_handoff_xml(text: str) -> str:
    """AI応答からパッチブロック外の専用引き継ぎXMLブロックを抽出して正規化する。"""
    if not text or not text.strip():
        return ""
    if "task_handoff" not in text.lower() and "aiskel_handoff" not in text.lower():
        return ""
    bodies: List[str] = []
    seen: Set[str] = set()
    for is_patch, segment in _split_patch_segments(text):
        if is_patch:
            continue
        for match in _TASK_HANDOFF_BLOCK_RE.finditer(segment):
            body = (match.group(2) or "").strip()
            if body and body not in seen:
                seen.add(body)
                bodies.append(body)
    if not bodies:
        return ""
    merged = "\n\n".join(bodies)
    return f"<{TASK_HANDOFF_TAG}>\n{merged}\n</{TASK_HANDOFF_TAG}>"

def _find_excluded_stop_signal_line_indices(lines: List[str]) -> Set[int]:
    # パッチ内自己言及・コードブロック内例示・引き継ぎXML内言及による誤停止を防ぐため対象範囲を除外
    patch_indices = _find_valid_patch_line_indices(lines)
    excluded = set(patch_indices) | find_task_handoff_line_indices(lines, patch_indices)
    active_fence: Optional[Tuple[str, int]] = None
    for idx, line in enumerate(lines):
        if active_fence is not None:
            excluded.add(idx)
            fence_char, fence_len = active_fence
            stripped = line.strip()
            if len(stripped) >= fence_len and set(stripped) == {fence_char}:
                active_fence = None
            continue
        match = _FENCE_OPEN_RE.match(line)
        if match:
            marker, info = match.group(1), match.group(2)
            if marker[0] == "~" or "`" not in info:
                active_fence = (marker[0], len(marker))
                excluded.add(idx)
    return excluded

def has_patch_delimiters_in_text(text: str) -> bool:
    """テキスト内にaiskelパッチ形式（<<<< ==== >>>> の順序ペアとヘッダ/commit構造）が含まれるか判定する。"""
    cleaned = strip_task_handoff_xml(text)
    if not cleaned or not cleaned.strip() or not has_patch_delimiters(cleaned):
        return False
    if not _PATCH_STRUCTURE_HINT_RE.search(cleaned):
        return False
    return bool(_find_valid_patch_line_indices(cleaned.splitlines()))

def has_move_patch_in_text(text: str) -> bool:
    """移動・名前変更ディレクティブのみのパッチブロック(コードブロック内またはcommitタグ付き)が含まれるか判定する。"""
    cleaned = strip_task_handoff_xml(text)
    if not cleaned or not cleaned.strip() or not is_file_move_patch(cleaned):
        return False
    if _COMMIT_TAG_OPEN in cleaned:
        return True
    active_fence: Optional[Tuple[str, int]] = None
    for line in cleaned.splitlines():
        if active_fence is not None:
            fence_char, fence_len = active_fence
            stripped = line.strip()
            if len(stripped) >= fence_len and set(stripped) == {fence_char}:
                active_fence = None
                continue
            if MOVE_HEADER_PATTERN.match(line):
                return True
            continue
        match = _FENCE_OPEN_RE.match(line)
        if match:
            marker, info = match.group(1), match.group(2)
            if marker[0] == "~" or "`" not in info:
                active_fence = (marker[0], len(marker))
    return False

def has_delete_patch_in_text(text: str) -> bool:
    """ファイル削除ディレクティブのみのパッチブロック(コードブロック内またはcommitタグ付き)が含まれるか判定する。"""
    cleaned = strip_task_handoff_xml(text)
    if not cleaned or not cleaned.strip() or not is_file_deletion_patch(cleaned):
        return False
    if _COMMIT_TAG_LINE_RE.search(cleaned):
        return True
    active_fence: Optional[Tuple[str, int]] = None
    fence_lines: List[str] = []
    for line in cleaned.splitlines():
        if active_fence is not None:
            fence_char, fence_len = active_fence
            stripped = line.strip()
            if len(stripped) >= fence_len and set(stripped) == {fence_char}:
                if is_file_deletion_patch("\n".join(fence_lines)):
                    return True
                active_fence = None
                fence_lines = []
                continue
            fence_lines.append(line)
            continue
        match = _FENCE_OPEN_RE.match(line)
        if match:
            marker, info = match.group(1), match.group(2)
            if marker[0] == "~" or "`" not in info:
                active_fence = (marker[0], len(marker))
                fence_lines = []
    return False

def has_applicable_patch_in_text(text: str) -> bool:
    """置換ブロック、移動・名前変更、または削除パッチブロックが含まれるか判定する。"""
    return has_patch_delimiters_in_text(text) or has_move_patch_in_text(text) or has_delete_patch_in_text(text)

def has_handoff_stop_signal_in_text(text: str) -> bool:
    """応答テキストのコードブロック・パッチ外に終了合図が含まれるか判定する。"""
    cleaned = strip_task_handoff_xml(text)
    if not cleaned or not cleaned.strip() or not any(sig in cleaned for sig in STOP_SIGNALS):
        return False
    lines = cleaned.splitlines()
    excluded_indices = _find_excluded_stop_signal_line_indices(lines)
    last_non_empty_line = ""
    for idx, line in enumerate(lines):
        if idx in excluded_indices:
            continue
        if _STOP_SIGNAL_LINE_RE.match(line):
            return True
        if line.strip():
            last_non_empty_line = line
    if (
        last_non_empty_line
        and _STOP_SIGNAL_TRAILING_RE.search(last_non_empty_line)
        and not _STOP_SIGNAL_EXAMPLE_HINT_RE.search(last_non_empty_line)
    ):
        return True
    return False
