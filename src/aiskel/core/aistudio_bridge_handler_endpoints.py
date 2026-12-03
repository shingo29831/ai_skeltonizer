"""Module: @role: ローカルブリッジHTTPサーバーのGETおよびPOST各APIエンドポイント処理を担当する。"""
import sys
from http import HTTPStatus
from typing import Any, Dict
from urllib.parse import parse_qs, urlsplit

from .aistudio_bridge_handler_routes import (
    BRIDGE_LANDING_HTML,
    JSON_POST_ROUTES,
    build_landing_info_payload,
    get_bridge_execution_status,
    get_bridge_recovery_status,
)
from .aistudio_bridge_state import sanitize_console_text
from .aistudio_bridge_types import (
    extract_allow_reorganize_option,
    parse_optional_bool_query_param,
    parse_optional_organize_options_query_params,
    resolve_bridge_allow_reorganize,
)

def _handle_get_root(handler: Any) -> None:
    accept = (handler.headers.get("Accept") or "").lower()
    if "text/html" in accept:
        handler.send_bytes(int(HTTPStatus.OK), BRIDGE_LANDING_HTML, "text/html; charset=utf-8", include_cors=False)
    else:
        handler.send_json(int(HTTPStatus.OK), build_landing_info_payload())

def _handle_get_status(handler: Any, bridge: Any) -> None:
    exec_status = get_bridge_execution_status(bridge)
    recovery_status = get_bridge_recovery_status(bridge)
    handler.send_json(
        int(HTTPStatus.OK),
        {
            **exec_status,
            "ok": True,
            "command_running": bool(exec_status.get("running")),
            "running_command": exec_status,
            "recovery_stopped": bool(recovery_status.get("stopped")),
            "recovery": recovery_status,
        },
    )

def _handle_get_recovery(handler: Any, bridge: Any, raw_query: str) -> None:
    query = parse_qs(raw_query)
    query_fn = getattr(bridge, "handle_recovery_status_query", None)
    if callable(query_fn):
        status_code, body = query_fn(query)
        handler.send_json(status_code, body)
        return
    recovery_status = get_bridge_recovery_status(bridge)
    handler.send_json(int(HTTPStatus.OK), {"ok": True, **recovery_status})

def _handle_get_prompt(handler: Any, bridge: Any, raw_query: str) -> None:
    query = parse_qs(raw_query)
    pattern = (query.get("pattern") or ["default"])[0]
    raw_mode = (query.get("mode") or [None])[0]
    raw_allow = (query.get("allow_reorganize") or [None])[0]
    allow_reorganize, allow_err = parse_optional_bool_query_param(raw_allow, name="allow_reorganize")
    if allow_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": allow_err})
        return
    effective_reorg_default = (
        allow_reorganize
        if allow_reorganize is not None
        else resolve_bridge_allow_reorganize(bridge)
    )
    organize_options, org_err = parse_optional_organize_options_query_params(
        query,
        default_allow_reorganize=effective_reorg_default,
    )
    if org_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": org_err})
        return
    try:
        prompt_kwargs: Dict[str, object] = {}
        if organize_options is not None:
            prompt_kwargs["organize_options"] = organize_options
        if allow_reorganize is not None:
            prompt_kwargs["allow_reorganize"] = allow_reorganize
        if raw_mode is not None:
            prompt_kwargs["mode"] = raw_mode
        if prompt_kwargs:
            status_code, body = bridge.get_prompt_payload(pattern, **prompt_kwargs)
        else:
            status_code, body = bridge.get_prompt_payload(pattern)
        handler.send_json(status_code, body)
    except Exception as e:
        print(f"✖ プロンプト取得中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})

def _handle_get_health(handler: Any, bridge: Any) -> None:
    binding_info = bridge.get_binding_info()
    embedded_status = binding_info.get("running_command") if isinstance(binding_info, dict) else None
    exec_status = embedded_status if isinstance(embedded_status, dict) else get_bridge_execution_status(bridge)
    embedded_recovery = binding_info.get("recovery") if isinstance(binding_info, dict) else None
    recovery_status = embedded_recovery if isinstance(embedded_recovery, dict) else get_bridge_recovery_status(bridge)
    handler.send_json(
        int(HTTPStatus.OK),
        {
            "ok": True,
            "project_root": str(bridge.project_root),
            "command_cwd": str(getattr(bridge, "command_cwd", bridge.project_root)),
            "project_name": bridge.project_root.name,
            "command_running": bool(exec_status.get("running")),
            "running_command": exec_status,
            "recovery_stopped": bool(recovery_status.get("stopped")),
            "recovery": recovery_status,
            "binding": binding_info,
        },
    )

def handle_bridge_get_request(handler: Any, bridge: Any, raw_path: str) -> None:
    """GETリクエストをパスに応じて検証・ルーティングし応答する。"""
    parsed = urlsplit(raw_path)
    req_path = parsed.path
    # コンソール上のURLを直接開いた際に404誤認を防ぐため非機密の案内ページを返す
    if req_path == "/":
        _handle_get_root(handler)
        return
    if req_path == "/favicon.ico":
        handler.send_no_content()
        return
    if req_path == "/api/binding":
        if not handler.verify_access():
            return
        handler.send_json(int(HTTPStatus.OK), bridge.get_binding_info())
        return
    if req_path == "/api/status":
        if not handler.verify_access():
            return
        _handle_get_status(handler, bridge)
        return
    if req_path == "/api/recovery":
        if not handler.verify_access():
            return
        _handle_get_recovery(handler, bridge, parsed.query)
        return
    if req_path == "/api/reorganize":
        if not handler.verify_access():
            return
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": True,
                "allow_reorganize": resolve_bridge_allow_reorganize(bridge),
            },
        )
        return
    if req_path == "/api/prompt":
        if not handler.verify_access():
            return
        _handle_get_prompt(handler, bridge, parsed.query)
        return
    if req_path != "/api/health":
        handler.send_json(int(HTTPStatus.NOT_FOUND), {"ok": False, "message": "Not Found"})
        return
    if not handler.verify_access():
        return
    _handle_get_health(handler, bridge)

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
    try:
        if only_if_unbound:
            newly_bound, info = bridge.bind_tab_if_unbound(**bind_kwargs)
        else:
            info = bridge.bind_tab(**bind_kwargs)
    except TypeError:
        # 旧シグネチャのテストダブル等でallow_reorganize引数未対応時の後方互換フォールバック
        bind_kwargs.pop("allow_reorganize", None)
        try:
            if only_if_unbound:
                newly_bound, info = bridge.bind_tab_if_unbound(**bind_kwargs)
            else:
                info = bridge.bind_tab(**bind_kwargs)
        except ValueError as e:
            handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
            return
        if opt_reorg.provided and newly_bound and hasattr(bridge, "set_allow_reorganize"):
            info = bridge.set_allow_reorganize(opt_reorg.allow_reorganize)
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
