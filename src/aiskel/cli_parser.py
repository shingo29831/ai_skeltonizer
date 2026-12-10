"""Module: @role: CLI引数の正規化、各種サブコマンドの引数定義およびパース処理を担当する。"""
import argparse
import functools
import sys
from pathlib import Path
from typing import FrozenSet, List, Optional, Tuple

from .cli_parser_context_commands import TrackFormatAction, register_context_subcommands
from .cli_parser_edit_commands import register_edit_subcommands
from .cli_parser_normalize import normalize_cli_args, process_comma_separated_args
from .core.code_extractor import DEFAULT_MAX_CHARS

_TrackFormatAction = TrackFormatAction


def _add_root_arguments(target_parser: argparse.ArgumentParser) -> None:
    target_parser.add_argument("project_dir", type=Path, nargs="?", default=Path("."), help="解析対象のプロジェクトルートディレクトリのパス")
    target_parser.add_argument("output_dir", type=Path, nargs="?", default=None, help="スケルトン化したファイルを出力する先のパス")
    target_parser.add_argument("-f", "--full-path", action="append", default=[], help="スケルトン化せずフルコードのまま保持するファイルまたはフォルダのパス")
    target_parser.add_argument("-k", "--keep-func", action="append", default=[], help="内部実装を削除せず保持する関数やメソッド名")
    target_parser.add_argument("--focus", action="append", default=[], help="指定したファイルまたはディレクトリのみを処理対象とする")
    target_parser.add_argument("--focus-deps", action="store_true", help="--focusで指定したファイルの直接依存ファイルも自動的に対象に含める")
    target_parser.add_argument("--only-nodes", action="append", default=[], help="指定したクラスや関数のみを抽出し、それ以外を完全に削除する")
    target_parser.add_argument("--no-bundle", action="store_true", help="単一ファイル・バンドルの出力を行わない")
    target_parser.add_argument("--format", choices=["txt", "xml", "markdown"], default="txt", help="単一バンドルファイルの出力フォーマット")
    target_parser.add_argument("--policy", type=Path, default=None, help="バンドルに自動注入するカスタムポリシーファイルのパス")
    target_parser.add_argument("--force", "--no-cache", action="store_true", help="要約キャッシュを無視して全ファイルを強制的に再解析・再要約する")
    target_parser.add_argument("--no-ui", action="store_true", help="UIレイヤーのファイルを除外してロジック層のみを抽出する")
    target_parser.add_argument("--index", action="store_true", help="1度目探索用の軽量ディレクトリインデックス (directory_index) も生成する")
    target_parser.add_argument("--index-no-files", action="store_true", help="--index 出力時にディレクトリ直下ファイル一覧を省略する")
    target_parser.add_argument("-g", "--git-diff", "--git-dif", "--diff", dest="git_diff", action="store_true", help="Gitの差分から、変更されたファイルとそれに直接依存するファイルのみを抽出する")
    target_parser.add_argument("-c", "--copy", nargs="+", metavar="SPEC", help="指定したファイルや関数・クラスのコードをクリップボードにコピーします")
    target_parser.add_argument("-d", "--deps", "--dependencies", action="store_true", help="コピー時に参照している依存ノードも自動で一緒にコピーします")
    target_parser.add_argument("--stdout", action="store_true", help="コピー対象コードをクリップボードへ保存せず標準出力へ出力します")
    target_parser.add_argument("--no-clipboard", action="store_true", help="クリップボードへの自動コピーをスキップし、標準出力へ出力します")
    target_parser.add_argument("--no-focus", action="store_true", help="コピー後にデフォルトブラウザを最前面に表示する処理をスキップします")
    target_parser.add_argument("--no-paste", action="store_true", help="ブラウザ最前面化後のプロンプト入力欄への自動貼り付けをスキップします")
    target_parser.add_argument("--no-error-clipboard", action="store_true", help="コード抽出失敗時にエラー詳細でクリップボードを上書きする処理をスキップします")
    target_parser.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, help=f"クリップボードコピー時の最大文字数 (デフォルト: {DEFAULT_MAX_CHARS:,})")


@functools.lru_cache(maxsize=1)
def _get_registered_subcommand_names() -> FrozenSet[str]:
    _, subcommand_names = _create_subcommand_parser()
    return subcommand_names


def _create_subcommand_parser() -> Tuple[argparse.ArgumentParser, FrozenSet[str]]:
    parser = argparse.ArgumentParser(
        prog="aiskel",
        description="多言語プロジェクトのAIコンテキスト抽出、およびAI出力の自動適用ツール",
        formatter_class=argparse.RawTextHelpFormatter,
    )
    subparsers = parser.add_subparsers(dest="command", help="実行するコマンド (省略時はコンテキスト抽出を実行)")
    register_edit_subcommands(subparsers)
    register_context_subcommands(subparsers)

    return parser, frozenset(subparsers.choices.keys())


def parse_arguments(args: Optional[List[str]] = None) -> argparse.Namespace:
    parser, subcommand_names = _create_subcommand_parser()
    raw_args = list(args) if args is not None else sys.argv[1:]
    normalized = normalize_cli_args(raw_args, subcommand_names=subcommand_names)

    # なぜ必要か: サブコマンド時の余剰引数が親のnargs='?'位置引数へ吸い込まれて黙殺されるのを防ぐため
    if normalized and normalized[0] in subcommand_names:
        return parser.parse_args(normalized)

    args_before_dd = normalized[: normalized.index("--")] if "--" in normalized else normalized
    if "-h" in args_before_dd or "--help" in args_before_dd:
        _add_root_arguments(parser)
        # なぜ必要か: 位置引数がsubparsersへ誤解釈されるのを防ぐため
        help_flag = "--help" if "--help" in args_before_dd else "-h"
        return parser.parse_args([help_flag])

    root_parser = argparse.ArgumentParser(
        prog="aiskel",
        description="多言語プロジェクトのAIコンテキスト抽出、およびAI出力の自動適用ツール",
        formatter_class=argparse.RawTextHelpFormatter,
    )
    root_parser.set_defaults(command=None)
    _add_root_arguments(root_parser)
    return root_parser.parse_args(normalized)


_normalize_cli_args = normalize_cli_args
_process_comma_separated_args = process_comma_separated_args
