"""Module: @role: 実行ペイロード事前検証、過剰ファイル取得ガードおよびインポート不整合時の軽量コンテキスト動的補完を担当する。"""
import re
from dataclasses import dataclass
from http import HTTPStatus
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from .aistudio_bridge_types import (
    EMPTY_ORGANIZE_SELECTION_MESSAGE,
    EMPTY_SPLIT_SELECTION_MESSAGE,
    SELECTED_DIRS_PAYLOAD_KEYS,
    SELECTED_FILES_PAYLOAD_KEYS,
    BridgeExecutionResult,
    BridgeStopReason,
    extract_allow_reorganize_option,
    extract_organize_options_payload,
    extract_target_selection_filter,
    resolve_bridge_allow_reorganize,
)
from .aistudio_command_tokens import CommandValidationError
from .aistudio_command_validate import extract_copy_full_file_paths
from .aistudio_handoff.types import HandoffKind
from .organize_context_summary import OrganizeContextLimits, build_organize_context_summary
from ..prompt_constraints import OrganizeOptions

ORGANIZE_COPY_MAX_FULL_FILES = 3
DEFAULT_COPY_MAX_FULL_FILES = 8
FALLBACK_CONTEXT_MAX_CHARS = 4500
IMPORT_RECOVERY_CONTEXT_MAX_CHARS = 3500
MAX_RECOVERY_IMPORT_FILES = 5

_ORGANIZE_TAB_MODES = frozenset({
    HandoffKind.FILE_SPLIT.value,
    HandoffKind.DIR_ORGANIZE.value,
})

_IMPORT_ERROR_RE = re.compile(
    r"(?:ModuleNotFoundError|ImportError|cannot import name|No module named|"
    r"Cannot find module|TS2307|TS2305|unresolved import|circular import|"
    r"インポート|参照漏れ|未解決の参照|未解決参照)",
    re.IGNORECASE,
)

# Windowsのバックスラッシュ区切りトレースバックも検出できるよう両区切りを許容
_REL_PATH_RE = re.compile(
    r"(?<![A-Za-z0-9_./\\-])([A-Za-z0-9_.-]+(?:[/\\][A-Za-z0-9_.-]+)+\.(?:py|ts|tsx|js|jsx|mjs|cjs))(?![A-Za-z0-9_.-])"
)

_PY_MODULE_IN_ERROR_RE = re.compile(
    r"(?:No module named|from)\s+['\"]([A-Za-z_][A-Za-z0-9_.]*)['\"]"
)

@dataclass(frozen=True)
class CopyGuardDecision:
    """過剰な全文取得リクエストに対するガード判定結果を保持する。"""
    blocked: bool
    message: str = ""
    fallback_prompt: str = ""
    full_file_paths: Tuple[str, ...] = ()

def validate_execute_selection_and_options(
    bridge: Any,
    payload: Dict[str, object],
) -> Tuple[Optional[OrganizeOptions], Optional[Tuple[int, BridgeExecutionResult]]]:
    """実行ペイロードの選択対象フィルタおよび整理オプションを検証する。"""
    for keys, empty_msg in (
        (SELECTED_FILES_PAYLOAD_KEYS, EMPTY_SPLIT_SELECTION_MESSAGE),
        (SELECTED_DIRS_PAYLOAD_KEYS, EMPTY_ORGANIZE_SELECTION_MESSAGE),
    ):
        selection, sel_err = extract_target_selection_filter(
            payload,
            bridge.project_root,
            keys=keys,
            allow_dot=True,
        )
        if sel_err is not None:
            return None, (
                int(HTTPStatus.BAD_REQUEST),
                BridgeExecutionResult(
                    ok=False,
                    exit_code=1,
                    command="",
                    argv=(),
                    message=sel_err,
                ),
            )
        if selection.is_empty_selection:
            return None, (
                int(HTTPStatus.BAD_REQUEST),
                BridgeExecutionResult(
                    ok=False,
                    exit_code=1,
                    command="",
                    argv=(),
                    message=empty_msg,
                    skipped=True,
                ),
            )

    reorg_opt, reorg_err = extract_allow_reorganize_option(
        payload,
        default=resolve_bridge_allow_reorganize(bridge),
        required=False,
    )
    if reorg_err is not None:
        return None, (
            int(HTTPStatus.BAD_REQUEST),
            BridgeExecutionResult(
                ok=False,
                exit_code=1,
                command="",
                argv=(),
                message=reorg_err,
            ),
        )
    organize_options, org_err = extract_organize_options_payload(
        payload,
        default_allow_reorganize=reorg_opt.allow_reorganize,
    )
    if org_err is not None:
        return None, (
            int(HTTPStatus.BAD_REQUEST),
            BridgeExecutionResult(
                ok=False,
                exit_code=1,
                command="",
                argv=(),
                message=org_err,
            ),
        )
    return organize_options, None

def resolve_copy_full_file_limit(
    *,
    tab_mode: str,
    is_auto_organize_context: bool,
    force_exec: bool,
) -> Optional[int]:
    """実行コンテキストに応じた全文取得ファイル数の上限を返す（強制実行時は無制限）。"""
    if force_exec:
        return None
    if is_auto_organize_context or tab_mode in _ORGANIZE_TAB_MODES:
        return ORGANIZE_COPY_MAX_FULL_FILES
    return DEFAULT_COPY_MAX_FULL_FILES

def evaluate_copy_request_guard(
    commands: List[str],
    project_root: Path,
    *,
    tab_mode: str,
    is_auto_organize_context: bool,
    force_exec: bool = False,
) -> CopyGuardDecision:
    """過剰な複数ファイル全文取得を検知し、軽量アウトライン・インポートサマリへのフォールバックを生成する。"""
    max_full_files = resolve_copy_full_file_limit(
        tab_mode=tab_mode,
        is_auto_organize_context=is_auto_organize_context,
        force_exec=force_exec,
    )
    if max_full_files is None:
        return CopyGuardDecision(blocked=False)

    try:
        full_paths = extract_copy_full_file_paths(commands, project_root)
    except CommandValidationError:
        return CopyGuardDecision(blocked=False)

    if len(full_paths) <= max_full_files:
        return CopyGuardDecision(blocked=False, full_file_paths=tuple(full_paths))

    summary_text = _safe_build_lightweight_context(
        project_root,
        full_paths,
        include_outline=True,
        max_chars=FALLBACK_CONTEXT_MAX_CHARS,
    )
    message = (
        f"複数ファイル（{len(full_paths)}件）の全文取得リクエストが上限（{max_full_files}件）を超えたため、"
        "軽量なインポート・アウトライン要約へ切り替えました。"
    )
    lines = [
        "=== 過剰な全文取得リクエストの軽量フォールバック ===",
        message,
        f"- 対象ファイル数: {len(full_paths)}件（上限: {max_full_files}件）",
        "- 原則として以下のインポート関係・アウトライン要約を用いて直接パッチを生成してください。",
        "- 追加確認が真に必要な場合は `aiskel refs <path>` / `aiskel deps <path>` / `aiskel outline <path>` を使うか、"
        f"`aiskel c` を {max_full_files} ファイル以内またはシンボル・行範囲指定に絞ってください。",
    ]
    if summary_text:
        lines.extend(["", summary_text])
    return CopyGuardDecision(
        blocked=True,
        message=message,
        fallback_prompt="\n".join(lines),
        full_file_paths=tuple(full_paths),
    )

def build_copy_guard_blocked_response(
    guard_decision: CopyGuardDecision,
    *,
    commands: List[str],
    paste_suppressed: bool,
    rec_stop_fn: Optional[Callable[..., Any]],
    req_tab_id: str,
    response_text: str,
    tab_mode: str,
    turn_id: str,
) -> Tuple[int, BridgeExecutionResult]:
    """全文取得ガードでブロックされた際の停止状態記録とHTTP応答を構築する。"""
    cmd_str = " ; ".join(commands)
    recovery_state = (
        rec_stop_fn(
            tab_id=req_tab_id,
            reason=BridgeStopReason.EXECUTE_VALIDATION_ERROR.value,
            message=guard_decision.message,
            detail=guard_decision.message,
            command=cmd_str,
            response_text=response_text,
            retry_prompt=guard_decision.fallback_prompt,
            tab_mode=tab_mode,
            turn_id=turn_id,
        )
        if callable(rec_stop_fn)
        else None
    )
    return int(HTTPStatus.BAD_REQUEST), BridgeExecutionResult(
        ok=False,
        exit_code=1,
        command=cmd_str,
        argv=(),
        message=guard_decision.message,
        paste_text="" if paste_suppressed else guard_decision.fallback_prompt,
        error_report=guard_decision.fallback_prompt,
        retry_prompt=guard_decision.fallback_prompt,
        paste_suppressed=paste_suppressed,
        recovery=recovery_state if isinstance(recovery_state, dict) else None,
    )

def _safe_build_lightweight_context(
    project_root: Path,
    target_paths: Sequence[str],
    *,
    include_outline: bool,
    max_chars: int,
) -> str:
    if not target_paths:
        return ""
    limits = OrganizeContextLimits(
        max_chars=max_chars,
        include_outline=include_outline,
        include_importer_lines=True,
        include_external_imports=False,
    )
    try:
        return build_organize_context_summary(
            project_root,
            list(target_paths),
            limits=limits,
        ).strip()
    except (OSError, ValueError, RuntimeError):
        return ""

def _extract_existing_candidate_paths(project_root: Path, texts: Sequence[str]) -> List[str]:
    resolved_root = project_root.resolve()
    found: List[str] = []
    seen: Set[str] = set()

    def _add_if_exists(rel_candidate: str) -> None:
        norm = rel_candidate.replace("\\", "/").lstrip("./")
        if not norm:
            return
        try:
            full = (resolved_root / norm).resolve()
        except (OSError, ValueError):
            return
        if full.is_relative_to(resolved_root) and full.is_file():
            canonical = full.relative_to(resolved_root).as_posix()
            if canonical not in seen:
                seen.add(canonical)
                found.append(canonical)

    for text in texts:
        if not text:
            continue
        for match in _REL_PATH_RE.findall(text):
            _add_if_exists(match)
            if len(found) >= MAX_RECOVERY_IMPORT_FILES:
                return found
        for mod in _PY_MODULE_IN_ERROR_RE.findall(text):
            rel_mod = mod.replace(".", "/")
            for candidate in (
                f"{rel_mod}.py",
                f"{rel_mod}/__init__.py",
                f"src/{rel_mod}.py",
                f"src/{rel_mod}/__init__.py",
            ):
                _add_if_exists(candidate)
                if len(found) >= MAX_RECOVERY_IMPORT_FILES:
                    return found
    return found

def build_import_recovery_context_supplement(
    project_root: Path,
    *,
    detail: str = "",
    message: str = "",
    response_text: str = "",
    command: str = "",
    max_chars: int = IMPORT_RECOVERY_CONTEXT_MAX_CHARS,
) -> str:
    """インポート不整合や参照漏れ検知時に該当ファイルのインポート周辺行のみを軽量抽出する。"""
    combined_signal = "\n".join(part for part in (detail, message) if part)
    if not _IMPORT_ERROR_RE.search(combined_signal):
        return ""
    candidate_paths = _extract_existing_candidate_paths(
        project_root,
        (detail, message, command, response_text),
    )
    if not candidate_paths:
        return ""
    summary = _safe_build_lightweight_context(
        project_root,
        candidate_paths,
        include_outline=False,
        max_chars=max_chars,
    )
    if not summary:
        return ""
    return "\n".join(
        [
            "=== インポート不整合・参照漏れ向け軽量コンテキスト（自動補完） ===",
            "以下のインポート行・被参照元情報のみを使って参照を修正してください（複数ファイルの全文取得は不要です）。",
            "",
            summary,
        ]
    )

def append_import_recovery_context(
    project_root: Path,
    base_prompt: str,
    *,
    detail: str = "",
    message: str = "",
    response_text: str = "",
    command: str = "",
) -> str:
    """既存の復旧プロンプトへインポート不整合向け軽量コンテキストを重複なく追記する。"""
    if not base_prompt or "インポート不整合・参照漏れ向け軽量コンテキスト" in base_prompt:
        return base_prompt
    supplement = build_import_recovery_context_supplement(
        project_root,
        detail=detail,
        message=message,
        response_text=response_text,
        command=command,
    )
    if not supplement:
        return base_prompt
    return f"{base_prompt.rstrip()}\n\n{supplement}"
