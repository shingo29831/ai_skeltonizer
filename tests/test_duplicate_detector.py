"""Module: @role: 関数・メソッド重複定義検知および事前検証・パッチ適用時チェックのユニットテストを提供する。"""

from pathlib import Path
from typing import Dict, Optional, Set

from aiskel.core.duplicate_detector import (
    detect_duplicate_functions,
    format_duplicate_errors,
)
from aiskel.core.patch.committer import (
    commit_patch_transaction,
    validate_duplicate_definitions,
)
from aiskel.core.preflight_check import run_local_modified_files_preflight

def test_python_no_duplicates_for_valid_patterns() -> None:
    source = (
        "from typing import overload\n"
        "\n"
        "@overload\n"
        "def parse(x: int) -> int: ...\n"
        "\n"
        "@overload\n"
        "def parse(x: str) -> str: ...\n"
        "\n"
        "def parse(x):\n"
        "    return x\n"
        "\n"
        "if True:\n"
        "    def branch_fn() -> int:\n"
        "        return 1\n"
        "else:\n"
        "    def branch_fn() -> int:\n"
        "        return 2\n"
        "\n"
        "class Alpha:\n"
        "    def __init__(self) -> None:\n"
        "        self._val = 0\n"
        "\n"
        "    @property\n"
        "    def val(self) -> int:\n"
        "        return self._val\n"
        "\n"
        "    @val.setter\n"
        "    def val(self, v: int) -> None:\n"
        "        self._val = v\n"
        "\n"
        "    @val.deleter\n"
        "    def val(self) -> None:\n"
        "        self._val = 0\n"
        "\n"
        "    def run(self) -> str:\n"
        "        return 'a'\n"
        "\n"
        "class Beta:\n"
        "    def run(self) -> str:\n"
        "        return 'b'\n"
    )
    assert detect_duplicate_functions("sample.py", source) == []

def test_python_detects_top_level_and_async_duplicates() -> None:
    source = (
        "def calc(x: int) -> int:\n"
        "    return x + 1\n"
        "\n"
        "def calc(x: int) -> int:\n"
        "    return x + 2\n"
        "\n"
        "async def fetch() -> str:\n"
        "    return 'a'\n"
        "\n"
        "async def fetch() -> str:\n"
        "    return 'b'\n"
    )
    dups = detect_duplicate_functions("sample.py", source)
    assert len(dups) == 2

    calc_dup = dups[0]
    assert calc_dup.name == "calc"
    assert calc_dup.first_line == 1
    assert calc_dup.duplicate_line == 4
    assert calc_dup.scope == "<module>"

    fetch_dup = dups[1]
    assert fetch_dup.name == "fetch"
    assert fetch_dup.first_line == 7
    assert fetch_dup.duplicate_line == 10
    assert fetch_dup.scope == "<module>"

    msg = format_duplicate_errors("sample.py", dups)
    assert "[関数重複エラー] sample.py: 'calc'" in msg
    assert "[関数重複エラー] sample.py: 'fetch'" in msg

def test_python_detects_duplicate_methods_in_same_class() -> None:
    source = (
        "class Service:\n"
        "    def execute(self) -> int:\n"
        "        return 1\n"
        "\n"
        "    def execute(self) -> int:\n"
        "        return 2\n"
    )
    dups = detect_duplicate_functions("service.py", source)
    assert len(dups) == 1
    assert dups[0].name == "execute"
    assert dups[0].first_line == 2
    assert dups[0].duplicate_line == 5
    assert "Service" in dups[0].scope

    msg = format_duplicate_errors("service.py", dups)
    assert "execute" in msg
    assert "Service" in msg

def test_js_ts_detects_duplicate_functions() -> None:
    dup_ts = (
        "export function helper(a: number): number {\n"
        "  return a + 1;\n"
        "}\n"
        "export function helper(a: number): number {\n"
        "  return a + 2;\n"
        "}\n"
    )
    dups = detect_duplicate_functions("util.ts", dup_ts)
    assert len(dups) == 1
    assert dups[0].name == "helper"

    clean_js = (
        "function first() { return 1; }\n"
        "function second() { return 2; }\n"
    )
    assert detect_duplicate_functions("util.js", clean_js) == []

def test_preflight_check_detects_and_passes_duplicates(tmp_path: Path) -> None:
    ok_py = tmp_path / "ok_mod.py"
    ok_py.write_text("def alpha() -> int:\n    return 1\n", encoding="utf-8")

    ok, detail = run_local_modified_files_preflight(tmp_path, [ok_py])
    assert ok is True
    assert detail == ""

    dup_py = tmp_path / "dup_mod.py"
    dup_py.write_text(
        "def alpha() -> int:\n    return 1\n\ndef alpha() -> int:\n    return 2\n",
        encoding="utf-8",
    )

    ok_dup, detail_dup = run_local_modified_files_preflight(tmp_path, [dup_py])
    assert ok_dup is False
    assert "[関数重複エラー]" in detail_dup
    assert "alpha" in detail_dup

    dup_ts = tmp_path / "dup_mod.ts"
    dup_ts.write_text(
        "function run() { return 1; }\nfunction run() { return 2; }\n",
        encoding="utf-8",
    )
    ok_ts, detail_ts = run_local_modified_files_preflight(tmp_path, [dup_ts])
    assert ok_ts is False
    assert "[関数重複エラー]" in detail_ts
    assert "run" in detail_ts

def test_validate_duplicate_definitions_rolls_back_invalid_file(tmp_path: Path) -> None:
    target = tmp_path / "mod.py"
    orig_code = "def greet() -> str:\n    return 'hi'\n"
    bad_code = (
        "def greet() -> str:\n    return 'hi'\n\n"
        "def greet() -> str:\n    return 'hello'\n"
    )
    file_contents: Dict[Path, Optional[str]] = {target: bad_code}
    original_contents: Dict[Path, Optional[str]] = {target: orig_code}
    modified_files: Set[Path] = {target}

    err_count, details, err_files = validate_duplicate_definitions(
        file_contents,
        modified_files,
        original_contents,
        tmp_path,
    )
    assert err_count == 1
    assert target in err_files
    assert target not in modified_files
    assert file_contents[target] == orig_code
    assert any("[関数重複エラー]" in d for d in details)

def test_commit_patch_transaction_blocks_duplicate_write(tmp_path: Path) -> None:
    target = tmp_path / "app.py"
    orig_code = "def main() -> int:\n    return 0\n"
    target.write_text(orig_code, encoding="utf-8")

    bad_code = (
        "def main() -> int:\n    return 0\n\n"
        "def main() -> int:\n    return 1\n"
    )
    result = commit_patch_transaction(
        file_contents={target: bad_code},
        original_contents={target: orig_code},
        modified_files={target},
        files_to_delete=set(),
        project_root=tmp_path,
        success_count=1,
        fail_count=0,
        skipped_count=0,
        failed_details=[],
        dry_run=False,
        show_diff=False,
        allowed_write_paths=[],
    )
    assert result.fail == 1
    assert any("[関数重複エラー]" in d for d in result.failed_details)
    assert target not in result.modified_files
    assert target.read_text(encoding="utf-8") == orig_code
