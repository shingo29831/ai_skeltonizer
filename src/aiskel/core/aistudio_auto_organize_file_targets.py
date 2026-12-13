"""Module: @role: 自動整理モード向けの単一ファイル候補一覧取得・順次キュー管理・リクエスト検証を担当する。"""
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from ..config import load_organize_config_from_meta
from ..prompt_constraints import (
    extract_organize_options_from_mapping,
    load_split_target_info_from_meta,
)
from .aistudio_auto_split import _parse_positive_int
from .aistudio_bridge_types import (
    DEFAULT_ALLOW_REORGANIZE,
    EMPTY_ORGANIZE_SELECTION_MESSAGE,
    SELECTED_FILES_PAYLOAD_KEYS,
    extract_target_selection_filter,
    normalize_target_rel_path,
)
from .bloat_detector import (
    count_file_metrics,
    is_path_excluded,
)
from .scanner import get_target_files
from .summary_cache import SummaryCacheStore

_META_DIR_NAMES = {"ai_meta", ".ai_meta"}

# コード分割・整理対象外となる設定・ロック・ドキュメント・鍵ファイルの拡張子群
_NON_ORGANIZABLE_EXTENSIONS: Set[str] = {
    ".json",
    ".jsonc",
    ".json5",
    ".toml",
    ".yaml",
    ".yml",
    ".ini",
    ".cfg",
    ".conf",
    ".config",
    ".properties",
    ".env",
    ".xml",
    ".plist",
    ".lock",
    ".sum",
    ".resolved",
    ".md",
    ".markdown",
    ".mdx",
    ".rst",
    ".txt",
    ".adoc",
    ".org",
    ".rtf",
    ".csv",
    ".tsv",
    ".log",
    ".diff",
    ".patch",
    ".map",
    ".pem",
    ".key",
    ".pub",
    ".crt",
    ".cer",
    ".p12",
}

# 拡張子を持たない、または特殊な名前の設定・ビルド・ドキュメントファイル名（小文字）
_NON_ORGANIZABLE_FILENAMES: Set[str] = {
    "license",
    "licence",
    "copying",
    "notice",
    "authors",
    "contributors",
    "changelog",
    "changes",
    "history",
    "readme",
    "todo",
    "codeowners",
    "security",
    "contributing",
    "makefile",
    "gnumakefile",
    "dockerfile",
    "containerfile",
    "vagrantfile",
    "procfile",
    "gemfile",
    "rakefile",
    "brewfile",
    "justfile",
    "taskfile",
    "manifest.in",
    "pipfile",
    "go.mod",
    "go.sum",
    "cmakelists.txt",
}

_NON_ORGANIZABLE_FILENAME_PREFIXES: Tuple[str, ...] = (
    "dockerfile.",
    "containerfile.",
)

_NON_ORGANIZABLE_DEPENDENCY_PREFIXES: Tuple[str, ...] = (
    "requirements",
    "constraints",
)

@dataclass
class OrganizeFileInfo:
    """自動整理の選択候補となる単一ファイル情報を保持する。"""

    path: Path
    rel_path: str
    lines: int
    chars: int
    exceeds_lines: bool = False
    exceeds_chars: bool = False
    split_analyzed: bool = False

@dataclass
class OrganizeFileQueue:
    """選択されたファイル群を1ファイルずつ順次処理するためのキュー状態を保持する。"""

    files: Tuple[str, ...]
    current_index: int = 0

    @property
    def total_files(self) -> int:
        return len(self.files)

    @property
    def is_finished(self) -> bool:
        return self.current_index >= len(self.files)

    @property
    def current_file(self) -> Optional[str]:
        if self.is_finished:
            return None
        return self.files[self.current_index]

    @property
    def remaining_files(self) -> Tuple[str, ...]:
        if self.is_finished:
            return ()
        return self.files[self.current_index :]

    def advance(self) -> Optional[str]:
        """現在のファイルを消費してインデックスを1進め、次の対象ファイルを返す。"""
        if not self.is_finished:
            self.current_index += 1
        return self.current_file

    def to_dict(self) -> Dict[str, object]:
        return {
            "files": list(self.files),
            "current_index": self.current_index,
            "total_files": self.total_files,
            "current_file": self.current_file,
            "remaining_files": list(self.remaining_files),
            "is_finished": self.is_finished,
        }

def _is_meta_or_packaging_path(rel_posix: str) -> bool:
    parts = [p for p in rel_posix.split("/") if p]
    if not parts:
        return False
    if parts[0] in _META_DIR_NAMES:
        return True
    return any(part.endswith(".egg-info") for part in parts)

def is_non_organizable_file(rel_posix: str) -> bool:
    """ドットファイル・設定ファイル・ロックファイル・ドキュメント等の整理不要ファイルか判定する。"""
    normalized = rel_posix.replace("\\", "/")
    # "./src/a.py" 等の "." セグメントをドットファイル誤判定させないため除去
    parts = [p for p in normalized.split("/") if p and p != "."]
    if not parts:
        return True
    if _is_meta_or_packaging_path("/".join(parts)):
        return True
    # ドットファイル（.gitignore等）およびドットディレクトリ配下（.github等）を除外
    if any(part.startswith(".") for part in parts):
        return True

    lower_name = parts[-1].lower()
    if lower_name in _NON_ORGANIZABLE_FILENAMES:
        return True
    if lower_name.startswith(_NON_ORGANIZABLE_FILENAME_PREFIXES):
        return True
    if lower_name.startswith(_NON_ORGANIZABLE_DEPENDENCY_PREFIXES) and lower_name.endswith(".in"):
        return True

    suffix = Path(lower_name).suffix
    return suffix in _NON_ORGANIZABLE_EXTENSIONS

def collect_organize_candidate_files(
    project_root: Path,
    output_dir: Optional[Path] = None,
    selected_files: Optional[Sequence[str]] = None,
    *,
    exclude_split_analyzed: bool = False,
    only_exceeds_chars: bool = False,
    sort_by_chars_desc: bool = False,
) -> List[OrganizeFileInfo]:
    """プロジェクト内の自動整理候補ファイル一覧を返す（条件指定時は未分析フィルタ・文字数降順を適用）。"""
    resolved_root = project_root.resolve()
    _, meta_excludes = load_organize_config_from_meta(resolved_root, output_dir)
    if selected_files is not None and len(selected_files) == 0:
        return []

    split_policy = load_split_target_info_from_meta(
        resolved_root,
        output_dir=output_dir,
        target_files=[],
        respect_write_policy=True,
    )
    # 通常の整理候補一覧の後方互換を保つため、分割フィルタ有効時のみ分割除外パスを合算
    combined_excludes = (
        set(meta_excludes) | set(split_policy.exclude_paths)
        if (exclude_split_analyzed or only_exceeds_chars)
        else set(meta_excludes)
    )
    cache_store = SummaryCacheStore(resolved_root, output_dir=output_dir)
    cache_data = cache_store.load()

    by_rel: Dict[str, OrganizeFileInfo] = {}
    for file_path in get_target_files(resolved_root):
        if is_path_excluded(file_path, resolved_root, combined_excludes):
            continue
        try:
            rel_posix = file_path.relative_to(resolved_root).as_posix()
        except ValueError:
            continue
        if is_non_organizable_file(rel_posix):
            continue
        split_analyzed = cache_store.is_split_analyzed(
            file_path, data=cache_data, verify_hash=True
        )
        if exclude_split_analyzed and split_analyzed:
            continue
        metrics = count_file_metrics(file_path)
        if metrics is None:
            continue
        lines, chars = metrics
        exceeds_lines = lines >= split_policy.max_lines
        exceeds_chars = chars >= split_policy.max_chars
        if only_exceeds_chars and not exceeds_chars:
            continue
        by_rel[rel_posix] = OrganizeFileInfo(
            path=file_path,
            rel_path=rel_posix,
            lines=lines,
            chars=chars,
            exceeds_lines=exceeds_lines,
            exceeds_chars=exceeds_chars,
            split_analyzed=split_analyzed,
        )

    if selected_files is None:
        items = list(by_rel.values())
        if sort_by_chars_desc:
            items.sort(key=lambda item: (-item.chars, -item.lines, item.rel_path.lower()))
        else:
            items.sort(key=lambda item: item.rel_path.lower())
        return items

    ordered: List[OrganizeFileInfo] = []
    seen: Set[str] = set()
    for raw in selected_files:
        norm, err = normalize_target_rel_path(raw, project_root=resolved_root, allow_dot=False)
        if err is not None or norm is None or norm in seen:
            continue
        info = by_rel.get(norm)
        if info is not None:
            seen.add(norm)
            ordered.append(info)
    if sort_by_chars_desc:
        ordered.sort(key=lambda item: (-item.chars, -item.lines, item.rel_path.lower()))
    return ordered

def collect_organize_split_targets(
    project_root: Path,
    output_dir: Optional[Path] = None,
    selected_files: Optional[Sequence[str]] = None,
    *,
    only_exceeds_chars: bool = True,
) -> Tuple[List[OrganizeFileInfo], int, int]:
    """自動整理のコード分割フェーズ向けに、未分析かつ文字数超過ファイルを文字数降順で返す。"""
    resolved_root = project_root.resolve()
    split_policy = load_split_target_info_from_meta(
        resolved_root,
        output_dir=output_dir,
        target_files=[],
        respect_write_policy=True,
    )
    targets = collect_organize_candidate_files(
        resolved_root,
        output_dir=output_dir,
        selected_files=selected_files,
        exclude_split_analyzed=True,
        only_exceeds_chars=only_exceeds_chars,
        sort_by_chars_desc=True,
    )
    return targets, split_policy.max_lines, split_policy.max_chars

def format_organize_candidate_files_payload(
    project_root: Path,
    files: List[OrganizeFileInfo],
    *,
    selected_files: Optional[Sequence[str]] = None,
) -> Dict[str, object]:
    """自動整理候補ファイル一覧をブリッジAPI応答用の辞書へ整形する。"""
    result: Dict[str, object] = {
        "ok": True,
        "project_root": str(project_root.resolve()),
        "total_files": len(files),
        "files": [
            {
                "rel_path": item.rel_path,
                "lines": item.lines,
                "chars": item.chars,
                "exceeds_lines": item.exceeds_lines,
                "exceeds_chars": item.exceeds_chars,
                "split_analyzed": item.split_analyzed,
            }
            for item in files
        ],
    }
    if selected_files is not None:
        matched = [item.rel_path for item in files]
        result["selected_files"] = matched
        result["target_files"] = matched
    return result

def build_organize_file_queue(
    project_root: Path,
    selected_files: Sequence[str],
    output_dir: Optional[Path] = None,
    *,
    start_index: int = 0,
    exclude_split_analyzed: bool = False,
    only_exceeds_chars: bool = False,
    sort_by_chars_desc: bool = False,
) -> OrganizeFileQueue:
    """選択されたファイル一覧から実在する対象のみを抽出した順次処理キューを生成する。"""
    candidates = collect_organize_candidate_files(
        project_root,
        output_dir=output_dir,
        selected_files=selected_files,
        exclude_split_analyzed=exclude_split_analyzed,
        only_exceeds_chars=only_exceeds_chars,
        sort_by_chars_desc=sort_by_chars_desc,
    )
    rel_paths = tuple(item.rel_path for item in candidates)
    clamped_index = max(0, min(len(rel_paths), int(start_index)))
    return OrganizeFileQueue(files=rel_paths, current_index=clamped_index)

def _normalize_option_aliases_payload(payload: Dict[str, object]) -> Dict[str, object]:
    # UI側からの code_split/rename_file/change_hierarchy キーを既存の allow_* 形式へ透過正規化
    alias_map = (
        ("code_split", "allow_split"),
        ("rename_file", "allow_rename"),
        ("change_hierarchy", "allow_move"),
    )
    normalized = dict(payload)
    raw_nested = normalized.get("organize_options")
    if isinstance(raw_nested, dict):
        nested_copy = dict(raw_nested)
        for src_key, dst_key in alias_map:
            if src_key in nested_copy and dst_key not in nested_copy:
                nested_copy[dst_key] = nested_copy[src_key]
        normalized["organize_options"] = nested_copy
    for src_key, dst_key in alias_map:
        if src_key in normalized and dst_key not in normalized:
            normalized[dst_key] = normalized[src_key]
    return normalized

def validate_organize_file_request(
    project_root: Path,
    payload: Dict[str, object],
    output_dir: Optional[Path] = None,
    *,
    default_allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """単一ファイル自動整理リクエストのオプションおよび対象ファイルパスを検証・正規化する。"""
    norm_payload = _normalize_option_aliases_payload(payload)
    organize_opts, org_err = extract_organize_options_from_mapping(
        norm_payload,
        default_allow_reorganize=default_allow_reorganize,
        flat_keys=("allow_split", "allow_rename", "allow_move"),
    )
    if org_err is not None:
        return None, org_err
    if organize_opts is None or not organize_opts.any_enabled:
        return None, "自動整理オプション（コード分割・ファイル名変更・階層変更）を1つ以上選択してください"

    resolved_root = project_root.resolve()
    file_selection, sel_err = extract_target_selection_filter(
        norm_payload,
        resolved_root,
        keys=SELECTED_FILES_PAYLOAD_KEYS,
        allow_dot=False,
    )
    if sel_err is not None:
        return None, sel_err
    if file_selection.is_empty_selection:
        return None, EMPTY_ORGANIZE_SELECTION_MESSAGE

    raw_target = norm_payload.get("target_file")
    if raw_target is None and file_selection.provided and file_selection.items:
        req_index = _parse_positive_int(norm_payload.get("file_index"), 1)
        zero_idx = max(0, min(len(file_selection.items) - 1, req_index - 1))
        raw_target = file_selection.items[zero_idx]
    if not isinstance(raw_target, str) or not raw_target.strip():
        return None, "target_file を文字列で指定してください"

    norm_rel, path_err = normalize_target_rel_path(raw_target, project_root=resolved_root, allow_dot=False)
    if path_err is not None or norm_rel is None:
        return None, path_err or "target_file の指定が不正です"

    target_path = (resolved_root / norm_rel).resolve()
    if not target_path.is_relative_to(resolved_root):
        return None, f"プロジェクト外のファイルは自動整理対象に指定できません: {norm_rel}"
    if not target_path.is_file():
        return None, f"自動整理対象ファイルが存在しません: {norm_rel}"

    _, meta_excludes = load_organize_config_from_meta(resolved_root, output_dir)
    if is_non_organizable_file(norm_rel) or is_path_excluded(target_path, resolved_root, meta_excludes):
        return None, f"除外対象ファイルは自動整理対象に指定できません: {norm_rel}"
    if file_selection.provided and norm_rel not in file_selection.to_set():
        return None, f"選択対象に含まれていないファイルです: {norm_rel}"

    metrics = count_file_metrics(target_path)
    lines, chars = metrics if metrics is not None else (0, 0)
    default_total = len(file_selection.items) if file_selection.provided else 1
    default_index = (
        file_selection.items.index(norm_rel) + 1
        if (file_selection.provided and norm_rel in file_selection.items)
        else 1
    )
    total_files = _parse_positive_int(norm_payload.get("total_files"), default_total)
    file_index = max(1, min(total_files, _parse_positive_int(norm_payload.get("file_index"), default_index)))
    remaining_files = (
        list(file_selection.items[file_index:])
        if file_selection.provided and file_index < len(file_selection.items)
        else []
    )
    return {
        "rel_path": norm_rel,
        "lines": lines,
        "chars": chars,
        "file_index": file_index,
        "total_files": total_files,
        "remaining_files": remaining_files,
        "allow_split": organize_opts.allow_split,
        "allow_rename": organize_opts.allow_rename,
        "allow_move": organize_opts.allow_move,
        "allow_reorganize": organize_opts.allows_reorganize,
        "organize_options": organize_opts.to_dict(),
    }, None
