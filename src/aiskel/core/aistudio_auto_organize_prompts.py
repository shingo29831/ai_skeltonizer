"""Module: @role: 自動階層整理モード向けのプロンプト統合・オプション解決・直下ファイル一覧整形を担当する。"""
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from ..prompt_constraints import OrganizeOptions, resolve_organize_options
from .aistudio_bridge_types import DEFAULT_ALLOW_REORGANIZE
from .aistudio_handoff import format_summary_prompt_text
from .aistudio_prompts import (
    build_auto_organize_prompt,
    build_dir_organize_prompt,
    load_default_prompt,
)

def _format_target_dir_files_section(rel_dir: str, direct_files: List[Tuple[str, int, int]]) -> str:
    prefix = "" if rel_dir == "." else f"{rel_dir}/"
    lines = [f"=== 整理対象ディレクトリ直下のファイル一覧 ({rel_dir}: {len(direct_files)} ファイル) ==="]
    for name, line_count, char_count in direct_files:
        lines.append(f"- {prefix}{name} ({line_count} lines, {char_count:,} chars)")
    return "\n".join(lines)

def _resolve_target_info_organize_options(
    target_info: Dict[str, Any],
    *,
    organize_options: Optional[OrganizeOptions],
    allow_split: Optional[bool],
    allow_rename: Optional[bool],
    allow_move: Optional[bool],
    allow_reorganize: bool,
) -> Tuple[Optional[OrganizeOptions], Optional[bool], Optional[bool]]:
    raw_info_opts = target_info.get("organize_options")
    info_has_opts = (
        isinstance(raw_info_opts, dict)
        or isinstance(target_info.get("allow_split"), bool)
        or isinstance(target_info.get("allow_move"), bool)
    )
    if (
        organize_options is None
        and allow_split is None
        and allow_move is None
        and not info_has_opts
    ):
        return None, None, None

    base_opts = organize_options
    if base_opts is None and info_has_opts:
        info_dict = raw_info_opts if isinstance(raw_info_opts, dict) else {}
        base_split = (
            target_info["allow_split"]
            if isinstance(target_info.get("allow_split"), bool)
            else (
                info_dict["allow_split"]
                if isinstance(info_dict.get("allow_split"), bool)
                else False
            )
        )
        base_rename = (
            target_info["allow_rename"]
            if isinstance(target_info.get("allow_rename"), bool)
            else (
                info_dict["allow_rename"]
                if isinstance(info_dict.get("allow_rename"), bool)
                else allow_reorganize
            )
        )
        base_move = (
            target_info["allow_move"]
            if isinstance(target_info.get("allow_move"), bool)
            else (
                info_dict["allow_move"]
                if isinstance(info_dict.get("allow_move"), bool)
                else allow_reorganize
            )
        )
        base_opts = OrganizeOptions(
            allow_split=base_split,
            allow_rename=base_rename,
            allow_move=base_move,
        )

    resolved = resolve_organize_options(
        base_opts,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )
    return resolved, resolved.allow_split, resolved.allow_move

def build_organize_combined_text(
    project_root: Path,
    target_info: Dict[str, Any],
    summary_text: str,
    output_dir: Optional[Path] = None,
    *,
    allow_reorganize: Optional[bool] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
) -> str:
    """対象ディレクトリ1件の階層整理指示プロンプト・最新要約バンドル・直下ファイル一覧を統合する。"""
    for name, val in (
        ("allow_reorganize", allow_reorganize),
        ("allow_split", allow_split),
        ("allow_rename", allow_rename),
        ("allow_move", allow_move),
    ):
        if val is not None and not isinstance(val, bool):
            raise ValueError(f"{name} を真偽値で指定してください")
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")

    resolved_allow_reorganize = (
        allow_reorganize
        if allow_reorganize is not None
        else (
            target_info["allow_reorganize"]
            if isinstance(target_info.get("allow_reorganize"), bool)
            else DEFAULT_ALLOW_REORGANIZE
        )
    )
    rel_dir = str(target_info["rel_dir"])
    raw_info_opts = target_info.get("organize_options")
    info_dict = raw_info_opts if isinstance(raw_info_opts, dict) else {}
    # なぜ必要か: target_info.organize_options内のallow_renameがallow_reorganizeで上書きされるのを防ぐため
    explicit_allow_rename = (
        allow_rename
        if allow_rename is not None
        else (
            organize_options.allow_rename
            if organize_options is not None
            else (
                target_info["allow_rename"]
                if isinstance(target_info.get("allow_rename"), bool)
                else (
                    info_dict["allow_rename"]
                    if isinstance(info_dict.get("allow_rename"), bool)
                    else None
                )
            )
        )
    )
    resolved_opts, resolved_split, resolved_move = _resolve_target_info_organize_options(
        target_info,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=explicit_allow_rename,
        allow_move=allow_move,
        allow_reorganize=resolved_allow_reorganize,
    )
    resolved_allow_rename = (
        resolved_opts.allow_rename
        if resolved_opts is not None
        else (
            explicit_allow_rename
            if explicit_allow_rename is not None
            else resolved_allow_reorganize
        )
    )
    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=False,
    )
    organize_prompt = build_dir_organize_prompt(
        default_prompt=default_prompt,
        target_rel_dir=rel_dir,
        file_count=int(target_info["file_count"]),
        max_files=int(target_info["max_files"]),
        allow_rename=resolved_allow_rename,
        allow_reorganize=resolved_allow_reorganize,
        allow_split=resolved_split,
        allow_move=resolved_move,
        organize_options=resolved_opts,
        dir_index=int(target_info["dir_index"]),
        total_dirs=int(target_info["total_dirs"]),
        total_target_files=int(target_info["total_target_files"]),
        batch_index=int(target_info.get("batch_index") or 1),
        project_root=project_root,
        output_dir=output_dir,
    )
    prompt_and_summary = format_summary_prompt_text(organize_prompt, summary_text)
    files_section = _format_target_dir_files_section(rel_dir, list(target_info.get("direct_files") or []))
    if prompt_and_summary and files_section:
        return f"{prompt_and_summary}\n\n{files_section}"
    return prompt_and_summary or files_section

def build_auto_organize_combined_text(
    project_root: Path,
    summary_text: str,
    output_dir: Optional[Path] = None,
    *,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
) -> str:
    """自動整理オプション（コード分割・ファイル名変更・ファイル階層変更）付きプロンプトと最新要約バンドルを統合する。"""
    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=False,
    )
    organize_prompt = build_auto_organize_prompt(
        default_prompt,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
        project_root=project_root,
        output_dir=output_dir,
    )
    return format_summary_prompt_text(organize_prompt, summary_text)
