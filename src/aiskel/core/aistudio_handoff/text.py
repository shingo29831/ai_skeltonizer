"""Module: @role: パッチ・停止合図のテキスト検出、引き継ぎ用プロンプト整形、および要約バンドル読込を担当する。"""
import re
from pathlib import Path
from typing import List, Optional, Sequence, Set, Tuple

from ...config import SkeletonConfig, load_bundle_filename_from_meta
from ..aistudio_command import (
    CommandValidationError,
    find_task_handoff_line_indices,
    parse_aiskel_copy_placeholder_args,
)
from ..aistudio_prompt_loader import strip_injected_prompt_constraints
from ..aistudio_prompts import (
    NO_OUTPUT_STOP_SIGNAL,
    PATCH_HANDOFF_STOP_SIGNAL,
    STOP_SIGNALS,
)
from ..code_extractor import DEFAULT_MAX_CHARS, extract_and_format_snippets
from ..patch.parser import (
    DELIMITER_END,
    DELIMITER_MID,
    DELIMITER_START,
    MOVE_HEADER_PATTERN,
    has_patch_delimiters,
    is_file_deletion_patch,
    is_file_move_patch,
)
from .types import DiscoveryTask

_DEFAULT_BUNDLE_FILENAMES = (
    "architecture_bundle.txt",
    "architecture_bundle.md",
    "architecture_bundle.xml",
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
TASK_HANDOFF_PLACEHOLDER_RE = re.compile(
    r"\{\{\s*(?:aiskel_c|aiskel-c|aiskel(?:\s+(?:c|copy|cp|-c|--copy))?)\s*(?::|\s)\s*([\s\S]*?)\s*\}\}",
    re.IGNORECASE,
)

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

def _extract_placeholder_snippet(
    raw_args: str,
    project_root: Path,
    *,
    default_max_chars: int,
) -> str:
    try:
        specs, with_deps, placeholder_max = parse_aiskel_copy_placeholder_args(raw_args, project_root)
    except CommandValidationError as e:
        return f"> [aiskel_c 展開エラー: {raw_args.strip()} -> {e}]"

    limit = min(default_max_chars, placeholder_max) if placeholder_max is not None else default_max_chars
    try:
        snippet, _, _ = extract_and_format_snippets(
            specs,
            project_root,
            max_chars=limit,
            with_deps=with_deps,
        )
        return snippet
    except (FileNotFoundError, KeyError, ValueError, OSError) as batch_err:
        if len(specs) <= 1:
            return f"> [aiskel_c 展開エラー: {specs[0]} -> {batch_err}]"

    # 複数指定時に一部パスが削除・未作成でも残りの有効コード展開を予算内で継続する
    parts: List[str] = []
    remaining = limit
    for spec in specs:
        if remaining <= 0:
            parts.append(f"> [aiskel_c 展開省略: 最大文字数上限到達 ({spec})]")
            continue
        try:
            part, _, _ = extract_and_format_snippets(
                [spec],
                project_root,
                max_chars=remaining,
                with_deps=with_deps,
            )
            parts.append(part)
            remaining = max(0, remaining - len(part))
        except (FileNotFoundError, KeyError, ValueError, OSError) as item_err:
            parts.append(f"> [aiskel_c 展開エラー: {spec} -> {item_err}]")
    return "\n\n".join(parts)

def expand_task_handoff_placeholders(
    handoff_xml: str,
    project_root: Path,
    *,
    max_chars: int = DEFAULT_MAX_CHARS,
) -> str:
    """保存済み引き継ぎXML内のプレースホルダーを最新ファイル状態からaiskel c相当コードへ展開する。"""
    raw = (handoff_xml or "").strip()
    if not raw:
        return ""

    resolved_root = project_root.resolve()
    remaining_budget = max_chars

    def _replace_match(match: re.Match[str]) -> str:
        nonlocal remaining_budget
        raw_args = match.group(1) or ""
        if remaining_budget <= 0:
            return f"> [aiskel_c 展開省略: 最大文字数上限({max_chars:,}文字)到達 ({raw_args.strip()})]"
        snippet = _extract_placeholder_snippet(
            raw_args,
            resolved_root,
            default_max_chars=remaining_budget,
        )
        remaining_budget = max(0, remaining_budget - len(snippet))
        start_idx, end_idx = match.span()
        prefix = "\n" if start_idx > 0 and raw[start_idx - 1] != "\n" else ""
        suffix = "\n" if end_idx < len(raw) and raw[end_idx] != "\n" else ""
        return f"{prefix}{snippet}{suffix}"

    return TASK_HANDOFF_PLACEHOLDER_RE.sub(_replace_match, raw)

def _find_valid_patch_line_indices(lines: List[str]) -> Set[int]:
    excluded: Set[int] = set()
    total = len(lines)
    i = 0
    while i < total:
        if DELIMITER_START.match(lines[i]):
            has_mid = False
            end_idx = -1
            for j in range(i + 1, total):
                if DELIMITER_START.match(lines[j]):
                    break
                if DELIMITER_MID.match(lines[j]):
                    has_mid = True
                    continue
                if DELIMITER_END.match(lines[j]):
                    if has_mid:
                        end_idx = j
                    break
            if end_idx != -1:
                excluded.update(range(i, end_idx + 1))
                i = end_idx + 1
                continue
        i += 1
    return excluded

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

def _wrap_proposed_implementation(resp: str) -> str:
    # 応答内の同名閉じタグによる境界破壊を防ぐため衝突時は動的タグ名へ切り替える
    tag = "proposed_implementation"
    if re.search(rf"</?{tag}\b", resp, re.IGNORECASE):
        idx = 1
        while re.search(rf"</?{tag}_{idx}\b", resp, re.IGNORECASE):
            idx += 1
        tag = f"{tag}_{idx}"
    return f"<{tag}>\n{resp}\n</{tag}>"

def _format_check_error_section(check_err: str) -> str:
    return (
        "=== 事前検証結果 (aiskel a --check エラー) ===\n"
        "上記の提案実装に対して `aiskel a --check` を事前実行したところ、以下のエラーが検出されました。\n"
        "通常のレビュー観点とあわせてこの適用・構文エラーの原因も必ず解消し、"
        "未適用の現行コードベースへ単体でそのまま `aiskel a` 適用できる完全版パッチを提示してください。\n\n"
        f"{check_err}"
    )

def format_handoff_prompt_text(
    response_text: str,
    summary_text: str,
    review_prompt: Optional[str] = None,
    check_error: Optional[str] = None,
) -> str:
    """コピーしたAI応答・要約バンドル・任意のレビュー指示・事前checkエラーを新規タブ貼り付け用テキストへ統合する。"""
    resp = (response_text or "").strip()
    summary = (summary_text or "").strip()
    check_err = (check_error or "").strip()
    if not resp and not summary and not check_err:
        return ""
    prompt = (review_prompt or "").strip()
    if not prompt:
        parts = [part for part in (resp, _format_check_error_section(check_err) if check_err else "", summary) if part]
        return "\n\n".join(parts)
    sections = [prompt]
    if resp:
        sections.append(_wrap_proposed_implementation(resp))
    if check_err:
        sections.append(_format_check_error_section(check_err))
    if summary:
        sections.append(summary)
    return "\n\n".join(sections)

_DISCOVERY_DIRS_TAG_RE = re.compile(r"<dirs>\s*([\s\S]*?)\s*</dirs>", re.IGNORECASE)
_DISCOVERY_TASK_TAG_RE = re.compile(r"<task>\s*([\s\S]*?)\s*</task>", re.IGNORECASE)
_DISCOVERY_INDEX_BLOCK_RE = re.compile(r"<ai_directory_index>[\s\S]*?</ai_directory_index>", re.IGNORECASE)
_DISCOVERY_MD_INDEX_RE = re.compile(
    r"(?:^|\n)# Directory Index\n(?:## Policy\n[\s\S]*?(?=## Project Root Files))?(?:## Project Root Files\n[^\n]*\n)?(?:## Directories\n(?:- [^\n]*(?:\n|$))*)?",
    re.IGNORECASE,
)
_DISCOVERY_DUMMY_PATHS = frozenset({"...", "…", "path/to/dir1", "path/to/dir2", "path/to/dir", "path/to/file.py"})

def _parse_discovery_dirs_body(raw_body: str) -> List[str]:
    items: List[str] = []
    for line in raw_body.splitlines():
        for part in line.split(","):
            cleaned = part.strip().strip("`'\"").lstrip("-•* ").strip()
            if not cleaned or cleaned.lower() in _DISCOVERY_DUMMY_PATHS:
                continue
            if cleaned.startswith("<") and cleaned.endswith(">"):
                continue
            if cleaned not in items:
                items.append(cleaned)
    return items

def _collect_discovery_tasks_from_events(events: List[Tuple[int, int, str, str]]) -> List[DiscoveryTask]:
    ordered = sorted(events, key=lambda item: (item[0], item[1]))
    tasks: List[DiscoveryTask] = []
    pending_task: Optional[str] = None
    for _, _, kind, body in ordered:
        if kind == "task":
            pending_task = body
            continue
        dirs = _parse_discovery_dirs_body(body)
        if not dirs:
            continue
        tasks.append(DiscoveryTask(task_text=pending_task or "", dirs=tuple(dirs)))
        pending_task = None
    return tasks

def extract_discovery_tasks(text: str) -> List[DiscoveryTask]:
    """1度目探索応答から(<task>, <dirs>)のペア一覧を実行順で抽出する。"""
    if not text or not text.strip() or has_applicable_patch_in_text(text) or has_handoff_stop_signal_in_text(text):
        return []
    cleaned = strip_task_handoff_xml(text)
    if not cleaned or not cleaned.strip():
        return []

    task_matches = list(_DISCOVERY_TASK_TAG_RE.finditer(cleaned))
    task_spans = [(m.start(), m.end()) for m in task_matches]
    task_events: List[Tuple[int, int, str, str]] = [
        (match.start(), 0, "task", match.group(1).strip())
        for match in task_matches
    ]
    outer_dir_events: List[Tuple[int, int, str, str]] = []
    inner_dir_events: List[Tuple[int, int, str, str]] = []
    for match in _DISCOVERY_DIRS_TAG_RE.finditer(cleaned):
        item = (match.start(), 1, "dirs", match.group(1))
        if any(t_start <= match.start() < t_end for t_start, t_end in task_spans):
            inner_dir_events.append(item)
        else:
            outer_dir_events.append(item)

    if outer_dir_events:
        tasks = _collect_discovery_tasks_from_events(task_events + outer_dir_events)
        if tasks:
            return tasks
    # <task>外に有効な<dirs>が無い場合のみ、<task>内に誤配置された非ダミー<dirs>を救済抽出する
    if inner_dir_events:
        return _collect_discovery_tasks_from_events(task_events + inner_dir_events)
    return []

def has_valid_discovery_dirs_in_text(text: str) -> bool:
    """応答テキスト内に有効な<dirs>...</dirs>指定が含まれるか判定する。"""
    return bool(extract_discovery_tasks(text))

def extract_discovery_directives(text: str) -> Optional[Tuple[str, List[str]]]:
    """1度目探索応答から整理済みタスク(<task>)と対象ディレクトリ/ファイル群(<dirs>)を抽出する。"""
    tasks = extract_discovery_tasks(text)
    if not tasks:
        return None
    last = tasks[-1]
    return last.task_text, list(last.dirs)

def extract_original_user_request(user_prompt_text: str, discovery_prompt: str = "") -> str:
    """1度目タブのユーザー発言全体からプロンプトとインデックス部を除いた元のユーザー要求原文を抽出する。"""
    raw = (user_prompt_text or "").replace("\r\n", "\n").strip()
    if not raw:
        return ""
    # なぜ必要か: インデックス先行削除で制約セクションと後続ユーザー要望が直結し誤消去されるのを防ぐため
    index_marker = "__AISKEL_INDEX_BOUNDARY__"
    while index_marker in raw:
        index_marker += "_"
    marker_line = f"=== {index_marker} ==="
    cleaned = _DISCOVERY_INDEX_BLOCK_RE.sub(f"\n{marker_line}\n", raw)
    cleaned = _DISCOVERY_MD_INDEX_RE.sub(f"\n{marker_line}\n", cleaned)
    prompt_trimmed = (discovery_prompt or "").replace("\r\n", "\n").strip()
    if prompt_trimmed and prompt_trimmed in cleaned:
        cleaned = cleaned.replace(prompt_trimmed, "")
    else:
        prompt_base = strip_injected_prompt_constraints(prompt_trimmed)
        if prompt_base and prompt_base in cleaned:
            cleaned = cleaned.replace(prompt_base, "")
    # ユーザー本文中のタグ言及で原文が欠落しないようRole見出し付きブロックを優先除去する
    role_prefix = r"\[AISKEL-DISCOVERY\]\s*Role:[ \t]*エキスパートソフトウェアエンジニア（調査・設計フェーズ）"
    next_cleaned = re.sub(
        role_prefix + r"[\s\S]*?=== 出力フォーマット[\s\S]*?path/to/dir2(?:\s*</dirs>)?\s*",
        "",
        cleaned,
    )
    if next_cleaned == cleaned:
        next_cleaned = re.sub(
            role_prefix + r"[\s\S]*?=== 出力フォーマット[\s\S]*?(?:</dirs>|path/to/file\.py)\s*",
            "",
            cleaned,
        )
    if next_cleaned == cleaned:
        next_cleaned = re.sub(
            r"\[AISKEL-DISCOVERY\][\s\S]*?=== 出力フォーマット[\s\S]*?path/to/dir2(?:\s*</dirs>)?\s*",
            "",
            cleaned,
        )
    if next_cleaned == cleaned:
        next_cleaned = re.sub(
            r"\[AISKEL-DISCOVERY\][\s\S]*?=== 出力フォーマット[\s\S]*?(?:</dirs>|path/to/file\.py)\s*",
            "",
            cleaned,
        )
    cleaned = strip_injected_prompt_constraints(next_cleaned)
    cleaned = cleaned.replace(marker_line, "")
    cleaned = re.sub(r"\n{3,}", "\n\n", cleaned).strip()
    return cleaned

def format_discovery_handoff_text(
    second_stage_prompt: str,
    scoped_bundle_text: str,
    *,
    original_request: str = "",
    organized_task: str = "",
    missing_specs: Optional[Sequence[str]] = None,
    task_index: int = 1,
    total_tasks: int = 1,
    task_plan_lines: Optional[Sequence[str]] = None,
    prev_task_handoff: str = "",
) -> str:
    """2度目タブ用のプロンプト・元の要望・整理済みタスク・スコープ限定バンドルを統合する。"""
    sections: List[str] = []
    if second_stage_prompt.strip():
        sections.append(second_stage_prompt.strip())
    if original_request.strip():
        sections.append(f"=== ユーザーリクエスト（原文） ===\n{original_request.strip()}")
    if total_tasks > 1:
        plan_lines = [
            f"=== 分割タスク実行指示 ({task_index}/{total_tasks}) ===",
            f"現在は分割された全 {total_tasks} 件のタスクを1件ずつ順番に解決する逐次実行フローです。",
            f"このタブでは **タスク {task_index}/{total_tasks} のみ** を解決してください（`aiskel a` 成功後に後続タスクを別タブで順次実行します）。",
            "他タスクの範囲には手を付けず、他タスク用ファイルの `aiskel c` 要求やパッチ出力も行わないでください。",
            "コード詳細が不足している場合は、まず本タスク対象に限定した 1 行の `aiskel c` コードブロックを出力して取得し、取得後の同一タブ内で続けて実装パッチを出力してください。",
            "実装・修正を行う場合は、調査結果や方針解説のみで応答を終えず、必ず `aiskel a` 準拠の完全なパッチコードブロック（`ファイルパス: ...`・`<<<< ==== >>>>` / `移動:` / `削除:`・`<commit>...</commit>`）を出力してください。",
            f"精査の結果、本タスクでファイル変更が一切不要と確定した場合に限り、ダミーや不完全なコードブロックは出力せず、変更不要である根拠と確認済み箇所を簡潔に報告した上で、空行を挟んで応答の最末尾（コードブロック外の単独行）に `{NO_OUTPUT_STOP_SIGNAL}`（または `{PATCH_HANDOFF_STOP_SIGNAL}`）を出力してください。",
        ]
        if task_plan_lines:
            plan_lines.append("")
            plan_lines.append("[全体タスク計画]")
            plan_lines.extend(task_plan_lines)
        sections.append("\n".join(plan_lines))
    if organized_task.strip():
        task_header = (
            f"=== 整理済みタスク・確認方針 ({task_index}/{total_tasks}) ==="
            if total_tasks > 1
            else "=== 整理済みタスク・確認方針 ==="
        )
        sections.append(f"{task_header}\n{organized_task.strip()}")
    if prev_task_handoff.strip():
        sections.append(f"=== 前タスクからの引き継ぎ情報 ===\n{prev_task_handoff.strip()}")
    if missing_specs:
        sections.append(
            "=== 注意（対象外パス） ===\n"
            "以下の1度目指定パスはプロジェクト内に存在しないためスコープから除外されました: "
            + ", ".join(missing_specs)
        )
    if scoped_bundle_text.strip():
        sections.append(scoped_bundle_text.strip())
    return "\n\n".join(sections)

def format_summary_prompt_text(prompt_text: str, summary_text: str) -> str:
    """プロンプト指示とプロジェクト要約バンドルをチャット欄挿入用テキストへ統合する。"""
    prompt = (prompt_text or "").strip()
    summary = (summary_text or "").strip()
    if prompt and summary:
        return f"{prompt}\n\n{summary}"
    return prompt or summary

def _find_existing_bundle_file(project_root: Path, output_dir: Path) -> Optional[Path]:
    configured = load_bundle_filename_from_meta(project_root, output_dir)
    if configured:
        candidate = output_dir / configured
        if candidate.is_file():
            return candidate
        if configured != _DEFAULT_BUNDLE_FILENAMES[0]:
            return None
    for name in _DEFAULT_BUNDLE_FILENAMES:
        candidate = output_dir / name
        if candidate.is_file():
            return candidate
    return None

def load_project_summary_text(project_root: Path) -> str:
    """対象プロジェクトを差分同期し、最新の要約バンドル文字列を取得する。"""
    # 循環インポート回避のためcli_syncを遅延参照し、.gitignore更新・config初期化・最新バンドル生成を統一実行
    from ...cli_sync import resolve_output_dir, run_sync

    resolved_root = project_root.resolve()
    output_dir = resolve_output_dir(resolved_root, None)
    configured_name = load_bundle_filename_from_meta(resolved_root, output_dir)
    config = SkeletonConfig(
        create_bundle=True,
        bundle_format="txt",
        bundle_filename=configured_name,
    )
    _, _, _, bundle_path = run_sync(
        resolved_root,
        output_dir,
        config,
        force=False,
        quiet=True,
        check_bloat=False,
    )
    if bundle_path is None or not bundle_path.is_file():
        bundle_path = _find_existing_bundle_file(resolved_root, output_dir)
    if bundle_path is None or not bundle_path.is_file():
        _, _, _, bundle_path = run_sync(
            resolved_root,
            output_dir,
            config,
            force=True,
            quiet=True,
            check_bloat=False,
        )

    if bundle_path is None or not bundle_path.is_file():
        raise FileNotFoundError("要約バンドルファイルが見つかりません")

    content = bundle_path.read_text(encoding="utf-8")
    if not content.strip():
        raise ValueError("要約バンドルファイルが空です")
    return content
