"""Module: @role: ローカルブリッジHTTPサーバーのルート定義・案内HTMLおよび実行・復旧状態取得補助を提供する。"""
import sys
from http import HTTPStatus
from typing import Any, Dict, Optional, Tuple

from .aistudio_bridge_payloads import (
    resolve_bridge_allow_all_commands,
    resolve_bridge_auto_version_status,
    resolve_bridge_interrupted_task_status,
    resolve_bridge_latest_intent,
    resolve_bridge_mode_status,
)

# (allow_empty, use_handoff_max_bytes, bridge_method_name, error_prefix)
JSON_POST_ROUTES: Dict[str, Tuple[bool, bool, str, str]] = {
    "/api/handoff": (False, True, "_dispatch_handoff_payload", "パッチ引き継ぎ処理中にエラーが発生しました"),
    "/api/handoff/claim": (True, False, "handle_handoff_claim", "引き継ぎ取得処理中にエラーが発生しました"),
    "/api/handoff/ack": (True, False, "handle_handoff_ack", "引き継ぎ完了通知処理中にエラーが発生しました"),
    "/api/reorganize": (False, False, "handle_reorganize_option_payload", "階層構造・ファイル名変更許可設定の更新中にエラーが発生しました"),
    "/api/auto_version": (False, False, "handle_auto_version_payload", "自動バージョン設定の更新中にエラーが発生しました"),
    "/api/handoff/max_tabs": (False, False, "handle_handoff_max_tabs_payload", "自動新タブ上限更新中にエラーが発生しました"),
    "/api/trigger_run": (True, False, "_dispatch_trigger_run_payload", "自動Run送信処理中にエラーが発生しました"),
    "/api/mode": (False, False, "_dispatch_set_mode_payload", "動作モードの更新中にエラーが発生しました"),
    "/api/mode/cycle": (True, False, "_dispatch_cycle_mode_payload", "動作モードの切替中にエラーが発生しました"),
    "/api/mode/prompt": (True, False, "_dispatch_mode_prompt_payload", "モード別プロンプト取得中にエラーが発生しました"),
    "/api/slide/prompt": (True, False, "_dispatch_slide_prompt_payload", "スライド作成プロンプト取得中にエラーが発生しました"),
    "/api/summary_prompt": (True, False, "_dispatch_summary_prompt_payload", "要約・プロンプト取得中にエラーが発生しました"),
    "/api/auto_organize/prompt": (True, False, "_dispatch_auto_organize_prompt_payload", "自動整理プロンプト取得中にエラーが発生しました"),
    "/api/bloat/targets": (True, False, "_dispatch_bloat_targets_payload", "自動分割対象取得中にエラーが発生しました"),
    "/api/split/prompt": (False, False, "_dispatch_split_prompt_payload", "自動分割プロンプト取得中にエラーが発生しました"),
    "/api/split/handoff": (False, False, "_dispatch_split_handoff_payload", "自動分割引き継ぎ処理中にエラーが発生しました"),
    "/api/organize/targets": (True, False, "_dispatch_organize_targets_payload", "階層整理対象取得中にエラーが発生しました"),
    "/api/organize/prompt": (False, False, "_dispatch_organize_prompt_payload", "階層整理プロンプト取得中にエラーが発生しました"),
    "/api/organize/handoff": (False, False, "_dispatch_organize_handoff_payload", "階層整理引き継ぎ処理中にエラーが発生しました"),
    "/api/organize/files": (True, False, "_dispatch_organize_files_payload", "自動整理候補ファイル一覧取得中にエラーが発生しました"),
    "/api/organize/file/prompt": (False, False, "_dispatch_organize_file_prompt_payload", "単一ファイル自動整理プロンプト取得中にエラーが発生しました"),
    "/api/organize/file/handoff": (False, False, "_dispatch_organize_file_handoff_payload", "単一ファイル自動整理引き継ぎ処理中にエラーが発生しました"),
    "/api/config/prompt": (True, False, "_dispatch_config_prompt_payload", "設定推論プロンプト取得中にエラーが発生しました"),
    "/api/config/handoff": (True, False, "_dispatch_config_handoff_payload", "設定推論引き継ぎ処理中にエラーが発生しました"),
    "/api/tasks/advance": (True, False, "_dispatch_tasks_advance_payload", "次タスク進行処理中にエラーが発生しました"),
    "/api/tasks/consume_open": (True, False, "_dispatch_tasks_consume_open_payload", "保留タスク引き継ぎ取得中にエラーが発生しました"),
    "/api/tasks/clear": (True, False, "_dispatch_tasks_clear_payload", "タスクキュー破棄中にエラーが発生しました"),
    "/api/tasks/no_patch": (True, True, "_dispatch_tasks_no_patch_payload", "パッチ未出力完了処理中にエラーが発生しました"),
    "/api/recovery/report": (True, True, "_dispatch_recovery_report_payload", "停止状態の記録中にエラーが発生しました"),
    "/api/recovery/action": (False, True, "_dispatch_recovery_action_payload", "復旧アクション実行中にエラーが発生しました"),
    "/api/recovery/clear": (True, False, "_dispatch_recovery_clear_payload", "停止状態の解除中にエラーが発生しました"),
    "/api/run_command": (False, False, "handle_run_command_payload", "コマンド実行中にエラーが発生しました"),
}

BRIDGE_LANDING_HTML = (
    "<!DOCTYPE html><html lang='ja'><head><meta charset='utf-8'>"
    "<title>aiskel AI Studio Local Bridge</title>"
    "<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px;line-height:1.6;color:#1e293b;}"
    "code{background:#f1f5f9;padding:2px 6px;border-radius:4px;}"
    ".card{border:1px solid #e2e8f0;border-radius:10px;padding:20px;background:#f8fafc;}"
    "a{color:#2563eb;}</style></head><body>"
    "<div class='card'>"
    "<h2>🎧 aiskel AI Studio ローカルブリッジ稼働中</h2>"
    "<p>このローカルサーバーは Chrome 拡張機能 / Userscript からの通知を受信する専用APIです（Web画面ではありません）。</p>"
    "<p>👉 <a href='https://aistudio.google.com/' target='_blank' rel='noopener noreferrer'>Google AI Studio (https://aistudio.google.com/)</a> を開いてご利用ください。</p>"
    "<p>API: <code>GET /api/health</code> / <code>GET /api/binding</code> / <code>POST /api/bind</code> / <code>POST /api/execute</code></p>"
    "</div></body></html>"
).encode("utf-8")

def build_landing_info_payload() -> Dict[str, object]:
    """ローカルブリッジ稼働案内の非機密JSONペイロードを構築する。"""
    return {
        "ok": True,
        "service": "aiskel-aistudio-bridge",
        "message": "aiskel AI Studio ローカルブリッジは稼働中です。https://aistudio.google.com/ から拡張機能経由で利用してください。",
        "endpoints": {
            "health": "/api/health",
            "status": "/api/status",
            "intent": "/api/intent",
            "binding": "/api/binding",
            "bind": "/api/bind",
            "unbind": "/api/unbind",
            "mode": "/api/mode",
            "mode_cycle": "/api/mode/cycle",
            "mode_prompt": "/api/mode/prompt",
            "slide_prompt": "/api/slide/prompt",
            "prompt": "/api/prompt",
            "summary_prompt": "/api/summary_prompt",
            "auto_organize_prompt": "/api/auto_organize/prompt",
            "reorganize": "/api/reorganize",
            "allow_all_commands": "/api/allow_all_commands",
            "auto_version": "/api/auto_version",
            "handoff_max_tabs": "/api/handoff/max_tabs",
            "bloat_targets": "/api/bloat/targets",
            "split_prompt": "/api/split/prompt",
            "split_handoff": "/api/split/handoff",
            "organize_targets": "/api/organize/targets",
            "organize_prompt": "/api/organize/prompt",
            "organize_handoff": "/api/organize/handoff",
            "organize_files": "/api/organize/files",
            "organize_file_prompt": "/api/organize/file/prompt",
            "organize_file_handoff": "/api/organize/file/handoff",
            "config": "/api/config",
            "config_prompt": "/api/config/prompt",
            "config_handoff": "/api/config/handoff",
            "tasks_advance": "/api/tasks/advance",
            "tasks_consume_open": "/api/tasks/consume_open",
            "tasks_clear": "/api/tasks/clear",
            "tasks_no_patch": "/api/tasks/no_patch",
            "tasks_interrupted": "/api/tasks/interrupted",
            "tasks_interrupted_resume": "/api/tasks/interrupted/resume",
            "tasks_interrupted_discard": "/api/tasks/interrupted/discard",
            "recovery": "/api/recovery",
            "recovery_report": "/api/recovery/report",
            "recovery_action": "/api/recovery/action",
            "recovery_clear": "/api/recovery/clear",
            "execute": "/api/execute",
            "run_command": "/api/run_command",
            "paste": "/api/paste",
            "paste_claim": "/api/paste/claim",
            "paste_status": "/api/paste/status",
        },
    }

def get_bridge_execution_status(bridge: Any) -> Dict[str, object]:
    """ブリッジまたはバインディングマネージャから現在のコマンド実行状態を取得する。"""
    getter = getattr(bridge, "get_execution_status", None)
    if callable(getter):
        status = getter()
        if isinstance(status, dict):
            return status
    binding_manager = getattr(bridge, "_binding_manager", None)
    bm_getter = getattr(binding_manager, "get_execution_status", None)
    if callable(bm_getter):
        status = bm_getter()
        if isinstance(status, dict):
            return status
    return {
        "running": False,
        "count": 0,
        "kind": None,
        "command": "",
        "tab_id": "",
        "started_at": None,
        "started_at_ms": None,
        "elapsed_ms": 0,
        "commands": [],
    }

def get_bridge_recovery_status(bridge: Any) -> Dict[str, object]:
    """ブリッジから現在の停止・復旧状態を取得する。"""
    rec_getter = getattr(bridge, "get_recovery_status", None)
    if callable(rec_getter):
        status = rec_getter()
        if isinstance(status, dict):
            return status
    return {"stopped": False}

def get_bridge_latest_intent(
    bridge: Any,
    *,
    tab_id: Optional[str] = None,
) -> Optional[Dict[str, object]]:
    """ブリッジから最新のAI実行内容（修正理由＋対象ファイル一覧）を安全に取得する。"""
    return resolve_bridge_latest_intent(bridge, tab_id=tab_id)

def get_bridge_mode_status(bridge: Any) -> Dict[str, object]:
    """ブリッジから現在の動作モードおよび利用可能モード一覧を取得する。"""
    return resolve_bridge_mode_status(bridge)

def get_bridge_allow_all_commands(bridge: Any) -> bool:
    """ブリッジから現在の任意コマンド全実行モードフラグを取得する。"""
    return resolve_bridge_allow_all_commands(bridge)

def get_bridge_auto_version_status(
    bridge: Any,
    *,
    use_git_cache: bool = True,
) -> Dict[str, object]:
    """ブリッジから現在の自動バージョン管理設定および現在バージョン情報を取得する。"""
    return resolve_bridge_auto_version_status(bridge, use_git_cache=use_git_cache)

def get_bridge_interrupted_task_status(bridge: Any) -> Dict[str, object]:
    """ブリッジから非実行時の中断タスク検知状態を取得する。"""
    return resolve_bridge_interrupted_task_status(bridge)

def handle_get_interrupted_task(handler: Any, bridge: Any) -> None:
    """GET /api/tasks/interrupted を処理して現在の中断タスク検知状態を返す。"""
    if not handler.verify_access():
        return
    status = get_bridge_interrupted_task_status(bridge)
    handler.send_json(int(HTTPStatus.OK), {"ok": True, **status})

def handle_post_interrupted_task_resume(handler: Any, bridge: Any) -> None:
    """POST /api/tasks/interrupted/resume を処理して中断タスクを復帰する。"""
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=True)
    if payload is None:
        return
    try:
        dispatch_fn = getattr(bridge, "_dispatch_interrupted_task_resume_payload", None)
        if callable(dispatch_fn):
            status_code, body = dispatch_fn(payload)
        else:
            from .aistudio_bridge_handoff_interrupted import resume_interrupted_task

            status_code, body = resume_interrupted_task(bridge, payload)
        handler.send_json(status_code, body)
    except Exception as e:
        print(f"✖ 中断タスク復帰処理中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})

def handle_post_interrupted_task_discard(handler: Any, bridge: Any) -> None:
    """POST /api/tasks/interrupted/discard を処理して中断タスク削除とロールバックを行う。"""
    if not handler.verify_access():
        return
    payload = handler.read_json_body(allow_empty=True)
    if payload is None:
        return
    try:
        dispatch_fn = getattr(bridge, "_dispatch_interrupted_task_discard_payload", None)
        if callable(dispatch_fn):
            status_code, body = dispatch_fn(payload)
        else:
            from .aistudio_bridge_handoff_interrupted import discard_interrupted_task

            status_code, body = discard_interrupted_task(bridge, payload)
        handler.send_json(status_code, body)
    except Exception as e:
        print(f"✖ 中断タスク削除・ロールバック処理中にエラーが発生しました: {e}", file=sys.stderr, flush=True)
        handler.send_json(int(HTTPStatus.INTERNAL_SERVER_ERROR), {"ok": False, "message": str(e)})
