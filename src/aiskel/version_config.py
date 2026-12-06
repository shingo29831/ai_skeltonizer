"""Module: @role: 自動バージョン管理機能のON/OFFおよびバージョン管理用ファイルパス設定の定義・検証・読込・保存を担当する。"""
from dataclasses import dataclass
import json
import os
from pathlib import Path
import re
import tempfile
from typing import Dict, Optional, Tuple

from .write_path_policy import strip_matching_quotes as _strip_matching_quotes
from .write_path_policy_loader import (
    META_CANDIDATE_CONFIG_FILES,
    _collect_meta_dirs,
    iter_meta_config_files as _iter_meta_config_files,
    tomllib as _tomllib,
)

DEFAULT_AUTO_VERSION_ENABLED: bool = False
DEFAULT_VERSION_FILE_PATH: str = ".aiskel/version.txt"

AUTO_VERSION_ENABLED_KEY: str = "auto_version_enabled"
VERSION_FILE_PATH_KEY: str = "version_file_path"

_AUTO_VERSION_ENABLED_KEYS: Tuple[str, ...] = (
    AUTO_VERSION_ENABLED_KEY,
    "auto_version",
    "enable_auto_version",
    "version_auto_bump",
)
_VERSION_FILE_PATH_KEYS: Tuple[str, ...] = (
    VERSION_FILE_PATH_KEY,
    "auto_version_file",
    "auto_version_path",
    "version_file",
)
_NESTED_ENABLED_KEYS: Tuple[str, ...] = ("enabled", "auto_version_enabled")
_NESTED_PATH_KEYS: Tuple[str, ...] = ("version_file_path", "file_path", "path")
_EMPTY_TEXT_LITERALS = {"", "~", "null", "none"}

@dataclass
class AutoVersionConfig:
    """自動バージョン管理機能の有効状態とバージョン管理用ファイルパス設定を保持する。"""

    enabled: bool = DEFAULT_AUTO_VERSION_ENABLED
    version_file_path: str = DEFAULT_VERSION_FILE_PATH

    def resolve_path(self, project_root: Path) -> Path:
        """プロジェクトルート配下の解決済みバージョン管理用ファイルPathを返す。"""
        return resolve_version_file_path(project_root, self.version_file_path)

    def to_dict(self) -> Dict[str, object]:
        """CLI・HTTP API・設定出力向けの辞書表現を返す。"""
        return {
            "enabled": bool(self.enabled),
            "version_file_path": self.version_file_path,
        }

def _parse_bool_setting(val: object) -> Optional[bool]:
    if isinstance(val, bool):
        return val
    if isinstance(val, str):
        low = val.strip().lower()
        if low in ("true", "1", "yes", "on"):
            return True
        if low in ("false", "0", "no", "off"):
            return False
    return None

def parse_auto_version_enabled(raw_value: object) -> bool:
    """自動バージョン管理の有効フラグを検証・正規化し、不正時はValueErrorを送出する。"""
    parsed = _parse_bool_setting(raw_value)
    if parsed is None:
        raise ValueError(
            "自動バージョン機能の有効/無効は true/false (または on/off) で指定してください"
        )
    return parsed

def _strip_unquoted_inline_comment(text: str) -> str:
    quote: Optional[str] = None
    escaped = False
    for i, ch in enumerate(text):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and quote == '"':
            escaped = True
            continue
        if quote is not None:
            if ch == quote:
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
            continue
        if ch in ("#", ";") and (i == 0 or text[i - 1].isspace()):
            return text[:i].strip()
    return text.strip()

def validate_version_file_path(
    raw_path: object,
    *,
    project_root: Optional[Path] = None,
) -> str:
    """バージョン管理用ファイルの相対パスを正規化・検証し、ルート外参照時はValueErrorを送出する。"""
    if not isinstance(raw_path, str):
        raise ValueError("バージョン管理用ファイルのパスは文字列で指定してください")

    cleaned = raw_path.strip()
    if not cleaned:
        raise ValueError("バージョン管理用ファイルのパスが空です")

    if any(ord(ch) < 32 or ord(ch) == 127 or (0x80 <= ord(ch) <= 0x9F) for ch in cleaned):
        raise ValueError("バージョン管理用ファイルのパスに制御文字は使用できません")

    normalized_raw = cleaned.replace("\\", "/")
    if (
        normalized_raw.startswith("/")
        or (len(normalized_raw) >= 2 and normalized_raw[1] == ":")
        or normalized_raw == "~"
        or normalized_raw.startswith("~/")
        or Path(cleaned).is_absolute()
    ):
        raise ValueError(
            "バージョン管理用ファイルのパスはプロジェクトルート配下の相対パスで指定してください"
        )

    raw_parts = normalized_raw.split("/")
    if normalized_raw.endswith("/") or raw_parts[-1] == ".":
        raise ValueError(
            "バージョン管理用ファイルのパスにはディレクトリではなくファイルパスを指定してください"
        )

    if any(part == ".." for part in raw_parts):
        raise ValueError(
            "バージョン管理用ファイルのパスに上位ディレクトリ参照 ('..') は使用できません"
        )

    parts = [part for part in raw_parts if part and part != "."]
    if not parts:
        raise ValueError("バージョン管理用ファイルのパスが不正です")

    if any(part.lower() == ".git" for part in parts):
        raise ValueError("バージョン管理用ファイルのパスに .git 配下は指定できません")

    normalized = "/".join(parts)
    if project_root is not None:
        # 親シンボリックリンク経由のルート外脱出・.git参照・既存ディレクトリ指定を防止
        resolved_root = project_root.resolve()
        candidate = (resolved_root / Path(*parts)).resolve()
        try:
            resolved_rel = candidate.relative_to(resolved_root)
        except ValueError as exc:
            raise ValueError(
                "バージョン管理用ファイルのパスがプロジェクトルート外を指しています"
            ) from exc
        if candidate == resolved_root:
            raise ValueError(
                "バージョン管理用ファイルのパスにプロジェクトルート自体は指定できません"
            )
        if any(part.lower() == ".git" for part in resolved_rel.parts):
            raise ValueError("バージョン管理用ファイルのパスに .git 配下は指定できません")
        if candidate.exists() and candidate.is_dir():
            raise ValueError(
                "バージョン管理用ファイルのパスに既存ディレクトリは指定できません"
            )

    return normalized

def normalize_version_file_path(
    raw_path: object,
    *,
    default: str = DEFAULT_VERSION_FILE_PATH,
    project_root: Optional[Path] = None,
) -> str:
    """空値時はデフォルトパスへフォールバックしつつバージョン管理用ファイルパスを検証・正規化する。"""
    valid_default = validate_version_file_path(default, project_root=project_root)
    if raw_path is None:
        return valid_default
    if isinstance(raw_path, str) and not raw_path.strip():
        return valid_default
    return validate_version_file_path(raw_path, project_root=project_root)

def resolve_version_file_path(
    project_root: Path,
    version_file_path: Optional[str] = None,
) -> Path:
    """バージョン管理用ファイルの相対パスを検証し、プロジェクトルート配下の解決済みPathを返す。"""
    normalized = normalize_version_file_path(
        version_file_path,
        default=DEFAULT_VERSION_FILE_PATH,
        project_root=project_root,
    )
    return (project_root.resolve() / Path(*normalized.split("/"))).resolve()

def _try_validate_loaded_path(
    raw_path: object,
    project_root: Path,
) -> Optional[str]:
    if not isinstance(raw_path, str):
        return None
    stripped = raw_path.strip()
    if stripped.lower() in _EMPTY_TEXT_LITERALS:
        return None
    try:
        return validate_version_file_path(stripped, project_root=project_root)
    except ValueError:
        return None

def _apply_mapping_settings(
    data: dict,
    cfg: AutoVersionConfig,
    found: Dict[str, bool],
    project_root: Path,
) -> None:
    if not found["enabled"]:
        for key in _AUTO_VERSION_ENABLED_KEYS:
            if key in data and (parsed_b := _parse_bool_setting(data[key])) is not None:
                cfg.enabled = parsed_b
                found["enabled"] = True
                break

    if not found["version_file_path"]:
        for key in _VERSION_FILE_PATH_KEYS:
            if key in data:
                valid_path = _try_validate_loaded_path(data[key], project_root)
                if valid_path is not None:
                    cfg.version_file_path = valid_path
                    found["version_file_path"] = True
                    break

    nested = data.get("auto_version")
    if isinstance(nested, dict):
        if not found["enabled"]:
            for key in _NESTED_ENABLED_KEYS:
                if key in nested and (parsed_b := _parse_bool_setting(nested[key])) is not None:
                    cfg.enabled = parsed_b
                    found["enabled"] = True
                    break
        if not found["version_file_path"]:
            for key in _NESTED_PATH_KEYS:
                if key in nested:
                    valid_path = _try_validate_loaded_path(nested[key], project_root)
                    if valid_path is not None:
                        cfg.version_file_path = valid_path
                        found["version_file_path"] = True
                        break

def load_auto_version_config_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> AutoVersionConfig:
    """ai_meta等の設定ファイルから自動バージョン管理設定を取得する（未設定時は安全なデフォルト値）。"""
    cfg = AutoVersionConfig()
    # 高優先度ファイルで確定した項目が後続ファイルで上書きされないよう個別管理する
    found: Dict[str, bool] = {"enabled": False, "version_file_path": False}

    for target in _iter_meta_config_files(project_root, output_dir):
        if all(found.values()):
            break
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
                    _apply_mapping_settings(data, cfg, found, project_root)
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    _apply_mapping_settings(data, cfg, found, project_root)
                continue
            except Exception:
                continue

        if not found["enabled"]:
            for key in _AUTO_VERSION_ENABLED_KEYS:
                match = re.search(
                    rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*(.+)$",
                    content,
                    re.MULTILINE | re.IGNORECASE,
                )
                if match:
                    rhs = _strip_unquoted_inline_comment(match.group(1))
                    if rhs and rhs[0] not in ('"', "'"):
                        rhs = re.split(r"[#;]", rhs, maxsplit=1)[0].strip()
                    parsed_b = _parse_bool_setting(_strip_matching_quotes(rhs))
                    if parsed_b is not None:
                        cfg.enabled = parsed_b
                        found["enabled"] = True
                        break

        if not found["version_file_path"]:
            for key in _VERSION_FILE_PATH_KEYS:
                match = re.search(
                    rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*(.+)$",
                    content,
                    re.MULTILINE | re.IGNORECASE,
                )
                if match:
                    rhs = _strip_unquoted_inline_comment(match.group(1))
                    unquoted = _strip_matching_quotes(rhs)
                    valid_path = _try_validate_loaded_path(unquoted, project_root)
                    if valid_path is not None:
                        cfg.version_file_path = valid_path
                        found["version_file_path"] = True
                        break

    return cfg

def _resolve_default_meta_dir(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> Path:
    if output_dir is not None:
        return output_dir.resolve()
    resolved_root = project_root.resolve()
    hidden_meta = resolved_root / ".ai_meta"
    default_meta = resolved_root / "ai_meta"
    if not default_meta.exists() and hidden_meta.is_dir():
        return hidden_meta
    return default_meta

def _find_json_config_in_dir(meta_dir: Path) -> Optional[Path]:
    if not meta_dir.is_dir():
        return None
    for fname in META_CANDIDATE_CONFIG_FILES:
        target = meta_dir / fname
        if target.suffix.lower() == ".json" and target.is_file():
            return target
    return None

def resolve_meta_config_write_path(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> Path:
    """自動バージョン管理設定を書き込む対象JSON設定ファイルパスを解決する。"""
    if output_dir is not None:
        resolved_out = output_dir.resolve()
        return _find_json_config_in_dir(resolved_out) or (resolved_out / "config.json")

    # 高優先度ディレクトリの非JSON設定に保存値がシャドウされないよう同一ディレクトリへ出力する
    for meta_dir in _collect_meta_dirs(project_root, None):
        has_any_config = any((meta_dir / fname).is_file() for fname in META_CANDIDATE_CONFIG_FILES)
        if not has_any_config:
            continue
        return _find_json_config_in_dir(meta_dir) or (meta_dir / "config.json")

    return _resolve_default_meta_dir(project_root, None) / "config.json"

def _write_text_atomic(target_path: Path, content: str) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target_path.parent,
            prefix=f".{target_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_file.write(content)
            tmp_path = Path(tmp_file.name)
        os.replace(tmp_path, target_path)
    except OSError:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise

def save_auto_version_config_to_meta(
    project_root: Path,
    *,
    enabled: Optional[object] = None,
    version_file_path: Optional[object] = None,
    output_dir: Optional[Path] = None,
) -> Tuple[AutoVersionConfig, Path]:
    """自動バージョン管理設定を検証し、既存のai_meta設定JSONへマージ永続化する。"""
    current = load_auto_version_config_from_meta(project_root, output_dir)
    next_enabled = (
        current.enabled
        if enabled is None
        else parse_auto_version_enabled(enabled)
    )
    next_path = (
        current.version_file_path
        if version_file_path is None
        else validate_version_file_path(version_file_path, project_root=project_root)
    )

    config_path = resolve_meta_config_write_path(project_root, output_dir)
    data: Dict[str, object] = {}
    if config_path.exists():
        try:
            raw_text = config_path.read_text(encoding="utf-8").strip()
        except OSError as exc:
            raise ValueError(f"設定ファイルの読み込みに失敗しました: {config_path} ({exc})") from exc
        if raw_text:
            try:
                loaded = json.loads(raw_text)
            except json.JSONDecodeError as exc:
                raise ValueError(
                    f"設定ファイルのJSON構文が不正なため更新できません: {config_path} ({exc})"
                ) from exc
            if not isinstance(loaded, dict):
                raise ValueError(
                    f"設定ファイルのルートがJSONオブジェクトではないため更新できません: {config_path}"
                )
            data = loaded

    data[AUTO_VERSION_ENABLED_KEY] = next_enabled
    data[VERSION_FILE_PATH_KEY] = next_path

    _write_text_atomic(
        config_path,
        json.dumps(data, indent=2, ensure_ascii=False) + "\n",
    )
    return AutoVersionConfig(enabled=next_enabled, version_file_path=next_path), config_path
