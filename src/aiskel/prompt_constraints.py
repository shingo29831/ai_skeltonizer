"""Module: @role: ai_meta設定・書き込みパスポリシー・肥大化情報からプロンプト用制約テキストを抽出・整形する。"""
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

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

def format_split_targets_prompt(
    info: SplitTargetPolicyInfo,
    include_rules_when_empty: bool = True,
) -> str:
    """分割対象ファイル情報および肥大化判定ルールをプロンプト埋め込み用セクション文字列へ整形する。"""
    if not info.split_targets and not (include_rules_when_empty and info.has_explicit_config):
        return ""

    lines: List[str] = [
        "### Split Target Files & Bloat Thresholds",
        f"- Split thresholds: lines >= {info.max_lines} or chars >= {info.max_chars:,}",
    ]
    if info.exclude_paths:
        lines.append(f"- Excluded from split check: {', '.join(info.exclude_paths)}")

    if info.split_targets:
        lines.append("- Files currently exceeding thresholds (prioritize splitting into modular files):")
        for item in info.split_targets:
            reasons: List[str] = []
            if item.exceeds_lines:
                reasons.append("lines")
            if item.exceeds_chars:
                reasons.append("chars")
            reason_suffix = f"; {'+'.join(reasons)}" if reasons else ""
            lines.append(
                f"  - {item.rel_path} ({item.lines} lines, {item.chars:,} chars{reason_suffix})"
            )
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

def format_reorganize_policy_prompt(allow_reorganize: bool = False) -> str:
    """階層構造・ファイル名変更許可オプションに応じた制約プロンプト文字列を生成する。"""
    if not isinstance(allow_reorganize, bool):
        raise ValueError("allow_reorganize を真偽値で指定してください")

    # なぜ必要か: prompt_constraintsとcore間の循環インポートを避けつつ見出し定数を共有するため
    from .core.aistudio_prompt_rules import REORGANIZE_POLICY_CONSTRAINTS_HEADER

    if allow_reorganize:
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

def load_prompt_constraints_from_meta(
    project_root: Path,
    output_dir: Optional[Path] = None,
    target_files: Optional[List[Path]] = None,
    include_write_policy: bool = True,
    include_split_targets: bool = True,
    include_split_rules_when_empty: bool = True,
    allow_reorganize: Optional[bool] = None,
) -> str:
    """設定ファイル・ポリシーからホワイトリスト／ブラックリスト・分割対象・階層変更制約テキストを生成する。"""
    sections: List[str] = []
    policy: Optional[WritePathPolicy] = None

    if include_write_policy or include_split_targets:
        policy = load_write_path_policy_from_meta(project_root, output_dir)

    if include_write_policy and policy is not None:
        policy_text = format_write_path_policy_prompt(policy)
        if policy_text:
            sections.append(policy_text)

    if include_split_targets:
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
        )
        if split_text:
            sections.append(split_text)

    if allow_reorganize is not None:
        sections.append(format_reorganize_policy_prompt(allow_reorganize))

    return "\n\n".join(sections)
