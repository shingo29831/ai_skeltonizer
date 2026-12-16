"""Module: @role: 操作モードフラグ(D/W/A/P/B)別の仮想バッファ適用および厳密削除処理を担当する。"""

from pathlib import Path
from typing import Callable, List, Optional, Tuple

from ..block_patcher import replace_blocks_in_lines
from ..syntax_block_editor import (
    BLOCK_PATTERN,
    clean_excessive_blank_lines,
    delete_block_from_lines,
    extract_blocks,
    find_block_range,
)
from .applier_types import PatchApplyState
from .matcher import find_and_delete_strict, normalize_search_bounds
from .parser import DELETE_DIRECTIVE_PATTERN
from .rebase import FileEditHistory, apply_rebased_search_replace, record_edit_transition

def _record_content_change(
    state: PatchApplyState,
    current_file: Path,
    prev_content: str,
    new_content: str,
) -> None:
    history = state.edit_histories.setdefault(current_file, FileEditHistory())
    record_edit_transition(history, prev_content, new_content)

def _is_annotation_line(line: str) -> bool:
    stripped = line.strip()
    return stripped.startswith("@") or (stripped.startswith("[") and stripped.endswith("]"))

def _match_block_header(line: str) -> Optional[Tuple[str, str]]:
    b_match = BLOCK_PATTERN.match(line)
    if not b_match:
        return None
    b_type = b_match.group(1) or "function"
    b_name = b_match.group(2) or b_match.group(3) or b_match.group(4)
    if not b_name:
        return None
    return b_type, b_name

def _extract_leading_block_header(lines: List[str]) -> Optional[Tuple[str, str]]:
    for line in lines:
        if not line.strip() or _is_annotation_line(line):
            continue
        return _match_block_header(line)
    return None

def _extract_signature_only_blocks(core_search: List[str]) -> Optional[List[Tuple[str, str]]]:
    """削除対象が構文ブロックのシグネチャ行（およびデコレータ）のみで構成される場合に一覧を返す。"""
    targets: List[Tuple[str, str]] = []
    for line in core_search:
        if not line.strip() or _is_annotation_line(line):
            continue
        header = _match_block_header(line)
        if header is None:
            return None
        targets.append(header)
    return targets if targets else None

def _is_directive_only_search(core_search: List[str]) -> bool:
    if not core_search:
        return True
    return all(not line.strip() or bool(DELETE_DIRECTIVE_PATTERN.match(line)) for line in core_search)

def apply_delete_chunk(
    state: PatchApplyState,
    current_file: Path,
    disp_path: Path,
    content: str,
    search_lines: List[str],
    block_line_no: int,
    *,
    del_node_name: Optional[str] = None,
    file_exists: bool = True,
    revert: bool = False,
) -> None:
    """削除フラグ(D)指定チャンクを厳密照合・構文ブロック完全除去で確実に削除する。"""
    if revert:
        err_msg = "削除フラグ(D)チャンクのリバートには対応していません"
        print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if not file_exists:
        err_msg = "削除対象ファイルが存在しません"
        print(f"✖ 削除失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: 削除失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    content_normalized = content.replace("\r\n", "\n")
    content_lines = content_normalized.splitlines()
    s_start, s_end, core_search = normalize_search_bounds(search_lines)

    # なぜ必要か: target_node指定時の行単位削除で関数全体を誤削除しないよう限定する
    if del_node_name and (s_start >= s_end or _is_directive_only_search(core_search)):
        ok, new_lines = delete_block_from_lines(content_lines, del_node_name)
        if not ok:
            err_msg = f"削除対象の関数/クラス '{del_node_name}' が見つかりません"
            print(f"✖ 削除失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.failed_details.append(f"{disp_path}: 削除失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.fail_count += 1
            return
        new_content = "\n".join(new_lines)
        if new_content and not new_content.endswith("\n"):
            new_content += "\n"
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"🗑 関数/クラス削除成功: {del_node_name} ({disp_path})")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    if s_start >= s_end:
        err_msg = "削除対象ブロックが空です"
        print(f"✖ 削除失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: 削除失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    sig_targets = _extract_signature_only_blocks(core_search)
    if sig_targets:
        working_lines = list(content_lines)
        deleted_names: List[str] = []
        for b_type, b_name in sig_targets:
            ok, working_lines = delete_block_from_lines(working_lines, b_name, b_type)
            if not ok:
                err_msg = f"削除対象の関数/クラス '{b_name}' が見つかりません"
                print(f"✖ 削除失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
                state.failed_details.append(f"{disp_path}: 削除失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
                state.fail_count += 1
                return
            deleted_names.append(b_name)
        new_content = "\n".join(working_lines)
        if new_content and not new_content.endswith("\n"):
            new_content += "\n"
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"🗑 構文ブロック削除成功: {', '.join(deleted_names)} ({disp_path})")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    new_content, error_msg, matched_range, is_ambiguous = find_and_delete_strict(content, search_lines)

    if new_content is not None and matched_range is not None:
        m_start, m_end = matched_range
        leading_header = _extract_leading_block_header(content_lines[m_start:m_end])
        if leading_header is not None:
            b_type, b_name = leading_header
            b_start, b_end = find_block_range(content_lines, b_name, b_type)
            # なぜ必要か: 関数/クラス本体の一部のみ削除されて末尾やデコレータが残留する構文破壊を防ぐため
            if b_start != -1 and b_start <= m_start < b_end and (m_start > b_start or m_end < b_end):
                expanded_end = max(m_end, b_end)
                new_lines = clean_excessive_blank_lines(
                    content_lines[:b_start] + content_lines[expanded_end:],
                    b_start,
                )
                new_content = "\n".join(new_lines)
                if new_content and content.endswith("\n") and not new_content.endswith("\n"):
                    new_content += "\n"

    if new_content is None and not is_ambiguous:
        history = state.edit_histories.get(current_file)
        if history is not None and history.steps:
            rebased_content, rebase_err, rebased_skipped, rebase_conflict = apply_rebased_search_replace(
                history, content, search_lines, [], force_replace=True
            )
            if rebase_conflict:
                error_msg = rebase_err
            elif rebased_content is not None and not rebased_skipped:
                new_content = rebased_content

    if new_content is not None:
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"🗑 削除成功: {disp_path}")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    print(f"✖ 削除失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {error_msg}")
    state.failed_details.append(f"{disp_path}: 削除失敗 (パッチ行 {block_line_no})\n  -> {error_msg}")
    state.fail_count += 1

def apply_write_chunk(
    state: PatchApplyState,
    current_file: Path,
    disp_path: Path,
    content: str,
    replace_lines: List[str],
    block_line_no: int,
    *,
    file_exists: bool = True,
    force_replace: bool = False,
    revert: bool = False,
) -> None:
    """全体書き込みフラグ(W)チャンクを新規作成または無条件ファイル全置換として適用する。"""
    if revert:
        err_msg = "全体書き込みフラグ(W)チャンクのリバートには対応していません"
        print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    new_content = "\n".join(replace_lines)
    if new_content and not new_content.endswith("\n"):
        new_content += "\n"

    if file_exists:
        content_normalized = content.replace("\r\n", "\n")
        if not force_replace and content_normalized == new_content:
            print(f"⏭ 全体置換スキップ (適用済み): {disp_path}")
            state.skipped_count += 1
            return
        state.files_to_delete.discard(current_file)
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"✔ ファイル全体置換成功: {disp_path}")
    else:
        state.files_to_delete.discard(current_file)
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, "", new_content)
        print(f"✨ 新規作成成功: {disp_path}")

    state.success_count += 1
    state.modified_files.add(current_file)

def apply_append_chunk(
    state: PatchApplyState,
    current_file: Path,
    disp_path: Path,
    content: str,
    search_lines: List[str],
    replace_lines: List[str],
    block_line_no: int,
    *,
    file_exists: bool = True,
    force_replace: bool = False,
    revert: bool = False,
) -> None:
    """末尾追記フラグ(A)チャンクを仮想バッファへ適用（またはリバート）する。"""
    if revert:
        s_start, s_end, core_search = normalize_search_bounds(search_lines)
        if s_start >= s_end or not file_exists:
            err_msg = "追記リバート対象の内容またはファイルが見つかりません"
            print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.fail_count += 1
            return
        content_lines = content.replace("\r\n", "\n").splitlines()
        trimmed_end = len(content_lines)
        while trimmed_end > 0 and not content_lines[trimmed_end - 1].strip():
            trimmed_end -= 1
        if trimmed_end >= len(core_search) and content_lines[trimmed_end - len(core_search) : trimmed_end] == core_search:
            new_lines = clean_excessive_blank_lines(content_lines[: trimmed_end - len(core_search)])
            new_content = "\n".join(new_lines)
            if new_content and not new_content.endswith("\n"):
                new_content += "\n"
            state.file_contents[current_file] = new_content
            _record_content_change(state, current_file, content, new_content)
            print(f"✔ 追記リバート成功: {disp_path}")
            state.success_count += 1
            state.modified_files.add(current_file)
            return
        err_msg = "ファイル末尾にリバート対象の追記内容が見つかりません"
        print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    r_start, r_end, core_replace = normalize_search_bounds(replace_lines)
    if r_start >= r_end:
        err_msg = "追記するコードが空です"
        print(f"✖ 追記失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: 追記失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if not file_exists or not content.strip():
        new_content = "\n".join(replace_lines)
        if not new_content.endswith("\n"):
            new_content += "\n"
        state.files_to_delete.discard(current_file)
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"✨ 追記新規作成成功: {disp_path}")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    content_lines = content.replace("\r\n", "\n").splitlines()
    trimmed_end = len(content_lines)
    while trimmed_end > 0 and not content_lines[trimmed_end - 1].strip():
        trimmed_end -= 1
    if not force_replace and trimmed_end >= len(core_replace) and content_lines[trimmed_end - len(core_replace) : trimmed_end] == core_replace:
        print(f"⏭ 末尾追記スキップ (適用済み): {disp_path}")
        state.skipped_count += 1
        return

    base_text = content.replace("\r\n", "\n")
    if not base_text.endswith("\n"):
        base_text += "\n"
    append_text = "\n".join(replace_lines)
    if not append_text.endswith("\n"):
        append_text += "\n"
    new_content = base_text + append_text
    state.files_to_delete.discard(current_file)
    state.file_contents[current_file] = new_content
    _record_content_change(state, current_file, content, new_content)
    print(f"✔ 末尾追記成功: {disp_path}")
    state.success_count += 1
    state.modified_files.add(current_file)

def apply_prepend_chunk(
    state: PatchApplyState,
    current_file: Path,
    disp_path: Path,
    content: str,
    search_lines: List[str],
    replace_lines: List[str],
    block_line_no: int,
    *,
    file_exists: bool = True,
    force_replace: bool = False,
    revert: bool = False,
) -> None:
    """先頭追記フラグ(P)チャンクを仮想バッファへ適用（またはリバート）する。"""
    if revert:
        s_start, s_end, core_search = normalize_search_bounds(search_lines)
        if s_start >= s_end or not file_exists:
            err_msg = "先頭追記リバート対象の内容またはファイルが見つかりません"
            print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
            state.fail_count += 1
            return
        content_lines = content.replace("\r\n", "\n").splitlines()
        trimmed_start = 0
        while trimmed_start < len(content_lines) and not content_lines[trimmed_start].strip():
            trimmed_start += 1
        if len(content_lines) - trimmed_start >= len(core_search) and content_lines[trimmed_start : trimmed_start + len(core_search)] == core_search:
            new_lines = clean_excessive_blank_lines(content_lines[trimmed_start + len(core_search) :])
            new_content = "\n".join(new_lines)
            if new_content and not new_content.endswith("\n"):
                new_content += "\n"
            state.file_contents[current_file] = new_content
            _record_content_change(state, current_file, content, new_content)
            print(f"✔ 先頭追記リバート成功: {disp_path}")
            state.success_count += 1
            state.modified_files.add(current_file)
            return
        err_msg = "ファイル先頭にリバート対象の追記内容が見つかりません"
        print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    r_start, r_end, core_replace = normalize_search_bounds(replace_lines)
    if r_start >= r_end:
        err_msg = "先頭追記するコードが空です"
        print(f"✖ 先頭追記失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: 先頭追記失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if not file_exists or not content.strip():
        new_content = "\n".join(replace_lines)
        if not new_content.endswith("\n"):
            new_content += "\n"
        state.files_to_delete.discard(current_file)
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        print(f"✨ 先頭追記新規作成成功: {disp_path}")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    content_lines = content.replace("\r\n", "\n").splitlines()
    trimmed_start = 0
    while trimmed_start < len(content_lines) and not content_lines[trimmed_start].strip():
        trimmed_start += 1
    if not force_replace and len(content_lines) - trimmed_start >= len(core_replace) and content_lines[trimmed_start : trimmed_start + len(core_replace)] == core_replace:
        print(f"⏭ 先頭追記スキップ (適用済み): {disp_path}")
        state.skipped_count += 1
        return

    prepend_text = "\n".join(replace_lines)
    if not prepend_text.endswith("\n"):
        prepend_text += "\n"
    base_text = content.replace("\r\n", "\n")
    new_content = prepend_text + base_text
    if not new_content.endswith("\n"):
        new_content += "\n"
    state.files_to_delete.discard(current_file)
    state.file_contents[current_file] = new_content
    _record_content_change(state, current_file, content, new_content)
    print(f"✔ 先頭追記成功: {disp_path}")
    state.success_count += 1
    state.modified_files.add(current_file)

def apply_block_replace_chunk(
    state: PatchApplyState,
    current_file: Path,
    disp_path: Path,
    project_root: Path,
    content: str,
    replace_lines: List[str],
    block_line_no: int,
    *,
    file_exists: bool = True,
    force_replace: bool = False,
    revert: bool = False,
    replace_blocks_fn: Callable[..., Tuple[int, int, int, List[str], List[str]]] = replace_blocks_in_lines,
    partial_replace_fn: Optional[Callable[..., None]] = None,
    new_file_fn: Optional[Callable[..., None]] = None,
) -> None:
    """構文ブロック置換フラグ(B)チャンクを関数・クラス単位の置換または新規挿入として適用する。"""
    if revert:
        err_msg = "構文ブロック置換フラグ(B)チャンクのリバートには対応していません"
        print(f"✖ リバート失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: リバート失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if not any(line.strip() for line in replace_lines):
        err_msg = "置換後コードが空です"
        print(f"✖ ブロック置換失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: ブロック置換失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if not file_exists:
        if new_file_fn is not None:
            new_file_fn(state, current_file, disp_path, replace_lines, revert=False)
            return
        new_content = "\n".join(replace_lines)
        if new_content and not new_content.endswith("\n"):
            new_content += "\n"
        state.files_to_delete.discard(current_file)
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, "", new_content)
        print(f"✨ 新規作成成功: {disp_path}")
        state.success_count += 1
        state.modified_files.add(current_file)
        return

    blocks = extract_blocks(replace_lines)
    if not blocks:
        err_msg = "構文ブロック置換(B)対象の関数・クラス・定数定義が見つかりません"
        print(f"✖ ブロック置換失敗: {disp_path} (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.failed_details.append(f"{disp_path}: ブロック置換失敗 (パッチ行 {block_line_no})\n  -> {err_msg}")
        state.fail_count += 1
        return

    if partial_replace_fn is not None:
        partial_replace_fn(
            state,
            current_file,
            disp_path,
            project_root,
            content,
            content.splitlines(),
            replace_lines,
            blocks,
            force_replace=force_replace,
            replace_blocks_fn=replace_blocks_fn,
        )
        return

    s, f, sk, new_lines, bf = replace_blocks_fn(
        content.splitlines(),
        replace_lines,
        current_file,
        project_root,
        allow_create=True,
        force_replace=force_replace,
    )
    state.failed_details.extend(bf)
    if s > 0:
        new_content = "\n".join(new_lines)
        if not new_content.endswith("\n"):
            new_content += "\n"
        state.file_contents[current_file] = new_content
        _record_content_change(state, current_file, content, new_content)
        state.success_count += s
        state.fail_count += f
        state.skipped_count += sk
        state.modified_files.add(current_file)
    else:
        state.fail_count += f
        state.skipped_count += sk
