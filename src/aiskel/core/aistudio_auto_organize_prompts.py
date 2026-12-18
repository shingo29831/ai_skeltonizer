"""Module: @role: 自動階層整理モード向けのプロンプト統合・オプション解決・直下ファイル一覧整形を担当する。"""
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

from ..prompt_constraints import OrganizeOptions, resolve_organize_options
from .aistudio_bridge_types import DEFAULT_ALLOW_REORGANIZE
from .aistudio_handoff import format_summary_prompt_text
from .aistudio_prompts import (
    build_auto_organize_prompt,
    build_dir_organize_prompt,
    load_default_prompt,
)
from .organize_context_summary import (
    OrganizeContextLimits,
    build_organize_context_summary,
)

DEFAULT_ORGANIZE_DIR_CONTEXT_MAX_CHARS = 6000
DEFAULT_ORGANIZE_FILE_CONTEXT_MAX_CHARS = 3500

ORGANIZE_PHASE_SPLIT = "split"
ORGANIZE_PHASE_OTHER = "other"
_VALID_ORGANIZE_PHASES = {ORGANIZE_PHASE_SPLIT, ORGANIZE_PHASE_OTHER, "organize"}

def normalize_organize_phase(phase: Optional[str]) -> Optional[str]:
    """フェーズ指定文字列を 'split' / 'other' / None へ正規化する。"""
    if phase is None:
        return None
    if not isinstance(phase, str):
        raise ValueError("自動整理フェーズは文字列で指定してください")
    normalized = phase.strip().lower()
    if not normalized:
        return None
    if normalized not in _VALID_ORGANIZE_PHASES:
        raise ValueError(f"未対応の自動整理フェーズです: {phase}")
    if normalized == "organize":
        return ORGANIZE_PHASE_OTHER
    return normalized

def resolve_phase_organize_options(
    options: OrganizeOptions,
    phase: Optional[str] = None,
) -> OrganizeOptions:
    """フェーズ指定に応じてコード分割とその他整理のオプションを分離して返す。"""
    if not isinstance(options, OrganizeOptions):
        raise ValueError("options を OrganizeOptions 型で指定してください")
    normalized_phase = normalize_organize_phase(phase)
    if normalized_phase is None:
        return options
    if normalized_phase == ORGANIZE_PHASE_SPLIT:
        return OrganizeOptions(
            allow_split=options.allow_split,
            allow_rename=False,
            allow_move=False,
        )
    return OrganizeOptions(
        allow_split=False,
        allow_rename=options.allow_rename,
        allow_move=options.allow_move,
    )

def build_split_single_responsibility_guidance_section() -> str:
    """コード分割フェーズ向けの単一責任（SRP）判定ルールセクションを返す。"""
    return "\n".join(
        [
            "=== コード分割の単一責任（SRP）判定ルール ===",
            "- 単一責任の原則（SRP）に沿っていない（複数の異なる責務・レイヤー・関心事が混在している）と判断された場合は、文字数や行数のしきい値を超えていなくても凝集度の高いモジュールへ分割すること。",
            "- 分割時は元ファイルの公開インターフェース（再エクスポートまたは呼び出し元importの整合更新）を維持すること。",
            "- 単一責任が保たれており分割不要と判断した場合は、無理に分割せずダミーパッチも出力せず `[AISKEL-NO-DEFECTS]` のみを出力すること。",
        ]
    )

def _format_target_dir_files_section(rel_dir: str, direct_files: List[Tuple[str, int, int]]) -> str:
    prefix = "" if rel_dir == "." else f"{rel_dir}/"
    lines = [f"=== 整理対象ディレクトリ直下のファイル一覧 ({rel_dir}: {len(direct_files)} ファイル) ==="]
    for name, line_count, char_count in direct_files:
        lines.append(f"- {prefix}{name} ({line_count} lines, {char_count:,} chars)")
    return "\n".join(lines)

def build_organize_low_token_guidance_section() -> str:
    """自動整理時の過剰な全文取得リクエストを抑止し低トークン実行を促すルールセクションを返す。"""
    return "\n".join(
        [
            "=== 低トークン実行ルール（事前依存サマリ優先・過剰取得抑止） ===",
            "- 事前提供されたインポート関係マップ（import元・被参照元・参照シンボル行）および軽量アウトラインを最優先で利用し、原則そのまま直接パッチを生成すること。",
            "- ファイル移動・リネーム（`aiskel move` / パッチの `移動:` / `名前変更:`）を実行すると、Python / JS・TS の標準的なインポート・参照パスはアプリ側で自動更新される。単純なインポート書き換え目的で呼び出し元・参照元ファイルを探索・`aiskel c` で読み込んだり手動パッチを生成したりしないこと（動的インポートや文字列パス参照など自動更新対象外が明確な箇所のみ必要最小限で確認・修正すること）。",
            "- 複数ファイルの全文取得リクエスト（`aiskel c`）は原則避けること。インポート確認のみを目的とした全文取得は禁止する。",
            "- 追加確認が真に必要な場合でも、対象を最小ファイル数（目安1〜2ファイル）に絞るか、`aiskel refs` / `aiskel deps` / `aiskel outline` など軽量コマンドに限定すること。",
        ]
    )

def _build_pre_fetched_organize_context_section(
    project_root: Path,
    target_paths: Sequence[str],
    *,
    include_outline: bool = True,
    max_chars: int = DEFAULT_ORGANIZE_DIR_CONTEXT_MAX_CHARS,
) -> str:
    """対象ファイル群の事前依存関係・アウトライン要約を安全に生成する。"""
    normalized_targets = [str(p).strip() for p in target_paths if str(p).strip()]
    if not normalized_targets:
        return ""
    limits = OrganizeContextLimits(
        max_chars=max_chars,
        include_outline=include_outline,
        include_importer_lines=True,
        include_external_imports=False,
    )
    try:
        # 解析失敗時でもプロンプト生成全体を止めないため空文字へフォールバック
        return build_organize_context_summary(
            project_root,
            normalized_targets,
            limits=limits,
        ).strip()
    except (OSError, ValueError, RuntimeError):
        return ""

def build_organize_options_rules_and_format_section(options: OrganizeOptions) -> str:
    """選択された自動整理オプションに応じたルールとパッチ出力形式セクションを動的に組み立てる。"""
    if not isinstance(options, OrganizeOptions):
        raise ValueError("options を OrganizeOptions 型で指定してください")
    if not options.any_enabled:
        raise ValueError("自動整理オプション（コード分割・ファイル名変更・階層変更）を1つ以上選択してください")

    enabled_labels: List[str] = []
    rule_lines: List[str] = []
    format_lines: List[str] = []
    prohibited_lines: List[str] = []

    if options.allow_split:
        enabled_labels.append("コード分割")
        rule_lines.append(
            "- 【コード分割】単一責任の原則（SRP）に沿っていないと判断された場合は、文字数や行数をオーバーしていなくても凝集度の高いモジュールへ分割し、元ファイルの公開インターフェース（再エクスポートまたはimport更新）を維持すること。"
        )
        format_lines.append(
            "- コード分割時の出力形式: 新規ファイル作成はモードB（`ファイルパス: path/to/new_module.py` の直後に空の `<<<< ==== >>>>` ブロック）、元ファイルの更新・import調整はモードA（差分置換）で出力すること。"
        )
    else:
        prohibited_lines.append("- コード分割は禁止（新規分割ファイルの作成や機能分割を行わないこと）。")

    if options.allow_rename:
        enabled_labels.append("ファイル名変更")
        rule_lines.append(
            "- 【ファイル名変更】責務が不明瞭なファイル名は役割を表す明確なファイル名へ変更すること。`aiskel move` / `名前変更:` 実行時に Python / JS・TS の標準的なインポート・参照パスはアプリ側で自動更新されるため、単純なインポート書き換えのための参照元探索や手動パッチ生成は不要であり、動的インポートや文字列パス参照など自動更新対象外が明確な箇所のみ必要最小限で更新すること。"
        )
        format_lines.append(
            "- ファイル名変更時の出力形式: モードE（`名前変更: old/path/name.py -> old/path/new_name.py`）を使用する（参照元の標準importは自動更新されるため、自動更新対象外のみ必要最小限でモードAを併用すること）。"
        )
    else:
        prohibited_lines.append("- ファイル名変更（basenameの変更）は禁止。")

    if options.allow_move:
        enabled_labels.append("階層変更")
        rule_lines.append(
            "- 【階層変更】責務やレイヤーに応じて適切なサブディレクトリへ移動し、必要に応じて `__init__.py` を配置すること。`aiskel move` / `移動:` 実行時に Python / JS・TS の標準的なインポート・参照パスはアプリ側で自動更新されるため、単純なインポート書き換えのための参照元探索や手動パッチ生成は不要であり、動的インポートや文字列パス参照など自動更新対象外が明確な箇所のみ必要最小限で更新すること。"
        )
        format_lines.append(
            "- 階層変更時の出力形式: モードE（`移動: old/dir/file.py -> new/dir/file.py`）を使用し、参照元の標準import書き換えパッチは省略して、移動後の内容修正や自動更新対象外の参照修正が必要な場合のみ置換ブロックを記述すること。"
        )
    else:
        prohibited_lines.append("- 階層変更（別ディレクトリへの移動）は禁止。")

    sections: List[str] = [
        f"=== 自動整理オプション別ルール・出力形式（有効: {' / '.join(enabled_labels)}） ===",
        "■ 適用ルール",
        *rule_lines,
        "■ 出力形式",
        *format_lines,
    ]
    if prohibited_lines:
        sections.extend(["■ 禁止事項（未選択オプション）", *prohibited_lines])
    return "\n".join(sections)

def _read_target_file_content_section(project_root: Path, rel_path: str) -> str:
    resolved_root = project_root.resolve()
    file_path = (resolved_root / rel_path).resolve()
    # 直接呼び出し時のパストラバーサルによるプロジェクト外読込を防止
    if not file_path.is_relative_to(resolved_root) or not file_path.is_file():
        return ""
    try:
        content = file_path.read_text(encoding="utf-8", errors="replace")
    except OSError:
        return ""
    return f"=== 整理対象ファイル本文 ({rel_path}) ===\n```\n{content}\n```"

def _resolve_target_info_organize_options(
    target_info: Dict[str, Any],
    *,
    organize_options: Optional[OrganizeOptions],
    allow_split: Optional[bool],
    allow_rename: Optional[bool],
    allow_move: Optional[bool],
    allow_reorganize: bool,
) -> Tuple[Optional[OrganizeOptions], Optional[bool], Optional[bool]]:
    raw_info_opts = target_info.get("organize_options")
    info_has_opts = (
        isinstance(raw_info_opts, dict)
        or isinstance(target_info.get("allow_split"), bool)
        or isinstance(target_info.get("allow_move"), bool)
    )
    if (
        organize_options is None
        and allow_split is None
        and allow_move is None
        and not info_has_opts
    ):
        return None, None, None

    base_opts = organize_options
    if base_opts is None and info_has_opts:
        info_dict = raw_info_opts if isinstance(raw_info_opts, dict) else {}
        base_split = (
            target_info["allow_split"]
            if isinstance(target_info.get("allow_split"), bool)
            else (
                info_dict["allow_split"]
                if isinstance(info_dict.get("allow_split"), bool)
                else False
            )
        )
        base_rename = (
            target_info["allow_rename"]
            if isinstance(target_info.get("allow_rename"), bool)
            else (
                info_dict["allow_rename"]
                if isinstance(info_dict.get("allow_rename"), bool)
                else allow_reorganize
            )
        )
        base_move = (
            target_info["allow_move"]
            if isinstance(target_info.get("allow_move"), bool)
            else (
                info_dict["allow_move"]
                if isinstance(info_dict.get("allow_move"), bool)
                else allow_reorganize
            )
        )
        base_opts = OrganizeOptions(
            allow_split=base_split,
            allow_rename=base_rename,
            allow_move=base_move,
        )

    resolved = resolve_organize_options(
        base_opts,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )
    return resolved, resolved.allow_split, resolved.allow_move

def build_organize_combined_text(
    project_root: Path,
    target_info: Dict[str, Any],
    summary_text: str,
    output_dir: Optional[Path] = None,
    *,
    allow_reorganize: Optional[bool] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    organize_options: Optional[OrganizeOptions] = None,
    include_dependency_context: bool = True,
    phase: Optional[str] = None,
) -> str:
    """対象ディレクトリ1件の階層整理指示プロンプト・最新要約バンドル・直下ファイル一覧を統合する。"""
    for name, val in (
        ("allow_reorganize", allow_reorganize),
        ("allow_split", allow_split),
        ("allow_rename", allow_rename),
        ("allow_move", allow_move),
    ):
        if val is not None and not isinstance(val, bool):
            raise ValueError(f"{name} を真偽値で指定してください")
    if organize_options is not None and not isinstance(organize_options, OrganizeOptions):
        raise ValueError("organize_options を OrganizeOptions 型で指定してください")

    resolved_allow_reorganize = (
        allow_reorganize
        if allow_reorganize is not None
        else (
            target_info["allow_reorganize"]
            if isinstance(target_info.get("allow_reorganize"), bool)
            else DEFAULT_ALLOW_REORGANIZE
        )
    )
    rel_dir = str(target_info["rel_dir"])
    raw_info_opts = target_info.get("organize_options")
    info_dict = raw_info_opts if isinstance(raw_info_opts, dict) else {}
    # なぜ必要か: target_info.organize_options内のallow_renameがallow_reorganizeで上書きされるのを防ぐため
    explicit_allow_rename = (
        allow_rename
        if allow_rename is not None
        else (
            organize_options.allow_rename
            if organize_options is not None
            else (
                target_info["allow_rename"]
                if isinstance(target_info.get("allow_rename"), bool)
                else (
                    info_dict["allow_rename"]
                    if isinstance(info_dict.get("allow_rename"), bool)
                    else None
                )
            )
        )
    )
    normalized_phase = normalize_organize_phase(phase)
    resolved_opts, resolved_split, resolved_move = _resolve_target_info_organize_options(
        target_info,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=explicit_allow_rename,
        allow_move=allow_move,
        allow_reorganize=resolved_allow_reorganize,
    )
    if normalized_phase is not None:
        if resolved_opts is None and normalized_phase == ORGANIZE_PHASE_SPLIT:
            resolved_opts = OrganizeOptions(allow_split=True, allow_rename=False, allow_move=False)
        elif resolved_opts is not None:
            resolved_opts = resolve_phase_organize_options(resolved_opts, normalized_phase)
        if resolved_opts is not None:
            resolved_split = resolved_opts.allow_split
            resolved_move = resolved_opts.allow_move
            resolved_allow_reorganize = resolved_opts.allows_reorganize
    resolved_allow_rename = (
        resolved_opts.allow_rename
        if resolved_opts is not None
        else (
            explicit_allow_rename
            if explicit_allow_rename is not None
            else resolved_allow_reorganize
        )
    )
    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=False,
    )
    organize_prompt = build_dir_organize_prompt(
        default_prompt=default_prompt,
        target_rel_dir=rel_dir,
        file_count=int(target_info["file_count"]),
        max_files=int(target_info["max_files"]),
        allow_rename=resolved_allow_rename,
        allow_reorganize=resolved_allow_reorganize,
        allow_split=resolved_split,
        allow_move=resolved_move,
        organize_options=resolved_opts,
        dir_index=int(target_info["dir_index"]),
        total_dirs=int(target_info["total_dirs"]),
        total_target_files=int(target_info["total_target_files"]),
        batch_index=int(target_info.get("batch_index") or 1),
        project_root=project_root,
        output_dir=output_dir,
    )
    if resolved_opts is not None and resolved_opts.any_enabled:
        options_section = build_organize_options_rules_and_format_section(resolved_opts)
        organize_prompt = f"{organize_prompt}\n\n{options_section}"
        if resolved_opts.allow_split:
            srp_section = build_split_single_responsibility_guidance_section()
            organize_prompt = f"{organize_prompt}\n\n{srp_section}"
    low_token_section = build_organize_low_token_guidance_section()
    organize_prompt = f"{organize_prompt}\n\n{low_token_section}"
    prompt_and_summary = format_summary_prompt_text(organize_prompt, summary_text)
    direct_files = list(target_info.get("direct_files") or [])
    files_section = _format_target_dir_files_section(rel_dir, direct_files)
    context_section = ""
    if include_dependency_context and direct_files:
        prefix = "" if rel_dir == "." else f"{rel_dir}/"
        target_rel_paths = [f"{prefix}{name}" for name, _, _ in direct_files]
        context_section = _build_pre_fetched_organize_context_section(
            project_root,
            target_rel_paths,
            include_outline=True,
            max_chars=DEFAULT_ORGANIZE_DIR_CONTEXT_MAX_CHARS,
        )
    parts = [p for p in (prompt_and_summary, files_section, context_section) if p]
    return "\n\n".join(parts)

def build_organize_file_combined_text(
    project_root: Path,
    target_info: Dict[str, Any],
    summary_text: str,
    output_dir: Optional[Path] = None,
    *,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    include_dependency_context: bool = True,
    phase: Optional[str] = None,
) -> str:
    """選択された単一ファイルに対する自動整理指示・オプション別ルール/出力形式・要約・本文を統合する。"""
    normalized_phase = normalize_organize_phase(phase)
    resolved_opts, _, _ = _resolve_target_info_organize_options(
        target_info,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=False,
    )
    if resolved_opts is not None and normalized_phase is not None:
        resolved_opts = resolve_phase_organize_options(resolved_opts, normalized_phase)
    if resolved_opts is None or not resolved_opts.any_enabled:
        raise ValueError("自動整理オプション（コード分割・ファイル名変更・階層変更）を1つ以上選択してください")

    rel_path = str(target_info["rel_path"])
    file_index = int(target_info.get("file_index") or 1)
    total_files = int(target_info.get("total_files") or 1)
    lines = int(target_info.get("lines") or 0)
    chars = int(target_info.get("chars") or 0)

    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=True,
        organize_options=resolved_opts,
    )
    options_section = build_organize_options_rules_and_format_section(resolved_opts)
    is_split_only_phase = normalized_phase == ORGANIZE_PHASE_SPLIT or (
        resolved_opts.allow_split and not resolved_opts.allow_rename and not resolved_opts.allow_move
    )
    if is_split_only_phase:
        task_header = (
            f"=== 単一ファイルコード分割フェーズ ({file_index}/{total_files}) ===\n"
            f"- 対象ファイル: {rel_path} ({lines} lines, {chars:,} chars)\n"
            "- 指示: 上記対象ファイル1件のコード分割のみに専念すること（ファイル名変更や他階層への移動は行わないこと）。"
            "単一責任に沿っていない場合は文字数や行数をオーバーしていなくても分割し、分割不要と判断した場合はダミーパッチを出さず `[AISKEL-NO-DEFECTS]` を出力すること。"
        )
    elif normalized_phase == ORGANIZE_PHASE_OTHER or not resolved_opts.allow_split:
        task_header = (
            f"=== 単一ファイル自動整理フェーズ ({file_index}/{total_files}) ===\n"
            f"- 対象ファイル: {rel_path} ({lines} lines, {chars:,} chars)\n"
            "- 指示: 上記対象ファイル1件のみを起点として、コード分割を除く有効化された整理オプションの範囲内でパッチを出力すること。"
            "変更不要と判断した場合はダミーパッチを出さず `[AISKEL-NO-DEFECTS]` を出力すること。"
        )
    else:
        task_header = (
            f"=== 単一ファイル自動整理タスク ({file_index}/{total_files}) ===\n"
            f"- 対象ファイル: {rel_path} ({lines} lines, {chars:,} chars)\n"
            "- 指示: 上記対象ファイル1件のみを起点として、有効化されたオプションの範囲内で整理パッチを出力すること。"
            "変更不要と判断した場合はダミーパッチを出さず `[AISKEL-NO-DEFECTS]` を出力すること。"
        )
    low_token_section = build_organize_low_token_guidance_section()
    prompt_sections = [default_prompt, task_header, options_section]
    if resolved_opts.allow_split:
        prompt_sections.append(build_split_single_responsibility_guidance_section())
    prompt_sections.append(low_token_section)
    full_prompt = "\n\n".join(prompt_sections)
    prompt_and_summary = format_summary_prompt_text(full_prompt, summary_text)
    context_section = ""
    if include_dependency_context:
        # 対象ファイル本文を直後に添付するため、アウトラインを省いて依存関係のみに絞る
        context_section = _build_pre_fetched_organize_context_section(
            project_root,
            [rel_path],
            include_outline=False,
            max_chars=DEFAULT_ORGANIZE_FILE_CONTEXT_MAX_CHARS,
        )
    file_content_section = _read_target_file_content_section(project_root, rel_path)
    parts = [p for p in (prompt_and_summary, context_section, file_content_section) if p]
    return "\n\n".join(parts)

def build_auto_organize_combined_text(
    project_root: Path,
    summary_text: str,
    output_dir: Optional[Path] = None,
    *,
    organize_options: Optional[OrganizeOptions] = None,
    allow_split: Optional[bool] = None,
    allow_rename: Optional[bool] = None,
    allow_move: Optional[bool] = None,
    allow_reorganize: Optional[bool] = None,
    target_paths: Optional[Sequence[str]] = None,
    include_dependency_context: bool = True,
    phase: Optional[str] = None,
) -> str:
    """自動整理オプション（コード分割・ファイル名変更・ファイル階層変更）付きプロンプトと最新要約バンドルを統合する。"""
    normalized_phase = normalize_organize_phase(phase)
    effective_opts = organize_options
    effective_split = allow_split
    effective_rename = allow_rename
    effective_move = allow_move
    effective_reorg = allow_reorganize
    has_explicit_opts = (
        organize_options is not None
        or allow_split is not None
        or allow_rename is not None
        or allow_move is not None
    )
    if normalized_phase is not None:
        if has_explicit_opts:
            base_opts = resolve_organize_options(
                organize_options,
                allow_split=allow_split,
                allow_rename=allow_rename,
                allow_move=allow_move,
                allow_reorganize=allow_reorganize,
            )
            effective_opts = resolve_phase_organize_options(base_opts, normalized_phase)
        elif normalized_phase == ORGANIZE_PHASE_SPLIT:
            effective_opts = OrganizeOptions(allow_split=True, allow_rename=False, allow_move=False)
        else:
            base_opts = resolve_organize_options(allow_reorganize=allow_reorganize)
            effective_opts = resolve_phase_organize_options(base_opts, normalized_phase)
        effective_split = effective_opts.allow_split
        effective_rename = effective_opts.allow_rename
        effective_move = effective_opts.allow_move
        effective_reorg = effective_opts.allows_reorganize

    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=False,
    )
    organize_prompt = build_auto_organize_prompt(
        default_prompt,
        organize_options=effective_opts,
        allow_split=effective_split,
        allow_rename=effective_rename,
        allow_move=effective_move,
        allow_reorganize=effective_reorg,
        project_root=project_root,
        output_dir=output_dir,
    )
    split_enabled = bool(
        effective_split
        if effective_split is not None
        else (effective_opts.allow_split if effective_opts is not None else False)
    )
    if split_enabled:
        srp_section = build_split_single_responsibility_guidance_section()
        organize_prompt = f"{organize_prompt}\n\n{srp_section}"
    low_token_section = build_organize_low_token_guidance_section()
    organize_prompt = f"{organize_prompt}\n\n{low_token_section}"
    prompt_and_summary = format_summary_prompt_text(organize_prompt, summary_text)
    context_section = ""
    if include_dependency_context and target_paths:
        context_section = _build_pre_fetched_organize_context_section(
            project_root,
            target_paths,
            include_outline=True,
            max_chars=DEFAULT_ORGANIZE_DIR_CONTEXT_MAX_CHARS,
        )
    parts = [p for p in (prompt_and_summary, context_section) if p]
    return "\n\n".join(parts)
