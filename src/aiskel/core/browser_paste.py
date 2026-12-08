"""Module: @role: 最前面化されたデフォルトブラウザのプロンプト入力欄を検出し、フォーカスしてクリップボード内容を貼り付けるOS別ディスパッチャを提供する。"""
import inspect
import json
import os
import platform
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Sequence, Tuple, Union

from .aistudio_extension.network import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    TOKEN_FILENAME,
    format_host_for_url,
    get_default_extension_dir,
)
from .aistudio_handoff.bridge_session import load_bridge_session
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
    "try_paste_via_bridge",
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


def _resolve_bridge_connection(
    host: Optional[str] = None,
    port: Optional[int] = None,
    token: Optional[str] = None,
    project_root: Optional[Path] = None,
) -> Tuple[str, str]:
    """ブリッジのベースURLと認証トークンを解決する。"""
    # 複数プロジェクト・非デフォルトポート稼働時の誤送信を防ぐためセッション情報を優先する
    if host is None and port is None and project_root is not None:
        session = load_bridge_session(project_root)
        if session and session.get("url"):
            resolved_token = (token if token is not None else session.get("token", "")).strip()
            return session["url"].rstrip("/"), resolved_token

    resolved_host = (host or os.environ.get("AISKEL_BRIDGE_HOST") or DEFAULT_BRIDGE_HOST).strip() or DEFAULT_BRIDGE_HOST
    if port is not None and not isinstance(port, bool) and 1 <= port <= 65535:
        resolved_port = port
    else:
        raw_port = (os.environ.get("AISKEL_BRIDGE_PORT") or "").strip()
        try:
            parsed_port = int(raw_port) if raw_port else DEFAULT_BRIDGE_PORT
            resolved_port = parsed_port if 1 <= parsed_port <= 65535 else DEFAULT_BRIDGE_PORT
        except ValueError:
            resolved_port = DEFAULT_BRIDGE_PORT

    resolved_token = (token if token is not None else (os.environ.get("AISKEL_BRIDGE_TOKEN") or "")).strip()
    if not resolved_token:
        token_path = get_default_extension_dir(port=resolved_port) / TOKEN_FILENAME
        if token_path.is_file():
            try:
                resolved_token = token_path.read_text(encoding="utf-8").strip()
            except OSError:
                resolved_token = ""
    base_url = f"http://{format_host_for_url(resolved_host)}:{resolved_port}"
    return base_url, resolved_token

def try_paste_via_bridge(
    text: str,
    *,
    host: Optional[str] = None,
    port: Optional[int] = None,
    token: Optional[str] = None,
    project_root: Optional[Path] = None,
    source: str = "cli",
    timeout_sec: float = 1.5,
    interactive_only: bool = False,
) -> Tuple[bool, str]:
    """稼働中ブリッジの紐づけ済みタブへ拡張機能経由で貼り付けを委譲する。"""
    if interactive_only and (not (sys.stdout is not None and sys.stdout.isatty()) or bool(os.environ.get("CI"))):
        return False, "非対話環境またはCI環境のためスキップしました"
    if not text:
        return False, "貼り付けテキストが空です"

    base_url, resolved_token = _resolve_bridge_connection(
        host=host,
        port=port,
        token=token,
        project_root=project_root,
    )
    url = f"{base_url}/api/paste"
    payload = json.dumps({"text": text, "auto_run": False, "source": source}, ensure_ascii=False).encode("utf-8")
    headers = {"Content-Type": "application/json; charset=utf-8"}
    if resolved_token:
        headers["X-Aiskel-Token"] = resolved_token

    req = urllib.request.Request(url, data=payload, headers=headers, method="POST")
    # ローカルブリッジ通信が環境変数プロキシに吸われるのを防ぐ
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(req, timeout=timeout_sec) as resp:
            if getattr(resp, "status", 200) != 200:
                return False, f"ブリッジ応答エラー ({getattr(resp, 'status', 'unknown')})"
            raw_body = resp.read().decode("utf-8", errors="replace")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        return False, f"ブリッジ未起動または通信失敗: {e}"

    try:
        data = json.loads(raw_body)
    except ValueError:
        return False, "ブリッジ応答のJSON解析に失敗しました"

    if isinstance(data, dict) and data.get("ok") is True and data.get("bound") is True and data.get("queued") is True:
        return True, ""
    reason = str(data.get("message") or data.get("reason") or "タブ未紐づけ") if isinstance(data, dict) else "タブ未紐づけ"
    return False, reason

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
