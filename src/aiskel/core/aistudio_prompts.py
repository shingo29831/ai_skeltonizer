"""Module: @role: AI Studio自動貼り付け用の複数パターン別プロンプト定義・読込・組み立てを担当する。"""
from pathlib import Path
from typing import Optional, Tuple, Union

from ..prompt_constraints import format_split_targets_prompt, load_split_target_info_from_meta
from ..write_path_policy import format_write_path_policy_prompt
from ..write_path_policy_loader import load_write_path_policy_from_meta
from .aistudio_prompt_loader import (
    _DEFAULT_PROMPT_FILENAMES,
    _DISCOVERY_PROMPT_FILENAMES,
    _PROMPT_FILE_NAME,
    _PROMPT_SECTION_HEADER_RE,
    _REQUIRED_BUILTIN_KEYS,
    _REVIEW_PROMPT_FILENAMES,
    _TOKEN_UNESCAPE_MAP,
    _UNIFIED_PROMPT_FILENAMES,
    _decode_prompt_bytes,
    _load_builtin_sections,
    _load_project_sections,
    _parse_prompt_sections,
    _read_builtin_prompt_file_text,
    _read_first_non_empty_file,
    _read_first_plain_or_section,
    _read_prompt_file_bytes,
    _render_template,
    _unescape_prompt_tokens,
    apply_prompt_constraints,
    strip_injected_prompt_constraints,
)
from .aistudio_prompt_rules import (
    NO_OUTPUT_STOP_SIGNAL,
    PATCH_HANDOFF_STOP_SIGNAL,
    PromptPattern,
    STOP_SIGNALS,
    _BUILTIN_REVIEW_BASE_RULES,
    _COMMIT_CLOSE,
    _COMMIT_OPEN,
    _CONTEXT_RULES_SECTION_RE,
    _CORE_ENGINEERING_RULES_HEAD_COMMON,
    _CORE_ENGINEERING_RULES_TAIL,
    _DEFAULT_CONTEXT_RULES,
    _DEFAULT_OUTPUT_RULES,
    _D_END,
    _D_MID,
    _D_START,
    _OUTPUT_FLOW_SECTION_RE,
    _REVIEW_CONTEXT_RULES,
    _REVIEW_PATCH_FORMAT_RULES,
    _replace_output_flow_section_for_review,
    _replace_sections_for_review,
)

BUILTIN_DEFAULT_PROMPT: str = _load_builtin_sections()["default"]

def _resolve_prompt_constraints_texts(
    project_root: Optional[Path],
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    include_write_policy: bool = True,
    include_split_targets: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
) -> Tuple[str, str]:
    if not include_constraints:
        return "", ""
    resolved_wp = write_policy_text
    resolved_sp = split_targets_text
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
    )

def load_default_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
) -> str:
    """対象プロジェクトの設定ファイルまたは外部プロンプト定義ファイルからデフォルトプロンプトを読み込む。"""
    resolved = project_root.resolve()
    custom = _read_first_plain_or_section(
        resolved,
        _DEFAULT_PROMPT_FILENAMES + _UNIFIED_PROMPT_FILENAMES,
        PromptPattern.DEFAULT.value,
    )
    prompt_text = custom if custom is not None else _load_builtin_sections()["default"]
    wp_text, sp_text = _resolve_prompt_constraints_texts(
        resolved,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
    )
    return apply_prompt_constraints(
        prompt_text,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
    )

def build_patch_review_prompt(
    default_prompt: str,
    project_root: Optional[Path] = None,
    review_template_override: Optional[str] = None,
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
) -> str:
    """デフォルトプロンプトの規約をベースに新規実装内容の欠陥指摘を依頼するレビュー専用プロンプトを組み立てる。"""
    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)

    review_template = (
        review_template_override
        or project_sections.get("patch_review")
        or builtin_sections["patch_review"]
    )
    review_context_rules = (
        project_sections.get("review_context_rules") or builtin_sections["review_context_rules"]
    )
    review_patch_format_rules = (
        project_sections.get("review_patch_format_rules") or builtin_sections["review_patch_format_rules"]
    )

    # なぜ必要か: 制約注入済みdefault_promptを渡されてもis_builtin判定や二重注入を防ぐため
    stripped = strip_injected_prompt_constraints(default_prompt or "").strip()
    builtin_default = builtin_sections["default"].strip()
    is_builtin = (
        (not stripped)
        or (stripped == builtin_default)
        or (stripped == BUILTIN_DEFAULT_PROMPT.strip())
    )

    if is_builtin:
        base_rules, _ = _replace_sections_for_review(
            builtin_default,
            review_context_rules,
            review_patch_format_rules,
            replace_context=True,
        )
        base_section = f"=== 基本規約（設計・実装・パッチ準拠ルール） ===\n{base_rules}"
    else:
        sanitized, replaced = _replace_sections_for_review(
            stripped,
            review_context_rules,
            review_patch_format_rules,
            replace_context=False,
        )
        header = (
            "=== 基本規約（プロジェクト固有ルール：出力手順は上記「検証手順と出力方針」を優先） ==="
            if replaced
            else "=== 基本規約（プロジェクト固有ルール：出力省略制約・出力例より上記「検証手順と出力方針」とパッチ書式を優先） ==="
        )
        base_rules = sanitized
        base_section = f"{header}\n{sanitized}"

    rendered = _render_template(
        review_template,
        {
            "{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL,
            "{{DONE_SIGNAL}}": NO_OUTPUT_STOP_SIGNAL,
            "{{BASE_SECTION}}": base_section,
            "{{BASE_RULES}}": base_rules,
        },
    )
    wp_text, sp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
    )

def list_prompt_patterns() -> Tuple[str, ...]:
    """利用可能なプロンプトパターン名一覧を返す。"""
    return tuple(p.value for p in PromptPattern)

def load_prompt_for_pattern(
    project_root: Path,
    pattern: Union[PromptPattern, str],
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
) -> str:
    """指定されたパターンに対応する専用プロンプト文字列を返す。"""
    raw_value = pattern.value if isinstance(pattern, PromptPattern) else str(pattern or "").strip().lower()
    if not raw_value or raw_value == PromptPattern.DEFAULT.value:
        return load_default_prompt(
            project_root,
            output_dir=output_dir,
            include_constraints=include_constraints,
        )

    resolved = project_root.resolve()
    if raw_value == PromptPattern.PATCH_REVIEW.value:
        base_default = load_default_prompt(
            resolved,
            output_dir=output_dir,
            include_constraints=False,
        )
        custom_review = _read_first_plain_or_section(
            resolved,
            _REVIEW_PROMPT_FILENAMES,
            PromptPattern.PATCH_REVIEW.value,
        )
        if custom_review is not None:
            if "{{BASE_SECTION}}" in custom_review or "{{BASE_RULES}}" in custom_review:
                return build_patch_review_prompt(
                    base_default,
                    project_root=resolved,
                    review_template_override=custom_review,
                    output_dir=output_dir,
                    include_constraints=include_constraints,
                )
            rendered_custom = _render_template(
                custom_review,
                {"{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL},
            )
            wp_text, sp_text = _resolve_prompt_constraints_texts(
                resolved,
                output_dir=output_dir,
                include_constraints=include_constraints,
                include_write_policy=True,
                include_split_targets=True,
            )
            return apply_prompt_constraints(
                rendered_custom,
                write_policy_text=wp_text,
                split_targets_text=sp_text,
            )
        project_sections = _load_project_sections(resolved)
        unified_review = project_sections.get(PromptPattern.PATCH_REVIEW.value)
        if unified_review is not None:
            if "{{BASE_SECTION}}" in unified_review or "{{BASE_RULES}}" in unified_review:
                return build_patch_review_prompt(
                    base_default,
                    project_root=resolved,
                    review_template_override=unified_review,
                    output_dir=output_dir,
                    include_constraints=include_constraints,
                )
            rendered_unified = _render_template(
                unified_review,
                {"{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL},
            )
            wp_text, sp_text = _resolve_prompt_constraints_texts(
                resolved,
                output_dir=output_dir,
                include_constraints=include_constraints,
                include_write_policy=True,
                include_split_targets=True,
            )
            return apply_prompt_constraints(
                rendered_unified,
                write_policy_text=wp_text,
                split_targets_text=sp_text,
            )
        return build_patch_review_prompt(
            base_default,
            project_root=resolved,
            output_dir=output_dir,
            include_constraints=include_constraints,
        )

    if raw_value == PromptPattern.DISCOVERY.value:
        custom_discovery = _read_first_plain_or_section(
            resolved,
            _DISCOVERY_PROMPT_FILENAMES,
            PromptPattern.DISCOVERY.value,
        )
        if custom_discovery is None:
            custom_discovery = _load_project_sections(resolved).get(PromptPattern.DISCOVERY.value)
        if custom_discovery is not None:
            replacements = {
                "{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL,
                "{{DONE_SIGNAL}}": NO_OUTPUT_STOP_SIGNAL,
            }
            if "{{BASE_RULES}}" in custom_discovery:
                replacements["{{BASE_RULES}}"] = load_default_prompt(
                    resolved,
                    output_dir=output_dir,
                    include_constraints=False,
                )
            discovery_text = _render_template(custom_discovery, replacements)
        else:
            discovery_text = _load_builtin_sections()["discovery"]

        wp_text, sp_text = _resolve_prompt_constraints_texts(
            resolved,
            output_dir=output_dir,
            include_constraints=include_constraints,
            include_write_policy=True,
            include_split_targets=True,
        )
        return apply_prompt_constraints(
            discovery_text,
            write_policy_text=wp_text,
            split_targets_text=sp_text,
        )

    raise ValueError(f"未対応のプロンプトパターンです: {pattern}")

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
    wp_text, _ = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=False,
        write_policy_text=write_policy_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text="",
    )

def build_dir_organize_prompt(
    default_prompt: str,
    target_rel_dir: str,
    file_count: int,
    max_files: int,
    *,
    allow_rename: bool = False,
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
    builtin_sections = _load_builtin_sections()
    project_sections = _load_project_sections(project_root)
    organize_template = project_sections.get("dir_organize") or builtin_sections["dir_organize"]

    if allow_rename:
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
    wp_text, _ = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=False,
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
    wp_text, sp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
    )
