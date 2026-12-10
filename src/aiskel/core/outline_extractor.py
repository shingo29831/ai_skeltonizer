"""Module: @role: ディレクトリ・ファイル単位の1行役割要約と公開シグネチャ一覧を省トークン形式で抽出する。"""

import ast
from collections import deque
from dataclasses import dataclass, field
from enum import Enum
import fnmatch
from pathlib import Path
import re
from typing import Deque, Dict, List, Optional, Sequence, Set, Tuple, Union

from ..parsers.base_parser import BaseParser, RoleEntry
from ..parsers.language_detector import get_parser_for_file
from ..parsers.python_parser import PythonParser
from .scanner import get_target_files
from .summary_cache import CachedFileSummary, SummaryCacheStore, compute_file_hash

DEFAULT_MAX_FILES = 200
DEFAULT_MAX_ROLE_CHARS = 100
DEFAULT_MAX_SIGNATURE_CHARS = 120
DEFAULT_MAX_METHODS_PER_CLASS = 30
AUTO_COMPACT_FILE_THRESHOLD = 10
COMPACT_MAX_ROLE_CHARS = 80
COMPACT_MAX_PARAMS = 3
COMPACT_MAX_METHODS = 12
BINARY_SNIFF_BYTES = 8192
HEADER_SNIFF_BYTES = 2048

_PYTHON_EXTENSIONS = frozenset({".py", ".pyi"})
_CRITICAL_DECORATORS = frozenset({"property", "classmethod", "staticmethod", "abstractmethod"})
_CLASS_LIKE_ELEMENT_TYPES = frozenset(
    {"Class", "Struct", "Enum", "Protocol", "Actor", "Extension", "Interface"}
)
_METHOD_LIKE_ELEMENT_TYPES = frozenset(
    {"Method", "Constructor", "Destructor", "Property", "Subscript"}
)
_ROLE_PREFIX_RE = re.compile(
    r"^(?:(?:\*\*\[(?:Role|AI|Rule)\]\*\*|(?:Module|Class|Function)\b\s*:?\s*"
    r"|@role\b\s*:?|Role\b\s*:?|AI\b\s*:?|Rule\b\s*:?|Comment\b\s*:?)\s*)+",
    flags=re.IGNORECASE,
)
_INLINE_ROLE_RE = re.compile(r"@role\b\s*:?\s*(.+)", flags=re.IGNORECASE)
_PRIVATE_MODIFIER_RE = re.compile(
    r"^(?:(?:static|final|override|mutating|nonmutating|async|readonly|abstract|virtual|extern|inline)\s+)*"
    r"(?:private|fileprivate)\b"
)
_IGNORED_HEADER_RE = re.compile(
    r"^(?:#!|-\*-|coding[:=]|copyright\b|spdx-license-identifier|license\b|"
    r"eslint-|prettier-|@ts-|ts-|use strict|pragma\b|type:\s*ignore)",
    flags=re.IGNORECASE,
)
_SYMBOL_SPLIT_RE = re.compile(r"\.|::")
_GLOB_CHARS = frozenset("*?[")

TargetInput = Optional[Union[str, Path, Sequence[Union[str, Path]]]]

class SymbolKind(str, Enum):
    """アウトライン出力におけるシンボル種別を表す列挙型。"""

    CLASS = "Class"
    FUNCTION = "Function"
    METHOD = "Method"

@dataclass
class OutlineSymbol:
    """アウトライン出力用のクラス・関数・メソッド表現。"""

    kind: str  # SymbolKind ("Class", "Function", "Method")
    name: str
    signature: str
    is_private: bool = False
    enum_members: List[str] = field(default_factory=list)
    methods: List["OutlineSymbol"] = field(default_factory=list)

@dataclass
class FileOutline:
    """単一ファイルの1行役割要約および公開/非公開シンボル一覧。"""

    file_path: str
    role: str = ""
    classes: List[OutlineSymbol] = field(default_factory=list)
    functions: List[OutlineSymbol] = field(default_factory=list)
    has_parser: bool = False
    from_cache: bool = False

@dataclass
class OutlineResult:
    """ディレクトリまたはファイル単位のアウトライン抽出結果。"""

    target: str
    files: List[FileOutline] = field(default_factory=list)
    include_private: bool = False
    total_matched_files: int = 0
    truncated: bool = False
    cache_hits: int = 0
    parsed_files: int = 0

def _is_binary_file(file_path: Path) -> bool:
    try:
        with open(file_path, "rb") as fp:
            chunk = fp.read(BINARY_SNIFF_BYTES)
        return b"\x00" in chunk
    except OSError:
        return True

def _resolve_parser(abs_path: Path) -> Optional[BaseParser]:
    parser = get_parser_for_file(abs_path)
    if parser is None and abs_path.suffix.lower() == ".pyi":
        return PythonParser()
    return parser

def _truncate_text(text: str, max_chars: int) -> str:
    if max_chars <= 0 or len(text) <= max_chars:
        return text
    if max_chars <= 3:
        return text[:max_chars]
    return text[: max_chars - 3].rstrip() + "..."

def _normalize_single_line(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()

def _clean_role_description(raw: str, max_chars: int = DEFAULT_MAX_ROLE_CHARS) -> str:
    if not raw:
        return ""
    stripped = raw.strip()
    if not stripped or stripped.startswith("(Auto)") or stripped == "(役割記述なし)":
        return ""
    first_line = ""
    for line in stripped.splitlines():
        candidate = line.strip()
        if candidate:
            first_line = candidate
            break
    cleaned = _ROLE_PREFIX_RE.sub("", first_line).strip()
    cleaned = _normalize_single_line(cleaned)
    return _truncate_text(cleaned, max_chars) if cleaned else ""

def _extract_header_comment_role(file_path: Path, source_code: Optional[str] = None) -> str:
    """Moduleエントリ未生成の言語向けに先頭コメントから1行要約を軽量抽出する。"""
    if source_code is not None:
        text = source_code[:HEADER_SNIFF_BYTES].lstrip("\ufeff")
    else:
        try:
            with open(file_path, "rb") as fp:
                raw = fp.read(HEADER_SNIFF_BYTES)
            if b"\x00" in raw:
                return ""
            text = raw.decode("utf-8-sig", errors="replace")
        except OSError:
            return ""

    candidates: List[str] = []
    in_block = False
    for raw_line in text.splitlines()[:25]:
        line = raw_line.strip()
        if not line:
            if candidates:
                break
            continue
        if in_block:
            if "*/" in line:
                line = line.split("*/", 1)[0]
                in_block = False
            cleaned = line.lstrip("*").strip()
            if cleaned and not _IGNORED_HEADER_RE.match(cleaned):
                candidates.append(cleaned)
            continue
        if line.startswith("#!"):
            continue
        if line.startswith(("/**", "/*")):
            body = line[3:] if line.startswith("/**") else line[2:]
            if "*/" in body:
                body = body.split("*/", 1)[0]
            else:
                in_block = True
            cleaned = body.lstrip("*").strip()
            if cleaned and not _IGNORED_HEADER_RE.match(cleaned):
                candidates.append(cleaned)
            continue
        if line.startswith(("//", "#")):
            cleaned = line.lstrip("/#").strip()
            if cleaned and not _IGNORED_HEADER_RE.match(cleaned):
                candidates.append(cleaned)
            continue
        if line in ('"use strict";', "'use strict';"):
            continue
        break

    # @role明記行を最優先し、無ければ定型ディレクティブ以外の最初の説明行を採用
    for item in candidates:
        role_match = _INLINE_ROLE_RE.search(item)
        if role_match:
            role = _clean_role_description(role_match.group(1))
            if role:
                return role
    for item in candidates:
        role = _clean_role_description(item)
        if role:
            return role
    return ""

def _skip_leading_decorators(signature: str) -> str:
    idx = 0
    length = len(signature)
    while idx < length:
        while idx < length and signature[idx].isspace():
            idx += 1
        if idx >= length or signature[idx] != "@":
            break
        idx += 1
        while idx < length and not signature[idx].isspace() and signature[idx] != "(":
            idx += 1
        if idx < length and signature[idx] == "(":
            depth = 0
            quote: Optional[str] = None
            escaped = False
            while idx < length:
                ch = signature[idx]
                idx += 1
                if quote is not None:
                    if escaped:
                        escaped = False
                    elif ch == "\\":
                        escaped = True
                    elif ch == quote:
                        quote = None
                    continue
                if ch in ("'", '"'):
                    quote = ch
                elif ch == "(":
                    depth += 1
                elif ch == ")":
                    depth -= 1
                    if depth == 0:
                        break
    return signature[idx:].lstrip()

def _is_private_symbol(name: str, signature: str = "") -> bool:
    parts = [p for p in _SYMBOL_SPLIT_RE.split(name) if p]
    if not parts:
        return False
    for parent in parts[:-1]:
        if parent.startswith(("_", "#")):
            return True
    leaf = parts[-1]
    if leaf.startswith("#"):
        return True
    if leaf.startswith("_") and leaf != "__init__":
        return True
    if signature:
        # 引数名との誤一致を避けるためデコレータ除去後の引数前ヘッダのみ照合
        sig_head = _skip_leading_decorators(signature.strip()).split("(", 1)[0]
        if _PRIVATE_MODIFIER_RE.match(sig_head):
            return True
    return False

def _format_ast_function_signature(node: Union[ast.FunctionDef, ast.AsyncFunctionDef]) -> str:
    try:
        args_str = ast.unparse(node.args)
        returns_str = f" -> {ast.unparse(node.returns)}" if node.returns else ""
        prefix = "async def " if isinstance(node, ast.AsyncFunctionDef) else "def "
        decs: List[str] = []
        for dec in node.decorator_list:
            try:
                dec_name = ast.unparse(dec)
                if dec_name.split(".")[-1] in _CRITICAL_DECORATORS:
                    decs.append(f"@{dec_name} ")
            except Exception:
                continue
        return f"{''.join(decs)}{prefix}{node.name}({args_str}){returns_str}"
    except Exception:
        return f"def {node.name}(...)"

def _format_ast_class_signature(node: ast.ClassDef) -> str:
    bases: List[str] = []
    for base in node.bases:
        try:
            bases.append(ast.unparse(base))
        except Exception:
            continue
    bases_str = f"({', '.join(bases)})" if bases else ""
    return f"class {node.name}{bases_str}:"

def _augment_python_private_roles(
    source_code: str,
    rel_path: str,
    base_roles: List[RoleEntry],
) -> List[RoleEntry]:
    """既存の公開RoleEntryを活かしつつ、Python ASTからプライベート定義を定義順で補完する。"""
    try:
        tree = ast.parse(source_code)
    except SyntaxError:
        return base_roles

    # @property + setter や @overload 等の同名定義を保持するためFIFOキューで管理
    existing_queues: Dict[Tuple[str, str], Deque[RoleEntry]] = {}
    merged: List[RoleEntry] = []
    for entry in base_roles:
        if entry.element_type in ("Module", "Constant"):
            merged.append(entry)
        else:
            existing_queues.setdefault((entry.element_type, entry.name), deque()).append(entry)

    def pop_existing(key: Tuple[str, str]) -> Optional[RoleEntry]:
        queue = existing_queues.get(key)
        return queue.popleft() if queue else None

    for node in tree.body:
        if isinstance(node, ast.ClassDef):
            cls_entry = pop_existing(("Class", node.name))
            if cls_entry is None:
                cls_entry = RoleEntry(
                    file_path=rel_path,
                    element_type="Class",
                    name=node.name,
                    signature=_format_ast_class_signature(node),
                    description="",
                )
            merged.append(cls_entry)

            for sub in node.body:
                if isinstance(sub, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    method_name = f"{node.name}.{sub.name}"
                    method_entry = pop_existing(("Method", method_name))
                    if method_entry is None:
                        method_entry = RoleEntry(
                            file_path=rel_path,
                            element_type="Method",
                            name=method_name,
                            signature=_format_ast_function_signature(sub),
                            description="",
                        )
                    merged.append(method_entry)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            fn_entry = pop_existing(("Function", node.name))
            if fn_entry is None:
                fn_entry = RoleEntry(
                    file_path=rel_path,
                    element_type="Function",
                    name=node.name,
                    signature=_format_ast_function_signature(node),
                    description="",
                )
            merged.append(fn_entry)

    for queue in existing_queues.values():
        merged.extend(queue)
    return merged

def _split_method_owner(qualified_name: str) -> Tuple[str, str]:
    if "." in qualified_name:
        owner, member = qualified_name.rsplit(".", 1)
        return owner, member
    if "::" in qualified_name:
        owner, member = qualified_name.rsplit("::", 1)
        return owner, member
    return "", qualified_name

def _roles_to_file_outline(
    rel_path: str,
    roles: Sequence[RoleEntry],
    *,
    include_private: bool,
    has_parser: bool,
    from_cache: bool,
    fallback_role: str = "",
) -> FileOutline:
    role_desc = ""
    for entry in roles:
        if entry.element_type == "Module" and entry.description:
            role_desc = _clean_role_description(entry.description)
            if role_desc:
                break
    if not role_desc and fallback_role:
        role_desc = fallback_role

    classes_by_name: Dict[str, OutlineSymbol] = {}
    class_order: List[str] = []
    functions: List[OutlineSymbol] = []

    for entry in roles:
        if entry.element_type in ("Module", "Constant"):
            continue
        is_priv = _is_private_symbol(entry.name, entry.signature)
        if is_priv and not include_private:
            continue

        norm_sig = _normalize_single_line(entry.signature)
        if entry.element_type in _CLASS_LIKE_ELEMENT_TYPES:
            if entry.name not in classes_by_name:
                classes_by_name[entry.name] = OutlineSymbol(
                    kind=SymbolKind.CLASS.value,
                    name=entry.name,
                    signature=norm_sig or f"class {entry.name}:",
                    is_private=is_priv,
                    enum_members=list(entry.enum_members or []),
                )
                class_order.append(entry.name)
        elif entry.element_type in _METHOD_LIKE_ELEMENT_TYPES:
            class_name, method_name = _split_method_owner(entry.name)
            if not class_name:
                functions.append(
                    OutlineSymbol(
                        kind=SymbolKind.FUNCTION.value,
                        name=method_name,
                        signature=norm_sig or f"{method_name}()",
                        is_private=is_priv,
                    )
                )
                continue
            if class_name not in classes_by_name:
                cls_priv = _is_private_symbol(class_name)
                if cls_priv and not include_private:
                    continue
                classes_by_name[class_name] = OutlineSymbol(
                    kind=SymbolKind.CLASS.value,
                    name=class_name,
                    signature=f"class {class_name}:",
                    is_private=cls_priv,
                )
                class_order.append(class_name)
            classes_by_name[class_name].methods.append(
                OutlineSymbol(
                    kind=SymbolKind.METHOD.value,
                    name=method_name,
                    signature=norm_sig or f"{method_name}()",
                    is_private=is_priv,
                )
            )
        elif entry.element_type == "Function":
            functions.append(
                OutlineSymbol(
                    kind=SymbolKind.FUNCTION.value,
                    name=entry.name,
                    signature=norm_sig or f"{entry.name}()",
                    is_private=is_priv,
                )
            )

    return FileOutline(
        file_path=rel_path,
        role=role_desc,
        classes=[classes_by_name[name] for name in class_order],
        functions=functions,
        has_parser=has_parser,
        from_cache=from_cache,
    )

def _normalize_target_list(target: TargetInput) -> List[str]:
    if target is None:
        return []
    if isinstance(target, (str, Path)):
        raw_items: Sequence[Union[str, Path]] = [target]
    else:
        raw_items = target
    cleaned: List[str] = []
    for item in raw_items:
        text = str(item).strip()
        if text:
            cleaned.append(text)
    return cleaned

def _strip_leading_dot_slash(pattern: str) -> str:
    result = pattern
    while result.startswith("./"):
        result = result[2:]
    return result.lstrip("/")

def _matches_glob_pattern(rel_path: str, pattern: str) -> bool:
    if fnmatch.fnmatchcase(rel_path, pattern):
        return True
    # ** が0階層ディレクトリにも一致するよう補完
    if "/**/" in pattern and fnmatch.fnmatchcase(rel_path, pattern.replace("/**/", "/")):
        return True
    if pattern.startswith("**/") and fnmatch.fnmatchcase(rel_path, pattern[3:]):
        return True
    return False

def _to_rel_posix(root: Path, candidate: Path) -> str:
    anchored = candidate if candidate.is_absolute() else (root / candidate)
    resolved = anchored.resolve()
    try:
        rel = resolved.relative_to(root).as_posix()
    except ValueError as exc:
        raise ValueError(f"Target path is outside project root: {candidate}") from exc
    return "" if rel == "." else rel

def _resolve_target_entries(
    root: Path,
    targets: Sequence[str],
    target_files: Optional[Sequence[Path]],
) -> Tuple[str, List[Tuple[str, Path]]]:
    all_entries_cache: Optional[List[Tuple[str, Path]]] = None

    def get_all_entries() -> List[Tuple[str, Path]]:
        nonlocal all_entries_cache
        if all_entries_cache is not None:
            return all_entries_cache
        files = list(target_files) if target_files is not None else get_target_files(root)
        entries: List[Tuple[str, Path]] = []
        seen: Set[str] = set()
        for file_path in files:
            anchored = file_path if file_path.is_absolute() else (root / file_path)
            try:
                rel = anchored.resolve().relative_to(root).as_posix()
            except (OSError, ValueError):
                continue
            if rel in seen or rel == ".":
                continue
            seen.add(rel)
            entries.append((rel, anchored.resolve()))
        entries.sort(key=lambda item: item[0])
        all_entries_cache = entries
        return entries

    normalized_targets = [t.replace("\\", "/").strip() for t in targets]
    if not normalized_targets or normalized_targets == ["."]:
        return ".", get_all_entries()

    selected: Dict[str, Path] = {}
    display_labels: List[str] = []

    for raw_target in normalized_targets:
        has_glob = any(ch in raw_target for ch in _GLOB_CHARS)
        is_existing_literal = False
        if has_glob and "*" not in raw_target and "?" not in raw_target:
            # [id].tsx 等の実在パスをglob誤解釈しないようリテラル存在を優先
            try:
                lit_rel = _to_rel_posix(root, Path(raw_target))
                lit_abs = root if not lit_rel else (root / lit_rel).resolve()
                is_existing_literal = lit_abs.exists()
            except ValueError:
                is_existing_literal = False

        if has_glob and not is_existing_literal:
            pattern = _strip_leading_dot_slash(raw_target)
            display_labels.append(pattern)
            for rel, abs_path in get_all_entries():
                if _matches_glob_pattern(rel, pattern):
                    selected[rel] = abs_path
            continue

        rel_target = _to_rel_posix(root, Path(raw_target))
        if not rel_target:
            display_labels.append(".")
            for rel, abs_path in get_all_entries():
                selected[rel] = abs_path
            continue

        display_labels.append(rel_target)
        abs_target = (root / rel_target).resolve()

        if target_files is None and abs_target.is_file():
            # 単一ファイル直接指定時は全ファイル走査を省いて高速化
            selected[rel_target] = abs_target
            continue

        matched_any = False
        prefix = f"{rel_target}/"
        for rel, abs_path in get_all_entries():
            if rel == rel_target or rel.startswith(prefix):
                selected[rel] = abs_path
                matched_any = True

        if not matched_any and not abs_target.exists():
            raise FileNotFoundError(f"Target path not found: {raw_target}")

    label = ", ".join(display_labels) if display_labels else "."
    return label, sorted(selected.items(), key=lambda item: item[0])

def _can_use_cached_entry(
    entry: Optional[CachedFileSummary],
    abs_path: Path,
    *,
    include_private: bool,
    expected_has_parser: bool,
) -> bool:
    if entry is None or not entry.content_hash:
        return False
    # .pyi や新規追加パーサー等でキャッシュと解析能力が異なる場合は再解析へ回す
    if entry.has_parser != expected_has_parser:
        return False
    # PythonのSummaryCacheにはプライベートシンボルが未収録のためAST再抽出へ回す
    if include_private and abs_path.suffix.lower() in _PYTHON_EXTENSIONS:
        return False
    try:
        current_hash = compute_file_hash(abs_path)
    except OSError:
        return False
    return current_hash == entry.content_hash

def _extract_single_file_outline(
    rel_path: str,
    abs_path: Path,
    *,
    include_private: bool,
    cached_entry: Optional[CachedFileSummary],
) -> Optional[FileOutline]:
    if (cached_entry is not None and cached_entry.is_binary) or _is_binary_file(abs_path):
        return None

    parser = _resolve_parser(abs_path)
    has_parser = parser is not None
    if _can_use_cached_entry(
        cached_entry,
        abs_path,
        include_private=include_private,
        expected_has_parser=has_parser,
    ):
        assert cached_entry is not None
        has_module_role = any(
            e.element_type == "Module" and _clean_role_description(e.description)
            for e in cached_entry.roles
        )
        fallback_role = "" if has_module_role else _extract_header_comment_role(abs_path)
        return _roles_to_file_outline(
            rel_path,
            cached_entry.roles,
            include_private=include_private,
            has_parser=cached_entry.has_parser,
            from_cache=True,
            fallback_role=fallback_role,
        )

    try:
        source_code = abs_path.read_text(encoding="utf-8-sig", errors="replace")
    except OSError:
        return None

    roles: List[RoleEntry] = []
    ext = abs_path.suffix.lower()
    if parser is not None:
        try:
            _, roles, _ = parser.parse_and_process(source_code, rel_path, set(), set())
        except Exception:
            roles = []
        if include_private and ext in _PYTHON_EXTENSIONS:
            roles = _augment_python_private_roles(source_code, rel_path, roles)

    has_module_role = any(
        e.element_type == "Module" and _clean_role_description(e.description)
        for e in roles
    )
    fallback_role = "" if has_module_role else _extract_header_comment_role(abs_path, source_code)
    return _roles_to_file_outline(
        rel_path,
        roles,
        include_private=include_private,
        has_parser=has_parser,
        from_cache=False,
        fallback_role=fallback_role,
    )

def extract_outline(
    project_root: Path,
    target: TargetInput = None,
    *,
    include_private: bool = False,
    use_cache: bool = True,
    max_files: Optional[int] = DEFAULT_MAX_FILES,
    target_files: Optional[Sequence[Path]] = None,
    output_dir: Optional[Path] = None,
    cache_file: Optional[Path] = None,
) -> OutlineResult:
    """ディレクトリまたはファイル単位で1行役割要約とシンボルアウトラインを抽出する。"""
    root = project_root.resolve()
    target_list = _normalize_target_list(target)
    target_label, matched_entries = _resolve_target_entries(root, target_list, target_files)

    total_matched = len(matched_entries)
    limit = None if max_files is None else max(1, max_files)

    cache_entries: Dict[str, CachedFileSummary] = {}
    if use_cache and matched_entries:
        store = SummaryCacheStore(root, output_dir=output_dir, cache_file=cache_file)
        cache_entries = store.load().entries

    file_outlines: List[FileOutline] = []
    cache_hits = 0
    parsed_files = 0
    truncated = False

    for idx, (rel_path, abs_path) in enumerate(matched_entries):
        if limit is not None and len(file_outlines) >= limit:
            # バイナリ除外後の実対象が残存する場合のみtruncatedとする
            if any(not _is_binary_file(rem_abs) for _, rem_abs in matched_entries[idx:]):
                truncated = True
            break
        outline = _extract_single_file_outline(
            rel_path,
            abs_path,
            include_private=include_private,
            cached_entry=cache_entries.get(rel_path),
        )
        if outline is None:
            continue
        file_outlines.append(outline)
        if outline.from_cache:
            cache_hits += 1
        else:
            parsed_files += 1

    return OutlineResult(
        target=target_label,
        files=file_outlines,
        include_private=include_private,
        total_matched_files=total_matched,
        truncated=truncated,
        cache_hits=cache_hits,
        parsed_files=parsed_files,
    )

def _split_top_level_params(params_text: str) -> List[str]:
    parts: List[str] = []
    buf: List[str] = []
    depth = 0
    quote: Optional[str] = None
    escaped = False
    prev_ch = ""

    for ch in params_text:
        if quote is not None:
            buf.append(ch)
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            prev_ch = ch
            continue

        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
        elif ch in "([{<":
            depth += 1
            buf.append(ch)
        elif ch in ")]}>":
            # => / -> アロー演算子でジェネリクスネスト深度が崩れるのを防止
            if not (ch == ">" and prev_ch in ("=", "-")):
                depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == "," and depth == 0:
            item = "".join(buf).strip()
            if item:
                parts.append(item)
            buf = []
        else:
            buf.append(ch)
        prev_ch = ch

    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)
    return parts

def _extract_param_names(signature: str) -> Optional[List[str]]:
    body = _skip_leading_decorators(signature.strip())
    open_idx = body.find("(")
    if open_idx < 0:
        return None
    depth = 0
    close_idx = -1
    quote: Optional[str] = None
    escaped = False
    for idx in range(open_idx, len(body)):
        ch = body[idx]
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
        elif ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
            if depth == 0:
                close_idx = idx
                break
    if close_idx < 0:
        return None

    inner = body[open_idx + 1 : close_idx].strip()
    if not inner:
        return []

    names: List[str] = []
    for raw_param in _split_top_level_params(inner):
        if raw_param in ("*", "/"):
            continue
        # デフォルト値と後置型注釈(: Type)を除去して識別子のみ抽出
        before_default = raw_param.split("=", 1)[0].strip()
        if before_default.startswith("{"):
            names.append("{...}")
            continue
        if before_default.startswith("["):
            names.append("[...]")
            continue
        before_colon = before_default.split(":", 1)[0].strip()
        tokens = before_colon.split()
        if not tokens:
            continue
        ident = tokens[-1].rstrip("?")
        if ident in ("self", "cls"):
            continue
        names.append(ident)
    return names

def _format_compact_callable(symbol: OutlineSymbol) -> str:
    params = _extract_param_names(symbol.signature)
    if params is None:
        return symbol.name
    if len(params) > COMPACT_MAX_PARAMS:
        params_repr = ", ".join(params[:COMPACT_MAX_PARAMS]) + ", ..."
    else:
        params_repr = ", ".join(params)
    return f"{symbol.name}({params_repr})"

def _format_compact_class(symbol: OutlineSymbol) -> str:
    if symbol.enum_members:
        return f"{symbol.name}(Enum)"
    if not symbol.methods:
        return symbol.name
    method_names = [m.name for m in symbol.methods]
    if len(method_names) > COMPACT_MAX_METHODS:
        shown = ", ".join(method_names[:COMPACT_MAX_METHODS])
        return f"{symbol.name}[{shown}, ...+{len(method_names) - COMPACT_MAX_METHODS}]"
    return f"{symbol.name}[{', '.join(method_names)}]"

def format_outline(
    result: OutlineResult,
    *,
    compact: Optional[bool] = None,
    max_role_chars: Optional[int] = None,
    max_signature_chars: int = DEFAULT_MAX_SIGNATURE_CHARS,
    max_methods_per_class: Optional[int] = DEFAULT_MAX_METHODS_PER_CLASS,
) -> str:
    """アウトライン抽出結果を極小トークンなテキスト表現へ整形する。"""
    use_compact = (
        compact if compact is not None else len(result.files) >= AUTO_COMPACT_FILE_THRESHOLD
    )
    role_limit = (
        max_role_chars
        if max_role_chars is not None
        else (COMPACT_MAX_ROLE_CHARS if use_compact else DEFAULT_MAX_ROLE_CHARS)
    )

    file_count = len(result.files)
    unit = "file" if file_count == 1 else "files"
    meta_flags = [f"{file_count} {unit}"]
    if use_compact:
        meta_flags.append("compact")
    if result.include_private:
        meta_flags.append("+private")
    lines: List[str] = [f"# Outline: {result.target} ({', '.join(meta_flags)})"]

    if not result.files:
        lines.append("(no matching files)")
        if result.truncated:
            lines.append(
                f"... (truncated at {file_count} of {result.total_matched_files} files; "
                "narrow target directory or increase max_files)"
            )
        return "\n".join(lines)

    for file_outline in result.files:
        role_text = _truncate_text(file_outline.role, role_limit) if file_outline.role else ""
        if use_compact:
            header = f"{file_outline.file_path} — {role_text}" if role_text else file_outline.file_path
            lines.append(header)
            if file_outline.classes:
                cls_items = [_format_compact_class(cls) for cls in file_outline.classes]
                lines.append(f"  cls: {', '.join(cls_items)}")
            if file_outline.functions:
                fn_items = [_format_compact_callable(fn) for fn in file_outline.functions]
                lines.append(f"  fn: {', '.join(fn_items)}")
            continue

        header = (
            f"[{file_outline.file_path}] {role_text}"
            if role_text
            else f"[{file_outline.file_path}]"
        )
        lines.append(header)
        for cls in file_outline.classes:
            lines.append(f"  {_truncate_text(cls.signature, max_signature_chars)}")
            methods = cls.methods
            shown_methods = (
                methods[:max_methods_per_class]
                if max_methods_per_class is not None
                and max_methods_per_class >= 0
                and len(methods) > max_methods_per_class
                else methods
            )
            for method in shown_methods:
                lines.append(f"    {_truncate_text(method.signature, max_signature_chars)}")
            if len(shown_methods) < len(methods):
                lines.append(f"    ... (+{len(methods) - len(shown_methods)} methods)")
        for fn in file_outline.functions:
            lines.append(f"  {_truncate_text(fn.signature, max_signature_chars)}")

    if result.truncated:
        lines.append(
            f"... (truncated at {file_count} of {result.total_matched_files} files; "
            "narrow target directory or increase max_files)"
        )
    return "\n".join(lines)

def extract_outline_report(
    project_root: Path,
    target: TargetInput = None,
    *,
    include_private: bool = False,
    use_cache: bool = True,
    max_files: Optional[int] = DEFAULT_MAX_FILES,
    compact: Optional[bool] = None,
    target_files: Optional[Sequence[Path]] = None,
    output_dir: Optional[Path] = None,
    cache_file: Optional[Path] = None,
) -> str:
    """ディレクトリ・ファイル単位のアウトライン抽出から整形レポート生成までを一括実行する。"""
    result = extract_outline(
        project_root,
        target,
        include_private=include_private,
        use_cache=use_cache,
        max_files=max_files,
        target_files=target_files,
        output_dir=output_dir,
        cache_file=cache_file,
    )
    return format_outline(result, compact=compact)
