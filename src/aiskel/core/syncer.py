"""Module: @role: プロジェクト内ファイルのスケルトン変換・差分同期・不要ファイル削除およびバンドル出力を統合管理する。"""
import os
import shutil
from pathlib import Path
from typing import Dict, List, Optional, Set, Tuple
from ..config import (
    ALLOWED_WRITE_PATH_TXT_FILES,
    DENIED_WRITE_PATH_TXT_FILES,
    META_CANDIDATE_CONFIG_FILES,
    PENDING_COMMIT_FILENAME,
    WRITE_PATHS_SAMPLE_FILENAME,
    SkeletonConfig,
)
from ..meta_config import (
    DEFAULT_SUMMARY_CACHE_DIR_NAME,
    DEFAULT_SUMMARY_CACHE_REL_PATH,
    load_slide_paths_from_meta,
)
from .aistudio_prompt_loader import get_meta_prompt_relative_paths
from .bundle_builder import TokenStats, build_bundle_file
from .token_counter import estimate_tokens
from ..parsers.base_parser import RoleEntry, DependencyEntry, generate_role_map_text, generate_dependency_map_text
from ..parsers.language_detector import get_parser_for_file

class ProjectSyncer:
    def __init__(self, project_root: Path, output_dir: Path, config: SkeletonConfig):
        self.project_root = project_root
        self.output_dir = output_dir
        self.config = config
        self.all_role_entries: List[RoleEntry] = []
        self.all_dependency_entries: List[DependencyEntry] = []
        self.file_contents_map: Dict[str, str] = {}
        self.token_stats = TokenStats()
        self.meta_dir = output_dir

    def _is_outdated(self, src_file: Path, dest_file: Path) -> bool:
        if not dest_file.exists():
            return True
        return os.path.getmtime(src_file) > os.path.getmtime(dest_file)

    def clean_deleted_files(self, current_target_files: List[Path]) -> int:
        if not self.output_dir.exists():
            return 0

        # なぜ必要か: バンドル・自動生成・設定・書き込み制御・カスタムプロンプト等の誤削除を防止
        protected_filenames: Set[str] = {
            "architecture_bundle.txt",
            "architecture_bundle.xml",
            "architecture_bundle.md",
            "architecture_bundle.markdown",
            "directory_index.txt",
            "directory_index.xml",
            "directory_index.md",
            "directory_index.markdown",
            "phase1_architecture_bundle.txt",
            "phase1_architecture_bundle.xml",
            "phase1_architecture_bundle.markdown",
            "phase2_context_bundle.txt",
            "phase2_context_bundle.xml",
            "phase2_context_bundle.markdown",
            "phase2_static_skeleton.txt",
            "test_command.txt",
            "test_cmd.txt",
            "command.txt",
            "test.txt",
            "run.txt",
            "test.sh",
            "test.bat",
            "test.cmd",
            "run.sh",
            PENDING_COMMIT_FILENAME,
            WRITE_PATHS_SAMPLE_FILENAME,
            "slides.json",
            "slides.html",
            "presentation.html",
            *META_CANDIDATE_CONFIG_FILES,
            *ALLOWED_WRITE_PATH_TXT_FILES,
            *DENIED_WRITE_PATH_TXT_FILES,
        }
        protected_rel_paths: Set[str] = set(get_meta_prompt_relative_paths())
        protected_rel_paths.add(DEFAULT_SUMMARY_CACHE_REL_PATH)

        # なぜ必要か: カスタム配置のスライドJSON/HTMLが同期時に誤削除されるのを防ぐため
        try:
            slide_json_rel, slide_html_rel = load_slide_paths_from_meta(self.project_root, self.output_dir)
            resolved_out = self.output_dir.resolve()
            resolved_root = self.project_root.resolve()
            for raw_rel in (slide_json_rel, slide_html_rel):
                parts = [p for p in raw_rel.replace("\\", "/").split("/") if p and p != "."]
                if not parts or any(p == ".." for p in parts):
                    continue
                if len(parts) > 1 and parts[0] in ("ai_meta", ".ai_meta"):
                    protected_rel_paths.add("/".join(parts[1:]))
                else:
                    protected_rel_paths.add("/".join(parts))
                    candidate = resolved_root.joinpath(*parts).resolve()
                    try:
                        protected_rel_paths.add(candidate.relative_to(resolved_out).as_posix())
                    except ValueError:
                        pass
        except (OSError, ValueError):
            pass

        if self.config.bundle_filename and self.config.bundle_filename.strip():
            bundle_rel = Path(self.config.bundle_filename.strip().replace("\\", "/")).as_posix().lstrip("./")
            if bundle_rel:
                protected_rel_paths.add(bundle_rel)

        if self.config.policy_path:
            try:
                rel_policy = self.config.policy_path.resolve().relative_to(self.output_dir.resolve()).as_posix()
                protected_rel_paths.add(rel_policy)
            except (ValueError, OSError):
                pass

        deleted_count = 0
        for root, _, files in os.walk(self.output_dir):
            for file in files:
                dest_path = Path(root) / file
                rel_path = dest_path.relative_to(self.output_dir).as_posix()
                if (
                    dest_path.name in protected_filenames
                    or rel_path in protected_rel_paths
                    or rel_path == DEFAULT_SUMMARY_CACHE_DIR_NAME
                    or rel_path.startswith(f"{DEFAULT_SUMMARY_CACHE_DIR_NAME}/")
                    or dest_path.name.startswith("architecture_bundle")
                    or dest_path.name.startswith("directory_index")
                    or dest_path.name.startswith("phase")
                ):
                    continue
                try:
                    dest_path.unlink()
                    deleted_count += 1
                except OSError:
                    pass

        for root, dirs, _ in os.walk(self.output_dir, topdown=False):
            for d in dirs:
                dir_path = Path(root) / d
                try:
                    if not any(dir_path.iterdir()):
                        dir_path.rmdir()
                except OSError:
                    pass

        return deleted_count

    def _read_text_safely(self, file_path: Path) -> Optional[str]:
        # 試行するエンコーディングのリスト。より厳密なものから順に試す。
        encodings_to_try = ["utf-8-sig", "utf-8", "cp932", "euc_jp", "shift_jis", "iso-2022-jp"]
        
        for enc in encodings_to_try:
            try:
                with open(file_path, "r", encoding=enc) as f:
                    content = f.read()
                    # BOMを除去 (utf-8-sig で読み込んだ場合は不要だが、念のため)
                    if content.startswith("\ufeff"):
                        content = content[1:]
                    return content
            except (UnicodeDecodeError, OSError):
                # デコード失敗またはファイルアクセスエラーの場合は次のエンコーディングを試す
                continue
        
        # 上記いずれのエンコーディングでも読み込めない場合、
        # 不正なバイトは '?' に置換して強制的にUTF-8として読み込む。
        try:
            with open(file_path, "r", encoding="utf-8", errors="replace") as f:
                content = f.read()
                if content.startswith("\ufeff"):
                    content = content[1:]
                return content
        except OSError:
            # ファイルアクセス自体に失敗した場合は None を返す
            return None

    def _read_and_analyze_only(self, src_file: Path, rel_path: str) -> str:
        content = self._read_text_safely(src_file)
        if content is None:
            return ""
        try:
            parser = get_parser_for_file(src_file)
            if parser:
                _, roles, dep = parser.parse_and_process(content, rel_path, set(), set())
                self.all_role_entries.extend(roles)
                self.all_dependency_entries.append(dep)
            return content
        except Exception as e:
            import traceback
            print(f"[警告] ファイルの事前解析中にエラーが発生しました (スキップします): {src_file}")
            print(f"エラー詳細: {type(e).__name__}: {e}")
            return ""

    def sync_files(self, target_files: List[Path], tree_text: str, force_rebuild: bool = False) -> Tuple[int, int, Optional[Path]]:
        updated_count = 0
        skipped_count = 0
        self.all_role_entries.clear()
        self.all_dependency_entries.clear()
        self.file_contents_map.clear()
        self.token_stats = TokenStats()

        for src_file in target_files:
            rel_path = src_file.relative_to(self.project_root).as_posix()

            raw_content = self._read_text_safely(src_file)
            is_binary = raw_content is None
            parser = get_parser_for_file(src_file)

            if not is_binary and raw_content is not None:
                self.token_stats.raw_chars += len(raw_content)
                self.token_stats.raw_tokens += estimate_tokens(raw_content)

            # 個別ファイルを出力しないため、キャッシュ判定は行わず常にメモリ上でパースする
            if is_binary or self.config.is_full_code_path(src_file) or not parser:
                updated_count += 1
                if not is_binary and raw_content is not None:
                    self.file_contents_map[rel_path] = raw_content
                    self.token_stats.skeleton_chars += len(raw_content)
                    self.token_stats.skeleton_tokens += estimate_tokens(raw_content)
                    if parser:
                        self._read_and_analyze_only(src_file, rel_path)
                continue

            try:
                assert raw_content is not None
                skeleton_code, roles, dependency = parser.parse_and_process(
                    raw_content, rel_path, self.config.keep_functions, self.config.only_nodes
                )
                self.all_role_entries.extend(roles)
                self.all_dependency_entries.append(dependency)
                self.file_contents_map[rel_path] = skeleton_code
                self.token_stats.skeleton_chars += len(skeleton_code)
                self.token_stats.skeleton_tokens += estimate_tokens(skeleton_code)

                updated_count += 1
            except Exception as e:
                import traceback
                error_details = traceback.format_exc()
                raise RuntimeError(
                    f"ファイル処理中に致命的なエラーが発生しました。\n"
                    f"対象ファイル: {src_file}\n"
                    f"エラー種別: {type(e).__name__}\n"
                    f"エラーメッセージ: {str(e)}\n"
                    f"--- スタックトレース ---\n{error_details}\n"
                    f"------------------------"
                ) from e

        self.meta_dir.mkdir(parents=True, exist_ok=True)

        role_map_text = generate_role_map_text(self.all_role_entries)
        dependency_map_text = generate_dependency_map_text(self.all_dependency_entries)

        bundle_path: Optional[Path] = None
        if self.config.create_bundle:
            bundle_path = build_bundle_file(
                project_root=self.project_root,
                output_dir=self.meta_dir,
                tree_text=tree_text,
                role_map_text=role_map_text,
                dependency_map_text=dependency_map_text,
                file_contents=self.file_contents_map,
                bundle_format=self.config.bundle_format,
                custom_policy_path=self.config.policy_path,
                bundle_filename=self.config.bundle_filename,
            )

        return updated_count, skipped_count, bundle_path
