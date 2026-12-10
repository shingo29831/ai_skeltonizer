"""Module: @role: 引き継ぎタブ単位の系譜・パッチ・モード・コンテキスト状態追跡ミックスインを提供する。"""
import threading
from collections import OrderedDict
from typing import Dict, Optional, Set, Tuple, Union

from ...prompt_constraints import OrganizeOptions
from .types import (
    MAX_TRACKED_AUTO_TABS,
    HandoffSite,
    infer_handoff_site_from_url,
    normalize_handoff_site,
    resolve_handoff_site,
    resolve_new_chat_url,
)

class _PatchHandoffTabStateMixin:
    """PatchHandoffManagerのタブ単位メタデータおよびパッチ系譜をスレッドセーフに管理する。"""

    _lock: threading.Lock
    _tab_patches: "OrderedDict[str, str]"
    _tab_lineage: Dict[str, str]
    _tab_organize_policies: "OrderedDict[str, bool]"
    _tab_organize_options: "OrderedDict[str, OrganizeOptions]"
    _tab_config_infer_targets: "OrderedDict[str, str]"
    _tab_modes: "OrderedDict[str, str]"
    _tab_handoff_contexts: "OrderedDict[str, str]"
    _tab_sites: "OrderedDict[str, str]"
    _tab_source_urls: "OrderedDict[str, str]"
    _last_detected_patch: Optional[str]
    _tab_no_patch_retries: "OrderedDict[str, int]"

    def _record_tab_patch_locked(self, tab_id: str, patch_text: str, overwrite: bool = True) -> None:
        clean_tid = (tab_id or "").strip()
        if not clean_tid or not patch_text or not patch_text.strip():
            return
        if not overwrite and clean_tid in self._tab_patches:
            return
        self._tab_patches[clean_tid] = patch_text
        self._tab_patches.move_to_end(clean_tid)
        while len(self._tab_patches) > MAX_TRACKED_AUTO_TABS:
            evicted_tid, _ = self._tab_patches.popitem(last=False)
            self._tab_lineage.pop(evicted_tid, None)

    def _record_lineage_locked(self, child_tab_id: str, source_tab_id: str) -> None:
        clean_child = (child_tab_id or "").strip()
        clean_source = (source_tab_id or "").strip()
        if clean_child and clean_source and clean_child != clean_source:
            self._tab_lineage[clean_child] = clean_source

    def get_no_patch_retries(self, tab_id: str = "") -> int:
        """指定タブにおけるコードブロック・パッチ未出力の連続回数を返す。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            return self._tab_no_patch_retries.get(clean_tid, 0)

    def increment_no_patch_retries(self, tab_id: str = "") -> int:
        """指定タブのコードブロック・パッチ未出力回数を1加算して最新値を返す。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            next_val = self._tab_no_patch_retries.get(clean_tid, 0) + 1
            self._tab_no_patch_retries[clean_tid] = next_val
            self._tab_no_patch_retries.move_to_end(clean_tid)
            while len(self._tab_no_patch_retries) > MAX_TRACKED_AUTO_TABS:
                self._tab_no_patch_retries.popitem(last=False)
            return next_val

    def reset_no_patch_retries(self, tab_id: str = "") -> None:
        """指定タブのコードブロック・パッチ未出力カウントをリセットする。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            self._tab_no_patch_retries.pop(clean_tid, None)

    def record_detected_patch(self, patch_text: str, tab_id: str = "") -> None:
        """最後に検知した置換コード応答をタブ紐づけと合わせて保持する。"""
        if not patch_text or not patch_text.strip():
            return
        clean_tid = (tab_id or "").strip()
        with self._lock:
            self._last_detected_patch = patch_text
            self._tab_no_patch_retries.pop(clean_tid, None)
            if clean_tid:
                self._record_tab_patch_locked(clean_tid, patch_text, overwrite=True)

    def get_last_detected_patch(self, tab_id: str = "") -> Optional[str]:
        """指定タブに引き継がれた置換コード、またはブリッジ全体で最後に検知した置換コードを返す。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if clean_tid and clean_tid in self._tab_patches:
                return self._tab_patches[clean_tid]
            # 探索・分割・整理・設定推論タスクタブが別タブの旧パッチへ誤フォールバックするのを防ぐ
            if clean_tid and clean_tid in self._tab_modes:
                return None
            return self._last_detected_patch

    def consume_detected_patch(self, tab_id: str = "", patch_text: Optional[str] = None) -> None:
        """適用完了した置換コードを保持状態から解放し、後続ターンでの二重適用を防止する。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            seed_tids: Set[str] = set()
            if clean_tid:
                seed_tids.add(clean_tid)
            if patch_text is not None:
                for tid, stored in self._tab_patches.items():
                    if stored == patch_text:
                        seed_tids.add(tid)

            # 引き継ぎ先タブで統合パッチ適用時、親タブに残る旧パッチも同時に無効化する
            target_tids: Set[str] = set()
            stack = list(seed_tids)
            while stack:
                cur = stack.pop()
                if not cur or cur in target_tids:
                    continue
                target_tids.add(cur)
                parent = self._tab_lineage.get(cur)
                if parent and parent not in target_tids:
                    stack.append(parent)

            removed_patches: Set[str] = set()
            for tid in target_tids:
                removed = self._tab_patches.pop(tid, None)
                if removed is not None:
                    removed_patches.add(removed)
                self._tab_lineage.pop(tid, None)
                self._tab_no_patch_retries.pop(tid, None)
            if not clean_tid:
                self._tab_no_patch_retries.pop("", None)

            if patch_text is not None:
                removed_patches.add(patch_text)

            if self._last_detected_patch is not None:
                if self._last_detected_patch in removed_patches or (
                    patch_text is None and not clean_tid and not removed_patches
                ):
                    self._last_detected_patch = None

    def clear_tab_patch(self, tab_id: str = "") -> None:
        """指定タブおよび系譜上・フォールバック保持に残る旧パッチをすべてクリアする。"""
        self.consume_detected_patch(tab_id=tab_id, patch_text=None)
        with self._lock:
            self._last_detected_patch = None

    def _clear_organize_lineage_locked(self, clean_tid: str, *, clear_policies: bool, clear_options: bool) -> None:
        if not clean_tid:
            if clear_policies:
                self._tab_organize_policies.clear()
            if clear_options:
                self._tab_organize_options.clear()
            return
        visited: Set[str] = set()
        cur = clean_tid
        while cur and cur not in visited:
            visited.add(cur)
            if clear_policies:
                self._tab_organize_policies.pop(cur, None)
            if clear_options:
                self._tab_organize_options.pop(cur, None)
            cur = self._tab_lineage.get(cur, "")

    def set_tab_organize_policy(self, tab_id: str, allow_rename: Optional[bool]) -> None:
        """指定タブで実行中の階層整理モードにおけるファイル名変更許可設定を記録または解除する。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if allow_rename is None:
                self._clear_organize_lineage_locked(clean_tid, clear_policies=True, clear_options=True)
                return
            if not clean_tid:
                return
            self._tab_organize_policies[clean_tid] = bool(allow_rename)
            self._tab_organize_policies.move_to_end(clean_tid)
            while len(self._tab_organize_policies) > MAX_TRACKED_AUTO_TABS:
                self._tab_organize_policies.popitem(last=False)

    def get_tab_organize_policy(self, tab_id: str = "") -> Optional[bool]:
        """指定タブ（またはその系譜）の階層整理ファイル名変更許可設定を返す。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        with self._lock:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                if cur in self._tab_organize_policies:
                    return self._tab_organize_policies[cur]
                visited.add(cur)
                cur = self._tab_lineage.get(cur, "")
        return None

    def set_tab_organize_options(self, tab_id: str, options: Optional[OrganizeOptions]) -> None:
        """指定タブで実行中の自動整理オプション(allow_split/allow_rename/allow_move)を記録または解除する。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if options is None:
                self._clear_organize_lineage_locked(clean_tid, clear_policies=False, clear_options=True)
                return
            if not isinstance(options, OrganizeOptions):
                raise ValueError("options を OrganizeOptions 型で指定してください")
            if not clean_tid:
                return
            self._tab_organize_options[clean_tid] = options
            self._tab_organize_options.move_to_end(clean_tid)
            while len(self._tab_organize_options) > MAX_TRACKED_AUTO_TABS:
                self._tab_organize_options.popitem(last=False)

    def get_tab_organize_options(self, tab_id: str = "") -> Optional[OrganizeOptions]:
        """指定タブ（またはその系譜）の自動整理オプションを返す。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        with self._lock:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                if cur in self._tab_organize_options:
                    return self._tab_organize_options[cur]
                visited.add(cur)
                cur = self._tab_lineage.get(cur, "")
        return None

    def set_tab_config_infer_target(self, tab_id: str, target_rel_path: Optional[str]) -> None:
        """指定タブで実行中の設定推論モードの対象ファイルパスを記録または解除する。"""
        clean_tid = (tab_id or "").strip()
        clean_target = (target_rel_path or "").strip() if isinstance(target_rel_path, str) else ""
        with self._lock:
            if not clean_target:
                if clean_tid:
                    # 停止・完了時に親タブ系譜の残留記録も同時に除去して後続通常パッチ誤拒否を防ぐ
                    visited: Set[str] = set()
                    cur = clean_tid
                    while cur and cur not in visited:
                        visited.add(cur)
                        self._tab_config_infer_targets.pop(cur, None)
                        cur = self._tab_lineage.get(cur, "")
                else:
                    self._tab_config_infer_targets.clear()
                return
            if not clean_tid:
                return
            self._tab_config_infer_targets[clean_tid] = clean_target
            self._tab_config_infer_targets.move_to_end(clean_tid)
            while len(self._tab_config_infer_targets) > MAX_TRACKED_AUTO_TABS:
                self._tab_config_infer_targets.popitem(last=False)

    def get_tab_config_infer_target(self, tab_id: str = "") -> Optional[str]:
        """指定タブ（またはその系譜）の設定推論モード対象ファイルパスを返す。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        with self._lock:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                if cur in self._tab_config_infer_targets:
                    return self._tab_config_infer_targets[cur]
                visited.add(cur)
                cur = self._tab_lineage.get(cur, "")
        return None

    def _set_tab_mode_locked(self, tab_id: str, mode: Optional[str]) -> None:
        clean_tid = (tab_id or "").strip()
        clean_mode = (mode or "").strip() if isinstance(mode, str) else ""
        if not clean_mode:
            if clean_tid:
                visited: Set[str] = set()
                cur = clean_tid
                while cur and cur not in visited:
                    visited.add(cur)
                    self._tab_modes.pop(cur, None)
                    cur = self._tab_lineage.get(cur, "")
            else:
                self._tab_modes.clear()
            return
        if not clean_tid:
            return
        self._tab_modes[clean_tid] = clean_mode
        self._tab_modes.move_to_end(clean_tid)
        while len(self._tab_modes) > MAX_TRACKED_AUTO_TABS:
            self._tab_modes.popitem(last=False)

    def set_tab_mode(self, tab_id: str, mode: Optional[str]) -> None:
        """指定タブで実行中の引き継ぎ種別モードを記録または解除する。"""
        with self._lock:
            self._set_tab_mode_locked(tab_id, mode)

    def get_tab_mode(self, tab_id: str = "") -> Optional[str]:
        """指定タブ（またはその系譜）の引き継ぎ種別モードを返す。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        with self._lock:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                if cur in self._tab_modes:
                    return self._tab_modes[cur]
                visited.add(cur)
                cur = self._tab_lineage.get(cur, "")
        return None

    def record_task_handoff_xml(self, tab_id: str, handoff_xml: str) -> None:
        """指定タブで抽出された次タスク向け引き継ぎXMLを保持する。"""
        clean_tid = (tab_id or "").strip()
        clean_xml = (handoff_xml or "").strip()
        if not clean_xml:
            return
        with self._lock:
            self._tab_handoff_contexts[clean_tid] = clean_xml
            self._tab_handoff_contexts.move_to_end(clean_tid)
            while len(self._tab_handoff_contexts) > MAX_TRACKED_AUTO_TABS:
                self._tab_handoff_contexts.popitem(last=False)

    def get_task_handoff_xml(self, tab_id: str = "") -> Optional[str]:
        """指定タブ（またはその系譜）に紐づく次タスク向け引き継ぎXMLを返す。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                if cur in self._tab_handoff_contexts:
                    return self._tab_handoff_contexts[cur]
                visited.add(cur)
                cur = self._tab_lineage.get(cur, "")
            if not clean_tid and "" in self._tab_handoff_contexts:
                return self._tab_handoff_contexts[""]
        return None

    def clear_task_handoff_xml(self, tab_id: str = "") -> None:
        """指定タブ（およびその系譜）に紐づく次タスク向け引き継ぎXMLを解放する。"""
        clean_tid = (tab_id or "").strip()
        with self._lock:
            if not clean_tid:
                self._tab_handoff_contexts.pop("", None)
                return
            visited: Set[str] = set()
            cur = clean_tid
            while cur and cur not in visited:
                visited.add(cur)
                self._tab_handoff_contexts.pop(cur, None)
                cur = self._tab_lineage.get(cur, "")

    def _set_tab_site_locked(
        self,
        tab_id: str,
        site: Optional[Union[HandoffSite, str]],
        *,
        source_url: Optional[str] = None,
    ) -> Optional[str]:
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        normalized_site = normalize_handoff_site(site)
        clean_url = source_url.strip() if isinstance(source_url, str) else ""
        if normalized_site is None and clean_url:
            normalized_site = infer_handoff_site_from_url(clean_url)
        if normalized_site is None:
            self._tab_sites.pop(clean_tid, None)
            self._tab_source_urls.pop(clean_tid, None)
            return None
        prev_site = self._tab_sites.get(clean_tid)
        self._tab_sites[clean_tid] = normalized_site
        self._tab_sites.move_to_end(clean_tid)
        while len(self._tab_sites) > MAX_TRACKED_AUTO_TABS:
            evicted_tid, _ = self._tab_sites.popitem(last=False)
            self._tab_source_urls.pop(evicted_tid, None)
        if clean_url and infer_handoff_site_from_url(clean_url) == normalized_site:
            self._tab_source_urls[clean_tid] = clean_url
            self._tab_source_urls.move_to_end(clean_tid)
            while len(self._tab_source_urls) > MAX_TRACKED_AUTO_TABS:
                self._tab_source_urls.popitem(last=False)
        elif prev_site != normalized_site:
            self._tab_source_urls.pop(clean_tid, None)
        return normalized_site

    def _get_tab_site_locked(self, tab_id: str = "") -> Optional[str]:
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        visited: Set[str] = set()
        cur = clean_tid
        while cur and cur not in visited:
            if cur in self._tab_sites:
                return self._tab_sites[cur]
            visited.add(cur)
            cur = self._tab_lineage.get(cur, "")
        return None

    def _resolve_tab_site_and_urls_locked(
        self,
        tab_id: str = "",
        *,
        source_site: Optional[Union[HandoffSite, str]] = None,
        source_url: Optional[str] = None,
        new_chat_url: Optional[str] = None,
    ) -> Tuple[str, str, str]:
        clean_tid = (tab_id or "").strip()
        clean_url = source_url.strip() if isinstance(source_url, str) else ""
        recorded_site = self._get_tab_site_locked(clean_tid)
        recorded_url = self._tab_source_urls.get(clean_tid, "") if clean_tid else ""
        resolved_site = resolve_handoff_site(
            source_site=source_site,
            source_url=clean_url,
            new_chat_url=new_chat_url,
            fallback_site=recorded_site,
        )
        effective_source_url = (
            clean_url
            if infer_handoff_site_from_url(clean_url) == resolved_site
            else (recorded_url if infer_handoff_site_from_url(recorded_url) == resolved_site else "")
        )
        resolved_new_chat_url = resolve_new_chat_url(
            new_chat_url=new_chat_url,
            source_site=resolved_site,
            source_url=effective_source_url,
            fallback_site=recorded_site,
        )
        return resolved_site, effective_source_url, resolved_new_chat_url

    def set_tab_site(
        self,
        tab_id: str,
        site: Optional[Union[HandoffSite, str]] = None,
        *,
        source_url: Optional[str] = None,
    ) -> Optional[str]:
        """指定タブの元サイト種別（および元URL）を記録または解除する。"""
        with self._lock:
            return self._set_tab_site_locked(tab_id, site, source_url=source_url)

    def get_tab_site(self, tab_id: str = "") -> Optional[str]:
        """指定タブ（またはその系譜）の元サイト種別を返す。"""
        with self._lock:
            return self._get_tab_site_locked(tab_id)

    def get_tab_source_url(self, tab_id: str = "") -> Optional[str]:
        """指定タブに記録されている元URLを返す。"""
        clean_tid = (tab_id or "").strip()
        if not clean_tid:
            return None
        with self._lock:
            return self._tab_source_urls.get(clean_tid)

    def resolve_tab_new_chat_url(
        self,
        tab_id: str = "",
        *,
        source_site: Optional[Union[HandoffSite, str]] = None,
        source_url: Optional[str] = None,
        new_chat_url: Optional[str] = None,
    ) -> str:
        """指定タブの記録済みサイト情報と入力値から開くべき新タブURLを解決する。"""
        with self._lock:
            _, _, resolved_new_chat_url = self._resolve_tab_site_and_urls_locked(
                tab_id,
                source_site=source_site,
                source_url=source_url,
                new_chat_url=new_chat_url,
            )
            return resolved_new_chat_url
