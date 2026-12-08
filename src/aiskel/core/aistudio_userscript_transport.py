"""Module: @role: Tampermonkey/Violentmonkey Userscript用のタブ紐づけおよび引き継ぎ通信アダプタJSを生成する。"""
import json
from typing import Optional

from aiskel.core.client_scripts import load_extension_script

def build_userscript_binding_transport_js(
    base_url: str,
    token: Optional[str] = None,
) -> str:
    """Tampermonkey/Violentmonkey用のタブ紐づけ通信アダプタJSをアセットから生成する。"""
    base_literal = json.dumps(base_url.rstrip("/"))
    token_literal = json.dumps(token or "")
    return load_extension_script(
        "userscript_binding_transport.js",
        replacements={
            "__BRIDGE_BASE_URL__": base_literal,
            "__BRIDGE_TOKEN__": token_literal,
        },
    )

def build_userscript_handoff_transport_js() -> str:
    """Tampermonkey/Violentmonkey用の新規タブ引き継ぎ通信アダプタJSをアセットから生成する。"""
    return load_extension_script("userscript_handoff_transport.js")
