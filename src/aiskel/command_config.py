"""Module: @role: ai_meta設定ファイル群からのテスト実行コマンドおよび静的解析コマンドの抽出・読込を担当する。"""
import json
import re
import sys
from pathlib import Path
from typing import List, Optional, Tuple, Union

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

def _extract_commands_from_structured_text(content: str, keys: Tuple[str, ...]) -> Optional[List[str]]:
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

def load_static_analysis_command_from_meta(
    project_root: Path, output_dir: Optional[Path] = None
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

    return None

def load_test_command_from_meta(project_root: Path, output_dir: Optional[Path] = None) -> Optional[List[str]]:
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

    return None
