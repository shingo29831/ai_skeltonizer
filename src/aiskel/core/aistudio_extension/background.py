"""Module: @role: Google AI Studio拡張機能のBackground Service Worker用JavaScriptを提供する。"""
import json
from typing import Optional

from aiskel.core.client_scripts import load_extension_script
from aiskel.mode_config import APP_MODE_LABELS, DEFAULT_APP_MODE, SUPPORTED_APP_MODES
from aiskel.version_config import DEFAULT_AUTO_VERSION_ENABLED, DEFAULT_VERSION_FILE_PATH

from .background_command_handlers import load_fallback_background_command_handlers_js
from .network import (
    DEFAULT_BRIDGE_HOST,
    DEFAULT_BRIDGE_PORT,
    format_host_for_url,
    read_extension_source_asset,
    resolve_client_host,
)
from .popup_ui.state_script import (
    ALLOW_REORGANIZE_DIRTY_KEY,
    ALLOW_REORGANIZE_STORAGE_KEY,
    APP_MODE_DIRTY_KEY,
    APP_MODE_STORAGE_KEY,
    AUTO_VERSION_DIRTY_KEY,
    AUTO_VERSION_ENABLED_STORAGE_KEY,
    AUTO_VERSION_PATH_STORAGE_KEY,
)

DEFAULT_ACTION_TITLE = "aiskel AI Studio Bridge"

def _build_action_title(port: int) -> str:
    if port == DEFAULT_BRIDGE_PORT:
        return DEFAULT_ACTION_TITLE
    return f"{DEFAULT_ACTION_TITLE} (:{port})"

def _build_fallback_background_js(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """静的ソース不在時にclient_scripts/extension配下のJSアセットからService Workerを展開する。"""
    client_host = resolve_client_host(host)
    url_host = format_host_for_url(client_host)
    normalized_port = int(port)
    base_url = f"http://{url_host}:{normalized_port}"
    cleaned_token = token.strip() if isinstance(token, str) else ""
    return load_extension_script(
        "background.js",
        replacements={
            "__BRIDGE_BASE_URL__": json.dumps(base_url),
            "__BRIDGE_TOKEN__": json.dumps(cleaned_token),
            "__BASE_ACTION_TITLE__": json.dumps(_build_action_title(normalized_port)),
            "__ALLOW_REORGANIZE_STORAGE_KEY__": json.dumps(ALLOW_REORGANIZE_STORAGE_KEY),
            "__ALLOW_REORGANIZE_DIRTY_KEY__": json.dumps(ALLOW_REORGANIZE_DIRTY_KEY),
            "__APP_MODE_STORAGE_KEY__": json.dumps(APP_MODE_STORAGE_KEY),
            "__APP_MODE_DIRTY_KEY__": json.dumps(APP_MODE_DIRTY_KEY),
            "__DEFAULT_APP_MODE__": json.dumps(DEFAULT_APP_MODE),
            "__SUPPORTED_APP_MODES__": json.dumps(list(SUPPORTED_APP_MODES)),
            "__APP_MODE_LABELS__": json.dumps(APP_MODE_LABELS, ensure_ascii=False),
            "__AUTO_VERSION_ENABLED_STORAGE_KEY__": json.dumps(AUTO_VERSION_ENABLED_STORAGE_KEY),
            "__AUTO_VERSION_PATH_STORAGE_KEY__": json.dumps(AUTO_VERSION_PATH_STORAGE_KEY),
            "__AUTO_VERSION_DIRTY_KEY__": json.dumps(AUTO_VERSION_DIRTY_KEY),
            "__DEFAULT_AUTO_VERSION_ENABLED__": json.dumps(DEFAULT_AUTO_VERSION_ENABLED),
            "__DEFAULT_VERSION_FILE_PATH__": json.dumps(DEFAULT_VERSION_FILE_PATH),
            "/* __BACKGROUND_AUTO_VERSION_SYNC_JS__ */": load_extension_script("background_auto_version_sync.js"),
            "/* __BACKGROUND_STATE_SYNC_JS__ */": load_extension_script("background_state_sync.js"),
            "/* __BACKGROUND_INTENT_SYNC_JS__ */": load_extension_script("background_intent_sync.js"),
            "/* __BACKGROUND_ORGANIZE_OPTIONS_JS__ */": load_extension_script("background_organize_options.js"),
            "/* __BACKGROUND_EXECUTION_JS__ */": load_extension_script("background_execution.js"),
            "/* __BACKGROUND_COMMAND_HANDLERS_JS__ */": load_fallback_background_command_handlers_js(),
            "/* __BACKGROUND_BINDING_HANDLERS_JS__ */": load_extension_script("background_binding_handlers.js"),
            "/* __BACKGROUND_HANDOFF_HANDLERS_JS__ */": load_extension_script("background_handoff_handlers.js"),
        },
    )

def build_background_js(
    host: str = DEFAULT_BRIDGE_HOST,
    port: int = DEFAULT_BRIDGE_PORT,
    token: Optional[str] = None,
) -> str:
    """静的ファイル(extensions/aistudio_bridge/background.js)のService Workerコードを返す。"""
    # 静的ソース不在時は未置換テンプレート誤返却を防ぐため全プレースホルダを展開して返す
    try:
        return read_extension_source_asset("background.js", allow_package_fallback=False)
    except FileNotFoundError:
        return _build_fallback_background_js(host=host, port=port, token=token)
