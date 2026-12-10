"""Module: @role: コンテキスト抽出・検査・監視・AI Studioブリッジ系サブコマンドのCLI引数定義を担当する。"""
import argparse
from pathlib import Path
from typing import Any, Optional

from .core.aistudio_extension import DEFAULT_BRIDGE_HOST, DEFAULT_BRIDGE_PORT
from .core.bloat_detector import DEFAULT_BLOAT_MAX_CHARS, DEFAULT_BLOAT_MAX_LINES, DEFAULT_TOP_FILES_COUNT
from .core.code_extractor import DEFAULT_MAX_CHARS
from .core.dependency_graph import DEFAULT_TRAVERSE_DEPTH
from .core.outline_extractor import DEFAULT_MAX_FILES
from .core.search_common import DEFAULT_MAX_RESULTS, DEFAULT_MAX_SNIPPET_CHARS

class TrackFormatAction(argparse.Action):
    def __call__(
        self,
        parser: argparse.ArgumentParser,
        namespace: argparse.Namespace,
        values: object,
        option_string: Optional[str] = None,
    ) -> None:
        setattr(namespace, self.dest, values)
        setattr(namespace, "_explicit_format", True)


def _add_common_output_arguments(parser: argparse.ArgumentParser) -> None:
    parser.add_argument("--stdout", action="store_true", help="結果をクリップボードへコピーせず標準出力へ出力します")
    parser.add_argument("--no-clipboard", action="store_true", help="クリップボードへの自動コピーをスキップし、標準出力へ出力します")
    parser.add_argument("--no-focus", action="store_true", help="コピー後にデフォルトブラウザを最前面に表示する処理をスキップします")
    parser.add_argument("--no-paste", action="store_true", help="ブラウザ最前面化後のプロンプト入力欄への自動貼り付けをスキップします")
    parser.add_argument("--no-error-clipboard", action="store_true", help="抽出失敗時にエラー詳細でクリップボードを上書きする処理をスキップします")
    parser.add_argument("--max-chars", type=int, default=DEFAULT_MAX_CHARS, help=f"出力・コピーを許可する最大文字数 (デフォルト: {DEFAULT_MAX_CHARS:,})")
    parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")

def register_context_subcommands(subparsers: Any) -> None:
    scope_parser = subparsers.add_parser("scope", aliases=["sc"], help="指定したディレクトリやファイル＋直接依存先のみに限定して要約バンドルを生成します")
    scope_parser.add_argument("targets", nargs="+", help="対象ディレクトリまたはファイルパス (カンマ・スペース区切り可)")
    scope_parser.add_argument("--dir", type=Path, default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    scope_parser.add_argument("-r", "--recursive", action="store_true", help="指定ディレクトリ配下を再帰的に対象に含める (デフォルトも再帰、--shallowで直下のみ)")
    scope_parser.add_argument("--shallow", action="store_true", help="ディレクトリ指定時に直下のファイルのみを対象とする")
    scope_parser.add_argument("--no-deps", action="store_true", help="直接依存先ファイルの自動同梱をスキップする")
    scope_parser.add_argument("--no-tree", action="store_true", help="<project_tree> の出力を省略する")
    scope_parser.add_argument("--format", choices=["txt", "xml", "markdown"], default="txt", help="バンドル出力フォーマット")
    scope_parser.add_argument("--policy", type=Path, default=None, help="バンドルに注入するカスタムポリシーファイルのパス")
    scope_parser.add_argument("-c", "--copy", "--clipboard", dest="clipboard", action="store_true", help="生成結果をクリップボードにコピーする")
    scope_parser.add_argument("-o", "--output", type=Path, default=None, help="出力先ファイルパス (省略時は標準出力)")
    scope_parser.add_argument("--max-extra-chars", type=int, default=8000, help="パーサー非対応ファイルを明示指定した際の最大出力文字数 (0で省略)")

    copy_parser = subparsers.add_parser("copy", aliases=["c", "cp"], help="指定したファイルや関数・クラスのコードをクリップボードにコピーします")
    copy_parser.add_argument("specs", nargs="+", help="コピー対象 (書式: path/to/file[:func_or_class,...])")
    copy_parser.add_argument("-d", "--deps", "--dependencies", action="store_true", help="指定した関数・クラスが参照している同一ファイル内の依存ノードも自動で一緒にコピーします")
    _add_common_output_arguments(copy_parser)

    deps_parser = subparsers.add_parser("deps", help="指定ファイルの順・逆インポート依存グラフを探索して出力します")
    deps_parser.add_argument("targets", nargs="+", help="依存関係を調べる対象ファイルパスまたはモジュール名 (複数指定可)")
    deps_parser.add_argument("-r", "--reverse", action="store_true", help="逆依存（対象ファイルをインポートしている側）を探索します")
    deps_parser.add_argument("-b", "--both", action="store_true", help="順依存と逆依存の両方を同時に出力します")
    deps_parser.add_argument("-d", "--depth", type=int, default=DEFAULT_TRAVERSE_DEPTH, help=f"依存ツリーの探索深さ (デフォルト: {DEFAULT_TRAVERSE_DEPTH})")
    deps_parser.add_argument("-e", "--external", dest="include_external", action="store_true", help="外部パッケージ依存も併記します")
    _add_common_output_arguments(deps_parser)

    find_parser = subparsers.add_parser("find", help="関数・クラス文脈付きの軽量キーワード検索を実行して出力します")
    find_parser.add_argument("query", type=str, help="検索するキーワードまたは正規表現パターン")
    find_parser.add_argument("path", nargs="?", default=None, help="検索対象を絞り込むパスまたはglobパターン (省略時はプロジェクト全体)")
    find_parser.add_argument("-p", "--path", dest="path_filter", type=str, default=None, help="検索対象を絞り込むパスまたはglobパターン (例: src/aiskel, *.py)")
    find_parser.add_argument("-r", "-E", "--regex", action="store_true", help="検索クエリを正規表現として扱います")
    find_parser.add_argument("-s", "--case-sensitive", action="store_true", help="大文字・小文字を区別して検索します")
    find_parser.add_argument("-n", "--max-results", "--limit", dest="max_results", type=int, default=DEFAULT_MAX_RESULTS, help=f"最大表示件数 (デフォルト: {DEFAULT_MAX_RESULTS})")
    find_parser.add_argument("--max-snippet-chars", type=int, default=DEFAULT_MAX_SNIPPET_CHARS, help=f"各ヒット行スニペットの最大文字数 (デフォルト: {DEFAULT_MAX_SNIPPET_CHARS})")
    _add_common_output_arguments(find_parser)

    refs_parser = subparsers.add_parser("refs", help="指定シンボルの定義箇所と参照箇所をプロジェクト全体から逆引きして出力します")
    refs_parser.add_argument("symbol", type=str, help="逆引きするシンボル名 (例: MyClass, MyClass.method, func_name)")
    refs_parser.add_argument("path", nargs="?", default=None, help="検索対象を絞り込むパスまたはglobパターン (省略時はプロジェクト全体)")
    refs_parser.add_argument("-p", "--path", dest="path_filter", type=str, default=None, help="検索対象を絞り込むパスまたはglobパターン (例: src/aiskel, *.py)")
    refs_parser.add_argument("-n", "--max-results", "--limit", dest="max_results", type=int, default=DEFAULT_MAX_RESULTS, help=f"最大表示件数 (デフォルト: {DEFAULT_MAX_RESULTS})")
    refs_parser.add_argument("--max-snippet-chars", type=int, default=DEFAULT_MAX_SNIPPET_CHARS, help=f"各出現行スニペットの最大文字数 (デフォルト: {DEFAULT_MAX_SNIPPET_CHARS})")
    _add_common_output_arguments(refs_parser)

    outline_parser = subparsers.add_parser("outline", help="ディレクトリ・ファイル単位の1行要約と公開シグネチャのアウトラインを抽出して出力します")
    outline_parser.add_argument("targets", nargs="*", default=[], help="対象ディレクトリ・ファイル・globパターン (省略時はプロジェクト全体)")
    outline_parser.add_argument("-a", "--all", "--private", "--include-private", dest="include_private", action="store_true", help="プライベートな関数・メソッド・クラスも含めて出力します")
    outline_parser.add_argument("--compact", action=argparse.BooleanOptionalAction, default=None, help="コンパクト出力形式を強制有効/無効化します (--no-compact で詳細シグネチャ強制)")
    outline_parser.add_argument("--no-cache", "--force", dest="no_cache", action="store_true", help="要約キャッシュを使用せず最新ソースから直接再解析します")
    outline_parser.add_argument("-n", "--max-files", "--limit", dest="max_files", type=int, default=DEFAULT_MAX_FILES, help=f"最大抽出ファイル数 (デフォルト: {DEFAULT_MAX_FILES})")
    _add_common_output_arguments(outline_parser)

    bloat_parser = subparsers.add_parser("bloat", aliases=["b", "size"], help="ファイルの行数・文字数を計測し、肥大化ファイルを検出してAI向け分割指示をクリップボードに保存します")
    bloat_parser.add_argument("project_dir", type=Path, nargs="?", default=Path("."), help="プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    bloat_parser.add_argument("-l", "--max-lines", type=int, default=None, help=f"肥大化とみなす最大行数 (デフォルト: {DEFAULT_BLOAT_MAX_LINES})")
    bloat_parser.add_argument("-c", "-C", "--max-chars", type=int, default=None, help=f"肥大化とみなす最大文字数 (デフォルト: {DEFAULT_BLOAT_MAX_CHARS:,})")
    bloat_parser.add_argument("-n", "--top", "--limit", type=int, default=DEFAULT_TOP_FILES_COUNT, dest="top_count", help=f"肥大化ファイル未検出時に表示する上位ファイル数 (デフォルト: {DEFAULT_TOP_FILES_COUNT})")
    bloat_parser.add_argument("-e", "--exclude", action="append", default=[], help="追加で除外するファイルまたはディレクトリパス (カンマ区切り可)")
    bloat_parser.add_argument("--no-clipboard", action="store_true", help="クリップボードへの自動保存を行わず標準出力のみ行います")
    bloat_parser.add_argument("--no-focus", action="store_true", help="コピー後にデフォルトブラウザを最前面に表示する処理をスキップします")
    bloat_parser.add_argument("-q", "--quiet", action="store_true", help="肥大化ファイルが検出されなかった場合のメッセージを抑制します")

    docs_parser = subparsers.add_parser("docs", aliases=["d"], help="HTMLドキュメントをAI向けに解析・軽量構造化して出力します")
    docs_parser.add_argument("targets", type=Path, nargs="*", default=[], help="解析対象のHTMLファイルまたはディレクトリのパス (省略時は標準入力またはカレントディレクトリ)")
    docs_parser.add_argument("-c", "-cp", "--clipboard", "--copy", dest="clipboard", action="store_true", help="解析結果をクリップボードに自動保存します")
    docs_parser.add_argument("-o", "--output", type=Path, default=None, help="解析結果を保存する出力ファイルパス (省略時は標準出力)")

    watch_parser = subparsers.add_parser("watch", aliases=["w"], help="ファイル変更を常時監視し、変更があるたびに自動でスケルトン同期を実行します")
    watch_parser.add_argument("project_dir", type=Path, nargs="?", default=Path("."), help="監視対象のプロジェクトルートディレクトリ")
    watch_parser.add_argument("output_dir", type=Path, nargs="?", default=None, help="スケルトン化したファイルを出力する先のパス")
    watch_parser.add_argument("-i", "--interval", type=float, default=1.0, help="ポーリング間隔 (秒, デフォルト: 1.0)")
    watch_parser.add_argument("-f", "--full-path", action="append", default=[], help="スケルトン化せずフルコードのまま保持するファイルまたはフォルダのパス")
    watch_parser.add_argument("-k", "--keep-func", action="append", default=[], help="内部実装を削除せず保持する関数やメソッド名")
    watch_parser.add_argument("--only-nodes", action="append", default=[], help="指定したクラスや関数のみを抽出し、それ以外を完全に削除する")
    watch_parser.add_argument("--no-bundle", action="store_true", help="単一ファイル・バンドルの出力を行わない")
    watch_parser.add_argument("--format", choices=["txt", "xml", "markdown"], default="txt", help="単一バンドルファイルの出力フォーマット")
    watch_parser.add_argument("--policy", type=Path, default=None, help="バンドルに自動注入するカスタムポリシーファイルのパス")
    watch_parser.add_argument("--force", "--no-cache", action="store_true", help="初回同期時に要約キャッシュを無視して全ファイルを強制的に再解析・再要約する")
    watch_parser.add_argument("--no-ui", action="store_true", help="UIレイヤーのファイルを除外してロジック層のみを抽出する")

    listen_parser = subparsers.add_parser("listen", aliases=["l"], help="Google AI Studioの推論完了を監視し、応答内の aiskel c コマンドを自動実行するローカルブリッジを起動します")
    listen_parser.add_argument("project_dir", type=Path, nargs="?", default=Path("."), help="対象プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    listen_parser.add_argument("--host", type=str, default=DEFAULT_BRIDGE_HOST, help=f"待受ホスト (デフォルト: {DEFAULT_BRIDGE_HOST})")
    listen_parser.add_argument("--port", type=int, default=DEFAULT_BRIDGE_PORT, help=f"待受ポート (デフォルト: {DEFAULT_BRIDGE_PORT})")
    listen_parser.add_argument("--token", type=str, default=None, help="任意の認証トークン (未指定時は拡張ディレクトリへ自動生成・永続化)")
    listen_parser.add_argument("--no-focus", action="store_true", help="自動実行時にブラウザ最前面表示を行わない")
    listen_parser.add_argument("--no-paste", action="store_true", help="自動実行時にプロンプト入力欄への自動貼り付けを行わない")
    listen_parser.add_argument("--auto-run", action=argparse.BooleanOptionalAction, default=None, help="自動貼り付け完了後にAI StudioのRunボタンを自動押下する (--no-auto-run で明示的に無効化)")
    listen_parser.add_argument("--max-auto-tabs", "--patch-handoff-max-tabs", dest="patch_handoff_max_tabs", type=int, default=None, metavar="N", help="パッチ出力検知時の新規タブ自動作成上限回数 (0で自動新タブ作成を無効化)")
    listen_parser.add_argument("--extension-dir", type=Path, default=None, help="ブラウザ拡張機能ファイルの出力先ディレクトリ")
    listen_parser.add_argument("--export-extension", action="store_true", help="ブラウザ拡張機能ファイル (Chrome/Edge/Firefox) のみ出力して終了します")
    listen_parser.add_argument("--print-userscript", action="store_true", help="Tampermonkey/Violentmonkey用の監視スクリプトを標準出力に表示して終了します")

    start_parser = subparsers.add_parser("start", aliases=["s"], help="プロジェクトを同期してバンドルを準備し、AI Studio監視ブリッジを開始します")
    start_parser.add_argument("project_dir", type=Path, nargs="?", default=Path("."), help="対象プロジェクトのルートディレクトリ (デフォルト: カレントディレクトリ)")
    start_parser.add_argument("output_dir", type=Path, nargs="?", default=None, help="スケルトン・バンドルを出力する先のパス")
    start_parser.add_argument("--no-sync", action="store_true", help="開始時のスケルトン・バンドル同期をスキップします")
    start_parser.add_argument("--no-clipboard", action="store_true", help="バンドル内容のクリップボード自動コピーをスキップします")
    start_parser.add_argument("--no-browser", action="store_true", help="起動時の既存空チャットタブ検出・自動貼り付けをスキップします")
    start_parser.add_argument("--url", type=str, default="https://aistudio.google.com/", help="既存空チャットタブ検出の対象とするURL (デフォルト: https://aistudio.google.com/)")
    start_parser.add_argument("--host", type=str, default=DEFAULT_BRIDGE_HOST, help=f"待受ホスト (デフォルト: {DEFAULT_BRIDGE_HOST})")
    start_parser.add_argument("--port", type=int, default=DEFAULT_BRIDGE_PORT, help=f"待受ポート (デフォルト: {DEFAULT_BRIDGE_PORT})")
    start_parser.add_argument("--token", type=str, default=None, help="任意の認証トークン (未指定時は拡張ディレクトリへ自動生成・永続化)")
    start_parser.add_argument("--no-focus", action="store_true", help="起動時および自動実行時のブラウザ最前面表示（および自動貼り付け）を行わない")
    start_parser.add_argument("--no-start-focus", action="store_true", help="起動時のブラウザ最前面表示（および自動貼り付け）のみを行わない")
    start_parser.add_argument("--no-auto-focus", action="store_true", help="推論完了後の自動実行時のブラウザ最前面表示（および自動貼り付け）のみを行わない")
    start_parser.add_argument("--no-paste", action="store_true", help="起動時および自動実行時にプロンプト入力欄への自動貼り付けを行わない")
    start_parser.add_argument("--no-start-paste", action="store_true", help="起動時のプロンプト入力欄への自動貼り付けのみを行わない")
    start_parser.add_argument("--no-auto-paste", action="store_true", help="推論完了後の自動実行時のプロンプト入力欄への自動貼り付けのみを行わない")
    start_parser.add_argument("--auto-run", action=argparse.BooleanOptionalAction, default=None, help="自動実行での貼り付け完了後にAI StudioのRunボタンを自動押下する (--no-auto-run で明示的に無効化)")
    start_parser.add_argument("--two-stage", action=argparse.BooleanOptionalAction, default=None, help="1度目の軽量探索インデックス＋2度目スコープ限定引き継ぎモードを強制有効/無効化する")
    start_parser.add_argument("--max-auto-tabs", "--patch-handoff-max-tabs", dest="patch_handoff_max_tabs", type=int, default=None, metavar="N", help="パッチ出力検知時の新規タブ自動作成上限回数 (0で自動新タブ作成を無効化)")
    start_parser.add_argument("--extension-dir", type=Path, default=None, help="ブラウザ拡張機能ファイルの出力先ディレクトリ")
    start_parser.add_argument("-f", "--full-path", action="append", default=[], help="スケルトン化せずフルコードのまま保持するファイルまたはフォルダのパス")
    start_parser.add_argument("-k", "--keep-func", action="append", default=[], help="内部実装を削除せず保持する関数やメソッド名")
    start_parser.add_argument("--focus", action="append", default=[], help="指定したファイルまたはディレクトリのみを処理対象とする")
    start_parser.add_argument("--focus-deps", action="store_true", help="--focusで指定したファイルの直接依存ファイルも自動的に対象に含める")
    start_parser.add_argument("--only-nodes", action="append", default=[], help="指定したクラスや関数のみを抽出し、それ以外を完全に削除する")
    start_parser.add_argument("--no-bundle", action="store_true", help="単一ファイル・バンドルの出力を行わない")
    start_parser.add_argument("--format", choices=["txt", "xml", "markdown"], default="txt", action=TrackFormatAction, help="単一バンドルファイルの出力フォーマット")
    start_parser.add_argument("--policy", type=Path, default=None, help="バンドルに自動注入するカスタムポリシーファイルのパス")
    start_parser.add_argument("--force", "--no-cache", action="store_true", help="要約キャッシュを無視して全ファイルを強制的に再解析・再要約する")
    start_parser.add_argument("--no-ui", action="store_true", help="UIレイヤーのファイルを除外してロジック層のみを抽出する")
    start_parser.add_argument("-g", "--git-diff", "--git-dif", "--diff", dest="git_diff", action="store_true", help="Gitの差分から、変更されたファイルとそれに直接依存するファイルのみを抽出する")
