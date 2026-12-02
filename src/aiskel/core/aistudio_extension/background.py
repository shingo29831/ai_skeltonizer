"""Module: @role: Google AI Studio拡張機能のBackground Service Worker用JavaScriptを生成する。"""
import json
from typing import Optional

from aiskel.core.client_scripts import load_extension_script

from .background_command_handlers import build_background_command_handlers_js
from .background_execution import build_background_execution_js
from .background_handlers import (
    build_background_binding_handlers_js,
    build_background_handoff_handlers_js,
)
from .network import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    format_host_for_url,
    resolve_client_host,
)
from .popup_ui import ALLOW_REORGANIZE_DIRTY_KEY, ALLOW_REORGANIZE_STORAGE_KEY

def build_background_js(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """ページCSPやMixed Contentを回避してローカルブリッジへAPI中継およびタブ紐づけ管理を行うService Workerを生成する。"""
    url_host = format_host_for_url(resolve_client_host(host))
    base_url = f"http://{url_host}:{port}"
    name_suffix = "" if port == DEFAULT_BRIDGE_PORT else f" (:{port})"
    default_title_literal = json.dumps(f"aiskel AI Studio Bridge{name_suffix}")
    token_literal = json.dumps(token or "")
    base_url_literal = json.dumps(base_url)
    reorg_storage_key_literal = json.dumps(ALLOW_REORGANIZE_STORAGE_KEY)
    reorg_dirty_key_literal = json.dumps(ALLOW_REORGANIZE_DIRTY_KEY)
    return load_extension_script(
        "background.js",
        replacements={
            "__BRIDGE_BASE_URL__": base_url_literal,
            "__BRIDGE_TOKEN__": token_literal,
            "__BASE_ACTION_TITLE__": default_title_literal,
            "__ALLOW_REORGANIZE_STORAGE_KEY__": reorg_storage_key_literal,
            "__ALLOW_REORGANIZE_DIRTY_KEY__": reorg_dirty_key_literal,
            "/* __BACKGROUND_EXECUTION_JS__ */\n": build_background_execution_js(),
            "  /* __BACKGROUND_COMMAND_HANDLERS_JS__ */\n": build_background_command_handlers_js(),
            "  /* __BACKGROUND_BINDING_HANDLERS_JS__ */\n": build_background_binding_handlers_js(),
            "  /* __BACKGROUND_HANDOFF_HANDLERS_JS__ */\n": build_background_handoff_handlers_js(),
        },
    )
