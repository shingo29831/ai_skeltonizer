"""Module: @role: aiskel探索・コピーコマンドのクォート内正規表現許容およびクォート外シェル記号拒否のユニットテストを提供する。"""
from pathlib import Path

import pytest

from aiskel.core.aistudio_command_extract import extract_aiskel_commands
from aiskel.core.aistudio_command_tokens import CommandValidationError
from aiskel.core.aistudio_command_validate import build_safe_command_argv

def test_find_allows_pipe_and_regex_meta_inside_quotes(tmp_path: Path) -> None:
    target_dir = tmp_path / "src" / "aiskel" / "core" / "client_scripts" / "monitor"
    target_dir.mkdir(parents=True)

    cmd_double = (
        'aiskel find -r -p src/aiskel/core/client_scripts/monitor '
        '"all_tasks_completed|AISKEL_AUTO_APPLY|next_task_handoff|stop_without_patch"'
    )
    argv, _ = build_safe_command_argv([cmd_double], tmp_path)
    assert argv == [
        "find",
        "--dir",
        str(tmp_path.resolve()),
        "-r",
        "-p",
        "src/aiskel/core/client_scripts/monitor",
        "all_tasks_completed|AISKEL_AUTO_APPLY|next_task_handoff|stop_without_patch",
    ]

    cmd_single = "aiskel find -r -p src/aiskel/core/client_scripts/monitor '^foo|bar$'"
    argv_single, _ = build_safe_command_argv([cmd_single], tmp_path)
    assert argv_single[-1] == "^foo|bar$"

def test_extract_trims_trailing_prose_with_quoted_regex_pipe() -> None:
    text = 'aiskel find -r -p src "foo|bar" を確認します。'
    commands = extract_aiskel_commands(text)
    assert commands == ['aiskel find -r -p src "foo|bar"']

@pytest.mark.parametrize(
    "bad_cmd",
    [
        "aiskel find -r -p src foo|bar",
        'aiskel find -r -p src "foo|bar" | head -n 5',
        'aiskel find -r -p src "foo|bar"; rm -rf /',
        'aiskel find -r -p src "foo|bar"$(whoami)',
        'aiskel find -r -p src "foo|bar" > out.txt',
        "aiskel find -r -p src foo`whoami`",
    ],
)
def test_find_rejects_unquoted_shell_meta(tmp_path: Path, bad_cmd: str) -> None:
    (tmp_path / "src").mkdir()
    with pytest.raises(CommandValidationError, match="危険なシェル記号"):
        build_safe_command_argv([bad_cmd], tmp_path)

def test_allow_all_commands_mode_flag_contract() -> None:
    from aiskel.core import aistudio_command_tier as tier_mod
    from aiskel.core import aistudio_command_validate as validate_mod

    assert callable(getattr(validate_mod, "build_safe_command_argv", None))
    # echo はデフォルトで Tier 1 のため、通常時は要承認(Tier 2)となるコマンドで ON/OFF 差を検証する
    sample_cmd = "pip install requests"
    off_decision = tier_mod.classify_command_tier(sample_cmd, allow_all_commands=False)
    on_decision = tier_mod.classify_command_tier(sample_cmd, allow_all_commands=True)
    assert off_decision.command == sample_cmd
    assert on_decision.command == sample_cmd
    assert off_decision.tier is tier_mod.CommandRiskTier.TIER_2
    assert off_decision.requires_approval is True
    assert on_decision.tier is tier_mod.CommandRiskTier.TIER_1
    assert on_decision.is_auto_allowed is True
