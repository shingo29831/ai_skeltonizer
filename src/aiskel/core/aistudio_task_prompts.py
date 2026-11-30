"""Module: @role: 分割・階層整理・設定推論など専用タスク用プロンプト組み立てと制約解決を担当する。"""
from pathlib import Path
from typing import Optional, Tuple

from ..prompt_constraints import (
    format_reorganize_policy_prompt,
    format_split_targets_prompt,
    load_split_target_info_from_meta,
)
from ..write_path_policy import format_write_path_policy_prompt
from ..write_path_policy_loader import load_write_path_policy_from_meta
from .aistudio_prompt_loader import (
    _load_builtin_sections,
    _load_project_sections,
    _render_template,
    apply_prompt_constraints,
    strip_injected_prompt_constraints,
)

def _resolve_prompt_constraints_texts(
    project_root: Optional[Path],
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    include_write_policy: bool = True,
    include_split_targets: bool = True,
    include_reorganize_policy: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
) -> Tuple[str, str, str]:
    if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")
    if not include_constraints:
        return "", "", ""
    resolved_wp = write_policy_text
    resolved_sp = split_targets_text
    resolved_rp = reorganize_policy_text
    if include_reorganize_policy and resolved_rp is None and allow_reorganize is not None:
        resolved_rp = format_reorganize_policy_prompt(allow_reorganize)
    if project_root is not None and (
        (include_write_policy and resolved_wp is None)
        or (include_split_targets and resolved_sp is None)
    ):
        resolved_root = project_root.resolve()
        policy = load_write_path_policy_from_meta(resolved_root, output_dir)
        if include_write_policy and resolved_wp is None:
            resolved_wp = format_write_path_policy_prompt(policy)
        if include_split_targets and resolved_sp is None:
            split_info = load_split_target_info_from_meta(
                project_root=resolved_root,
                output_dir=output_dir,
                write_policy=policy,
                respect_write_policy=True,
            )
            resolved_sp = format_split_targets_prompt(
                split_info,
                include_rules_when_empty=True,
            )
    return (
        (resolved_wp or "") if include_write_policy else "",
        (resolved_sp or "") if include_split_targets else "",
        (resolved_rp or "") if include_reorganize_policy else "",
    )

def build_file_split_prompt(
    default_prompt: str,
    target_rel_path: str,
    lines: int,
    chars: int,
    max_lines: int,
    max_chars: int,
    file_index: int = 1,
    total_files: int = 1,
    project_root: Optional[Path] = None,
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
) -> str:
    """肥大化した単一ファイルを責務ごとに分割するための専用プロンプトを組み立てる。"""
    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    split_template = project_sections.get("file_split") or builtin_sections["file_split"]

    stripped = strip_injected_prompt_constraints(default_prompt or "").strip()
    base_rules = stripped if stripped else builtin_sections["default"]
    rendered = _render_template(
        split_template,
        {
            "{{TARGET_REL_PATH}}": target_rel_path,
            "{{LINES}}": str(lines),
            "{{CHARS}}": f"{chars:,}",
            "{{MAX_LINES}}": str(max_lines),
            "{{MAX_CHARS}}": f"{max_chars:,}",
            "{{FILE_INDEX}}": str(file_index),
            "{{TOTAL_FILES}}": str(total_files),
            "{{BASE_RULES}}": base_rules,
        },
    )
    wp_text, _, rp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=False,
        include_reorganize_policy=True,
        write_policy_text=write_policy_text,
        reorganize_policy_text=reorganize_policy_text,
        allow_reorganize=allow_reorganize,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text="",
        reorganize_policy_text=rp_text,
    )

def build_dir_organize_prompt(
    default_prompt: str,
    target_rel_dir: str,
    file_count: int,
    max_files: int,
    *,
    allow_rename: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
    dir_index: int = 1,
    total_dirs: int = 1,
    total_target_files: int = 1,
    batch_index: int = 1,
    project_root: Optional[Path] = None,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
) -> str:
    """過密な単一ディレクトリを責務別サブディレクトリへ階層整理するための専用プロンプトを組み立てる。"""
    if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")
    if allow_rename is not None and not isinstance(allow_rename, bool):
        raise ValueError("allow_rename を真偽値で指定してください")
    resolved_allow_rename = (
        allow_rename
        if allow_rename is not None
        else (allow_reorganize if allow_reorganize is not None else False)
    )
    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    organize_template = project_sections.get("dir_organize") or builtin_sections["dir_organize"]

    if resolved_allow_rename:
        rename_title = "許可（移動およびファイル名変更の両方を許可）"
        rename_rules = (
            "ファイル名変更（リネーム）は許可されている。責務別サブディレクトリへの移動（`移動: old -> new`）に加え、"
            "責務や命名規則に沿ったファイル名変更（`名前変更: old -> new` または移動と同時のリネーム）を必要に応じて行ってよい。\n"
            "- リネーム・移動を行う場合は、関連する全ての `import`・参照パス・再エクスポート・テスト・設定参照を漏れなく同一パッチ内で更新すること。"
        )
    else:
        rename_title = "不許可（ファイル名変更禁止・ディレクトリ移動のみ）"
        rename_rules = (
            "【厳守】ファイル名の変更（リネーム）は禁止する。各ファイルのファイル名（basename）は一切変更せず、"
            "責務別のサブディレクトリへの移動のみを行うこと（例: `移動: dir/foo.py -> dir/sub/foo.py`）。\n"
            "- ファイル名を変える移動（例: `foo.py -> bar.py`）や、削除+新規作成による実質的なリネームは禁止する。\n"
            "- 移動に伴う関連ファイルの `import`・参照パス・再エクスポートの更新は必ず同一パッチ内で行うこと。"
        )

    # 移動先サブディレクトリ自体が閾値超過しないよう1バッチ上限を制限
    group_max = max(1, min(8, max_files - 1)) if max_files > 1 else 1
    group_min = 1 if group_max <= 2 else min(3, group_max)
    stripped = strip_injected_prompt_constraints(default_prompt or "").strip()
    base_rules = stripped if stripped else builtin_sections["default"]
    rendered = _render_template(
        organize_template,
        {
            "{{TARGET_DIR}}": target_rel_dir,
            "{{FILE_COUNT}}": str(file_count),
            "{{MAX_FILES}}": str(max_files),
            "{{DIR_INDEX}}": str(dir_index),
            "{{TOTAL_DIRS}}": str(total_dirs),
            "{{TOTAL_TARGET_FILES}}": str(total_target_files),
            "{{BATCH_INDEX}}": str(max(1, int(batch_index))),
            "{{GROUP_MIN}}": str(group_min),
            "{{GROUP_MAX}}": str(group_max),
            "{{RENAME_POLICY_TITLE}}": rename_title,
            "{{RENAME_POLICY_RULES}}": rename_rules,
            "{{BASE_RULES}}": base_rules,
        },
    )
    # なぜ必要か: dir_organizeは移動専用モードのため「移動禁止」制約を重複注入しない
    wp_text, _, _ = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=False,
        include_reorganize_policy=False,
        write_policy_text=write_policy_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text="",
    )

def build_config_infer_prompt(
    default_prompt: str,
    target_rel_path: str = "ai_meta/config.json",
    *,
    config_exists: bool = True,
    project_root: Optional[Path] = None,
    output_dir: Optional[Path] = None,
    include_constraints: bool = False,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
) -> str:
    """プロジェクトに最適な ai_meta/config.json を推論・更新するための専用プロンプトを組み立てる。"""
    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    config_template = project_sections.get("config_infer") or builtin_sections["config_infer"]

    status_label = (
        "既存ファイルを更新"
        if config_exists
        else "未存在のため新規作成"
    )
    stripped = strip_injected_prompt_constraints(default_prompt or "").strip()
    base_rules = stripped if stripped else builtin_sections["default"]
    rendered = _render_template(
        config_template,
        {
            "{{CONFIG_REL_PATH}}": target_rel_path,
            "{{CONFIG_STATUS_LABEL}}": status_label,
            "{{BASE_RULES}}": base_rules,
        },
    )
    wp_text, sp_text, _ = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        include_reorganize_policy=False,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
    )
