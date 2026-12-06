"""Module: @role: 最前面化されたデフォルトブラウザのプロンプト入力欄を検出し、フォーカスしてクリップボード内容を貼り付けるOS別ディスパッチャを提供する。"""
import inspect
import os
import platform
import subprocess
import sys
from typing import Any, Callable, Dict, Optional, Sequence, Tuple, Union

from .browser_paste_linux import paste_linux_browser_prompt, trigger_linux_browser_run
from .browser_paste_macos import paste_macos_browser_prompt, trigger_macos_browser_run
from .browser_paste_types import PasteErrorKind, PasteOutcome, PasteResult
from .browser_paste_windows import paste_windows_browser_prompt, trigger_windows_browser_run

__all__ = [
    "DEFAULT_ALLOWED_TITLE_KEYWORDS",
    "DEFAULT_PROMPT_LABELS",
    "PasteErrorKind",
    "PasteResult",
    "paste_to_browser_prompt",
    "trigger_browser_prompt_run",
]

DEFAULT_PROMPT_LABELS: Tuple[str, ...] = (
    "Enter a prompt",
    "プロンプトを入力",
    "Start typing a prompt to see what our models can do",
    "Start typing a prompt",
    "Type something",
    "Ask Gemini",
    "Gemini に相談",
    "Geminiに相談",
    "Message ChatGPT",
    "Reply to Claude",
)

DEFAULT_ALLOWED_TITLE_KEYWORDS: Tuple[str, ...] = (
    "google ai studio",
    "aistudio",
    "gemini",
    "chatgpt",
    "claude",
)


def _to_paste_result(raw_res: Union[PasteOutcome, Tuple[bool, str]]) -> PasteResult:
    if isinstance(raw_res, PasteOutcome):
        return raw_res.to_result()
    ok = bool(raw_res[0])
    reason = str(raw_res[1]) if len(raw_res) > 1 else ""
    return PasteResult(
        success=ok,
        reason=reason,
        retryable=False,
        error_kind=PasteErrorKind.NONE if ok else PasteErrorKind.FAILED,
    )


def _filter_supported_kwargs(fn: Callable[..., Any], extra_kwargs: Dict[str, Any]) -> Dict[str, Any]:
    """既存の2〜4引数モック関数と衝突しないよう受領可能なキーワード引数のみ抽出する。"""
    if not extra_kwargs:
        return {}
    try:
        sig = inspect.signature(fn)
    except (TypeError, ValueError):
        return extra_kwargs
    params = sig.parameters
    if any(p.kind == inspect.Parameter.VAR_KEYWORD for p in params.values()):
        return extra_kwargs
    return {k: v for k, v in extra_kwargs.items() if k in params}


def paste_to_browser_prompt(
    interactive_only: bool = False,
    prompt_labels: Optional[Sequence[str]] = None,
    target_window: Optional[Union[int, str]] = None,
    allowed_title_keywords: Optional[Sequence[str]] = None,
    allow_non_empty: bool = False,
    quick_probe: bool = False,
    verify_stability: bool = False,
) -> PasteResult:
    """ブラウザ上の対象プロンプト入力欄にフォーカスを当て、クリップボード内容を貼り付ける。"""
    # 非TTY（テスト実行やパイプ出力）およびCI環境でのキーボード送信を防ぐ
    if interactive_only and (not (sys.stdout is not None and sys.stdout.isatty()) or bool(os.environ.get("CI"))):
        return PasteResult(False, "非対話環境またはCI環境のためスキップしました", False, PasteErrorKind.UNSUPPORTED)

    raw_labels = DEFAULT_PROMPT_LABELS if prompt_labels is None else prompt_labels
    labels = tuple(label.strip() for label in raw_labels if label and label.strip())
    if not labels:
        return PasteResult(False, "プロンプトラベルが指定されていません", False, PasteErrorKind.FAILED)

    raw_keywords = DEFAULT_ALLOWED_TITLE_KEYWORDS if allowed_title_keywords is None else allowed_title_keywords
    title_keywords = tuple(kw.strip().lower() for kw in raw_keywords if kw and kw.strip())

    optional_kwargs: Dict[str, Any] = {}
    if quick_probe:
        optional_kwargs["quick_probe"] = True
    if verify_stability:
        optional_kwargs["verify_stability"] = True

    system = platform.system()
    try:
        if system == "Windows":
            target_hwnd = target_window if isinstance(target_window, int) and not isinstance(target_window, bool) else None
            kwargs = _filter_supported_kwargs(paste_windows_browser_prompt, optional_kwargs)
            return _to_paste_result(
                paste_windows_browser_prompt(
                    labels,
                    target_hwnd=target_hwnd,
                    allowed_title_keywords=title_keywords,
                    allow_non_empty=allow_non_empty,
                    **kwargs,
                )
            )
        if system == "Darwin":
            bundle_id = target_window if isinstance(target_window, str) else None
            kwargs = _filter_supported_kwargs(paste_macos_browser_prompt, optional_kwargs)
            return _to_paste_result(
                paste_macos_browser_prompt(
                    labels,
                    target_bundle_id=bundle_id,
                    allowed_title_keywords=title_keywords,
                    allow_non_empty=allow_non_empty,
                    **kwargs,
                )
            )
        if system == "Linux":
            win_id = target_window if isinstance(target_window, str) else None
            kwargs = _filter_supported_kwargs(paste_linux_browser_prompt, optional_kwargs)
            return _to_paste_result(
                paste_linux_browser_prompt(
                    labels,
                    target_window_id=win_id,
                    allowed_title_keywords=title_keywords,
                    allow_non_empty=allow_non_empty,
                    **kwargs,
                )
            )
        return PasteResult(False, f"未対応のOS ({system}) です", False, PasteErrorKind.UNSUPPORTED)
    except (OSError, subprocess.SubprocessError) as e:
        return PasteResult(False, f"ブラウザ操作エラー: {e}", False, PasteErrorKind.FAILED)


def trigger_browser_prompt_run(
    interactive_only: bool = False,
    prompt_labels: Optional[Sequence[str]] = None,
    target_window: Optional[Union[int, str]] = None,
    allowed_title_keywords: Optional[Sequence[str]] = None,
) -> PasteResult:
    """最前面ブラウザの対象プロンプト上で送信ショートカット(Ctrl+Enter / Cmd+Enter)を実行する。"""
    if interactive_only and (not (sys.stdout is not None and sys.stdout.isatty()) or bool(os.environ.get("CI"))):
        return PasteResult(False, "非対話環境またはCI環境のためスキップしました", False, PasteErrorKind.UNSUPPORTED)

    raw_labels = DEFAULT_PROMPT_LABELS if prompt_labels is None else prompt_labels
    labels = tuple(label.strip() for label in raw_labels if label and label.strip())
    if not labels:
        return PasteResult(False, "プロンプトラベルが指定されていません", False, PasteErrorKind.FAILED)

    raw_keywords = DEFAULT_ALLOWED_TITLE_KEYWORDS if allowed_title_keywords is None else allowed_title_keywords
    title_keywords = tuple(kw.strip().lower() for kw in raw_keywords if kw and kw.strip())

    system = platform.system()
    try:
        if system == "Windows":
            target_hwnd = target_window if isinstance(target_window, int) and not isinstance(target_window, bool) else None
            return _to_paste_result(
                trigger_windows_browser_run(
                    labels,
                    target_hwnd=target_hwnd,
                    allowed_title_keywords=title_keywords,
                )
            )
        if system == "Darwin":
            bundle_id = target_window if isinstance(target_window, str) else None
            return _to_paste_result(
                trigger_macos_browser_run(
                    labels,
                    target_bundle_id=bundle_id,
                    allowed_title_keywords=title_keywords,
                )
            )
        if system == "Linux":
            win_id = target_window if isinstance(target_window, str) else None
            return _to_paste_result(
                trigger_linux_browser_run(
                    labels,
                    target_window_id=win_id,
                    allowed_title_keywords=title_keywords,
                )
            )
        return PasteResult(False, f"未対応のOS ({system}) です", False, PasteErrorKind.UNSUPPORTED)
    except (OSError, subprocess.SubprocessError) as e:
        return PasteResult(False, f"ブラウザ送信操作エラー: {e}", False, PasteErrorKind.FAILED)
