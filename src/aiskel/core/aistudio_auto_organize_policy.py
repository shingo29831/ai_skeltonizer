"""Module: @role: 自動階層整理モードにおけるパッチのファイル名変更・ディレクトリ移動制約検証を担当する。"""
from pathlib import Path
from typing import List, Optional, Tuple

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize_prompts import resolve_phase_organize_options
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
    allow_move: bool = True,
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
    if allow_move:
        header_msg = "階層整理モードでは「ファイル名変更を許可」が無効（ディレクトリ移動のみ許可）です。\n"
        footer_msg = "\n\n元のファイル名を一切変更せず、サブディレクトリへの移動のみを行う完全版パッチを再提示してください。"
    else:
        header_msg = "自動整理では「ファイル名変更」および「ファイル階層変更」が無効です。\n"
        footer_msg = "\n\n既存ファイルのリネームやディレクトリ移動を行わない完全版パッチを再提示してください。"
    report = (
        header_msg
        + "以下の箇所でファイル名（basename）が変更されているため検証を拒否しました:\n"
        + "\n".join(violations)
        + footer_msg
    )
    return short_msg, report

def validate_patch_against_organize_options(
    patch_text: str,
    project_root: Path,
    *,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    allow_split: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    phase: Optional[str] = None,
) -> Optional[Tuple[str, str]]:
    """ファイル名変更・階層移動ポリシーに対してパッチ内の移動・リネーム操作を検証する。"""
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")
    if allow_split is not None and not isinstance(allow_split, bool):
        raise ValueError("allow_split を真偽値で指定してください")
    if allow_rename is not None and not isinstance(allow_rename, bool):
        raise ValueError("allow_rename を真偽値で指定してください")
    if allow_move is not None and not isinstance(allow_move, bool):
        raise ValueError("allow_move を真偽値で指定してください")

    if organize_options is not None:
        effective_options = (
            resolve_phase_organize_options(organize_options, phase)
            if phase is not None
            else organize_options
        )
        eff_split = allow_split if allow_split is not None else effective_options.allow_split
        eff_rename = allow_rename if allow_rename is not None else effective_options.allow_rename
        eff_move = allow_move if allow_move is not None else effective_options.allow_move
        if not (eff_split or eff_rename or eff_move):
            return (
                "自動整理オプション未選択エラー: 有効なオプションがありません",
                "自動整理オプション（コード分割・ファイル名変更・階層変更）がすべて無効のためパッチを適用できません。",
            )
    else:
        if allow_rename is None:
            raise ValueError("allow_rename または organize_options を指定してください")
        eff_rename = allow_rename
        eff_move = True if allow_move is None else allow_move

    if not eff_move:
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
    return validate_patch_against_rename_policy(
        patch_text,
        project_root,
        allow_rename=eff_rename,
        allow_move=eff_move,
    )
