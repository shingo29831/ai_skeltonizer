"""Module: @role: パッチ適用トランザクション中の仮想ファイルバッファおよび集計状態のデータモデルを定義する。"""

from dataclasses import dataclass, field
from enum import Enum
from pathlib import Path
from typing import TYPE_CHECKING, Dict, FrozenSet, List, Optional, Set

if TYPE_CHECKING:
    from .rebase import FileEditHistory

class PatchOpMode(str, Enum):
    """パッチブロックの操作種別を表す最小フラグ対応モード。"""

    AUTO = "auto"        # フラグなし（既存互換: search/replace の空判定で推定）
    REPLACE = "replace"  # R: ピンポイント検索置換（==== 必須）
    DELETE = "delete"    # D: 確実な削除（==== 省略可）
    WRITE = "write"      # W: ファイル全体の新規作成・全置換（==== 省略可）
    APPEND = "append"    # A: ファイル末尾への追記（==== 省略可）
    PREPEND = "prepend"  # P: ファイル先頭への追記（==== 省略可）
    BLOCK = "block"      # B: 関数・クラス単位の構文ブロック置換（==== 省略可）

PATCH_OP_FLAG_MAP: Dict[str, PatchOpMode] = {
    "r": PatchOpMode.REPLACE,
    "replace": PatchOpMode.REPLACE,
    "d": PatchOpMode.DELETE,
    "del": PatchOpMode.DELETE,
    "delete": PatchOpMode.DELETE,
    "w": PatchOpMode.WRITE,
    "write": PatchOpMode.WRITE,
    "new": PatchOpMode.WRITE,
    "create": PatchOpMode.WRITE,
    "a": PatchOpMode.APPEND,
    "append": PatchOpMode.APPEND,
    "p": PatchOpMode.PREPEND,
    "prepend": PatchOpMode.PREPEND,
    "b": PatchOpMode.BLOCK,
    "block": PatchOpMode.BLOCK,
}

SINGLE_SECTION_OP_MODES: FrozenSet[PatchOpMode] = frozenset(
    {
        PatchOpMode.DELETE,
        PatchOpMode.WRITE,
        PatchOpMode.APPEND,
        PatchOpMode.PREPEND,
        PatchOpMode.BLOCK,
    }
)

@dataclass
class PatchApplyState:
    """インメモリ仮想バッファによるパッチ適用中の変更状態と成否集計を保持する。"""

    fail_count: int = 0
    failed_details: List[str] = field(default_factory=list)
    success_count: int = 0
    skipped_count: int = 0
    modified_files: Set[Path] = field(default_factory=set)
    files_to_delete: Set[Path] = field(default_factory=set)
    file_contents: Dict[Path, Optional[str]] = field(default_factory=dict)
    original_contents: Dict[Path, Optional[str]] = field(default_factory=dict)
    binary_contents: Dict[Path, bytes] = field(default_factory=dict)
    move_sources: Dict[Path, Path] = field(default_factory=dict)
    extra_allowed_dirs: Set[Path] = field(default_factory=set)
    case_rename_targets: Set[Path] = field(default_factory=set)
    edit_histories: Dict[Path, "FileEditHistory"] = field(default_factory=dict)
