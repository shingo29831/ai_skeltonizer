"""Module: @role: ローカルブリッジHTTPサーバーのPOST系APIエンドポイント処理とルーティングを担当する。"""
import sys
from http import HTTPStatus
from typing import Any, Dict
from urllib.parse import urlsplit

from ..config import save_project_config_json
from ..mode_config import list_app_modes
from .aistudio_bridge_handler_routes import (
    JSON_POST_ROUTES,
    handle_post_interrupted_task_discard,
    handle_post_interrupted_task_resume,
)
from .aistudio_bridge_approvals import (
    handle_command_approval_action,
    handle_command_approval_status,
    handle_command_session_allow_clear,
)
from .aistudio_bridge_handoff_flow import resume_discovery_task_handoff
from .aistudio_bridge_paste import (
    handle_post_paste_claim,
    handle_post_paste_enqueue,
)
from .aistudio_bridge_payloads import extract_allow_all_commands_option
from .aistudio_bridge_state import sanitize_console_text
from .aistudio_bridge_types import (
    extract_allow_reorganize_option,
    extract_app_mode_option,
    extract_organize_options_payload,
    resolve_bridge_allow_reorganize,
)

def _handle_post_bind(handler: Any, bridge: Any) -> None:
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False)
    if payload is None:
        return
    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str):
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id を文字列で指定してください"})
        return
    raw_handoff_id = payload.get("handoff_id")
    handoff_id = raw_handoff_id.strip() if isinstance(raw_handoff_id, str) and raw_handoff_id.strip() else None
    raw_only_if_unbound = payload.get("only_if_unbound", False)
    if not isinstance(raw_only_if_unbound, bool):
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "only_if_unbound を真偽値で指定してください"},
        )
        return
    opt_reorg, reorg_err = extract_allow_reorganize_option(payload, required=False)
    if reorg_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": reorg_err})
        return
    default_reorg_for_bind = (
        opt_reorg.allow_reorganize if opt_reorg.provided else resolve_bridge_allow_reorganize(bridge)
    )
    opt_organize, org_err = extract_organize_options_payload(
        payload,
        default_allow_reorganize=default_reorg_for_bind,
    )
    if org_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err})
        return
    opt_mode, mode_err = extract_app_mode_option(payload, required=False)
    if mode_err is not None:
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": mode_err, "supported_modes": list(list_app_modes())},
        )
        return
    # 複合ペイロードの /api/bind では汎用 enabled キーからの誤有効化を防ぐため明示キーのみ許可
    opt_allow_all, allow_all_err = extract_allow_all_commands_option(
        payload,
        required=False,
        keys=("allow_all_commands",),
    )
    if allow_all_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": allow_all_err})
        return
    only_if_unbound = raw_only_if_unbound
    newly_bound = True
    bind_kwargs: Dict[str, object] = {
        "tab_id": raw_tab_id,
        "tab_title": str(payload.get("tab_title") or ""),
        "tab_url": str(payload.get("tab_url") or ""),
    }
    if handoff_id is not None:
        bind_kwargs["handoff_id"] = handoff_id
    if opt_reorg.provided:
        bind_kwargs["allow_reorganize"] = opt_reorg.allow_reorganize
    if opt_mode is not None:
        bind_kwargs["current_mode"] = opt_mode
    if opt_organize is not None:
        bind_kwargs["organize_options"] = opt_organize
    if opt_allow_all is not None:
        bind_kwargs["allow_all_commands"] = opt_allow_all
    try:
        if only_if_unbound:
            newly_bound, info = bridge.bind_tab_if_unbound(**bind_kwargs)
        else:
            info = bridge.bind_tab(**bind_kwargs)
    except TypeError:
        # 旧シグネチャ未対応時は新しい引数から順に外して再試行する
        applied_allow_all_via_setter = False
        applied_org_via_setter = False
        applied_mode_via_setter = False
        applied_reorg_via_setter = False
        fallback_kwargs = dict(bind_kwargs)
        try:
            if "allow_all_commands" in fallback_kwargs:
                fallback_kwargs.pop("allow_all_commands", None)
                applied_allow_all_via_setter = True
                if only_if_unbound:
                    newly_bound, info = bridge.bind_tab_if_unbound(**fallback_kwargs)
                else:
                    info = bridge.bind_tab(**fallback_kwargs)
            else:
                raise TypeError("retry without organize_options")
        except TypeError:
            if "organize_options" in fallback_kwargs:
                fallback_kwargs.pop("organize_options", None)
                applied_org_via_setter = True
            try:
                if only_if_unbound:
                    newly_bound, info = bridge.bind_tab_if_unbound(**fallback_kwargs)
                else:
                    info = bridge.bind_tab(**fallback_kwargs)
            except TypeError:
                if "current_mode" in fallback_kwargs:
                    fallback_kwargs.pop("current_mode", None)
                    applied_mode_via_setter = True
                try:
                    if only_if_unbound:
                        newly_bound, info = bridge.bind_tab_if_unbound(**fallback_kwargs)
                    else:
                        info = bridge.bind_tab(**fallback_kwargs)
                except TypeError:
                    fallback_kwargs.pop("allow_reorganize", None)
                    applied_reorg_via_setter = True
                    try:
                        if only_if_unbound:
                            newly_bound, info = bridge.bind_tab_if_unbound(**fallback_kwargs)
                        else:
                            info = bridge.bind_tab(**fallback_kwargs)
                    except ValueError as e:
                        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
                        return
                except ValueError as e:
                    handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
                    return
            except ValueError as e:
                handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
                return
        except ValueError as e:
            handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
            return
        if applied_reorg_via_setter and opt_reorg.provided and newly_bound and hasattr(bridge, "set_allow_reorganize"):
            info = bridge.set_allow_reorganize(opt_reorg.allow_reorganize)
        if applied_org_via_setter and opt_organize is not None and newly_bound and hasattr(bridge, "set_organize_options"):
            info = bridge.set_organize_options(opt_organize)
        if applied_mode_via_setter and opt_mode is not None and newly_bound and hasattr(bridge, "set_current_mode"):
            info = bridge.set_current_mode(opt_mode)
        if applied_allow_all_via_setter and opt_allow_all is not None and newly_bound:
            bridge_setter = getattr(bridge, "set_allow_all_commands", None)
            if callable(bridge_setter):
                info = bridge_setter(opt_allow_all)
            else:
                bm_setter = getattr(getattr(bridge, "_binding_manager", None), "set_allow_all_commands", None)
                if callable(bm_setter):
                    info = bm_setter(opt_allow_all)
                    get_info_fn = getattr(bridge, "get_binding_info", None)
                    if callable(get_info_fn):
                        info = get_info_fn()
    except ValueError as e:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
        return
    if newly_bound:
        label = sanitize_console_text(str(info.get("tab_title") or info.get("tab_url") or info.get("tab_id")))
        print(f"\n🔗 ブラウザタブをVSCodeプロジェクトと紐づけました: {label}", flush=True)
    handler.send_json(int(HTTPStatus.OK), info)

def _handle_post_unbind(handler: Any, bridge: Any) -> None:
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=True)
    if payload is None:
        return
    if "tab_id" in payload:
        raw_tab_id = payload.get("tab_id")
        if not isinstance(raw_tab_id, str):
            handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "tab_id を文字列で指定してください"})
            return
        try:
            changed, info = bridge.unbind_tab(tab_id=raw_tab_id)
        except ValueError as e:
            handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
            return
    else:
        changed, info = bridge.unbind_tab(tab_id=None)
    if changed:
        print("\n🔓 ブラウザタブの紐づけを解除しました。", flush=True)
    handler.send_json(int(HTTPStatus.OK), info)

def _handle_post_allow_all_commands(handler: Any, bridge: Any) -> None:
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False)
    if payload is None:
        return
    allow_all, err = extract_allow_all_commands_option(payload, required=True)
    if err is not None or allow_all is None:
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": err or "allow_all_commands を真偽値で指定してください"},
        )
        return
    bridge_setter = getattr(bridge, "set_allow_all_commands", None)
    used_bm_setter = False
    if callable(bridge_setter):
        setter = bridge_setter
    else:
        binding_manager = getattr(bridge, "_binding_manager", None)
        setter = getattr(binding_manager, "set_allow_all_commands", None)
        used_bm_setter = callable(setter)
    if not callable(setter):
        handler.send_json(
            int(HTTPStatus.NOT_IMPLEMENTED),
            {"ok": False, "message": "任意コマンド全実行モードの更新に対応していません"},
        )
        return
    try:
        info = setter(allow_all)
        if used_bm_setter:
            get_info_fn = getattr(bridge, "get_binding_info", None)
            if callable(get_info_fn):
                info = get_info_fn()
        state_label = "ON" if allow_all else "OFF"
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": True,
                "allow_all_commands": allow_all,
                "message": f"任意コマンド全実行モードを {state_label} に更新しました",
                "binding": info,
            },
        )
    except ValueError as e:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
    except Exception as e:
        print(f"✖ 任意コマンド全実行モードの更新中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})

def _handle_post_config(handler: Any, bridge: Any) -> None:
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False)
    if payload is None:
        return
    raw_replace = payload.get("replace", False)
    if not isinstance(raw_replace, bool):
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "replace は真偽値で指定してください"},
        )
        return
    if "config" in payload:
        updates = payload.get("config")
        if not isinstance(updates, dict):
            handler.send_json(
                int(HTTPStatus.BAD_REQUEST),
                {"ok": False, "message": "config はJSONオブジェクトで指定してください"},
            )
            return
    else:
        updates = {k: v for k, v in payload.items() if k != "replace"}
    output_dir = getattr(bridge, "output_dir", None)
    try:
        result = save_project_config_json(
            bridge.project_root,
            updates,
            replace=raw_replace,
            output_dir=output_dir,
        )
        handler.send_json(
            int(HTTPStatus.OK),
            {"ok": True, "message": "設定を保存しました", **result},
        )
    except ValueError as e:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
    except Exception as e:
        print(f"✖ config.json 更新中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})

def handle_bridge_post_request(
    handler: Any,
    bridge: Any,
    raw_path: str,
    max_handoff_payload_bytes: int,
) -> None:
    """POSTリクエストをパスに応じて検証・ルーティングし応答する。"""
    req_path = urlsplit(raw_path).path
    if req_path == "/api/bind":
        _handle_post_bind(handler, bridge)
        return
    if req_path == "/api/unbind":
        _handle_post_unbind(handler, bridge)
        return
    if req_path == "/api/allow_all_commands":
        _handle_post_allow_all_commands(handler, bridge)
        return
    if req_path in ("/api/config", "/config"):
        _handle_post_config(handler, bridge)
        return
    if req_path == "/api/paste":
        handle_post_paste_enqueue(handler, bridge, max_handoff_payload_bytes)
        return
    if req_path == "/api/paste/claim":
        handle_post_paste_claim(handler, bridge)
        return
    if req_path == "/api/tasks/interrupted/resume":
        handle_post_interrupted_task_resume(handler, bridge)
        return
    if req_path == "/api/tasks/interrupted/discard":
        handle_post_interrupted_task_discard(handler, bridge)
        return
    if req_path == "/api/command/approve":
        if not handler.verify_access():
            return
        payload = handler.read_json_body(allow_empty=False)
        if payload is None:
            return
        try:
            status_code, body = handle_command_approval_action(bridge, payload)
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ コマンド承認処理中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return
    if req_path == "/api/command/pending":
        if not handler.verify_access():
            return
        payload = handler.read_json_body(allow_empty=True)
        if payload is None:
            return
        try:
            status_code, body = handle_command_approval_status(bridge, payload)
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ 承認待ちコマンド取得中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return
    if req_path == "/api/command/session_allow/clear":
        if not handler.verify_access():
            return
        payload = handler.read_json_body(allow_empty=True)
        if payload is None:
            return
        try:
            status_code, body = handle_command_session_allow_clear(bridge, payload)
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ セッション許可リストクリア中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return
    if req_path == "/api/tasks/resume":
        if not handler.verify_access():
            return
        payload = handler.read_json_body(allow_empty=True)
        if payload is None:
            return
        try:
            dispatch_fn = getattr(bridge, "_dispatch_tasks_resume_payload", None)
            if callable(dispatch_fn):
                status_code, body = dispatch_fn(payload)
            else:
                status_code, body = resume_discovery_task_handoff(bridge, payload)
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ タスク継続再開中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return

    route = JSON_POST_ROUTES.get(req_path)
    if route is not None:
        allow_empty, use_handoff_limit, method_name, error_prefix = route
        if not handler.verify_access():
            return
        payload = handler.read_json_body(
            allow_empty=allow_empty,
            max_bytes=max_handoff_payload_bytes if use_handoff_limit else None,
        )
        if payload is None:
            return
        try:
            status_code, body = getattr(bridge, method_name)(payload)
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ {error_prefix}: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return

    if req_path != "/api/execute":
        handler.send_json(int(HTTPStatus.NOT_FOUND), {"ok": False, "message": "Not Found"})
        return
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False)
    if payload is None:
        return
    try:
        status_code, result = bridge._dispatch_execute_payload(payload)
        handler.send_json(status_code, result.to_dict())
    except Exception as e:
        print(f"✖ ブリッジ実行中に予期しないエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
