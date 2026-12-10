"""Module: @role: ブリッジハンドオフ作成・再開時の元サイト種別および新タブURL解決補助を提供する。"""
from typing import Any, Mapping, Tuple

from .aistudio_handoff.types import (
    HandoffSite,
    _is_default_aistudio_new_chat_url,
    infer_handoff_site_from_url,
    normalize_handoff_site,
    resolve_handoff_site,
    resolve_new_chat_url,
)

def extract_source_url_from_payload(payload: Mapping[str, object]) -> str:
    """リクエストペイロードから元チャットタブURL候補（source_url/tab_url/url）を抽出する。"""
    candidates = []
    for key in ("source_url", "tab_url", "url"):
        raw = payload.get(key)
        if isinstance(raw, str):
            cleaned = raw.strip()
            if cleaned:
                candidates.append(cleaned)
    for cand in candidates:
        if infer_handoff_site_from_url(cand) is not None:
            return cand
    return candidates[0] if candidates else ""

def resolve_bridge_handoff_target(
    bridge: Any,
    payload: Mapping[str, object],
    *,
    tab_id: str = "",
    fallback_new_chat_url: str = "",
    record_tab_site: bool = False,
) -> Tuple[str, str, str]:
    """リクエスト・既知タブ状態・フォールバックURLから (source_site, source_url, new_chat_url) を解決する。"""
    clean_tid = (tab_id or "").strip()
    raw_site = payload.get("source_site")
    explicit_site = normalize_handoff_site(raw_site) if isinstance(raw_site, (str, HandoffSite)) else None
    raw_source_url = extract_source_url_from_payload(payload)
    raw_new_url = payload.get("new_chat_url")
    clean_new_url = raw_new_url.strip() if isinstance(raw_new_url, str) else ""
    clean_fallback_url = fallback_new_chat_url.strip() if isinstance(fallback_new_chat_url, str) else ""

    lookup_tid = clean_tid
    bound_url = ""
    binding_manager = getattr(bridge, "_binding_manager", None)
    get_info_fn = getattr(binding_manager, "get_info", None) if binding_manager is not None else None
    if callable(get_info_fn):
        info = get_info_fn()
        if isinstance(info, dict) and info.get("bound"):
            info_tid = str(info.get("tab_id") or "").strip()
            # tab_id未指定の外部通知・再開要求でも現在紐づけ中のタブサイトを参照できるようにする
            if (clean_tid and info_tid == clean_tid) or (not clean_tid):
                bound_url = str(info.get("tab_url") or "").strip()
                if not lookup_tid and info_tid:
                    lookup_tid = info_tid

    handoff_manager = getattr(bridge, "_handoff_manager", None)
    recorded_site = None
    recorded_url = ""
    if lookup_tid and handoff_manager is not None:
        get_site_fn = getattr(handoff_manager, "get_tab_site", None)
        if callable(get_site_fn):
            recorded_site = normalize_handoff_site(get_site_fn(lookup_tid))
        get_url_fn = getattr(handoff_manager, "get_tab_source_url", None)
        if callable(get_url_fn):
            raw_rec_url = get_url_fn(lookup_tid)
            if isinstance(raw_rec_url, str):
                recorded_url = raw_rec_url.strip()

    bound_site = infer_handoff_site_from_url(bound_url)
    if bound_site is not None:
        if recorded_site is None:
            recorded_site = bound_site
        if not recorded_url and bound_site == recorded_site:
            recorded_url = bound_url

    # 既定のAI Studio URLがフォールバック付きで渡された場合はキュー等の既知サイトURLを優先する
    if clean_new_url and (not _is_default_aistudio_new_chat_url(clean_new_url) or not clean_fallback_url):
        candidate_new_url = clean_new_url
    else:
        candidate_new_url = clean_fallback_url or clean_new_url

    fallback_site = recorded_site or infer_handoff_site_from_url(clean_fallback_url)
    resolved_site = resolve_handoff_site(
        source_site=explicit_site,
        source_url=raw_source_url,
        new_chat_url=candidate_new_url,
        fallback_site=fallback_site,
    )
    inferred_raw_url_site = infer_handoff_site_from_url(raw_source_url)
    inferred_rec_url_site = infer_handoff_site_from_url(recorded_url)
    if inferred_raw_url_site == resolved_site:
        effective_source_url = raw_source_url
    elif inferred_rec_url_site == resolved_site:
        effective_source_url = recorded_url
    else:
        effective_source_url = ""

    resolved_new_chat_url = resolve_new_chat_url(
        new_chat_url=candidate_new_url,
        source_site=resolved_site,
        source_url=effective_source_url,
        fallback_site=fallback_site,
    )

    if record_tab_site and clean_tid and handoff_manager is not None:
        has_site_signal = (
            explicit_site is not None
            or inferred_raw_url_site is not None
            or (
                infer_handoff_site_from_url(candidate_new_url) is not None
                and not _is_default_aistudio_new_chat_url(candidate_new_url)
            )
            or recorded_site is not None
        )
        if has_site_signal:
            set_site_fn = getattr(handoff_manager, "set_tab_site", None)
            if callable(set_site_fn):
                set_site_fn(clean_tid, resolved_site, source_url=effective_source_url or None)

    return resolved_site, effective_source_url, resolved_new_chat_url

def create_handoff_with_site(handoff_manager: Any, **kwargs: Any) -> Any:
    """source_site/source_url未対応のテストダブルにも互換を維持しつつ引き継ぎを作成する。"""
    try:
        return handoff_manager.create(**kwargs)
    except TypeError as exc:
        err_text = str(exc)
        if ("source_site" in kwargs or "source_url" in kwargs) and (
            "source_site" in err_text or "source_url" in err_text
        ):
            fallback_kwargs = dict(kwargs)
            fallback_kwargs.pop("source_site", None)
            fallback_kwargs.pop("source_url", None)
            return handoff_manager.create(**fallback_kwargs)
        raise

def extract_handoff_site_fields(
    handoff: Any,
    *,
    fallback_site: str = "",
    fallback_url: str = "",
) -> Tuple[str, str]:
    """生成済み引き継ぎオブジェクトからJSON安全な source_site / source_url 文字列を取り出す。"""
    raw_site = getattr(handoff, "source_site", None)
    raw_url = getattr(handoff, "source_url", None)
    site_val = raw_site if isinstance(raw_site, str) and raw_site else fallback_site
    url_val = raw_url if isinstance(raw_url, str) else fallback_url
    return site_val, url_val
