"""Module: @role: ai_meta設定・書き込みパスポリシー・肥大化情報からプロンプト用制約テキストを抽出・整形する。"""
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Mapping, Optional, Sequence, Tuple

AUTO_ORGANIZE_OPTIONS_HEADER = "### Auto Organize Options"
DEFAULT_MAX_SPLIT_TARGETS_DISPLAY = 10

from .write_path_policy import WritePathPolicy, format_write_path_policy_prompt
from .write_path_policy_loader import load_write_path_policy_from_meta

@dataclass(frozen=True)
class SplitTargetFile:
    """プロンプト制約生成向けの分割対象ファイル情報。"""

    rel_path: str
    lines: int
    chars: int
    exceeds_lines: bool
    exceeds_chars: bool

@dataclass(frozen=True)
class SplitTargetPolicyInfo:
    """設定ファイルおよび肥大化検出に基づく分割対象ファイル制約情報。"""

    max_lines: int
    max_chars: int
    exclude_paths: Tuple[str, ...]
    has_explicit_config: bool
    split_targets: Tuple[SplitTargetFile, ...]

@dataclass(frozen=True)
class OrganizeOptions:
    """自動整理で選択可能なオプション（コード分割・ファイル名変更・ファイル階層変更）を保持する。"""

    allow_split: bool = False
    allow_rename: bool = False
    allow_move: bool = False

    def __post_init__(self) -> None:
        for field_name in ("allow_split", "allow_rename", "allow_move"):
            if not isinstance(getattr(self, field_name), bool):
                raise ValueError(f"{field_name} を真偽値で指定してください")

    @property
    def any_enabled(self) -> bool:
        return self.allow_split or self.allow_rename or self.allow_move

    @property
    def allows_reorganize(self) -> bool:
        return self.allow_rename or self.allow_move

    def to_dict(self) -> Dict[str, bool]:
        return {
            "allow_split": self.allow_split,
            "allow_rename": self.allow_rename,
            "allow_move": self.allow_move,
        }

def resolve_organize_options(
    organize_options: Optional[OrganizeOptions] = None,
    *,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
) -> OrganizeOptions:
    """個別フラグ・OrganizeOptions・従来のallow_reorganizeを統合して正規化する。"""
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")
    for name, val in (
        ("allow_split", allow_split),
        ("allow_rename", allow_rename),
        ("allow_move", allow_move),
        ("allow_reorganize", allow_reorganize),
    ):
        if val is not None and not isinstance(val, bool):
            raise ValueError(f"{name} を真偽値で指定してください")

    resolved_split = (
        allow_split
        if allow_split is not None
        else (organize_options.allow_split if organize_options is not None else False)
    )
    resolved_rename = (
        allow_rename
        if allow_rename is not None
        else (
            organize_options.allow_rename
            if organize_options is not None
            else (allow_reorganize if allow_reorganize is not None else False)
        )
    )
    resolved_move = (
        allow_move
        if allow_move is not None
        else (
            organize_options.allow_move
            if organize_options is not None
            else (allow_reorganize if allow_reorganize is not None else False)
        )
    )
    return OrganizeOptions(
        allow_split=resolved_split,
        allow_rename=resolved_rename,
        allow_move=resolved_move,
    )

def extract_organize_options_from_mapping(
    payload: Mapping[str, object],
    *,
    default_allow_reorganize: Optional[bool] = None,
    flat_keys: Tuple[str, ...] = ("allow_split", "allow_rename", "allow_move"),
) -> Tuple[Optional[OrganizeOptions], Optional[str]]:
    """辞書ペイロードからネスト形式・フラット形式の自動整理オプションを抽出・検証する。"""
    has_dict = "organize_options" in payload and payload.get("organize_options") is not None
    has_flat = any(key in payload and payload.get(key) is not None for key in flat_keys)
    raw_opts = payload.get("organize_options")
    if has_dict and not isinstance(raw_opts, dict):
        return None, "organize_options をオブジェクトで指定してください"

    if not has_dict and not has_flat:
        return None, None

    opts_dict: Dict[str, object] = dict(raw_opts) if isinstance(raw_opts, dict) else {}
    parsed: Dict[str, Optional[bool]] = {}
    for key in ("allow_split", "allow_rename", "allow_move"):
        raw_val = payload.get(key) if (key in payload and payload.get(key) is not None) else opts_dict.get(key)
        if raw_val is not None and not isinstance(raw_val, bool):
            return None, f"{key} を真偽値で指定してください"
        parsed[key] = raw_val

    return resolve_organize_options(
        allow_split=parsed["allow_split"],
        allow_rename=parsed["allow_rename"],
        allow_move=parsed["allow_move"],
        allow_reorganize=default_allow_reorganize,
    ), None

def format_organize_options_prompt(options: OrganizeOptions) -> str:
    """選択された自動整理オプションに応じた指示テキストを生成する（全て未選択時は空文字）。"""
    if not isinstance(options, OrganizeOptions):
        raise ValueError("options を OrganizeOptions 型で指定してください")
    if not options.any_enabled:
        return ""

    lines: List[str] = [
        AUTO_ORGANIZE_OPTIONS_HEADER,
        (
            f"- Active options: コード分割={options.allow_split} / "
            f"ファイル名変更={options.allow_rename} / ファイル階層変更={options.allow_move}"
        ),
    ]
    if options.allow_split:
        lines.append(
            "- 【コード分割（許可）】: 肥大化ファイル（`### Split Target Files & Bloat Thresholds` 対象や目安500行・25,000文字以上）や"
            "複数責務が混在するモジュールを凝集度の高い別モジュールへ分割すること。"
            "分割時は既存の公開API・再エクスポート（公開ファサード互換）および参照元 `import` を同一パッチ内で整合維持すること。"
        )
    else:
        lines.append(
            "- 【コード分割（対象外）】: 自動整理としての新たなモジュール分割は指示されていないため、不要なファイル分割は行わないこと。"
        )

    if options.allow_rename:
        lines.append(
            "- 【ファイル名変更（許可）】: 責務や命名規則に沿った分かりやすいファイル名へのリネーム（`名前変更: old -> new`）を行ってよい。"
            "リネーム時は関連する全ての `import`・再エクスポート・テスト・設定参照を漏れなく同一パッチ内で更新すること。"
        )
    else:
        lines.append(
            "- 【ファイル名変更（禁止）】: 既存ファイルのファイル名（basename）は一切変更しないこと（削除＋新規作成による実質的なリネームも禁止）。"
        )

    if options.allow_move:
        lines.append(
            "- 【ファイル階層変更（許可）】: 責務・レイヤー・ドメインに応じたサブディレクトリ／サブパッケージへの移動（`移動: old -> new`）"
            "および新規サブパッケージ作成時の `__init__.py`（`@role` 記述）配置を行ってよい。"
            "移動に伴う全ての `import`・再エクスポート・テスト・設定参照を同一パッチ内で整合更新すること。"
        )
    else:
        lines.append(
            "- 【ファイル階層変更（禁止）】: 既存ファイルのディレクトリ階層移動は行わず、現在のディレクトリ構成を維持すること。"
        )
    return "\n".join(lines)

def load_split_target_info_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    target_files: Optional[List[Path]] = None,
    write_policy: Optional[WritePathPolicy] = None,
    respect_write_policy: bool = True,
) -> SplitTargetPolicyInfo:
    """ai_meta設定および肥大化検出ロジックから分割対象ファイル情報を抽出する。"""
    from .config import load_bloat_config_from_meta
    from .core.bloat_detector import (
        DEFAULT_BLOAT_MAX_CHARS,
        DEFAULT_BLOAT_MAX_LINES,
        detect_bloated_files,
    )

    resolved_root = project_root.resolve()
    normalized_targets: Optional[List[Path]] = None
    if target_files is not None:
        normalized_targets = [
            (p if p.is_absolute() else (resolved_root / p)).resolve()
            for p in target_files
        ]

    cfg_lines, cfg_chars, exclude_set = load_bloat_config_from_meta(resolved_root, output_dir)
    max_lines = cfg_lines if cfg_lines is not None else DEFAULT_BLOAT_MAX_LINES
    max_chars = cfg_chars if cfg_chars is not None else DEFAULT_BLOAT_MAX_CHARS
    sorted_excludes = tuple(sorted(exclude_set))
    has_explicit_config = (
        cfg_lines is not None
        or cfg_chars is not None
        or bool(sorted_excludes)
    )

    if respect_write_policy and write_policy is None:
        write_policy = load_write_path_policy_from_meta(resolved_root, output_dir)

    try:
        bloated = detect_bloated_files(
            project_root=resolved_root,
            target_files=normalized_targets,
            max_lines=max_lines,
            max_chars=max_chars,
            exclude_paths=exclude_set,
        )
    except OSError:
        bloated = []

    targets: List[SplitTargetFile] = []
    for item in bloated:
        # なぜ必要か: 書き込み禁止ファイルへの分割指示によるポリシー違反を防ぐため
        if respect_write_policy and write_policy is not None and write_policy.is_active:
            if not write_policy.is_allowed(item.path):
                continue
        targets.append(
            SplitTargetFile(
                rel_path=item.rel_path,
                lines=item.lines,
                chars=item.chars,
                exceeds_lines=item.exceeds_lines,
                exceeds_chars=item.exceeds_chars,
            )
        )

    return SplitTargetPolicyInfo(
        max_lines=max_lines,
        max_chars=max_chars,
        exclude_paths=sorted_excludes,
        has_explicit_config=has_explicit_config,
        split_targets=tuple(targets),
    )

def _normalize_rel_path(path_str: str) -> str:
    normalized = path_str.replace("\\", "/").strip()
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized

def _select_display_split_targets(
    targets: Tuple[SplitTargetFile, ...],
    scope_paths: Optional[Sequence[str]],
    max_items: Optional[int],
) -> Tuple[List[SplitTargetFile], int]:
    """スコープ内ファイルを優先し、スコープ外を上位max_items件に制限して (表示対象, 省略件数) を返す。"""
    if not targets:
        return [], 0

    normalized_scope = (
        {_normalize_rel_path(p) for p in scope_paths if p}
        if scope_paths
        else set()
    )
    if normalized_scope:
        in_scope = [t for t in targets if _normalize_rel_path(t.rel_path) in normalized_scope]
        out_scope = [t for t in targets if _normalize_rel_path(t.rel_path) not in normalized_scope]
    else:
        in_scope = []
        out_scope = list(targets)

    if max_items is None:
        displayed = in_scope + out_scope
    else:
        limit = max(0, max_items)
        displayed = in_scope + out_scope[:limit]

    omitted_count = max(0, len(targets) - len(displayed))
    return displayed, omitted_count

def format_split_targets_prompt(
    info: SplitTargetPolicyInfo,
    include_rules_when_empty: bool = True,
    *,
    scope_paths: Optional[Sequence[str]] = None,
    max_items: Optional[int] = DEFAULT_MAX_SPLIT_TARGETS_DISPLAY,
) -> str:
    """分割対象ファイル情報および肥大化判定ルールをプロンプト埋め込み用セクション文字列へ整形する。"""
    if not info.split_targets and not (include_rules_when_empty and info.has_explicit_config):
        return ""

    lines: List[str] = [
        "### Split Target Files & Bloat Thresholds",
        f"- Split thresholds: lines >= {info.max_lines} or chars >= {info.max_chars:,}",
    ]
    if info.exclude_paths:
        # なぜ必要か: 除外パターン全件展開によるトークン浪費を抑えつつ設定有無を伝えるため
        lines.append(f"- Excluded from split check: {len(info.exclude_paths)} patterns configured")

    if info.split_targets:
        displayed_targets, omitted_count = _select_display_split_targets(
            info.split_targets,
            scope_paths=scope_paths,
            max_items=max_items,
        )
        lines.append("- Files currently exceeding thresholds (prioritize splitting into modular files):")
        for item in displayed_targets:
            reasons: List[str] = []
            if item.exceeds_lines:
                reasons.append("lines")
            if item.exceeds_chars:
                reasons.append("chars")
            reason_suffix = f"; {'+'.join(reasons)}" if reasons else ""
            lines.append(
                f"  - {item.rel_path} ({item.lines} lines, {item.chars:,} chars{reason_suffix})"
            )
        if omitted_count > 0:
            lines.append(f"  - ... and {omitted_count} more files exceeding thresholds")
    else:
        lines.append("- Current bloated files: none (avoid exceeding the thresholds above when editing)")

    # なぜ必要か: core層との循環依存を避けつつ肥大化フラグ定数を単一ソースで参照するため
    from .core.bloat_detector import BLOAT_FLAG_MARK

    lines.append(
        f"- Split & facade rule: Split bloated or mixed-responsibility edited files "
        f"(and split files flagged `{BLOAT_FLAG_MARK}` in `aiskel c` as much as possible when modifying them) into cohesive modules "
        "while preserving public interfaces/facades via re-exports or import updates (never modify write-denied paths)."
    )
    return "\n".join(lines)

def format_reorganize_policy_prompt(
    allow_reorganize: bool = False,
    *,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
) -> str:
    """階層構造・ファイル名変更・コード分割許可オプションに応じた制約プロンプト文字列を生成する。"""
    if not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")

    # なぜ必要か: prompt_constraintsとcore間の循環インポートを避けつつ見出し定数を共有するため
    from .core.aistudio_prompt_rules import REORGANIZE_POLICY_CONSTRAINTS_HEADER

    has_granular = (
        organize_options is not None
        or allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    )
    if not has_granular:
        eff_split = False
        eff_rename = allow_reorganize
        eff_move = allow_reorganize
    else:
        resolved = resolve_organize_options(
            organize_options,
            allow_split=allow_split,
            allow_rename=allow_rename,
            allow_move=allow_move,
            allow_reorganize=allow_reorganize,
        )
        eff_split = resolved.allow_split
        eff_rename = resolved.allow_rename
        eff_move = resolved.allow_move

    if not has_granular and eff_rename and eff_move and not eff_split:
        return "\n".join(
            [
                REORGANIZE_POLICY_CONSTRAINTS_HEADER,
                "- Reorganize mode: ALLOWED (階層移動・ファイル名変更・サブパッケージ化を許可)",
                "- 修正中・新規作成ファイルの責務やレイヤーに応じたサブディレクトリ／サブパッケージ化、"
                "既存ファイルの移動（`移動: old -> new`）、および責務に沿ったファイル名変更（`名前変更: old -> new`）を許可する。",
                "- サブパッケージ作成時は直下に `__init__.py`（公開ファサード・`@role`）を配置し、"
                "移動・リネームに伴う全ての `import`・再エクスポート・テスト参照を同一パッチ内で整合更新すること（書き込み禁止対象は変更不可）。",
            ]
        )

    if not eff_rename and not eff_move and not eff_split:
        return "\n".join(
            [
                REORGANIZE_POLICY_CONSTRAINTS_HEADER,
                "- Reorganize mode: RESTRICTED (既存ファイルの階層移動・ファイル名変更を禁止)",
                "- 【厳守】既存ファイルのファイル名変更（リネーム）および既存ディレクトリ階層からの移動"
                "（`移動:` / `名前変更:` や削除＋新規作成による実質的な移動・リネーム）は禁止する。",
                "- 既存のファイル名・ディレクトリ構造・公開ファサードを維持したまま、"
                "既存構造内での最小限の新規ファイル作成・肥大化分割（元ファイルでの再エクスポートによる互換維持）のみを許可する。",
            ]
        )

    if eff_move and eff_rename:
        mode_line = "- Reorganize mode: ALLOWED (階層移動・ファイル名変更・サブパッケージ化を許可)"
    elif eff_move and not eff_rename:
        mode_line = "- Reorganize mode: PARTIAL (階層移動・サブパッケージ化を許可／ファイル名変更は禁止)"
    elif not eff_move and eff_rename:
        mode_line = "- Reorganize mode: PARTIAL (ファイル名変更を許可／既存ファイルの階層移動は禁止)"
    else:
        mode_line = "- Reorganize mode: RESTRICTED (既存ファイルの階層移動・ファイル名変更を禁止)"

    lines: List[str] = [
        REORGANIZE_POLICY_CONSTRAINTS_HEADER,
        mode_line,
        (
            f"- Active options: コード分割={eff_split} / "
            f"ファイル名変更={eff_rename} / ファイル階層変更={eff_move}"
        ),
    ]
    if eff_split:
        lines.append(
            "- 【コード分割（許可）】: 肥大化ファイルや責務混在ファイルを凝集モジュールへ分割し、"
            "公開ファサード互換（再エクスポートまたは参照元 `import` 更新）を同一パッチ内で維持すること。"
        )
    else:
        lines.append(
            "- 【コード分割（対象外）】: 不要なファイル分割は行わないこと。"
        )

    if eff_rename:
        lines.append(
            "- 【ファイル名変更（許可）】: 責務や命名規則に沿った既存ファイル名変更（`名前変更: old -> new`）を許可する。"
        )
    else:
        lines.append(
            "- 【ファイル名変更（禁止）】: 既存ファイルのファイル名（basename）変更（`名前変更:` や削除＋新規作成による実質的なリネーム）は禁止する。"
        )

    if eff_move:
        lines.append(
            "- 【ファイル階層変更（許可）】: 責務・レイヤーに応じたサブディレクトリ／サブパッケージ化、"
            "既存ファイル移動（`移動: old -> new`）、および新規サブパッケージ直下への `__init__.py`（`@role`）配置を許可する。"
        )
    else:
        lines.append(
            "- 【ファイル階層変更（禁止）】: 既存ファイルのディレクトリ階層からの移動（別ディレクトリへの `移動:`）は禁止する。"
        )

    if eff_move or eff_rename:
        lines.append(
            "- 移動・リネームに伴う全ての `import`・再エクスポート・テスト参照を同一パッチ内で整合更新すること（書き込み禁止対象は変更不可）。"
        )
    return "\n".join(lines)

def load_prompt_constraints_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    target_files: Optional[List[Path]] = None,
    include_write_policy: bool = True,
    include_split_targets: bool = True,
    include_split_rules_when_empty: bool = True,
    allow_reorganize: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    *,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    scope_paths: Optional[Sequence[str]] = None,
    max_split_targets: Optional[int] = DEFAULT_MAX_SPLIT_TARGETS_DISPLAY,
) -> str:
    """設定ファイル・ポリシーからホワイトリスト／ブラックリスト・分割対象・階層変更制約テキストを生成する。"""
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")
    effective_options: Optional[OrganizeOptions] = organize_options
    if (
        allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    ):
        effective_options = resolve_organize_options(
            organize_options,
            allow_split=allow_split,
            allow_rename=allow_rename,
            allow_move=allow_move,
            allow_reorganize=allow_reorganize,
        )

    sections: List[str] = []
    policy: Optional[WritePathPolicy] = None
    effective_include_split = include_split_targets and not (
        effective_options is not None and effective_options.any_enabled and not effective_options.allow_split
    )

    if include_write_policy or effective_include_split:
        policy = load_write_path_policy_from_meta(project_root, output_dir)

    if include_write_policy and policy is not None:
        policy_text = format_write_path_policy_prompt(policy)
        if policy_text:
            sections.append(policy_text)

    if effective_include_split:
        split_info = load_split_target_info_from_meta(
            project_root=project_root,
            output_dir=output_dir,
            target_files=target_files,
            write_policy=policy,
            respect_write_policy=True,
        )
        split_text = format_split_targets_prompt(
            split_info,
            include_rules_when_empty=include_split_rules_when_empty,
            scope_paths=scope_paths,
            max_items=max_split_targets,
        )
        if split_text:
            sections.append(split_text)

    if effective_options is not None:
        if allow_reorganize is not None or effective_options.any_enabled:
            effective_reorg = (
                allow_reorganize
                if allow_reorganize is not None
                else effective_options.allows_reorganize
            )
            sections.append(
                format_reorganize_policy_prompt(
                    effective_reorg,
                    organize_options=effective_options,
                )
            )
    elif allow_reorganize is not None:
        sections.append(format_reorganize_policy_prompt(allow_reorganize))

    return "\n\n".join(sections)
