"""Module: @role: ブリッジ経由のパッチ引き継ぎ登録・取得・完了通知・自動適用および自動新タブ上限設定の公開ファサードを提供する。"""
from datetime import datetime
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from ..config import DEFAULT_PATCH_HANDOFF_MAX_TABS, load_patch_handoff_max_tabs_from_meta
from .aistudio_bridge_handoff_apply import (
    resolve_config_infer_target as _resolve_config_infer_target,
    resolve_organize_allow_rename as _resolve_organize_allow_rename,
    run_terminal_auto_apply,
)
from .aistudio_bridge_handoff_create import (
    DEFAULT_NEW_CHAT_URL,
    handle_handoff_create,
)
from .aistudio_bridge_handoff_interrupted import (
    discard_interrupted_task,
    get_interrupted_task_status,
    resume_interrupted_task,
)
from .aistudio_bridge_handoff_policy import (
    DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB,
    resolve_handoff_open_new_tab,
)
from .aistudio_bridge_types import (
    MAX_PATCH_HANDOFF_MAX_TABS,
    extract_allow_reorganize_option,
    extract_organize_options_payload,
    resolve_bridge_allow_reorganize,
)
from .aistudio_handoff.types import HandoffSite, infer_handoff_site_from_url

__all__ = [
    "DEFAULT_NEW_CHAT_URL",
    "DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB",
    "get_patch_handoff_max_tabs",
    "set_patch_handoff_max_tabs",
    "get_patch_handoff_open_new_tab",
    "set_patch_handoff_open_new_tab",
    "handle_handoff_max_tabs",
    "handle_handoff_open_new_tab",
    "handle_reorganize_option",
    "run_terminal_auto_apply",
    "handle_handoff_create",
    "handle_handoff_claim",
    "handle_handoff_ack",
    "get_interrupted_task_status",
    "resume_interrupted_task",
    "discard_interrupted_task",
    "_resolve_organize_allow_rename",
    "_resolve_config_infer_target",
]

def get_patch_handoff_max_tabs(bridge: Any) -> int:
    """非自動生成タブにおけるパッチ検知時の新規タブ自動作成上限回数を返す。"""
    if bridge._explicit_patch_handoff_max_tabs is not None:
        return bridge._explicit_patch_handoff_max_tabs
    configured = load_patch_handoff_max_tabs_from_meta(bridge.project_root, bridge.output_dir)
    if configured is not None:
        return max(0, min(MAX_PATCH_HANDOFF_MAX_TABS, configured))
    return DEFAULT_PATCH_HANDOFF_MAX_TABS

def set_patch_handoff_max_tabs(bridge: Any, max_tabs: int) -> Dict[str, object]:
    """パッチ検知時の新規タブ自動作成上限回数を動的に更新し、最新の紐づけ情報を返す。"""
    normalized = max(0, min(MAX_PATCH_HANDOFF_MAX_TABS, int(max_tabs)))
    with bridge._exec_lock:
        old_limit = bridge.get_patch_handoff_max_tabs()
        bridge._explicit_patch_handoff_max_tabs = normalized
        bridge._handoff_manager.adjust_auto_tab_limits(old_limit, normalized)
        info = bridge.get_binding_info()
        if isinstance(info, dict):
            info = dict(info)
            info.setdefault("patch_handoff_open_new_tab", get_patch_handoff_open_new_tab(bridge))
        return info

def get_patch_handoff_open_new_tab(bridge: Any) -> bool:
    """パッチ検証時に新規タブを開くか（OFF時は同一タブの新規チャットを使用）を返す。"""
    explicit = getattr(bridge, "_explicit_patch_handoff_open_new_tab", None)
    if isinstance(explicit, bool):
        return explicit
    return DEFAULT_PATCH_HANDOFF_OPEN_NEW_TAB

def set_patch_handoff_open_new_tab(bridge: Any, open_new_tab: bool) -> Dict[str, object]:
    """パッチ検証時の新タブ開閉設定を動的に更新し、最新の紐づけ情報を返す。"""
    normalized = bool(open_new_tab)
    with bridge._exec_lock:
        bridge._explicit_patch_handoff_open_new_tab = normalized
        info = bridge.get_binding_info()
        if isinstance(info, dict):
            info = dict(info)
            info["patch_handoff_open_new_tab"] = normalized
        return info

def handle_handoff_open_new_tab(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """ブラウザUI等からの検証時新タブ開閉設定の変更リクエストを検証・反映する。"""
    has_flag = any(
        k in payload and payload.get(k) is not None
        for k in ("patch_handoff_open_new_tab", "open_new_tab", "verify_open_new_tab")
    )
    if not has_flag:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "patch_handoff_open_new_tab を真偽値で指定してください",
        }
    open_new_tab, flag_err = resolve_handoff_open_new_tab(bridge, payload)
    if flag_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": flag_err}
    _, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}

    info = set_patch_handoff_open_new_tab(bridge, open_new_tab)
    timestamp = datetime.now().strftime("%H:%M:%S")
    label = "ON（新タブを開く）" if open_new_tab else "OFF（同一タブで新規チャット）"
    print(f"\n[{timestamp}] ⚙ 検証時の新タブ設定を変更しました: {label}", flush=True)
    return int(HTTPStatus.OK), info

def handle_handoff_max_tabs(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """ブラウザUI等からの検証回数上限（および任意の新タブ開閉設定）の変更リクエストを検証・反映する。"""
    has_max_tabs = ("patch_handoff_max_tabs" in payload and payload.get("patch_handoff_max_tabs") is not None) or (
        "max_tabs" in payload and payload.get("max_tabs") is not None
    )
    has_open_flag = any(
        k in payload and payload.get(k) is not None
        for k in ("patch_handoff_open_new_tab", "open_new_tab", "verify_open_new_tab")
    )
    if not has_max_tabs and has_open_flag:
        return handle_handoff_open_new_tab(bridge, payload)

    raw_val = payload.get("patch_handoff_max_tabs")
    if raw_val is None and "max_tabs" in payload:
        raw_val = payload.get("max_tabs")
    if isinstance(raw_val, bool) or not isinstance(raw_val, int):
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": "patch_handoff_max_tabs を整数で指定してください",
        }
    if raw_val < 0 or raw_val > MAX_PATCH_HANDOFF_MAX_TABS:
        return int(HTTPStatus.BAD_REQUEST), {
            "ok": False,
            "message": f"patch_handoff_max_tabs は 0〜{MAX_PATCH_HANDOFF_MAX_TABS} の範囲で指定してください",
        }
    open_new_tab: Optional[bool] = None
    if has_open_flag:
        resolved_open, flag_err = resolve_handoff_open_new_tab(bridge, payload)
        if flag_err is not None:
            return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": flag_err}
        open_new_tab = resolved_open
    _, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}

    info = bridge.set_patch_handoff_max_tabs(raw_val)
    if open_new_tab is not None:
        info = set_patch_handoff_open_new_tab(bridge, open_new_tab)
    timestamp = datetime.now().strftime("%H:%M:%S")
    print(f"\n[{timestamp}] ⚙ 検証回数を変更しました: {raw_val} 回", flush=True)
    return int(HTTPStatus.OK), info

def handle_reorganize_option(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """ブラウザUI等からの階層構造・ファイル名変更・自動整理オプション設定の変更リクエストを検証・反映する。"""
    reorg_opt, reorg_err = extract_allow_reorganize_option(payload, required=False)
    if reorg_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": reorg_err}

    default_reorg = reorg_opt.allow_reorganize if reorg_opt.provided else resolve_bridge_allow_reorganize(bridge)
    org_opts, org_err = extract_organize_options_payload(
        payload,
        default_allow_reorganize=default_reorg,
    )
    if org_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err}
    if not reorg_opt.provided and org_opts is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "allow_reorganize を真偽値で指定してください"}

    _, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err}

    if org_opts is not None:
        setter = getattr(bridge, "set_organize_options", None)
        if callable(setter):
            info = setter(org_opts)
        else:
            info = bridge.set_allow_reorganize(org_opts.allows_reorganize)
        timestamp = datetime.now().strftime("%H:%M:%S")
        print(
            f"\n[{timestamp}] ⚙ 自動整理オプションを変更しました: "
            f"分割={org_opts.allow_split} / リネーム={org_opts.allow_rename} / 階層移動={org_opts.allow_move}",
            flush=True,
        )
        return int(HTTPStatus.OK), info

    info = bridge.set_allow_reorganize(reorg_opt.allow_reorganize)
    timestamp = datetime.now().strftime("%H:%M:%S")
    label = "許可" if reorg_opt.allow_reorganize else "禁止"
    print(f"\n[{timestamp}] ⚙ 階層構造・ファイル名変更許可を変更しました: {label}", flush=True)
    return int(HTTPStatus.OK), info

def handle_handoff_claim(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """新規タブからの引き継ぎ取得要求を処理し、必要時は新規タブ紐づけも同時に確定する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=bridge._binding_manager.require_binding)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    raw_handoff_id = payload.get("handoff_id")
    if raw_handoff_id is not None and not isinstance(raw_handoff_id, str):
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "handoff_id を文字列で指定してください"}
    handoff_id = raw_handoff_id.strip() if isinstance(raw_handoff_id, str) else ""

    item = bridge._handoff_manager.claim(handoff_id=handoff_id, tab_id=req_tab_id)
    if item is None:
        return int(HTTPStatus.OK), {"ok": True, "found": False}

    binding_info: Optional[Dict[str, object]] = None
    if req_tab_id:
        current_info = bridge.get_binding_info()
        if not current_info.get("bound") or current_info.get("tab_id") != req_tab_id:
            try:
                raw_tab_url = payload.get("tab_url")
                clean_payload_url = raw_tab_url.strip() if isinstance(raw_tab_url, str) else ""
                target_url = clean_payload_url or item.new_chat_url
                raw_tab_title = payload.get("tab_title")
                clean_payload_title = raw_tab_title.strip() if isinstance(raw_tab_title, str) else ""
                effective_site = infer_handoff_site_from_url(target_url) or getattr(item, "source_site", None)
                default_title = "Gemini" if effective_site == HandoffSite.GEMINI.value else "Google AI Studio"
                binding_info = bridge.bind_tab(
                    tab_id=req_tab_id,
                    tab_title=clean_payload_title or default_title,
                    tab_url=target_url,
                    handoff_id=item.handoff_id,
                )
                print(f"\n🔗 新規タブをVSCodeプロジェクトと自動紐づけしました: {req_tab_id}", flush=True)
            except ValueError as e:
                return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)}
        else:
            binding_info = current_info

    return int(HTTPStatus.OK), {
        "ok": True,
        "found": True,
        "handoff": item.to_dict(),
        "binding": binding_info,
    }

def handle_handoff_ack(bridge: Any, payload: Dict[str, object]) -> Tuple[int, Dict[str, object]]:
    """新規タブへの貼り付け完了通知を受理し、引き継ぎレコードを解放する。"""
    req_tab_id, tab_err = bridge._validate_optional_tab_id(payload, required=False)
    if tab_err is not None or req_tab_id is None:
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": tab_err or "tab_id が不正です"}

    raw_handoff_id = payload.get("handoff_id")
    if raw_handoff_id is not None and not isinstance(raw_handoff_id, str):
        return int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "handoff_id を文字列で指定してください"}
    handoff_id = raw_handoff_id.strip() if isinstance(raw_handoff_id, str) else ""
    acked = bridge._handoff_manager.ack(handoff_id=handoff_id, tab_id=req_tab_id)
    return int(HTTPStatus.OK), {"ok": True, "acked": acked}
