"""Module: @role: ai_meta内要約キャッシュの高速ハッシュ計算、永続化、差分分類およびクリーンアップを担当する。"""
from dataclasses import dataclass, field
from enum import Enum
import hashlib
import json
import math
import os
from pathlib import Path
import tempfile
import time
from typing import Any, Dict, Iterable, List, Mapping, Optional, Sequence, Set, Union

from ..meta_config import resolve_summary_cache_dir, resolve_summary_cache_file
from ..parsers.base_parser import DependencyEntry, RoleEntry

# JSパーサー出力最適化に伴い旧anonymousキャッシュを無効化するため更新
SUMMARY_CACHE_SCHEMA_VERSION = 2
HASH_CHUNK_SIZE = 65536
HASH_DIGEST_SIZE = 32

class FileDiffStatus(str, Enum):
    NEW = "new"
    MODIFIED = "modified"
    UNCHANGED = "unchanged"
    DELETED = "deleted"

def compute_bytes_hash(data: bytes, *, digest_size: int = HASH_DIGEST_SIZE) -> str:
    """バイト列のBLAKE2b高速ハッシュ(16進文字列)を算出する。"""
    return hashlib.blake2b(data, digest_size=digest_size).hexdigest()

def compute_file_hash(
    file_path: Path,
    *,
    chunk_size: int = HASH_CHUNK_SIZE,
    digest_size: int = HASH_DIGEST_SIZE,
) -> str:
    """チャンク読み込みによりファイルのBLAKE2b高速ハッシュ(16進文字列)を算出する。"""
    if chunk_size <= 0:
        raise ValueError(f"chunk_size must be positive: {chunk_size}")
    hasher = hashlib.blake2b(digest_size=digest_size)
    with open(file_path, "rb") as fp:
        while True:
            chunk = fp.read(chunk_size)
            if not chunk:
                break
            hasher.update(chunk)
    return hasher.hexdigest()

def compute_config_fingerprint(
    *,
    keep_functions: Iterable[str] = (),
    only_nodes: Iterable[str] = (),
    is_full_code: bool = False,
) -> str:
    """要約結果に影響する抽出設定の決定論的フィンガープリントを生成する。"""
    payload = {
        "is_full_code": bool(is_full_code),
        "keep_functions": sorted({str(item) for item in keep_functions}),
        "only_nodes": sorted({str(item) for item in only_nodes}),
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return compute_bytes_hash(encoded, digest_size=16)

def _optional_str_list(raw: Any) -> Optional[List[str]]:
    if raw is None:
        return None
    if isinstance(raw, list):
        return [str(item) for item in raw if item is not None]
    return None

def _str_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(item) for item in raw if item is not None]
    return []

def _safe_str(raw: Any, default: str = "") -> str:
    return raw if isinstance(raw, str) else default

def _safe_int(raw: Any, default: int = 0) -> int:
    if raw is None or isinstance(raw, bool):
        return default
    return int(raw)

def _safe_float(raw: Any, default: float = 0.0) -> float:
    if raw is None or isinstance(raw, bool):
        return default
    val = float(raw)
    return val if math.isfinite(val) else default

def _role_entry_to_dict(entry: RoleEntry) -> Dict[str, Any]:
    data: Dict[str, Any] = {
        "file_path": entry.file_path,
        "element_type": entry.element_type,
        "name": entry.name,
        "signature": entry.signature,
        "description": entry.description,
    }
    if entry.fields is not None:
        data["fields"] = list(entry.fields)
    if entry.enum_members is not None:
        data["enum_members"] = list(entry.enum_members)
    if entry.ui_handlers is not None:
        data["ui_handlers"] = list(entry.ui_handlers)
    if entry.raises is not None:
        data["raises"] = list(entry.raises)
    return data

def _role_entry_from_dict(raw: Mapping[str, Any]) -> RoleEntry:
    return RoleEntry(
        file_path=_safe_str(raw.get("file_path")),
        element_type=_safe_str(raw.get("element_type")),
        name=_safe_str(raw.get("name")),
        signature=_safe_str(raw.get("signature")),
        description=_safe_str(raw.get("description")),
        fields=_optional_str_list(raw.get("fields")),
        enum_members=_optional_str_list(raw.get("enum_members")),
        ui_handlers=_optional_str_list(raw.get("ui_handlers")),
        raises=_optional_str_list(raw.get("raises")),
    )

def _dependency_entry_to_dict(entry: DependencyEntry) -> Dict[str, Any]:
    return {
        "file_path": entry.file_path,
        "imported_modules": list(entry.imported_modules),
        "internal_imports": list(entry.internal_imports),
        "external_imports": list(entry.external_imports),
    }

def _dependency_entry_from_dict(raw: Mapping[str, Any]) -> DependencyEntry:
    return DependencyEntry(
        file_path=_safe_str(raw.get("file_path")),
        imported_modules=_str_list(raw.get("imported_modules")),
        internal_imports=_str_list(raw.get("internal_imports")),
        external_imports=_str_list(raw.get("external_imports")),
    )

@dataclass
class CachedFileSummary:
    """単一ファイルのハッシュ値・要約結果・トークン統計を保持するキャッシュエントリ。"""

    rel_path: str
    content_hash: str
    file_size: int = 0
    mtime_ns: int = 0
    config_fingerprint: str = ""
    is_binary: bool = False
    is_full_code: bool = False
    has_parser: bool = False
    skeleton_code: Optional[str] = None
    roles: List[RoleEntry] = field(default_factory=list)
    dependency: Optional[DependencyEntry] = None
    raw_chars: int = 0
    raw_tokens: int = 0
    skeleton_chars: int = 0
    skeleton_tokens: int = 0
    updated_at: float = 0.0
    split_analyzed: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return {
            "rel_path": self.rel_path,
            "content_hash": self.content_hash,
            "file_size": self.file_size,
            "mtime_ns": self.mtime_ns,
            "config_fingerprint": self.config_fingerprint,
            "is_binary": self.is_binary,
            "is_full_code": self.is_full_code,
            "has_parser": self.has_parser,
            "skeleton_code": self.skeleton_code,
            "roles": [_role_entry_to_dict(role) for role in self.roles],
            "dependency": _dependency_entry_to_dict(self.dependency) if self.dependency is not None else None,
            "raw_chars": self.raw_chars,
            "raw_tokens": self.raw_tokens,
            "skeleton_chars": self.skeleton_chars,
            "skeleton_tokens": self.skeleton_tokens,
            "updated_at": self.updated_at,
            "split_analyzed": self.split_analyzed,
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any], rel_path: Optional[str] = None) -> "CachedFileSummary":
        resolved_rel = rel_path if rel_path is not None else _safe_str(raw.get("rel_path"))
        raw_roles = raw.get("roles")
        roles: List[RoleEntry] = []
        if isinstance(raw_roles, list):
            for item in raw_roles:
                if isinstance(item, Mapping):
                    roles.append(_role_entry_from_dict(item))
        raw_dep = raw.get("dependency")
        dependency = _dependency_entry_from_dict(raw_dep) if isinstance(raw_dep, Mapping) else None
        raw_skeleton = raw.get("skeleton_code")
        return cls(
            rel_path=resolved_rel,
            content_hash=_safe_str(raw.get("content_hash")).strip(),
            file_size=_safe_int(raw.get("file_size")),
            mtime_ns=_safe_int(raw.get("mtime_ns")),
            config_fingerprint=_safe_str(raw.get("config_fingerprint")),
            is_binary=bool(raw.get("is_binary", False)),
            is_full_code=bool(raw.get("is_full_code", False)),
            has_parser=bool(raw.get("has_parser", False)),
            skeleton_code=raw_skeleton if isinstance(raw_skeleton, str) else None,
            roles=roles,
            dependency=dependency,
            raw_chars=_safe_int(raw.get("raw_chars")),
            raw_tokens=_safe_int(raw.get("raw_tokens")),
            skeleton_chars=_safe_int(raw.get("skeleton_chars")),
            skeleton_tokens=_safe_int(raw.get("skeleton_tokens")),
            updated_at=_safe_float(raw.get("updated_at")),
            split_analyzed=bool(raw.get("split_analyzed", False)),
        )

@dataclass
class CacheDiffResult:
    """ハッシュ比較による対象ファイルの差分分類結果を保持する。"""

    new_files: List[str] = field(default_factory=list)
    modified_files: List[str] = field(default_factory=list)
    unchanged_files: List[str] = field(default_factory=list)
    deleted_files: List[str] = field(default_factory=list)
    computed_hashes: Dict[str, str] = field(default_factory=dict)
    file_sizes: Dict[str, int] = field(default_factory=dict)
    mtime_ns_map: Dict[str, int] = field(default_factory=dict)

    @property
    def changed_files(self) -> List[str]:
        return [*self.new_files, *self.modified_files]

    @property
    def has_changes(self) -> bool:
        return bool(self.new_files or self.modified_files or self.deleted_files)

@dataclass
class SummaryCacheData:
    """要約キャッシュファイル全体の永続化構造を保持する。"""

    schema_version: int = SUMMARY_CACHE_SCHEMA_VERSION
    entries: Dict[str, CachedFileSummary] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "schema_version": self.schema_version,
            "entries": {
                rel_path: entry.to_dict()
                for rel_path, entry in sorted(self.entries.items())
            },
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> "SummaryCacheData":
        version = raw.get("schema_version")
        if isinstance(version, bool) or version != SUMMARY_CACHE_SCHEMA_VERSION:
            return cls()
        raw_entries = raw.get("entries")
        entries: Dict[str, CachedFileSummary] = {}
        if isinstance(raw_entries, Mapping):
            for rel_path, item in raw_entries.items():
                if not isinstance(rel_path, str) or not rel_path or not isinstance(item, Mapping):
                    continue
                try:
                    entry = CachedFileSummary.from_dict(item, rel_path=rel_path)
                except (TypeError, ValueError, OverflowError):
                    continue
                if entry.rel_path and entry.content_hash:
                    entries[rel_path] = entry
        return cls(schema_version=SUMMARY_CACHE_SCHEMA_VERSION, entries=entries)

class SummaryCacheStore:
    """要約キャッシュの読込・原子的保存・ハッシュ差分分類・不要エントリ整理を管理する。"""

    def __init__(
        self,
        project_root: Path,
        output_dir: Optional[Path] = None,
        *,
        cache_file: Optional[Path] = None,
    ) -> None:
        self.project_root = project_root
        self.output_dir = output_dir
        if cache_file is not None:
            self.cache_file = cache_file
            self.cache_dir = cache_file.parent
        else:
            self.cache_dir = resolve_summary_cache_dir(project_root, output_dir)
            self.cache_file = resolve_summary_cache_file(project_root, output_dir)
        self.data = SummaryCacheData()

    def normalize_rel_path(self, file_path: Union[Path, str]) -> str:
        """ファイルパスをプロジェクトルート基準のPOSIX相対パスへ正規化する。"""
        if isinstance(file_path, str):
            raw_str = file_path.strip().replace("\\", "/")
            if not raw_str:
                raise ValueError("Path must not be empty")
            candidate = Path(raw_str)
        else:
            candidate = file_path

        rel_posix: Optional[str] = None
        try:
            rel_posix = candidate.relative_to(self.project_root).as_posix()
        except ValueError:
            pass

        if rel_posix is None:
            resolved_root = self.project_root.resolve()
            anchored = candidate if candidate.is_absolute() else (self.project_root / candidate)
            try:
                rel_posix = anchored.resolve().relative_to(resolved_root).as_posix()
            except (OSError, ValueError) as exc:
                raise ValueError(f"Path is outside project root: {candidate}") from exc

        if not rel_posix or rel_posix == ".":
            raise ValueError(f"Path must point to a file within project root: {candidate}")
        return rel_posix

    def load(self) -> SummaryCacheData:
        """キャッシュファイルから要約データを安全に読み込む。"""
        if not self.cache_file.is_file():
            self.data = SummaryCacheData()
            return self.data

        try:
            content = self.cache_file.read_text(encoding="utf-8")
            raw = json.loads(content)
        except (OSError, UnicodeDecodeError, json.JSONDecodeError):
            self.data = SummaryCacheData()
            return self.data

        if not isinstance(raw, Mapping):
            self.data = SummaryCacheData()
            return self.data

        self.data = SummaryCacheData.from_dict(raw)
        return self.data

    def save(self, data: Optional[SummaryCacheData] = None) -> Path:
        """要約キャッシュを同一ディレクトリ経由の一時ファイル置換で原子的に永続化する。"""
        target_data = data if data is not None else self.data
        self.data = target_data
        target_dir = self.cache_file.parent
        target_dir.mkdir(parents=True, exist_ok=True)
        serialized = json.dumps(target_data.to_dict(), indent=2, ensure_ascii=False) + "\n"

        tmp_path: Optional[Path] = None
        try:
            # なぜ必要か: 書き込み中断によるキャッシュJSONの破損を防止するため
            with tempfile.NamedTemporaryFile(
                mode="w",
                encoding="utf-8",
                newline="\n",
                dir=target_dir,
                prefix=".tmp_summary_cache_",
                suffix=".json",
                delete=False,
            ) as tmp_fp:
                tmp_fp.write(serialized)
                tmp_path = Path(tmp_fp.name)
            os.replace(tmp_path, self.cache_file)
            return self.cache_file
        except Exception:
            if tmp_path is not None and tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass
            raise

    def classify_files(
        self,
        target_files: Sequence[Path],
        *,
        config_fingerprints: Optional[Mapping[str, str]] = None,
        cache_data: Optional[SummaryCacheData] = None,
        force_rebuild: bool = False,
    ) -> CacheDiffResult:
        """対象ファイルのハッシュ比較を行い、新規・変更・未変更・削除に分類する。"""
        source_data = cache_data if cache_data is not None else self.data
        result = CacheDiffResult()
        active_rel_paths: Set[str] = set()

        for src_file in target_files:
            rel_path = self.normalize_rel_path(src_file)
            if rel_path in active_rel_paths:
                continue
            active_rel_paths.add(rel_path)

            resolved_src = src_file if src_file.is_absolute() else (self.project_root / rel_path)
            try:
                stat_res = resolved_src.stat()
                result.file_sizes[rel_path] = stat_res.st_size
                result.mtime_ns_map[rel_path] = stat_res.st_mtime_ns
                current_hash = compute_file_hash(resolved_src)
                result.computed_hashes[rel_path] = current_hash
            except OSError:
                if rel_path in source_data.entries:
                    result.modified_files.append(rel_path)
                else:
                    result.new_files.append(rel_path)
                continue

            cached_entry = source_data.entries.get(rel_path)
            if cached_entry is None:
                result.new_files.append(rel_path)
                continue

            expected_fp = (
                config_fingerprints.get(rel_path, "")
                if config_fingerprints is not None
                else cached_entry.config_fingerprint
            )
            if (
                force_rebuild
                or cached_entry.content_hash != current_hash
                or cached_entry.config_fingerprint != expected_fp
            ):
                result.modified_files.append(rel_path)
            else:
                result.unchanged_files.append(rel_path)

        for cached_rel in sorted(source_data.entries.keys()):
            if cached_rel not in active_rel_paths:
                result.deleted_files.append(cached_rel)

        return result

    def upsert_entry(
        self,
        entry: CachedFileSummary,
        *,
        data: Optional[SummaryCacheData] = None,
    ) -> None:
        """単一ファイルの要約キャッシュエントリを登録または更新する。"""
        normalized_rel = self.normalize_rel_path(entry.rel_path)
        entry.rel_path = normalized_rel
        target_data = data if data is not None else self.data
        if entry.updated_at <= 0.0:
            entry.updated_at = time.time()
        target_data.entries[normalized_rel] = entry

    def cleanup_deleted(
        self,
        active_rel_paths: Iterable[str],
        *,
        data: Optional[SummaryCacheData] = None,
    ) -> List[str]:
        """存在しなくなったファイルの不要キャッシュエントリを削除し、削除キー一覧を返す。"""
        target_data = data if data is not None else self.data
        active_set = set(active_rel_paths)
        removed = sorted(rel_path for rel_path in target_data.entries if rel_path not in active_set)
        for rel_path in removed:
            target_data.entries.pop(rel_path, None)
        return removed

    def is_split_analyzed(
        self,
        file_path: Union[Path, str],
        *,
        data: Optional[SummaryCacheData] = None,
        verify_hash: bool = True,
    ) -> bool:
        """指定ファイルが現行内容のハッシュ値で分割分析済みかを判定する。"""
        target_data = data if data is not None else self.data
        try:
            rel_path = self.normalize_rel_path(file_path)
        except ValueError:
            return False

        entry = target_data.entries.get(rel_path)
        if entry is None or not entry.split_analyzed or not entry.content_hash:
            return False

        if not verify_hash:
            return True

        resolved_src = (
            file_path
            if isinstance(file_path, Path) and file_path.is_absolute()
            else (self.project_root / rel_path)
        )
        try:
            current_hash = compute_file_hash(resolved_src)
        except OSError:
            return False
        return current_hash == entry.content_hash

    def mark_split_analyzed(
        self,
        file_path: Union[Path, str],
        *,
        analyzed: bool = True,
        content_hash: Optional[str] = None,
        data: Optional[SummaryCacheData] = None,
        save: bool = False,
    ) -> bool:
        """指定ファイルの分割分析済みフラグを現在ハッシュ値と共に記録・更新する。"""
        target_data = data if data is not None else self.data
        try:
            rel_path = self.normalize_rel_path(file_path)
        except ValueError:
            return False

        resolved_src = (
            file_path
            if isinstance(file_path, Path) and file_path.is_absolute()
            else (self.project_root / rel_path)
        )
        resolved_hash = content_hash.strip() if isinstance(content_hash, str) else None
        file_size: Optional[int] = None
        mtime_ns: Optional[int] = None
        if not resolved_hash:
            try:
                stat_res = resolved_src.stat()
                file_size = stat_res.st_size
                mtime_ns = stat_res.st_mtime_ns
                resolved_hash = compute_file_hash(resolved_src)
            except OSError:
                resolved_hash = None

        if analyzed and not resolved_hash:
            return False

        entry = target_data.entries.get(rel_path)
        if entry is None:
            if not analyzed or not resolved_hash:
                return False
            target_data.entries[rel_path] = CachedFileSummary(
                rel_path=rel_path,
                content_hash=resolved_hash,
                file_size=file_size or 0,
                mtime_ns=mtime_ns or 0,
                updated_at=time.time(),
                split_analyzed=True,
            )
        else:
            if resolved_hash and resolved_hash != entry.content_hash:
                # ハッシュ更新時に旧スケルトンが未変更扱いになるのを防ぐため再解析を強制する
                entry.content_hash = resolved_hash
                entry.config_fingerprint = ""
                entry.is_binary = False
                entry.skeleton_code = None
                entry.roles = []
                entry.dependency = None
            if file_size is not None:
                entry.file_size = file_size
            if mtime_ns is not None:
                entry.mtime_ns = mtime_ns
            entry.split_analyzed = bool(analyzed)
            entry.updated_at = time.time()

        if save:
            self.save(target_data)
        return True

    def invalidate_split_analyzed(
        self,
        file_paths: Iterable[Union[Path, str]],
        *,
        data: Optional[SummaryCacheData] = None,
        force: bool = False,
        save: bool = True,
    ) -> List[str]:
        """変更・削除でハッシュ値が変化したファイルの分割分析済みフラグをリセットする。"""
        target_data = data if data is not None else self.data
        invalidated: List[str] = []
        seen: Set[str] = set()

        for file_path in file_paths:
            try:
                rel_path = self.normalize_rel_path(file_path)
            except ValueError:
                continue
            if rel_path in seen:
                continue
            seen.add(rel_path)

            entry = target_data.entries.get(rel_path)
            if entry is None or not entry.split_analyzed:
                continue

            should_reset = force
            if not should_reset:
                resolved_src = (
                    file_path
                    if isinstance(file_path, Path) and file_path.is_absolute()
                    else (self.project_root / rel_path)
                )
                try:
                    current_hash = compute_file_hash(resolved_src)
                    should_reset = current_hash != entry.content_hash
                except OSError:
                    should_reset = True

            if should_reset:
                entry.split_analyzed = False
                entry.updated_at = time.time()
                invalidated.append(rel_path)

        if invalidated and save:
            self.save(target_data)
        return invalidated

    def clear(self) -> bool:
        """メモリ上および永続化済みの要約キャッシュをすべて消去する。"""
        self.data = SummaryCacheData()
        if self.cache_file.exists():
            try:
                self.cache_file.unlink()
                return True
            except OSError:
                return False
        return False
