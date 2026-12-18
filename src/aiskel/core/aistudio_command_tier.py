"""Module: @role: 汎用シェルコマンドのリスク分類（Tier 1/2/3）ルール定義と判定ロジックを提供する。"""
import re
import shlex
from dataclasses import dataclass
from enum import Enum
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

from ..command_config import CommandTierConfig, load_command_tier_config_from_meta

class CommandRiskTier(Enum):
    """汎用シェルコマンドの安全性ティア。"""

    TIER_1 = 1  # 自動実行許可（読み取り・検証・テスト・静的解析系）
    TIER_2 = 2  # ユーザー承認必要（依存導入・ビルド・状態変更・未知のコマンド）
    TIER_3 = 3  # 原則ブロック（破壊的操作・権限昇格・外部スクリプト実行系）

@dataclass(frozen=True)
class CommandTierDecision:
    """コマンド文字列に対するTier分類結果と判定根拠を保持する。"""

    tier: CommandRiskTier
    reason: str
    command: str
    matched_rule: Optional[str] = None

    @property
    def is_auto_allowed(self) -> bool:
        return self.tier is CommandRiskTier.TIER_1

    @property
    def requires_approval(self) -> bool:
        return self.tier is CommandRiskTier.TIER_2

    @property
    def is_blocked(self) -> bool:
        return self.tier is CommandRiskTier.TIER_3

DEFAULT_TIER1_PREFIXES: Tuple[str, ...] = (
    # aiskel 専用コマンド
    "aiskel",
    "skelify",
    # テスト実行系
    "pytest",
    "python -m pytest",
    "python3 -m pytest",
    "py -m pytest",
    "python -m unittest",
    "python3 -m unittest",
    "npm test",
    "npm run test",
    "npx vitest",
    "npx jest",
    "yarn test",
    "pnpm test",
    "cargo test",
    "go test",
    "dotnet test",
    "mvn test",
    "gradle test",
    "./gradlew test",
    # 静的解析・Lint・型チェック系
    "ruff check",
    "ruff format --check",
    "flake8",
    "mypy",
    "pyright",
    "pylint",
    "black --check",
    "isort --check",
    "eslint",
    "npx eslint",
    "tsc --noEmit",
    "npx tsc --noEmit",
    "npm run lint",
    "npm run typecheck",
    "cargo check",
    "cargo clippy",
    "go vet",
    # Git 読み取り系
    "git status",
    "git diff",
    "git log",
    "git show",
    "git branch",
    "git rev-parse",
    "git ls-files",
    # 環境・ファイル読み取り系
    "ls",
    "dir",
    "pwd",
    "which",
    "where",
    "cat",
    "head",
    "tail",
    "wc",
    "grep",
    "rg",
    "echo",
    "env",
    "pip list",
    "pip show",
    "pip freeze",
    "python --version",
    "python3 --version",
    "node --version",
    "npm --version",
    "git --version",
)

DEFAULT_TIER2_PREFIXES: Tuple[str, ...] = (
    # 依存導入系
    "pip install",
    "python -m pip install",
    "python3 -m pip install",
    "uv pip install",
    "uv sync",
    "uv add",
    "poetry install",
    "poetry add",
    "npm install",
    "npm i",
    "npm ci",
    "yarn install",
    "yarn add",
    "pnpm install",
    "pnpm add",
    "cargo add",
    "go get",
    "go mod tidy",
    # ビルド・フォーマット・状態変更系
    "npm run build",
    "yarn build",
    "pnpm build",
    "cargo build",
    "go build",
    "make",
    "cmake",
    "ruff format",
    "black",
    "prettier --write",
    "git add",
    "git commit",
    "git checkout",
    "git switch",
    "git stash",
    "mkdir",
    "touch",
    "cp",
    "mv",
)

# (正規表現, 判定理由) の組。全コマンドおよび分解後サブコマンドに最優先で適用する。
DEFAULT_TIER3_PATTERNS: Tuple[Tuple[str, str], ...] = (
    (r"(?:^|[;&|\n]\s*)(?:sudo|su|doas|runas)\b", "権限昇格コマンドは原則ブロックされています"),
    (r"\brm\s+(?:-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\b", "再帰的強制削除（rm -rf）は原則ブロックされています"),
    (r"\brm\b(?:(?=[^;&|\n]*\s(?:-[a-zA-Z]*r[a-zA-Z]*|--recursive)\b)(?=[^;&|\n]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)\b))", "再帰的強制削除（rm -r -f）は原則ブロックされています"),
    (r"\brm\s+-[a-zA-Z]*r[a-zA-Z]*\s+(?:/|~|\$HOME)\b", "ルートまたはホーム配下の再帰削除は原則ブロックされています"),
    (r"\b(?:del|erase)\s+/(?:[a-zA-Z]+\s+)*[fs]\b", "Windowsの強制・再帰削除コマンドは原則ブロックされています"),
    (r"\b(?:rmdir|rd)\s+/[sS]\b", "ディレクトリ再帰削除コマンドは原則ブロックされています"),
    (r"\b(?:curl|wget)\b[^|\n]*\|\s*(?:sh|bash|zsh|dash|ksh|pwsh|powershell|python|python3)\b", "外部スクリプトのパイプ直接実行は原則ブロックされています"),
    (r"\b(?:iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[^|\n]*\|\s*(?:iex|Invoke-Expression)\b", "外部PowerShellスクリプトの直接実行は原則ブロックされています"),
    (r"(?:^|[;&|\n]\s*)(?:mkfs(?:\.[a-z0-9]+)?|fdisk|diskpart|format|dd\s+if=|shutdown|reboot|poweroff|halt)\b", "システム・ディスク破壊系コマンドは原則ブロックされています"),
    (r"\bgit\s+push\b[^;&|\n]*(?:\s--force(?:-with-lease)?\b|\s-f\b)", "強制プッシュ（git push --force）は原則ブロックされています"),
    (r"\bgit\s+reset\s+--hard\b", "作業ツリーの強制破棄（git reset --hard）は原則ブロックされています"),
    (r"\bgit\s+clean\s+-[a-zA-Z]*f[a-zA-Z]*d|\bgit\s+clean\s+-[a-zA-Z]*d[a-zA-Z]*f\b", "未追跡ファイルの強制削除（git clean -fd）は原則ブロックされています"),
    (r"\bchmod\s+-R\s+777\b", "再帰的全権限付与（chmod -R 777）は原則ブロックされています"),
    (r"\bchown\s+-R\b", "再帰的所有者変更（chown -R）は原則ブロックされています"),
    (r":\(\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:", "フォークボムが検出されました"),
)

_COMPILED_TIER3_PATTERNS: Tuple[Tuple[re.Pattern, str, str], ...] = tuple(
    (re.compile(pat, re.IGNORECASE), reason, pat)
    for pat, reason in DEFAULT_TIER3_PATTERNS
)
_PROMPT_PREFIX_STRIP_RE = re.compile(r"^(?:[$#]\s+)+")
_GIT_BRANCH_MUTATING_FLAGS = frozenset({
    "-d", "-D", "--delete", "-m", "-M", "--move", "-c", "-C", "--copy", "-f", "--force",
})

def _normalize_command_text(command: str) -> str:
    # 改行はコマンド区切りとして保持し、複数行によるTier 1バイパスを防ぐ
    lines = []
    for raw_line in (command or "").splitlines():
        stripped = _PROMPT_PREFIX_STRIP_RE.sub("", raw_line.strip()).strip()
        if stripped:
            lines.append(stripped)
    return "\n".join(lines)

def _split_shell_segments(command: str) -> List[str]:
    """クォートとエスケープを考慮して &&, ||, ;, |, &, 改行でコマンドを分割する。"""
    segments: List[str] = []
    buf: List[str] = []
    quote: Optional[str] = None
    escaped = False
    i = 0
    n = len(command)
    while i < n:
        ch = command[i]
        if escaped:
            buf.append(ch)
            escaped = False
            i += 1
            continue
        if ch == "\\" and quote != "'":
            buf.append(ch)
            escaped = True
            i += 1
            continue
        if quote is not None:
            buf.append(ch)
            if ch == quote:
                quote = None
            i += 1
            continue
        if ch in ('"', "'"):
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if ch in (";", "\n"):
            seg = "".join(buf).strip()
            if seg:
                segments.append(seg)
            buf = []
            i += 1
            continue
        if ch in ("|", "&"):
            # 2>&1 のようなFD複製リダイレクトはコマンド分割しない
            if ch == "&" and buf and buf[-1] == ">":
                buf.append(ch)
                i += 1
                continue
            seg = "".join(buf).strip()
            if seg:
                segments.append(seg)
            buf = []
            if i + 1 < n and command[i + 1] == ch:
                i += 2
            else:
                i += 1
            continue
        buf.append(ch)
        i += 1
    tail = "".join(buf).strip()
    if tail:
        segments.append(tail)
    return segments

def _has_unquoted_substitution(segment: str) -> bool:
    """シングルクォート外のコマンド置換・プロセス置換を検出する。"""
    in_single = False
    escaped = False
    n = len(segment)
    for i, ch in enumerate(segment):
        if escaped:
            escaped = False
            continue
        if ch == "\\" and not in_single:
            escaped = True
            continue
        if ch == "'":
            in_single = not in_single
            continue
        if in_single:
            continue
        if ch == "`":
            return True
        if ch in ("$", "<", ">") and i + 1 < n and segment[i + 1] == "(":
            return True
    return False

def _has_unquoted_redirect(segment: str) -> bool:
    """クォート外の出力リダイレクト(>, >>)を空白なし表記も含めて検出する。"""
    quote: Optional[str] = None
    escaped = False
    for ch in segment:
        if escaped:
            escaped = False
            continue
        if ch == "\\" and quote != "'":
            escaped = True
            continue
        if quote is not None:
            if ch == quote:
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
            continue
        if ch == ">":
            return True
    return False

def _tokenize_prefix_safe(text: str) -> List[str]:
    try:
        return shlex.split(text, posix=True)
    except ValueError:
        return text.split()

def _matches_command_prefix(cmd_tokens: Sequence[str], rule_prefix: str) -> bool:
    rule_tokens = _tokenize_prefix_safe(rule_prefix.strip())
    if not rule_tokens or len(cmd_tokens) < len(rule_tokens):
        return False
    for idx, rule_tok in enumerate(rule_tokens):
        if cmd_tokens[idx].lower() != rule_tok.lower():
            return False
    return True

def _is_mutating_git_branch(cmd_tokens: Sequence[str]) -> bool:
    if len(cmd_tokens) < 3 or cmd_tokens[0].lower() != "git" or cmd_tokens[1].lower() != "branch":
        return False
    for tok in cmd_tokens[2:]:
        if tok in _GIT_BRANCH_MUTATING_FLAGS:
            return True
    return False

def _match_tier3(command: str, custom_deny: Sequence[str]) -> Optional[Tuple[str, str]]:
    for compiled, reason, raw_pat in _COMPILED_TIER3_PATTERNS:
        if compiled.search(command):
            return reason, raw_pat

    cmd_tokens = _tokenize_prefix_safe(command)
    for rule in custom_deny:
        rule_stripped = rule.strip()
        if not rule_stripped:
            continue
        if _matches_command_prefix(cmd_tokens, rule_stripped):
            return f"プロジェクト設定のTier 3禁止ルール（{rule_stripped}）に一致しました", rule_stripped
        # 単語境界マッチにより "rm" が "format" 等へ誤爆するのを防ぐ
        if re.search(rf"(?<!\w){re.escape(rule_stripped)}(?!\w)", command, re.IGNORECASE):
            return f"プロジェクト設定のTier 3禁止ルール（{rule_stripped}）に一致しました", rule_stripped
    return None

def _classify_single_segment(
    segment: str,
    tier1_rules: Sequence[str],
    custom_deny: Sequence[str],
) -> CommandTierDecision:
    tier3_hit = _match_tier3(segment, custom_deny)
    if tier3_hit is not None:
        reason, rule = tier3_hit
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_3,
            reason=reason,
            command=segment,
            matched_rule=rule,
        )

    # コマンド置換やファイルリダイレクトは副作用を伴うため自動許可(Tier 1)に落とさない
    if _has_unquoted_substitution(segment):
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_2,
            reason="コマンド置換を含むためユーザー承認が必要です",
            command=segment,
            matched_rule="shell_substitution",
        )
    if _has_unquoted_redirect(segment):
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_2,
            reason="ファイルリダイレクトを含むためユーザー承認が必要です",
            command=segment,
            matched_rule="shell_redirect",
        )

    cmd_tokens = _tokenize_prefix_safe(segment)
    if not cmd_tokens:
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_3,
            reason="空のコマンドは実行できません",
            command=segment,
            matched_rule="empty_command",
        )

    if _is_mutating_git_branch(cmd_tokens):
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_2,
            reason="ブランチ削除・変更を伴う git branch 操作のためユーザー承認が必要です",
            command=segment,
            matched_rule="git branch (mutating)",
        )

    for rule in tier1_rules:
        if _matches_command_prefix(cmd_tokens, rule):
            return CommandTierDecision(
                tier=CommandRiskTier.TIER_1,
                reason=f"読み取り・検証系コマンド（{rule}）のため自動実行を許可します",
                command=segment,
                matched_rule=rule,
            )

    for rule in DEFAULT_TIER2_PREFIXES:
        if _matches_command_prefix(cmd_tokens, rule):
            return CommandTierDecision(
                tier=CommandRiskTier.TIER_2,
                reason=f"依存導入・ビルド・状態変更系コマンド（{rule}）のためユーザー承認が必要です",
                command=segment,
                matched_rule=rule,
            )

    return CommandTierDecision(
        tier=CommandRiskTier.TIER_2,
        reason="未分類の汎用コマンドのためユーザー承認が必要です",
        command=segment,
        matched_rule=None,
    )

def classify_command_tier(
    command: str,
    config: Optional[CommandTierConfig] = None,
    project_root: Optional[Path] = None,
    *,
    allow_all_commands: bool = False,
) -> CommandTierDecision:
    """汎用シェルコマンド文字列を安全性に応じてTier 1/2/3に分類し判定理由を返す。"""
    normalized = _normalize_command_text(command)
    if not normalized:
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_3,
            reason="空のコマンドは実行できません",
            command=command,
            matched_rule="empty_command",
        )

    if allow_all_commands:
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_1,
            reason="任意コマンド全実行モードが有効なため自動実行を許可します",
            command=normalized,
            matched_rule="allow_all_commands",
        )

    effective_config = config
    if effective_config is None:
        if project_root is not None:
            effective_config = load_command_tier_config_from_meta(project_root)
        else:
            effective_config = CommandTierConfig()

    # 全体文字列に対するTier 3検査を最優先し、パイプ実行(curl | sh等)を確実に遮断
    whole_tier3 = _match_tier3(normalized, effective_config.tier3_deny)
    if whole_tier3 is not None:
        reason, rule = whole_tier3
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_3,
            reason=reason,
            command=normalized,
            matched_rule=rule,
        )

    base_tier1 = (
        effective_config.tier1_override
        if effective_config.tier1_override is not None
        else DEFAULT_TIER1_PREFIXES
    )
    tier1_rules: Tuple[str, ...] = tuple(base_tier1) + tuple(effective_config.tier1_allow)

    segments = _split_shell_segments(normalized)
    if not segments:
        return CommandTierDecision(
            tier=CommandRiskTier.TIER_3,
            reason="空のコマンドは実行できません",
            command=normalized,
            matched_rule="empty_command",
        )

    worst: Optional[CommandTierDecision] = None
    for seg in segments:
        decision = _classify_single_segment(seg, tier1_rules, effective_config.tier3_deny)
        if worst is None or decision.tier.value > worst.tier.value:
            worst = decision
        if decision.tier is CommandRiskTier.TIER_3:
            break

    assert worst is not None
    return CommandTierDecision(
        tier=worst.tier,
        reason=worst.reason,
        command=normalized,
        matched_rule=worst.matched_rule,
    )
