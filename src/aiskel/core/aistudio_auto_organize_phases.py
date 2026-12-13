"""Module: @role: 自動整理のフェーズ順次実行（コード分割優先）制御と分割分析済みフラグ記録を担当する。"""
from pathlib import Path
from typing import Any, Iterable, List, Mapping, Optional, Set, Tuple, Union

from ..prompt_constraints import OrganizeOptions
from .aistudio_auto_organize_prompts import (
    ORGANIZE_PHASE_OTHER,
    ORGANIZE_PHASE_SPLIT,
    normalize_organize_phase,
)
from .aistudio_bridge_intent import extract_target_files_from_patch_text
from .aistudio_handoff.types import HandoffKind
from .summary_cache import SummaryCacheStore

_SPLIT_TAB_MODES = frozenset({HandoffKind.FILE_SPLIT.value, "auto_split"})

def build_organize_phase_sequence(options: OrganizeOptions) -> Tuple[str, ...]:
    """選択された自動整理オプションから実行フェーズ順（コード分割優先）を返す。"""
    if not isinstance(options, OrganizeOptions):
        raise ValueError("options を OrganizeOptions 型で指定してください")
    phases: List[str] = []
    if options.allow_split:
        phases.append(ORGANIZE_PHASE_SPLIT)
    if options.allow_rename or options.allow_move:
        phases.append(ORGANIZE_PHASE_OTHER)
    return tuple(phases)

def resolve_next_organize_phase(
    options: OrganizeOptions,
    current_phase: Optional[str],
) -> Optional[str]:
    """現在フェーズの完了後に遷移すべき次フェーズを返す（全完了時はNone）。"""
    sequence = build_organize_phase_sequence(options)
    if not sequence:
        return None
    normalized = normalize_organize_phase(current_phase)
    if normalized is None:
        return sequence[0]
    try:
        idx = sequence.index(normalized)
    except ValueError:
        return None
    next_idx = idx + 1
    if next_idx < len(sequence):
        return sequence[next_idx]
    return None

def extract_organize_phase_from_payload(
    payload: Optional[Mapping[str, object]],
) -> Optional[str]:
    """リクエストペイロードから自動整理フェーズを安全に抽出・正規化する。"""
    if not isinstance(payload, Mapping):
        return None
    raw_phase = payload.get("organize_phase")
    if raw_phase is None:
        raw_phase = payload.get("phase")
    if not isinstance(raw_phase, str) or not raw_phase.strip():
        return None
    try:
        return normalize_organize_phase(raw_phase)
    except ValueError:
        return None

def is_split_phase_active(
    *,
    organize_options: Optional[OrganizeOptions] = None,
    organize_phase: Optional[str] = None,
    tab_mode: Optional[str] = None,
) -> bool:
    """現在の実行コンテキストがコード分割フェーズに該当するか判定する。"""
    if organize_phase == ORGANIZE_PHASE_SPLIT:
        return True
    if organize_phase == ORGANIZE_PHASE_OTHER:
        return False
    if isinstance(tab_mode, str) and tab_mode.strip().lower() in _SPLIT_TAB_MODES:
        return True
    if isinstance(organize_options, OrganizeOptions):
        return bool(organize_options.allow_split and not organize_options.allows_reorganize)
    return False

def extract_split_target_paths(
    payload: Optional[Mapping[str, object]] = None,
    *,
    patch_text: str = "",
) -> List[str]:
    """ペイロードおよびパッチ本文から分割分析済みとして記録すべき対象ファイル一覧を抽出する。"""
    results: List[str] = []
    seen: Set[str] = set()

    def _add(raw_path: object) -> None:
        if not isinstance(raw_path, str):
            return
        cleaned = raw_path.strip().replace("\\", "/")
        if not cleaned or cleaned in seen:
            return
        seen.add(cleaned)
        results.append(cleaned)

    if isinstance(payload, Mapping):
        for key in ("target_file", "split_target_file", "file_path", "rel_path"):
            _add(payload.get(key))
        for list_key in ("target_files", "split_target_files"):
            raw_list = payload.get(list_key)
            if isinstance(raw_list, (list, tuple)):
                for item in raw_list:
                    _add(item)

    if isinstance(patch_text, str) and patch_text.strip():
        for patched in extract_target_files_from_patch_text(patch_text):
            _add(patched)

    return results

def mark_split_analyzed_files(
    project_root: Path,
    file_paths: Iterable[Union[Path, str]],
    *,
    output_dir: Optional[Path] = None,
) -> List[str]:
    """指定ファイル群の分割分析済みフラグを現在ハッシュ値と共に ai_meta キャッシュへ永続化する。"""
    store = SummaryCacheStore(project_root, output_dir)
    store.load()
    recorded: List[str] = []
    seen: Set[str] = set()
    for raw_path in file_paths:
        try:
            rel_path = store.normalize_rel_path(raw_path)
        except ValueError:
            continue
        if rel_path in seen:
            continue
        seen.add(rel_path)
        if store.mark_split_analyzed(rel_path, analyzed=True, save=False):
            recorded.append(rel_path)
    if recorded:
        store.save()
    return recorded

def record_split_analyzed_for_no_patch(
    bridge: Any,
    *,
    payload: Optional[Mapping[str, object]] = None,
    tab_mode: Optional[str] = None,
    organize_options: Optional[OrganizeOptions] = None,
    organize_phase: Optional[str] = None,
) -> List[str]:
    """分割不要（ノーパッチ完了等）と判断された対象ファイルに分析済みフラグを記録する。"""
    project_root = getattr(bridge, "project_root", None)
    if project_root is None:
        return []
    resolved_phase = organize_phase or extract_organize_phase_from_payload(payload)
    if not is_split_phase_active(
        organize_options=organize_options,
        organize_phase=resolved_phase,
        tab_mode=tab_mode,
    ):
        return []
    targets = extract_split_target_paths(payload)
    if not targets:
        return []
    try:
        return mark_split_analyzed_files(
            project_root,
            targets,
            output_dir=getattr(bridge, "output_dir", None),
        )
    except Exception:
        return []
