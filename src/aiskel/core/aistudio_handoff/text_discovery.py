"""Module: @role: 1度目探索応答からのタスク・対象パス抽出および元のユーザー要求原文抽出を担当する。"""
import re
from typing import List, Optional, Tuple

from ..aistudio_prompt_loader import strip_injected_prompt_constraints
from .text_detection import (
    has_applicable_patch_in_text,
    has_handoff_stop_signal_in_text,
    strip_task_handoff_xml,
)
from .types import DiscoveryTask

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
