"""Module: @role: AI Studio自動貼り付け用の複数パターン別プロンプト定義・読込・組み立てを担当する。"""
from pathlib import Path, PurePosixPath
from typing import Optional, Tuple, Union

from ..mode_config import AppMode, validate_app_mode
from ..prompt_constraints import (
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
    _DEFAULT_PROMPT_FILENAMES,
    _DISCOVERY_PROMPT_FILENAMES,
    _PROMPT_FILE_NAME,
    _PROMPT_SECTION_HEADER_RE,
    _REQUIRED_BUILTIN_KEYS,
    _REVIEW_PROMPT_FILENAMES,
    _SLIDE_PROMPT_FILENAMES,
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
    REORGANIZE_POLICY_CONSTRAINTS_HEADER,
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
from .aistudio_task_prompts import (
    _resolve_prompt_constraints_texts,
    build_auto_organize_prompt,
    build_config_infer_prompt,
    build_dir_organize_prompt,
    build_file_split_prompt,
)

BUILTIN_DEFAULT_PROMPT: str = _load_builtin_sections()["default"]
DEFAULT_SLIDES_JSON_REL_PATH: str = "ai_meta/slides.json"
DEFAULT_SLIDES_HTML_REL_PATH: str = "ai_meta/slides.html"
SLIDE_PROMPT_KEY: str = "slide"

def _resolve_optional_organize_options(
    organize_options: Optional[OrganizeOptions],
    *,
    allow_split: Optional[bool],
    allow_rename: Optional[bool],
    allow_move: Optional[bool],
    allow_reorganize: Optional[bool],
) -> Optional[OrganizeOptions]:
    if (
        organize_options is None
        and allow_split is None
        and allow_rename is None
        and allow_move is None
    ):
        return None
    return resolve_organize_options(
        organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )

def load_default_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    include_constraints: bool = True,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
) -> str:
    """対象プロジェクトの設定ファイルまたは外部プロンプト定義ファイルからデフォルトプロンプトを読み込む。"""
    resolved_options = _resolve_optional_organize_options(
        organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )
    resolved = project_root.resolve()
    custom = _read_first_plain_or_section(
        resolved,
        _DEFAULT_PROMPT_FILENAMES + _UNIFIED_PROMPT_FILENAMES,
        PromptPattern.DEFAULT.value,
    )
    prompt_text = custom if custom is not None else _load_builtin_sections()["default"]
    wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
        resolved,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        include_reorganize_policy=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
        reorganize_policy_text=reorganize_policy_text,
        allow_reorganize=allow_reorganize,
        organize_options=resolved_options,
    )
    return apply_prompt_constraints(
        prompt_text,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
        reorganize_policy_text=rp_text,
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
    reorganize_policy_text: Optional[str] = None,
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
) -> str:
    """デフォルトプロンプトの規約をベースに新規実装内容の欠陥指摘を依頼するレビュー専用プロンプトを組み立てる。"""
    resolved_options = _resolve_optional_organize_options(
        organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )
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
    wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
        project_root,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=True,
        include_reorganize_policy=True,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
        reorganize_policy_text=reorganize_policy_text,
        allow_reorganize=allow_reorganize,
        organize_options=resolved_options,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
        reorganize_policy_text=rp_text,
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
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
) -> str:
    """指定されたパターンに対応する専用プロンプト文字列を返す。"""
    if allow_reorganize is not None and not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")
    resolved_options = _resolve_optional_organize_options(
        organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )
    raw_value = pattern.value if isinstance(pattern, PromptPattern) else str(pattern or "").strip().lower()
    if not raw_value or raw_value == PromptPattern.DEFAULT.value:
        return load_default_prompt(
            project_root,
            output_dir=output_dir,
            include_constraints=include_constraints,
            allow_reorganize=allow_reorganize,
            organize_options=resolved_options,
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
                    allow_reorganize=allow_reorganize,
                    organize_options=resolved_options,
                )
            rendered_custom = _render_template(
                custom_review,
                {"{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL},
            )
            wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
                resolved,
                output_dir=output_dir,
                include_constraints=include_constraints,
                include_write_policy=True,
                include_split_targets=True,
                include_reorganize_policy=True,
                allow_reorganize=allow_reorganize,
                organize_options=resolved_options,
            )
            return apply_prompt_constraints(
                rendered_custom,
                write_policy_text=wp_text,
                split_targets_text=sp_text,
                reorganize_policy_text=rp_text,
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
                    allow_reorganize=allow_reorganize,
                    organize_options=resolved_options,
                )
            rendered_unified = _render_template(
                unified_review,
                {"{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL},
            )
            wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
                resolved,
                output_dir=output_dir,
                include_constraints=include_constraints,
                include_write_policy=True,
                include_split_targets=True,
                include_reorganize_policy=True,
                allow_reorganize=allow_reorganize,
                organize_options=resolved_options,
            )
            return apply_prompt_constraints(
                rendered_unified,
                write_policy_text=wp_text,
                split_targets_text=sp_text,
                reorganize_policy_text=rp_text,
            )
        return build_patch_review_prompt(
            base_default,
            project_root=resolved,
            output_dir=output_dir,
            include_constraints=include_constraints,
            allow_reorganize=allow_reorganize,
            organize_options=resolved_options,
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

        wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
            resolved,
            output_dir=output_dir,
            include_constraints=include_constraints,
            include_write_policy=True,
            include_split_targets=True,
            include_reorganize_policy=True,
            allow_reorganize=allow_reorganize,
            organize_options=resolved_options,
        )
        return apply_prompt_constraints(
            discovery_text,
            write_policy_text=wp_text,
            split_targets_text=sp_text,
            reorganize_policy_text=rp_text,
        )

    raise ValueError(f"未対応のプロンプトパターンです: {pattern}")

def _normalize_slide_rel_path(raw_path: Optional[str], default_rel_path: str) -> str:
    if raw_path is None:
        return default_rel_path
    if not isinstance(raw_path, str):
        raise ValueError("スライド関連ファイルパスは文字列で指定してください")
    cleaned = raw_path.strip()
    if not cleaned:
        return default_rel_path
    if any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in cleaned):
        raise ValueError("スライド関連ファイルパスに制御文字を含めることはできません")
    posix_candidate = cleaned.replace("\\", "/")
    if posix_candidate.startswith("/") or (len(posix_candidate) >= 2 and posix_candidate[1] == ":"):
        raise ValueError("スライド関連ファイルパスはプロジェクトルートからの相対パスで指定してください")
    parts = [part for part in posix_candidate.split("/") if part and part != "."]
    if not parts or any(part == ".." for part in parts):
        raise ValueError("スライド関連ファイルパスに不正な相対指定が含まれています")
    return PurePosixPath(*parts).as_posix()

def _resolve_slide_overview_text(
    project_root: Optional[Path],
    project_overview: Optional[str],
) -> str:
    if project_overview is not None and not isinstance(project_overview, str):
        raise ValueError("project_overview は文字列で指定してください")
    cleaned = (project_overview or "").strip()
    if cleaned:
        return cleaned
    if project_root is not None:
        return (
            f"プロジェクト名: {project_root.resolve().name}\n"
            "(詳細なプロジェクト概要が未指定のため、必要に応じて対象ファイルやバンドルから要点を補完してください)"
        )
    return "(プロジェクト概要は未指定です。ユーザーの依頼内容や添付コンテキストをもとに構成してください)"

def build_slide_prompt(
    project_root: Optional[Path] = None,
    *,
    project_overview: Optional[str] = None,
    slides_json_rel_path: str = DEFAULT_SLIDES_JSON_REL_PATH,
    slides_html_rel_path: str = DEFAULT_SLIDES_HTML_REL_PATH,
    slide_template_override: Optional[str] = None,
    output_dir: Optional[Path] = None,
    include_constraints: bool = False,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
) -> str:
    """プロジェクト概要と出力先パスを合成したスライド作成モード用プロンプトを組み立てる。"""
    resolved = project_root.resolve() if project_root is not None else None
    template = slide_template_override
    if template is not None:
        template = _unescape_prompt_tokens(template)
    elif resolved is not None:
        template = _read_first_plain_or_section(
            resolved,
            _SLIDE_PROMPT_FILENAMES + _UNIFIED_PROMPT_FILENAMES,
            SLIDE_PROMPT_KEY,
        )
    if template is None:
        template = _load_builtin_sections()[SLIDE_PROMPT_KEY]

    overview_text = _resolve_slide_overview_text(resolved, project_overview)
    json_rel = _normalize_slide_rel_path(slides_json_rel_path, DEFAULT_SLIDES_JSON_REL_PATH)
    html_rel = _normalize_slide_rel_path(slides_html_rel_path, DEFAULT_SLIDES_HTML_REL_PATH)

    replacements = {
        "{{PROJECT_OVERVIEW}}": overview_text,
        "{{SLIDES_JSON_PATH}}": json_rel,
        "{{SLIDES_HTML_PATH}}": html_rel,
        "{{STOP_SIGNAL}}": PATCH_HANDOFF_STOP_SIGNAL,
        "{{DONE_SIGNAL}}": NO_OUTPUT_STOP_SIGNAL,
    }
    if "{{BASE_RULES}}" in template:
        replacements["{{BASE_RULES}}"] = (
            load_default_prompt(
                resolved,
                output_dir=output_dir,
                include_constraints=False,
            )
            if resolved is not None
            else _load_builtin_sections()["default"]
        )
    rendered = _render_template(template, replacements)

    # なぜ必要か: ai_meta/slides.json 更新が既定のブラックリスト制約と矛盾するのを防ぐため明示許可時のみ注入
    if not include_constraints and write_policy_text is None and split_targets_text is None and reorganize_policy_text is None:
        return rendered

    wp_text, sp_text, rp_text = _resolve_prompt_constraints_texts(
        resolved,
        output_dir=output_dir,
        include_constraints=include_constraints,
        include_write_policy=True,
        include_split_targets=False,
        include_reorganize_policy=False,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
        reorganize_policy_text=reorganize_policy_text,
    )
    return apply_prompt_constraints(
        rendered,
        write_policy_text=wp_text,
        split_targets_text=sp_text,
        reorganize_policy_text=rp_text,
    )

def load_slide_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    project_overview: Optional[str] = None,
    slides_json_rel_path: str = DEFAULT_SLIDES_JSON_REL_PATH,
    slides_html_rel_path: str = DEFAULT_SLIDES_HTML_REL_PATH,
    include_constraints: bool = False,
    write_policy_text: Optional[str] = None,
    split_targets_text: Optional[str] = None,
    reorganize_policy_text: Optional[str] = None,
) -> str:
    """対象プロジェクトの設定または組込定義からスライド作成モード用プロンプトを取得する。"""
    return build_slide_prompt(
        project_root,
        project_overview=project_overview,
        slides_json_rel_path=slides_json_rel_path,
        slides_html_rel_path=slides_html_rel_path,
        output_dir=output_dir,
        include_constraints=include_constraints,
        write_policy_text=write_policy_text,
        split_targets_text=split_targets_text,
        reorganize_policy_text=reorganize_policy_text,
    )

def load_prompt_for_mode(
    project_root: Path,
    mode: Union[AppMode, str],
    *,
    pattern: Optional[Union[PromptPattern, str]] = None,
    output_dir: Optional[Path] = None,
    project_overview: Optional[str] = None,
    slides_json_rel_path: str = DEFAULT_SLIDES_JSON_REL_PATH,
    slides_html_rel_path: str = DEFAULT_SLIDES_HTML_REL_PATH,
    include_constraints: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
) -> str:
    """指定された動作モード（coding/slide等）に応じたプロンプト文字列を返す。"""
    valid_mode = validate_app_mode(mode)
    if valid_mode == AppMode.SLIDE.value:
        return load_slide_prompt(
            project_root,
            output_dir=output_dir,
            project_overview=project_overview,
            slides_json_rel_path=slides_json_rel_path,
            slides_html_rel_path=slides_html_rel_path,
            include_constraints=False if include_constraints is None else include_constraints,
        )
    return load_prompt_for_pattern(
        project_root,
        pattern or PromptPattern.DEFAULT,
        output_dir=output_dir,
        include_constraints=True if include_constraints is None else include_constraints,
        allow_reorganize=allow_reorganize,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
    )
