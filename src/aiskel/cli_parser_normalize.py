"""Module: @role: CLI引数の正規化およびカンマ区切り引数の展開を担当する。"""
from typing import AbstractSet, Dict, FrozenSet, List, Optional, Set, Tuple

_COMMON_EXPLORE_FLAGS: FrozenSet[str] = frozenset({
    "--stdout", "--no-clipboard", "--no-focus", "--no-paste", "--no-error-clipboard", "-h", "--help",
})
_COMMON_EXPLORE_VALUE_OPTS: FrozenSet[str] = frozenset({"--max-chars", "--dir"})

_SUBCOMMAND_REORDER_SPECS: Dict[str, Tuple[FrozenSet[str], FrozenSet[str]]] = {
    "scope": (
        frozenset({"-r", "--recursive", "--shallow", "--no-deps", "--no-tree", "-c", "--copy", "--clipboard", "-h", "--help"}),
        frozenset({"--dir", "--format", "--policy", "-o", "--output", "--max-extra-chars"}),
    ),
    "sc": (
        frozenset({"-r", "--recursive", "--shallow", "--no-deps", "--no-tree", "-c", "--copy", "--clipboard", "-h", "--help"}),
        frozenset({"--dir", "--format", "--policy", "-o", "--output", "--max-extra-chars"}),
    ),
    "copy": (
        frozenset({"-d", "--deps", "--dependencies"}) | _COMMON_EXPLORE_FLAGS,
        _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "c": (
        frozenset({"-d", "--deps", "--dependencies"}) | _COMMON_EXPLORE_FLAGS,
        _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "cp": (
        frozenset({"-d", "--deps", "--dependencies"}) | _COMMON_EXPLORE_FLAGS,
        _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "deps": (
        frozenset({"-r", "--reverse", "-b", "--both", "-e", "--external"}) | _COMMON_EXPLORE_FLAGS,
        frozenset({"-d", "--depth"}) | _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "find": (
        frozenset({"-r", "-E", "--regex", "-s", "--case-sensitive"}) | _COMMON_EXPLORE_FLAGS,
        frozenset({"-p", "--path", "-n", "--max-results", "--limit", "--max-snippet-chars"}) | _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "refs": (
        _COMMON_EXPLORE_FLAGS,
        frozenset({"-p", "--path", "-n", "--max-results", "--limit", "--max-snippet-chars"}) | _COMMON_EXPLORE_VALUE_OPTS,
    ),
    "outline": (
        frozenset({"-a", "--all", "--private", "--include-private", "--compact", "--no-compact", "--no-cache", "--force"})
        | _COMMON_EXPLORE_FLAGS,
        frozenset({"-n", "--max-files", "--limit"}) | _COMMON_EXPLORE_VALUE_OPTS,
    ),
}

def _classify_short_option_cluster(
    token: str,
    short_flag_chars: AbstractSet[str],
    short_value_chars: AbstractSet[str],
) -> Optional[str]:
    chars = token[1:]
    for idx, ch in enumerate(chars):
        if ch in short_flag_chars:
            continue
        if ch in short_value_chars:
            return "standalone" if idx + 1 < len(chars) else "needs_value"
        return None
    return "standalone"

def _reorder_subcommand_args(
    args: List[str],
    flag_options: AbstractSet[str],
    value_options: AbstractSet[str],
) -> List[str]:
    prefix, rest = args[:1], args[1:]
    long_value_prefixes = tuple(f"{opt}=" for opt in value_options if opt.startswith("--"))
    short_flag_chars = frozenset(
        opt[1] for opt in flag_options if len(opt) == 2 and opt.startswith("-") and not opt.startswith("--")
    )
    short_value_chars = frozenset(
        opt[1] for opt in value_options if len(opt) == 2 and opt.startswith("-") and not opt.startswith("--")
    )
    options: List[str] = []
    positionals: List[str] = []
    tail: List[str] = []
    i = 0
    while i < len(rest):
        token = rest[i]
        # なぜ必要か: `--` 以降の検索クエリ等をオプションとして誤解釈しないため
        if token == "--":
            tail = rest[i:]
            break
        if token in flag_options:
            options.append(token)
            i += 1
        elif token in value_options:
            options.append(token)
            if i + 1 < len(rest) and rest[i + 1] != "--":
                options.append(rest[i + 1])
                i += 2
            else:
                i += 1
        elif long_value_prefixes and token.startswith(long_value_prefixes):
            options.append(token)
            i += 1
        elif len(token) > 2 and token.startswith("-") and not token.startswith("--"):
            # 短オプション連結(-re)や値結合(-d2/-n10/-rd2)も位置引数と分離する
            cluster_kind = _classify_short_option_cluster(token, short_flag_chars, short_value_chars)
            if cluster_kind == "standalone":
                options.append(token)
                i += 1
            elif cluster_kind == "needs_value":
                options.append(token)
                if i + 1 < len(rest) and rest[i + 1] != "--":
                    options.append(rest[i + 1])
                    i += 2
                else:
                    i += 1
            else:
                positionals.append(token)
                i += 1
        else:
            positionals.append(token)
            i += 1
    return prefix + options + positionals + tail

def normalize_cli_args(
    args: List[str],
    subcommand_names: Optional[AbstractSet[str]] = None,
) -> List[str]:
    # 可変長位置引数の途中にオプションが混在した場合でも順序を再構成して解析エラーを防止
    if not args:
        return args

    # なぜ必要か: サブコマンド判定と整合させるため対象サブコマンドの位置引数再構成は先頭指定時のみ適用する
    reorder_spec = _SUBCOMMAND_REORDER_SPECS.get(args[0])
    if reorder_spec is not None:
        return _reorder_subcommand_args(args, reorder_spec[0], reorder_spec[1])

    # なぜ必要か: サブコマンド実行時にルートレベルの -c 正規化との競合を防ぐため
    if subcommand_names is not None:
        known_subcommands = subcommand_names
    else:
        from .cli_parser import _get_registered_subcommand_names

        known_subcommands = _get_registered_subcommand_names()
    if args[0] in known_subcommands:
        return args

    c_idx = -1
    for i, a in enumerate(args):
        if a in ("-c", "--copy"):
            c_idx = i
            break

    if c_idx != -1:
        prefix, rest = args[:c_idx], args[c_idx:]
        options, specs, c_flag = [], [], rest[0]
        i = 1
        while i < len(rest):
            token = rest[i]
            if token in ("-d", "--deps", "--dependencies", "--stdout", "--no-clipboard", "--no-focus", "--no-paste", "--no-error-clipboard", "--force", "--no-cache", "--no-ui", "--index", "--index-no-files", "-g", "--git-diff", "--git-dif", "--diff", "--no-bundle", "--focus-deps"):
                options.append(token)
                i += 1
            elif token in ("--max-chars", "-f", "--full-path", "-k", "--keep-func", "--focus", "--only-nodes", "--format", "--policy"):
                options.append(token)
                if i + 1 < len(rest):
                    options.append(rest[i + 1])
                    i += 2
                else:
                    i += 1
            elif any(token.startswith(f"{opt}=") for opt in ("--max-chars", "--full-path", "--keep-func", "--focus", "--only-nodes", "--format", "--policy")):
                options.append(token)
                i += 1
            else:
                specs.append(token)
                i += 1
        return prefix + options + [c_flag] + specs

    return args


def process_comma_separated_args(arg_list: List[str]) -> Set[str]:
    result = set()
    for item in arg_list:
        for part in item.split(","):
            cleaned = part.strip()
            if cleaned:
                result.add(cleaned)
    return result
