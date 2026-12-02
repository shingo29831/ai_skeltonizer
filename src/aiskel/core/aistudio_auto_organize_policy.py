"""Module: @role: 自動階層整理モードにおけるパッチのファイル名変更・ディレクトリ移動制約検証を担当する。"""
from pathlib import Path
from typing import List, Optional, Tuple

from .patch.parser import parse_patch_chunks

def _format_rel_or_abs(path: Path, resolved_root: Path) -> str:
    try:
        return path.relative_to(resolved_root).as_posix()
    except ValueError:
        return str(path)

def validate_patch_against_rename_policy(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: bool,
) -> Optional[Tuple[str, str]]:
    """ファイル名変更不許可モード時に、パッチ内の移動・名前変更がbasenameを変えていないか検証する。"""
    if allow_rename:
        return None
    resolved_root = project_root.resolve()
    chunks, _, _ = parse_patch_chunks(patch_text, resolved_root)
    violations: List[str] = []
    for chunk in chunks:
        if not chunk.is_file_move or chunk.file_path is None or chunk.move_target_path is None:
            continue
        if chunk.file_path.name == chunk.move_target_path.name:
            continue
        src_disp = _format_rel_or_abs(chunk.file_path, resolved_root)
        dst_disp = _format_rel_or_abs(chunk.move_target_path, resolved_root)
        violations.append(f"- 行 {chunk.block_line_no}: {src_disp} -> {dst_disp}")

    if not violations:
        return None

    short_msg = f"ファイル名変更不許可モード違反: {len(violations)}件のリネームが含まれています"
    report = (
        "階層整理モードでは「ファイル名変更を許可」が無効（ディレクトリ移動のみ許可）です。\n"
        "以下の箇所でファイル名（basename）が変更されているため検証を拒否しました:\n"
        + "\n".join(violations)
        + "\n\n元のファイル名を一切変更せず、サブディレクトリへの移動のみを行う完全版パッチを再提示してください。"
    )
    return short_msg, report

def validate_patch_against_organize_options(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: bool,
    allow_move: bool = True,
) -> Optional[Tuple[str, str]]:
    """ファイル名変更・階層移動ポリシーに対してパッチ内の移動・リネーム操作を検証する。"""
    if not allow_move:
        resolved_root = project_root.resolve()
        chunks, _, _ = parse_patch_chunks(patch_text, resolved_root)
        move_violations: List[str] = []
        for chunk in chunks:
            if not chunk.is_file_move or chunk.file_path is None or chunk.move_target_path is None:
                continue
            if chunk.file_path.parent == chunk.move_target_path.parent:
                continue
            src_disp = _format_rel_or_abs(chunk.file_path, resolved_root)
            dst_disp = _format_rel_or_abs(chunk.move_target_path, resolved_root)
            move_violations.append(f"- 行 {chunk.block_line_no}: {src_disp} -> {dst_disp}")
        if move_violations:
            short_msg = f"ファイル階層変更不許可モード違反: {len(move_violations)}件のディレクトリ移動が含まれています"
            report = (
                "自動整理では「ファイル階層変更」が無効です。\n"
                "以下の箇所で別ディレクトリへの移動が行われているため検証を拒否しました:\n"
                + "\n".join(move_violations)
                + "\n\n既存ファイルのディレクトリ移動を行わない完全版パッチを再提示してください。"
            )
            return short_msg, report
    return validate_patch_against_rename_policy(patch_text, project_root, allow_rename=allow_rename)
