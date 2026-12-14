"""Module: @role: ファイルの行数・文字数計測、肥大化ノード検出、およびAI向け要約レポート整形を担当する。"""
import fnmatch
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, List, Optional, Set, Tuple

from .scanner import (
    get_target_files,
    is_file_excluded_by_scanner,
)
from .summary_cache import SummaryCacheStore

if TYPE_CHECKING:
    import pathspec

DEFAULT_BLOAT_MAX_LINES = 500
DEFAULT_BLOAT_MAX_CHARS = 25000
DEFAULT_TOP_FILES_COUNT = 5
BLOAT_FLAG_MARK = "[BLOAT]"


@dataclass
class BloatFileInfo:
    path: Path
    rel_path: str
    lines: int
    chars: int
    exceeds_lines: bool
    exceeds_chars: bool


def is_path_excluded(file_path: Path, project_root: Path, exclude_patterns: Set[str]) -> bool:
    """指定ファイルパスが設定または引数で指定された除外パターンに合致するか判定する"""
    if not exclude_patterns:
        return False
    resolved_root = project_root.resolve()
    candidate = file_path if file_path.is_absolute() else (resolved_root / file_path)
    try:
        rel = candidate.relative_to(project_root).as_posix()
    except ValueError:
        # なぜ必要か: 相対project_rootとresolve済みfile_pathの混在時も除外設定を正しく照合するため
        try:
            rel = candidate.resolve().relative_to(resolved_root).as_posix()
        except ValueError:
            rel = candidate.as_posix()

    rel_lower = rel.lower()
    for pat in exclude_patterns:
        p = pat.strip().replace("\\", "/").rstrip("/")
        if not p:
            continue
        p_lower = p.lower()
        if rel_lower == p_lower or rel_lower.startswith(p_lower + "/"):
            return True
        if fnmatch.fnmatch(rel_lower, p_lower) or fnmatch.fnmatch(file_path.name.lower(), p_lower):
            return True
    return False


def count_file_metrics(file_path: Path) -> Optional[tuple[int, int]]:
    """ファイルの行数および文字数を計測する。読込不可ファイルは安全にNoneを返す。"""
    try:
        content = file_path.read_text(encoding="utf-8")
    except UnicodeDecodeError:
        # なぜ必要か: UTF-8以外の既存コードも文字化けクラッシュせず計測するため
        try:
            content = file_path.read_text(encoding="latin-1")
        except Exception:
            return None
    except OSError:
        return None

    lines = len(content.splitlines())
    chars = len(content)
    return lines, chars

def is_bloated_metrics(
    lines: int,
    chars: int,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
) -> bool:
    """行数・文字数が肥大化閾値以上かを判定する。"""
    return lines >= max_lines or chars >= max_chars

def sort_bloated_files(
    bloated: List[BloatFileInfo],
    *,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    by_size: bool = False,
) -> List[BloatFileInfo]:
    """肥大化ファイル一覧を決定論的な優先順（降順・同率時は相対パス昇順）でソートして返す。"""
    if by_size:
        return sorted(bloated, key=lambda x: (-x.chars, -x.lines, x.rel_path.lower(), x.rel_path))
    safe_lines = max(max_lines, 1)
    safe_chars = max(max_chars, 1)
    return sorted(
        bloated,
        key=lambda x: (
            -(x.lines / safe_lines + x.chars / safe_chars),
            -x.chars,
            -x.lines,
            x.rel_path.lower(),
            x.rel_path,
        ),
    )

def is_file_bloated(
    file_path: Path,
    project_root: Path,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    exclude_paths: Optional[Set[str]] = None,
    *,
    lines: Optional[int] = None,
    chars: Optional[int] = None,
    respect_scanner_excludes: bool = True,
    scanner_ignore_spec: Optional["pathspec.PathSpec"] = None,
) -> bool:
    """指定ファイルが除外対象でなく、かつ肥大化基準以上かを判定する。"""
    if exclude_paths and is_path_excluded(file_path, project_root, exclude_paths):
        return False
    if respect_scanner_excludes and is_file_excluded_by_scanner(
        file_path, project_root, ignore_spec=scanner_ignore_spec
    ):
        return False
    if lines is None or chars is None:
        metrics = count_file_metrics(file_path)
        if metrics is None:
            return False
        lines, chars = metrics
    return is_bloated_metrics(lines, chars, max_lines=max_lines, max_chars=max_chars)

def scan_project_files(
    project_root: Path,
    target_files: Optional[List[Path]] = None,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    exclude_paths: Optional[Set[str]] = None,
    *,
    output_dir: Optional[Path] = None,
    exclude_split_analyzed: bool = False,
    chars_only: bool = False,
    sort_by_chars_desc: bool = False,
) -> Tuple[List[BloatFileInfo], List[BloatFileInfo]]:
    """プロジェクト内ファイルを走査し、(肥大化ファイル一覧, 全ファイル一覧) を返す"""
    if target_files is None:
        target_files = get_target_files(project_root)

    excludes = exclude_paths or set()
    cache_store = (
        SummaryCacheStore(project_root, output_dir=output_dir)
        if exclude_split_analyzed
        else None
    )
    cache_data = cache_store.load() if cache_store is not None else None
    bloated: List[BloatFileInfo] = []
    all_files: List[BloatFileInfo] = []

    for f in target_files:
        if is_path_excluded(f, project_root, excludes):
            continue
        if cache_store is not None and cache_store.is_split_analyzed(
            f, data=cache_data, verify_hash=True
        ):
            continue

        metrics = count_file_metrics(f)
        if metrics is None:
            continue

        lines, chars = metrics
        exceeds_lines = lines >= max_lines
        exceeds_chars = chars >= max_chars

        try:
            rel = f.relative_to(project_root).as_posix()
        except ValueError:
            rel = f.as_posix()

        info = BloatFileInfo(
            path=f,
            rel_path=rel,
            lines=lines,
            chars=chars,
            exceeds_lines=exceeds_lines,
            exceeds_chars=exceeds_chars,
        )
        all_files.append(info)

        is_target = exceeds_chars if chars_only else is_bloated_metrics(
            lines, chars, max_lines=max_lines, max_chars=max_chars
        )
        if is_target:
            bloated.append(info)

    # なぜ必要か: より重篤な肥大化ファイルから決定論的な順序で分割対処させるため
    bloated = sort_bloated_files(
        bloated,
        max_lines=max_lines,
        max_chars=max_chars,
        by_size=sort_by_chars_desc,
    )
    return bloated, all_files

def detect_bloated_files(
    project_root: Path,
    target_files: Optional[List[Path]] = None,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    exclude_paths: Optional[Set[str]] = None,
    *,
    output_dir: Optional[Path] = None,
    exclude_split_analyzed: bool = False,
    chars_only: bool = False,
    sort_by_chars_desc: bool = False,
) -> List[BloatFileInfo]:
    """設定値以上の行数または文字数を持つ肥大化ファイルを検出する"""
    bloated, _ = scan_project_files(
        project_root=project_root,
        target_files=target_files,
        max_lines=max_lines,
        max_chars=max_chars,
        exclude_paths=exclude_paths,
        output_dir=output_dir,
        exclude_split_analyzed=exclude_split_analyzed,
        chars_only=chars_only,
        sort_by_chars_desc=sort_by_chars_desc,
    )
    return bloated

def detect_unanalyzed_split_targets(
    project_root: Path,
    target_files: Optional[List[Path]] = None,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    exclude_paths: Optional[Set[str]] = None,
    *,
    output_dir: Optional[Path] = None,
    chars_only: bool = True,
) -> List[BloatFileInfo]:
    """分割分析済みフラグが無く文字数制限を超えているファイルを文字数降順で返す。"""
    return detect_bloated_files(
        project_root=project_root,
        target_files=target_files,
        max_lines=max_lines,
        max_chars=max_chars,
        exclude_paths=exclude_paths,
        output_dir=output_dir,
        exclude_split_analyzed=True,
        chars_only=chars_only,
        sort_by_chars_desc=True,
    )


def get_largest_files(
    project_root: Path,
    target_files: Optional[List[Path]] = None,
    limit: int = DEFAULT_TOP_FILES_COUNT,
    exclude_paths: Optional[Set[str]] = None,
) -> List[BloatFileInfo]:
    """ファイルサイズ（文字数順）が大きい上位ファイルを抽出する"""
    if limit <= 0:
        return []
    _, all_files = scan_project_files(
        project_root=project_root,
        target_files=target_files,
        exclude_paths=exclude_paths,
    )
    all_files.sort(key=lambda x: (x.chars, x.lines), reverse=True)
    return all_files[:limit]


def format_bloat_report(bloated_files: List[BloatFileInfo], max_lines: int, max_chars: int) -> str:
    """AI向けに最小トークンで分割指示を伝えるプロンプトテキストを生成する"""
    if not bloated_files:
        return ""

    lines = [
        "# Bloated Files Refactoring Request",
        f"Thresholds: lines >= {max_lines} | chars >= {max_chars:,}",
        "Instruction: Split the following bloated files into modular, single-responsibility files according to architectural conventions.\n",
    ]

    for item in bloated_files:
        reasons = []
        if item.exceeds_lines:
            reasons.append("lines")
        if item.exceeds_chars:
            reasons.append("chars")
        reason_str = "+".join(reasons)
        lines.append(f"- {item.rel_path}: {item.lines} lines, {item.chars:,} chars ({reason_str})")

    return "\n".join(lines)


def format_top_files_report(top_files: List[BloatFileInfo]) -> str:
    """肥大化ファイル未検出時に表示する上位ファイルレポートを生成する"""
    if not top_files:
        return ""
    lines = [f"📊 ファイルサイズ上位 ({len(top_files)}件):"]
    for i, item in enumerate(top_files, 1):
        lines.append(f"  {i}. {item.rel_path}: {item.lines} lines, {item.chars:,} chars")
    return "\n".join(lines)


def check_and_warn_bloated_files(
    project_root: Path,
    max_lines: int = DEFAULT_BLOAT_MAX_LINES,
    max_chars: int = DEFAULT_BLOAT_MAX_CHARS,
    exclude_paths: Optional[Set[str]] = None,
    show_ok: bool = True,
) -> List[BloatFileInfo]:
    """パッチ適用後等に肥大化ファイルを検査し、検出状況をコンソールに出力する(クリップボード更新なし)"""
    bloated = detect_bloated_files(
        project_root=project_root,
        max_lines=max_lines,
        max_chars=max_chars,
        exclude_paths=exclude_paths,
    )

    print("\n--- ファイル肥大化アナライザー ---")
    if bloated:
        print(f"⚠ 肥大化ファイルを検出しました ({len(bloated)}件, 基準: 行数 >= {max_lines} または 文字数 >= {max_chars:,}):")
        for item in bloated:
            reasons = []
            if item.exceeds_lines:
                reasons.append("lines")
            if item.exceeds_chars:
                reasons.append("chars")
            reason_str = "+".join(reasons)
            print(f"  - {item.rel_path}: {item.lines} lines, {item.chars:,} chars ({reason_str})")
        print("  (AIへの分割指示テキスト生成・コピーは 'aiskel bloat' を実行してください)")
    elif show_ok:
        print(f"✔ 肥大化ファイルは検出されませんでした (基準: 行数 < {max_lines}, 文字数 < {max_chars:,})")

    return bloated
