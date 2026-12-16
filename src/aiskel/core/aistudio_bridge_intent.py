"""Module: @role: AI実行内容（修正理由・対象ファイル一覧）の正規化・パッチフォールバック抽出および最新状態追跡を提供する。"""
import math
import re
import threading
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Mapping, Optional, Tuple

from .patch.parser import DELIMITER_END, DELIMITER_START, clean_delimiter_line

DEFAULT_INTENT_TITLE = "AIの実行内容"
MAX_INTENT_REASON_CHARS = 8000
MAX_INTENT_TARGET_FILES = 200
MAX_INTENT_TARGET_FILE_CHARS = 500
MAX_INTENT_COMMIT_CHARS = 500
MAX_INTENT_TITLE_CHARS = 200
MAX_INTENT_STATUS_LABEL_CHARS = 120
MAX_INTENT_SOURCE_CHARS = 64
MAX_INTENT_TAB_ID_CHARS = 128
MAX_TRACKED_INTENT_TABS = 128
_EPOCH_SEC_UPPER_BOUND = 10_000_000_000

_ANSI_ESCAPE_RE = re.compile(r"\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])")
_INLINE_CONTROL_RE = re.compile(r"[\x00-\x1f\x7f-\x9f]+")
_MULTILINE_CONTROL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]+")
_FENCE_OPEN_RE = re.compile(r"^[ \t]*(`{3,}|~{3,})([^\r\n]*)$")
_FILE_PATH_LINE_RE = re.compile(r"^[ \t]*(?:ファイルパス|File\s*path|File)\s*[:：]\s*(.+?)\s*$", re.IGNORECASE)
_DELETE_LINE_RE = re.compile(r"^[ \t]*(?:削除|Delete)\s*[:：]\s*(.+?)\s*$", re.IGNORECASE)
_MOVE_LINE_RE = re.compile(r"^[ \t]*(?:移動|名前変更|Move|Rename)\s*[:：]\s*(.+?)\s*(?:->|→)\s*(.+?)\s*$", re.IGNORECASE)
_DELETE_SUFFIX_RE = re.compile(r"\(\s*(?:削除|delete|deleted|remove|removed)\s*\)$", re.IGNORECASE)
_CREATE_SUFFIX_RE = re.compile(r"\(\s*(?:新規作成|新規|create|created|new|added)\s*\)$", re.IGNORECASE)
_BLOAT_MARKER_RE = re.compile(r"\s*\[BLOAT\]\s*$", re.IGNORECASE)
_TARGET_NODE_SUFFIX_RE = re.compile(r"^(.+\.[A-Za-z0-9_+-]+):[A-Za-z0-9_.,:-]+$")
_COMMIT_BLOCK_RE = re.compile(r"<commit\b[^>]*>([\s\S]*?)</commit>", re.IGNORECASE)
_HANDOFF_BLOCK_RE = re.compile(r"<task_handoff\b[^>]*>[\s\S]*?</task_handoff>", re.IGNORECASE)
_SIGNAL_LINE_RE = re.compile(r"^[ \t]*\[AISKEL-(?:DONE|NO-DEFECTS)\][ \t]*$", re.IGNORECASE)
_EXCESS_NEWLINES_RE = re.compile(r"\n{3,}")

def _clamp_text(text: str, max_chars: int) -> str:
    if max_chars <= 0:
        return ""
    cleaned = text.strip()
    if not cleaned:
        return ""
    if max_chars > 3 and len(cleaned) > max_chars:
        return cleaned[: max_chars - 3].rstrip() + "..."
    return cleaned[:max_chars]

def _sanitize_single_line(raw: object, max_chars: int) -> str:
    if not isinstance(raw, str):
        return ""
    cleaned = _ANSI_ESCAPE_RE.sub("", raw)
    cleaned = _INLINE_CONTROL_RE.sub(" ", cleaned).strip()
    return _clamp_text(cleaned, max_chars)

def _clean_extracted_patch_path(raw: str) -> str:
    cleaned = _sanitize_single_line(raw, MAX_INTENT_TARGET_FILE_CHARS)
    if not cleaned:
        return ""
    if len(cleaned) >= 2 and cleaned[0] == cleaned[-1] and cleaned[0] in ("`", '"', "'"):
        cleaned = cleaned[1:-1].strip()
    cleaned = _BLOAT_MARKER_RE.sub("", cleaned).strip()
    node_match = _TARGET_NODE_SUFFIX_RE.match(cleaned)
    if node_match:
        cleaned = node_match.group(1).strip()
    return _clamp_text(cleaned, MAX_INTENT_TARGET_FILE_CHARS)

def copy_intent_summary_dict(intent_summary: Optional[Mapping[str, object]]) -> Optional[Dict[str, object]]:
    """intent_summary辞書をtarget_filesリスト含め防御的に複製する。"""
    if not isinstance(intent_summary, Mapping):
        return None
    copied: Dict[str, object] = dict(intent_summary)
    raw_files = copied.get("target_files")
    if isinstance(raw_files, (list, tuple)):
        copied["target_files"] = [str(item) for item in raw_files]
    return copied

def _strip_code_and_patch_blocks(text: str) -> str:
    """コードフェンス・パッチ置換ブロック・メタタグを除去し、修正理由テキストのみ残す。"""
    if not isinstance(text, str) or not text:
        return ""
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    normalized = _ANSI_ESCAPE_RE.sub("", normalized)
    normalized = _MULTILINE_CONTROL_RE.sub("", normalized)

    out_lines: List[str] = []
    in_fence = False
    fence_char = ""
    fence_len = 0
    in_hunk = False
    in_commit = False
    in_handoff = False

    for line in normalized.split("\n"):
        stripped = line.strip()
        if in_fence:
            if (
                stripped
                and all(ch == fence_char for ch in stripped)
                and len(stripped) >= fence_len
            ):
                in_fence = False
                fence_char = ""
                fence_len = 0
            continue

        fence_match = _FENCE_OPEN_RE.match(line)
        if fence_match:
            marker = fence_match.group(1)
            in_fence = True
            fence_char = marker[0]
            fence_len = len(marker)
            continue

        cleaned_delim = clean_delimiter_line(line)
        if in_hunk:
            if DELIMITER_END.match(cleaned_delim):
                in_hunk = False
            continue
        if DELIMITER_START.match(cleaned_delim):
            in_hunk = True
            continue

        # フェンス・ハンク外のみでメタタグを除去しコード例示内のタグ誤消去を防ぐ
        cleaned_line = _HANDOFF_BLOCK_RE.sub("", line)
        cleaned_line = _COMMIT_BLOCK_RE.sub("", cleaned_line)
        low = cleaned_line.strip().lower()

        if in_handoff:
            if "</task_handoff>" in low:
                in_handoff = False
            continue
        if "<task_handoff" in low:
            in_handoff = True
            continue

        if in_commit:
            if "</commit>" in low:
                in_commit = False
            continue
        if "<commit" in low:
            in_commit = True
            continue

        if (
            _FILE_PATH_LINE_RE.match(cleaned_line)
            or _DELETE_LINE_RE.match(cleaned_line)
            or _MOVE_LINE_RE.match(cleaned_line)
            or _SIGNAL_LINE_RE.match(cleaned_line)
        ):
            continue

        if cleaned_line != line and not cleaned_line.strip():
            continue
        out_lines.append(cleaned_line.rstrip())

    joined = "\n".join(out_lines)
    joined = _EXCESS_NEWLINES_RE.sub("\n\n", joined)
    return _clamp_text(joined, MAX_INTENT_REASON_CHARS)

def extract_reason_text_from_response_text(response_text: str) -> str:
    """AI応答テキストからコードブロック・パッチ本文を除いた修正理由テキストを抽出する。"""
    return _strip_code_and_patch_blocks(response_text)

def extract_commit_message_from_patch_text(patch_text: str) -> str:
    """応答テキスト内の<commit>タグからコミットメッセージを抽出する。"""
    if not isinstance(patch_text, str) or not patch_text:
        return ""
    matches = _COMMIT_BLOCK_RE.findall(patch_text)
    if not matches:
        return ""
    return _sanitize_single_line(matches[-1], MAX_INTENT_COMMIT_CHARS)

def extract_target_files_from_patch_text(patch_text: str) -> List[str]:
    """パッチ応答テキストから修正・移動・削除の対象ファイル一覧を重複排除して抽出する。"""
    if not isinstance(patch_text, str) or not patch_text:
        return []
    normalized = patch_text.replace("\r\n", "\n").replace("\r", "\n")
    results: List[str] = []
    seen = set()
    in_hunk = False
    in_commit = False
    in_handoff = False

    def _add(entry: str) -> None:
        cleaned = _sanitize_single_line(entry, MAX_INTENT_TARGET_FILE_CHARS)
        if not cleaned or cleaned in seen or len(results) >= MAX_INTENT_TARGET_FILES:
            return
        seen.add(cleaned)
        results.append(cleaned)

    for line in normalized.split("\n"):
        stripped = line.strip()
        low = stripped.lower()
        if in_handoff:
            if "</task_handoff>" in low:
                in_handoff = False
            continue
        if "<task_handoff" in low:
            if "</task_handoff>" not in low:
                in_handoff = True
            continue
        if in_commit:
            if "</commit>" in low:
                in_commit = False
            continue
        if "<commit" in low:
            if "</commit>" not in low:
                in_commit = True
            continue
        # 置換コード本文内の文字列リテラル等を誤検出しないようハンク内部を除外する
        cleaned_delim = clean_delimiter_line(line)
        if in_hunk:
            if DELIMITER_END.match(cleaned_delim):
                in_hunk = False
            continue
        if DELIMITER_START.match(cleaned_delim):
            in_hunk = True
            continue

        move_match = _MOVE_LINE_RE.match(line)
        if move_match:
            src_path = _clean_extracted_patch_path(move_match.group(1))
            dst_path = _clean_extracted_patch_path(move_match.group(2))
            if src_path and dst_path:
                _add(f"{src_path} -> {dst_path}")
            continue

        del_match = _DELETE_LINE_RE.match(line)
        if del_match:
            raw_del = _clean_extracted_patch_path(del_match.group(1))
            if raw_del:
                label = raw_del if _DELETE_SUFFIX_RE.search(raw_del) else f"{raw_del} (削除)"
                _add(label)
            continue

        fp_match = _FILE_PATH_LINE_RE.match(line)
        if fp_match:
            raw_fp = _clean_extracted_patch_path(fp_match.group(1))
            if raw_fp:
                _add(raw_fp)

    return results

def _normalize_target_file_entry(item: object) -> str:
    if isinstance(item, str):
        return _sanitize_single_line(item, MAX_INTENT_TARGET_FILE_CHARS)
    if not isinstance(item, Mapping):
        return ""
    src = ""
    for key in ("from", "old_path", "oldPath", "source"):
        val = item.get(key)
        if isinstance(val, str) and val.strip():
            src = _sanitize_single_line(val, MAX_INTENT_TARGET_FILE_CHARS)
            break
    dst = ""
    for key in ("to", "new_path", "newPath", "target", "dest"):
        val = item.get(key)
        if isinstance(val, str) and val.strip():
            dst = _sanitize_single_line(val, MAX_INTENT_TARGET_FILE_CHARS)
            break
    if src and dst:
        return _clamp_text(f"{src} -> {dst}", MAX_INTENT_TARGET_FILE_CHARS)

    path_val = ""
    for key in ("path", "file", "rel_path"):
        val = item.get(key)
        if isinstance(val, str) and val.strip():
            path_val = _sanitize_single_line(val, MAX_INTENT_TARGET_FILE_CHARS)
            break
    if not path_val:
        return ""
    action = str(item.get("action") or "").strip().lower()
    if action in ("delete", "deleted", "remove", "removed"):
        return path_val if _DELETE_SUFFIX_RE.search(path_val) else _clamp_text(f"{path_val} (削除)", MAX_INTENT_TARGET_FILE_CHARS)
    if action in ("create", "created", "new", "add", "added"):
        return path_val if _CREATE_SUFFIX_RE.search(path_val) else _clamp_text(f"{path_val} (新規)", MAX_INTENT_TARGET_FILE_CHARS)
    return path_val

def _normalize_target_files_list(raw_files: object) -> List[str]:
    if not isinstance(raw_files, (list, tuple)):
        return []
    results: List[str] = []
    seen = set()
    for item in raw_files:
        entry = _normalize_target_file_entry(item)
        if not entry or entry in seen:
            continue
        seen.add(entry)
        results.append(entry)
        if len(results) >= MAX_INTENT_TARGET_FILES:
            break
    return results

def _normalize_updated_at_ms(raw_val: object) -> int:
    if isinstance(raw_val, (int, float)) and not isinstance(raw_val, bool):
        num = float(raw_val)
        if math.isfinite(num) and num > 0:
            # 秒単位Unix時刻が渡された場合もクライアント期待のミリ秒へ統一する
            if num < _EPOCH_SEC_UPPER_BOUND:
                return int(num * 1000)
            return int(num)
    return int(time.time() * 1000)

@dataclass(frozen=True)
class IntentSummaryRecord:
    """ブリッジで保持・配信するAI実行内容（修正理由＋対象ファイル一覧）を保持する。"""

    title: str = DEFAULT_INTENT_TITLE
    reason_text: str = ""
    target_files: Tuple[str, ...] = ()
    commit_message: str = ""
    status_label: str = ""
    updated_at: int = 0
    tab_id: str = ""
    source: str = ""

    def to_dict(self) -> Dict[str, object]:
        data: Dict[str, object] = {
            "title": self.title or DEFAULT_INTENT_TITLE,
            "reason_text": self.reason_text,
            "target_files": list(self.target_files),
            "commit_message": self.commit_message,
            "status_label": self.status_label,
            "updated_at": self.updated_at,
        }
        if self.tab_id:
            data["tab_id"] = self.tab_id
        if self.source:
            data["source"] = self.source
        return data

def sanitize_intent_summary(
    raw_intent: object = None,
    *,
    fallback_response_text: str = "",
    fallback_explanation: str = "",
    default_status_label: str = "",
    tab_id: str = "",
    source: str = "",
    allow_reason_only: bool = False,
    refresh_timestamp: bool = False,
) -> Optional[Dict[str, object]]:
    """外部入力のintent_summaryを検証・正規化し、欠落時はパッチテキストから安全に補完する。"""
    raw_map: Optional[Mapping[str, object]] = raw_intent if isinstance(raw_intent, Mapping) else None
    has_explicit_reason_key = False
    reason_text = ""
    target_files: List[str] = []
    commit_message = ""
    title = DEFAULT_INTENT_TITLE
    status_label = ""
    updated_at = 0
    resolved_tab_id = _sanitize_single_line(tab_id, MAX_INTENT_TAB_ID_CHARS)
    resolved_source = _sanitize_single_line(source, MAX_INTENT_SOURCE_CHARS)

    if raw_map is not None:
        for key in ("reason_text", "reasonText", "reason"):
            if key in raw_map and isinstance(raw_map.get(key), str):
                has_explicit_reason_key = True
                reason_text = _strip_code_and_patch_blocks(str(raw_map.get(key) or ""))
                break
        for key in ("target_files", "targetFiles", "files"):
            if key in raw_map and raw_map.get(key) is not None:
                target_files = _normalize_target_files_list(raw_map.get(key))
                break
        for key in ("commit_message", "commitMessage"):
            val = raw_map.get(key)
            if isinstance(val, str) and val.strip():
                commit_message = _sanitize_single_line(val, MAX_INTENT_COMMIT_CHARS)
                break
        raw_title = raw_map.get("title")
        if isinstance(raw_title, str) and raw_title.strip():
            title = _sanitize_single_line(raw_title, MAX_INTENT_TITLE_CHARS) or DEFAULT_INTENT_TITLE
        for key in ("status_label", "statusLabel"):
            val = raw_map.get(key)
            if isinstance(val, str) and val.strip():
                status_label = _sanitize_single_line(val, MAX_INTENT_STATUS_LABEL_CHARS)
                break
        if not refresh_timestamp:
            for key in ("updated_at", "updatedAt"):
                if key in raw_map and raw_map.get(key) is not None:
                    updated_at = _normalize_updated_at_ms(raw_map.get(key))
                    break
        if not resolved_tab_id:
            resolved_tab_id = _sanitize_single_line(raw_map.get("tab_id"), MAX_INTENT_TAB_ID_CHARS)
        if not resolved_source:
            resolved_source = _sanitize_single_line(raw_map.get("source"), MAX_INTENT_SOURCE_CHARS)

    # 旧クライアント等で未送信のフィールドのみパッチテキストから安全にフォールバック補完する
    if isinstance(fallback_response_text, str) and fallback_response_text.strip():
        if not target_files:
            target_files = extract_target_files_from_patch_text(fallback_response_text)
        if not commit_message:
            commit_message = extract_commit_message_from_patch_text(fallback_response_text)
        if not reason_text and not has_explicit_reason_key:
            reason_text = extract_reason_text_from_response_text(fallback_response_text)

    if not reason_text and not has_explicit_reason_key and isinstance(fallback_explanation, str) and fallback_explanation.strip():
        reason_text = _strip_code_and_patch_blocks(fallback_explanation)

    if not status_label and isinstance(default_status_label, str) and default_status_label.strip():
        status_label = _sanitize_single_line(default_status_label, MAX_INTENT_STATUS_LABEL_CHARS)

    if not target_files and not (allow_reason_only and (reason_text or commit_message)):
        return None

    record = IntentSummaryRecord(
        title=title or DEFAULT_INTENT_TITLE,
        reason_text=reason_text,
        target_files=tuple(target_files),
        commit_message=commit_message,
        status_label=status_label,
        updated_at=int(time.time() * 1000) if (refresh_timestamp or not updated_at) else updated_at,
        tab_id=resolved_tab_id,
        source=resolved_source,
    )
    return record.to_dict()

def extract_intent_summary_payload(
    payload: Mapping[str, object],
    *,
    fallback_response_text: str = "",
    fallback_explanation: str = "",
    default_status_label: str = "",
    tab_id: str = "",
    source: str = "",
    allow_reason_only: bool = False,
    refresh_timestamp: bool = False,
) -> Optional[Dict[str, object]]:
    """リクエストペイロードからintent_summaryを抽出・正規化する。"""
    if not isinstance(payload, Mapping):
        return None
    raw_intent = payload.get("intent_summary")
    if raw_intent is None:
        raw_intent = payload.get("intentSummary")
    return sanitize_intent_summary(
        raw_intent,
        fallback_response_text=fallback_response_text,
        fallback_explanation=fallback_explanation,
        default_status_label=default_status_label,
        tab_id=tab_id,
        source=source,
        allow_reason_only=allow_reason_only,
        refresh_timestamp=refresh_timestamp,
    )

class LatestIntentTracker:
    """直近のAI実行内容（修正理由＋対象ファイル一覧）をスレッドセーフに保持する。"""

    def __init__(self, *, max_tabs: int = MAX_TRACKED_INTENT_TABS) -> None:
        self._lock = threading.Lock()
        self._max_tabs = max(1, int(max_tabs))
        self._by_tab: Dict[str, IntentSummaryRecord] = {}
        self._latest_global: Optional[IntentSummaryRecord] = None

    def _evict_oldest_tabs_locked(self) -> None:
        while len(self._by_tab) > self._max_tabs:
            oldest_tid = min(self._by_tab.items(), key=lambda kv: kv[1].updated_at)[0]
            self._by_tab.pop(oldest_tid, None)

    def record(
        self,
        raw_intent: object = None,
        *,
        fallback_response_text: str = "",
        fallback_explanation: str = "",
        default_status_label: str = "",
        tab_id: str = "",
        source: str = "",
        allow_reason_only: bool = False,
        refresh_timestamp: bool = False,
    ) -> Optional[Dict[str, object]]:
        """AI実行内容を検証・正規化して保持し、シリアライズ済み辞書を返す。"""
        normalized = sanitize_intent_summary(
            raw_intent,
            fallback_response_text=fallback_response_text,
            fallback_explanation=fallback_explanation,
            default_status_label=default_status_label,
            tab_id=tab_id,
            source=source,
            allow_reason_only=allow_reason_only,
            refresh_timestamp=refresh_timestamp,
        )
        if normalized is None:
            return None
        record = IntentSummaryRecord(
            title=str(normalized.get("title") or DEFAULT_INTENT_TITLE),
            reason_text=str(normalized.get("reason_text") or ""),
            target_files=tuple(str(item) for item in (normalized.get("target_files") or ())),
            commit_message=str(normalized.get("commit_message") or ""),
            status_label=str(normalized.get("status_label") or ""),
            updated_at=int(normalized.get("updated_at") or int(time.time() * 1000)),
            tab_id=str(normalized.get("tab_id") or ""),
            source=str(normalized.get("source") or ""),
        )
        with self._lock:
            self._latest_global = record
            if record.tab_id:
                self._by_tab[record.tab_id] = record
                self._evict_oldest_tabs_locked()
        return record.to_dict()

    def update_status(
        self,
        status_label: str,
        *,
        tab_id: Optional[str] = None,
    ) -> Optional[Dict[str, object]]:
        """保持中の最新AI実行内容のステータス表示と更新時刻のみを更新する。"""
        clean_label = _sanitize_single_line(status_label, MAX_INTENT_STATUS_LABEL_CHARS)
        clean_tid = _sanitize_single_line(tab_id, MAX_INTENT_TAB_ID_CHARS) if tab_id is not None else ""
        now_ms = int(time.time() * 1000)
        with self._lock:
            target = self._by_tab.get(clean_tid) if clean_tid else None
            if target is None:
                target = self._latest_global
            if target is None:
                return None
            updated = IntentSummaryRecord(
                title=target.title,
                reason_text=target.reason_text,
                target_files=target.target_files,
                commit_message=target.commit_message,
                status_label=clean_label,
                updated_at=now_ms,
                tab_id=clean_tid or target.tab_id,
                source=target.source,
            )
            self._latest_global = updated
            if updated.tab_id:
                self._by_tab[updated.tab_id] = updated
                self._evict_oldest_tabs_locked()
            return updated.to_dict()

    def get_latest(
        self,
        tab_id: Optional[str] = None,
        *,
        strict_tab: bool = False,
    ) -> Optional[Dict[str, object]]:
        """指定タブまたは最新のAI実行内容辞書を返す（未保持時はNone）。"""
        clean_tid = _sanitize_single_line(tab_id, MAX_INTENT_TAB_ID_CHARS) if tab_id is not None else ""
        with self._lock:
            if clean_tid:
                matched = self._by_tab.get(clean_tid)
                if matched is not None:
                    return matched.to_dict()
                if strict_tab:
                    return None
            if self._latest_global is None:
                return None
            return self._latest_global.to_dict()

    def clear(self, tab_id: Optional[str] = None) -> bool:
        """保持中のAI実行内容をクリアする。"""
        with self._lock:
            if tab_id is None:
                had = (self._latest_global is not None) or bool(self._by_tab)
                self._by_tab.clear()
                self._latest_global = None
                return had
            clean_tid = _sanitize_single_line(tab_id, MAX_INTENT_TAB_ID_CHARS)
            removed = self._by_tab.pop(clean_tid, None) is not None
            if self._latest_global is not None and self._latest_global.tab_id == clean_tid:
                self._latest_global = (
                    max(self._by_tab.values(), key=lambda rec: rec.updated_at)
                    if self._by_tab
                    else None
                )
                removed = True
            return removed

def record_bridge_intent(
    bridge: Any,
    raw_intent: object = None,
    *,
    fallback_response_text: str = "",
    fallback_explanation: str = "",
    default_status_label: str = "",
    tab_id: str = "",
    source: str = "",
    allow_reason_only: bool = False,
    refresh_timestamp: bool = False,
) -> Optional[Dict[str, object]]:
    """bridgeまたはbinding_manager経由でAI実行内容を安全に記録する。"""
    normalized = sanitize_intent_summary(
        raw_intent,
        fallback_response_text=fallback_response_text,
        fallback_explanation=fallback_explanation,
        default_status_label=default_status_label,
        tab_id=tab_id,
        source=source,
        allow_reason_only=allow_reason_only,
        refresh_timestamp=refresh_timestamp,
    )
    if normalized is None:
        return None
    rec_fn = getattr(bridge, "record_latest_intent", None)
    if callable(rec_fn):
        res = rec_fn(normalized, tab_id=tab_id, source=source, allow_reason_only=allow_reason_only)
        return copy_intent_summary_dict(res) if isinstance(res, Mapping) else normalized
    bm = getattr(bridge, "_binding_manager", None)
    bm_rec = getattr(bm, "record_latest_intent", None)
    if callable(bm_rec):
        res = bm_rec(normalized, tab_id=tab_id, source=source, allow_reason_only=allow_reason_only)
        return copy_intent_summary_dict(res) if isinstance(res, Mapping) else normalized
    return normalized

def update_bridge_intent_status(
    bridge: Any,
    status_label: str,
    *,
    tab_id: Optional[str] = None,
) -> Optional[Dict[str, object]]:
    """bridgeまたはbinding_manager経由で最新AI実行内容のステータス表示を安全に更新する。"""
    upd_fn = getattr(bridge, "update_latest_intent_status", None)
    if callable(upd_fn):
        res = upd_fn(status_label, tab_id=tab_id)
        return copy_intent_summary_dict(res) if isinstance(res, Mapping) else None
    bm = getattr(bridge, "_binding_manager", None)
    bm_upd = getattr(bm, "update_latest_intent_status", None)
    if callable(bm_upd):
        res = bm_upd(status_label, tab_id=tab_id)
        return copy_intent_summary_dict(res) if isinstance(res, Mapping) else None
    return None

def resolve_bridge_latest_intent(
    bridge: Any,
    *,
    tab_id: Optional[str] = None,
) -> Optional[Dict[str, object]]:
    """bridgeまたはbinding_managerから最新のAI実行内容辞書を安全に取得する。"""
    getter = getattr(bridge, "get_latest_intent", None)
    if callable(getter):
        res = getter(tab_id=tab_id) if tab_id is not None else getter()
        if isinstance(res, Mapping):
            return copy_intent_summary_dict(res)
    bm = getattr(bridge, "_binding_manager", None)
    bm_getter = getattr(bm, "get_latest_intent", None)
    if callable(bm_getter):
        res = bm_getter(tab_id=tab_id) if tab_id is not None else bm_getter()
        if isinstance(res, Mapping):
            return copy_intent_summary_dict(res)
    return None
