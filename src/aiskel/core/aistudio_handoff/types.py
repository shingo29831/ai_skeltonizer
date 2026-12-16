"""Module: @role: 新規タブ引き継ぎの共有定数・用途種別・ペイロードデータモデルを定義する。"""
import math
import re
from dataclasses import dataclass
from enum import Enum
from typing import Dict, Optional, Sequence, Tuple, Union
from urllib.parse import urlparse

MAX_HANDOFF_PAYLOAD_BYTES = 4 * 1024 * 1024
HANDOFF_TTL_SEC = 120.0
MAX_PENDING_HANDOFFS = 20
MAX_TRACKED_AUTO_TABS = 512
DEFAULT_MAX_SPLIT_DEPTH = 3
DEFAULT_MAX_DYNAMIC_SPLITS = 16
DEFAULT_MAX_QUEUE_TASKS = 64

class HandoffKind(str, Enum):
    """新規タブ引き継ぎの用途種別を定義する。"""

    PATCH_REVIEW = "patch_review"

    DISCOVERY = "discovery"

    FILE_SPLIT = "file_split"
    DIR_ORGANIZE = "dir_organize"
    CONFIG_INFER = "config_infer"

AISTUDIO_HOST = "aistudio.google.com"
GEMINI_HOST = "gemini.google.com"
DEFAULT_AISTUDIO_NEW_CHAT_URL = "https://aistudio.google.com/prompts/new_chat"
DEFAULT_GEMINI_NEW_CHAT_URL = "https://gemini.google.com/app"
_NON_HTTP_SCHEME_PREFIX_RE = re.compile(r"^[a-zA-Z][a-zA-Z0-9+.-]*:(?!\d+(?:[/?#]|$))")

class HandoffSite(str, Enum):
    """引き継ぎ元・引き継ぎ先の対象AIチャットサイト種別を定義する。"""

    AISTUDIO = "aistudio"
    GEMINI = "gemini"

DEFAULT_HANDOFF_SITE = HandoffSite.AISTUDIO.value

def _parse_chat_url_parts(raw_url: Optional[str], *, require_https: bool = False) -> Optional[Tuple[str, str]]:
    if not isinstance(raw_url, str):
        return None
    raw = raw_url.strip()
    if not raw:
        return None
    if raw.startswith("//"):
        if require_https:
            return None
        candidate = f"https:{raw}"
    elif "://" in raw:
        candidate = raw
    else:
        if require_https or _NON_HTTP_SCHEME_PREFIX_RE.match(raw):
            return None
        candidate = f"https://{raw}"
    try:
        parsed = urlparse(candidate)
        port = parsed.port
    except ValueError:
        return None
    scheme = (parsed.scheme or "").lower()
    allowed_schemes = ("https",) if require_https else ("http", "https")
    if (
        scheme not in allowed_schemes
        or parsed.username is not None
        or parsed.password is not None
        or "\\" in (parsed.netloc or "")
        or (require_https and port not in (None, 443))
    ):
        return None
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return None
    return host, (parsed.path or "")

def infer_handoff_site_from_url(url: Optional[str]) -> Optional[str]:
    """URLまたはホスト文字列から対象サイト種別を判定する（クエリ等に惑わされないようホストで判定）。"""
    parsed = _parse_chat_url_parts(url, require_https=False)
    if parsed is None:
        return None
    host, _ = parsed
    if host == GEMINI_HOST or host.endswith(f".{GEMINI_HOST}"):
        return HandoffSite.GEMINI.value
    if host == AISTUDIO_HOST or host.endswith(f".{AISTUDIO_HOST}"):
        return HandoffSite.AISTUDIO.value
    return None

def normalize_handoff_site(site: Optional[Union[HandoffSite, str]]) -> Optional[str]:
    """サイト指定値またはホスト・URL文字列を正規化済みサイト識別子へ変換する。"""
    if isinstance(site, HandoffSite):
        return site.value
    if not isinstance(site, str):
        return None
    raw = site.strip().lower()
    if not raw:
        return None
    if raw in (HandoffSite.AISTUDIO.value, "ai_studio", "ai-studio"):
        return HandoffSite.AISTUDIO.value
    if raw == HandoffSite.GEMINI.value:
        return HandoffSite.GEMINI.value
    return infer_handoff_site_from_url(raw)

def get_default_new_chat_url(site: Optional[Union[HandoffSite, str]] = None) -> str:
    """サイト種別に対応する新規チャットタブURLを返す。"""
    if normalize_handoff_site(site) == HandoffSite.GEMINI.value:
        return DEFAULT_GEMINI_NEW_CHAT_URL
    return DEFAULT_AISTUDIO_NEW_CHAT_URL

def _is_default_aistudio_new_chat_url(url: str) -> bool:
    parsed_parts = _parse_chat_url_parts(url, require_https=False)
    if parsed_parts is None:
        return False
    host, path = parsed_parts
    try:
        parsed = urlparse(url.strip())
    except ValueError:
        return False
    return host == AISTUDIO_HOST and path.rstrip("/") == "/prompts/new_chat" and not parsed.query

def resolve_handoff_site(
    *,
    source_site: Optional[Union[HandoffSite, str]] = None,
    source_url: Optional[str] = None,
    new_chat_url: Optional[str] = None,
    fallback_site: Optional[Union[HandoffSite, str]] = None,
    default_site: Union[HandoffSite, str] = DEFAULT_HANDOFF_SITE,
) -> str:
    """明示サイト・元URL・新タブURL・タブ既知サイトから対象サイトを優先順で解決する。"""
    explicit_site = normalize_handoff_site(source_site)
    if explicit_site is not None:
        return explicit_site
    url_site = infer_handoff_site_from_url(source_url)
    if url_site is not None:
        return url_site
    clean_new_url = new_chat_url.strip() if isinstance(new_chat_url, str) else ""
    new_url_site = infer_handoff_site_from_url(clean_new_url)
    # 呼び出し側が従来既定のAI Studio URLを渡した場合でも、既知のGeminiタブ引き継ぎを優先する
    if new_url_site is not None and not _is_default_aistudio_new_chat_url(clean_new_url):
        return new_url_site
    fb_site = normalize_handoff_site(fallback_site)
    if fb_site is not None:
        return fb_site
    if new_url_site is not None:
        return new_url_site
    return normalize_handoff_site(default_site) or DEFAULT_HANDOFF_SITE

def resolve_new_chat_url(
    new_chat_url: Optional[str] = None,
    *,
    source_site: Optional[Union[HandoffSite, str]] = None,
    source_url: Optional[str] = None,
    fallback_site: Optional[Union[HandoffSite, str]] = None,
    default_site: Union[HandoffSite, str] = DEFAULT_HANDOFF_SITE,
) -> str:
    """元サイト情報および指定URLから開くべき新規チャットタブURLを決定する。"""
    resolved_site = resolve_handoff_site(
        source_site=source_site,
        source_url=source_url,
        new_chat_url=new_chat_url,
        fallback_site=fallback_site,
        default_site=default_site,
    )
    clean_new_url = new_chat_url.strip() if isinstance(new_chat_url, str) else ""
    parsed_new = _parse_chat_url_parts(clean_new_url, require_https=True)
    if parsed_new is None:
        return get_default_new_chat_url(resolved_site)
    new_url_site = infer_handoff_site_from_url(clean_new_url)
    if new_url_site != resolved_site:
        return get_default_new_chat_url(resolved_site)
    return clean_new_url

@dataclass(frozen=True)
class DiscoveryTask:
    """1度目探索で分割された単一タスクの要件と対象パス群を保持する。"""

    task_text: str
    dirs: Tuple[str, ...]
    split_depth: int = 0

def _normalize_summary_files(raw_files: object) -> Tuple[str, ...]:
    # str/bytesをSequenceとして1文字ずつ分解する事故を防ぐ
    if isinstance(raw_files, (str, bytes)) or not isinstance(raw_files, Sequence):
        return ()
    return tuple(dict.fromkeys(f.strip() for f in raw_files if isinstance(f, str) and f.strip()))

@dataclass(frozen=True)
class CompletedTaskSummary:
    """完了済み単一タスクの概要と解決内容を保持する。"""

    task_index: int
    task_number: int
    title: str
    outcome: str = "completed"
    resolution: str = ""
    changed_files: Tuple[str, ...] = ()
    completed_at: float = 0.0

    def to_dict(self) -> Dict[str, object]:
        return {
            "task_index": self.task_index,
            "task_number": self.task_number,
            "title": self.title,
            "outcome": self.outcome,
            "resolution": self.resolution,
            "changed_files": list(self.changed_files),
            "completed_at": self.completed_at,
        }

    @classmethod
    def from_dict(
        cls,
        data: Dict[str, object],
        *,
        default_index: int = 0,
    ) -> Optional["CompletedTaskSummary"]:
        if not isinstance(data, dict):
            return None
        raw_idx = data.get("task_index", default_index)
        idx = int(raw_idx) if isinstance(raw_idx, int) and not isinstance(raw_idx, bool) else default_index
        if idx < 0:
            idx = max(0, default_index)
        raw_num = data.get("task_number", idx + 1)
        num = int(raw_num) if isinstance(raw_num, int) and not isinstance(raw_num, bool) and raw_num > 0 else (idx + 1)
        title = str(data.get("title") or "").strip()
        outcome = str(data.get("outcome") or "completed").strip() or "completed"
        resolution = str(data.get("resolution") or "").strip()
        files = _normalize_summary_files(data.get("changed_files"))
        raw_ts = data.get("completed_at", 0.0)
        completed_at = (
            float(raw_ts)
            if isinstance(raw_ts, (int, float)) and not isinstance(raw_ts, bool) and math.isfinite(raw_ts) and raw_ts >= 0.0
            else 0.0
        )
        return cls(
            task_index=idx,
            task_number=num,
            title=title,
            outcome=outcome,
            resolution=resolution,
            changed_files=files,
            completed_at=completed_at,
        )

@dataclass(frozen=True)
class DynamicSplitResult:
    """動的タスク挿入の結果と整合更新後のキュー状態を保持する。"""

    accepted: bool
    inserted_count: int = 0
    insert_index: int = -1
    total_tasks: int = 0
    current_index: int = 0
    split_depth: int = 0
    split_count: int = 0
    reason: str = ""

@dataclass(frozen=True)
class TabHandoffPayload:
    """新規タブへ引き継ぐAI応答・要約バンドル・紐づけ情報を保持する。"""

    handoff_id: str
    source_tab_id: str
    new_chat_url: str
    response_text: str
    summary_text: str
    combined_text: str
    created_at: float
    assigned_tab_id: Optional[str] = None
    remaining_auto_tabs: int = 0
    handoff_kind: str = HandoffKind.PATCH_REVIEW.value
    target_file: str = ""
    source_command_notice: str = ""
    source_command_is_error: bool = False
    allow_rename: Optional[bool] = None
    config_infer_target: Optional[str] = None
    organize_options: Optional[Dict[str, bool]] = None
    source_site: str = ""
    source_url: str = ""

    def __post_init__(self) -> None:
        raw_url = self.source_url.strip() if isinstance(self.source_url, str) else ""
        resolved_site = resolve_handoff_site(
            source_site=self.source_site,
            source_url=raw_url,
            new_chat_url=self.new_chat_url,
        )
        normalized_url = raw_url if infer_handoff_site_from_url(raw_url) == resolved_site else ""
        resolved_new_chat_url = resolve_new_chat_url(
            self.new_chat_url,
            source_site=resolved_site,
            source_url=normalized_url,
        )
        object.__setattr__(self, "source_site", resolved_site)
        object.__setattr__(self, "source_url", normalized_url)
        object.__setattr__(self, "new_chat_url", resolved_new_chat_url)

    def to_dict(self) -> Dict[str, object]:
        data: Dict[str, object] = {
            "handoff_id": self.handoff_id,
            "source_tab_id": self.source_tab_id,
            "source_site": self.source_site,
            "source_url": self.source_url,
            "new_chat_url": self.new_chat_url,
            "response_text": self.response_text,
            "summary_text": self.summary_text,
            "combined_text": self.combined_text,
            "assigned_tab_id": self.assigned_tab_id,
            "remaining_auto_tabs": self.remaining_auto_tabs,
            "handoff_kind": self.handoff_kind,
            "target_file": self.target_file,
            "source_command_notice": self.source_command_notice,
            "source_command_is_error": self.source_command_is_error,
            "allow_rename": self.allow_rename,
            "config_infer_target": self.config_infer_target,
        }
        if self.organize_options is not None:
            data["organize_options"] = dict(self.organize_options)
        return data
