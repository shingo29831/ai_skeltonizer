"""Module: @role: ローカルブリッジ稼働中のセッション接続先情報のユーザー領域永続化・読込・削除を担当する。"""
import hashlib
import json
from pathlib import Path
from typing import Dict, Optional

BRIDGE_SESSION_DIRNAME = "bridge_sessions"

def _get_bridge_session_file(project_root: Path, session_dir: Optional[Path] = None) -> Path:
    base = session_dir.resolve() if session_dir is not None else (Path.home() / ".aiskel" / BRIDGE_SESSION_DIRNAME)
    key = hashlib.sha256(str(project_root.resolve()).encode("utf-8")).hexdigest()[:16]
    return base / f"{key}.json"

def register_bridge_session(
    project_root: Path,
    url: str,
    token: Optional[str],
    *,
    output_dir: Optional[Path] = None,
    session_dir: Optional[Path] = None,
) -> Optional[Path]:
    """稼働中ローカルブリッジの接続先情報をユーザー領域へ記録する。"""
    target = _get_bridge_session_file(project_root, session_dir=session_dir)
    try:
        target.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "project_root": str(project_root.resolve()),
            "url": url.rstrip("/"),
            "token": token or "",
            "output_dir": str(output_dir.resolve()) if output_dir is not None else "",
        }
        target.write_text(json.dumps(payload, ensure_ascii=False) + "\n", encoding="utf-8")
        try:
            target.chmod(0o600)
        except OSError:
            pass
        return target
    except OSError:
        return None

def unregister_bridge_session(
    project_root: Path,
    *,
    expected_url: Optional[str] = None,
    session_dir: Optional[Path] = None,
) -> None:
    """終了時にローカルブリッジ接続先情報を削除する。"""
    target = _get_bridge_session_file(project_root, session_dir=session_dir)
    if not target.is_file():
        return
    if expected_url is not None:
        try:
            data = json.loads(target.read_text(encoding="utf-8"))
            if isinstance(data, dict) and str(data.get("url") or "").rstrip("/") != expected_url.rstrip("/"):
                return
        except Exception:
            pass
    try:
        target.unlink()
    except OSError:
        pass

def load_bridge_session(project_root: Path, *, session_dir: Optional[Path] = None) -> Optional[Dict[str, str]]:
    """対象プロジェクトに対応する稼働中ブリッジ接続先情報を読み込む。"""
    target = _get_bridge_session_file(project_root, session_dir=session_dir)
    if not target.is_file():
        return None
    try:
        data = json.loads(target.read_text(encoding="utf-8"))
        if not isinstance(data, dict):
            return None
        raw_root = str(data.get("project_root") or "")
        url = str(data.get("url") or "").strip()
        if not url or not raw_root or Path(raw_root).resolve() != project_root.resolve():
            return None
        return {
            "project_root": raw_root,
            "url": url,
            "token": str(data.get("token") or ""),
            "output_dir": str(data.get("output_dir") or ""),
        }
    except Exception:
        return None
