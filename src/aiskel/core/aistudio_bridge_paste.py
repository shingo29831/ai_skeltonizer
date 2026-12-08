"""Module: @role: 紐づけ済みブラウザタブ宛ての貼り付けリクエストキュー管理およびブリッジHTTPエンドポイント処理を提供する。"""
import threading
import time
import uuid
from collections import deque
from dataclasses import dataclass
from datetime import datetime
from http import HTTPStatus
from typing import Any, Deque, Dict, Optional
from urllib.parse import parse_qs

from .aistudio_bridge_trackers import TabBindingInfo, sanitize_console_text
from .aistudio_bridge_types import MAX_COMMAND_KIND_CHARS

MAX_PENDING_PASTES = 20
DEFAULT_PASTE_TTL_SEC = 120.0
DEFAULT_PASTE_SOURCE = "cli"

@dataclass
class PendingPasteRequest:
    """紐づけ済みブラウザタブ宛ての未消費貼り付けリクエストを保持する。"""

    paste_id: str
    tab_id: str
    text: str
    auto_run: bool
    source: str
    created_at: str
    created_at_ms: int
    expires_at_monotonic: float

    def to_dict(self) -> Dict[str, object]:
        return {
            "paste_id": self.paste_id,
            "tab_id": self.tab_id,
            "text": self.text,
            "auto_run": self.auto_run,
            "source": self.source,
            "created_at": self.created_at,
            "created_at_ms": self.created_at_ms,
        }

class PendingPasteQueue:
    """紐づけ済みタブ宛ての貼り付けリクエストをスレッドセーフかつTTL付きで管理する。"""

    def __init__(
        self,
        *,
        max_items: int = MAX_PENDING_PASTES,
        ttl_sec: float = DEFAULT_PASTE_TTL_SEC,
    ) -> None:
        self._lock = threading.Lock()
        self._max_items = max(1, int(max_items))
        self._ttl_sec = max(1.0, float(ttl_sec))
        self._items: Deque[PendingPasteRequest] = deque()

    def _prune_expired_locked(self, now_monotonic: float) -> None:
        while self._items and self._items[0].expires_at_monotonic <= now_monotonic:
            self._items.popleft()

    def enqueue(
        self,
        tab_id: str,
        text: str,
        *,
        auto_run: bool = False,
        source: str = DEFAULT_PASTE_SOURCE,
    ) -> PendingPasteRequest:
        """指定タブ宛ての貼り付けリクエストをキューへ追加する。"""
        now_mono = time.monotonic()
        now_ms = int(time.time() * 1000)
        clean_source = sanitize_console_text(source, MAX_COMMAND_KIND_CHARS) or DEFAULT_PASTE_SOURCE
        req = PendingPasteRequest(
            paste_id=uuid.uuid4().hex,
            tab_id=tab_id,
            text=text,
            auto_run=bool(auto_run),
            source=clean_source,
            created_at=datetime.now().isoformat(timespec="seconds"),
            created_at_ms=now_ms,
            expires_at_monotonic=now_mono + self._ttl_sec,
        )
        with self._lock:
            self._prune_expired_locked(now_mono)
            while len(self._items) >= self._max_items:
                self._items.popleft()
            self._items.append(req)
        return req

    def claim(self, tab_id: str) -> Optional[PendingPasteRequest]:
        """指定タブ宛ての先頭貼り付けリクエストを1件取り出して消費する。"""
        now_mono = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now_mono)
            for idx, item in enumerate(self._items):
                if item.tab_id == tab_id:
                    del self._items[idx]
                    return item
        return None

    def get_status(self, tab_id: Optional[str] = None) -> Dict[str, object]:
        """現在の未消費貼り付けリクエストのサマリーを返す。"""
        now_mono = time.monotonic()
        with self._lock:
            self._prune_expired_locked(now_mono)
            if tab_id:
                matched = [item for item in self._items if item.tab_id == tab_id]
            else:
                matched = list(self._items)
            count = len(matched)
            next_tab_id = matched[0].tab_id if matched else None
        return {
            "has_pending_paste": count > 0,
            "pending_paste_count": count,
            "pending_paste_tab_id": next_tab_id,
        }

    def clear(self, tab_id: Optional[str] = None) -> int:
        """未消費の貼り付けリクエストをクリアし、削除件数を返す。"""
        with self._lock:
            if not tab_id:
                removed = len(self._items)
                self._items.clear()
                return removed
            before = len(self._items)
            self._items = deque(item for item in self._items if item.tab_id != tab_id)
            return before - len(self._items)

def empty_paste_status() -> Dict[str, object]:
    """未消費貼り付けが存在しない場合の標準ステータス辞書を返す。"""
    return {
        "has_pending_paste": False,
        "pending_paste_count": 0,
        "pending_paste_tab_id": None,
    }

def enqueue_paste_for_binding(
    paste_queue: PendingPasteQueue,
    binding: Optional[TabBindingInfo],
    text: str,
    *,
    auto_run: bool = False,
    source: str = DEFAULT_PASTE_SOURCE,
) -> Dict[str, object]:
    """紐づけ情報に対して貼り付けリクエストを登録し、API応答辞書を返す。"""
    if binding is None:
        return {
            "ok": False,
            "bound": False,
            "queued": False,
            "reason": "not_bound",
            "message": "紐づけ済みのブラウザタブがありません",
        }
    req = paste_queue.enqueue(
        tab_id=binding.tab_id,
        text=text,
        auto_run=auto_run,
        source=source,
    )
    status = paste_queue.get_status(tab_id=binding.tab_id)
    return {
        "ok": True,
        "bound": True,
        "queued": True,
        "paste_id": req.paste_id,
        "tab_id": binding.tab_id,
        "tab_title": binding.tab_title,
        "tab_url": binding.tab_url,
        "auto_run": req.auto_run,
        "source": req.source,
        "pending_count": int(status["pending_paste_count"]),
    }

def claim_paste_for_binding(
    paste_queue: PendingPasteQueue,
    binding: Optional[TabBindingInfo],
    normalized_tab_id: str,
) -> Dict[str, object]:
    """紐づけタブ一致時に未消費貼り付けリクエストを1件取り出し、API応答辞書を返す。"""
    if binding is None:
        return {
            "ok": True,
            "bound": False,
            "has_paste": False,
            "paste": None,
            "reason": "not_bound",
            "pending_count": 0,
        }
    if binding.tab_id != normalized_tab_id:
        return {
            "ok": True,
            "bound": True,
            "has_paste": False,
            "paste": None,
            "reason": "tab_mismatch",
            "pending_count": 0,
        }
    req = paste_queue.claim(normalized_tab_id)
    status = paste_queue.get_status(tab_id=normalized_tab_id)
    return {
        "ok": True,
        "bound": True,
        "has_paste": req is not None,
        "paste": req.to_dict() if req is not None else None,
        "pending_count": int(status["pending_paste_count"]),
    }

def _get_binding_manager(bridge: Any) -> Optional[Any]:
    return getattr(bridge, "_binding_manager", None)

def resolve_bridge_paste_status(
    bridge: Any,
    tab_id: Optional[str] = None,
) -> Dict[str, object]:
    """ブリッジまたはバインディングマネージャから未消費貼り付け状態を取得する。"""
    getter = getattr(bridge, "get_paste_status", None)
    if callable(getter):
        status = getter(tab_id=tab_id)
        if isinstance(status, dict):
            return status
    bm = _get_binding_manager(bridge)
    bm_getter = getattr(bm, "get_paste_status", None)
    if callable(bm_getter):
        status = bm_getter(tab_id=tab_id)
        if isinstance(status, dict):
            return status
    return empty_paste_status()

def handle_get_paste_status(handler: Any, bridge: Any, raw_query: str) -> None:
    """GET /api/paste/status を処理して未消費貼り付け状態を返す。"""
    query = parse_qs(raw_query)
    raw_tab_id = (query.get("tab_id") or [None])[0]
    tab_id = raw_tab_id.strip() if isinstance(raw_tab_id, str) and raw_tab_id.strip() else None
    status = resolve_bridge_paste_status(bridge, tab_id=tab_id)
    handler.send_json(int(HTTPStatus.OK), {"ok": True, **status})

def handle_post_paste_enqueue(
    handler: Any,
    bridge: Any,
    max_payload_bytes: int,
) -> None:
    """POST /api/paste を処理し、紐づけ済みタブ宛てに貼り付けテキストを登録する。"""
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False, max_bytes=max_payload_bytes)
    if payload is None:
        return

    raw_text = payload.get("text")
    if not isinstance(raw_text, str) or not raw_text:
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "text を空でない文字列で指定してください"},
        )
        return

    raw_auto_run = payload.get("auto_run", False)
    if not isinstance(raw_auto_run, bool):
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "auto_run を真偽値で指定してください"},
        )
        return

    raw_source = payload.get("source", DEFAULT_PASTE_SOURCE)
    if not isinstance(raw_source, str):
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "source を文字列で指定してください"},
        )
        return

    bm = _get_binding_manager(bridge)
    enqueue_fn = getattr(bridge, "enqueue_paste", None)
    if not callable(enqueue_fn):
        enqueue_fn = getattr(bm, "enqueue_paste", None)

    if not callable(enqueue_fn):
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": False,
                "bound": False,
                "queued": False,
                "reason": "unsupported",
                "message": "ブリッジが貼り付けキューに対応していません",
            },
        )
        return

    result = enqueue_fn(
        text=raw_text,
        auto_run=raw_auto_run,
        source=raw_source,
    )
    handler.send_json(int(HTTPStatus.OK), result)

def handle_post_paste_claim(handler: Any, bridge: Any) -> None:
    """POST /api/paste/claim を処理し、紐づけ済みタブ宛ての貼り付けリクエストを1件配信する。"""
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=False)
    if payload is None:
        return

    raw_tab_id = payload.get("tab_id")
    if not isinstance(raw_tab_id, str) or not raw_tab_id.strip():
        handler.send_json(
            int(HTTPStatus.BAD_REQUEST),
            {"ok": False, "message": "tab_id を文字列で指定してください"},
        )
        return

    bm = _get_binding_manager(bridge)
    claim_fn = getattr(bridge, "claim_paste", None)
    if not callable(claim_fn):
        claim_fn = getattr(bm, "claim_paste", None)

    if not callable(claim_fn):
        handler.send_json(
            int(HTTPStatus.OK),
            {
                "ok": True,
                "bound": False,
                "has_paste": False,
                "paste": None,
                "pending_count": 0,
            },
        )
        return

    try:
        result = claim_fn(tab_id=raw_tab_id)
    except ValueError as e:
        handler.send_json(int(HTTPStatus.BAD_REQUEST), {"ok": False, "message": str(e)})
        return

    handler.send_json(int(HTTPStatus.OK), result)
