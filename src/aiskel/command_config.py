"""Module: @role: ai_meta設定ファイル群からのテスト実行コマンド・事前検証コマンドおよび静的解析コマンドの抽出・読込を担当する。"""
import json
import os
import re
import sys
import tempfile
from pathlib import Path
from typing import Callable, List, Optional, Tuple

from .command_config_parser import (
    CommandTierConfig,
    _COMMAND_TIER_SECTION_KEYS,
    _PREFLIGHT_COMMAND_KEYS,
    _PREFLIGHT_TXT_FILES,
    _STATIC_ANALYSIS_COMMAND_KEYS,
    _STATIC_ANALYSIS_TXT_FILES,
    _TIER1_ALLOW_KEYS,
    _TIER1_OVERRIDE_KEYS,
    _TIER3_DENY_KEYS,
    _dedupe_preserving_order,
    _extract_commands_from_mapping,
    _extract_commands_from_structured_text,
    _extract_commands_from_val,
    _extract_preflight_commands_from_mapping,
    _extract_tier_config_from_mapping,
    _parse_command_file,
    _strip_unquoted_comment,
)
from .command_infer import (
    InferredCommand,
    InferredProjectCommands,
    infer_project_commands,
)
from .write_path_policy_loader import (
    _collect_meta_dirs,
    iter_meta_config_files as _iter_meta_config_files,
    tomllib as _tomllib,
)

DEFAULT_ALLOW_ALL_COMMANDS: bool = False
_ALLOW_ALL_COMMANDS_KEYS: Tuple[str, ...] = ("allow_all_commands",)

__all__ = [
    "CommandTierConfig",
    "DEFAULT_ALLOW_ALL_COMMANDS",
    "InferredCommand",
    "InferredProjectCommands",
    "load_allow_all_commands_from_meta",
    "load_command_tier_config_from_meta",
    "load_preflight_command_from_meta",
    "load_static_analysis_command_from_meta",
    "load_test_command_from_meta",
    "save_allow_all_commands_to_config",
    "save_inferred_commands_to_config",
]

def _parse_bool_config_value(raw_val: object) -> Optional[bool]:
    if isinstance(raw_val, bool):
        return raw_val
    if isinstance(raw_val, str):
        normalized = raw_val.strip().lower()
        if normalized in ("true", "1", "yes", "on"):
            return True
        if normalized in ("false", "0", "no", "off"):
            return False
    return None

def _extract_allow_all_commands_from_mapping(data: dict) -> Optional[bool]:
    for key in _ALLOW_ALL_COMMANDS_KEYS:
        if key in data:
            parsed = _parse_bool_config_value(data[key])
            if parsed is not None:
                return parsed
    for section_key in _COMMAND_TIER_SECTION_KEYS:
        section = data.get(section_key)
        if isinstance(section, dict):
            for key in _ALLOW_ALL_COMMANDS_KEYS:
                if key in section:
                    parsed = _parse_bool_config_value(section[key])
                    if parsed is not None:
                        return parsed
    return None

def load_allow_all_commands_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
) -> bool:
    """ai_meta等の設定ファイルから任意コマンド全実行モード設定を取得する（未設定時はFalse）。"""
    for target in _iter_meta_config_files(project_root, output_dir):
        try:
            # BOM付きUTF-8設定ファイルでもJSON/TOML解析を失敗させないためutf-8-sigを使用
            content = target.read_text(encoding="utf-8-sig").strip()
        except Exception:
            continue
        if not content:
            continue

        if target.suffix.lower() == ".json" or content.startswith("{"):
            try:
                data = json.loads(content)
                if isinstance(data, dict):
                    val = _extract_allow_all_commands_from_mapping(data)
                    if val is not None:
                        return val
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    val = _extract_allow_all_commands_from_mapping(data)
                    if val is not None:
                        return val
                continue
            except Exception:
                continue

        for key in _ALLOW_ALL_COMMANDS_KEYS:
            pattern = re.compile(
                rf"^[ \t]*{re.escape(key)}[ \t]*[:=][ \t]*([\"']?)(true|false|1|0|yes|no|on|off)\1[ \t]*(?:[#;].*)?$",
                re.MULTILINE | re.IGNORECASE,
            )
            match = pattern.search(content)
            if match:
                parsed = _parse_bool_config_value(match.group(2))
                if parsed is not None:
                    return parsed

    return DEFAULT_ALLOW_ALL_COMMANDS

def _merge_inferred_tier1(
    cfg: CommandTierConfig, project_root: Path
) -> CommandTierConfig:
    if cfg.tier1_override is not None:
        return cfg
    inferred = infer_project_commands(project_root)
    if not inferred.tier1_commands:
        return cfg
    denied = set(cfg.tier3_deny)
    merged = _dedupe_preserving_order(
        list(cfg.tier1_allow) + [c for c in inferred.tier1_commands if c not in denied]
    )
    return CommandTierConfig(
        tier1_allow=merged,
        tier1_override=cfg.tier1_override,
        tier3_deny=cfg.tier3_deny,
    )

def load_command_tier_config_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    include_inferred: bool = True,
) -> CommandTierConfig:
    """ai_meta等の設定ファイルから汎用コマンドのTier許可・上書き・拒否ルールを取得する。"""
    loaded: Optional[CommandTierConfig] = None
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
                    cfg = _extract_tier_config_from_mapping(data)
                    if cfg is not None:
                        loaded = cfg
                        break
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    cfg = _extract_tier_config_from_mapping(data)
                    if cfg is not None:
                        loaded = cfg
                        break
                continue
            except Exception:
                continue

        allow_cmds = _extract_commands_from_structured_text(content, _TIER1_ALLOW_KEYS)
        override_cmds = _extract_commands_from_structured_text(
            content, _TIER1_OVERRIDE_KEYS, allow_empty_list=True
        )
        deny_cmds = _extract_commands_from_structured_text(content, _TIER3_DENY_KEYS)
        if allow_cmds is not None or override_cmds is not None or deny_cmds is not None:
            loaded = CommandTierConfig(
                tier1_allow=_dedupe_preserving_order(allow_cmds or []),
                tier1_override=(
                    _dedupe_preserving_order(override_cmds)
                    if override_cmds is not None
                    else None
                ),
                tier3_deny=_dedupe_preserving_order(deny_cmds or []),
            )
            break

    base = loaded if loaded is not None else CommandTierConfig()
    return _merge_inferred_tier1(base, project_root) if include_inferred else base

def _load_meta_command_list(
    project_root: Path,
    output_dir: Optional[Path],
    *,
    mapping_extractor: Callable[[dict], Optional[List[str]]],
    structured_keys: Tuple[str, ...],
    txt_files: Tuple[str, ...],
) -> Optional[List[str]]:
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
                    cmds = mapping_extractor(data)
                    if cmds:
                        return cmds
                continue
            except Exception:
                if target.suffix.lower() == ".json":
                    continue

        if target.suffix.lower() == ".toml" and _tomllib is not None:
            try:
                data = _tomllib.loads(content)
                if isinstance(data, dict):
                    cmds = mapping_extractor(data)
                    if cmds:
                        return cmds
                continue
            except Exception:
                continue

        parsed = _extract_commands_from_structured_text(content, structured_keys)
        if parsed:
            return parsed

    for d in _collect_meta_dirs(project_root, output_dir):
        for fname in txt_files:
            target = d / fname
            if not target.is_file():
                continue
            try:
                content = target.read_text(encoding="utf-8").strip()
            except Exception:
                continue
            lines = [
                l.strip()
                for l in content.splitlines()
                if l.strip() and not l.strip().startswith(("#", "//", ";"))
            ]
            if lines:
                return lines
    return None

def load_static_analysis_command_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    allow_infer: bool = True,
) -> Optional[List[str]]:
    """ai_meta等の設定ファイルから静的コード解析用コマンドを取得する"""
    cmds = _load_meta_command_list(
        project_root,
        output_dir,
        mapping_extractor=_extract_commands_from_mapping,
        structured_keys=_STATIC_ANALYSIS_COMMAND_KEYS,
        txt_files=_STATIC_ANALYSIS_TXT_FILES,
    )
    if cmds:
        return cmds

    if allow_infer:
        inferred = infer_project_commands(project_root)
        if inferred.static_analysis_commands:
            return list(inferred.static_analysis_commands)

    return None

def load_preflight_command_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    allow_infer: bool = True,
) -> Optional[List[str]]:
    """ai_meta等の設定ファイルから事前エラー検証用コマンドを取得する。"""
    cmds = _load_meta_command_list(
        project_root,
        output_dir,
        mapping_extractor=_extract_preflight_commands_from_mapping,
        structured_keys=_PREFLIGHT_COMMAND_KEYS,
        txt_files=_PREFLIGHT_TXT_FILES,
    )
    if cmds:
        return cmds

    if allow_infer:
        inferred = infer_project_commands(project_root)
        if inferred.preflight_commands:
            return list(inferred.preflight_commands)

    return None

def load_test_command_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    allow_infer: bool = True,
) -> Optional[List[str]]:
    """ai_metaディレクトリ等の設定ファイルから実行コマンドを取得する"""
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
        "test_command.txt",
        "test_cmd.txt",
        "command.txt",
        "test.txt",
        "run.txt",
        "config.toml",
        "settings.toml",
        "config.yaml",
        "config.yml",
        "settings.yaml",
        "settings.yml",
        "config.ini",
        "settings.ini",
    )

    for d in checked_dirs:
        for fname in candidate_files:
            target = d / fname
            if target.is_file():
                cmd = _parse_command_file(target)
                if cmd:
                    return cmd

    for d in checked_dirs:
        for script_name in ("test.sh", "test.bat", "test.cmd", "run.sh"):
            target = d / script_name
            if target.is_file():
                # なぜ必要か: WindowsバッチとPOSIXシェルスクリプトの実行互換性を保持するため
                if sys.platform == "win32" and target.suffix in (".bat", ".cmd"):
                    return [f'"{target}"']
                return [f'bash "{target}"' if target.suffix == ".sh" else f'"{target}"']

    if allow_infer:
        inferred = infer_project_commands(project_root)
        if inferred.test_commands:
            return list(inferred.test_commands)

    return None

def _resolve_config_json_path(project_root: Path, output_dir: Optional[Path]) -> Path:
    resolved_root = project_root.resolve()
    if output_dir is not None:
        return output_dir.resolve() / "config.json"
    primary = resolved_root / "ai_meta" / "config.json"
    if primary.is_file():
        return primary
    hidden = resolved_root / ".ai_meta" / "config.json"
    if hidden.is_file():
        return hidden
    return primary

def save_inferred_commands_to_config(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    overwrite: bool = False,
) -> Optional[Path]:
    """マニフェストから推論したコマンド群を ai_meta/config.json へ安全に反映・保存する。"""
    inferred = infer_project_commands(project_root)
    if not inferred.has_any:
        return None

    config_path = _resolve_config_json_path(project_root, output_dir)

    data: dict = {}
    if config_path.is_file():
        try:
            parsed = json.loads(config_path.read_text(encoding="utf-8-sig"))
        except Exception:
            return None
        # 非オブジェクトJSONを上書き破壊しないため中断する
        if not isinstance(parsed, dict):
            return None
        data = parsed

    def _set_if_needed(key: str, cmds: Tuple[str, ...]) -> None:
        if not cmds:
            return
        if overwrite or not data.get(key):
            data[key] = cmds[0] if len(cmds) == 1 else list(cmds)

    _set_if_needed("preflight_command", inferred.preflight_commands)
    _set_if_needed("test_command", inferred.test_commands)
    _set_if_needed("static_analysis_command", inferred.static_analysis_commands)
    _set_if_needed("build_command", inferred.build_commands)
    _set_if_needed("install_command", inferred.install_commands)

    if inferred.tier1_commands:
        existing_tier_cfg = _extract_tier_config_from_mapping(data)
        if existing_tier_cfg is None or existing_tier_cfg.tier1_override is None:
            denied = set(existing_tier_cfg.tier3_deny) if existing_tier_cfg is not None else set()
            tiers = data.get("command_tiers")
            if not isinstance(tiers, dict):
                tiers = {}
            existing = _extract_commands_from_val(tiers.get("tier1_allow", []))
            to_add = [c for c in inferred.tier1_commands if c not in denied]
            merged = list(_dedupe_preserving_order(existing + to_add))
            tiers["tier1_allow"] = merged
            data["command_tiers"] = tiers

    tmp_path: Optional[Path] = None
    try:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        fd, tmp_name = tempfile.mkstemp(
            prefix=".config_", suffix=".tmp", dir=str(config_path.parent)
        )
        tmp_path = Path(tmp_name)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(serialized)
        os.replace(str(tmp_path), str(config_path))
        return config_path
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass
        return None

def save_allow_all_commands_to_config(
    project_root: Path,
    allow_all_commands: bool,
    output_dir: Optional[Path] = None,
) -> Optional[Path]:
    """任意コマンド全実行モード設定を ai_meta/config.json へ安全に反映・保存する。"""
    if not isinstance(allow_all_commands, bool):
        raise ValueError("allow_all_commands を真偽値で指定してください")

    config_path = _resolve_config_json_path(project_root, output_dir)
    data: dict = {}
    if config_path.is_file():
        try:
            parsed = json.loads(config_path.read_text(encoding="utf-8-sig"))
        except Exception:
            return None
        # 非オブジェクトJSONを上書き破壊しないため中断する
        if not isinstance(parsed, dict):
            return None
        data = parsed

    data["allow_all_commands"] = allow_all_commands

    tmp_path: Optional[Path] = None
    try:
        config_path.parent.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(data, ensure_ascii=False, indent=2) + "\n"
        fd, tmp_name = tempfile.mkstemp(
            prefix=".config_", suffix=".tmp", dir=str(config_path.parent)
        )
        tmp_path = Path(tmp_name)
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(serialized)
        os.replace(str(tmp_path), str(config_path))
        return config_path
    except Exception:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except Exception:
                pass
        return None
