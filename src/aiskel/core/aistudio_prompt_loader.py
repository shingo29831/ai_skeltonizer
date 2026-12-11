"""Module: @role: 組込・プロジェクト別プロンプト定義ファイルの読込、セクション解析、およびテンプレート置換を担当する。"""
import importlib.resources as importlib_resources
import re
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple

from .aistudio_prompt_rules import (
    NO_OUTPUT_STOP_SIGNAL,
    PATCH_HANDOFF_STOP_SIGNAL,
    PROJECT_CONSTRAINTS_SECTION_TITLE,
    REORGANIZE_POLICY_CONSTRAINTS_HEADER,
    SPLIT_TARGETS_CONSTRAINTS_HEADER,
    WRITE_POLICY_CONSTRAINTS_HEADER,
)
from .bloat_detector import BLOAT_FLAG_MARK

_PROMPT_FILE_NAME = "prompts.txt"
_PROJECT_CONSTRAINTS_PLACEHOLDER = "{{PROJECT_CONSTRAINTS}}"
_WRITE_POLICY_CONSTRAINTS_PLACEHOLDER = "{{WRITE_POLICY_CONSTRAINTS}}"
_SPLIT_TARGETS_CONSTRAINTS_PLACEHOLDER = "{{SPLIT_TARGETS_CONSTRAINTS}}"
_REORGANIZE_POLICY_CONSTRAINTS_PLACEHOLDER = "{{REORGANIZE_POLICY_CONSTRAINTS}}"

_INJECTED_CONSTRAINTS_SECTION_RE = re.compile(
    rf"^{re.escape(PROJECT_CONSTRAINTS_SECTION_TITLE)}[ \t]*(?:\n[\s\S]*?)?(?=\n=== |\Z)",
    re.MULTILINE,
)

_REQUIRED_BUILTIN_KEYS: Tuple[str, ...] = (
    "default",
    "patch_review",
    "review_context_rules",
    "review_patch_format_rules",
    "task_base_rules",
    "discovery",
    "file_split",
    "dir_organize",
    "config_infer",
    "slide",
)

_UNIFIED_PROMPT_FILENAMES: Tuple[str, ...] = (
    "PROMPTS.txt",
    "PROMPTS.md",
    "ai_meta/PROMPTS.txt",
    "ai_meta/PROMPTS.md",
    ".ai_meta/PROMPTS.txt",
    ".ai_meta/PROMPTS.md",
)

_DEFAULT_PROMPT_FILENAMES: Tuple[str, ...] = (
    "PROMPT.txt",
    "ai_meta/PROMPT.txt",
    ".ai_meta/PROMPT.txt",
    "ai_meta/prompts/default.txt",
    ".ai_meta/prompts/default.txt",
)

_REVIEW_PROMPT_FILENAMES: Tuple[str, ...] = (
    "REVIEW_PROMPT.txt",
    "ai_meta/REVIEW_PROMPT.txt",
    ".ai_meta/REVIEW_PROMPT.txt",
    "ai_meta/prompts/patch_review.txt",
    ".ai_meta/prompts/patch_review.txt",
)

_DISCOVERY_PROMPT_FILENAMES: Tuple[str, ...] = (
    "DISCOVERY_PROMPT.txt",
    "ai_meta/DISCOVERY_PROMPT.txt",
    ".ai_meta/DISCOVERY_PROMPT.txt",
    "ai_meta/prompts/discovery.txt",
    ".ai_meta/prompts/discovery.txt",
)

_SLIDE_PROMPT_FILENAMES: Tuple[str, ...] = (
    "SLIDE_PROMPT.txt",
    "ai_meta/SLIDE_PROMPT.txt",
    ".ai_meta/SLIDE_PROMPT.txt",
    "ai_meta/prompts/slide.txt",
    ".ai_meta/prompts/slide.txt",
)

_PROMPT_SECTION_HEADER_RE = re.compile(
    r"^[ \t]*===[ \t]*\[PROMPT:[ \t]*([a-zA-Z0-9_]+)[ \t]*\][^\n]*===[ \t]*$"
)

_TOKEN_UNESCAPE_MAP: Tuple[Tuple[str, str], ...] = (
    ("{{<<<<}}", "<" * 4),
    ("{{====}}", "=" * 4),
    ("{{>>>>}}", ">" * 4),
    ("{{FILE_HEADER}}", "ファイル" + "パス:"),
    ("{{DELETE_HEADER}}", "削" + "除:"),
    ("{{MOVE_HEADER}}", "移" + "動:"),
    ("{{COMMIT_OPEN}}", "<" + "commit>"),
    ("{{COMMIT_CLOSE}}", "</" + "commit>"),
    ("{{STOP_SIGNAL}}", PATCH_HANDOFF_STOP_SIGNAL),
    ("{{DONE_SIGNAL}}", NO_OUTPUT_STOP_SIGNAL),
    ("{{BLOAT_FLAG_MARK}}", BLOAT_FLAG_MARK),
)

def _decode_prompt_bytes(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "cp932"):
        try:
            return raw.decode(encoding).replace("\r\n", "\n").replace("\r", "\n").strip()
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n").strip()

def _read_first_non_empty_file(candidates: Tuple[Path, ...]) -> Optional[str]:
    for path in candidates:
        if not path.is_file():
            continue
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        text = _decode_prompt_bytes(raw)
        if text:
            return text
    return None

def _unescape_prompt_tokens(text: str) -> str:
    resolved = text
    for token, literal in _TOKEN_UNESCAPE_MAP:
        if token in resolved:
            resolved = resolved.replace(token, literal)
    return resolved

def _render_template(template: str, replacements: Dict[str, str]) -> str:
    if not replacements:
        return template
    # 置換後の値に含まれる別プレースホルダへの再代入を防ぐため1パスで置換する
    pattern = re.compile("|".join(re.escape(key) for key in replacements))
    return pattern.sub(lambda match: replacements[match.group(0)], template)

def build_prompt_constraints_section(
    write_policy_text: str = "",
    split_targets_text: str = "",
    reorganize_policy_text: str = "",
    *,
    include_header: bool = True,
) -> str:
    """書き込みパスポリシー・分割対象・階層整理ポリシー制約をプロンプト挿入用ブロックへ整形する。"""
    sections = [
        s.strip()
        for s in (write_policy_text, split_targets_text, reorganize_policy_text)
        if s and s.strip()
    ]
    if not sections:
        return ""
    body = "\n\n".join(sections)
    if not include_header:
        return body
    return f"{PROJECT_CONSTRAINTS_SECTION_TITLE}\n{body}"

def strip_injected_prompt_constraints(prompt_text: str) -> str:
    """プロンプトから自動挿入済みのプロジェクト固有制約セクションを除去する。"""
    if not prompt_text or PROJECT_CONSTRAINTS_SECTION_TITLE not in prompt_text:
        return prompt_text
    cleaned = _INJECTED_CONSTRAINTS_SECTION_RE.sub("", prompt_text)
    return re.sub(r"\n{3,}", "\n\n", cleaned).strip()

def apply_prompt_constraints(
    prompt_text: str,
    *,
    write_policy_text: str = "",
    split_targets_text: str = "",
    reorganize_policy_text: str = "",
) -> str:
    """プロンプト内の制約プレースホルダ展開、または重複を避けた末尾への制約ブロック挿入を行う。"""
    wp = (write_policy_text or "").strip()
    sp = (split_targets_text or "").strip()
    rp = (reorganize_policy_text or "").strip()

    result = prompt_text or ""
    has_combined_ph = _PROJECT_CONSTRAINTS_PLACEHOLDER in result
    has_wp_ph = _WRITE_POLICY_CONSTRAINTS_PLACEHOLDER in result
    has_sp_ph = _SPLIT_TARGETS_CONSTRAINTS_PLACEHOLDER in result
    has_rp_ph = _REORGANIZE_POLICY_CONSTRAINTS_PLACEHOLDER in result

    if has_combined_ph or has_wp_ph or has_sp_ph or has_rp_ph:
        replacements: Dict[str, str] = {}
        if has_combined_ph:
            # なぜ必要か: 統合プレースホルダと個別プレースホルダ併用時の重複展開を防ぐため
            wp_for_combined = "" if has_wp_ph else wp
            sp_for_combined = "" if has_sp_ph else sp
            rp_for_combined = "" if has_rp_ph else rp
            replacements[_PROJECT_CONSTRAINTS_PLACEHOLDER] = build_prompt_constraints_section(
                wp_for_combined,
                sp_for_combined,
                rp_for_combined,
            )
            wp_remaining = ""
            sp_remaining = ""
            rp_remaining = ""
        else:
            wp_remaining = wp
            sp_remaining = sp
            rp_remaining = rp
        if has_wp_ph:
            replacements[_WRITE_POLICY_CONSTRAINTS_PLACEHOLDER] = wp
            wp_remaining = ""
        if has_sp_ph:
            replacements[_SPLIT_TARGETS_CONSTRAINTS_PLACEHOLDER] = sp
            sp_remaining = ""
        if has_rp_ph:
            replacements[_REORGANIZE_POLICY_CONSTRAINTS_PLACEHOLDER] = rp
            rp_remaining = ""
        result = _render_template(result, replacements)
        result = re.sub(r"\n{3,}", "\n\n", result).strip()
        wp = wp_remaining
        sp = sp_remaining
        rp = rp_remaining

    # 既に同一制約セクションが含まれている場合は二重挿入を防止する
    if wp and WRITE_POLICY_CONSTRAINTS_HEADER in result:
        wp = ""
    if sp and SPLIT_TARGETS_CONSTRAINTS_HEADER in result:
        sp = ""
    if rp and REORGANIZE_POLICY_CONSTRAINTS_HEADER in result:
        rp = ""

    extra_block = build_prompt_constraints_section(wp, sp, rp)
    if not extra_block:
        return result

    base = result.rstrip()
    if not base:
        return extra_block
    return f"{base}\n\n{extra_block}"

def _parse_prompt_sections(raw_text: str, *, allow_duplicates: bool = True) -> Dict[str, str]:
    sections: Dict[str, str] = {}
    current_key: Optional[str] = None
    buffer: List[str] = []

    def _flush_section() -> None:
        if current_key is None:
            return
        body = _unescape_prompt_tokens("\n".join(buffer).strip())
        if not body:
            return
        # なぜ必要か: 組込定義で誤って同キーを重複させ別セクションを上書きするのを防ぐため
        if not allow_duplicates and current_key in sections:
            raise RuntimeError(f"組込プロンプト定義ファイルに重複セクションがあります: {current_key}")
        sections[current_key] = body

    for line in raw_text.splitlines():
        header_match = _PROMPT_SECTION_HEADER_RE.match(line)
        if header_match:
            _flush_section()
            current_key = header_match.group(1).strip().lower()
            buffer = []
            continue
        if current_key is not None:
            buffer.append(line)

    _flush_section()
    return sections

def _read_prompt_file_bytes(path: Path) -> Optional[str]:
    if not path.is_file():
        return None
    try:
        raw = path.read_bytes()
    except OSError:
        return None
    text = _decode_prompt_bytes(raw)
    return text if text else None

def _read_builtin_prompt_file_text() -> str:
    try:
        resource = importlib_resources.files("aiskel").joinpath(_PROMPT_FILE_NAME)
        raw = resource.read_bytes()
        text = _decode_prompt_bytes(raw)
        if text:
            return text
    except (ModuleNotFoundError, FileNotFoundError, OSError, TypeError, AttributeError):
        pass

    fallback_path = Path(__file__).resolve().parents[1] / _PROMPT_FILE_NAME
    fallback_text = _read_prompt_file_bytes(fallback_path)
    if fallback_text:
        return fallback_text
    raise FileNotFoundError(f"組込プロンプト定義ファイルが見つかりません: {_PROMPT_FILE_NAME}")

def _load_builtin_sections() -> Dict[str, str]:
    raw_text = _read_builtin_prompt_file_text()
    sections = _parse_prompt_sections(raw_text, allow_duplicates=False)
    missing = [key for key in _REQUIRED_BUILTIN_KEYS if not sections.get(key)]
    if missing:
        raise RuntimeError(f"組込プロンプト定義ファイルに必須セクションが不足しています: {', '.join(missing)}")
    return sections

def load_builtin_prompt_sections() -> Dict[str, str]:
    """組込プロンプト定義ファイル(prompts.txt)の全セクションを辞書で返す。"""
    return _load_builtin_sections()

def _load_project_sections(project_root: Optional[Path]) -> Dict[str, str]:
    if project_root is None:
        return {}
    resolved = project_root.resolve()
    merged: Dict[str, str] = {}
    for rel_path in _UNIFIED_PROMPT_FILENAMES + _DEFAULT_PROMPT_FILENAMES:
        raw_text = _read_prompt_file_bytes(resolved / rel_path)
        if not raw_text:
            continue
        sections = _parse_prompt_sections(raw_text)
        if sections:
            for key, val in sections.items():
                merged.setdefault(key, val)
    return merged

def _read_first_plain_or_section(
    project_root: Path,
    rel_paths: Tuple[str, ...],
    section_key: str,
) -> Optional[str]:
    resolved = project_root.resolve()
    for rel_path in rel_paths:
        raw_text = _read_prompt_file_bytes(resolved / rel_path)
        if not raw_text:
            continue
        sections = _parse_prompt_sections(raw_text)
        if sections:
            value = sections.get(section_key)
            if value:
                return value
            continue
        return _unescape_prompt_tokens(raw_text)
    return None

def get_meta_prompt_relative_paths() -> Tuple[str, ...]:
    """ai_meta/.ai_meta 配下に配置され得るプロンプト定義ファイルの相対パス一覧を返す。"""
    rel_paths: List[str] = []
    seen: Set[str] = set()
    for raw_path in (
        _UNIFIED_PROMPT_FILENAMES
        + _DEFAULT_PROMPT_FILENAMES
        + _REVIEW_PROMPT_FILENAMES
        + _DISCOVERY_PROMPT_FILENAMES
        + _SLIDE_PROMPT_FILENAMES
    ):
        rel: Optional[str] = None
        for prefix in ("ai_meta/", ".ai_meta/"):
            if raw_path.startswith(prefix):
                rel = raw_path[len(prefix):]
                break
        if rel and rel not in seen:
            seen.add(rel)
            rel_paths.append(rel)
    return tuple(rel_paths)
