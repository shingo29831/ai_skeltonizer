"""Module: @role: 多言語マニフェストからの事前検証コマンド推論および設定スキーマ検証のユニットテストを提供する。"""
import json
from pathlib import Path

from aiskel.command_infer import format_inferred_commands_section, infer_project_commands
from aiskel.core.aistudio_config_infer import _validate_config_schema

def test_infer_python_pyproject_preflight(tmp_path: Path) -> None:
    (tmp_path / "pyproject.toml").write_text("[project]\nname = 'demo'\n", encoding="utf-8")
    pkg_dir = tmp_path / "src" / "demo_pkg"
    pkg_dir.mkdir(parents=True)
    (pkg_dir / "__init__.py").write_text("", encoding="utf-8")

    inferred = infer_project_commands(tmp_path)
    assert "python -m compileall -q src" in inferred.preflight_commands
    assert 'python -c "import demo_pkg"' in inferred.preflight_commands
    assert "preflight_command" in format_inferred_commands_section(inferred)

def test_infer_python_fallback_without_pyproject(tmp_path: Path) -> None:
    (tmp_path / "requirements.txt").write_text("requests\n", encoding="utf-8")
    pkg_dir = tmp_path / "myapp"
    pkg_dir.mkdir()
    (pkg_dir / "__init__.py").write_text("", encoding="utf-8")

    inferred = infer_project_commands(tmp_path)
    assert "python -m compileall -q ." in inferred.preflight_commands
    assert 'python -c "import myapp"' in inferred.preflight_commands

def test_infer_node_main_rejects_traversal_and_unsafe_chars(tmp_path: Path) -> None:
    outside = tmp_path / "outside.js"
    outside.write_text("console.log('x');\n", encoding="utf-8")
    proj = tmp_path / "proj"
    proj.mkdir()
    (proj / "package.json").write_text(
        json.dumps({"name": "p", "main": "../outside.js"}),
        encoding="utf-8",
    )

    inferred = infer_project_commands(proj)
    assert not any("node --check" in cmd for cmd in inferred.preflight_commands)

    (proj / "index.js").write_text("console.log('ok');\n", encoding="utf-8")
    (proj / "package.json").write_text(
        json.dumps({"name": "p", "main": "index.js"}),
        encoding="utf-8",
    )
    inferred_ok = infer_project_commands(proj)
    assert "node --check index.js" in inferred_ok.preflight_commands

def test_infer_multi_language_manifests(tmp_path: Path) -> None:
    (tmp_path / "go.mod").write_text("module example.com/app\n", encoding="utf-8")
    (tmp_path / "Cargo.toml").write_text("[package]\nname = 'app'\n", encoding="utf-8")
    (tmp_path / "pom.xml").write_text("<project></project>\n", encoding="utf-8")
    (tmp_path / "pubspec.yaml").write_text("name: app\nflutter:\n  uses-material-design: true\n", encoding="utf-8")
    (tmp_path / "Package.swift").write_text("// swift-tools-version:5.9\n", encoding="utf-8")
    (tmp_path / "App.csproj").write_text("<Project />\n", encoding="utf-8")

    inferred = infer_project_commands(tmp_path)
    assert "go vet ./..." in inferred.preflight_commands
    assert "cargo check --all-targets" in inferred.preflight_commands
    assert "mvn -q test-compile" in inferred.preflight_commands
    assert "flutter analyze" in inferred.preflight_commands
    assert "swift build" in inferred.preflight_commands
    assert "dotnet build --no-restore" in inferred.preflight_commands

def test_validate_config_schema_preflight_command() -> None:
    assert _validate_config_schema({"preflight_command": "npx tsc --noEmit"}) is None
    assert _validate_config_schema({"preflight_command": ["python -m compileall -q src"]}) is None
    assert _validate_config_schema({"preflight_command": 123}) is not None
