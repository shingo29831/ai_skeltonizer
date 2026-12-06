"""Module: @role: 全タスク完了検知時の自動バージョン更新・コミット＆プッシュ実行、残タスク判定、および応答ステータス反映を担当する。"""
import contextlib
import sys
from datetime import datetime
from pathlib import Path
from typing import Any, Callable, Dict, Iterator, List, Optional, Sequence, Tuple

from ..prompt_constraints import OrganizeOptions
from ..version_config import load_auto_version_config_from_meta
from .aistudio_bridge_types import BridgeCommandKind
from .version_manager import VersionBumpResult, bump_and_push_version

MAX_AUTO_VERSION_ERROR_CHARS: int = 240
_SPLIT_SELECTION_KEYS: Tuple[str, ...] = ("split", "file_split", "auto_split")
_ORGANIZE_SELECTION_KEYS: Tuple[str, ...] = ("organize", "dir_organize", "auto_organize")

__all__ = [
    "MAX_AUTO_VERSION_ERROR_CHARS",
    "attach_auto_version_to_response",
    "has_remaining_auto_organize_targets",
    "has_remaining_auto_split_targets",
    "is_auto_version_enabled",
    "run_auto_version_on_completion",
    "should_trigger_terminal_apply_auto_version",
]

def _truncate_error(text: object, max_chars: int = MAX_AUTO_VERSION_ERROR_CHARS) -> str:
    cleaned = " ".join(str(text or "").split())
    if len(cleaned) <= max_chars:
        return cleaned
    return cleaned[: max(1, max_chars - 1)].rstrip() + "…"

def is_auto_version_enabled(project_root: Path, output_dir: Optional[Path] = None) -> bool:
    """対象プロジェクトで自動バージョン管理が有効化されているか安全に判定する。"""
    try:
        return bool(load_auto_version_config_from_meta(project_root, output_dir).enabled)
    except Exception:
        return False

@contextlib.contextmanager
def _auto_version_command_scope(bridge: Optional[Any], tab_id: str) -> Iterator[None]:
    if bridge is None:
        yield
        return
    begin_fn = getattr(bridge, "begin_command", None)
    end_fn = getattr(bridge, "end_command", None)
    if not callable(begin_fn) or not callable(end_fn):
        bm = getattr(bridge, "_binding_manager", None)
        begin_fn = getattr(bm, "begin_command", None)
        end_fn = getattr(bm, "end_command", None)
    execution_id: Optional[str] = None
    if callable(begin_fn) and callable(end_fn):
        try:
            execution_id = begin_fn(
                kind=BridgeCommandKind.RUN_COMMAND.value,
                command="auto-version bump & push",
                tab_id=tab_id,
            )
        except Exception:
            execution_id = None
    try:
        yield
    finally:
        if execution_id is not None and callable(end_fn):
            try:
                end_fn(execution_id)
            except Exception:
                pass

def _record_result_on_bridge(bridge: Optional[Any], info: Dict[str, object]) -> None:
    if bridge is None:
        return
    for target in (bridge, getattr(bridge, "_binding_manager", None)):
        recorder = getattr(target, "record_auto_version_result", None)
        if callable(recorder):
            try:
                recorder(dict(info))
                return
            except Exception:
                pass
    try:
        setattr(bridge, "_last_auto_version_result", dict(info))
    except Exception:
        pass

def _format_version_transition(previous_version: Optional[int], new_version: Optional[int]) -> str:
    if previous_version is not None and new_version is not None:
        return f"v{previous_version} -> v{new_version}"
    if new_version is not None:
        return f"v{new_version}"
    return "新バージョン"

def _build_result_payload_and_log(result: VersionBumpResult) -> Dict[str, object]:
    now = datetime.now()
    timestamp = now.strftime("%H:%M:%S")
    short_hash = (result.commit_hash or "")[:10]
    hash_part = f" ({short_hash})" if short_hash else ""
    ver_label = f"v{result.new_version}" if result.new_version is not None else "新バージョン"
    ver_transition = _format_version_transition(result.previous_version, result.new_version)

    if result.ok and result.committed and result.pushed:
        status_message = f"自動バージョン {ver_label} をコミット＆プッシュしました{hash_part}"
        print(
            f"\n[{timestamp}] 🏷 自動バージョン更新完了: {ver_transition} "
            f"(commit: {short_hash or '-'}, push: 成功)",
            flush=True,
        )
    elif result.ok and result.committed:
        status_message = f"自動バージョン {ver_label} をコミットしました{hash_part}"
        print(
            f"\n[{timestamp}] 🏷 自動バージョン更新完了: {ver_transition} "
            f"(commit: {short_hash or '-'}, push: スキップ)",
            flush=True,
        )
    elif result.committed and not result.pushed:
        err_detail = _truncate_error(result.push_error or result.error or "git push に失敗しました")
        status_message = f"自動バージョン {ver_label} をコミットしましたがプッシュに失敗しました: {err_detail}"
        print(
            f"\n[{timestamp}] ⚠ 自動バージョン {ver_label} はコミット済み ({short_hash or '-'}) "
            f"ですがプッシュに失敗しました: {err_detail}",
            file=sys.stderr,
            flush=True,
        )
    else:
        err_detail = _truncate_error(result.error or "自動バージョン更新に失敗しました")
        status_message = f"自動バージョン更新に失敗しました: {err_detail}"
        print(
            f"\n[{timestamp}] ⚠ 自動バージョン更新・コミットに失敗しました: {err_detail}",
            file=sys.stderr,
            flush=True,
        )

    return {
        "triggered": True,
        "ok": bool(result.ok),
        "skipped": False,
        "previous_version": result.previous_version,
        "new_version": result.new_version,
        "file_path": result.relative_path or (str(result.file_path) if result.file_path is not None else None),
        "file_created": bool(result.file_created),
        "commit_message": result.commit_message,
        "commit_hash": result.commit_hash,
        "committed": bool(result.committed),
        "pushed": bool(result.pushed),
        "push_skipped": bool(result.push_skipped),
        "reason": result.reason,
        "error": result.error,
        "push_error": result.push_error,
        "message": status_message,
        "updated_at": now.isoformat(timespec="seconds"),
    }

def run_auto_version_on_completion(
    project_root: Path,
    *,
    output_dir: Optional[Path] = None,
    commit_summary: Optional[str] = None,
    bridge: Optional[Any] = None,
    tab_id: str = "",
    bump_runner: Optional[Callable[..., VersionBumpResult]] = None,
) -> Optional[Dict[str, object]]:
    """全タスク完了確定時に自動バージョン更新・コミット＆プッシュを安全に実行する（OFF時はNone）。"""
    runner = bump_runner or bump_and_push_version
    cfg_enabled = is_auto_version_enabled(project_root, output_dir)

    # OFF時はコマンド実行中ステータスや既存ログを一切変化させない
    scope_cm = _auto_version_command_scope(bridge, tab_id) if cfg_enabled else contextlib.nullcontext()
    try:
        with scope_cm:
            result = runner(
                project_root,
                output_dir=output_dir,
                commit_summary=commit_summary,
                push=True,
                stage_all=True,
                only_if_enabled=True,
            )
    except Exception as exc:
        err_msg = _truncate_error(str(exc).strip() or type(exc).__name__)
        result = VersionBumpResult(
            ok=False,
            previous_version=None,
            new_version=None,
            file_path=None,
            relative_path=None,
            error=err_msg,
        )

    if getattr(result, "skipped", False):
        return None

    info = _build_result_payload_and_log(result)
    _record_result_on_bridge(bridge, info)
    return info

def attach_auto_version_to_response(
    resp_body: Dict[str, object],
    auto_version_info: Optional[object],
) -> None:
    """自動バージョン実行結果をAPI応答辞書およびステータスメッセージへ反映する。"""
    if not isinstance(auto_version_info, dict) or not auto_version_info.get("triggered"):
        return
    resp_body["auto_version"] = auto_version_info
    av_msg = str(auto_version_info.get("message") or "").strip()
    if not av_msg:
        return
    base_msg = str(resp_body.get("message") or "").strip()
    if not base_msg:
        resp_body["message"] = av_msg
    elif av_msg not in base_msg:
        resp_body["message"] = f"{base_msg} / {av_msg}"

def _resolve_selected_targets_from_bridge(
    bridge: Any,
    mode_keys: Sequence[str],
) -> Optional[List[str]]:
    bm = getattr(bridge, "_binding_manager", None)
    getter = getattr(bm, "get_target_selection", None)
    if not callable(getter):
        return None
    for key in mode_keys:
        try:
            state = getter(key)
        except Exception:
            continue
        if isinstance(state, dict) and state.get("selection_provided") is True:
            raw_items = state.get("selected_files")
            if isinstance(raw_items, (list, tuple)):
                return [str(item) for item in raw_items if isinstance(item, str) and item.strip()]
            return []
    return None

def has_remaining_auto_split_targets(bridge: Any) -> bool:
    """自動分割モードで未完了の肥大化ファイルが残存しているか判定する。"""
    from .aistudio_auto_split import collect_bloat_targets_sorted_by_size

    selected_files = _resolve_selected_targets_from_bridge(bridge, _SPLIT_SELECTION_KEYS)
    try:
        remaining, _, _ = collect_bloat_targets_sorted_by_size(
            bridge.project_root,
            getattr(bridge, "output_dir", None),
            selected_files=selected_files,
        )
        return len(remaining) > 0
    except Exception as exc:
        print(
            f"⚠ 自動分割の残タスク判定に失敗したため自動バージョン更新を見送りました: {exc}",
            file=sys.stderr,
            flush=True,
        )
        return True

def has_remaining_auto_organize_targets(bridge: Any) -> bool:
    """自動階層整理モードで未完了の過密ディレクトリが残存しているか判定する。"""
    from .aistudio_auto_organize_targets import collect_organize_targets_sorted_by_count

    selected_targets = _resolve_selected_targets_from_bridge(bridge, _ORGANIZE_SELECTION_KEYS)
    try:
        remaining, _ = collect_organize_targets_sorted_by_count(
            bridge.project_root,
            getattr(bridge, "output_dir", None),
            selected_targets=selected_targets,
        )
        return len(remaining) > 0
    except Exception as exc:
        print(
            f"⚠ 自動整理の残タスク判定に失敗したため自動バージョン更新を見送りました: {exc}",
            file=sys.stderr,
            flush=True,
        )
        return True

def should_trigger_terminal_apply_auto_version(
    bridge: Any,
    *,
    tab_mode: Optional[str],
    allow_rename: Optional[bool],
    config_infer_target: Optional[str],
    organize_options: Optional[OrganizeOptions],
    has_active_discovery_queue: bool,
) -> Tuple[bool, str]:
    """終端自動適用後に全タスク完了として自動バージョンを実行すべきか判定し、(実行可否, 要約文) を返す。"""
    from .aistudio_handoff.types import HandoffKind

    if config_infer_target or tab_mode == HandoffKind.CONFIG_INFER.value:
        return False, ""
    if tab_mode == HandoffKind.DISCOVERY.value:
        return False, ""
    if has_active_discovery_queue:
        return False, ""

    is_file_split = tab_mode == HandoffKind.FILE_SPLIT.value
    is_dir_organize = (not is_file_split) and (
        (tab_mode == HandoffKind.DIR_ORGANIZE.value) or (allow_rename is not None)
    )
    if is_file_split or is_dir_organize:
        # OFF時に不要なプロジェクト全体走査を行わないよう事前確認する
        if not is_auto_version_enabled(bridge.project_root, getattr(bridge, "output_dir", None)):
            return False, ""

    if is_file_split:
        if has_remaining_auto_split_targets(bridge):
            return False, ""
        return True, "自動分割タスク完了"

    if is_dir_organize:
        if has_remaining_auto_organize_targets(bridge):
            return False, ""
        return True, "自動整理タスク完了"

    return True, "タスク完了"
