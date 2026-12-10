"""Module: @role: ローカルブリッジHTTPサーバーのGETおよびPOST各APIエンドポイント処理を担当する。"""
import sys
from http import HTTPStatus
from typing import Any, Dict
from urllib.parse import parse_qs, urlsplit

from ..config import load_project_config_json, save_project_config_json
from ..mode_config import APP_MODE_LABELS, DEFAULT_APP_MODE, is_supported_app_mode, list_app_modes, validate_app_mode
from .aistudio_bridge_handler_routes import (
    BRIDGE_LANDING_HTML,
    JSON_POST_ROUTES,
    build_landing_info_payload,
    get_bridge_auto_version_status,
    get_bridge_execution_status,
    get_bridge_mode_status,
    get_bridge_recovery_status,
)
from .aistudio_bridge_handoff_flow import (
    get_bridge_discovery_task_status,
    resume_discovery_task_handoff,
)
from .aistudio_bridge_paste import (
    handle_get_paste_status,
    handle_post_paste_claim,
    handle_post_paste_enqueue,
    resolve_bridge_paste_status,
)
from .aistudio_bridge_state import sanitize_console_text
from .aistudio_bridge_types import (
    build_auto_version_summary_fields,
    build_mode_switch_response,
    extract_allow_reorganize_option,
    extract_app_mode_option,
    extract_organize_options_payload,
    parse_optional_app_mode_query_param,
    parse_optional_bool_query_param,
    parse_optional_organize_options_query_params,
    resolve_bridge_allow_reorganize,
    resolve_bridge_mode,
    resolve_bridge_organize_options,
)
from .aistudio_bridge_handler_get import handle_bridge_get_request
from .aistudio_bridge_handler_post import handle_bridge_post_request

def _handle_get_root(handler: Any) -> None:
    accept = (handler.headers.get("Accept") or "").lower()
    if "text/html" in accept:
        handler.send_bytes(int(HTTPStatus.OK), BRIDGE_LANDING_HTML, "text/html; charset=utf-8", include_cors=False)
    else:
        handler.send_json(int(HTTPStatus.OK), build_landing_info_payload())

def _handle_get_status(handler: Any, bridge: Any) -> None:
    exec_status = get_bridge_execution_status(bridge)
    recovery_status = get_bridge_recovery_status(bridge)
    mode_status = get_bridge_mode_status(bridge)
    auto_version_status = get_bridge_auto_version_status(bridge, use_git_cache=True)
    paste_status = resolve_bridge_paste_status(bridge)
    bridge_opts = resolve_bridge_organize_options(bridge)
    discovery_tasks = get_bridge_discovery_task_status(bridge)
    status_body: Dict[str, object] = {
        **exec_status,
        "ok": True,
        "command_running": bool(exec_status.get("running")),
        "running_command": exec_status,
        "recovery_stopped": bool(recovery_status.get("stopped")),
        "recovery": recovery_status,
        "discovery_tasks": discovery_tasks,
        "has_pending_paste": bool(paste_status.get("has_pending_paste")),
        "pending_paste_count": int(paste_status.get("pending_paste_count") or 0),
        "mode": mode_status["mode"],
        "current_mode": mode_status["current_mode"],
        "mode_label": mode_status["mode_label"],
        "supported_modes": mode_status["supported_modes"],
        "modes": mode_status["modes"],
        **build_auto_version_summary_fields(auto_version_status),
    }
    if bridge_opts is not None:
        status_body["organize_options"] = bridge_opts.to_dict()
    handler.send_json(int(HTTPStatus.OK), status_body)

def _handle_get_auto_version(handler: Any, bridge: Any) -> None:
    auto_version_status = get_bridge_auto_version_status(bridge, use_git_cache=False)
    handler.send_json(
        int(HTTPStatus.OK),
        {
            "ok": True,
            **auto_version_status,
            "auto_version": auto_version_status,
        },
    )

def _handle_get_config(handler: Any, bridge: Any) -> None:
    output_dir = getattr(bridge, "output_dir", None)
    try:
        result = load_project_config_json(bridge.project_root, output_dir=output_dir)
        handler.send_json(int(HTTPStatus.OK), {"ok": True, **result})
    except ValueError as e:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
    except Exception as e:
        print(f"✖ config.json 取得中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})

def _handle_get_mode(handler: Any, bridge: Any, raw_query: str) -> None:
    query = parse_qs(raw_query)
    raw_include = (query.get("include_prompt") or [None])[0]
    include_prompt, inc_err = parse_optional_bool_query_param(raw_include, name="include_prompt")
    if inc_err is not None:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": inc_err})
        return
    mode_status = get_bridge_mode_status(bridge)
    if include_prompt is True:
        pattern = (query.get("pattern") or ["default"])[0]
        try:
            status_code, body = build_mode_switch_response(
                bridge,
                mode_status,
                include_prompt=True,
                pattern=pattern,
            )
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ モードプロンプト取得中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
        return
    handler.send_json(int(HTTPStatus.OK), mode_status)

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
    raw_mode = next(
        (
            val
            for key in ("mode", "app_mode")
            for val in (query.get(key) or ())
            if isinstance(val, str) and val.strip()
        ),
        None,
    )
    parsed_mode, mode_err = parse_optional_app_mode_query_param(raw_mode, name="mode")
    if mode_err is not None:
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": mode_err, "supported_modes": list(list_app_modes())},
        )
        return
    effective_mode = parsed_mode if parsed_mode is not None else resolve_bridge_mode(bridge)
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
    query_has_organize_options = organize_options is not None
    if organize_options is None and allow_reorganize is None:
        organize_options = resolve_bridge_organize_options(bridge)
    try:
        prompt_kwargs: Dict[str, object] = {}
        if organize_options is not None:
            prompt_kwargs["organize_options"] = organize_options
        if allow_reorganize is not None:
            prompt_kwargs["allow_reorganize"] = allow_reorganize
        if parsed_mode is not None or effective_mode != DEFAULT_APP_MODE:
            prompt_kwargs["mode"] = effective_mode
        try:
            if prompt_kwargs:
                status_code, body = bridge.get_prompt_payload(pattern, **prompt_kwargs)
            else:
                status_code, body = bridge.get_prompt_payload(pattern)
        except TypeError:
            # 旧シグネチャのテストダブルがmode/organize_options未対応時、明示指定がない分のみ外して再試行する
            removed_any = False
            if parsed_mode is None and "mode" in prompt_kwargs:
                prompt_kwargs.pop("mode", None)
                removed_any = True
            if not query_has_organize_options and "organize_options" in prompt_kwargs:
                prompt_kwargs.pop("organize_options", None)
                removed_any = True
            if not removed_any:
                raise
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
    embedded_auto_version = binding_info.get("auto_version") if isinstance(binding_info, dict) else None
    auto_version_status = (
        embedded_auto_version
        if isinstance(embedded_auto_version, dict)
        else get_bridge_auto_version_status(bridge, use_git_cache=True)
    )
    mode_status = get_bridge_mode_status(bridge)
    embedded_mode = binding_info.get("current_mode") if isinstance(binding_info, dict) else None
    has_direct_mode = callable(getattr(bridge, "get_mode_status", None)) or callable(getattr(bridge, "get_current_mode", None))
    if not has_direct_mode and isinstance(embedded_mode, str) and is_supported_app_mode(embedded_mode):
        resolved_mode = validate_app_mode(embedded_mode)
        mode_status["mode"] = resolved_mode
        mode_status["current_mode"] = resolved_mode
        mode_status["mode_label"] = APP_MODE_LABELS.get(resolved_mode, resolved_mode)
    paste_status = resolve_bridge_paste_status(bridge)
    bridge_opts = resolve_bridge_organize_options(bridge)
    embedded_opts = binding_info.get("organize_options") if isinstance(binding_info, dict) else None
    discovery_tasks = get_bridge_discovery_task_status(bridge)
    health_body: Dict[str, object] = {
        "ok": True,
        "project_root": str(bridge.project_root),
        "command_cwd": str(getattr(bridge, "command_cwd", bridge.project_root)),
        "project_name": bridge.project_root.name,
        "command_running": bool(exec_status.get("running")),
        "running_command": exec_status,
        "recovery_stopped": bool(recovery_status.get("stopped")),
        "recovery": recovery_status,
        "discovery_tasks": discovery_tasks,
        "has_pending_paste": bool(paste_status.get("has_pending_paste")),
        "pending_paste_count": int(paste_status.get("pending_paste_count") or 0),
        "mode": mode_status["mode"],
        "current_mode": mode_status["current_mode"],
        "mode_label": mode_status["mode_label"],
        "supported_modes": mode_status["supported_modes"],
        **build_auto_version_summary_fields(auto_version_status),
        "binding": binding_info,
    }
    if bridge_opts is not None:
        health_body["organize_options"] = bridge_opts.to_dict()
    elif isinstance(embedded_opts, dict):
        health_body["organize_options"] = dict(embedded_opts)
    handler.send_json(int(HTTPStatus.OK), health_body)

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
    if req_path == "/api/paste/status":
        if not handler.verify_access():
            return
        handle_get_paste_status(handler, bridge, parsed.query)
        return
    if req_path == "/api/recovery":
        if not handler.verify_access():
            return
        _handle_get_recovery(handler, bridge, parsed.query)
        return
    if req_path == "/api/reorganize":
        if not handler.verify_access():
            return
        reorg_body: Dict[str, object] = {
            "ok": True,
            "allow_reorganize": resolve_bridge_allow_reorganize(bridge),
        }
        bridge_opts = resolve_bridge_organize_options(bridge)
        if bridge_opts is not None:
            reorg_body["organize_options"] = bridge_opts.to_dict()
        handler.send_json(int(HTTPStatus.OK), reorg_body)
        return
    if req_path == "/api/auto_version":
        if not handler.verify_access():
            return
        _handle_get_auto_version(handler, bridge)
        return
    if req_path in ("/api/config", "/config"):
        if not handler.verify_access():
            return
        _handle_get_config(handler, bridge)
        return
    if req_path == "/api/mode":
        if not handler.verify_access():
            return
        _handle_get_mode(handler, bridge, parsed.query)
        return
    if req_path in ("/api/prompt", "/api/mode/prompt"):
        if not handler.verify_access():
            return
        _handle_get_prompt(handler, bridge, parsed.query)
        return
    if req_path == "/api/organize/files":
        if not handler.verify_access():
            return
        try:
            status_code, body = bridge._dispatch_organize_files_payload({})
            handler.send_json(status_code, body)
        except Exception as e:
            print(f"✖ 自動整理候補ファイル一覧取得中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
            handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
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
    try:
        if only_if_unbound:
            newly_bound, info = bridge.bind_tab_if_unbound(**bind_kwargs)
        else:
            info = bridge.bind_tab(**bind_kwargs)
    except TypeError:
        # 旧シグネチャのテストダブル等でorganize_options/current_mode/allow_reorganize未対応時の段階的後方互換フォールバック
        applied_org_via_setter = False
        applied_mode_via_setter = False
        applied_reorg_via_setter = False
        fallback_kwargs = dict(bind_kwargs)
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
        if applied_reorg_via_setter and opt_reorg.provided and newly_bound and hasattr(bridge, "set_allow_reorganize"):
            info = bridge.set_allow_reorganize(opt_reorg.allow_reorganize)
        if applied_org_via_setter and opt_organize is not None and newly_bound and hasattr(bridge, "set_organize_options"):
            info = bridge.set_organize_options(opt_organize)
        if applied_mode_via_setter and opt_mode is not None and newly_bound and hasattr(bridge, "set_current_mode"):
            info = bridge.set_current_mode(opt_mode)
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
    if req_path in ("/api/config", "/config"):
        _handle_post_config(handler, bridge)
        return
    if req_path == "/api/paste":
        handle_post_paste_enqueue(handler, bridge, max_handoff_payload_bytes)
        return
    if req_path == "/api/paste/claim":
        handle_post_paste_claim(handler, bridge)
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


"""Module: @role: ローカルブリッジHTTPサーバーのGETおよびPOST各APIエンドポイント処理の公開ファサードを提供する。"""

__all__ = [
    "handle_bridge_get_request",
    "handle_bridge_post_request",
]
