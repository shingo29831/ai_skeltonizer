"""Module: @role: ai_metaディレクトリへのスライド閲覧・編集HTMLおよびslides.json生成・検証を担当する。"""
import json
import os
from dataclasses import dataclass
from pathlib import Path, PurePosixPath
from typing import Any, Dict, Optional, Tuple

from ..meta_config import (
    DEFAULT_SLIDES_HTML_REL_PATH,
    DEFAULT_SLIDES_JSON_REL_PATH,
    load_slide_paths_from_meta,
    resolve_meta_output_dir,
)
from .slide_studio_template import build_default_slides_data, render_slide_studio_html

DEFAULT_SLIDES_JSON_FILENAME: str = PurePosixPath(DEFAULT_SLIDES_JSON_REL_PATH).name
DEFAULT_SLIDES_HTML_FILENAME: str = PurePosixPath(DEFAULT_SLIDES_HTML_REL_PATH).name
SUPPORTED_ELEMENT_KINDS: Tuple[str, ...] = (
    "heading",
    "text",
    "callout",
    "bullets",
    "code",
    "chart",
    "image",
    "svg",
)

@dataclass(frozen=True)
class SlideStudioFilesResult:
    """スライドHTMLおよびJSON生成結果を保持する。"""

    html_path: Path
    json_path: Path
    html_created: bool
    json_created: bool
    html_rel_path: str
    json_rel_path: str

    def to_dict(self) -> Dict[str, Any]:
        return {
            "html_path": str(self.html_path),
            "json_path": str(self.json_path),
            "html_created": self.html_created,
            "json_created": self.json_created,
            "html_rel_path": self.html_rel_path,
            "json_rel_path": self.json_rel_path,
        }

def _normalize_relative_subpath(raw_path: str, default_path: str) -> PurePosixPath:
    if not isinstance(raw_path, str):
        raise ValueError("スライド関連ファイルパスは文字列で指定してください")
    cleaned = raw_path.strip().replace("\\", "/")
    if not cleaned:
        cleaned = default_path
    if any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in cleaned):
        raise ValueError("スライド関連ファイルパスに制御文字を含めることはできません")
    if cleaned.startswith("/") or (len(cleaned) >= 2 and cleaned[1] == ":"):
        raise ValueError("スライド関連ファイルパスは相対パスで指定してください")
    parts = [part for part in cleaned.split("/") if part and part != "."]
    if not parts or any(part == ".." for part in parts):
        raise ValueError("スライド関連ファイルパスに不正な相対指定が含まれています")
    return PurePosixPath(*parts)

def _resolve_target_path(
    project_root: Path,
    output_dir: Optional[Path],
    rel_path: str,
    default_rel_path: str,
) -> Tuple[Path, str]:
    resolved_root = project_root.resolve()
    posix_rel = _normalize_relative_subpath(rel_path, default_rel_path)
    parts = posix_rel.parts
    is_meta_prefixed = len(parts) > 1 and parts[0] in ("ai_meta", ".ai_meta")

    # ai_meta外のパスはoutput_dir(ai_meta)配下へ強制吸収させずプロジェクトルート基準で配置する
    if is_meta_prefixed:
        base_dir = output_dir.resolve() if output_dir is not None else resolve_meta_output_dir(resolved_root, None)
        target = base_dir.joinpath(*parts[1:]).resolve()
        if target != base_dir and base_dir not in target.parents:
            raise ValueError("出力パスがメタ出力ディレクトリの範囲外です")
        try:
            display_rel = target.relative_to(resolved_root).as_posix()
        except ValueError:
            display_rel = posix_rel.as_posix()
        return target, display_rel

    target = resolved_root.joinpath(*parts).resolve()
    if target != resolved_root and resolved_root not in target.parents:
        raise ValueError("出力パスがプロジェクトルート外です")
    return target, target.relative_to(resolved_root).as_posix()

def validate_slides_data(raw_data: Any) -> Dict[str, Any]:
    """スライドJSONデータの基本構造を検証・正規化して返す。"""
    if not isinstance(raw_data, dict):
        raise ValueError("slides.json のルートはJSONオブジェクトである必要があります")
    raw_meta = raw_data.get("meta")
    if raw_meta is not None and not isinstance(raw_meta, dict):
        raise ValueError("slides.json の meta はJSONオブジェクトである必要があります")
    raw_theme = raw_data.get("theme")
    if raw_theme is not None and not isinstance(raw_theme, dict):
        raise ValueError("slides.json の theme はJSONオブジェクトである必要があります")
    raw_slides = raw_data.get("slides")
    if not isinstance(raw_slides, list) or not raw_slides:
        raise ValueError("slides.json には1件以上の slides 配列が必要です")

    normalized_slides = []
    for idx, slide in enumerate(raw_slides):
        if not isinstance(slide, dict):
            raise ValueError(f"slides[{idx}] はJSONオブジェクトである必要があります")
        elements = slide.get("elements", [])
        if not isinstance(elements, list):
            raise ValueError(f"slides[{idx}].elements は配列である必要があります")
        norm_elements = []
        for e_idx, el in enumerate(elements):
            if not isinstance(el, dict):
                raise ValueError(f"slides[{idx}].elements[{e_idx}] はJSONオブジェクトである必要があります")
            kind = str(el.get("kind") or "text").strip().lower()
            if kind not in SUPPORTED_ELEMENT_KINDS:
                raise ValueError(f"未対応のスライド要素種別です: {kind}")
            el_copy = dict(el)
            el_copy.setdefault("id", f"el-{idx + 1}-{e_idx + 1}")
            el_copy["kind"] = kind
            norm_elements.append(el_copy)

        slide_copy = dict(slide)
        slide_copy.setdefault("id", f"slide-{idx + 1}")
        slide_copy.setdefault("title", f"Slide {idx + 1}")
        slide_copy.setdefault("bgColor", "#ffffff")
        slide_copy.setdefault("bgSvg", "")
        slide_copy["elements"] = norm_elements
        normalized_slides.append(slide_copy)

    result = dict(raw_data)
    result["version"] = int(raw_data.get("version") or 1)
    result["meta"] = dict(raw_meta or {})
    result["theme"] = dict(raw_theme or {})
    result["slides"] = normalized_slides
    return result

def ensure_slides_json(
    json_path: Path,
    *,
    project_name: Optional[str] = None,
    overwrite: bool = False,
    initial_data: Optional[Dict[str, Any]] = None,
) -> Tuple[Path, bool]:
    """slides.jsonが存在しない場合のみ初期JSONを生成する（既存データは上書きしない）。"""
    # なぜ必要か: ユーザーが編集・蓄積したslides.jsonデータを誤って破壊するのを防ぐため
    if json_path.exists() and not overwrite:
        return json_path, False

    payload = (
        validate_slides_data(initial_data)
        if initial_data is not None
        else build_default_slides_data(project_name=project_name)
    )
    serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    json_path.parent.mkdir(parents=True, exist_ok=True)
    json_path.write_text(serialized, encoding="utf-8")
    return json_path, True

def ensure_slides_html(
    html_path: Path,
    *,
    json_url: str = "./slides.json",
    page_title: str = "Slide Studio",
    fallback_data: Optional[Dict[str, Any]] = None,
    overwrite: bool = False,
) -> Tuple[Path, bool]:
    """スライド閲覧・編集HTMLが存在しない場合（またはoverwrite=True時）に生成する。"""
    if html_path.exists() and not overwrite:
        return html_path, False

    rendered = render_slide_studio_html(
        json_url=json_url,
        page_title=page_title,
        fallback_data=fallback_data,
    )
    html_path.parent.mkdir(parents=True, exist_ok=True)
    html_path.write_text(rendered, encoding="utf-8")
    return html_path, True

def _compute_relative_json_url(html_path: Path, json_path: Path) -> str:
    try:
        rel = os.path.relpath(json_path, start=html_path.parent).replace("\\", "/")
    except ValueError:
        return f"./{json_path.name}"
    if not rel.startswith((".", "/")):
        rel = f"./{rel}"
    return rel

def ensure_slide_studio_files(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    json_rel_path: Optional[str] = None,
    html_rel_path: Optional[str] = None,
    overwrite_html: bool = False,
    overwrite_json: bool = False,
    initial_data: Optional[Dict[str, Any]] = None,
    ensure_json: Optional[bool] = None,
    ensure_html: bool = True,
) -> SlideStudioFilesResult:
    """ai_meta等へスライド閲覧・編集HTMLを生成し、明示指定時のみslides.jsonを生成する。"""
    resolved_root = project_root.resolve()
    cfg_json_rel, cfg_html_rel = load_slide_paths_from_meta(resolved_root, output_dir)
    target_json_rel = json_rel_path or cfg_json_rel
    target_html_rel = html_rel_path or cfg_html_rel

    json_path, final_json_rel = _resolve_target_path(
        resolved_root,
        output_dir,
        target_json_rel,
        DEFAULT_SLIDES_JSON_REL_PATH,
    )
    html_path, final_html_rel = _resolve_target_path(
        resolved_root,
        output_dir,
        target_html_rel,
        DEFAULT_SLIDES_HTML_REL_PATH,
    )

    # なぜ必要か: スタジオ表示や参照系処理での./slides事前作成を防ぎ明示生成・保存時のみ作成するため
    should_ensure_json = (
        ensure_json
        if ensure_json is not None
        else (overwrite_json or initial_data is not None)
    )

    project_name = resolved_root.name
    fallback_data = (
        validate_slides_data(initial_data)
        if initial_data is not None
        else build_default_slides_data(project_name=project_name)
    )
    json_created = False
    if should_ensure_json:
        _, json_created = ensure_slides_json(
            json_path,
            project_name=project_name,
            overwrite=overwrite_json,
            initial_data=fallback_data,
        )

    html_created = False
    if ensure_html:
        rel_json_url = _compute_relative_json_url(html_path, json_path)
        _, html_created = ensure_slides_html(
            html_path,
            json_url=rel_json_url,
            page_title=f"{project_name} - Slide Studio",
            fallback_data=fallback_data,
            overwrite=overwrite_html,
        )
    return SlideStudioFilesResult(
        html_path=html_path,
        json_path=json_path,
        html_created=html_created,
        json_created=json_created,
        html_rel_path=final_html_rel,
        json_rel_path=final_json_rel,
    )

def load_slides_data(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    json_rel_path: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """既存のslides.jsonを読み込んで検証する（未存在時はディレクトリを作成せずNoneを返す）。"""
    resolved_root = project_root.resolve()
    cfg_json_rel, _ = load_slide_paths_from_meta(resolved_root, output_dir)
    json_path, _ = _resolve_target_path(
        resolved_root,
        output_dir,
        json_rel_path or cfg_json_rel,
        DEFAULT_SLIDES_JSON_REL_PATH,
    )
    if not json_path.is_file():
        return None
    raw_data = json.loads(json_path.read_text(encoding="utf-8"))
    return validate_slides_data(raw_data)

def save_slides_data(
    project_root: Path,
    slides_data: Dict[str, Any],
    output_dir: Optional[Path] = None,
    *,
    json_rel_path: Optional[str] = None,
    html_rel_path: Optional[str] = None,
    ensure_html: bool = False,
) -> SlideStudioFilesResult:
    """スライドデータを検証し、保存先ディレクトリを作成した上でslides.jsonへ書き込む。"""
    validated_data = validate_slides_data(slides_data)
    return ensure_slide_studio_files(
        project_root,
        output_dir,
        json_rel_path=json_rel_path,
        html_rel_path=html_rel_path,
        overwrite_json=True,
        initial_data=validated_data,
        ensure_json=True,
        ensure_html=ensure_html,
    )
