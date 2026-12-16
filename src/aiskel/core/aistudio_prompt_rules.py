"""Module: @role: プロンプトパターン種別、停止合図定数、規約テンプレート、およびレビュー用セクション置換を担当する。"""
import re
from enum import Enum
from typing import Dict, Tuple

from .bloat_detector import BLOAT_FLAG_MARK

_D_START = "<" * 4
_D_MID = "=" * 4
_D_END = ">" * 4
_COMMIT_OPEN = "<" + "commit>"
_COMMIT_CLOSE = "</" + "commit>"
PATCH_HANDOFF_STOP_SIGNAL = "[AISKEL-NO-DEFECTS]"
NO_OUTPUT_STOP_SIGNAL = "[AISKEL-DONE]"
STOP_SIGNALS: Tuple[str, ...] = (PATCH_HANDOFF_STOP_SIGNAL, NO_OUTPUT_STOP_SIGNAL)
TASK_HANDOFF_TAG = "task_handoff"
SHELL_COMMAND_EXPLANATION_PREFIX = "# 説明:"
SHELL_COMMAND_RULES_HEADER = "【汎用コマンド実行ルール（テスト・ビルド・環境操作）】"
_SHELL_EXPLANATION_LINE_RE = re.compile(r"^#\s*説明\s*[:：]\s*(.*)$")
PROJECT_CONSTRAINTS_SECTION_TITLE = "=== プロジェクト固有制約（書き込みパス・分割対象） ==="
WRITE_POLICY_CONSTRAINTS_HEADER = "### Write Path Policy Constraints"
SPLIT_TARGETS_CONSTRAINTS_HEADER = "### Split Target Files & Bloat Thresholds"
REORGANIZE_POLICY_CONSTRAINTS_HEADER = "### Reorganize & File Structure Policy"

_OUTPUT_FLOW_SECTION_RE = re.compile(
    r"^(?P<indent>[ \t]*)2\.[ \t]*コード修正・出力フロー[^\n]*\n[\s\S]*?(?=^(?P=indent)3\.[ \t]|\Z)",
    re.MULTILINE,
)

_CONTEXT_RULES_SECTION_RE = re.compile(
    r"^(?P<indent>[ \t]*)1\.[ \t]*コンテキスト解釈とトークン最小化規則[^\n]*\n[\s\S]*?(?=^(?P=indent)2\.[ \t]|\Z)",
    re.MULTILINE,
)

class PromptPattern(str, Enum):
    """用途別の自動貼り付けプロンプトパターン種別を定義する。"""

    DEFAULT = "default"
    PATCH_REVIEW = "patch_review"
    DISCOVERY = "discovery"

def _replace_output_flow_section_for_review(prompt_text: str) -> Tuple[str, bool]:
    # カスタムPROMPT.txt内の実装用出力省略規約・ダミー例示がレビュー指示と矛盾するのを防ぐ
    if _OUTPUT_FLOW_SECTION_RE.search(prompt_text):
        review_patch_rules = _load_builtin_rule_map()["_REVIEW_PATCH_FORMAT_RULES"]
        replaced = _OUTPUT_FLOW_SECTION_RE.sub(
            lambda _m: f"{review_patch_rules}\n\n",
            prompt_text,
            count=1,
        )
        return replaced.strip(), True
    return prompt_text.strip(), False

def _replace_sections_for_review(
    prompt_text: str,
    review_context_rules: str,
    review_patch_format_rules: str,
    replace_context: bool,
) -> Tuple[str, bool]:
    updated = prompt_text.strip()
    if replace_context and _CONTEXT_RULES_SECTION_RE.search(updated):
        updated = _CONTEXT_RULES_SECTION_RE.sub(
            lambda _m: f"{review_context_rules.strip()}\n\n",
            updated,
            count=1,
        )

    if _OUTPUT_FLOW_SECTION_RE.search(updated):
        updated = _OUTPUT_FLOW_SECTION_RE.sub(
            lambda _m: f"{review_patch_format_rules.strip()}\n\n",
            updated,
            count=1,
        )
        return updated.strip(), True
    return updated.strip(), False

def extract_shell_command_and_explanation(code_text: str) -> Tuple[str, str]:
    """汎用コマンド用コードブロックから (command, explanation) を抽出する。"""
    explanation = ""
    command_parts = []
    continuation = False
    for raw_line in (code_text or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        match = _SHELL_EXPLANATION_LINE_RE.match(line)
        if match is not None:
            if not explanation:
                explanation = match.group(1).strip()
            continue
        if line.startswith("#"):
            continue
        # 行継続(\)や既存の演算子終端での二重結合を防ぎ構文破壊を回避する
        ends_with_continuation = line.endswith("\\") and not line.endswith("\\\\")
        segment = line[:-1].rstrip() if ends_with_continuation else line
        if continuation and command_parts:
            command_parts[-1] = f"{command_parts[-1]} {segment}".strip()
        elif command_parts and command_parts[-1].endswith(("&&", "||", ";", "|")):
            command_parts[-1] = f"{command_parts[-1]} {segment}".strip()
        elif segment:
            command_parts.append(segment)
        continuation = ends_with_continuation
    command = " && ".join(command_parts) if len(command_parts) > 1 else (command_parts[0] if command_parts else "")
    return command, explanation


_LAZY_RULE_NAMES: Tuple[str, ...] = (
    "_CORE_ENGINEERING_RULES_HEAD_COMMON",
    "_DEFAULT_CONTEXT_RULES",
    "_REVIEW_CONTEXT_RULES",
    "_DEFAULT_OUTPUT_RULES",
    "_REVIEW_PATCH_FORMAT_RULES",
    "_CORE_ENGINEERING_RULES_TAIL",
    "_BUILTIN_REVIEW_BASE_RULES",
)


_FALLBACK_RULE_MAP: Dict[str, str] = {
    "_CORE_ENGINEERING_RULES_HEAD_COMMON": (
        "Role: エキスパートソフトウェアエンジニア。根本解決・リグレッション防止を厳守せよ。"
    ),
    "_DEFAULT_CONTEXT_RULES": (
        "1. コンテキスト解釈とトークン最小化規則\n"
        "- 必要な箇所のみ探索コマンドまたは `aiskel c` で取得せよ。"
    ),
    "_REVIEW_CONTEXT_RULES": (
        "1. コンテキスト解釈とトークン最小化規則\n"
        "- 必要な箇所のみ探索コマンドまたは `aiskel c` で確認せよ。"
    ),
    "_DEFAULT_OUTPUT_RULES": (
        f"2. コード修正・出力フロー（トークン効率重視）\n"
        f"- `aiskel a` 準拠（置換 `{_D_START} R`+`{_D_MID}`、確実な削除 `{_D_START} D`、新規/全体 `{_D_START} W`、追記 `{_D_START} A`/`P`、ブロック置換 `{_D_START} B`・`{_D_END}`・`{_COMMIT_OPEN}...{_COMMIT_CLOSE}`）で出力せよ。"
    ),
    "_REVIEW_PATCH_FORMAT_RULES": (
        f"2. 修正パッチ出力フォーマット (aiskel a 準拠)\n"
        f"- 未適用ベースへの完全版パッチ（置換 `{_D_START} R`+`{_D_MID}`、削除 `{_D_START} D`、新規/全体 `{_D_START} W`・`{_D_END}`・`{_COMMIT_OPEN}...{_COMMIT_CLOSE}`）で出力せよ。"
    ),
    "_CORE_ENGINEERING_RULES_TAIL": (
        f"3. 設計・分割と aiskel メタデータ規約\n"
        f"- 肥大化ファイル（`{BLOAT_FLAG_MARK}`）は責務分割し、公開ファサード互換を維持せよ。"
    ),
}


def _split_default_prompt_sections(default_text: str) -> Dict[str, str]:
    text = (default_text or "").strip()
    ctx_match = _CONTEXT_RULES_SECTION_RE.search(text)
    out_match = _OUTPUT_FLOW_SECTION_RE.search(text)
    if ctx_match:
        head = text[: ctx_match.start()].strip()
    elif out_match:
        head = text[: out_match.start()].strip()
    else:
        head = ""
    ctx = ctx_match.group(0).strip() if ctx_match else ""
    out = out_match.group(0).strip() if out_match else ""
    tail = text[out_match.end() :].strip() if out_match else ""
    return {
        "_CORE_ENGINEERING_RULES_HEAD_COMMON": head,
        "_DEFAULT_CONTEXT_RULES": ctx,
        "_DEFAULT_OUTPUT_RULES": out,
        "_CORE_ENGINEERING_RULES_TAIL": tail,
    }


def _load_builtin_rule_map() -> Dict[str, str]:
    # 循環インポート回避のため遅延インポートでprompts.txt(SSOT)から取得する
    from .aistudio_prompt_loader import load_builtin_prompt_sections

    try:
        sections = load_builtin_prompt_sections()
    except (FileNotFoundError, RuntimeError, OSError):
        fallback = dict(_FALLBACK_RULE_MAP)
        fallback["_BUILTIN_REVIEW_BASE_RULES"] = "\n\n".join(
            (
                fallback["_CORE_ENGINEERING_RULES_HEAD_COMMON"],
                fallback["_REVIEW_CONTEXT_RULES"],
                fallback["_REVIEW_PATCH_FORMAT_RULES"],
                fallback["_CORE_ENGINEERING_RULES_TAIL"],
            )
        )
        return fallback

    default_text = sections.get("default", "")
    review_ctx = sections.get("review_context_rules", "")
    review_patch = sections.get("review_patch_format_rules", "")
    split_map = _split_default_prompt_sections(default_text)
    review_base, _ = _replace_sections_for_review(
        default_text,
        review_ctx,
        review_patch,
        replace_context=True,
    )
    return {
        "_CORE_ENGINEERING_RULES_HEAD_COMMON": split_map["_CORE_ENGINEERING_RULES_HEAD_COMMON"]
        or _FALLBACK_RULE_MAP["_CORE_ENGINEERING_RULES_HEAD_COMMON"],
        "_DEFAULT_CONTEXT_RULES": split_map["_DEFAULT_CONTEXT_RULES"]
        or _FALLBACK_RULE_MAP["_DEFAULT_CONTEXT_RULES"],
        "_REVIEW_CONTEXT_RULES": review_ctx or _FALLBACK_RULE_MAP["_REVIEW_CONTEXT_RULES"],
        "_DEFAULT_OUTPUT_RULES": split_map["_DEFAULT_OUTPUT_RULES"]
        or _FALLBACK_RULE_MAP["_DEFAULT_OUTPUT_RULES"],
        "_REVIEW_PATCH_FORMAT_RULES": review_patch
        or _FALLBACK_RULE_MAP["_REVIEW_PATCH_FORMAT_RULES"],
        "_CORE_ENGINEERING_RULES_TAIL": split_map["_CORE_ENGINEERING_RULES_TAIL"]
        or _FALLBACK_RULE_MAP["_CORE_ENGINEERING_RULES_TAIL"],
        "_BUILTIN_REVIEW_BASE_RULES": review_base,
    }


def __getattr__(name: str) -> str:
    if name in _LAZY_RULE_NAMES:
        return _load_builtin_rule_map()[name]
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
