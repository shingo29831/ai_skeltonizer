"""Module: @role: 停止応答の構文解析およびコマンド失敗・パッチ不備・出力途切れ時の復旧プロンプト生成を担当する。"""
import re
from dataclasses import dataclass
from typing import Optional, Tuple

from .aistudio_bridge_types import BridgeStopReason
from .aistudio_handoff.types import HandoffKind
from .aistudio_prompts import NO_OUTPUT_STOP_SIGNAL, PATCH_HANDOFF_STOP_SIGNAL
from .patch.parser import DELIMITER_END, DELIMITER_MID, DELIMITER_START

_FENCE_LINE_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})(.*)$")
_FILE_HEADER_LINE_RE = re.compile(
    r"^[ \t]*(?:ファイルパス|File(?:\s+path)?|Path|削除|移動|名前変更|リネーム|ファイル移動)[ \t]*[:：]",
    re.IGNORECASE | re.MULTILINE,
)
_COMMIT_TAG_RE = re.compile(r"^[ \t]*<commit>[\s\S]*?</commit>[ \t]*$", re.IGNORECASE | re.MULTILINE)

@dataclass(frozen=True)
class CodeBlockStopAnalysis:
    """コードブロック・パッチ不備および応答途中停止の解析結果を保持する。"""

    has_code_blocks: bool
    is_truncated: bool
    has_incomplete_patch: bool
    has_file_header: bool
    missing_commit_tag: bool
    suggested_reason: str

def analyze_code_block_stop_response(
    response_text: str,
    *,
    has_code_blocks: bool = False,
    explicit_truncated: bool = False,
) -> CodeBlockStopAnalysis:
    """応答テキストの未閉じコードフェンス・未完結パッチ区切り・途中停止状態を解析する。"""
    text = response_text or ""
    active_fence: Optional[Tuple[str, int]] = None
    saw_fence = False
    for line in text.splitlines():
        if active_fence is not None:
            f_char, f_len = active_fence
            stripped = line.strip()
            if len(stripped) >= f_len and set(stripped) == {f_char}:
                active_fence = None
            continue
        match = _FENCE_LINE_RE.match(line)
        if match:
            marker, info = match.group(1), match.group(2)
            if marker[0] == "~" or "`" not in info:
                active_fence = (marker[0], len(marker))
                saw_fence = True

    unclosed_fence = active_fence is not None
    open_patch_start = False
    saw_patch_marker = False
    for line in text.splitlines():
        if DELIMITER_START.match(line):
            saw_patch_marker = True
            open_patch_start = True
        elif DELIMITER_MID.match(line) and open_patch_start:
            # MarkdownのSetext見出し(====)等をパッチ区切りと誤認しないよう<<<<出現後のみ判定
            saw_patch_marker = True
        elif DELIMITER_END.match(line) and (open_patch_start or saw_patch_marker):
            saw_patch_marker = True
            open_patch_start = False

    has_file_header = bool(_FILE_HEADER_LINE_RE.search(text))
    has_commit = bool(_COMMIT_TAG_RE.search(text))
    missing_commit_tag = bool((has_file_header or saw_patch_marker) and not has_commit)
    has_incomplete_patch = bool(saw_patch_marker or open_patch_start or has_file_header)
    is_truncated = bool(explicit_truncated or unclosed_fence or open_patch_start)
    effective_has_code = bool(has_code_blocks or saw_fence)

    if is_truncated:
        reason = BridgeStopReason.RESPONSE_TRUNCATED.value
    elif effective_has_code or has_incomplete_patch:
        reason = BridgeStopReason.CODE_BLOCK_INCOMPLETE.value
    else:
        reason = BridgeStopReason.NO_PATCH_EXHAUSTED.value

    return CodeBlockStopAnalysis(
        has_code_blocks=effective_has_code,
        is_truncated=is_truncated,
        has_incomplete_patch=has_incomplete_patch,
        has_file_header=has_file_header,
        missing_commit_tag=missing_commit_tag,
        suggested_reason=reason,
    )

def build_execute_recovery_prompt(
    command: str,
    error_detail: str,
    *,
    exit_code: int = 1,
    validation_error: bool = False,
) -> str:
    """aiskel c コマンド検証・実行失敗時にAIへ修正再出力を促す復旧プロンプトを生成する。"""
    cmd_label = command.strip() or "(コマンド未特定)"
    detail_label = error_detail.strip() or f"終了コード {exit_code} で失敗しました"
    if validation_error:
        return (
            "=== aiskel c コマンド抽出・検証エラー ===\n"
            f"応答内の `aiskel c` コマンドを実行できませんでした: {detail_label}\n"
            f"- 対象コマンド: `{cmd_label}`\n"
            "- 実在するプロジェクト内のファイルパス・ノード名のみを指定し、**1行ワンライナーのコードブロック**として `aiskel c ...` を出力し直してください。\n"
            "- 既に十分情報があり実装へ進める場合は、直接 `aiskel a` 準拠の完全版パッチを出力してください。\n"
            f"- 変更が一切不要な場合のみ、コードブロック外の最末尾単独行に `{NO_OUTPUT_STOP_SIGNAL}` を出力してください。"
        )
    return (
        "=== aiskel c コマンド実行エラー ===\n"
        f"指定されたコマンドの実行に失敗しました（終了コード: {exit_code}）:\n"
        f"- 実行コマンド: `{cmd_label}`\n"
        f"- エラー詳細: {detail_label}\n"
        "ファイルパスまたはシンボル名・`--max-chars` 指定を見直し、正しい **1行ワンライナー** の `aiskel c` コマンドをコードブロックで再出力するか、"
        "手元情報で実装可能であれば `aiskel a` 準拠のパッチを出力してください。"
    )

def build_continuation_prompt(
    partial_response: str = "",
    *,
    tab_mode: Optional[str] = None,
    instruction: str = "",
) -> str:
    """AI応答またはコードブロックが途中停止・途切れた際の復旧用継続プロンプトを生成する。"""
    patch_format = (
        "`移動:` / `名前変更:` または `ファイルパス:` / `<<<< [R|D|W|A|P|B]`〜`>>>>` / `<commit>` 形式（削除は `<<<< D`）"
        if tab_mode == HandoffKind.DIR_ORGANIZE.value
        else "`ファイルパス:` / `<<<< [R|D|W|A|P|B]`〜`>>>>` / `<commit>` 形式（削除は `<<<< D`）"
    )
    tail_preview = ""
    stripped = (partial_response or "").strip()
    if stripped:
        tail_lines = stripped.splitlines()[-6:]
        tail_preview = "\n\n[途中停止した直近末尾]\n" + "\n".join(tail_lines)
    extra = f"\n\n[追加指示]\n{instruction.strip()}" if instruction.strip() else ""
    return (
        "=== 出力途中停止からの復旧・再出力指示 ===\n"
        "直前の応答はコードブロックまたはパッチの途中で出力が停止したため、自動適用・コマンド実行に進めませんでした。\n"
        "- 前回出力の続きの断片ではなく、現行コードベースに対して単体適用できる**完全版**を最初から最後まで省略せず出力してください。\n"
        f"- 変更を適用する場合は、閉じたコードブロック内に {patch_format} の完全なパッチを出力してください。\n"
        "- ファイル参照が必要な場合は、1行ワンライナーの `aiskel c ...` コードブロックのみを出力してください。\n"
        f"- 変更不要の場合のみ、コードブロック外の最末尾単独行に `{NO_OUTPUT_STOP_SIGNAL}`（または `{PATCH_HANDOFF_STOP_SIGNAL}`）を出力してください。"
        f"{tail_preview}{extra}"
    )

def build_no_patch_recovery_prompt(
    *,
    tab_mode: Optional[str],
    has_pending_patch: bool,
    has_code_blocks: bool,
    config_infer_target: Optional[str],
    task_index: Optional[int] = None,
    total_tasks: Optional[int] = None,
    has_apply_command_mention: bool = False,
    is_first_stage_discovery: bool = False,
    has_task_tags: bool = False,
    analysis: Optional[CodeBlockStopAnalysis] = None,
) -> str:
    """コードブロック不備・途中停止・未出力時の復旧用再試行プロンプトを生成する。"""
    if is_first_stage_discovery:
        missing_detail = (
            "`<task>...</task>` は出力されていましたが、対応する有効な `<dirs>...</dirs>`（実在パス指定）が見つかりませんでした。"
            if has_task_tags
            else "応答に有効な `<task>...</task>` と `<dirs>...</dirs>` のペアが含まれていませんでした。"
        )
        return (
            "=== 探索出力フォーマットエラー（<task> / <dirs> 未出力） ===\n"
            "現在は**1度目探索フェーズ（タスク分割・対象選定）**です。"
            "このフェーズでは `aiskel a` パッチや `aiskel c` コマンドは実行・出力しません。\n"
            f"{missing_detail}\n"
            "- 修正パッチ（`<<<< ... >>>>`）や `aiskel c` コマンドは出力せず、"
            "先の `<ai_directory_index>` に記載された実在ディレクトリ・ファイルパスを指定して "
            "`<task>...</task>` と `<dirs>...</dirs>` の組を出力してください。\n"
            "- `...` や `path/to/dir1` などのダミーパスは使用しないでください。\n"
            f"- 対象なし・変更不要・質問のみで `<dirs>` を出力せず終了する場合は、空行を挟んで最末尾の単独行に `{NO_OUTPUT_STOP_SIGNAL}` を出力してください。"
        )

    task_hint = f"（現在タスク {task_index}/{total_tasks}）" if (task_index and total_tasks) else ""
    if has_pending_patch:
        return (
            "=== パッチ未出力エラー（レビュー応答） ===\n"
            "先のパッチに対するレビュー応答に、修正パッチ（コードブロック内の `ファイルパス:` / `<<<< [R|D|W|A|P|B]`〜`>>>>` / `<commit>`、削除は `<<<< D`）"
            f"も完了合図（`{PATCH_HANDOFF_STOP_SIGNAL}`）も含まれていませんでした。\n"
            "- 修正が必要な場合は、現行コードベースへ単体適用できる修正パッチをコードブロックで出力してください。\n"
            f"- 修正が不要な場合は、コードブロック外の単独行に `{PATCH_HANDOFF_STOP_SIGNAL}` を出力してください。"
        )
    if config_infer_target:
        return (
            f"=== パッチ未出力エラー ({config_infer_target}) ===\n"
            f"`{config_infer_target}` に対する適用可能なパッチが出力されませんでした。\n"
            "コードブロック内に `ファイルパス:` / `<<<< W`（または `<<<< R`＋`====`）〜`>>>>` / `<commit>` 形式でパッチを出力するか、"
            f"変更不要の場合のみコードブロック外に `{PATCH_HANDOFF_STOP_SIGNAL}` を単独行で出力してください。"
        )

    patch_format_note = (
        "`移動:` / `名前変更:` または `ファイルパス:` / `<<<< [R|D|W|A|P|B]`〜`>>>>` / `<commit>` 形式のパッチ（削除は `<<<< D`）"
        if tab_mode == HandoffKind.DIR_ORGANIZE.value
        else "`ファイルパス:` / `<<<< [R|D|W|A|P|B]`〜`>>>>` / `<commit>` 形式のパッチ（削除は `<<<< D`）"
    )
    if has_apply_command_mention:
        return (
            f"=== パッチ未添付エラー{task_hint} ===\n"
            f"`aiskel a` の実行指示が記載されていましたが、適用可能なパッチ（{patch_format_note}）が含まれていませんでした。\n"
            "`aiskel a` 単体ではパッチ本体なしに適用を実行できないため、以下を出力してください。\n"
            f"- 変更を適用する場合: コードブロック内に {patch_format_note} を出力してください。\n"
            f"- 変更が一切不要な場合のみ: コードブロック外の単独行に `{PATCH_HANDOFF_STOP_SIGNAL}` を出力してください。"
        )
    if analysis is not None and analysis.is_truncated:
        return (
            f"=== 出力途中停止エラー{task_hint} ===\n"
            "応答のコードブロックまたはパッチ区切り（`<<<< ... >>>>`）が途中で途切れて完結していませんでした。\n"
            f"- 省略や途中からの断片ではなく、閉じたコードブロック内に {patch_format_note} の完全版を最初から最後まで出力してください。\n"
            "- 追加調査が必要な場合は、1行ワンライナーの `aiskel c ...` コマンドのみを出力してください。\n"
            f"- 変更不要で終了する場合のみ、コードブロック外の単独行に `{PATCH_HANDOFF_STOP_SIGNAL}` を出力してください。"
        )
    if has_code_blocks or (analysis is not None and analysis.has_incomplete_patch):
        missing_commit_note = (
            "\n- パッチ末尾の `<commit>...</commit>` タグおよびコードブロック閉じ記号（` ``` `）を忘れずに出力してください。"
            if (analysis is not None and analysis.missing_commit_tag)
            else ""
        )
        return (
            f"=== パッチ形式不備エラー{task_hint} ===\n"
            f"応答内のコードブロックに `aiskel a` で適用可能なパッチ（{patch_format_note}）"
            "および `aiskel c` コマンドが含まれていませんでした。\n"
            "- コードを調査・取得する場合は `aiskel c ...` コマンドを1行ワンライナーで出力してください。\n"
            "- 変更を適用する場合は、通常の解説用コードではなく `aiskel a` 準拠のパッチブロックを出力してください。"
            f"{missing_commit_note}\n"
            f"- 調査のみ・修正不要で変更が一切ない場合のみ、コードブロック外の単独行に `{PATCH_HANDOFF_STOP_SIGNAL}` を出力してください。"
        )
    return (
        f"=== コードブロック／コマンド未出力エラー{task_hint} ===\n"
        "推論結果にコードブロック・`aiskel c` コマンド・適用可能パッチのいずれも出力されなかったため、"
        "`aiskel a` を実行できず次の処理へ進めませんでした。\n"
        "以下のいずれかを必ず出力してください。\n"
        "1. 追加ファイル確認が必要な場合: コードブロック内に `aiskel c ...` コマンド\n"
        f"2. 実装・修正を行う場合: コードブロック内に {patch_format_note}\n"
        f"3. このタスクでコード変更が一切不要、または確認のみで終了する場合のみ: 空行を挟んでコードブロック外の最末尾単独行に `{NO_OUTPUT_STOP_SIGNAL}`（または `{PATCH_HANDOFF_STOP_SIGNAL}`）"
    )
