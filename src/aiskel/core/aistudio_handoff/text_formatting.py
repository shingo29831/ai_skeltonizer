"""Module: @role: 引き継ぎプレースホルダー展開、統合プロンプト整形、およびプロジェクト要約バンドル読込を担当する。"""
import re
from pathlib import Path
from typing import List, Optional, Sequence

from ...config import SkeletonConfig, load_bundle_filename_from_meta
from ..aistudio_command import (
    CommandValidationError,
    parse_aiskel_copy_placeholder_args,
)
from ..aistudio_prompts import (
    NO_OUTPUT_STOP_SIGNAL,
    PATCH_HANDOFF_STOP_SIGNAL,
)
from ..code_extractor import DEFAULT_MAX_CHARS, extract_and_format_snippets

_DEFAULT_BUNDLE_FILENAMES = (
    "architecture_bundle.txt",
    "architecture_bundle.md",
    "architecture_bundle.xml",
)
TASK_HANDOFF_PLACEHOLDER_RE = re.compile(
    r"\{\{\s*(?:aiskel_c|aiskel-c|aiskel(?:\s+(?:c|copy|cp|-c|--copy))?)\s*(?::|\s)\s*([\s\S]*?)\s*\}\}",
    re.IGNORECASE,
)

def _extract_placeholder_snippet(
    raw_args: str,
    project_root: Path,
    *,
    default_max_chars: int,
) -> str:
    try:
        specs, with_deps, placeholder_max = parse_aiskel_copy_placeholder_args(raw_args, project_root)
    except CommandValidationError as e:
        return f"> [aiskel_c 展開エラー: {raw_args.strip()} -> {e}]"

    limit = min(default_max_chars, placeholder_max) if placeholder_max is not None else default_max_chars
    try:
        snippet, _, _ = extract_and_format_snippets(
            specs,
            project_root,
            max_chars=limit,
            with_deps=with_deps,
        )
        return snippet
    except (FileNotFoundError, KeyError, ValueError, OSError) as batch_err:
        if len(specs) <= 1:
            return f"> [aiskel_c 展開エラー: {specs[0]} -> {batch_err}]"

    # 複数指定時に一部パスが削除・未作成でも残りの有効コード展開を予算内で継続する
    parts: List[str] = []
    remaining = limit
    for spec in specs:
        if remaining <= 0:
            parts.append(f"> [aiskel_c 展開省略: 最大文字数上限到達 ({spec})]")
            continue
        try:
            part, _, _ = extract_and_format_snippets(
                [spec],
                project_root,
                max_chars=remaining,
                with_deps=with_deps,
            )
            parts.append(part)
            remaining = max(0, remaining - len(part))
        except (FileNotFoundError, KeyError, ValueError, OSError) as item_err:
            parts.append(f"> [aiskel_c 展開エラー: {spec} -> {item_err}]")
    return "\n\n".join(parts)

def expand_task_handoff_placeholders(
    handoff_xml: str,
    project_root: Path,
    *,
    max_chars: int = DEFAULT_MAX_CHARS,
) -> str:
    """保存済み引き継ぎXML内のプレースホルダーを最新ファイル状態からaiskel c相当コードへ展開する。"""
    raw = (handoff_xml or "").strip()
    if not raw:
        return ""

    resolved_root = project_root.resolve()
    remaining_budget = max_chars

    def _replace_match(match: re.Match[str]) -> str:
        nonlocal remaining_budget
        raw_args = match.group(1) or ""
        if remaining_budget <= 0:
            return f"> [aiskel_c 展開省略: 最大文字数上限({max_chars:,}文字)到達 ({raw_args.strip()})]"
        snippet = _extract_placeholder_snippet(
            raw_args,
            resolved_root,
            default_max_chars=remaining_budget,
        )
        remaining_budget = max(0, remaining_budget - len(snippet))
        start_idx, end_idx = match.span()
        prefix = "\n" if start_idx > 0 and raw[start_idx - 1] != "\n" else ""
        suffix = "\n" if end_idx < len(raw) and raw[end_idx] != "\n" else ""
        return f"{prefix}{snippet}{suffix}"

    return TASK_HANDOFF_PLACEHOLDER_RE.sub(_replace_match, raw)

def _wrap_proposed_implementation(resp: str) -> str:
    # 応答内の同名閉じタグによる境界破壊を防ぐため衝突時は動的タグ名へ切り替える
    tag = "proposed_implementation"
    if re.search(rf"</?{tag}\b", resp, re.IGNORECASE):
        idx = 1
        while re.search(rf"</?{tag}_{idx}\b", resp, re.IGNORECASE):
            idx += 1
        tag = f"{tag}_{idx}"
    return f"<{tag}>\n{resp}\n</{tag}>"

def _format_check_error_section(check_err: str) -> str:
    return (
        "=== 事前検証結果 (aiskel a --check エラー) ===\n"
        "上記の提案実装に対して `aiskel a --check` を事前実行したところ、以下のエラーが検出されました。\n"
        "通常のレビュー観点とあわせてこの適用・構文エラーの原因も必ず解消し、"
        "未適用の現行コードベースへ単体でそのまま `aiskel a` 適用できる完全版パッチを提示してください。\n\n"
        f"{check_err}"
    )

def format_handoff_prompt_text(
    response_text: str,
    summary_text: str,
    review_prompt: Optional[str] = None,
    check_error: Optional[str] = None,
) -> str:
    """コピーしたAI応答・要約バンドル・任意のレビュー指示・事前checkエラーを新規タブ貼り付け用テキストへ統合する。"""
    resp = (response_text or "").strip()
    summary = (summary_text or "").strip()
    check_err = (check_error or "").strip()
    if not resp and not summary and not check_err:
        return ""
    prompt = (review_prompt or "").strip()
    if not prompt:
        parts = [part for part in (resp, _format_check_error_section(check_err) if check_err else "", summary) if part]
        return "\n\n".join(parts)
    sections = [prompt]
    if resp:
        sections.append(_wrap_proposed_implementation(resp))
    if check_err:
        sections.append(_format_check_error_section(check_err))
    if summary:
        sections.append(summary)
    return "\n\n".join(sections)

def format_discovery_handoff_text(
    second_stage_prompt: str,
    scoped_bundle_text: str,
    *,
    original_request: str = "",
    organized_task: str = "",
    missing_specs: Optional[Sequence[str]] = None,
    task_index: int = 1,
    total_tasks: int = 1,
    task_plan_lines: Optional[Sequence[str]] = None,
    prev_task_handoff: str = "",
) -> str:
    """2度目タブ用のプロンプト・元の要望・整理済みタスク・スコープ限定バンドルを統合する。"""
    sections: List[str] = []
    if second_stage_prompt.strip():
        sections.append(second_stage_prompt.strip())
    if original_request.strip():
        sections.append(f"=== ユーザーリクエスト（原文） ===\n{original_request.strip()}")
    if total_tasks > 1:
        plan_lines = [
            f"=== 分割タスク実行指示 ({task_index}/{total_tasks}) ===",
            f"現在は分割された全 {total_tasks} 件のタスクを1件ずつ順番に解決する逐次実行フローです。",
            f"このタブでは **タスク {task_index}/{total_tasks} のみ** を解決してください（`aiskel a` 成功後に後続タスクを別タブで順次実行します）。",
            "他タスクの範囲には手を付けず、他タスク用ファイルの `aiskel c` 要求やパッチ出力も行わないでください。",
            "コード詳細が不足している場合は、まず本タスク対象に限定した 1 行の `aiskel c` コードブロックを出力して取得し、取得後の同一タブ内で続けて実装パッチを出力してください。",
            "実装・修正を行う場合は、調査結果や方針解説のみで応答を終えず、必ず `aiskel a` 準拠の完全なパッチコードブロック（`ファイルパス: ...`・`<<<< ==== >>>>` / `移動:` / `削除:`・`<commit>...</commit>`）を出力してください。",
            f"精査の結果、本タスクでファイル変更が一切不要と確定した場合に限り、ダミーや不完全なコードブロックは出力せず、変更不要である根拠と確認済み箇所を簡潔に報告した上で、空行を挟んで応答の最末尾（コードブロック外の単独行）に `{NO_OUTPUT_STOP_SIGNAL}`（または `{PATCH_HANDOFF_STOP_SIGNAL}`）を出力してください。",
        ]
        if task_plan_lines:
            plan_lines.append("")
            plan_lines.append("[全体タスク計画]")
            plan_lines.extend(task_plan_lines)
        sections.append("\n".join(plan_lines))
    if organized_task.strip():
        task_header = (
            f"=== 整理済みタスク・確認方針 ({task_index}/{total_tasks}) ==="
            if total_tasks > 1
            else "=== 整理済みタスク・確認方針 ==="
        )
        sections.append(f"{task_header}\n{organized_task.strip()}")
    if prev_task_handoff.strip():
        sections.append(f"=== 前タスクからの引き継ぎ情報 ===\n{prev_task_handoff.strip()}")
    if missing_specs:
        sections.append(
            "=== 注意（対象外パス） ===\n"
            "以下の1度目指定パスはプロジェクト内に存在しないためスコープから除外されました: "
            + ", ".join(missing_specs)
        )
    if scoped_bundle_text.strip():
        sections.append(scoped_bundle_text.strip())
    return "\n\n".join(sections)

def format_summary_prompt_text(prompt_text: str, summary_text: str) -> str:
    """プロンプト指示とプロジェクト要約バンドルをチャット欄挿入用テキストへ統合する。"""
    prompt = (prompt_text or "").strip()
    summary = (summary_text or "").strip()
    if prompt and summary:
        return f"{prompt}\n\n{summary}"
    return prompt or summary

def _find_existing_bundle_file(project_root: Path, output_dir: Path) -> Optional[Path]:
    configured = load_bundle_filename_from_meta(project_root, output_dir)
    if configured:
        candidate = output_dir / configured
        if candidate.is_file():
            return candidate
        if configured != _DEFAULT_BUNDLE_FILENAMES[0]:
            return None
    for name in _DEFAULT_BUNDLE_FILENAMES:
        candidate = output_dir / name
        if candidate.is_file():
            return candidate
    return None

def load_project_summary_text(project_root: Path) -> str:
    """対象プロジェクトを差分同期し、最新の要約バンドル文字列を取得する。"""
    # 循環インポート回避のためcli_syncを遅延参照し、.gitignore更新・config初期化・最新バンドル生成を統一実行
    from ...cli_sync import resolve_output_dir, run_sync

    resolved_root = project_root.resolve()
    output_dir = resolve_output_dir(resolved_root, None)
    configured_name = load_bundle_filename_from_meta(resolved_root, output_dir)
    config = SkeletonConfig(
        create_bundle=True,
        bundle_format="txt",
        bundle_filename=configured_name,
    )
    _, _, _, bundle_path = run_sync(
        resolved_root,
        output_dir,
        config,
        force=False,
        quiet=True,
        check_bloat=False,
    )
    if bundle_path is None or not bundle_path.is_file():
        bundle_path = _find_existing_bundle_file(resolved_root, output_dir)
    if bundle_path is None or not bundle_path.is_file():
        _, _, _, bundle_path = run_sync(
            resolved_root,
            output_dir,
            config,
            force=True,
            quiet=True,
            check_bloat=False,
        )

    if bundle_path is None or not bundle_path.is_file():
        raise FileNotFoundError("要約バンドルファイルが見つかりません")

    content = bundle_path.read_text(encoding="utf-8")
    if not content.strip():
        raise ValueError("要約バンドルファイルが空です")
    return content
