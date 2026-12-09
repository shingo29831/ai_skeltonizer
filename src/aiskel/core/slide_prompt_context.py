"""Module: @role: ai_metaメタ情報・プロジェクト構成概要の抽出およびスライド作成モード用プロンプト統合を担当する。"""
import json
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

from ..meta_config import (
    DEFAULT_SLIDES_HTML_REL_PATH,
    DEFAULT_SLIDES_JSON_REL_PATH,
    load_bundle_filename_from_meta,
    load_slide_paths_from_meta,
    resolve_meta_output_dir,
)
from ..mode_config import load_default_mode_from_meta
from .aistudio_prompts import load_slide_prompt
from .scope_builder import build_directory_index_text
from .slide_studio import (
    SlideStudioFilesResult,
    _resolve_target_path,
    ensure_slide_studio_files,
)

_BUNDLE_CANDIDATES: Tuple[str, ...] = (
    "architecture_bundle.txt",
    "architecture_bundle.md",
    "architecture_bundle.xml",
)
_MAX_SLIDE_TITLES_IN_OVERVIEW = 10

@dataclass(frozen=True)
class SlideCombinedPromptResult:
    """プロジェクト概要付きスライド作成プロンプトと生成メタ情報を保持する。"""

    base_prompt_text: str
    overview_text: str
    combined_text: str
    slides_json_rel_path: str
    slides_html_rel_path: str
    studio_result: Optional[SlideStudioFilesResult] = None

def _resolve_slide_display_and_abs_paths(
    project_root: Path,
    output_dir: Optional[Path],
) -> Tuple[Path, str, Path, str]:
    resolved_root = project_root.resolve()
    raw_json_rel, raw_html_rel = load_slide_paths_from_meta(resolved_root, output_dir)
    try:
        json_abs, json_rel = _resolve_target_path(
            resolved_root,
            output_dir,
            raw_json_rel,
            DEFAULT_SLIDES_JSON_REL_PATH,
        )
    except ValueError:
        json_abs, json_rel = _resolve_target_path(
            resolved_root,
            output_dir,
            DEFAULT_SLIDES_JSON_REL_PATH,
            DEFAULT_SLIDES_JSON_REL_PATH,
        )
    try:
        html_abs, html_rel = _resolve_target_path(
            resolved_root,
            output_dir,
            raw_html_rel,
            DEFAULT_SLIDES_HTML_REL_PATH,
        )
    except ValueError:
        html_abs, html_rel = _resolve_target_path(
            resolved_root,
            output_dir,
            DEFAULT_SLIDES_HTML_REL_PATH,
            DEFAULT_SLIDES_HTML_REL_PATH,
        )
    return json_abs, json_rel, html_abs, html_rel

def _summarize_existing_slides_json(json_path: Path) -> str:
    if not json_path.is_file():
        return "未作成（初期作成対象）"
    try:
        raw = json_path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except (OSError, ValueError, TypeError):
        return "既存ファイルあり（JSON解析不可・更新時は構造に注意）"
    if not isinstance(data, dict):
        return "既存ファイルあり"
    meta = data.get("meta") if isinstance(data.get("meta"), dict) else {}
    title = str(data.get("title") or meta.get("title") or "").strip()
    slides = data.get("slides") if isinstance(data.get("slides"), list) else []
    titles: List[str] = []
    for idx, slide in enumerate(slides[:_MAX_SLIDE_TITLES_IN_OVERVIEW]):
        if not isinstance(slide, dict):
            continue
        sid = str(slide.get("id") or f"slide-{idx + 1}")
        stitle = str(slide.get("title") or "").strip() or "(無題)"
        titles.append(f"{sid}: {stitle}")
    suffix = f" ほか{len(slides) - _MAX_SLIDE_TITLES_IN_OVERVIEW}件" if len(slides) > _MAX_SLIDE_TITLES_IN_OVERVIEW else ""
    title_part = f"タイトル={title}, " if title else ""
    list_part = f" [{', '.join(titles)}{suffix}]" if titles else ""
    return f"既存あり ({title_part}スライド数={len(slides)}件){list_part}"

def _make_markdown_fence(text: str, min_len: int = 3) -> str:
    max_run = 0
    current = 0
    for ch in text:
        if ch == "`":
            current += 1
            if current > max_run:
                max_run = current
        else:
            current = 0
    return "`" * max(min_len, max_run + 1)

def _build_existing_slides_data_section(json_path: Path, slides_json_rel: str) -> str:
    if not json_path.is_file():
        return ""
    try:
        raw = json_path.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError) as e:
        return (
            f"[既存スライドデータ ({slides_json_rel})]\n"
            f"※ ファイルは存在しますが読み込みに失敗しました ({e})。"
        )
    if not raw.strip():
        return (
            f"[既存スライドデータ ({slides_json_rel})]\n"
            "（既存ファイルは空です。有効なスライドJSONとして新規作成・更新してください）"
        )
    parse_note = ""
    try:
        parsed = json.loads(raw)
        if not isinstance(parsed, dict):
            parse_note = "※ 注意: ルートがJSONオブジェクトではありません。有効なオブジェクト構造へ修正してください。\n"
    except (ValueError, TypeError) as e:
        parse_note = f"※ 注意: 既存ファイルにJSON構文エラーがあります ({e})。修正して有効なJSONとして出力してください。\n"
    # なぜ必要か: 要素内のMarkdownコード片によるフェンス崩れを防ぐため動的長フェンスを使用
    fence = _make_markdown_fence(raw)
    lang = "json" if not parse_note else "text"
    body = raw.rstrip("\r\n")
    return (
        f"[既存スライドデータ ({slides_json_rel})]\n"
        f"{parse_note}"
        f"{fence}{lang}\n{body}\n{fence}"
    )

def _read_existing_bundle_text(project_root: Path, output_dir: Optional[Path]) -> str:
    meta_dir = resolve_meta_output_dir(project_root, output_dir).resolve()
    configured = load_bundle_filename_from_meta(project_root, meta_dir)
    candidates: List[Path] = []
    if configured:
        candidate = (meta_dir / configured).resolve()
        if meta_dir in candidate.parents:
            candidates.append(candidate)
        if configured != _BUNDLE_CANDIDATES[0]:
            for item in candidates:
                if item.is_file():
                    try:
                        content = item.read_text(encoding="utf-8")
                    except OSError:
                        return ""
                    return content if content.strip() else ""
            return ""
    for name in _BUNDLE_CANDIDATES:
        candidate = (meta_dir / name).resolve()
        if candidate not in candidates:
            candidates.append(candidate)
    for candidate in candidates:
        if candidate.is_file():
            try:
                content = candidate.read_text(encoding="utf-8")
            except OSError:
                continue
            if content.strip():
                return content
    return ""

def extract_ai_meta_overview(project_root: Path, output_dir: Optional[Path] = None) -> str:
    """ai_metaディレクトリの設定・スライド状態・出力パス等のメタ情報を要約テキスト化する。"""
    resolved_root = project_root.resolve()
    meta_dir = resolve_meta_output_dir(resolved_root, output_dir)
    json_abs, slides_json_rel, html_abs, slides_html_rel = _resolve_slide_display_and_abs_paths(
        resolved_root,
        output_dir,
    )
    default_mode = load_default_mode_from_meta(resolved_root, output_dir)
    bundle_name = load_bundle_filename_from_meta(resolved_root, output_dir) or _BUNDLE_CANDIDATES[0]

    try:
        meta_rel = meta_dir.relative_to(resolved_root).as_posix()
    except ValueError:
        meta_rel = str(meta_dir)

    lines = [
        f"- プロジェクト名: {resolved_root.name}",
        f"- メタ出力ディレクトリ: {meta_rel}",
        f"- スライドデータJSON: {slides_json_rel} ({_summarize_existing_slides_json(json_abs)})",
        f"- スライド閲覧・編集HTML: {slides_html_rel} ({'生成済み' if html_abs.is_file() else '未生成'})",
        f"- 設定初期モード: {default_mode} / 要約バンドル名: {bundle_name}",
    ]
    return "\n".join(lines)

def build_slide_project_overview(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    summary_text: Optional[str] = None,
    include_files: bool = True,
    bundle_format: str = "txt",
    policy_path: Optional[Path] = None,
) -> str:
    """ai_metaメタ情報とプロジェクト構成・要約コンテキストを連結したプロジェクト概要を生成する。"""
    resolved_root = project_root.resolve()
    meta_overview = extract_ai_meta_overview(resolved_root, output_dir=output_dir)
    context_text = (summary_text or "").strip()
    if not context_text:
        context_text = _read_existing_bundle_text(resolved_root, output_dir).strip()
    if not context_text:
        try:
            context_text = build_directory_index_text(
                resolved_root,
                include_files=include_files,
                bundle_format=bundle_format,
                custom_policy_path=policy_path,
            ).strip()
        except (OSError, ValueError, RuntimeError):
            context_text = f"プロジェクトルート: {resolved_root.name}"

    json_abs, slides_json_rel, _, _ = _resolve_slide_display_and_abs_paths(
        resolved_root,
        output_dir,
    )
    existing_slide_section = _build_existing_slides_data_section(json_abs, slides_json_rel)
    sections = [
        f"[ai_meta メタ情報]\n{meta_overview}",
        f"[プロジェクト構成・要約コンテキスト]\n{context_text}",
    ]
    if existing_slide_section:
        sections.append(existing_slide_section)
    return "\n\n".join(sections)

def build_slide_combined_prompt(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    summary_text: Optional[str] = None,
    ensure_files: bool = True,
    ensure_json: bool = False,
    include_files: bool = True,
    bundle_format: str = "txt",
    policy_path: Optional[Path] = None,
) -> SlideCombinedPromptResult:
    """閲覧HTML生成等を担保しつつプロジェクト概要付きスライド作成プロンプトを組み立てる（JSONは明示指定時のみ生成）。"""
    resolved_root = project_root.resolve()
    studio_result: Optional[SlideStudioFilesResult] = None
    if ensure_files or ensure_json:
        try:
            studio_result = ensure_slide_studio_files(
                resolved_root,
                output_dir,
                ensure_json=ensure_json,
                ensure_html=ensure_files,
            )
        except (OSError, ValueError) as e:
            print(f"⚠ スライドスタジオファイルの自動生成に失敗しました: {e}", file=sys.stderr)

    if studio_result is not None:
        slides_json_rel = studio_result.json_rel_path
        slides_html_rel = studio_result.html_rel_path
    else:
        _, slides_json_rel, _, slides_html_rel = _resolve_slide_display_and_abs_paths(
            resolved_root,
            output_dir,
        )

    overview_text = build_slide_project_overview(
        resolved_root,
        output_dir=output_dir,
        summary_text=summary_text,
        include_files=include_files,
        bundle_format=bundle_format,
        policy_path=policy_path,
    )
    base_prompt_text = load_slide_prompt(
        resolved_root,
        output_dir=output_dir,
        project_overview=None,
        slides_json_rel_path=slides_json_rel,
        slides_html_rel_path=slides_html_rel,
    )
    combined_text = load_slide_prompt(
        resolved_root,
        output_dir=output_dir,
        project_overview=overview_text,
        slides_json_rel_path=slides_json_rel,
        slides_html_rel_path=slides_html_rel,
    )
    return SlideCombinedPromptResult(
        base_prompt_text=base_prompt_text,
        overview_text=overview_text,
        combined_text=combined_text,
        slides_json_rel_path=slides_json_rel,
        slides_html_rel_path=slides_html_rel,
        studio_result=studio_result,
    )
