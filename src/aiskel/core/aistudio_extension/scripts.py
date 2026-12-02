"""Module: @role: Chrome拡張機能Content ScriptおよびUserscript用のDOM監視・通信クライアントJSを生成する。"""
import json
from typing import Optional

from aiskel.core.client_scripts import load_extension_script

from .network import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    EXTENSION_VERSION,
    format_host_for_url,
    resolve_client_host,
)
from .ui import (
    build_extension_binding_transport_js,
    build_extension_handoff_transport_js,
    build_userscript_binding_transport_js,
    build_userscript_handoff_transport_js,
)
from ..aistudio_monitor_script import build_monitor_core_js

def build_content_js() -> str:
    """Chrome拡張機能のContent Script用DOM監視スクリプトを生成する。"""
    send_snippet = load_extension_script("content_send.js")
    trigger_run_snippet = load_extension_script("content_trigger_run.js")
    return build_monitor_core_js(
        send_snippet,
        binding_transport_snippet=build_extension_binding_transport_js(),
        handoff_transport_snippet=build_extension_handoff_transport_js(),
        trigger_run_snippet=trigger_run_snippet,
    )

def build_userscript_js(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """Tampermonkey/Violentmonkey専用の監視スクリプトを生成する(CSP回避のためGM_xmlhttpRequest必須)。"""
    client_host = resolve_client_host(host)
    url_host = format_host_for_url(client_host)
    endpoint = f"http://{url_host}:{port}/api/execute"
    endpoint_literal = json.dumps(endpoint)
    token_literal = json.dumps(token or "")
    # Userscript本体との区切り空行を確実に維持するため末尾改行を明示補完
    header = (
        load_extension_script(
            "userscript_header.js",
            replacements={
                "__EXTENSION_VERSION__": EXTENSION_VERSION,
                # Tampermonkey等の@connectは裸のドメイン・IPを要求するため角括弧なしのclient_hostを指定
                "__CLIENT_HOST__": client_host,
            },
        ).rstrip("\r\n")
        + "\n\n"
    )
    base_url = f"http://{url_host}:{port}"
    trigger_endpoint_literal = json.dumps(f"{base_url}/api/trigger_run")
    send_snippet = load_extension_script(
        "userscript_send.js",
        replacements={
            "__ENDPOINT__": endpoint_literal,
            "__TOKEN__": token_literal,
        },
    )
    trigger_run_snippet = load_extension_script(
        "userscript_trigger_run.js",
        replacements={
            "__TRIGGER_ENDPOINT__": trigger_endpoint_literal,
            "__TOKEN__": token_literal,
        },
    )
    return header + build_monitor_core_js(
        send_snippet,
        binding_transport_snippet=build_userscript_binding_transport_js(base_url=base_url, token=token),
        handoff_transport_snippet=build_userscript_handoff_transport_js(),
        trigger_run_snippet=trigger_run_snippet,
    )
