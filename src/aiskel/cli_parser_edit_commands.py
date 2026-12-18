"""Module: @role: 編集・検証・バージョン管理系サブコマンド(apply/revert/check/commit/move/test/version/version-down)のCLI引数定義を担当する。"""
import argparse
from pathlib import Path
from typing import Any

from .cli_version import DEFAULT_HISTORY_LIMIT, VERSION_COMMAND_NAMES, VERSION_DOWN_COMMAND_NAMES
from .core.version_manager import DEFAULT_INITIAL_VERSION

def _register_version_subcommands(subparsers: Any) -> None:
    version_parser = subparsers.add_parser(
        VERSION_COMMAND_NAMES[0],
        aliases=list(VERSION_COMMAND_NAMES[1:]),
        help="自動バージョン管理機能のON/OFF設定、バージョン管理用ファイルパスの変更・作成、および現在状態の確認を行います",
    )
    version_parser.add_argument(
        "action",
        nargs="?",
        choices=["status", "on", "off", "enable", "disable", "init", "history"],
        default=None,
        help="実行操作 (省略時は現在の設定とバージョンを確認 / on: 有効化＋ファイル作成 / off: 無効化 / init: ファイル作成 / history: 履歴表示)",
    )
    version_parser.add_argument(
        "--dir",
        type=Path,
        default=Path("."),
        help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)",
    )
    version_parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="設定ファイル(ai_meta等)の読込・保存先ディレクトリ",
    )
    toggle_group = version_parser.add_mutually_exclusive_group()
    toggle_group.add_argument(
        "--on",
        "--enable",
        dest="enable_flag",
        action="store_true",
        help="自動バージョン管理機能をONにし、設定先にバージョン管理用ファイルが無ければ自動作成します",
    )
    toggle_group.add_argument(
        "--off",
        "--disable",
        dest="disable_flag",
        action="store_true",
        help="自動バージョン管理機能をOFFにします",
    )
    version_parser.add_argument(
        "--file",
        "--path",
        "--version-file",
        dest="version_file_path",
        type=str,
        default=None,
        metavar="PATH",
        help="バージョン管理用ファイルの相対パス (例: .aiskel/version.txt, meta/version.txt)",
    )
    version_parser.add_argument(
        "--version-dir",
        dest="version_dir",
        type=str,
        default=None,
        metavar="DIR",
        help="バージョン管理用ファイルの配置ディレクトリ (プロジェクトルート基準の相対パス)",
    )
    version_parser.add_argument(
        "--file-name",
        "--filename",
        dest="version_filename",
        type=str,
        default=None,
        metavar="NAME",
        help="バージョン管理用ファイルのファイル名",
    )
    version_parser.add_argument(
        "--init",
        "--create",
        dest="init_file",
        action="store_true",
        help="バージョン管理用ファイルが存在しない場合に初期値で作成します",
    )
    version_parser.add_argument(
        "--initial",
        dest="initial_version",
        type=int,
        default=None,
        metavar="N",
        help=f"バージョン管理用ファイル新規作成時の初期バージョン番号 (未指定時は既存履歴または {DEFAULT_INITIAL_VERSION})",
    )
    version_parser.add_argument(
        "--history",
        "--log",
        dest="show_history",
        action="store_true",
        help="Git履歴上の自動バージョンコミット一覧を表示します",
    )
    version_parser.add_argument(
        "--limit",
        type=int,
        default=DEFAULT_HISTORY_LIMIT,
        metavar="N",
        help=f"履歴表示時の最大件数 (デフォルト: {DEFAULT_HISTORY_LIMIT})",
    )
    version_parser.add_argument(
        "--json",
        action="store_true",
        help="設定・状態や履歴をJSON形式で出力します",
    )

    version_down_parser = subparsers.add_parser(
        VERSION_DOWN_COMMAND_NAMES[0],
        aliases=list(VERSION_DOWN_COMMAND_NAMES[1:]),
        help="コミット履歴から現在より一つ下のバージョンを見つけてそのコミットへ戻します",
    )
    version_down_parser.add_argument(
        "--dir",
        type=Path,
        default=Path("."),
        help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)",
    )
    version_down_parser.add_argument(
        "--output-dir",
        type=Path,
        default=None,
        help="設定ファイル(ai_meta等)の参照先ディレクトリ",
    )
    version_down_parser.add_argument(
        "--file",
        "--path",
        "--version-file",
        dest="version_file_path",
        type=str,
        default=None,
        metavar="PATH",
        help="参照するバージョン管理用ファイルの相対パスを一時的に上書き指定します",
    )
    version_down_parser.add_argument(
        "-t",
        "--to",
        "--target-version",
        dest="target_version",
        type=int,
        default=None,
        metavar="N",
        help="戻し先のバージョン番号を明示指定します (省略時は現在より一つ下のバージョンへ戻します)",
    )
    version_down_parser.add_argument(
        "-n",
        "--dry-run",
        action="store_true",
        help="実際にはGit復元を行わず、検出した対象バージョンと戻し先コミットハッシュのみ表示します",
    )
    version_down_parser.add_argument(
        "--clean-untracked",
        action="store_true",
        help="ロールバック後に未追跡ファイルも削除します (ai_meta/.ai_meta は保護されます)",
    )
    version_down_parser.add_argument(
        "--no-sync",
        action="store_true",
        help="ロールバック成功後のスケルトン・バンドル自動同期をスキップします",
    )
    version_down_parser.add_argument(
        "--json",
        action="store_true",
        help="実行結果をJSON形式で出力します",
    )

def register_edit_subcommands(subparsers: Any) -> None:
    apply_parser = subparsers.add_parser("apply", aliases=["a"], help="AIが出力した置換ブロック(<<<< ==== >>>>)をソースコードに自動適用します")
    apply_parser.add_argument("patch_file", type=Path, nargs="?", default=None, help="AIの出力テキストが保存されたファイルのパス (省略時はクリップボードから読み込みます)")
    apply_parser.add_argument("-p", "--paste", action="store_true", help="クリップボードを無視して、手動でのテキストペーストを強制します")
    apply_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    apply_parser.add_argument("-t", "--target", type=Path, default=None, help="置換対象のファイルを強制的に指定します")
    # CLI入力コスト削減のためサブコマンド専用の短縮フラグ -f を提供
    apply_parser.add_argument("-f", "--force-replace", action="store_true", help="置換済みのコードでも強制的に置換処理を実行します")
    apply_parser.add_argument("--revert", action="store_true", help="パッチの変更を元に戻すリバート処理を行います")
    apply_parser.add_argument("--check", "--verify", action="store_true", help="実際にファイルを変更せず、置換が成功するか事前検証します")
    apply_parser.add_argument("-n", "--dry-run", action="store_true", help="実際にファイルを変更せず、差分プレビュー(Unified Diff)を表示します")
    apply_parser.add_argument("-T", "--test", dest="test", nargs="?", const="auto", default=None, metavar="CMD", help="パッチ適用後にテストを実行し、失敗時は自動リバートします (コマンド省略時はai_metaの設定または自動検出)")
    apply_parser.add_argument("-e", "-r", "--exec", "--run", dest="exec_cmd", nargs="?", const="auto", default=None, metavar="CMD", help="パッチ適用後にai_meta内の設定ファイルまたは指定されたコマンドを実行します (省略時は設定ファイルから取得)")
    apply_parser.add_argument("--no-test", action="store_true", help="設定ファイルのコマンド実行および検証テストを明示的にスキップします")
    apply_parser.add_argument("--no-static-analysis", action="store_true", help="設定ファイルの静的コード解析コマンド実行を明示的にスキップします")
    apply_parser.add_argument("-y", "--yes", action="store_true", help="確認プロンプトをスキップし、自動的にコミットを承認・実行します")
    apply_parser.add_argument("--no-push", action="store_true", help="コミット成功後のプッシュ確認および git push をスキップします")
    apply_parser.add_argument("--no-sync", action="store_true", help="置換成功後のスケルトン・バンドル自動同期をスキップします")
    apply_parser.add_argument("--no-bloat", action="store_true", help="置換適用後のファイル肥大化自動チェックをスキップします")
    apply_parser.add_argument("--non-interactive", action="store_true", help="対話確認や継続待機プロンプトを表示せず非対話で実行します")
    apply_parser.add_argument("--allow-config-write", action="store_true", help=argparse.SUPPRESS)
    apply_parser.add_argument("--config-target", type=str, default=None, help=argparse.SUPPRESS)

    revert_parser = subparsers.add_parser("revert", aliases=["r"], help="AIが出力した置換ブロックの変更を元に戻すリバート処理を行います")
    revert_parser.add_argument("patch_file", type=Path, nargs="?", default=None, help="AIの出力テキストが保存されたファイルのパス")
    revert_parser.add_argument("-p", "--paste", action="store_true", help="クリップボードを無視して、手動でのテキストペーストを強制します")
    revert_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ")
    revert_parser.add_argument("-t", "--target", type=Path, default=None, help="置換対象のファイルを強制的に指定します")
    # CLI入力コスト削減のためサブコマンド専用の短縮フラグ -f を提供
    revert_parser.add_argument("-f", "--force-replace", action="store_true", help="置換済みのコードでも強制的に置換処理を実行します")
    revert_parser.add_argument("-n", "--dry-run", action="store_true", help="実際にファイルを変更せず、差分プレビューを表示します")
    revert_parser.add_argument("--no-sync", action="store_true", help="リバート成功後のスケルトン・バンドル自動同期をスキップします")

    check_parser = subparsers.add_parser("check", aliases=["chk", "verify"], help="実際にファイルを変更せず、AIパッチの置換が成功するか事前検証します")
    check_parser.add_argument("patch_file", type=Path, nargs="?", default=None, help="AIの出力テキストが保存されたファイルのパス (省略時はクリップボードから読み込みます)")
    check_parser.add_argument("-p", "--paste", action="store_true", help="クリップボードを無視して、手動でのテキストペーストを強制します")
    check_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    check_parser.add_argument("-t", "--target", type=Path, default=None, help="置換対象のファイルを強制的に指定します")
    check_parser.add_argument("-f", "--force-replace", action="store_true", help="置換済みのコードでも強制的に検証を実行します")
    check_parser.add_argument("--revert", action="store_true", help="リバート処理が成功するか検証します")
    check_parser.add_argument("--non-interactive", action="store_true", help="対話確認を表示せず非対話で実行します")
    check_parser.add_argument("--allow-config-write", action="store_true", help=argparse.SUPPRESS)
    check_parser.add_argument("--config-target", type=str, default=None, help=argparse.SUPPRESS)

    commit_parser = subparsers.add_parser("commit", aliases=["cm", "ci"], help="前回 aiskel apply でコミットしなかった変更を、保持されたコミットメッセージで後からコミットします")
    commit_parser.add_argument("-m", "--message", type=str, default=None, help="保持されたメッセージを上書きするコミットメッセージ")
    commit_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    commit_parser.add_argument("-a", "--all", action="store_true", help="保持された対象ファイルだけでなく、リポジトリ内の全変更をステージングしてコミットします")
    commit_parser.add_argument("-y", "--yes", action="store_true", help="確認プロンプトをスキップし、自動的にコミットを承認・実行します")
    commit_parser.add_argument("-p", "--push", action="store_true", help="コミット成功後に確認なしで git push を実行します")
    commit_parser.add_argument("-T", "--test", dest="test", nargs="?", const="auto", default=None, metavar="CMD", help="コミット前にテストを実行し、成功時のみコミットを提案します")
    commit_parser.add_argument("-n", "--dry-run", action="store_true", help="実際にはコミットせず、保持されているメッセージと対象ファイルを確認します")
    commit_parser.add_argument("--clear", action="store_true", help="保持されているコミット情報を破棄します")
    commit_parser.add_argument("--no-sync", action="store_true", help="コミット成功後のスケルトン・バンドル自動同期をスキップします")

    move_parser = subparsers.add_parser("move", aliases=["mv", "rename"], help="ファイルを移動または名前変更します（存在しない移動先ディレクトリは自動作成されます）")
    move_parser.add_argument("src", type=str, help="移動元ファイルパス")
    move_parser.add_argument("dst", type=str, help="移動先ファイルパスまたはディレクトリパス")
    move_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    move_parser.add_argument("-f", "--force-replace", action="store_true", help="移動先に既存ファイルがある場合でも上書きします")
    move_parser.add_argument("-n", "--dry-run", action="store_true", help="実際には移動せずプレビューのみ表示します")
    move_parser.add_argument("-y", "--yes", action="store_true", help="確認プロンプトをスキップして自動コミットします")
    move_parser.add_argument("--no-push", action="store_true", help="コミット成功後のプッシュ確認をスキップします")
    move_parser.add_argument("--no-sync", action="store_true", help="移動成功後のスケルトン・バンドル自動同期をスキップします")
    move_parser.add_argument("--no-rewrite-imports", action="store_true", help="ファイル移動後の参照元インポート自動更新をスキップします")

    test_parser = subparsers.add_parser("test", aliases=["t"], help="設定ファイル(ai_meta)または指定されたテスト・検証コマンドを実行します")
    test_parser.add_argument("cmd", nargs="*", default=[], help="実行するテストコマンド (省略時は設定ファイルから取得または自動検出)")
    test_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    test_parser.add_argument("-q", "--quiet", action="store_true", help="テスト実行中の標準出力を抑制します")
    test_parser.add_argument("--timeout", type=int, default=60, help="コマンド1件あたりのタイムアウト秒数 (デフォルト: 60秒)")

    _register_version_subcommands(subparsers)
