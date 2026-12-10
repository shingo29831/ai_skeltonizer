"""Module: @role: ai_meta設定ファイル群からのデフォルト設定生成およびバンドル・階層整理・自動タブ上限設定の読込を担当する。"""
import json
import re
import sys
from pathlib import Path
from typing import List, Optional, Set, Tuple

from .bloat_config import load_bloat_config_from_meta
from .command_config import (
    load_static_analysis_command_from_meta,
    load_test_command_from_meta,
)
from .two_stage_config import (
    DEFAULT_INDEX_INCLUDE_FILES,
    DEFAULT_SCOPE_INCLUDE_DEPS,
    DEFAULT_TWO_STAGE_MIN_TOKENS,
)
from .version_config import (
    DEFAULT_AUTO_VERSION_ENABLED,
    DEFAULT_VERSION_FILE_PATH,
)
from .write_path_policy_loader import (
    WRITE_PATHS_SAMPLE_FILENAME,
    iter_meta_config_files as _iter_meta_config_files,
)

DEFAULT_PATCH_HANDOFF_MAX_TABS = 1
DEFAULT_ORGANIZE_MAX_FILES = 10
DEFAULT_SLIDES_JSON_REL_PATH = "slides/slides.json"
DEFAULT_SLIDES_HTML_REL_PATH = "ai_meta/presentation.html"
DEFAULT_SUMMARY_CACHE_DIR_NAME = "summary_cache"

DEFAULT_SUMMARY_CACHE_FILENAME = "summary_cache.json"

DEFAULT_PENDING_TASKS_DIR_NAME = "pending_tasks"

DEFAULT_PENDING_TASK_FILENAME = "active_task.json"
DEFAULT_SUMMARY_CACHE_REL_PATH = f"{DEFAULT_SUMMARY_CACHE_DIR_NAME}/{DEFAULT_SUMMARY_CACHE_FILENAME}"
_SLIDES_JSON_PATH_KEYS = ("slides_json_path", "slide_json_path", "slides_data_path")
_SLIDES_HTML_PATH_KEYS = ("slides_html_path", "slide_html_path", "presentation_html_path")
_ORGANIZE_MAX_FILES_KEYS = (
    "organize_max_files",
    "hierarchy_max_files",
    "dir_max_files",
    "max_files_per_dir",
)
_PATCH_HANDOFF_MAX_TABS_KEYS = (
    "patch_handoff_max_tabs",
    "handoff_max_tabs",
    "auto_handoff_max_tabs",
    "auto_tab_limit",
    "max_auto_tabs",
    "patch_auto_tab_limit",
    "max_handoff_tabs",
)

def ensure_default_config_file(output_dir: Path, project_root: Path) -> Optional[Path]:
    """ai_meta内に設定ファイルが存在しない場合、デフォルトのconfig.jsonを安全に自動生成する"""
    # なぜ必要か: 既に何らかの設定ファイルが存在する場合は上書き破壊を防止するため
    existing_cmd = load_test_command_from_meta(project_root, output_dir)
    existing_static_cmd = load_static_analysis_command_from_meta(project_root, output_dir)
    config_path = output_dir / "config.json"
    if (
        existing_cmd is not None
        or existing_static_cmd is not None
        or config_path.exists()
        or any(_iter_meta_config_files(project_root, output_dir))
    ):
        return None

    try:
        output_dir.mkdir(parents=True, exist_ok=True)
        config_data = {
            "bundle_filename": "architecture_bundle.txt",
            "test_command": [],
            "static_analysis_command": [],
            "exclude_paths": [],
            "write_paths_mode": "auto",
            "allowed_write_paths": [],
            "denied_write_paths": [],
            "patch_handoff_max_tabs": DEFAULT_PATCH_HANDOFF_MAX_TABS,
            "two_stage_enabled": True,
            "two_stage_min_tokens": DEFAULT_TWO_STAGE_MIN_TOKENS,
            "index_include_files": DEFAULT_INDEX_INCLUDE_FILES,
            "scope_include_deps": DEFAULT_SCOPE_INCLUDE_DEPS,
            "auto_version_enabled": DEFAULT_AUTO_VERSION_ENABLED,
            "version_file_path": DEFAULT_VERSION_FILE_PATH,
            "description": (
                "test_command には aiskel apply (-e / -T) 実行後に自動実行されるテスト・検証コマンド、"
                "static_analysis_command には aiskel a 適用後に自動実行される静的コード解析(構文・型・Lintチェック等)コマンドを記述してください "
                "(配列または改行で複数指定可)。static_analysis_command が失敗した場合は変更を自動で元に戻しエラー内容をプロンプトへ追記します。"
                f"書き込み可能パスの指定方法は同フォルダの {WRITE_PATHS_SAMPLE_FILENAME} を参照してください"
            ),
        }
        config_path.write_text(json.dumps(config_data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        return config_path
    except Exception as e:
        print(f"⚠ 設定ファイルの自動生成に失敗しました: {e}", file=sys.stderr)
        return None

def load_bundle_filename_from_meta(project_root: Path, output_dir: Optional[Path] = None) -> Optional[str]:
    """ai_metaディレクトリ等の設定ファイルからバンドル出力ファイル名を取得する"""
    meta_dirs = []
    if output_dir:
        meta_dirs.append(output_dir)
    meta_dirs.extend([
        project_root / "ai_meta",
        project_root / ".ai_meta",
    ])

    checked_dirs: List[Path] = []
    for d in meta_dirs:
        try:
            resolved = d.resolve()
            if resolved not in checked_dirs and resolved.exists() and resolved.is_dir():
                checked_dirs.append(resolved)
        except OSError:
            continue

    candidate_files = (
        "config.json",
        "settings.json",
        "aiskel.json",
        "aiskel_config.json",
        ".aiskelrc.json",
        ".aiskelrc",
        "config.toml",
        "settings.toml",
        "config.yaml",
        "config.yml",
        "settings.yaml",
        "settings.yml",
        "config.ini",
        "settings.ini",
    )
    priority_keys = ("bundle_filename", "bundle_name", "bundle_file", "architecture_bundle_filename")

    for d in checked_dirs:
        for fname in candidate_files:
            target = d / fname
            if not target.is_file():
                continue
            try:
                content = target.read_text(encoding="utf-8").strip()
            except Exception:
                continue
            if not content:
                continue

            if target.suffix.lower() == ".json" or content.startswith("{"):
                try:
                    data = json.loads(content)
                    if isinstance(data, dict):
                        for k in priority_keys:
                            if k in data and isinstance(data[k], str) and data[k].strip():
                                return data[k].strip()
                except Exception:
                    pass

            pattern = re.compile(
                r'^[ \t]*(?:bundle_filename|bundle_name|bundle_file|architecture_bundle_filename)[ \t]*[:=][ \t]*["\']?(.*?)["\']?[ \t]*$',
                re.MULTILINE | re.IGNORECASE,
            )
            m = pattern.search(content)
            if m and m.group(1).strip():
                return m.group(1).strip()

    return None

def load_organize_config_from_meta(
    project_root: Path, output_dir: Optional[Path] = None
) -> Tuple[Optional[int], Set[str]]:
    """ai_meta等の設定ファイルから階層整理の対象閾値(同一階層ファイル数)および除外パスを取得する"""
    _, _, exclude_paths = load_bloat_config_from_meta(project_root, output_dir)
    max_files: Optional[int] = None

    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            content = target.read_text(encoding="utf-8").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    for k in _ORGANIZE_MAX_FILES_KEYS:
                        if k in data:
                            val = data[k]
                            if isinstance(val, int) and not isinstance(val, bool) and val > 0:
                                max_files = val
                                break
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        for k in _ORGANIZE_MAX_FILES_KEYS:
            pattern = re.compile(
                rf"^[ \t]*{re.escape(k)}[ \t]*[:=][ \t]*([\"']?)(\d+)\1[ \t]*(?:[#;].*)?$",
                re.MULTILINE | re.IGNORECASE,
            )
            m = pattern.search(content)
            if m:
                try:
                    parsed = int(m.group(2))
                    if parsed > 0:
                        max_files = parsed
                        break
                except ValueError:
                    pass

    return max_files, exclude_paths

def load_patch_handoff_max_tabs_from_meta(
    project_root: Path, output_dir: Optional[Path] = None
) -> Optional[int]:
    """ai_meta等の設定ファイルからパッチ検知時の新規タブ自動作成上限回数を取得する"""
    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            content = target.read_text(encoding="utf-8").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    for k in _PATCH_HANDOFF_MAX_TABS_KEYS:
                        if k in data:
                            val = data[k]
                            if isinstance(val, int) and not isinstance(val, bool):
                                return max(0, val)
                continue
            except Exception:
                # 明示的な.jsonファイルが構文不正の場合にテキスト正規表現へ誤フォールバックしない
                if target.suffix.lower() == ".json":
                    continue

        for k in _PATCH_HANDOFF_MAX_TABS_KEYS:
            pattern = re.compile(
                rf"^[ \t]*{re.escape(k)}[ \t]*[:=][ \t]*([\"']?)(-?\d+)\1[ \t]*(?:[#;].*)?$",
                re.MULTILINE | re.IGNORECASE,
            )
            m = pattern.search(content)
            if m:
                try:
                    return max(0, int(m.group(2)))
                except ValueError:
                    pass

    return None

def _normalize_meta_rel_path(raw_path: object, default_path: str) -> str:
    if not isinstance(raw_path, str):
        return default_path
    cleaned = raw_path.strip().replace("\\", "/")
    if not cleaned or cleaned.startswith("/") or (len(cleaned) >= 2 and cleaned[1] == ":"):
        return default_path
    if any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in cleaned):
        return default_path
    parts = [part for part in cleaned.split("/") if part and part != "."]
    if not parts or any(part == ".." for part in parts):
        return default_path
    return "/".join(parts)

def resolve_meta_output_dir(project_root: Path, output_dir: Optional[Path] = None) -> Path:
    """スライド関連ファイルやメタ設定を配置する出力ディレクトリを解決する。"""
    if output_dir is not None:
        return output_dir.resolve()
    resolved_root = project_root.resolve()
    hidden_meta = resolved_root / ".ai_meta"
    default_meta = resolved_root / "ai_meta"
    if not default_meta.exists() and hidden_meta.is_dir():
        return hidden_meta
    return default_meta

def load_slide_paths_from_meta(
    project_root: Path, output_dir: Optional[Path] = None
) -> Tuple[str, str]:
    """ai_meta設定ファイル群からスライドJSONおよびビューアHTMLの相対パスを取得する。"""
    json_rel: Optional[str] = None
    html_rel: Optional[str] = None

    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            content = target.read_text(encoding="utf-8").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    if json_rel is None:
                        for key in _SLIDES_JSON_PATH_KEYS:
                            if isinstance(data.get(key), str) and data[key].strip():
                                json_rel = _normalize_meta_rel_path(data[key], DEFAULT_SLIDES_JSON_REL_PATH)
                                break
                    if html_rel is None:
                        for key in _SLIDES_HTML_PATH_KEYS:
                            if isinstance(data.get(key), str) and data[key].strip():
                                html_rel = _normalize_meta_rel_path(data[key], DEFAULT_SLIDES_HTML_REL_PATH)
                                break
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if json_rel is None:
            for key in _SLIDES_JSON_PATH_KEYS:
                pattern = re.compile(
                    rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*[\"']?([^\r\n\"'#;]+)[\"']?",
                    re.MULTILINE | re.IGNORECASE,
                )
                match = pattern.search(content)
                if match:
                    json_rel = _normalize_meta_rel_path(match.group(1), DEFAULT_SLIDES_JSON_REL_PATH)
                    break

        if html_rel is None:
            for key in _SLIDES_HTML_PATH_KEYS:
                pattern = re.compile(
                    rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*[\"']?([^\r\n\"'#;]+)[\"']?",
                    re.MULTILINE | re.IGNORECASE,
                )
                match = pattern.search(content)
                if match:
                    html_rel = _normalize_meta_rel_path(match.group(1), DEFAULT_SLIDES_HTML_REL_PATH)
                    break

        if json_rel is not None and html_rel is not None:
            break

    return (
        json_rel or DEFAULT_SLIDES_JSON_REL_PATH,
        html_rel or DEFAULT_SLIDES_HTML_REL_PATH,
    )

def resolve_summary_cache_dir(
    project_root: Path, output_dir: Optional[Path] = None
) -> Path:
    """ai_meta配下の要約キャッシュ専用ディレクトリパスを解決する。"""
    return resolve_meta_output_dir(project_root, output_dir) / DEFAULT_SUMMARY_CACHE_DIR_NAME

def resolve_summary_cache_file(
    project_root: Path,
    output_dir: Optional[Path] = None,
    filename: Optional[str] = None,
) -> Path:
    """ai_meta配下の要約キャッシュ保存ファイルパスを解決する。"""
    raw_name = filename.strip() if isinstance(filename, str) and filename.strip() else DEFAULT_SUMMARY_CACHE_FILENAME
    safe_name = _normalize_meta_rel_path(raw_name, DEFAULT_SUMMARY_CACHE_FILENAME)
    return resolve_summary_cache_dir(project_root, output_dir) / safe_name

def resolve_pending_tasks_dir(
    project_root: Path, output_dir: Optional[Path] = None
) -> Path:
    """ai_meta配下の未完了タスク一時ファイル用ディレクトリパスを解決する。"""
    return resolve_meta_output_dir(project_root, output_dir) / DEFAULT_PENDING_TASKS_DIR_NAME

def resolve_pending_task_file(
    project_root: Path,
    output_dir: Optional[Path] = None,
    filename: Optional[str] = None,
) -> Path:
    """ai_meta配下の未完了タスク一時ファイルパスを解決する。"""
    raw_name = filename.strip() if isinstance(filename, str) and filename.strip() else DEFAULT_PENDING_TASK_FILENAME
    safe_name = _normalize_meta_rel_path(raw_name, DEFAULT_PENDING_TASK_FILENAME)
    return resolve_pending_tasks_dir(project_root, output_dir) / safe_name
