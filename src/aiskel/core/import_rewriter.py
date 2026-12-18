"""Module: @role: ファイル移動・リネームに伴うPythonおよびJS/TSのインポート文自動書き換えエンジンを提供する。"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from typing import Dict, List, Mapping, Optional, Sequence, Set, Tuple

from aiskel.core.import_rewriter_js import (
    JS_TS_EXTENSIONS,
    JS_TS_INDEX_FILES,
    rewrite_js_ts_source,
)
from aiskel.core.import_rewriter_py import (
    build_py_module_index,
    rewrite_python_source,
)
from aiskel.core.scanner import (
    build_scanner_ignore_spec,
    get_target_files,
    is_file_excluded_by_scanner,
)

PYTHON_EXTENSIONS: Tuple[str, ...] = (".py",)
SUPPORTED_EXTENSIONS: Tuple[str, ...] = PYTHON_EXTENSIONS + JS_TS_EXTENSIONS

@dataclass
class RewriteFileChange:
    """単一ファイルに対するインポート書き換え結果。"""

    rel_path: str
    original_content: str
    updated_content: str
    rewrite_count: int

@dataclass
class ImportRewriteResult:
    """プロジェクト全体のインポート書き換え結果サマリー。"""

    changes: Dict[str, RewriteFileChange] = field(default_factory=dict)
    total_rewrites: int = 0
    updated_files: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)

    @property
    def has_changes(self) -> bool:
        return bool(self.changes)

def normalize_rel_path(path_str: str) -> str:
    """プロジェクトルート基準のPOSIX相対パスへ正規化する。"""
    normalized = path_str.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized.rstrip("/")

def build_move_map(project_root: Path, src_path: Path, dst_path: Path) -> Dict[str, str]:
    """単一ファイルまたはディレクトリの移動前後どちらの状態でもmove_mapを構築する。"""
    root = project_root.resolve()
    src_abs = src_path.resolve() if src_path.is_absolute() else (root / src_path).resolve()
    dst_abs = dst_path.resolve() if dst_path.is_absolute() else (root / dst_path).resolve()
    src_rel = normalize_rel_path(src_abs.relative_to(root).as_posix())
    dst_rel = normalize_rel_path(dst_abs.relative_to(root).as_posix())
    if not src_rel or not dst_rel or src_rel == "." or dst_rel == "." or src_rel == dst_rel:
        return {}

    ignore_spec = build_scanner_ignore_spec(root)
    # 移動前はsrc_abs、移動後はdst_absの実体から除外対象を除いた配下ファイルを列挙する
    if src_abs.is_dir():
        return {
            normalize_rel_path(p.relative_to(root).as_posix()): normalize_rel_path(
                (dst_abs / p.relative_to(src_abs)).relative_to(root).as_posix()
            )
            for p in sorted(src_abs.rglob("*"))
            if p.is_file() and not is_file_excluded_by_scanner(p, root, ignore_spec)
        }
    if dst_abs.is_dir():
        return {
            normalize_rel_path(
                (src_abs / p.relative_to(dst_abs)).relative_to(root).as_posix()
            ): normalize_rel_path(p.relative_to(root).as_posix())
            for p in sorted(dst_abs.rglob("*"))
            if p.is_file() and not is_file_excluded_by_scanner(p, root, ignore_spec)
        }
    return {src_rel: dst_rel}

def build_move_map_for_moves(
    project_root: Path,
    moves: Sequence[Tuple[Path, Path]],
) -> Dict[str, str]:
    """複数のファイル・ディレクトリ移動ペアから統合されたmove_mapを構築する。"""
    merged: Dict[str, str] = {}
    for src_path, dst_path in moves:
        merged.update(build_move_map(project_root, src_path, dst_path))
    return merged

def _normalize_posix_parts(path: PurePosixPath) -> str:
    resolved: List[str] = []
    for part in path.parts:
        if part in ("", "."):
            continue
        if part == "..":
            if not resolved:
                return ""
            resolved.pop()
        else:
            resolved.append(part)
    return "/".join(resolved)

def _apply_span_edits(source: str, edits: List[Tuple[int, int, str]]) -> Tuple[str, int]:
    if not edits:
        return source, 0
    sorted_edits = sorted(edits, key=lambda item: (item[0], item[1]), reverse=True)
    result = source
    last_start = len(source) + 1
    applied = 0
    for start, end, replacement in sorted_edits:
        if end > last_start or start < 0 or end < start:
            continue
        if result[start:end] == replacement:
            continue
        result = result[:start] + replacement + result[end:]
        last_start = start
        applied += 1
    return result, applied

def rewrite_imports_for_moves(
    project_root: Path,
    move_map: Mapping[str, str],
    virtual_files: Optional[Mapping[str, Optional[str]]] = None,
    target_files: Optional[Sequence[Path]] = None,
) -> ImportRewriteResult:
    """ファイル移動マップに基づき、プロジェクト内および移動先自身のインポート文を一括再計算する。"""
    root = project_root.resolve()
    normalized_moves: Dict[str, str] = {}
    for raw_old, raw_new in move_map.items():
        old_rel = normalize_rel_path(raw_old)
        new_rel = normalize_rel_path(raw_new)
        if old_rel and new_rel and old_rel != new_rel:
            normalized_moves[old_rel] = new_rel

    if not normalized_moves:
        return ImportRewriteResult()

    reverse_moves: Dict[str, str] = {new_p: old_p for old_p, new_p in normalized_moves.items()}
    v_files: Dict[str, Optional[str]] = {
        normalize_rel_path(k): v for k, v in (virtual_files or {}).items()
    }

    scanned = list(target_files) if target_files is not None else get_target_files(root)
    disk_files: Dict[str, Path] = {}
    for file_path in scanned:
        try:
            rel = normalize_rel_path(file_path.resolve().relative_to(root).as_posix())
        except ValueError:
            rel = normalize_rel_path(file_path.as_posix())
        disk_files[rel] = file_path

    # 移動前後のどのタイミングで呼ばれても解決できるよう、旧ファイル集合を復元する
    known_old_files: Set[str] = set(disk_files.keys())
    known_old_files.update(normalized_moves.keys())
    for v_rel, v_content in v_files.items():
        if v_content is not None and v_rel not in reverse_moves:
            known_old_files.add(v_rel)
    py_old_index = build_py_module_index(known_old_files)

    active_rel_paths: Set[str] = set(disk_files.keys())
    for old_rel in normalized_moves:
        if old_rel not in reverse_moves:
            active_rel_paths.discard(old_rel)
    for new_rel in normalized_moves.values():
        active_rel_paths.add(new_rel)
    for v_rel, v_content in v_files.items():
        if v_content is None:
            active_rel_paths.discard(v_rel)
        else:
            active_rel_paths.add(v_rel)

    changes: Dict[str, RewriteFileChange] = {}
    warnings: List[str] = []
    total_rewrites = 0

    for current_rel in sorted(active_rel_paths):
        suffix = PurePosixPath(current_rel).suffix.lower()
        if suffix not in SUPPORTED_EXTENSIONS:
            continue

        source_old_rel = reverse_moves.get(current_rel, current_rel)
        original_content: Optional[str] = None
        if current_rel in v_files and v_files[current_rel] is not None:
            original_content = v_files[current_rel]
        elif current_rel in disk_files:
            try:
                original_content = disk_files[current_rel].read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError) as exc:
                warnings.append(f"{current_rel}: 読み込み失敗のためスキップ ({exc})")
                continue
        elif source_old_rel in disk_files:
            try:
                original_content = disk_files[source_old_rel].read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError) as exc:
                warnings.append(f"{source_old_rel}: 読み込み失敗のためスキップ ({exc})")
                continue
        if original_content is None:
            continue

        if suffix in PYTHON_EXTENSIONS:
            updated, count = rewrite_python_source(
                original_content,
                current_rel,
                source_old_rel,
                known_old_files,
                py_old_index,
                normalized_moves,
                warnings,
                normalize_posix_parts=_normalize_posix_parts,
                apply_span_edits=_apply_span_edits,
            )
        else:
            updated, count = rewrite_js_ts_source(
                original_content,
                current_rel,
                source_old_rel,
                known_old_files,
                normalized_moves,
                normalize_posix_parts=_normalize_posix_parts,
                apply_span_edits=_apply_span_edits,
            )

        if count > 0 and updated != original_content:
            changes[current_rel] = RewriteFileChange(
                rel_path=current_rel,
                original_content=original_content,
                updated_content=updated,
                rewrite_count=count,
            )
            total_rewrites += count

    return ImportRewriteResult(
        changes=changes,
        total_rewrites=total_rewrites,
        updated_files=sorted(changes.keys()),
        warnings=warnings,
    )

def apply_rewrite_result(project_root: Path, result: ImportRewriteResult) -> List[str]:
    """ImportRewriteResultの書き換え内容をディスクへ反映し、更新した相対パス一覧を返す。"""
    root = project_root.resolve()
    written: List[str] = []
    for rel_path in result.updated_files:
        change = result.changes[rel_path]
        target_path = (root / rel_path).resolve()
        if not target_path.is_relative_to(root):
            raise ValueError(f"書き込み先がプロジェクトルート外を指しています: {rel_path}")
        target_path.parent.mkdir(parents=True, exist_ok=True)
        target_path.write_text(change.updated_content, encoding="utf-8")
        written.append(rel_path)
    return written
