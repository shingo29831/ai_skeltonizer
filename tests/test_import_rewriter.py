"""Module: @role: ファイル移動・リネーム時のインポート自動書き換えおよびパッチ適用連携のユニットテストを提供する。"""

from pathlib import Path

from aiskel.core.import_rewriter import (
    apply_rewrite_result,
    build_move_map,
    build_move_map_for_moves,
    rewrite_imports_for_moves,
)
from aiskel.core.patch.applier import apply_patch

def _write_files(root: Path, files: dict[str, str]) -> None:
    for rel_path, content in files.items():
        target = root / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")

def test_python_absolute_and_from_imports(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/utils.py": "def helper() -> int:\n    return 1\n",
            "src/myapp/consumer.py": (
                "import myapp.utils\n"
                "import src.myapp.utils as src_utils\n"
                "from myapp.utils import helper\n"
                "from myapp import utils\n"
            ),
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/myapp/utils.py": "src/myapp/common/helpers.py"},
    )
    assert result.has_changes
    assert "src/myapp/consumer.py" in result.updated_files

    written = apply_rewrite_result(tmp_path, result)
    assert written == ["src/myapp/consumer.py"]

    updated = (tmp_path / "src/myapp/consumer.py").read_text(encoding="utf-8")
    assert "import myapp.common.helpers\n" in updated
    assert "import src.myapp.common.helpers as src_utils\n" in updated
    assert "from myapp.common.helpers import helper\n" in updated
    assert "from myapp.common import helpers as utils\n" in updated

def test_python_relative_imports_and_moved_self_imports(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/base.py": "BASE = 1\n",
            "src/myapp/service.py": (
                "from .base import BASE\n"
                "from . import base\n"
            ),
            "src/myapp/caller.py": "from .service import BASE\n",
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/myapp/service.py": "src/myapp/domain/service.py"},
    )
    assert set(result.updated_files) == {
        "src/myapp/caller.py",
        "src/myapp/domain/service.py",
    }

    caller_updated = result.changes["src/myapp/caller.py"].updated_content
    assert caller_updated == "from .domain.service import BASE\n"

    self_updated = result.changes["src/myapp/domain/service.py"].updated_content
    assert "from ..base import BASE\n" in self_updated
    assert "from .. import base\n" in self_updated

def test_python_relative_import_falls_back_to_absolute_across_packages(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "pkg_a/__init__.py": "",
            "pkg_a/core.py": "X = 1\n",
            "pkg_a/worker.py": "from .core import X\n",
            "pkg_b/__init__.py": "",
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"pkg_a/worker.py": "pkg_b/worker.py"},
    )
    assert result.updated_files == ["pkg_b/worker.py"]
    assert result.changes["pkg_b/worker.py"].updated_content == "from pkg_a.core import X\n"

def test_python_ignores_comments_and_strings(tmp_path: Path) -> None:
    original = (
        "# import myapp.utils\n"
        'TEXT = "from myapp.utils import helper"\n'
        'DOC = """import myapp.utils"""\n'
        "from myapp.utils import helper\n"
    )
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/utils.py": "def helper() -> None:\n    pass\n",
            "src/myapp/main.py": original,
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/myapp/utils.py": "src/myapp/common/utils.py"},
    )
    updated = result.changes["src/myapp/main.py"].updated_content
    assert "# import myapp.utils\n" in updated
    assert 'TEXT = "from myapp.utils import helper"\n' in updated
    assert 'DOC = """import myapp.utils"""\n' in updated
    assert "from myapp.common.utils import helper\n" in updated
    assert result.changes["src/myapp/main.py"].rewrite_count == 1

def test_js_ts_relative_import_export_require_and_moved_self(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/shared.ts": "export const S = 1;\n",
            "src/utils.ts": "import { S } from './shared';\nexport const U = S;\n",
            "src/app.ts": (
                "import { U } from './utils';\n"
                "import { U as U2 } from './utils.js';\n"
                "export { U } from './utils';\n"
                "const req = require('./utils');\n"
                "const dyn = import('./utils');\n"
            ),
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/utils.ts": "src/common/helpers.ts"},
    )
    assert set(result.updated_files) == {"src/app.ts", "src/common/helpers.ts"}

    app_updated = result.changes["src/app.ts"].updated_content
    assert "import { U } from './common/helpers';\n" in app_updated
    assert "import { U as U2 } from './common/helpers.js';\n" in app_updated
    assert "export { U } from './common/helpers';\n" in app_updated
    assert "const req = require('./common/helpers');\n" in app_updated
    assert "const dyn = import('./common/helpers');\n" in app_updated

    moved_updated = result.changes["src/common/helpers.ts"].updated_content
    assert "import { S } from '../shared';\n" in moved_updated

def test_js_ts_ignores_comments_strings_and_member_require(tmp_path: Path) -> None:
    original = (
        "// import { U } from './utils';\n"
        "/* export { U } from './utils'; */\n"
        "const tpl = `import { U } from './utils'`;\n"
        "const str = './utils';\n"
        "const member = loader.require('./utils');\n"
        "import { U } from './utils';\n"
    )
    _write_files(
        tmp_path,
        {
            "src/utils.ts": "export const U = 1;\n",
            "src/index.ts": original,
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/utils.ts": "src/lib/utils.ts"},
    )
    updated = result.changes["src/index.ts"].updated_content
    assert "// import { U } from './utils';\n" in updated
    assert "/* export { U } from './utils'; */\n" in updated
    assert "const tpl = `import { U } from './utils'`;\n" in updated
    assert "const str = './utils';\n" in updated
    assert "const member = loader.require('./utils');\n" in updated
    assert "import { U } from './lib/utils';\n" in updated
    assert result.changes["src/index.ts"].rewrite_count == 1

def test_apply_patch_move_auto_rewrites_imports(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/old_mod.py": "VALUE = 42\n",
            "src/myapp/main.py": "from myapp.old_mod import VALUE\n",
        },
    )

    patch_text = "移動: src/myapp/old_mod.py -> src/myapp/sub/new_mod.py\n"
    result = apply_patch(patch_text, tmp_path)

    success, fail = result[0], result[1]
    assert success == 1
    assert fail == 0
    assert not (tmp_path / "src/myapp/old_mod.py").exists()
    assert (tmp_path / "src/myapp/sub/new_mod.py").is_file()

    main_content = (tmp_path / "src/myapp/main.py").read_text(encoding="utf-8")
    assert main_content == "from myapp.sub.new_mod import VALUE\n"

    auto_updated = [
        Path(p).resolve().relative_to(tmp_path.resolve()).as_posix()
        for p in getattr(result, "auto_updated_imports", [])
    ]
    assert "src/myapp/main.py" in auto_updated

def test_build_move_map_for_file_and_directory_before_and_after_move(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/pkg/a.py": "A = 1\n",
            "src/pkg/sub/b.py": "B = 2\n",
            "src/pkg/__pycache__/a.cpython-311.pyc": "ignored",
        },
    )

    before_map = build_move_map(tmp_path, Path("src/pkg"), Path("src/moved_pkg"))
    assert before_map == {
        "src/pkg/a.py": "src/moved_pkg/a.py",
        "src/pkg/sub/b.py": "src/moved_pkg/sub/b.py",
    }

    (tmp_path / "src/pkg").rename(tmp_path / "src/moved_pkg")
    after_map = build_move_map(tmp_path, Path("src/pkg"), Path("src/moved_pkg"))
    assert after_map == before_map

    single_map = build_move_map(tmp_path, Path("src/moved_pkg/a.py"), Path("src/moved_pkg/a2.py"))
    assert single_map == {"src/moved_pkg/a.py": "src/moved_pkg/a2.py"}
    assert build_move_map(tmp_path, Path("."), Path("src/moved_pkg")) == {}

def test_rewrite_after_disk_move_and_js_index_omission(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/ui/Button/index.ts": "export const Button = () => null;\n",
            "src/app.ts": "import { Button } from './ui/Button';\n",
        },
    )

    (tmp_path / "src/components").mkdir(parents=True, exist_ok=True)
    (tmp_path / "src/ui/Button").rename(tmp_path / "src/components/Button")
    move_map = build_move_map(tmp_path, Path("src/ui/Button"), Path("src/components/Button"))

    result = rewrite_imports_for_moves(tmp_path, move_map)
    assert result.updated_files == ["src/app.ts"]
    assert result.changes["src/app.ts"].updated_content == "import { Button } from './components/Button';\n"

def test_python_syntax_error_records_warning_without_aborting(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/utils.py": "X = 1\n",
            "src/myapp/broken.py": "def broken(:\n",
            "src/myapp/valid.py": "from myapp.utils import X\n",
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/myapp/utils.py": "src/myapp/core/utils.py"},
    )
    assert result.updated_files == ["src/myapp/valid.py"]
    assert result.changes["src/myapp/valid.py"].updated_content == "from myapp.core.utils import X\n"
    assert any("src/myapp/broken.py" in w for w in result.warnings)

def test_python_partial_submodule_split_import(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/utils.py": "U = 1\n",
            "src/myapp/other.py": "O = 2\n",
            "src/myapp/consumer.py": "from myapp import utils, other\n",
        },
    )

    result = rewrite_imports_for_moves(
        tmp_path,
        {"src/myapp/utils.py": "src/myapp/common/helpers.py"},
    )
    assert result.updated_files == ["src/myapp/consumer.py"]
    updated = result.changes["src/myapp/consumer.py"].updated_content
    assert "from myapp import other\n" in updated
    assert "from myapp.common import helpers as utils\n" in updated

def test_directory_move_rewrites_external_and_internal_python_imports(tmp_path: Path) -> None:
    _write_files(
        tmp_path,
        {
            "src/myapp/__init__.py": "",
            "src/myapp/old_pkg/__init__.py": "",
            "src/myapp/old_pkg/a.py": "A = 1\n",
            "src/myapp/old_pkg/b.py": "from myapp.old_pkg.a import A\n",
            "src/myapp/main.py": "from myapp.old_pkg import a\nfrom myapp.old_pkg.b import A\n",
        },
    )

    (tmp_path / "src/myapp/new_pkg").parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / "src/myapp/old_pkg").rename(tmp_path / "src/myapp/new_pkg")
    move_map = build_move_map_for_moves(
        tmp_path,
        [(Path("src/myapp/old_pkg"), Path("src/myapp/new_pkg"))],
    )

    result = rewrite_imports_for_moves(tmp_path, move_map)
    assert set(result.updated_files) == {
        "src/myapp/main.py",
        "src/myapp/new_pkg/b.py",
    }
    assert result.changes["src/myapp/new_pkg/b.py"].updated_content == "from myapp.new_pkg.a import A\n"
    main_updated = result.changes["src/myapp/main.py"].updated_content
    assert "from myapp.new_pkg import a\n" in main_updated
    assert "from myapp.new_pkg.b import A\n" in main_updated
