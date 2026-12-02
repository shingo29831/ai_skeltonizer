"""Module: @role: ローカルブリッジHTTPサーバーのCORS・認証・タブ紐づけおよび実行APIハンドラを生成する。"""
import hmac
import json
import socket
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from typing import Any, Callable, Dict, Optional

from .aistudio_bridge_handler_endpoints import (
    handle_bridge_get_request,
    handle_bridge_post_request,
)
from .aistudio_bridge_handler_routes import (
    BRIDGE_LANDING_HTML as _BRIDGE_LANDING_HTML,
    JSON_POST_ROUTES as _JSON_POST_ROUTES,
)

def build_bridge_request_handler_class(
    bridge: Any,
    max_payload_bytes: int,
    socket_timeout_sec: float,
    is_allowed_origin_fn: Callable[[Optional[str], bool], bool],
    max_handoff_payload_bytes: int = 4 * 1024 * 1024,
) -> type[BaseHTTPRequestHandler]:
    """認証・タブ紐づけ・コマンド実行APIを提供するHTTPリクエストハンドラクラスを生成する。"""

    class _BridgeRequestHandler(BaseHTTPRequestHandler):
        # 不完全ボディ送信によるrfile.read永久ブロックを防止
        timeout = socket_timeout_sec

        def log_message(self, format: str, *args) -> None:
            return

        def _send_cors_headers(self, origin: Optional[str]) -> None:
            normalized_origin = (origin or "").strip()
            if normalized_origin and normalized_origin.lower() != "null" and is_allowed_origin_fn(normalized_origin, False):
                self.send_header("Access-Control-Allow-Origin", normalized_origin)
                self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Aiskel-Token")
            # ChromeのPrivate Network Accessプリフライトを通過させるため付与
            self.send_header("Access-Control-Allow-Private-Network", "true")

        def send_no_content(self) -> None:
            try:
                self.send_response(int(HTTPStatus.NO_CONTENT))
                self.end_headers()
            except OSError:
                return

        def send_bytes(
            self,
            status_code: int,
            raw: bytes,
            content_type: str,
            include_cors: bool = True,
        ) -> None:
            try:
                self.send_response(status_code)
                if include_cors:
                    self._send_cors_headers(self.headers.get("Origin"))
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(len(raw)))
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                self.wfile.write(raw)
            except OSError:
                return

        def send_json(self, status_code: int, body: Dict[str, object]) -> None:
            raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
            self.send_bytes(status_code, raw, "application/json; charset=utf-8", include_cors=True)

        def verify_access(self) -> bool:
            origin = self.headers.get("Origin")
            token_verified = False
            if bridge.token:
                provided = (self.headers.get("X-Aiskel-Token") or "").strip()
                if not provided or not hmac.compare_digest(provided, bridge.token):
                    self.send_json(int(HTTPStatus.UNAUTHORIZED), {"ok": False, "message": "認証トークンが一致しません"})
                    return False
                token_verified = True

            # トークン未設定時はOrigin欠落・Origin: nullによる無認証ローカル実行を防止
            if not is_allowed_origin_fn(origin, token_verified):
                self.send_json(int(HTTPStatus.FORBIDDEN), {"ok": False, "message": "許可されていないOriginです"})
                return False
            return True

        def read_json_body(
            self,
            allow_empty: bool = False,
            max_bytes: Optional[int] = None,
        ) -> Optional[Dict[str, object]]:
            limit_bytes = max_bytes if max_bytes is not None else max_payload_bytes
            content_length_raw = self.headers.get("Content-Length")
            if content_length_raw is None:
                if allow_empty:
                    return {}
                self.send_json(int(HTTPStatus.LENGTH_REQUIRED), {"ok": False, "message": "Content-Lengthヘッダが必要です"})
                return None
            try:
                content_length = int(content_length_raw)
            except ValueError:
                self.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "不正なContent-Lengthです"})
                return None

            if content_length == 0 and allow_empty:
                return {}
            if content_length <= 0:
                self.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "リクエストボディが空です"})
                return None
            if content_length > limit_bytes:
                self.send_json(int(HTTPStatus.REQUEST_ENTITY_TOO_LARGE), {"ok": False, "message": "ペイロードサイズが上限を超えています"})
                return None

            try:
                raw_body = self.rfile.read(content_length)
            except (socket.timeout, TimeoutError):
                self.send_json(int(HTTPStatus.REQUEST_TIMEOUT), {"ok": False, "message": "リクエストボディの受信がタイムアウトしました"})
                return None
            except OSError:
                return None

            if len(raw_body) != content_length:
                self.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "リクエストボディが不完全です"})
                return None
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "JSONの解析に失敗しました"})
                return None

            if not isinstance(payload, dict):
                self.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": "JSONオブジェクトを指定してください"})
                return None
            return payload

        def do_OPTIONS(self) -> None:
            origin = self.headers.get("Origin")
            if not is_allowed_origin_fn(origin, False):
                self.send_json(int(HTTPStatus.FORBIDDEN), {"ok": False, "message": "許可されていないOriginです"})
                return
            try:
                self.send_response(int(HTTPStatus.NO_CONTENT))
                self._send_cors_headers(origin)
                self.end_headers()
            except OSError:
                return

        def do_GET(self) -> None:
            handle_bridge_get_request(self, bridge, self.path)

        def do_POST(self) -> None:
            handle_bridge_post_request(self, bridge, self.path, max_handoff_payload_bytes)

    return _BridgeRequestHandler
