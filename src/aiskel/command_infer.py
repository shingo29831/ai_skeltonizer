"""Module: @role: pyproject.toml・package.json・Makefileからテスト/lint/ビルド/導入コマンドを自動推論・Tier分類する。"""
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence, Tuple

from .write_path_policy_loader import tomllib as _tomllib

_MAKEFILE_NAMES = ("Makefile", "makefile", "GNUmakefile")
_MAKEFILE_TARGET_RE = re.compile(r"^([A-Za-z0-9_.-]+)[ \t]*:(?![:=])")
_NPM_TEST_SCRIPTS = ("test", "test:unit", "test:ci")
_NPM_LINT_SCRIPTS = ("lint", "typecheck", "type-check", "check", "format:check")
_NPM_BUILD_SCRIPTS = ("build", "compile", "bundle")
_MAKE_TEST_TARGETS = ("test", "check", "unit-test")
_MAKE_LINT_TARGETS = ("lint", "typecheck", "fmt-check", "format-check", "vet")
_MAKE_BUILD_TARGETS = ("build", "compile", "dist")
_MAKE_INSTALL_TARGETS = ("install", "deps", "setup")

@dataclass(frozen=True)
class InferredCommand:
    """マニフェストから自動推論された単一コマンドとTier分類情報。"""

    command: str
    category: str  # "test" | "lint" | "build" | "install"
    tier: int  # 1 (読み取り・テスト・lint系) or 2 (ビルド・依存導入系)
    source: str

@dataclass(frozen=True)
class InferredProjectCommands:
    """プロジェクトマニフェストから自動推論されたコマンド群。"""

    test_commands: Tuple[str, ...] = ()
    static_analysis_commands: Tuple[str, ...] = ()
    build_commands: Tuple[str, ...] = ()
    install_commands: Tuple[str, ...] = ()
    tier1_commands: Tuple[str, ...] = ()
    tier2_commands: Tuple[str, ...] = ()
    items: Tuple[InferredCommand, ...] = ()
    sources: Tuple[str, ...] = ()

    @property
    def has_any(self) -> bool:
        return bool(self.items)

def _dedupe(values: Sequence[str]) -> Tuple[str, ...]:
    seen = set()
    out: List[str] = []
    for v in values:
        cleaned = v.strip()
        if cleaned and cleaned not in seen:
            seen.add(cleaned)
            out.append(cleaned)
    return tuple(out)

def _safe_read_text(path: Path) -> Optional[str]:
    try:
        return path.read_text(encoding="utf-8")
    except Exception:
        try:
            return path.read_text(encoding="utf-8", errors="replace")
        except Exception:
            return None

def _collect_pyproject_dep_names(data: Dict[str, object]) -> str:
    chunks: List[str] = []
    project = data.get("project")
    if isinstance(project, dict):
        deps = project.get("dependencies")
        if isinstance(deps, list):
            chunks.extend(str(x) for x in deps)
        opt = project.get("optional-dependencies")
        if isinstance(opt, dict):
            for vals in opt.values():
                if isinstance(vals, list):
                    chunks.extend(str(x) for x in vals)
    tool = data.get("tool")
    if isinstance(tool, dict):
        poetry = tool.get("poetry")
        if isinstance(poetry, dict):
            for key in ("dependencies", "dev-dependencies"):
                sec = poetry.get(key)
                if isinstance(sec, dict):
                    chunks.extend(str(k) for k in sec.keys())
            groups = poetry.get("group")
            if isinstance(groups, dict):
                for grp in groups.values():
                    if isinstance(grp, dict) and isinstance(grp.get("dependencies"), dict):
                        chunks.extend(str(k) for k in grp["dependencies"].keys())
    return " ".join(chunks).lower()

def _infer_from_pyproject(project_root: Path) -> List[InferredCommand]:
    path = project_root / "pyproject.toml"
    if not path.is_file():
        return []
    content = _safe_read_text(path)
    if not content:
        return []

    data: Optional[Dict[str, object]] = None
    if _tomllib is not None:
        try:
            parsed = _tomllib.loads(content)
            if isinstance(parsed, dict):
                data = parsed
        except Exception:
            data = None

    tool = data.get("tool") if isinstance(data, dict) and isinstance(data.get("tool"), dict) else {}
    use_poetry = (project_root / "poetry.lock").is_file() or "poetry" in tool
    use_uv = (not use_poetry) and ((project_root / "uv.lock").is_file() or "uv" in tool)
    prefix = "poetry run " if use_poetry else ("uv run " if use_uv else "")

    dep_blob = _collect_pyproject_dep_names(data) if isinstance(data, dict) else content.lower()
    # TOMLパース成功時はコメントアウト済みセクション誤検出を防ぐため生テキスト検索を使わない
    fallback_lower = "" if isinstance(data, dict) else content.lower()
    items: List[InferredCommand] = []

    has_pytest = "pytest" in tool or "pytest" in dep_blob or "[tool.pytest" in fallback_lower
    if has_pytest:
        items.append(InferredCommand(f"{prefix}pytest", "test", 1, "pyproject.toml"))

    if "ruff" in tool or "ruff" in dep_blob or "[tool.ruff" in fallback_lower:
        items.append(InferredCommand(f"{prefix}ruff check .", "lint", 1, "pyproject.toml"))
    if "mypy" in tool or "mypy" in dep_blob or "[tool.mypy" in fallback_lower:
        items.append(InferredCommand(f"{prefix}mypy .", "lint", 1, "pyproject.toml"))
    if "flake8" in tool or "flake8" in dep_blob or "[tool.flake8" in fallback_lower:
        items.append(InferredCommand(f"{prefix}flake8", "lint", 1, "pyproject.toml"))

    has_build_system = (
        ("build-system" in data)
        if isinstance(data, dict)
        else ("[build-system]" in fallback_lower)
    )
    if has_build_system:
        build_cmd = "poetry build" if use_poetry else ("uv build" if use_uv else "python -m build")
        items.append(InferredCommand(build_cmd, "build", 2, "pyproject.toml"))

    install_cmd = "poetry install" if use_poetry else ("uv sync" if use_uv else "pip install -e .")
    items.append(InferredCommand(install_cmd, "install", 2, "pyproject.toml"))
    return items

def _detect_node_pm(project_root: Path) -> str:
    if (project_root / "pnpm-lock.yaml").is_file():
        return "pnpm"
    if (project_root / "yarn.lock").is_file():
        return "yarn"
    if (project_root / "bun.lockb").is_file() or (project_root / "bun.lock").is_file():
        return "bun"
    return "npm"

def _format_node_script_cmd(pm: str, script_name: str) -> str:
    if script_name == "test":
        return f"{pm} test"
    return f"{pm} run {script_name}"

def _infer_from_package_json(project_root: Path) -> List[InferredCommand]:
    path = project_root / "package.json"
    if not path.is_file():
        return []
    content = _safe_read_text(path)
    if not content:
        return []
    try:
        data = json.loads(content)
    except Exception:
        return []
    if not isinstance(data, dict):
        return []

    pm = _detect_node_pm(project_root)
    scripts = data.get("scripts") if isinstance(data.get("scripts"), dict) else {}
    items: List[InferredCommand] = []

    for name in _NPM_TEST_SCRIPTS:
        val = scripts.get(name)
        # npm init の初期スタブをテストコマンドとして誤検出しないため
        if isinstance(val, str) and val.strip() and "no test specified" not in val.lower():
            items.append(InferredCommand(_format_node_script_cmd(pm, name), "test", 1, "package.json"))

    for name in _NPM_LINT_SCRIPTS:
        val = scripts.get(name)
        if isinstance(val, str) and val.strip():
            items.append(InferredCommand(_format_node_script_cmd(pm, name), "lint", 1, "package.json"))

    for name in _NPM_BUILD_SCRIPTS:
        val = scripts.get(name)
        if isinstance(val, str) and val.strip():
            items.append(InferredCommand(_format_node_script_cmd(pm, name), "build", 2, "package.json"))

    items.append(InferredCommand(f"{pm} install", "install", 2, "package.json"))
    return items

def _infer_from_makefile(project_root: Path) -> List[InferredCommand]:
    makefile_path: Optional[Path] = None
    for fname in _MAKEFILE_NAMES:
        cand = project_root / fname
        if cand.is_file():
            makefile_path = cand
            break
    if makefile_path is None:
        return []
    content = _safe_read_text(makefile_path)
    if not content:
        return []

    seen = set()
    for line in content.splitlines():
        m = _MAKEFILE_TARGET_RE.match(line)
        if not m:
            continue
        name = m.group(1)
        if name.startswith(".") or name in seen:
            continue
        seen.add(name)

    items: List[InferredCommand] = []
    src = makefile_path.name
    for target in _MAKE_TEST_TARGETS:
        if target in seen:
            items.append(InferredCommand(f"make {target}", "test", 1, src))
    for target in _MAKE_LINT_TARGETS:
        if target in seen:
            items.append(InferredCommand(f"make {target}", "lint", 1, src))
    for target in _MAKE_BUILD_TARGETS:
        if target in seen:
            items.append(InferredCommand(f"make {target}", "build", 2, src))
    for target in _MAKE_INSTALL_TARGETS:
        if target in seen:
            items.append(InferredCommand(f"make {target}", "install", 2, src))
    return items

def infer_project_commands(project_root: Path) -> InferredProjectCommands:
    """pyproject.toml / package.json / Makefile から検証・ビルドコマンドを自動推論する。"""
    try:
        resolved_root = project_root.resolve()
    except Exception:
        return InferredProjectCommands()
    if not resolved_root.is_dir():
        return InferredProjectCommands()

    all_items: List[InferredCommand] = []
    for fn in (_infer_from_pyproject, _infer_from_package_json, _infer_from_makefile):
        try:
            all_items.extend(fn(resolved_root))
        except Exception:
            continue

    if not all_items:
        return InferredProjectCommands()

    deduped_items: List[InferredCommand] = []
    seen_pairs = set()
    for item in all_items:
        key = (item.command, item.category)
        if key not in seen_pairs:
            seen_pairs.add(key)
            deduped_items.append(item)

    test_cmds = _dedupe([i.command for i in deduped_items if i.category == "test"])
    lint_cmds = _dedupe([i.command for i in deduped_items if i.category == "lint"])
    build_cmds = _dedupe([i.command for i in deduped_items if i.category == "build"])
    install_cmds = _dedupe([i.command for i in deduped_items if i.category == "install"])
    tier1_cmds = _dedupe([i.command for i in deduped_items if i.tier == 1])
    tier2_cmds = _dedupe([i.command for i in deduped_items if i.tier == 2])
    sources = _dedupe([i.source for i in deduped_items])

    return InferredProjectCommands(
        test_commands=test_cmds,
        static_analysis_commands=lint_cmds,
        build_commands=build_cmds,
        install_commands=install_cmds,
        tier1_commands=tier1_cmds,
        tier2_commands=tier2_cmds,
        items=tuple(deduped_items),
        sources=sources,
    )

def format_inferred_commands_section(inferred: InferredProjectCommands) -> str:
    """設定推論プロンプトへ埋め込む自動検出コマンド候補の要約テキストを生成する。"""
    if not inferred.has_any:
        return ""
    lines = [
        f"=== マニフェスト自動推論コマンド ({', '.join(inferred.sources)}) ===",
        "以下はプロジェクト設定ファイルから自動検出した推奨コマンド候補です（Tier 1: 自動許可 / Tier 2: 承認実行）:",
    ]
    if inferred.test_commands:
        lines.append(f"- test_command (Tier 1): {', '.join(inferred.test_commands)}")
    if inferred.static_analysis_commands:
        lines.append(f"- static_analysis_command (Tier 1): {', '.join(inferred.static_analysis_commands)}")
    if inferred.build_commands:
        lines.append(f"- build_command (Tier 2): {', '.join(inferred.build_commands)}")
    if inferred.install_commands:
        lines.append(f"- install_command (Tier 2): {', '.join(inferred.install_commands)}")
    if inferred.tier1_commands:
        lines.append(f"- command_tiers.tier1_allow 候補: {', '.join(inferred.tier1_commands)}")
    return "\n".join(lines)
