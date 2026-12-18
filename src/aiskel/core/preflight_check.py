"""Module: @role: 変更ファイル群に対する軽量なローカル構文・インポート事前検証を担当する。"""
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

from .duplicate_detector import detect_duplicate_functions, format_duplicate_errors

try:
    import tomllib as _tomllib
except ImportError:
    _tomllib = None  # type: ignore[assignment]

_PY_IDENT_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]*$")
_JS_SUFFIXES = frozenset({".js", ".mjs", ".cjs"})
_TS_SUFFIXES = frozenset({".ts", ".tsx", ".jsx"})

def _resolve_python_module_name(project_root: Path, file_path: Path) -> Optional[str]:
    # 全親ディレクトリに __init__.py がある正規パッケージ配下のみ安全にimport検証する
    try:
        resolved_root = project_root.resolve()
        resolved_file = file_path.resolve()
    except OSError:
        return None

    for base in (resolved_root / "src", resolved_root):
        try:
            rel = resolved_file.relative_to(base)
        except ValueError:
            continue
        parts = list(rel.parts)
        if not parts:
            continue
        is_init = parts[-1] == "__init__.py"
        if is_init:
            mod_parts = parts[:-1]
        elif parts[-1].endswith(".py"):
            mod_parts = parts[:-1] + [parts[-1][:-3]]
        else:
            continue
        if not mod_parts or not all(_PY_IDENT_RE.match(p) for p in mod_parts):
            continue
        pkg_depth = len(mod_parts) if is_init else len(mod_parts) - 1
        if pkg_depth <= 0:
            continue
        if not all(
            (base.joinpath(*mod_parts[:i]) / "__init__.py").is_file()
            for i in range(1, pkg_depth + 1)
        ):
            continue
        return ".".join(mod_parts)
    return None

def _build_python_env(project_root: Path) -> dict:
    env = os.environ.copy()
    paths: List[str] = []
    src_dir = project_root / "src"
    if src_dir.is_dir():
        paths.append(str(src_dir.resolve()))
    paths.append(str(project_root.resolve()))
    existing = env.get("PYTHONPATH", "")
    if existing:
        paths.append(existing)
    env["PYTHONPATH"] = os.pathsep.join(paths)
    return env

def _resolve_python_executable(project_root: Path) -> str:
    for venv_name in (".venv", "venv", "env"):
        scripts_dir = project_root / venv_name / ("Scripts" if sys.platform == "win32" else "bin")
        py_exe = scripts_dir / ("python.exe" if sys.platform == "win32" else "python")
        if py_exe.is_file():
            return str(py_exe)
    return sys.executable

def run_local_modified_files_preflight(
    project_root: Path,
    modified_files: Optional[Iterable[Path]],
    *,
    timeout_sec: int = 30,
) -> Tuple[bool, str]:
    """変更ファイルに対する軽量なローカル構文・インポート事前検証を実行する。"""
    if not modified_files:
        return True, ""

    errors: List[str] = []
    py_modules: List[Tuple[Path, str]] = []
    node_bin: Optional[str] = None
    node_checked = False

    for raw_path in sorted({Path(p) for p in modified_files}, key=lambda p: str(p)):
        target = raw_path if raw_path.is_absolute() else (project_root / raw_path)
        if not target.is_file():
            continue
        suffix = target.suffix.lower()

        if suffix == ".py":
            # .pyc生成の副作用を避けるためインメモリcompileで構文検証する
            try:
                source = target.read_text(encoding="utf-8-sig")
                compile(source, str(target), "exec")
            except (SyntaxError, ValueError, OSError, UnicodeDecodeError) as exc:
                errors.append(f"[Python構文エラー] {target}: {exc}")
                continue
            duplicates = detect_duplicate_functions(target, source)
            if duplicates:
                errors.append(format_duplicate_errors(target, duplicates))
                continue
            mod_name = _resolve_python_module_name(project_root, target)
            if mod_name:
                py_modules.append((target, mod_name))

        elif suffix == ".json":
            try:
                json.loads(target.read_text(encoding="utf-8-sig"))
            except Exception as exc:
                errors.append(f"[JSON構文エラー] {target}: {exc}")

        elif suffix == ".toml" and _tomllib is not None:
            try:
                _tomllib.loads(target.read_text(encoding="utf-8-sig"))
            except Exception as exc:
                errors.append(f"[TOML構文エラー] {target}: {exc}")

        elif suffix in _JS_SUFFIXES:
            js_syntax_ok = True
            if not node_checked:
                node_bin = shutil.which("node")
                node_checked = True
            if node_bin:
                try:
                    proc = subprocess.run(
                        [node_bin, "--check", str(target)],
                        cwd=project_root,
                        stdout=subprocess.PIPE,
                        stderr=subprocess.STDOUT,
                        text=True,
                        encoding="utf-8",
                        errors="replace",
                        timeout=timeout_sec,
                    )
                    if proc.returncode != 0:
                        js_syntax_ok = False
                        detail = (proc.stdout or "").strip()
                        errors.append(f"[JS構文エラー] {target}:\n{detail}")
                except subprocess.TimeoutExpired:
                    js_syntax_ok = False
                    errors.append(f"[JS構文検証タイムアウト] {target} ({timeout_sec}秒)")
                except OSError:
                    pass
            if js_syntax_ok:
                try:
                    js_source = target.read_text(encoding="utf-8-sig")
                    duplicates = detect_duplicate_functions(target, js_source)
                    if duplicates:
                        errors.append(format_duplicate_errors(target, duplicates))
                except (OSError, UnicodeDecodeError):
                    pass

        elif suffix in _TS_SUFFIXES:
            try:
                ts_source = target.read_text(encoding="utf-8-sig")
                duplicates = detect_duplicate_functions(target, ts_source)
                if duplicates:
                    errors.append(format_duplicate_errors(target, duplicates))
            except (OSError, UnicodeDecodeError):
                pass

    if py_modules and not errors:
        py_exe = _resolve_python_executable(project_root)
        env = _build_python_env(project_root)
        mod_names = [m for _, m in py_modules]
        script = (
            "import importlib, sys\n"
            "for name in sys.argv[1:]:\n"
            "    importlib.import_module(name)\n"
        )
        try:
            proc = subprocess.run(
                [py_exe, "-c", script, *mod_names],
                cwd=project_root,
                env=env,
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout_sec,
            )
            if proc.returncode != 0:
                detail = (proc.stdout or "").strip()
                errors.append(f"[Pythonインポートエラー] {', '.join(mod_names)}:\n{detail}")
        except subprocess.TimeoutExpired:
            errors.append(f"[Pythonインポート検証タイムアウト] {', '.join(mod_names)} ({timeout_sec}秒)")
        except OSError as exc:
            errors.append(f"[Pythonインポート検証起動失敗] {exc}")

    if errors:
        return False, "\n".join(errors)
    return True, ""
