"""Module: @role: 自動バージョン管理の定数・Enum・結果データモデルおよび共通検証・Git実行補助を提供する。"""
from dataclasses import dataclass
from enum import Enum
import os
from pathlib import Path
import re
import subprocess
import tempfile
from typing import Dict, List, Optional, Pattern, Sequence, Tuple

from ..version_config import (
    AutoVersionConfig,
    load_auto_version_config_from_meta,
    resolve_version_file_path,
    validate_version_file_path,
)

DEFAULT_INITIAL_VERSION: int = 0
VERSION_COMMIT_PREFIX: str = "[auto-version]"
VERSION_COMMIT_PATTERN: Pattern[str] = re.compile(
    r"^\s*\[auto-version\]\s+v([0-9]+)(?=\s|:|$)",
    re.IGNORECASE | re.ASCII,
)
DEFAULT_GIT_TIMEOUT_SEC: float = 30.0
DEFAULT_GIT_PUSH_TIMEOUT_SEC: float = 120.0

class VersionSource(Enum):
    """現在バージョンの取得元を表す列挙型。"""

    FILE = "file"
    GIT_LOG = "git_log"
    CREATED = "created"
    UNKNOWN = "unknown"

@dataclass
class VersionCommitInfo:
    """Git履歴から抽出されたバージョンコミット情報を保持する。"""

    commit_hash: str
    version: int
    subject: str
    committed_at: str = ""

    def to_dict(self) -> Dict[str, object]:
        return {
            "commit_hash": self.commit_hash,
            "version": self.version,
            "subject": self.subject,
            "committed_at": self.committed_at,
        }

@dataclass
class VersionFileResult:
    """バージョン管理ファイルの作成・確認結果を保持する。"""

    ok: bool
    file_path: Optional[Path]
    relative_path: Optional[str]
    version: Optional[int]
    created: bool = False
    skipped: bool = False
    reason: Optional[str] = None
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, object]:
        return {
            "ok": self.ok,
            "file_path": str(self.file_path) if self.file_path is not None else None,
            "relative_path": self.relative_path,
            "version": self.version,
            "created": self.created,
            "skipped": self.skipped,
            "reason": self.reason,
            "error": self.error,
        }

@dataclass
class VersionBumpResult:
    """バージョンインクリメントおよび自動コミット＆プッシュの実行結果を保持する。"""

    ok: bool
    previous_version: Optional[int]
    new_version: Optional[int]
    file_path: Optional[Path]
    relative_path: Optional[str]
    file_created: bool = False
    commit_message: Optional[str] = None
    commit_hash: Optional[str] = None
    committed: bool = False
    pushed: bool = False
    push_skipped: bool = False
    skipped: bool = False
    reason: Optional[str] = None
    error: Optional[str] = None
    push_error: Optional[str] = None

    def to_dict(self) -> Dict[str, object]:
        return {
            "ok": self.ok,
            "previous_version": self.previous_version,
            "new_version": self.new_version,
            "file_path": str(self.file_path) if self.file_path is not None else None,
            "relative_path": self.relative_path,
            "file_created": self.file_created,
            "commit_message": self.commit_message,
            "commit_hash": self.commit_hash,
            "committed": self.committed,
            "pushed": self.pushed,
            "push_skipped": self.push_skipped,
            "skipped": self.skipped,
            "reason": self.reason,
            "error": self.error,
            "push_error": self.push_error,
        }

@dataclass
class VersionRollbackResult:
    """前バージョンへのGitロールバック実行結果を保持する。"""

    ok: bool
    current_version: Optional[int]
    current_version_source: VersionSource
    target_version: Optional[int]
    target_commit: Optional[VersionCommitInfo]
    previous_commit_hash: Optional[str]
    file_path: Optional[Path]
    relative_path: Optional[str]
    dry_run: bool = False
    reset_executed: bool = False
    cleaned_untracked: bool = False
    error: Optional[str] = None

    def to_dict(self) -> Dict[str, object]:
        return {
            "ok": self.ok,
            "current_version": self.current_version,
            "current_version_source": self.current_version_source.value,
            "target_version": self.target_version,
            "target_commit": self.target_commit.to_dict() if self.target_commit is not None else None,
            "previous_commit_hash": self.previous_commit_hash,
            "file_path": str(self.file_path) if self.file_path is not None else None,
            "relative_path": self.relative_path,
            "dry_run": self.dry_run,
            "reset_executed": self.reset_executed,
            "cleaned_untracked": self.cleaned_untracked,
            "error": self.error,
        }

def validate_version_number(version: object) -> int:
    """バージョン番号が0以上の整数であることを検証して返す。"""
    if isinstance(version, bool) or not isinstance(version, int) or version < 0:
        raise ValueError(f"バージョン番号は0以上の整数で指定してください: {version!r}")
    return version

def validate_git_ref_arg(raw_value: object, label: str) -> Optional[str]:
    """git push の remote / branch 引数を検証し、空文字時はNone、不正時はValueErrorを送出する。"""
    if raw_value is None:
        return None
    if not isinstance(raw_value, str):
        raise ValueError(f"{label}は文字列で指定してください")
    cleaned = raw_value.strip()
    if not cleaned:
        return None
    if cleaned.startswith("-") or any(
        ch.isspace() or ord(ch) < 32 or ord(ch) == 127 for ch in cleaned
    ):
        raise ValueError(f"{label}に不正な文字またはオプション形式が含まれています: {cleaned!r}")
    return cleaned

def to_rel_posix(project_root: Path, target_path: Path) -> str:
    """シンボリックリンク差異による git outside repository エラーを防ぐため相対POSIXパスを返す。"""
    try:
        return target_path.resolve().relative_to(project_root.resolve()).as_posix()
    except ValueError:
        return target_path.as_posix()

def write_text_atomic(target_path: Path, content: str) -> None:
    """LF改行固定で一時ファイル経由のアトミック書き込みを行う。"""
    target_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Optional[Path] = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            newline="\n",
            dir=target_path.parent,
            prefix=f".{target_path.name}.",
            suffix=".tmp",
            delete=False,
        ) as tmp_file:
            tmp_file.write(content)
            tmp_path = Path(tmp_file.name)
        os.replace(tmp_path, target_path)
    except OSError:
        if tmp_path is not None:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError:
                pass
        raise

def run_git(
    project_root: Path,
    args: Sequence[str],
    *,
    timeout_sec: Optional[float] = DEFAULT_GIT_TIMEOUT_SEC,
) -> Tuple[int, str, str]:
    """Gitコマンドを非対話・タイムアウト付きで実行し、(returncode, stdout, stderr)を返す。"""
    env = os.environ.copy()
    # 認証プロンプトによる無期限ハングを防止する
    env["GIT_TERMINAL_PROMPT"] = "0"
    try:
        res = subprocess.run(
            ["git", *args],
            cwd=project_root,
            capture_output=True,
            stdin=subprocess.DEVNULL,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=env,
            timeout=timeout_sec,
        )
        return res.returncode, res.stdout or "", res.stderr or ""
    except subprocess.TimeoutExpired:
        cmd_preview = " ".join(["git", *args[:2]])
        return 124, "", f"git コマンドがタイムアウトしました ({timeout_sec}秒): {cmd_preview}"
    except FileNotFoundError:
        return 127, "", "git コマンドが見つかりません"
    except (OSError, ValueError) as exc:
        return 1, "", str(exc)

def format_git_error(stdout: str, stderr: str, fallback: str) -> str:
    """Git実行結果から表示用のエラー詳細を抽出する。"""
    detail = stderr.strip() or stdout.strip()
    return detail if detail else fallback

def is_git_repository(project_root: Path) -> Tuple[bool, Optional[str]]:
    """指定ディレクトリが有効なGit作業ツリー配下か判定する。"""
    if not project_root.exists() or not project_root.is_dir():
        return False, f"プロジェクトディレクトリが存在しません: {project_root}"
    rc, stdout, stderr = run_git(project_root, ["rev-parse", "--is-inside-work-tree"])
    if rc != 0 or stdout.strip().lower() != "true":
        return False, format_git_error(
            stdout,
            stderr,
            f"Gitリポジトリではありません: {project_root}",
        )
    return True, None

def get_head_hash(project_root: Path) -> Optional[str]:
    """現在のHEADコミットハッシュを返す（未コミット時はNone）。"""
    rc, stdout, _ = run_git(project_root, ["rev-parse", "--verify", "HEAD"])
    if rc != 0:
        return None
    val = stdout.strip()
    return val or None

def is_ignored_by_git(project_root: Path, rel_posix: str) -> bool:
    """対象相対パスが .gitignore により無視対象となっているか判定する。"""
    rc, _, _ = run_git(project_root, ["check-ignore", "-q", "--", rel_posix])
    return rc == 0

def collect_missing_parent_dirs(target_path: Path, stop_at: Path) -> List[Path]:
    """対象ファイル作成前に未存在の親ディレクトリを深さ降順で収集する。"""
    missing: List[Path] = []
    cur = target_path.parent
    resolved_stop = stop_at.resolve()
    while cur != resolved_stop and cur != cur.parent:
        if not cur.exists():
            missing.append(cur)
        else:
            break
        cur = cur.parent
    return missing

def resolve_effective_config(
    project_root: Path,
    *,
    config: Optional[AutoVersionConfig] = None,
    version_file_path: Optional[str] = None,
    output_dir: Optional[Path] = None,
) -> Tuple[AutoVersionConfig, Path, str]:
    """有効なAutoVersionConfig・解決済みファイルPath・相対POSIXパスを返す。"""
    base_cfg = (
        config
        if config is not None
        else load_auto_version_config_from_meta(project_root, output_dir)
    )
    if version_file_path is not None:
        valid_rel = validate_version_file_path(version_file_path, project_root=project_root)
        resolved_file = (project_root.resolve() / Path(*valid_rel.split("/"))).resolve()
    else:
        resolved_file = resolve_version_file_path(project_root, base_cfg.version_file_path)
    rel_posix = to_rel_posix(project_root, resolved_file)
    effective_cfg = AutoVersionConfig(enabled=base_cfg.enabled, version_file_path=rel_posix)
    return effective_cfg, resolved_file, rel_posix
