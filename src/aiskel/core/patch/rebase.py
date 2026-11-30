"""Module: @role: 先行パッチの置換前後履歴に基づく後続パッチの座標追従・競合検出・リベース適用を担当する。"""

from dataclasses import dataclass, field
import difflib
from typing import List, Optional, Tuple

from ..syntax_block_editor import clean_excessive_blank_lines
from .matcher import find_strict_matches, normalize_search_bounds

@dataclass(frozen=True)
class AtomicOp:
    """特定のスナップショット行座標系における単一の行範囲置換・削除・挿入操作。"""

    start: int
    end: int
    new_lines: Tuple[str, ...]

    @property
    def delta(self) -> int:
        return len(self.new_lines) - (self.end - self.start)

@dataclass(frozen=True)
class EditStep:
    """1回の編集によるスナップショット間の行変換操作列。"""

    ops: Tuple[AtomicOp, ...] = ()

@dataclass
class FileEditHistory:
    """単一ファイルの初期スナップショットおよび適用済み編集ステップ履歴を保持する。"""

    snapshots: List[List[str]] = field(default_factory=list)
    steps: List[EditStep] = field(default_factory=list)

def compute_edit_step(prev_lines: List[str], next_lines: List[str]) -> EditStep:
    """変更前後行リストの共通前後を除外し最小限の AtomicOp 列を抽出する。"""
    p = 0
    n_prev = len(prev_lines)
    n_next = len(next_lines)
    while p < n_prev and p < n_next and prev_lines[p] == next_lines[p]:
        p += 1
    s = 0
    while (n_prev - s) > p and (n_next - s) > p and prev_lines[n_prev - 1 - s] == next_lines[n_next - 1 - s]:
        s += 1

    if p == n_prev - s and p == n_next - s:
        return EditStep(ops=())

    # なぜ必要か: 共通する空行や括弧行を SequenceMatcher が自動除外(autojunk)する誤動作を防ぐため
    matcher = difflib.SequenceMatcher(None, prev_lines[p : n_prev - s], next_lines[p : n_next - s], autojunk=False)
    ops: List[AtomicOp] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            ops.append(
                AtomicOp(
                    start=p + i1,
                    end=p + i2,
                    new_lines=tuple(next_lines[p + j1 : p + j2]),
                )
            )
    return EditStep(ops=tuple(ops))

def record_edit_transition(history: FileEditHistory, prev_content: str, new_content: str) -> None:
    """仮想バッファの変更前後内容を履歴スナップショットおよび編集ステップとして記録する。"""
    prev_lines = prev_content.replace("\r\n", "\n").splitlines()
    next_lines = new_content.replace("\r\n", "\n").splitlines()
    if not history.snapshots:
        history.snapshots.append(prev_lines)
    step = compute_edit_step(prev_lines, next_lines)
    history.steps.append(step)
    history.snapshots.append(next_lines)

def touches_prior_edits(history: FileEditHistory, cur_content: str, new_content: str) -> bool:
    """提案された置換が先行チャンクの書き込み済み行を上書き・巻き戻しするか判定する。"""
    if not history.snapshots or not history.steps:
        return False
    cur_lines = cur_content.replace("\r\n", "\n").splitlines()
    if len(cur_lines) != len(history.snapshots[-1]):
        return False

    touched = [False] * len(history.snapshots[0])
    for step in history.steps:
        for op in reversed(step.ops):
            touched[op.start : op.end] = [True] * len(op.new_lines)

    if len(touched) != len(cur_lines):
        return False

    new_lines = new_content.replace("\r\n", "\n").splitlines()
    proposed = compute_edit_step(cur_lines, new_lines)
    for op in proposed.ops:
        if op.start < op.end and any(touched[op.start : op.end]):
            return True
    return False

def _extract_non_empty_ops(
    snap_lines: List[str],
    replace_lines: List[str],
    m_start: int,
    m_end: int,
    ne_indices: List[int],
) -> List[AtomicOp]:
    """空行無視照合時の非空行対応から空行重複を避けて AtomicOp 列を抽出する。"""
    ne_search_texts = [snap_lines[idx].strip() for idx in ne_indices]
    ne_replace = [(j, line.strip()) for j, line in enumerate(replace_lines) if line.strip()]
    ne_replace_texts = [txt for _, txt in ne_replace]

    if ne_search_texts == ne_replace_texts:
        snap_slice = snap_lines[m_start:m_end]
        if snap_slice == replace_lines:
            return []
        matcher = difflib.SequenceMatcher(None, snap_slice, replace_lines, autojunk=False)
        ops: List[AtomicOp] = []
        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            if tag != "equal":
                ops.append(AtomicOp(start=m_start + i1, end=m_start + i2, new_lines=tuple(replace_lines[j1:j2])))
        return ops

    matcher = difflib.SequenceMatcher(None, ne_search_texts, ne_replace_texts, autojunk=False)
    ops = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            continue
        if j1 == j2:
            ops.append(AtomicOp(start=ne_indices[i1], end=ne_indices[i2 - 1] + 1, new_lines=()))
            continue
        r_start = ne_replace[j1][0]
        r_end = ne_replace[j2 - 1][0] + 1
        new_slice = tuple(replace_lines[r_start:r_end])
        if i1 == i2:
            pos = ne_indices[-1] + 1 if i1 >= len(ne_indices) else ne_indices[i1]
            ops.append(AtomicOp(start=pos, end=pos, new_lines=new_slice))
        else:
            ops.append(AtomicOp(start=ne_indices[i1], end=ne_indices[i2 - 1] + 1, new_lines=new_slice))
    return ops

def _extract_indent_aligned_ops(
    snap_slice: List[str],
    adj_search: List[str],
    adj_replace: List[str],
    adj_m_start: int,
) -> List[AtomicOp]:
    """インデント無視照合時に検索・ファイル側いずれかと一致するコンテキスト行を除外する。"""
    stripped_search = [s.strip() for s in adj_search]
    stripped_replace = [r.strip() for r in adj_replace]
    matcher = difflib.SequenceMatcher(None, stripped_search, stripped_replace, autojunk=False)
    ops: List[AtomicOp] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            ops.append(
                AtomicOp(
                    start=adj_m_start + i1,
                    end=adj_m_start + i2,
                    new_lines=tuple(adj_replace[j1:j2]),
                )
            )
            continue
        for k in range(i2 - i1):
            s_idx = i1 + k
            r_idx = j1 + k
            rep_line = adj_replace[r_idx]
            if adj_search[s_idx] != rep_line and snap_slice[s_idx] != rep_line:
                ops.append(
                    AtomicOp(
                        start=adj_m_start + s_idx,
                        end=adj_m_start + s_idx + 1,
                        new_lines=(rep_line,),
                    )
                )
    return ops

def _extract_chunk_ops_on_snapshot(
    snap_lines: List[str],
    search_lines: List[str],
    replace_lines: List[str],
    m_start: int,
    m_end: int,
    match_kind: str,
    ne_indices: Optional[List[int]],
) -> List[AtomicOp]:
    """スナップショット上の照合位置からチャンクの実質変更部分のみを AtomicOp 列へ分解する。"""
    s_start, s_end, core_search = normalize_search_bounds(search_lines)
    is_delete = not any(line.strip() for line in replace_lines)
    if is_delete:
        return [AtomicOp(start=m_start, end=m_end, new_lines=())]

    if match_kind == "non_empty" and ne_indices is not None:
        return _extract_non_empty_ops(snap_lines, replace_lines, m_start, m_end, ne_indices)

    adj_m_start = m_start
    adj_m_end = m_end
    adj_search = list(core_search)
    adj_replace = list(replace_lines)

    if s_start > 0:
        lead_search = search_lines[:s_start]
        if (
            m_start >= s_start
            and [l.strip() for l in snap_lines[m_start - s_start : m_start]] == [l.strip() for l in lead_search]
        ):
            adj_m_start -= s_start
            adj_search = lead_search + adj_search
        elif len(adj_replace) >= s_start and all(not l.strip() for l in adj_replace[:s_start]):
            adj_replace = adj_replace[s_start:]

    trail_cnt = len(search_lines) - s_end
    if trail_cnt > 0:
        trail_search = search_lines[s_end:]
        if (
            m_end + trail_cnt <= len(snap_lines)
            and [l.strip() for l in snap_lines[m_end : m_end + trail_cnt]] == [l.strip() for l in trail_search]
        ):
            adj_m_end += trail_cnt
            adj_search = adj_search + trail_search
        elif len(adj_replace) >= trail_cnt and all(not l.strip() for l in adj_replace[-trail_cnt:]):
            adj_replace = adj_replace[:-trail_cnt]

    if match_kind == "indent":
        return _extract_indent_aligned_ops(
            snap_lines[adj_m_start:adj_m_end], adj_search, adj_replace, adj_m_start
        )

    matcher = difflib.SequenceMatcher(None, adj_search, adj_replace, autojunk=False)
    ops: List[AtomicOp] = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag != "equal":
            ops.append(
                AtomicOp(
                    start=adj_m_start + i1,
                    end=adj_m_start + i2,
                    new_lines=tuple(adj_replace[j1:j2]),
                )
            )
    return ops

def _transform_op_through_step(
    op: AtomicOp,
    step: EditStep,
) -> Tuple[Optional[AtomicOp], bool, bool]:
    """単一の AtomicOp を 1 ステップの EditStep を通して次スナップショット座標へ変換する。"""
    cur_op = op
    shift = 0
    for b in step.ops:
        if cur_op.start < cur_op.end:
            b_before = b.end <= cur_op.start
            b_after = cur_op.end <= b.start
        else:
            b_before = b.end < cur_op.start or (b.start < b.end and b.end == cur_op.start)
            b_after = cur_op.end < b.start or (cur_op.start == b.start and b.start < b.end)

        if b_before:
            shift += b.delta
            continue
        if b_after:
            break

        if cur_op.start == b.start and cur_op.end == b.end and cur_op.new_lines == b.new_lines:
            return None, True, False

        # なぜ必要か: 隣接ブロックが共有境界行に同一変更を重複記述した場合のみ安全にマージするため
        b_new_len = len(b.new_lines)
        if (
            cur_op.start < cur_op.end
            and b.start == cur_op.start
            and b.end <= cur_op.end
            and len(cur_op.new_lines) >= b_new_len
            and cur_op.new_lines[:b_new_len] == b.new_lines
        ):
            cur_op = AtomicOp(
                start=b.end,
                end=cur_op.end,
                new_lines=cur_op.new_lines[b_new_len:],
            )
            shift += b.delta
            if cur_op.start == cur_op.end and not cur_op.new_lines:
                return None, True, False
            continue

        if (
            cur_op.start < cur_op.end
            and cur_op.start < b.start
            and b.end == cur_op.end
            and len(cur_op.new_lines) >= b_new_len
            and (b_new_len == 0 or cur_op.new_lines[-b_new_len:] == b.new_lines)
        ):
            cur_op = AtomicOp(
                start=cur_op.start,
                end=b.start,
                new_lines=cur_op.new_lines[: len(cur_op.new_lines) - b_new_len],
            )
            if cur_op.start == cur_op.end and not cur_op.new_lines:
                return None, True, False
            break

        return None, False, True

    return (
        AtomicOp(
            start=cur_op.start + shift,
            end=cur_op.end + shift,
            new_lines=cur_op.new_lines,
        ),
        False,
        False,
    )

def _transform_ops_to_current(
    ops: List[AtomicOp],
    steps: List[EditStep],
) -> Tuple[List[AtomicOp], bool, bool]:
    """スナップショット上の AtomicOp 群を最新バッファ座標まで順次変換する。"""
    current_ops = list(ops)
    any_already_applied = False
    for step in steps:
        if not step.ops:
            continue
        next_ops: List[AtomicOp] = []
        for op in current_ops:
            transformed, already_applied, conflict = _transform_op_through_step(op, step)
            if conflict:
                return [], False, True
            if already_applied:
                any_already_applied = True
            elif transformed is not None:
                next_ops.append(transformed)
        current_ops = next_ops
    return current_ops, any_already_applied, False

def apply_rebased_search_replace(
    history: FileEditHistory,
    current_content: str,
    search_lines: List[str],
    replace_lines: List[str],
    *,
    force_replace: bool = False,
) -> Tuple[Optional[str], str, bool, bool]:
    """先行スナップショット上で検索ブロックを照合し、現在バッファへ非競合差分をリベース適用する。"""
    if not history.steps or len(history.snapshots) < 2:
        return None, "", False, False

    _, _, core_search = normalize_search_bounds(search_lines)
    if not core_search:
        return None, "", False, False

    is_delete = not any(line.strip() for line in replace_lines)
    content_normalized = current_content.replace("\r\n", "\n")
    cur_lines = content_normalized.splitlines()
    if len(cur_lines) != len(history.snapshots[-1]):
        return None, "", False, False

    for snap_idx in range(len(history.snapshots) - 2, -1, -1):
        snap_lines = history.snapshots[snap_idx]
        matches = find_strict_matches(snap_lines, core_search)
        if not matches:
            continue

        for m_start, m_end, match_kind, ne_indices in matches:
            chunk_ops = _extract_chunk_ops_on_snapshot(
                snap_lines, search_lines, replace_lines, m_start, m_end, match_kind, ne_indices
            )
            if not chunk_ops:
                return content_normalized, "", not force_replace, False

            transformed_ops, any_already_applied, conflict = _transform_ops_to_current(
                chunk_ops, history.steps[snap_idx:]
            )
            if conflict:
                return (
                    None,
                    "先行する置換ブロックと同一箇所で内容が競合しているため適用できません。",
                    False,
                    True,
                )

            if not transformed_ops:
                if any_already_applied:
                    return content_normalized, "", not force_replace, False
                continue

            new_lines = list(cur_lines)
            for op in reversed(transformed_ops):
                new_lines[op.start : op.end] = list(op.new_lines)
            if is_delete:
                new_lines = clean_excessive_blank_lines(new_lines, transformed_ops[0].start)

            result = "\n".join(new_lines)
            if current_content.endswith("\n") and result and not result.endswith("\n"):
                result += "\n"
            return result, "", False, False

    return None, "", False, False
