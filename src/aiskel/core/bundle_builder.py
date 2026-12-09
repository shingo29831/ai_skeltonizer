"""Module: @role: ポリシー、プロジェクトツリー、全体辞書、スケルトンコード群を1つのバンドルファイルに統合し、トークン削減率を計算する。"""
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Sequence

@dataclass
class TokenStats:
    raw_chars: int = 0
    skeleton_chars: int = 0
    raw_tokens: int = 0
    skeleton_tokens: int = 0

    @property
    def raw_tokens_est(self) -> int:
        return self.raw_chars // 3

    @property
    def skeleton_tokens_est(self) -> int:
        return self.skeleton_chars // 3

    @property
    def saved_tokens(self) -> int:
        return max(0, self.raw_tokens - self.skeleton_tokens)

    @property
    def reduction_percentage(self) -> float:
        if self.raw_tokens == 0:
            return 0.0
        return (1.0 - (self.skeleton_tokens / self.raw_tokens)) * 100.0


def _discover_policy_text(project_root: Path, custom_policy_path: Optional[Path]) -> str:
    if custom_policy_path and custom_policy_path.exists():
        try:
            return custom_policy_path.read_text(encoding="utf-8")
        except OSError as e:
            raise RuntimeError(f"指定されたポリシーファイルの読み込みに失敗しました: {custom_policy_path} ({e})")

    candidate_names = [".cursorrules", ".windsurfrules", "AI_POLICY.md", "RULE.md", "CLAUDE.md"]
    for name in candidate_names:
        candidate_path = project_root / name
        if candidate_path.exists():
            try:
                return candidate_path.read_text(encoding="utf-8")
            except OSError:
                continue

    return ""

def _compact_section_text(text: str, *, redundant_headers: Sequence[str] = ()) -> str:
    """末尾空白・連続空行・XMLタグと重複する先頭見出しを除去してトークンを圧縮する。"""
    if not text:
        return ""
    header_set = {header.strip().lower() for header in redundant_headers if header.strip()}
    compacted: List[str] = []
    prev_blank = False
    for raw_line in text.splitlines():
        line = raw_line.rstrip()
        if not compacted and line.strip().lower() in header_set:
            continue
        if not line:
            if compacted and not prev_blank:
                compacted.append("")
            prev_blank = True
            continue
        compacted.append(line)
        prev_blank = False
    while compacted and not compacted[-1]:
        compacted.pop()
    return "\n".join(compacted)

def build_bundle_file(
    project_root: Path,
    output_dir: Path,
    tree_text: str,
    role_map_text: str,
    dependency_map_text: str,
    file_contents: Dict[str, str],
    bundle_format: str = "txt",
    custom_policy_path: Optional[Path] = None,
    bundle_filename: Optional[str] = None,
) -> Path:
    policy_text = _compact_section_text(_discover_policy_text(project_root, custom_policy_path))
    compact_tree = _compact_section_text(tree_text)
    # なぜ必要か: 基本は.txt固定とし、設定ファイル指定時はその指定名を採用
    filename = bundle_filename.strip() if bundle_filename and bundle_filename.strip() else "architecture_bundle.txt"
    architecture_path = output_dir / filename

    arch_lines: List[str] = []

    if bundle_format == "xml" or bundle_format == "txt":
        compact_role_map = _compact_section_text(role_map_text, redundant_headers=("# Role Map",))
        compact_dep_map = _compact_section_text(dependency_map_text, redundant_headers=("# Dependency Graph",))
        arch_lines.append("<ai_architecture_bundle>")
        if policy_text:
            arch_lines.append("<policy>\n" + policy_text + "\n</policy>")
        if compact_tree:
            arch_lines.append("<project_tree>\n" + compact_tree + "\n</project_tree>")
        if compact_role_map:
            arch_lines.append("<role_architecture_map>\n" + compact_role_map + "\n</role_architecture_map>")
        if compact_dep_map:
            arch_lines.append("<dependency_graph>\n" + compact_dep_map + "\n</dependency_graph>")
        arch_lines.append("</ai_architecture_bundle>")
    else:
        compact_role_map = _compact_section_text(role_map_text)
        compact_dep_map = _compact_section_text(dependency_map_text)
        arch_lines.append("# Architecture Bundle")
        if policy_text:
            arch_lines.append("## Policy\n" + policy_text)
        if compact_tree:
            arch_lines.append("## Tree\n```\n" + compact_tree + "\n```")
        if compact_role_map:
            arch_lines.append(compact_role_map)
        if compact_dep_map:
            arch_lines.append(compact_dep_map)

    try:
        architecture_path.write_text("\n".join(arch_lines), encoding="utf-8")
        return architecture_path
    except OSError as e:
        raise RuntimeError(f"バンドルファイルの生成に失敗しました: {architecture_path} ({e})")
