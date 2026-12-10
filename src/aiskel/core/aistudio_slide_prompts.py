"""Module: @role: スライド作成モード用プロンプトのパス検証・概要補完・テンプレート組み立てを担当する。"""
from pathlib import Path, PurePosixPath
from typing import Optional

from ..meta_config import DEFAULT_SLIDES_HTML_REL_PATH, DEFAULT_SLIDES_JSON_REL_PATH
from .aistudio_prompt_loader import (
    _SLIDE_PROMPT_FILENAMES,
    _UNIFIED_PROMPT_FILENAMES,
    _load_builtin_sections,
    _read_first_plain_or_section,
    _render_template,
    _unescape_prompt_tokens,
    apply_prompt_constraints,
)
from .aistudio_prompt_rules import NO_OUTPUT_STOP_SIGNAL, PATCH_HANDOFF_STOP_SIGNAL
from .aistudio_task_prompts import _resolve_prompt_constraints_texts

SLIDE_PROMPT_KEY: str = "slide"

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
        if resolved is not None:
            # 循環インポート回避とaistudio_prompts.load_default_promptのテスト差し替え互換を維持
            from . import aistudio_prompts as _prompts_mod

            base_rules_text = _prompts_mod.load_default_prompt(
                resolved,
                output_dir=output_dir,
                include_constraints=False,
            )
        else:
            base_rules_text = _load_builtin_sections()["default"]
        replacements["{{BASE_RULES}}"] = base_rules_text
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
