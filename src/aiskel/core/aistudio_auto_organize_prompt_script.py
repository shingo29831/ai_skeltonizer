"""Module: @role: ブラウザ側での自動整理プロンプトオプション正規化・リクエスト構築・貼付/送信制御のJavaScriptを生成する。"""

from .client_scripts import load_client_script

def build_auto_organize_prompt_js() -> str:
    """自動整理プロンプトのオプション解析・取得・挿入/自動送信を行うJS関数群を返す。"""
    return load_client_script("auto_organize/prompt.js")
