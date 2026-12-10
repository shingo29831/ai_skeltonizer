"""Module: @role: 探索系サブコマンド(deps/find/refs/outline)のCLI実行、標準出力・クリップボード出力およびブラウザ貼り付け連携を担当する。"""
import argparse
import re
import sys
from pathlib import Path
from typing import Callable, Dict, List, Optional, Sequence, Tuple

from .cli_copy import (
    CopyCommandResult,
    _call_paste_fn_safe,
    _tokens_before_double_dash,
    focus_and_paste_clipboard,
)
from .core.clipboard import set_clipboard_text
from .core.code_extractor import DEFAULT_MAX_CHARS
from .core.context_search import extract_find_report
from .core.dependency_graph import DEFAULT_TRAVERSE_DEPTH, extract_deps_report
from .core.outline_extractor import DEFAULT_MAX_FILES, extract_outline_report
from .core.search_common import DEFAULT_MAX_RESULTS, DEFAULT_MAX_SNIPPET_CHARS
from .core.symbol_refs import extract_refs_report
from .core.token_counter import estimate_tokens

EXPLORE_COMMAND_NAMES: Tuple[str, ...] = ("deps", "find", "refs", "outline")

_EXPLORE_LABELS: Dict[str, str] = {
    "deps": "依存グラフ",
    "find": "キーワード検索結果",
    "refs": "シンボル定義・参照一覧",
    "outline": "アウトライン",
}

def is_explore_invocation(raw_args: Sequence[str]) -> bool:
    """生のCLI引数群が探索系サブコマンド(deps/find/refs/outline)指定かを判定する。"""
    if not raw_args:
        return False
    if raw_args[0] not in EXPLORE_COMMAND_NAMES:
        return False
    # なぜ必要か: `--` 以降の検索語 `-h` 等をヘルプ指定と誤認しないため
    head_tokens = _tokens_before_double_dash(raw_args)
    if any(tok in ("-h", "--help") for tok in head_tokens):
        return False
    return True

def _extract_dir_from_raw_args(head_tokens: Sequence[str]) -> Path:
    for idx, tok in enumerate(head_tokens):
        raw_val: Optional[str] = None
        if tok == "--dir" and idx + 1 < len(head_tokens):
            raw_val = head_tokens[idx + 1]
        elif tok.startswith("--dir="):
            raw_val = tok.split("=", 1)[1]
        if raw_val:
            try:
                return Path(raw_val).resolve()
            except OSError:
                break
    return Path.cwd()

def handle_explore_parse_failure(
    raw_args: Sequence[str],
    stderr_text: str,
    exit_code: int,
    *,
    focus_browser: bool,
    allowed_title_keywords: Optional[Sequence[str]],
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """探索系コマンドの引数パース失敗時に診断レポートを保存・貼り付けして構造化結果を返す。"""
    writer = clipboard_writer or set_clipboard_text
    paster = paste_fn or focus_and_paste_clipboard
    command_name = raw_args[0] if raw_args else "explore"
    detail = " ".join(line.strip() for line in stderr_text.splitlines() if line.strip()) or f"終了コード {exit_code}"
    cmd_text = "aiskel " + " ".join(raw_args)
    error_report = (
        f"[aiskel {command_name} コマンド引数エラー]\n"
        f"コマンド: {cmd_text}\n"
        f"失敗原因: {detail}\n\n"
        f"上記エラーを解消するための正しい aiskel {command_name} コマンド（オプションや対象指定）を提示してください。"
    )
    head_tokens = _tokens_before_double_dash(raw_args)
    skip_clipboard = any(tok in ("--no-error-clipboard", "--stdout", "--no-clipboard") for tok in head_tokens)
    no_focus = "--no-focus" in head_tokens
    no_paste = "--no-paste" in head_tokens

    copied_ok = False
    pasted = False
    paste_reason = ""
    if not skip_clipboard:
        try:
            writer(error_report)
            copied_ok = True
            print("📋 失敗原因をクリップボードに保存しました (AIチャットにそのままペースト可能)。", file=sys.stderr)
        except Exception:
            copied_ok = False

    if copied_ok:
        pasted, paste_reason = _call_paste_fn_safe(
            paster,
            no_focus=no_focus,
            no_paste=no_paste,
            focus_browser=focus_browser,
            allowed_title_keywords=allowed_title_keywords,
            paste_text=error_report,
            project_root=_extract_dir_from_raw_args(head_tokens),
        )

    return CopyCommandResult(
        exit_code=exit_code,
        pasted=pasted,
        paste_reason="" if pasted else (paste_reason or detail),
        copied_chars=len(error_report) if copied_ok else 0,
        error_message=detail,
        clipboard_text=error_report if copied_ok else "",
    )

def _resolve_project_root(parsed_args: argparse.Namespace) -> Path:
    raw_dir = getattr(parsed_args, "dir", None)
    project_root: Path = (Path(raw_dir) if raw_dir is not None else Path(".")).resolve()
    if not project_root.exists() or not project_root.is_dir():
        raise FileNotFoundError(f"指定されたプロジェクトディレクトリが存在しません: {project_root}")
    return project_root

def _resolve_path_filter(parsed_args: argparse.Namespace) -> Optional[str]:
    opt_path = getattr(parsed_args, "path_filter", None)
    pos_path = getattr(parsed_args, "path", None)
    if opt_path is not None and pos_path is not None:
        raise ValueError("パス絞り込みは位置引数と -p/--path のどちらか一方のみ指定してください。")
    chosen = opt_path if opt_path is not None else pos_path
    if chosen is None:
        return None
    cleaned = str(chosen).strip()
    return cleaned or None

def _resolve_positive_int(
    parsed_args: argparse.Namespace,
    attr_name: str,
    option_label: str,
    default: int,
) -> int:
    value = getattr(parsed_args, attr_name, None)
    if value is None:
        value = default
    if isinstance(value, bool) or not isinstance(value, int) or value < 1:
        raise ValueError(f"{option_label} には 1 以上の整数を指定してください。")
    return value

def _append_positionals_for_display(parts: List[str], positionals: Sequence[str]) -> None:
    if not positionals:
        return
    if any(tok.startswith("-") for tok in positionals):
        parts.append("--")
    parts.extend(positionals)

def _build_command_display(command: str, parsed_args: argparse.Namespace) -> str:
    parts: List[str] = ["aiskel", command]
    positionals: List[str] = []

    if command == "deps":
        if getattr(parsed_args, "reverse", False):
            parts.append("--reverse")
        if getattr(parsed_args, "both", False):
            parts.append("--both")
        depth = getattr(parsed_args, "depth", None)
        if depth is not None and depth != DEFAULT_TRAVERSE_DEPTH:
            parts.extend(["--depth", str(depth)])
        if getattr(parsed_args, "include_external", False):
            parts.append("--external")
        positionals = [str(t) for t in (getattr(parsed_args, "targets", None) or [])]
    elif command == "find":
        if getattr(parsed_args, "regex", False):
            parts.append("--regex")
        if getattr(parsed_args, "case_sensitive", False):
            parts.append("--case-sensitive")
        max_results = getattr(parsed_args, "max_results", None)
        if max_results is not None and max_results != DEFAULT_MAX_RESULTS:
            parts.extend(["--max-results", str(max_results)])
        max_snippet_chars = getattr(parsed_args, "max_snippet_chars", None)
        if max_snippet_chars is not None and max_snippet_chars != DEFAULT_MAX_SNIPPET_CHARS:
            parts.extend(["--max-snippet-chars", str(max_snippet_chars)])
        opt_path = getattr(parsed_args, "path_filter", None)
        if opt_path is not None:
            parts.extend(["--path", str(opt_path)])
        query = str(getattr(parsed_args, "query", "") or "")
        if query:
            positionals.append(query)
        pos_path = getattr(parsed_args, "path", None)
        if pos_path is not None:
            positionals.append(str(pos_path))
    elif command == "refs":
        max_results = getattr(parsed_args, "max_results", None)
        if max_results is not None and max_results != DEFAULT_MAX_RESULTS:
            parts.extend(["--max-results", str(max_results)])
        max_snippet_chars = getattr(parsed_args, "max_snippet_chars", None)
        if max_snippet_chars is not None and max_snippet_chars != DEFAULT_MAX_SNIPPET_CHARS:
            parts.extend(["--max-snippet-chars", str(max_snippet_chars)])
        opt_path = getattr(parsed_args, "path_filter", None)
        if opt_path is not None:
            parts.extend(["--path", str(opt_path)])
        symbol = str(getattr(parsed_args, "symbol", "") or "")
        if symbol:
            positionals.append(symbol)
        pos_path = getattr(parsed_args, "path", None)
        if pos_path is not None:
            positionals.append(str(pos_path))
    elif command == "outline":
        if getattr(parsed_args, "include_private", False):
            parts.append("--private")
        compact = getattr(parsed_args, "compact", None)
        if compact is True:
            parts.append("--compact")
        elif compact is False:
            parts.append("--no-compact")
        if getattr(parsed_args, "no_cache", False):
            parts.append("--no-cache")
        max_files = getattr(parsed_args, "max_files", None)
        if max_files is not None and max_files != DEFAULT_MAX_FILES:
            parts.extend(["--max-files", str(max_files)])
        positionals = [str(t) for t in (getattr(parsed_args, "targets", None) or [])]

    max_chars = getattr(parsed_args, "max_chars", None)
    if max_chars is not None and max_chars != DEFAULT_MAX_CHARS:
        parts.extend(["--max-chars", str(max_chars)])
    raw_dir = getattr(parsed_args, "dir", None)
    if raw_dir is not None and Path(raw_dir) != Path("."):
        parts.extend(["--dir", str(raw_dir)])

    _append_positionals_for_display(parts, positionals)
    return " ".join(parts)

def _run_explore_output(
    command: str,
    parsed_args: argparse.Namespace,
    report_builder: Callable[[Path], str],
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    estimator = token_estimator or estimate_tokens
    writer = clipboard_writer or set_clipboard_text
    paster = paste_fn or focus_and_paste_clipboard
    use_stdout = bool(getattr(parsed_args, "stdout", False) or getattr(parsed_args, "no_clipboard", False))
    no_focus = bool(getattr(parsed_args, "no_focus", False))
    no_paste = bool(getattr(parsed_args, "no_paste", False))
    max_chars = getattr(parsed_args, "max_chars", DEFAULT_MAX_CHARS)
    resolved_root: Optional[Path] = None

    try:
        if max_chars is not None and (isinstance(max_chars, bool) or not isinstance(max_chars, int) or max_chars < 1):
            raise ValueError("--max-chars には 1 以上の整数を指定してください。")

        resolved_root = _resolve_project_root(parsed_args)
        report_text = report_builder(resolved_root)

        if max_chars is not None and len(report_text) > max_chars:
            raise ValueError(
                f"抽出された出力の総文字数 ({len(report_text):,} 文字) が上限 ({max_chars:,} 文字) を超えています。"
                "--max-chars オプションで上限を引き上げるか、対象を絞り込んでください。"
            )

        if use_stdout:
            print(report_text)
            return CopyCommandResult(
                exit_code=0,
                pasted=False,
                paste_reason="",
                copied_chars=0,
                clipboard_text="",
                output_text=report_text,
            )

        est_tokens = estimator(report_text)
        writer(report_text)
        label = _EXPLORE_LABELS.get(command, "探索結果")
        print(f"📋 クリップボードに{label}をコピーしました。")
        print(f"   - 総文字数   : {len(report_text):,} 文字")
        print(f"   - 推定トークン: 約 {est_tokens:,} tokens")
        print("   AIチャットへそのままペーストしてご利用いただけます。")

        pasted, paste_reason = _call_paste_fn_safe(
            paster,
            no_focus=no_focus,
            no_paste=no_paste,
            focus_browser=focus_browser,
            allowed_title_keywords=allowed_title_keywords,
            paste_text=report_text,
            project_root=resolved_root,
        )
        return CopyCommandResult(
            exit_code=0,
            pasted=pasted,
            paste_reason=paste_reason,
            copied_chars=len(report_text),
            clipboard_text=report_text,
            output_text=report_text,
        )
    except (ValueError, FileNotFoundError, KeyError, RuntimeError, OSError, NotImplementedError, re.error) as e:
        print(f"✖ {command} 失敗: {e}", file=sys.stderr)
        cmd_display = _build_command_display(command, parsed_args)
        error_report = (
            f"[aiskel {command} 探索エラー]\n"
            f"コマンド: {cmd_display}\n"
            f"失敗原因: {e}\n\n"
            f"上記エラーを解消するための正しい aiskel {command} コマンド（オプションや対象指定）を提示してください。"
        )
        copied_ok = False
        pasted = False
        paste_reason = ""
        if not use_stdout and not getattr(parsed_args, "no_error_clipboard", False):
            try:
                writer(error_report)
                copied_ok = True
                print("📋 失敗原因をクリップボードに保存しました (AIチャットにそのままペースト可能)。", file=sys.stderr)
            except Exception:
                copied_ok = False
        if copied_ok:
            paste_root = resolved_root if resolved_root is not None else Path.cwd()
            pasted, paste_reason = _call_paste_fn_safe(
                paster,
                no_focus=no_focus,
                no_paste=no_paste,
                focus_browser=focus_browser,
                allowed_title_keywords=allowed_title_keywords,
                paste_text=error_report,
                project_root=paste_root,
            )
        return CopyCommandResult(
            exit_code=1,
            pasted=pasted,
            paste_reason="" if pasted else (paste_reason or str(e)),
            copied_chars=len(error_report) if copied_ok else 0,
            error_message=str(e),
            clipboard_text=error_report if copied_ok else "",
        )

def execute_deps_command(
    parsed_args: argparse.Namespace,
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """依存グラフ探索サブコマンド(deps)を実行し構造化結果を返す。"""
    extractor = report_extractor or extract_deps_report

    def _build(project_root: Path) -> str:
        raw_targets = getattr(parsed_args, "targets", None) or []
        targets = [str(t).strip() for t in raw_targets if str(t).strip()]
        if not targets:
            raise ValueError("依存関係を調べる対象ファイルを1つ以上指定してください。")
        depth = _resolve_positive_int(parsed_args, "depth", "--depth", DEFAULT_TRAVERSE_DEPTH)
        return extractor(
            project_root,
            targets,
            reverse=bool(getattr(parsed_args, "reverse", False)),
            depth=depth,
            include_external=bool(getattr(parsed_args, "include_external", False)),
            both=bool(getattr(parsed_args, "both", False)),
        )

    return _run_explore_output(
        "deps",
        parsed_args,
        _build,
        focus_browser=focus_browser,
        allowed_title_keywords=allowed_title_keywords,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    )

def execute_find_command(
    parsed_args: argparse.Namespace,
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """文脈付きキーワード検索サブコマンド(find)を実行し構造化結果を返す。"""
    extractor = report_extractor or extract_find_report

    def _build(project_root: Path) -> str:
        query = str(getattr(parsed_args, "query", "") or "")
        if not query.strip():
            raise ValueError("検索キーワードを指定してください。")
        path_filter = _resolve_path_filter(parsed_args)
        max_results = _resolve_positive_int(parsed_args, "max_results", "--max-results", DEFAULT_MAX_RESULTS)
        max_snippet_chars = _resolve_positive_int(
            parsed_args, "max_snippet_chars", "--max-snippet-chars", DEFAULT_MAX_SNIPPET_CHARS
        )
        return extractor(
            project_root,
            query,
            path_filter=path_filter,
            regex=bool(getattr(parsed_args, "regex", False)),
            case_sensitive=bool(getattr(parsed_args, "case_sensitive", False)),
            max_results=max_results,
            max_snippet_chars=max_snippet_chars,
        )

    return _run_explore_output(
        "find",
        parsed_args,
        _build,
        focus_browser=focus_browser,
        allowed_title_keywords=allowed_title_keywords,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    )

def execute_refs_command(
    parsed_args: argparse.Namespace,
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """シンボル定義・参照逆引きサブコマンド(refs)を実行し構造化結果を返す。"""
    extractor = report_extractor or extract_refs_report

    def _build(project_root: Path) -> str:
        symbol = str(getattr(parsed_args, "symbol", "") or "").strip()
        if not symbol:
            raise ValueError("検索するシンボル名を指定してください。")
        path_filter = _resolve_path_filter(parsed_args)
        max_results = _resolve_positive_int(parsed_args, "max_results", "--max-results", DEFAULT_MAX_RESULTS)
        max_snippet_chars = _resolve_positive_int(
            parsed_args, "max_snippet_chars", "--max-snippet-chars", DEFAULT_MAX_SNIPPET_CHARS
        )
        return extractor(
            project_root,
            symbol,
            path_filter=path_filter,
            max_results=max_results,
            max_snippet_chars=max_snippet_chars,
        )

    return _run_explore_output(
        "refs",
        parsed_args,
        _build,
        focus_browser=focus_browser,
        allowed_title_keywords=allowed_title_keywords,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    )

def execute_outline_command(
    parsed_args: argparse.Namespace,
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """アウトライン抽出サブコマンド(outline)を実行し構造化結果を返す。"""
    extractor = report_extractor or extract_outline_report

    def _build(project_root: Path) -> str:
        raw_targets = getattr(parsed_args, "targets", None) or []
        targets = [str(t).strip() for t in raw_targets if str(t).strip()]
        max_files = getattr(parsed_args, "max_files", DEFAULT_MAX_FILES)
        if max_files is not None and (isinstance(max_files, bool) or not isinstance(max_files, int) or max_files < 1):
            raise ValueError("--max-files には 1 以上の整数を指定してください。")
        return extractor(
            project_root,
            targets if targets else None,
            include_private=bool(getattr(parsed_args, "include_private", False)),
            use_cache=not bool(getattr(parsed_args, "no_cache", False)),
            max_files=max_files,
            compact=getattr(parsed_args, "compact", None),
        )

    return _run_explore_output(
        "outline",
        parsed_args,
        _build,
        focus_browser=focus_browser,
        allowed_title_keywords=allowed_title_keywords,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    )

def execute_explore_command(
    parsed_args: argparse.Namespace,
    *,
    focus_browser: bool = True,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> CopyCommandResult:
    """探索系サブコマンド(deps/find/refs/outline)を種別に応じて実行し構造化結果を返す。"""
    cmd = getattr(parsed_args, "command", None)
    dispatch = {
        "deps": execute_deps_command,
        "find": execute_find_command,
        "refs": execute_refs_command,
        "outline": execute_outline_command,
    }
    handler = dispatch.get(cmd)
    if handler is None:
        msg = f"未対応の探索サブコマンドです: {cmd}"
        print(f"✖ {msg}", file=sys.stderr)
        return CopyCommandResult(exit_code=1, error_message=msg)
    return handler(
        parsed_args,
        focus_browser=focus_browser,
        allowed_title_keywords=allowed_title_keywords,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    )

def handle_deps_command(
    parsed_args: argparse.Namespace,
    *,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> int:
    """依存グラフ探索サブコマンド(deps)を実行する。"""
    return execute_deps_command(
        parsed_args,
        report_extractor=report_extractor,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    ).exit_code

def handle_find_command(
    parsed_args: argparse.Namespace,
    *,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> int:
    """文脈付きキーワード検索サブコマンド(find)を実行する。"""
    return execute_find_command(
        parsed_args,
        report_extractor=report_extractor,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    ).exit_code

def handle_refs_command(
    parsed_args: argparse.Namespace,
    *,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> int:
    """シンボル定義・参照逆引きサブコマンド(refs)を実行する。"""
    return execute_refs_command(
        parsed_args,
        report_extractor=report_extractor,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    ).exit_code

def handle_outline_command(
    parsed_args: argparse.Namespace,
    *,
    report_extractor: Optional[Callable[..., str]] = None,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> int:
    """アウトライン抽出サブコマンド(outline)を実行する。"""
    return execute_outline_command(
        parsed_args,
        report_extractor=report_extractor,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    ).exit_code

def handle_explore_command(
    parsed_args: argparse.Namespace,
    *,
    token_estimator: Optional[Callable[[str], int]] = None,
    clipboard_writer: Optional[Callable[[str], None]] = None,
    paste_fn: Optional[Callable[..., Tuple[bool, str]]] = None,
) -> int:
    """探索系サブコマンド(deps/find/refs/outline)を実行する。"""
    return execute_explore_command(
        parsed_args,
        token_estimator=token_estimator,
        clipboard_writer=clipboard_writer,
        paste_fn=paste_fn,
    ).exit_code
