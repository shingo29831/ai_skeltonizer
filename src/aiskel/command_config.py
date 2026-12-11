"""Module: @role: ai_meta設定ファイル群からのテスト実行コマンドおよび静的解析コマンドの抽出・読込を担当する。"""
import json
import os
import re
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, List, Optional, Tuple, Union

from .command_infer import (
    InferredCommand,
    InferredProjectCommands,
    infer_project_commands,
)
from .write_path_policy import strip_matching_quotes as _strip_matching_quotes
from .write_path_policy_loader import (
    _collect_meta_dirs,
    iter_meta_config_files as _iter_meta_config_files,
    split_inline_list_items as _split_inline_list_items,
    tomllib as _tomllib,
)

_STATIC_ANALYSIS_COMMAND_KEYS = (
    "static_analysis_command",
    "static_analysis_cmd",
    "static_analysis",
    "lint_command",
    "lint_cmd",
    "syntax_check_command",
    "syntax_check_cmd",
    "typecheck_command",
    "typecheck_cmd",
    "staticAnalysisCommand",
)
_STATIC_ANALYSIS_TXT_FILES = (
    "static_analysis_command.txt",
    "static_analysis_cmd.txt",
    "static_analysis.txt",
    "lint_command.txt",
    "lint_cmd.txt",
    "syntax_check_command.txt",
)
_COMMAND_TIER_SECTION_KEYS = (
    "command_tiers",
    "shell_tiers",
    "command_policy",
    "commandTiers",
)
_TIER1_ALLOW_KEYS = (
    "tier1_allow_commands",
    "tier1_allow",
    "tier1_add",
    "tier1_commands",
    "shell_tier1_allow",
    "tier1Allow",
)
_TIER1_OVERRIDE_KEYS = (
    "tier1_override_commands",
    "tier1_override",
    "shell_tier1_override",
    "tier1Override",
)
_TIER3_DENY_KEYS = (
    "tier3_deny_commands",
    "tier3_deny",
    "shell_tier3_deny",
    "tier3Deny",
)

@dataclass(frozen=True)
class CommandTierConfig:
    """プロジェクト設定から読み込んだコマンドTier分類の追加・上書きルールを保持する。"""

    tier1_allow: Tuple[str, ...] = ()
    tier1_override: Optional[Tuple[str, ...]] = None
    tier3_deny: Tuple[str, ...] = ()

def _extract_commands_from_val(val: Union[str, list]) -> List[str]:
    cmds: List[str] = []
    if isinstance(val, str):
        lines = val.splitlines()
    elif isinstance(val, list):
        lines = []
        for item in val:
            if isinstance(item, str):
                lines.extend(item.splitlines())
    else:
        return cmds
    for line in lines:
        s = line.strip()
        if s and not s.startswith(("#", "//", ";")):
            cmds.append(s)
    return cmds

def _parse_command_file(file_path: Path) -> Optional[List[str]]:
    # なぜ必要か: 多様な設定形式(JSON/テキスト/スクリプト)から実行コマンドを確実に抽出するため
    try:
        content = file_path.read_text(encoding="utf-8").strip()
    except Exception:
        return None

    if not content:
        return None

    if file_path.suffix.lower() == ".json" or content.startswith("{"):
        try:
            data = json.loads(content)
            if isinstance(data, dict):
                priority_keys = (
                    "test_command", "test_cmd", "command", "cmd",
                    "test", "run", "exec", "post_apply", "validation_command", "testCommand",
                )
                for k in priority_keys:
                    if k in data:
                        cmds = _extract_commands_from_val(data[k])
                        if cmds:
                            return cmds
                if "scripts" in data and isinstance(data["scripts"], dict):
                    for k in ("test", "validation", "run"):
                        if k in data["scripts"]:
                            cmds = _extract_commands_from_val(data["scripts"][k])
                            if cmds:
                                return cmds
        except Exception:
            pass

    if file_path.suffix.lower() == ".txt":
        lines = [l.strip() for l in content.splitlines() if l.strip() and not l.strip().startswith(("#", "//", ";"))]
        if lines:
            return lines

    key_pattern = re.compile(
        r'^[ \t]*(?:test_command|test_cmd|command|cmd|test|run|exec|post_apply|testCommand)[ \t]*[:=][ \t]*["\']?(.*?)["\']?[ \t]*$',
        re.MULTILINE | re.IGNORECASE,
    )
    m = key_pattern.search(content)
    if m:
        cmds = _extract_commands_from_val(m.group(1).strip())
        if cmds:
            return cmds

    # 構造化設定の他項目(static_analysis_command等)をテストコマンドへ誤認しないため専用テキストのみ行フォールバック
    if file_path.suffix.lower() not in (".json", ".toml", ".yaml", ".yml", ".ini") and not file_path.name.startswith(".aiskelrc"):
        lines = [l.strip() for l in content.splitlines() if l.strip() and not l.strip().startswith(("#", "//", ";"))]
        if lines and not lines[0].startswith(("[", "{")):
            return lines

    return None

def _strip_unquoted_comment(text: str) -> str:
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

def _extract_commands_from_mapping(data: dict) -> Optional[List[str]]:
    for k in _STATIC_ANALYSIS_COMMAND_KEYS:
        if k in data:
            cmds = _extract_commands_from_val(data[k])
            if cmds:
                return cmds
    if "scripts" in data and isinstance(data["scripts"], dict):
        for k in ("static_analysis", "lint", "typecheck", "syntax_check"):
            if k in data["scripts"]:
                cmds = _extract_commands_from_val(data["scripts"][k])
                if cmds:
                    return cmds
    return None

def _extract_commands_from_structured_text(
    content: str, keys: Tuple[str, ...], *, allow_empty_list: bool = False
) -> Optional[List[str]]:
    lines = content.splitlines()
    empty_literals = {"[]", "()", "null", "none", "~", '""', "''"}
    for idx, raw_line in enumerate(lines):
        stripped = raw_line.strip()
        if not stripped or stripped.startswith(("#", "//", ";")):
            continue
        for key in keys:
            m = re.match(rf"^{re.escape(key)}[ \t]*[:=][ \t]*(.*)$", stripped, re.IGNORECASE)
            if not m:
                continue
            rhs = _strip_unquoted_comment(m.group(1))
            # tier1_override: [] のような明示的空リスト上書きを未指定(None)と区別するため
            if allow_empty_list and rhs in ("[]", "()"):
                return []
            if rhs.lower() in empty_literals:
                continue
            if rhs.startswith("["):
                if rhs.endswith("]"):
                    items = [_strip_matching_quotes(it) for it in _split_inline_list_items(rhs[1:-1])]
                    cmds = [it.strip() for it in items if it.strip()]
                    if cmds:
                        return cmds
                    continue
                collected: List[str] = []
                first_body = rhs[1:].strip()
                if first_body:
                    for it in _split_inline_list_items(first_body):
                        cleaned = _strip_matching_quotes(it).strip()
                        if cleaned:
                            collected.append(cleaned)
                for sub_raw in lines[idx + 1:]:
                    sub = _strip_unquoted_comment(sub_raw.strip())
                    if not sub:
                        continue
                    end_pos = sub.find("]")
                    body = sub[:end_pos] if end_pos != -1 else sub
                    for it in _split_inline_list_items(body):
                        cleaned = _strip_matching_quotes(it).strip()
                        if cleaned:
                            collected.append(cleaned)
                    if end_pos != -1:
                        break
                if collected:
                    return collected
                continue
            if not rhs:
                base_indent = len(raw_line) - len(raw_line.lstrip(" \t"))
                yaml_items: List[str] = []
                for sub_raw in lines[idx + 1:]:
                    sub_stripped = sub_raw.strip()
                    if not sub_stripped or sub_stripped.startswith("#"):
                        continue
                    sub_indent = len(sub_raw) - len(sub_raw.lstrip(" \t"))
                    if sub_indent <= base_indent and not sub_stripped.startswith("-"):
                        break
                    if sub_stripped.startswith("-"):
                        raw_item = _strip_unquoted_comment(sub_stripped[1:].strip())
                        item_val = _strip_matching_quotes(raw_item).strip()
                        if item_val:
                            yaml_items.append(item_val)
                    else:
                        break
                if yaml_items:
                    return yaml_items
                continue
            unquoted = _strip_matching_quotes(rhs).strip()
            if unquoted and unquoted.lower() not in empty_literals:
                return [unquoted]
    return None

def _dedupe_preserving_order(items: List[str]) -> Tuple[str, ...]:
    seen = set()
    result: List[str] = []
    for item in items:
        cleaned = item.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            result.append(cleaned)
    return tuple(result)

def _extract_tier_config_from_mapping(data: dict) -> Optional[CommandTierConfig]:
    section: Optional[dict] = None
    for sec_key in _COMMAND_TIER_SECTION_KEYS:
        candidate = data.get(sec_key)
        if isinstance(candidate, dict):
            section = candidate
            break

    tier1_allow_raw: List[str] = []
    tier1_override_raw: Optional[List[str]] = None
    tier3_deny_raw: List[str] = []

    sources: List[dict] = [data]
    if section is not None:
        sources.insert(0, section)

    found_any = False
    for src in sources:
        for k in _TIER1_ALLOW_KEYS + (("allow",) if src is section else ()):
            if k in src:
                val: Any = src[k]
                if isinstance(val, (str, list)):
                    tier1_allow_raw.extend(_extract_commands_from_val(val))
                    found_any = True
        for k in _TIER1_OVERRIDE_KEYS + (("override",) if src is section else ()):
            if k in src and tier1_override_raw is None:
                val = src[k]
                if isinstance(val, (str, list)):
                    tier1_override_raw = _extract_commands_from_val(val)
                    found_any = True
        for k in _TIER3_DENY_KEYS + (("deny", "block") if src is section else ()):
            if k in src:
                val = src[k]
                if isinstance(val, (str, list)):
                    tier3_deny_raw.extend(_extract_commands_from_val(val))
                    found_any = True

    if not found_any:
        return None
    return CommandTierConfig(
        tier1_allow=_dedupe_preserving_order(tier1_allow_raw),
        tier1_override=(
            _dedupe_preserving_order(tier1_override_raw)
            if tier1_override_raw is not None
            else None
        ),
        tier3_deny=_dedupe_preserving_order(tier3_deny_raw),
    )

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

def load_static_analysis_command_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    *,
    allow_infer: bool = True,
) -> Optional[List[str]]:
    """ai_meta等の設定ファイルから静的コード解析用コマンドを取得する"""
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
                    cmds = _extract_commands_from_mapping(data)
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
                    cmds = _extract_commands_from_mapping(data)
                    if cmds:
                        return cmds
                continue
            except Exception:
                continue

        parsed = _extract_commands_from_structured_text(content, _STATIC_ANALYSIS_COMMAND_KEYS)
        if parsed:
            return parsed

    for d in _collect_meta_dirs(project_root, output_dir):
        for fname in _STATIC_ANALYSIS_TXT_FILES:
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

    if allow_infer:
        inferred = infer_project_commands(project_root)
        if inferred.static_analysis_commands:
            return list(inferred.static_analysis_commands)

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
