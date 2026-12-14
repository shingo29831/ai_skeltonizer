"""Module: @role: 自動分割モード向けの肥大化ファイル抽出・対象検証・プロンプト統合を担当する。"""
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from ..config import load_bloat_config_from_meta
from ..prompt_constraints import (
    OrganizeOptions,
    extract_organize_options_from_mapping,
    resolve_organize_options,
)
from .aistudio_bridge_types import (
    DEFAULT_ALLOW_REORGANIZE,
    EMPTY_SPLIT_SELECTION_MESSAGE,
    extract_allow_reorganize_option,
    extract_target_selection_filter,
    normalize_target_rel_path,
)
from .aistudio_auto_organize_prompts import build_split_single_responsibility_guidance_section
from .aistudio_handoff import format_summary_prompt_text
from .aistudio_prompts import build_file_split_prompt, load_default_prompt
from .bloat_detector import (
    DEFAULT_BLOAT_MAX_CHARS,
    DEFAULT_BLOAT_MAX_LINES,
    BloatFileInfo,
    count_file_metrics,
    is_bloated_metrics,
    is_path_excluded,
    scan_project_files,
    sort_bloated_files,
)
from .code_extractor import detect_language
from .organize_context_summary import OrganizeContextLimits, build_organize_context_summary

DEFAULT_SPLIT_CONTEXT_MAX_CHARS = 4500
NO_BLOATED_SPLIT_TARGETS_MESSAGE = "選択されたファイルに肥大化対象がありません"

def build_split_low_token_guidance_section() -> str:
    """自動分割時のファサード維持優先と過剰な全文取得抑止ルールを返す。"""
    return "\n".join(
        [
            "=== 自動分割の低トークン実行ルール（ファサード維持・事前依存サマリ優先） ===",
            "- 元ファイルからの再エクスポート（facade維持）で既存の公開インターフェースおよびimport互換を維持できる場合は、呼び出し元ファイルの変更を行わず分割先モジュールと元ファイルのみを修正すること。",
            "- 呼び出し元ファイルの更新が必須な場合も、事前提供された被参照元マップ（参照シンボル・import行）をもとに該当箇所のみをピンポイントで修正すること。",
            "- 事前提供された対象ファイルのアウトライン・依存関係マップ・本文を最優先で利用し、原則そのまま直接パッチを生成すること。",
            "- インポート確認のみを目的とした複数ファイルの全文取得リクエスト（`aiskel c`）は禁止する。追加確認が真に必要な場合でも最小ファイル数（目安1〜2ファイル）または `aiskel refs` / `aiskel deps` / `aiskel outline` に限定すること。",
        ]
    )

def _build_pre_fetched_split_context_section(
    project_root: Path,
    rel_path: str,
    *,
    include_outline: bool = True,
    max_chars: int = DEFAULT_SPLIT_CONTEXT_MAX_CHARS,
) -> str:
    """分割対象ファイルのアウトラインおよび被参照元サマリを安全に事前生成する。"""
    normalized_target = str(rel_path).strip()
    if not normalized_target:
        return ""
    limits = OrganizeContextLimits(
        max_chars=max_chars,
        include_outline=include_outline,
        include_importer_lines=True,
        include_external_imports=False,
    )
    try:
        # 解析失敗時でも分割プロンプト生成全体を止めないため空文字へフォールバック
        return build_organize_context_summary(
            project_root,
            [normalized_target],
            limits=limits,
        ).strip()
    except (OSError, ValueError, RuntimeError):
        return ""

def _resolve_positive_threshold(value: Optional[int], default: int) -> int:
    if value is not None and not isinstance(value, bool) and value > 0:
        return int(value)
    return default

def filter_bloat_targets_by_selection(
    bloated: List[BloatFileInfo],
    selected_files: Optional[Sequence[str]],
    project_root: Optional[Path] = None,
) -> List[BloatFileInfo]:
    """選択された相対パス一覧に一致する肥大化ファイルのみへ絞り込む。"""
    if selected_files is None:
        return list(bloated)
    if len(selected_files) == 0:
        return []
    selected_set: Set[str] = set()
    for raw in selected_files:
        norm, err = normalize_target_rel_path(raw, project_root=project_root, allow_dot=False)
        if err is None and norm is not None:
            selected_set.add(norm)
    if not selected_set:
        return []
    return [item for item in bloated if item.rel_path in selected_set]

def collect_bloat_targets_sorted_by_size(
    project_root: Path,
    output_dir: Optional[Path] = None,
    selected_files: Optional[Sequence[str]] = None,
) -> Tuple[List[BloatFileInfo], int, int]:
    """aiskel b と同一基準で肥大化ファイルを検出し、ファイルサイズ(文字数→行数)降順で返す。"""
    resolved_root = project_root.resolve()
    meta_lines, meta_chars, meta_excludes = load_bloat_config_from_meta(resolved_root, output_dir)
    max_lines = _resolve_positive_threshold(meta_lines, DEFAULT_BLOAT_MAX_LINES)
    max_chars = _resolve_positive_threshold(meta_chars, DEFAULT_BLOAT_MAX_CHARS)

    bloated, _ = scan_project_files(
        project_root=resolved_root,
        max_lines=max_lines,
        max_chars=max_chars,
        exclude_paths=meta_excludes,
    )
    if selected_files is not None:
        bloated = filter_bloat_targets_by_selection(bloated, selected_files, project_root=resolved_root)
    bloated = sort_bloated_files(
        bloated,
        max_lines=max_lines,
        max_chars=max_chars,
        by_size=True,
    )
    return bloated, max_lines, max_chars

def format_bloat_targets_payload(
    project_root: Path,
    bloated: List[BloatFileInfo],
    max_lines: int,
    max_chars: int,
    *,
    selected_files: Optional[Sequence[str]] = None,
) -> Dict[str, object]:
    """検出した肥大化ファイル群をブリッジAPI応答用の辞書へ整形する。"""
    result: Dict[str, object] = {
        "ok": True,
        "project_root": str(project_root.resolve()),
        "max_lines": max_lines,
        "max_chars": max_chars,
        "files": [
            {
                "rel_path": item.rel_path,
                "lines": item.lines,
                "chars": item.chars,
                "exceeds_lines": item.exceeds_lines,
                "exceeds_chars": item.exceeds_chars,
            }
            for item in bloated
        ],
    }
    if selected_files is not None:
        matched_paths = [item.rel_path for item in bloated]
        result["selected_files"] = matched_paths
        result["target_files"] = matched_paths
    return result

def _parse_positive_int(raw: object, default: int) -> int:
    if isinstance(raw, int) and not isinstance(raw, bool) and raw > 0:
        return int(raw)
    return default

def validate_split_target_request(
    project_root: Path,
    payload: Dict[str, object],
    output_dir: Optional[Path] = None,
    *,
    default_allow_reorganize: bool = DEFAULT_ALLOW_REORGANIZE,
    require_bloated: bool = True,
) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    """分割リクエスト内の対象ファイルパスと各種メトリクスを検証・正規化する。"""
    reorg_opt, reorg_err = extract_allow_reorganize_option(
        payload,
        default=default_allow_reorganize,
        required=False,
    )
    if reorg_err is not None:
        return None, reorg_err

    organize_opts, org_err = extract_organize_options_from_mapping(
        payload,
        default_allow_reorganize=reorg_opt.allow_reorganize,
    )
    if org_err is not None:
        return None, org_err

    selection, sel_err = extract_target_selection_filter(payload, project_root, allow_dot=False)
    if sel_err is not None:
        return None, sel_err
    if selection.is_empty_selection:
        return None, EMPTY_SPLIT_SELECTION_MESSAGE

    resolved_root = project_root.resolve()
    bloated_order_paths: Optional[List[str]] = None
    if selection.provided and selection.items:
        # 選択済みファイルのうち肥大化対象のみを肥大化順で抽出し、順序と総数の基準にする
        bloated_targets, _, _ = collect_bloat_targets_sorted_by_size(
            resolved_root,
            output_dir=output_dir,
            selected_files=selection.items,
        )
        bloated_order_paths = [item.rel_path for item in bloated_targets]

    raw_target = payload.get("target_file")
    if raw_target is None and selection.provided and selection.items:
        if require_bloated:
            if not bloated_order_paths:
                return None, NO_BLOATED_SPLIT_TARGETS_MESSAGE
            raw_target = bloated_order_paths[0]
        else:
            raw_target = bloated_order_paths[0] if bloated_order_paths else selection.items[0]
    if not isinstance(raw_target, str) or not raw_target.strip():
        return None, "target_file を文字列で指定してください"
    if "\x00" in raw_target or "\n" in raw_target or "\r" in raw_target:
        return None, "target_file に不正な制御文字が含まれています"

    clean_target = raw_target.strip()
    candidate_input = Path(clean_target)
    if candidate_input.is_absolute():
        return None, "target_file はプロジェクトルートからの相対パスで指定してください"

    try:
        resolved_target = (resolved_root / candidate_input).resolve()
    except OSError:
        return None, f"対象パスの解決に失敗しました: {clean_target}"

    if not resolved_target.is_relative_to(resolved_root):
        return None, f"プロジェクト外のファイルは分割対象に指定できません: {clean_target}"
    if not resolved_target.is_file():
        return None, f"分割対象ファイルが存在しません: {clean_target}"

    rel_path = resolved_target.relative_to(resolved_root).as_posix()
    if selection.provided and rel_path not in selection.to_set():
        return None, f"選択対象に含まれていないファイルです: {rel_path}"

    metrics = count_file_metrics(resolved_target)

    meta_lines, meta_chars, meta_excludes = load_bloat_config_from_meta(resolved_root, output_dir)
    default_max_lines = _resolve_positive_threshold(meta_lines, DEFAULT_BLOAT_MAX_LINES)
    default_max_chars = _resolve_positive_threshold(meta_chars, DEFAULT_BLOAT_MAX_CHARS)

    # 先行ファイルの分割で関連ファイル行数が変動しても最新の計測値をプロンプトへ反映する
    if metrics is not None:
        lines, chars = metrics
    else:
        lines = _parse_positive_int(payload.get("lines"), 1)
        chars = _parse_positive_int(payload.get("chars"), 1)
    max_lines = _parse_positive_int(payload.get("max_lines"), default_max_lines)
    max_chars = _parse_positive_int(payload.get("max_chars"), default_max_chars)
    if require_bloated:
        if meta_excludes and is_path_excluded(resolved_target, resolved_root, meta_excludes):
            return None, f"肥大化分割の除外対象ファイルです: {rel_path}"
        if not is_bloated_metrics(lines, chars, max_lines=max_lines, max_chars=max_chars):
            return None, f"肥大化基準を満たしていないファイルはコード分割対象外です: {rel_path}"

    if bloated_order_paths is not None and rel_path in bloated_order_paths:
        default_total_files = len(bloated_order_paths)
        default_file_index = bloated_order_paths.index(rel_path) + 1
    else:
        default_total_files = len(selection.items) if selection.provided else 1
        default_file_index = (
            selection.items.index(rel_path) + 1
            if (selection.provided and rel_path in selection.items)
            else 1
        )
    total_files = _parse_positive_int(payload.get("total_files"), default_total_files)
    file_index = max(1, min(total_files, _parse_positive_int(payload.get("file_index"), default_file_index)))

    result: Dict[str, Any] = {
        "rel_path": rel_path,
        "lines": lines,
        "chars": chars,
        "max_lines": max_lines,
        "max_chars": max_chars,
        "file_index": file_index,
        "total_files": total_files,
        "allow_reorganize": reorg_opt.allow_reorganize,
    }
    if organize_opts is not None:
        result["allow_split"] = organize_opts.allow_split
        result["allow_rename"] = organize_opts.allow_rename
        result["allow_move"] = organize_opts.allow_move
        result["organize_options"] = organize_opts.to_dict()
    return result, None

def _read_split_target_text(target_path: Path) -> str:
    raw = target_path.read_bytes()
    # CP932等をlatin-1で文字化けさせないようUTF-8/CP932を優先試行してから置換デコードする
    for encoding in ("utf-8", "cp932"):
        try:
            return raw.decode(encoding).replace("\r\n", "\n").replace("\r", "\n")
        except UnicodeDecodeError:
            continue
    return raw.decode("utf-8", errors="replace").replace("\r\n", "\n").replace("\r", "\n")

def _build_safe_code_fence(content: str) -> str:
    # 対象ファイル内のバッククォート列によるMarkdownコードブロック崩壊を防止
    max_run = 0
    for match in re.finditer(r"`+", content):
        if len(match.group(0)) > max_run:
            max_run = len(match.group(0))
    return "`" * max(3, max_run + 1)

def _format_split_target_code_section(project_root: Path, rel_path: str) -> str:
    resolved_root = project_root.resolve()
    target_path = (resolved_root / rel_path).resolve()
    if not target_path.is_relative_to(resolved_root) or not target_path.is_file():
        raise FileNotFoundError(f"分割対象ファイルを読み込めません: {rel_path}")
    content = _read_split_target_text(target_path)
    lang = detect_language(target_path)
    fence = _build_safe_code_fence(content)
    body = content.rstrip("\r\n")
    code_block = f"{fence}{lang}\n{body}\n{fence}" if body else f"{fence}{lang}\n{fence}"
    return f"=== 分割対象ファイル ({rel_path}) ===\nファイルパス: {rel_path}\n{code_block}"

def _resolve_split_target_info_organize_options(
    target_info: Dict[str, Any],
    *,
    organize_options: Optional[OrganizeOptions],
    allow_split: Optional[bool],
    allow_rename: Optional[bool],
    allow_move: Optional[bool],
    allow_reorganize: bool,
) -> Optional[OrganizeOptions]:
    raw_info_opts = target_info.get("organize_options")
    info_has_opts = (
        isinstance(raw_info_opts, dict)
        or isinstance(target_info.get("allow_split"), bool)
        or isinstance(target_info.get("allow_rename"), bool)
        or isinstance(target_info.get("allow_move"), bool)
    )
    if (
        organize_options is None
        and allow_split is None
        and allow_rename is None
        and allow_move is None
        and not info_has_opts
    ):
        return None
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
    return resolve_organize_options(
        base_opts,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=allow_reorganize,
    )

def build_split_combined_text(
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
) -> str:
    """対象ファイル1件の分割指示プロンプト・最新プロジェクト要約バンドル・対象ファイル本文を統合する。"""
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
    resolved_opts = _resolve_split_target_info_organize_options(
        target_info,
        organize_options=organize_options,
        allow_split=allow_split,
        allow_rename=allow_rename,
        allow_move=allow_move,
        allow_reorganize=resolved_allow_reorganize,
    )
    rel_path = str(target_info["rel_path"])
    default_prompt = load_default_prompt(
        project_root,
        output_dir=output_dir,
        include_constraints=False,
    )
    split_prompt = build_file_split_prompt(
        default_prompt=default_prompt,
        target_rel_path=rel_path,
        lines=int(target_info["lines"]),
        chars=int(target_info["chars"]),
        max_lines=int(target_info["max_lines"]),
        max_chars=int(target_info["max_chars"]),
        file_index=int(target_info["file_index"]),
        total_files=int(target_info["total_files"]),
        project_root=project_root,
        output_dir=output_dir,
        allow_reorganize=resolved_allow_reorganize,
        organize_options=resolved_opts,
    )
    srp_section = build_split_single_responsibility_guidance_section()
    guidance_section = build_split_low_token_guidance_section()
    prompt_parts = [p for p in (split_prompt, srp_section, guidance_section) if p]
    split_prompt_with_guidance = "\n\n".join(prompt_parts)
    prompt_and_summary = format_summary_prompt_text(split_prompt_with_guidance, summary_text)
    pre_fetched_context = _build_pre_fetched_split_context_section(
        project_root,
        rel_path,
        include_outline=True,
    )
    target_code_section = _format_split_target_code_section(project_root, rel_path)
    sections = [
        section
        for section in (prompt_and_summary, pre_fetched_context, target_code_section)
        if section
    ]
    return "\n\n".join(sections)
