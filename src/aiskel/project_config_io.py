"""Module: @role: プロジェクト設定(config.json)のスキーマ定義・検証・読込および排他アトミック保存を担当する。"""
import copy
import json
from pathlib import Path
import threading
from typing import Any, Dict, List, Mapping, Optional

from .core.bloat_detector import (
    DEFAULT_BLOAT_MAX_CHARS,
    DEFAULT_BLOAT_MAX_LINES,
)
from .meta_config import (
    DEFAULT_ORGANIZE_MAX_FILES,
    DEFAULT_PATCH_HANDOFF_MAX_TABS,
    DEFAULT_SLIDES_HTML_REL_PATH,
    DEFAULT_SLIDES_JSON_REL_PATH,
)
from .mode_config import DEFAULT_APP_MODE, SUPPORTED_APP_MODES
from .two_stage_config import (
    DEFAULT_INDEX_INCLUDE_FILES,
    DEFAULT_SCOPE_INCLUDE_DEPS,
    DEFAULT_TWO_STAGE_MIN_TOKENS,
)
from .version_config import (
    AUTO_VERSION_ENABLED_KEY,
    DEFAULT_AUTO_VERSION_ENABLED,
    DEFAULT_VERSION_FILE_PATH,
    VERSION_FILE_PATH_KEY,
    _write_text_atomic,
    resolve_meta_config_write_path,
    validate_version_file_path,
)
from .write_path_policy import WritePathMode

_CONFIG_WRITE_LOCK = threading.Lock()
_PROJECT_RELATIVE_PATH_KEYS = ("slides_json_path", "slides_html_path")

WRITE_PATHS_MODE_CHOICES: List[str] = [mode.value for mode in WritePathMode]

PROJECT_CONFIG_SCHEMA: List[Dict[str, Any]] = [
    {
        "key": "bundle_filename",
        "type": "string",
        "default": "architecture_bundle.txt",
        "category": "bundle",
        "label": "バンドル出力ファイル名",
        "description": "ai_meta 配下に出力するアーキテクチャバンドルのファイル名",
    },
    {
        "key": "write_paths_mode",
        "type": "select",
        "default": "auto",
        "choices": WRITE_PATHS_MODE_CHOICES,
        "category": "write_policy",
        "label": "書き込みパスポリシーモード",
        "description": "パッチ適用時の書き込み許可制御モード",
    },
    {
        "key": "allowed_write_paths",
        "type": "string_list",
        "default": [],
        "category": "write_policy",
        "label": "書き込み許可パス (whitelist)",
        "description": "書き込みを許可する相対パスまたはGlobパターン一覧",
    },
    {
        "key": "denied_write_paths",
        "type": "string_list",
        "default": [],
        "category": "write_policy",
        "label": "書き込み禁止パス (blacklist)",
        "description": "書き込みを禁止する相対パスまたはGlobパターン一覧",
    },
    {
        "key": "exclude_paths",
        "type": "string_list",
        "default": [],
        "category": "bundle",
        "label": "除外パス",
        "description": "解析・肥大化検査から除外する相対パスまたはGlobパターン一覧",
    },
    {
        "key": "test_command",
        "type": "string_list",
        "default": [],
        "category": "commands",
        "label": "テストコマンド",
        "description": "aiskel apply (-e / -T) 後に自動実行するテストコマンド一覧",
    },
    {
        "key": "static_analysis_command",
        "type": "string_list",
        "default": [],
        "category": "commands",
        "label": "静的解析コマンド",
        "description": "aiskel a 適用後に自動実行する構文・型・Lintチェックコマンド一覧",
    },
    {
        "key": "patch_handoff_max_tabs",
        "type": "integer",
        "default": DEFAULT_PATCH_HANDOFF_MAX_TABS,
        "min": 0,
        "max": 999,
        "category": "handoff",
        "label": "パッチ検知時の自動新タブ上限",
        "description": "パッチ適用後に自動で新規タブを開く上限回数 (0で無効)",
    },
    {
        "key": "two_stage_enabled",
        "type": "boolean",
        "default": True,
        "category": "two_stage",
        "label": "2段階コンテキスト探索を有効化",
        "description": "軽量インデックス送信後に必要範囲のみ展開する2段階探索を有効にする",
    },
    {
        "key": "two_stage_min_tokens",
        "type": "integer",
        "default": DEFAULT_TWO_STAGE_MIN_TOKENS,
        "min": 0,
        "max": 1000000,
        "category": "two_stage",
        "label": "2段階探索の最小トークン閾値",
        "description": "このトークン数以上の場合に2段階コンテキスト探索を使用する",
    },
    {
        "key": "index_include_files",
        "type": "boolean",
        "default": DEFAULT_INDEX_INCLUDE_FILES,
        "category": "two_stage",
        "label": "インデックスにファイル一覧を含める",
        "description": "1段階目の軽量インデックスへプロジェクトファイル一覧を含める",
    },
    {
        "key": "scope_include_deps",
        "type": "boolean",
        "default": DEFAULT_SCOPE_INCLUDE_DEPS,
        "category": "two_stage",
        "label": "スコープ抽出時に依存ファイルを含める",
        "description": "2段階目のスコープ抽出で直接依存ファイルを自動同梱する",
    },
    {
        "key": AUTO_VERSION_ENABLED_KEY,
        "type": "boolean",
        "default": DEFAULT_AUTO_VERSION_ENABLED,
        "category": "version",
        "label": "自動バージョン管理を有効化",
        "description": "コミット・適用時にバージョン番号を自動更新する",
    },
    {
        "key": VERSION_FILE_PATH_KEY,
        "type": "string",
        "default": DEFAULT_VERSION_FILE_PATH,
        "category": "version",
        "label": "バージョン管理ファイルパス",
        "description": "バージョン番号を保存するプロジェクトルート配下の相対ファイルパス",
    },
    {
        "key": "default_mode",
        "type": "select",
        "default": DEFAULT_APP_MODE,
        "choices": list(SUPPORTED_APP_MODES),
        "category": "general",
        "label": "デフォルト動作モード",
        "description": "起動時の初期動作モード (coding / slide)",
    },
    {
        "key": "bloat_max_lines",
        "type": "integer",
        "default": DEFAULT_BLOAT_MAX_LINES,
        "min": 1,
        "max": 100000,
        "category": "organize",
        "label": "肥大化判定の最大行数",
        "description": "この行数以上のファイルを自動分割対象として検出する",
    },
    {
        "key": "bloat_max_chars",
        "type": "integer",
        "default": DEFAULT_BLOAT_MAX_CHARS,
        "min": 1,
        "max": 10000000,
        "category": "organize",
        "label": "肥大化判定の最大文字数",
        "description": "この文字数以上のファイルを自動分割対象として検出する",
    },
    {
        "key": "organize_max_files",
        "type": "integer",
        "default": DEFAULT_ORGANIZE_MAX_FILES,
        "min": 1,
        "max": 1000,
        "category": "organize",
        "label": "階層整理の同一ディレクトリ上限ファイル数",
        "description": "この件数を超えるディレクトリを階層整理対象として検出する",
    },
    {
        "key": "slides_json_path",
        "type": "string",
        "default": DEFAULT_SLIDES_JSON_REL_PATH,
        "category": "slide",
        "label": "スライドJSONパス",
        "description": "スライドデータJSONのプロジェクトルート基準相対パス",
    },
    {
        "key": "slides_html_path",
        "type": "string",
        "default": DEFAULT_SLIDES_HTML_REL_PATH,
        "category": "slide",
        "label": "スライドHTMLパス",
        "description": "スライドビューアHTMLのプロジェクトルート基準相対パス",
    },
]

_PROJECT_CONFIG_SCHEMA_BY_KEY: Dict[str, Dict[str, Any]] = {
    item["key"]: item for item in PROJECT_CONFIG_SCHEMA
}

DEFAULT_PROJECT_CONFIG: Dict[str, Any] = {
    item["key"]: (list(item["default"]) if isinstance(item["default"], list) else item["default"])
    for item in PROJECT_CONFIG_SCHEMA
}

def _has_control_chars(text: str) -> bool:
    return any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in text)

def _copy_default_project_config() -> Dict[str, Any]:
    return {
        k: (list(v) if isinstance(v, list) else v)
        for k, v in DEFAULT_PROJECT_CONFIG.items()
    }

def _validate_bundle_filename(cleaned: str) -> str:
    if "/" in cleaned or "\\" in cleaned or cleaned in (".", "..") or ".." in cleaned:
        raise ValueError("設定項目 'bundle_filename' にはパス区切りや '..' を含められません")
    return cleaned

def _validate_project_relative_path(
    key: str,
    cleaned: str,
    project_root: Optional[Path] = None,
) -> str:
    normalized = cleaned.replace("\\", "/")
    path_obj = Path(normalized)
    if path_obj.is_absolute() or normalized.startswith("/") or (len(normalized) >= 2 and normalized[1] == ":"):
        raise ValueError(f"設定項目 '{key}' はプロジェクトルート基準の相対パスで指定してください")
    if ".." in path_obj.parts:
        raise ValueError(f"設定項目 '{key}' に '..' は使用できません")
    if project_root is not None:
        resolved_root = project_root.resolve()
        resolved_target = (resolved_root / path_obj).resolve()
        try:
            resolved_target.relative_to(resolved_root)
        except ValueError as exc:
            raise ValueError(
                f"設定項目 '{key}' はプロジェクトルート配下のパスで指定してください"
            ) from exc
    return path_obj.as_posix()

def validate_project_config_updates(
    updates: Mapping[str, Any],
    *,
    project_root: Optional[Path] = None,
) -> Dict[str, Any]:
    """config.json 更新ペイロードの型・値域・選択肢を検証して正規化辞書を返す。"""
    if not isinstance(updates, Mapping):
        raise ValueError("設定データはJSONオブジェクトで指定してください")

    validated: Dict[str, Any] = {}
    for raw_key, value in updates.items():
        if not isinstance(raw_key, str) or not raw_key.strip():
            raise ValueError("設定キーは空でない文字列で指定してください")
        key = raw_key.strip()
        spec = _PROJECT_CONFIG_SCHEMA_BY_KEY.get(key)
        if spec is None:
            # 既知スキーマ外のキー(description等)はJSONシリアライズ可能であれば保持する
            try:
                json.dumps(value, ensure_ascii=False)
            except (TypeError, ValueError) as exc:
                raise ValueError(f"設定項目 '{key}' の値がJSONとしてシリアライズできません") from exc
            validated[key] = value
            continue

        field_type = spec["type"]
        if field_type == "boolean":
            if not isinstance(value, bool):
                raise ValueError(f"設定項目 '{key}' は真偽値 (true/false) で指定してください")
            validated[key] = value
        elif field_type == "integer":
            if not isinstance(value, int) or isinstance(value, bool):
                raise ValueError(f"設定項目 '{key}' は整数で指定してください")
            min_val = spec.get("min")
            max_val = spec.get("max")
            if min_val is not None and value < min_val:
                raise ValueError(f"設定項目 '{key}' は {min_val} 以上で指定してください")
            if max_val is not None and value > max_val:
                raise ValueError(f"設定項目 '{key}' は {max_val} 以下で指定してください")
            validated[key] = value
        elif field_type == "select":
            if not isinstance(value, str):
                raise ValueError(f"設定項目 '{key}' は文字列で指定してください")
            normalized = value.strip().lower()
            choices = spec.get("choices", [])
            if normalized not in choices:
                raise ValueError(
                    f"設定項目 '{key}' は次のいずれかで指定してください: {', '.join(choices)}"
                )
            validated[key] = normalized
        elif field_type == "string":
            if not isinstance(value, str):
                raise ValueError(f"設定項目 '{key}' は文字列で指定してください")
            cleaned = value.strip()
            if not cleaned:
                raise ValueError(f"設定項目 '{key}' は空にできません")
            if _has_control_chars(cleaned):
                raise ValueError(f"設定項目 '{key}' に制御文字は使用できません")
            if key == VERSION_FILE_PATH_KEY:
                cleaned = validate_version_file_path(cleaned, project_root=project_root)
            elif key == "bundle_filename":
                cleaned = _validate_bundle_filename(cleaned)
            elif key in _PROJECT_RELATIVE_PATH_KEYS:
                cleaned = _validate_project_relative_path(key, cleaned, project_root=project_root)
            validated[key] = cleaned
        elif field_type == "string_list":
            if not isinstance(value, list):
                raise ValueError(f"設定項目 '{key}' は文字列の配列で指定してください")
            cleaned_items: List[str] = []
            for idx, item in enumerate(value):
                if not isinstance(item, str):
                    raise ValueError(f"設定項目 '{key}[{idx}]' は文字列で指定してください")
                if _has_control_chars(item):
                    raise ValueError(f"設定項目 '{key}[{idx}]' に制御文字は使用できません")
                stripped = item.strip()
                if stripped:
                    cleaned_items.append(stripped)
            validated[key] = cleaned_items
        else:
            validated[key] = value

    return validated

def _read_existing_config_dict(config_path: Path, *, for_update: bool = False) -> Dict[str, Any]:
    raw_text = config_path.read_text(encoding="utf-8").strip()
    if not raw_text:
        return {}
    suffix = "なため更新できません" if for_update else ""
    try:
        loaded = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"設定ファイルのJSON構文が不正{suffix}: {config_path} ({exc})"
            if for_update
            else f"設定ファイルのJSON構文が不正です: {config_path} ({exc})"
        ) from exc
    if not isinstance(loaded, dict):
        raise ValueError(
            f"設定ファイルのルートがJSONオブジェクトではないため更新できません: {config_path}"
            if for_update
            else f"設定ファイルのルートがJSONオブジェクトではありません: {config_path}"
        )
    return loaded

def load_project_config_json(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """プロジェクトの config.json の現在値・デフォルト値・スキーマ情報を読み込む。"""
    config_path = resolve_meta_config_write_path(project_root, output_dir)
    raw_data: Dict[str, Any] = {}
    exists = config_path.is_file()
    if exists:
        raw_data = _read_existing_config_dict(config_path, for_update=False)

    defaults = _copy_default_project_config()
    effective = dict(defaults)
    effective.update(raw_data)

    try:
        rel_config_path = config_path.resolve().relative_to(project_root.resolve()).as_posix()
    except ValueError:
        rel_config_path = str(config_path)

    return {
        "config": effective,
        "raw": raw_data,
        "defaults": defaults,
        "schema": copy.deepcopy(PROJECT_CONFIG_SCHEMA),
        "config_path": rel_config_path,
        "exists": exists,
    }

def save_project_config_json(
    project_root: Path,
    updates: Mapping[str, Any],
    *,
    replace: bool = False,
    output_dir: Optional[Path] = None,
) -> Dict[str, Any]:
    """config.json への更新内容を検証し、排他かつアトミックに保存して最新設定情報を返す。"""
    validated = validate_project_config_updates(updates, project_root=project_root)
    config_path = resolve_meta_config_write_path(project_root, output_dir)

    # 並行POST時のロストアップデートを防ぐため read-modify-write 全体を直列化する
    with _CONFIG_WRITE_LOCK:
        if replace:
            next_data: Dict[str, Any] = dict(validated)
        else:
            existing_data: Dict[str, Any] = {}
            if config_path.is_file():
                existing_data = _read_existing_config_dict(config_path, for_update=True)
            next_data = dict(existing_data)
            next_data.update(validated)

        _write_text_atomic(
            config_path,
            json.dumps(next_data, indent=2, ensure_ascii=False) + "\n",
        )
        return load_project_config_json(project_root, output_dir=output_dir)
