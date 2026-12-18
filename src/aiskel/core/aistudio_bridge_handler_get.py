"""Module: @role: ローカルブリッジHTTPサーバーのGET系APIエンドポイント処理とルーティングを担当する。"""
import sys
from http import HTTPStatus
from typing import Any, Dict
from urllib.parse import parse_qs, urlsplit

from ..config import load_project_config_json
from ..mode_config import (
    APP_MODE_LABELS,
    DEFAULT_APP_MODE,
    is_supported_app_mode,
    list_app_modes,
    validate_app_mode,
)
from .aistudio_bridge_handler_routes import (
    BRIDGE_LANDING_HTML,
    build_landing_info_payload,
    get_bridge_allow_all_commands,
    get_bridge_auto_version_status,
    get_bridge_execution_status,
    get_bridge_interrupted_task_status,
    get_bridge_latest_intent,
    get_bridge_mode_status,
    get_bridge_recovery_status,
    handle_get_interrupted_task,
)
from .aistudio_bridge_handoff_flow import get_bridge_discovery_task_status
from .aistudio_bridge_paste import (
    handle_get_paste_status,
    resolve_bridge_paste_status,
)
from .aistudio_bridge_types import (
    build_auto_version_summary_fields,
    build_mode_switch_response,
    parse_optional_app_mode_query_param,
    parse_optional_bool_query_param,
    parse_optional_organize_options_query_params,
    resolve_bridge_allow_reorganize,
    resolve_bridge_mode,
    resolve_bridge_organize_options,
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
    mode_status = get_bridge_mode_status(bridge)
    auto_version_status = get_bridge_auto_version_status(bridge, use_git_cache=True)
    paste_status = resolve_bridge_paste_status(bridge)
    bridge_opts = resolve_bridge_organize_options(bridge)
    discovery_tasks = get_bridge_discovery_task_status(bridge)
    latest_intent = get_bridge_latest_intent(bridge)
    command_running = bool(exec_status.get("running"))
    interrupted_status = (
        {"has_interrupted_task": False, "interrupted_task": None}
        if command_running
        else get_bridge_interrupted_task_status(bridge)
    )
    status_body: Dict[str, object] = {
        **exec_status,
        "ok": True,
        "command_running": command_running,
        "running_command": exec_status,
        "recovery_stopped": bool(recovery_status.get("stopped")),
        "recovery": recovery_status,
        "discovery_tasks": discovery_tasks,
        "has_latest_intent": latest_intent is not None,
        "latest_intent": latest_intent,
        "has_interrupted_task": bool(interrupted_status.get("has_interrupted_task")),
        "interrupted_task": interrupted_status.get("interrupted_task"),
        "has_pending_paste": bool(paste_status.get("has_pending_paste")),
        "pending_paste_count": int(paste_status.get("pending_paste_count") or 0),
        "mode": mode_status["mode"],
        "current_mode": mode_status["current_mode"],
        "mode_label": mode_status["mode_label"],
        "supported_modes": mode_status["supported_modes"],
        "modes": mode_status["modes"],
        "allow_all_commands": get_bridge_allow_all_commands(bridge),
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
    embedded_intent = binding_info.get("latest_intent") if isinstance(binding_info, dict) else None
    latest_intent = embedded_intent if isinstance(embedded_intent, dict) else get_bridge_latest_intent(bridge)
    embedded_allow_all = binding_info.get("allow_all_commands") if isinstance(binding_info, dict) else None
    has_direct_allow_all = callable(getattr(bridge, "get_allow_all_commands", None)) or callable(
        getattr(getattr(bridge, "_binding_manager", None), "get_allow_all_commands", None)
    )
    allow_all_commands = (
        get_bridge_allow_all_commands(bridge)
        if has_direct_allow_all or not isinstance(embedded_allow_all, bool)
        else embedded_allow_all
    )
    discovery_tasks = get_bridge_discovery_task_status(bridge)
    command_running = bool(exec_status.get("running"))
    interrupted_status = (
        {"has_interrupted_task": False, "interrupted_task": None}
        if command_running
        else get_bridge_interrupted_task_status(bridge)
    )
    health_body: Dict[str, object] = {
        "ok": True,
        "project_root": str(bridge.project_root),
        "command_cwd": str(getattr(bridge, "command_cwd", bridge.project_root)),
        "project_name": bridge.project_root.name,
        "command_running": command_running,
        "running_command": exec_status,
        "recovery_stopped": bool(recovery_status.get("stopped")),
        "recovery": recovery_status,
        "discovery_tasks": discovery_tasks,
        "has_latest_intent": latest_intent is not None,
        "latest_intent": latest_intent,
        "has_interrupted_task": bool(interrupted_status.get("has_interrupted_task")),
        "interrupted_task": interrupted_status.get("interrupted_task"),
        "has_pending_paste": bool(paste_status.get("has_pending_paste")),
        "pending_paste_count": int(paste_status.get("pending_paste_count") or 0),
        "mode": mode_status["mode"],
        "current_mode": mode_status["current_mode"],
        "mode_label": mode_status["mode_label"],
        "supported_modes": mode_status["supported_modes"],
        "allow_all_commands": allow_all_commands,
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
    if req_path == "/api/intent":
        if not handler.verify_access():
            return
        query = parse_qs(parsed.query)
        raw_tab_id = (query.get("tab_id") or [None])[0]
        req_tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) and raw_tab_id.strip() else None
        latest_intent = get_bridge_latest_intent(bridge, tab_id=req_tab_id)
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": True,
                "has_latest_intent": latest_intent is not None,
                "latest_intent": latest_intent,
            },
        )
        return
    if req_path == "/api/paste/status":
        if not handler.verify_access():
            return
        handle_get_paste_status(handler, bridge, parsed.query)
        return
    if req_path == "/api/tasks/interrupted":
        handle_get_interrupted_task(handler, bridge)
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
    if req_path == "/api/allow_all_commands":
        if not handler.verify_access():
            return
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": True,
                "allow_all_commands": get_bridge_allow_all_commands(bridge),
            },
        )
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
