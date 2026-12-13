"""Module: @role: 分割・階層整理・設定推論など専用タスク用プロンプト組み立てと制約解決を担当する。"""
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from ..prompt_constraints import (
    AUTO_ORGANIZE_OPTIONS_HEADER,
    OrganizeOptions,
    format_organize_options_prompt,
    format_reorganize_policy_prompt,
    format_split_targets_prompt,
    load_split_target_info_from_meta,
    resolve_organize_options,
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
from .aistudio_prompt_rules import (
    REORGANIZE_POLICY_CONSTRAINTS_HEADER,
    SHELL_COMMAND_RULES_HEADER,
    TASK_HANDOFF_TAG,
)

def _resolve_task_base_rules(
    default_prompt: str,
    builtin_sections: Dict[str, str],
    project_sections: Dict[str, str],
) -> str:
    """専用タスク用の軽量基本規約を解決する。"""
    custom_task_base = project_sections.get("task_base_rules")
    if custom_task_base:
        return custom_task_base

    stripped = strip_injected_prompt_constraints(default_prompt or "").strip()
    builtin_task_base = builtin_sections["task_base_rules"]
    if not stripped:
        return builtin_task_base

    builtin_default = builtin_sections["default"].strip()
    # なぜ必要か: 標準default全文の埋め込みによるトークン浪費を防ぎつつ独自カスタム短文の互換性を保つため
    if (
        stripped == builtin_default
        or SHELL_COMMAND_RULES_HEADER in stripped
        or f"<{TASK_HANDOFF_TAG}>" in stripped
    ):
        return builtin_task_base
    return stripped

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
    organize_options: Optional[OrganizeOptions] = None,
) -> Tuple[str, str, str]:
    if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")
    if not include_constraints:
        return "", "", ""

    effective_include_split = include_split_targets and not (
        split_targets_text is None
        and organize_options is not None
        and organize_options.any_enabled
        and not organize_options.allow_split
    )
    resolved_wp = write_policy_text
    resolved_sp = split_targets_text
    resolved_rp = reorganize_policy_text
    if include_reorganize_policy and resolved_rp is None:
        if organize_options is not None and (allow_reorganize is not None or organize_options.any_enabled):
            effective_reorg = (
                allow_reorganize
                if allow_reorganize is not None
                else organize_options.allows_reorganize
            )
            resolved_rp = format_reorganize_policy_prompt(
                effective_reorg,
                organize_options=organize_options,
            )
        elif allow_reorganize is not None:
            resolved_rp = format_reorganize_policy_prompt(allow_reorganize)

    if project_root is not None and (
        (include_write_policy and resolved_wp is None)
        or (effective_include_split and resolved_sp is None)
    ):
        resolved_root = project_root.resolve()
        policy = load_write_path_policy_from_meta(resolved_root, output_dir)
        if include_write_policy and resolved_wp is None:
            resolved_wp = format_write_path_policy_prompt(policy)
        if effective_include_split and resolved_sp is None:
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
        (resolved_sp or "") if effective_include_split else "",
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
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
) -> str:
    """肥大化した単一ファイルを責務ごとに分割するための専用プロンプトを組み立てる。"""
    resolved_options: Optional[OrganizeOptions] = None
    if (
        organize_options is not None
        or allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    ):
        resolved_options = resolve_organize_options(
            organize_options,
            allow_split=allow_split,
            allow_rename=allow_rename,
            allow_move=allow_move,
            allow_reorganize=allow_reorganize,
        )

    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    split_template = project_sections.get("file_split") or builtin_sections["file_split"]

    base_rules = _resolve_task_base_rules(
        default_prompt,
        builtin_sections,
        project_sections,
    )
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
        organize_options=resolved_options,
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
    allow_split: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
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
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")
    for name, val in (
        ("allow_reorganize", allow_reorganize),
        ("allow_rename", allow_rename),
        ("allow_split", allow_split),
        ("allow_move", allow_move),
    ):
        if val is not None and not isinstance(val, bool):
            raise ValueError(f"{name} を真偽値で指定してください")

    # なぜ必要か: オプション未指定時は従来の移動専用dir_organize挙動との後方互換を保つため
    has_custom_organize_opts = (
        allow_split is not None
        or allow_move is not None
        or organize_options is not None
    )

    if not has_custom_organize_opts:
        resolved_allow_rename = (
            allow_rename
            if allow_rename is not None
            else (allow_reorganize if allow_reorganize is not None else False)
        )
        resolved_allow_move = True
        resolved_allow_split = False
        resolved_opts_obj: Optional[OrganizeOptions] = None
    else:
        resolved_opts_obj = resolve_organize_options(
            organize_options,
            allow_split=allow_split,
            allow_rename=allow_rename,
            allow_move=allow_move,
            allow_reorganize=allow_reorganize,
        )
        resolved_allow_split = resolved_opts_obj.allow_split
        resolved_allow_rename = resolved_opts_obj.allow_rename
        resolved_allow_move = resolved_opts_obj.allow_move

    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    organize_template = project_sections.get("dir_organize") or builtin_sections["dir_organize"]

    if not has_custom_organize_opts:
        if resolved_allow_rename:
            rename_title = "許可（移動およびファイル名変更の両方を許可）"
            rename_rules = (
                "ファイル名変更（リネーム）は許可されている。責務別サブディレクトリへの移動（`移動: old -> new`）に加え、"
                "責務や命名規則に沿ったファイル名変更（`名前変更: old -> new` または移動と同時のリネーム）を必要に応じて行ってよい。\n"
                "- Python / JS・TS の標準的なインポート参照はアプリ側で自動更新されるため、動的インポート・文字列パス参照・再エクスポート・設定参照など自動更新対象外が明確な箇所のみ必要最小限で同一パッチ内に含めること。"
            )
        else:
            rename_title = "不許可（ファイル名変更禁止・ディレクトリ移動のみ）"
            rename_rules = (
                "【厳守】ファイル名の変更（リネーム）は禁止する。各ファイルのファイル名（basename）は一切変更せず、"
                "責務別のサブディレクトリへの移動のみを行うこと（例: `移動: dir/foo.py -> dir/sub/foo.py`）。\n"
                "- ファイル名を変える移動（例: `foo.py -> bar.py`）や、削除+新規作成による実質的なリネームは禁止する。\n"
                "- Python / JS・TS の標準的なインポート参照はアプリ側で自動更新されるため、動的インポート・文字列パス参照・再エクスポートなど自動更新対象外が明確な箇所のみ必要最小限で同一パッチ内に含めること。"
            )
    else:
        allowed_labels: List[str] = []
        if resolved_allow_split:
            allowed_labels.append("コード分割")
        if resolved_allow_rename:
            allowed_labels.append("ファイル名変更")
        if resolved_allow_move:
            allowed_labels.append("ファイル階層変更")
        rename_title = (
            f"選択オプション: {' / '.join(allowed_labels)}"
            if allowed_labels
            else "選択オプション: なし（既存ファイル構造を維持）"
        )
        rule_lines: List[str] = []
        if resolved_allow_move:
            rule_lines.append(
                "ファイル階層変更（許可）: 責務別のサブディレクトリへの移動（`移動: old -> new`）および新規サブパッケージ作成時の `__init__.py` 配置を行ってよい。"
            )
        else:
            rule_lines.append(
                "【厳守】ファイル階層変更（ディレクトリ移動）は禁止する。対象ディレクトリ内の既存ファイルを別ディレクトリ／サブディレクトリへ移動してはならず、現在の階層を維持すること。"
            )
        if resolved_allow_rename:
            rule_lines.append(
                "- ファイル名変更（許可）: 責務や命名規則に沿ったファイル名変更（`名前変更: old -> new`）を行ってよい。"
            )
        else:
            rule_lines.append(
                "- 【厳守】ファイル名の変更（リネーム）は禁止する。各ファイルのファイル名（basename）は一切変更しないこと（削除+新規作成による実質的なリネームも禁止）。"
            )
        if resolved_allow_split:
            rule_lines.append(
                "- コード分割（許可）: 対象内の肥大化ファイルや複数責務が混在するファイルを凝集度の高い別モジュールへ分割してよい（公開ファサード互換の再エクスポートを整備すること）。"
            )
        else:
            rule_lines.append(
                "- 【対象外】コード分割は選択されていないため、既存ファイルの不要なモジュール分割は行わないこと。"
            )
        rule_lines.append(
            "- 移動・リネーム時の Python / JS・TS 標準インポート参照はアプリ側で自動更新されるため、分割時の再エクスポートや動的インポート・文字列パス参照など自動更新対象外が明確な箇所のみ必要最小限で同一パッチ内に含めること。"
        )
        rename_rules = "\n".join(rule_lines)

    # 移動先サブディレクトリ自体が閾値超過しないよう1バッチ上限を制限
    group_max = max(1, min(8, max_files - 1)) if max_files > 1 else 1
    group_min = 1 if group_max <= 2 else min(3, group_max)
    base_rules = _resolve_task_base_rules(
        default_prompt,
        builtin_sections,
        project_sections,
    )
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
    if has_custom_organize_opts and not resolved_allow_move:
        allowed_non_move_ops: List[str] = []
        if resolved_allow_split:
            allowed_non_move_ops.append("コード分割")
        if resolved_allow_rename:
            allowed_non_move_ops.append("同一階層内でのファイル名変更")
        ops_label = "／".join(allowed_non_move_ops)

        if ops_label:
            summary_line = (
                f"この対象ディレクトリ直下のファイル群に対し、許可された整理オプション（{ops_label}）のみを実施せよ。"
            )
            group_line = (
                f"今回のパッチでは**その選択した1グループのみ**を対象に許可された操作（{ops_label}）を実施し、"
                "残りの未選択ファイルは後続ステップへ委ねて今回パッチに含めないこと。"
            )
            no_move_rule = (
                f"ファイル階層変更が不許可のためサブディレクトリへの移動は行わず、許可された範囲（{ops_label}等）のみを実施すること。"
            )
        else:
            summary_line = (
                "この対象ディレクトリ直下のファイル群について、現在のオプションでは移動・分割・リネームのいずれも不許可のため既存構成を維持せよ。"
            )
            group_line = (
                "今回のパッチでは変更許可オプションが選択されていないため、移動・分割・リネームは行わず、"
                "整理不要として応答最末尾に `[AISKEL-DONE]` を出力すること。"
            )
            no_move_rule = (
                "ファイル階層変更・コード分割・ファイル名変更がいずれも不許可のため、既存ファイルの移動・分割・リネームは行わないこと。"
            )

        if resolved_allow_rename and resolved_allow_split:
            patch_order_line = (
                "パッチ記述順序: リネーム時は `名前変更: old -> new` を先に記述し、"
                "続けて対象ファイル・分割先・参照元ファイルの編集ブロック（`ファイルパス: ...` + `<<<< ==== >>>>`）を記述すること。"
            )
        elif resolved_allow_rename:
            patch_order_line = (
                "パッチ記述順序: リネーム時は `名前変更: old -> new` を先に記述し、"
                "続けて対象ファイル・参照元ファイルの編集ブロック（`ファイルパス: ...` + `<<<< ==== >>>>`）を記述すること。"
            )
        elif resolved_allow_split:
            patch_order_line = (
                "パッチ記述順序: 対象ファイル・分割先・参照元ファイルの編集ブロック（`ファイルパス: ...` + `<<<< ==== >>>>`）を記述すること。"
            )
        else:
            patch_order_line = (
                "パッチ記述順序: 許可された変更操作がないため新規パッチは出力せず、根拠を述べて応答最末尾に `[AISKEL-DONE]` を出力すること。"
            )

        write_policy_ops = (
            "分割先ファイル作成やインポート参照更新を含め"
            if resolved_allow_split
            else "インポート参照更新を含め"
        )
        rendered = (
            rendered.replace(
                "この対象ディレクトリ直下のファイル群を**1つの責務グループ単位で少しずつ**サブディレクトリへ整理せよ。",
                summary_line,
            )
            .replace(
                "未満の移動で閾値未満にできる場合は",
                "未満の対象で整理できる場合は",
            )
            .replace(
                "今回のパッチでは**その選択した1グループのみ**を適切な新規または既存サブディレクトリ（`<project_tree>` 参照）へ移動し、残りの未選択ファイルは後続ステップへ委ねて今回パッチに含めないこと。",
                group_line,
            )
            .replace(
                "今回の移動対象は ",
                "今回の整理対象は ",
            )
            .replace(
                "選択ファイルの移動に伴う",
                "選択ファイルの整理に伴う",
            )
            .replace(
                "新規サブディレクトリを作成する場合、Pythonパッケージ等では基本規約に従い直下に `__init__.py`（`@role` 記述）を配置し、",
                "",
            )
            .replace(
                "パッチ記述順序: `移動: old -> new`（または許可時 `名前変更: old -> new`）を先に記述し、続けて新規 `__init__.py` 作成や移動先・参照元ファイルの編集ブロック（`ファイルパス: ...` + `<<<< ==== >>>>`）を記述すること。",
                patch_order_line,
            )
            .replace(
                "移動先ディレクトリ作成やインポート参照更新を含め",
                write_policy_ops,
            )
            .replace(
                "同一ディレクトリ内でのリネームのみ等で直下ファイル数が減らないパッチは避け、必ずサブディレクトリへの移動によって直下ファイル数を減らすこと。",
                no_move_rule,
            )
        )

    # なぜ必要か: 従来の移動専用dir_organizeでは「移動禁止」制約を重複注入しないため
    wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=resolved_allow_split,
        include_reorganize_policy=has_custom_organize_opts,
        write_policy_text=write_policy_text,
        allow_reorganize=resolved_allow_move or resolved_allow_rename,
        organize_options=resolved_opts_obj,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
        reorganize_policy_text=rp_text,
    )

def build_auto_organize_prompt(
    default_prompt: str,
    *,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
    project_root: Optional[Path] = None,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
) -> str:
    """選択された自動整理オプション（コード分割・ファイル名変更・ファイル階層変更）に応じた汎用整理プロンプトを組み立てる。"""
    has_explicit = (
        organize_options is not None
        or allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    )
    resolved_options = (
        resolve_organize_options(
            organize_options,
            allow_split=allow_split,
            allow_rename=allow_rename,
            allow_move=allow_move,
            allow_reorganize=allow_reorganize,
        )
        if has_explicit
        else None
    )

    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    base_rules = _resolve_task_base_rules(
        default_prompt,
        builtin_sections,
        project_sections,
    )

    wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=(
            resolved_options.allow_split
            if (resolved_options is not None and resolved_options.any_enabled)
            else True
        ),
        include_reorganize_policy=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
        reorganize_policy_text=reorganize_policy_text,
        allow_reorganize=allow_reorganize,
        organize_options=resolved_options,
    )

    if resolved_options is not None and resolved_options.any_enabled:
        enabled_labels: List[str] = []
        if resolved_options.allow_split:
            enabled_labels.append("コード分割")
        if resolved_options.allow_rename:
            enabled_labels.append("ファイル名変更")
        if resolved_options.allow_move:
            enabled_labels.append("ファイル階層変更")
        # なぜ必要か: 制約セクション側で既に統合済みの整理ポリシーが注入される場合の重複出力を防ぐため
        options_section = (
            ""
            if (
                REORGANIZE_POLICY_CONSTRAINTS_HEADER in rp_text
                or AUTO_ORGANIZE_OPTIONS_HEADER in rp_text
            )
            else f"\n\n{format_organize_options_prompt(resolved_options)}"
        )
        header = (
            f"【依頼タスク: プロジェクト自動整理（有効オプション: {' / '.join(enabled_labels)}）】\n"
            "下記の選択オプションと制約・基本規約に従い、許可された整理作業のみを実施して `aiskel a` 準拠の完全版パッチを出力せよ。\n"
            "不許可の操作（未選択オプションに該当するファイル分割・リネーム・階層移動）は絶対に行わず、"
            "変更に伴う `import`・再エクスポート・参照・テストを同一パッチ内で整合更新すること。"
            f"{options_section}"
        )
        body = f"{header}\n\n=== 基本規約 ===\n{base_rules}"
    else:
        body = base_rules

    return apply_prompt_constraints(
        body,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
        reorganize_policy_text=rp_text,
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
    base_rules = _resolve_task_base_rules(
        default_prompt,
        builtin_sections,
        project_sections,
    )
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
