"""Module: @role: ローカルブリッジ稼働中のセッション接続先情報のユーザー領域永続化・読込・削除を担当する。"""
import hashlib
import json
import os
import tempfile
import threading
import time
from pathlib import Path
from typing import Dict, Optional

BRIDGE_SESSION_DIRNAME = "bridge_sessions"
_SESSION_FILE_LOCK = threading.Lock()

def _get_bridge_session_file(project_root: Path, session_dir: Optional[Path] = None) -> Path:
    base = session_dir.resolve() if session_dir is not None else (Path.home() / ".aiskel" / BRIDGE_SESSION_DIRNAME)
    key = hashlib.sha256(str(project_root.resolve()).encode("utf-8")).hexdigest()[:16]
    return base / f"{key}.json"

def _write_json_atomic(target: Path, payload: Dict[str, object]) -> None:
    target.parent.mkdir(parents=True, exist_ok=True)
    content = json.dumps(payload, ensure_ascii=False) + "\n"
    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target.name}.",
        suffix=".tmp",
        dir=str(target.parent),
    )
    tmp_path = Path(tmp_name)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(content)
        try:
            tmp_path.chmod(0o600)
        except OSError:
            pass
        os.replace(tmp_path, target)
    except Exception:
        try:
            tmp_path.unlink()
        except OSError:
            pass
        raise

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
        payload: Dict[str, object] = {
            "project_root": str(project_root.resolve()),
            "url": url.rstrip("/"),
            "token": token or "",
            "output_dir": str(output_dir.resolve()) if output_dir is not None else "",
        }
        with _SESSION_FILE_LOCK:
            _write_json_atomic(target, payload)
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
    with _SESSION_FILE_LOCK:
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
    with _SESSION_FILE_LOCK:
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

def update_bridge_session_task_state(
    project_root: Path,
    *,
    queue_id: Optional[str] = None,
    current_index: Optional[int] = None,
    total_tasks: Optional[int] = None,
    split_count: Optional[int] = None,
    clear_task_state: bool = False,
    session_dir: Optional[Path] = None,
) -> bool:
    """稼働中ブリッジセッションにタスクキューの進行・動的分割状態を整合反映する。"""
    for int_arg in (current_index, total_tasks, split_count):
        if int_arg is not None and (isinstance(int_arg, bool) or not isinstance(int_arg, int)):
            return False
    target = _get_bridge_session_file(project_root, session_dir=session_dir)
    with _SESSION_FILE_LOCK:
        if not target.is_file():
            return False
        try:
            data = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return False
            raw_root = str(data.get("project_root") or "")
            if not raw_root or Path(raw_root).resolve() != project_root.resolve():
                return False
            if clear_task_state:
                if "task_state" not in data:
                    return True
                data.pop("task_state", None)
            else:
                existing_state = data.get("task_state")
                state: Dict[str, object] = dict(existing_state) if isinstance(existing_state, dict) else {}
                if queue_id is not None:
                    new_qid = str(queue_id)
                    if state.get("queue_id") != new_qid:
                        state = {}
                    state["queue_id"] = new_qid
                if current_index is not None:
                    state["current_index"] = max(0, current_index)
                if total_tasks is not None:
                    state["total_tasks"] = max(0, total_tasks)
                if split_count is not None:
                    state["split_count"] = max(0, split_count)
                state["updated_at"] = time.time()
                data["task_state"] = state
            _write_json_atomic(target, data)
            return True
        except Exception:
            return False

def load_bridge_session_task_state(
    project_root: Path,
    *,
    session_dir: Optional[Path] = None,
) -> Optional[Dict[str, object]]:
    """稼働中ブリッジセッションに保存されたタスクキュー状態スナップショットを読み込む。"""
    target = _get_bridge_session_file(project_root, session_dir=session_dir)
    with _SESSION_FILE_LOCK:
        if not target.is_file():
            return None
        try:
            data = json.loads(target.read_text(encoding="utf-8"))
            if not isinstance(data, dict):
                return None
            raw_root = str(data.get("project_root") or "")
            if not raw_root or Path(raw_root).resolve() != project_root.resolve():
                return None
            state = data.get("task_state")
            return dict(state) if isinstance(state, dict) else None
        except Exception:
            return None
