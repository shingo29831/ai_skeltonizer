"""Module: @role: CLI引数の正規化およびカンマ区切り引数の展開を担当する。"""
from typing import AbstractSet, List, Optional, Set


def normalize_cli_args(
    args: List[str],
    subcommand_names: Optional[AbstractSet[str]] = None,
) -> List[str]:
    # 可変長位置引数の途中にオプションが混在した場合でも順序を再構成して解析エラーを防止
    if not args:
        return args

    # なぜ必要か: サブコマンド判定と整合させるため copy/c/cp および scope/sc の位置引数再構成は先頭指定時のみ適用する
    if args[0] in ("scope", "sc"):
        prefix, rest = args[:1], args[1:]
        options, positionals = [], []
        i = 0
        while i < len(rest):
            token = rest[i]
            if token in ("-r", "--recursive", "--shallow", "--no-deps", "--no-tree", "-c", "--copy", "--clipboard", "-h", "--help"):
                options.append(token)
                i += 1
            elif token in ("--dir", "--format", "--policy", "-o", "--output", "--max-extra-chars"):
                options.append(token)
                if i + 1 < len(rest):
                    options.append(rest[i + 1])
                    i += 2
                else:
                    i += 1
            elif any(token.startswith(f"{opt}=") for opt in ("--dir", "--format", "--policy", "--output", "--max-extra-chars")):
                options.append(token)
                i += 1
            else:
                positionals.append(token)
                i += 1
        return prefix + options + positionals

    if args[0] in ("copy", "c", "cp"):
        prefix, rest = args[:1], args[1:]
        options, positionals = [], []
        i = 0
        while i < len(rest):
            token = rest[i]
            if token in ("-d", "--deps", "--dependencies", "--no-focus", "--no-paste", "--no-error-clipboard", "-h", "--help"):
                options.append(token)
                i += 1
            elif token in ("--max-chars", "--dir"):
                options.append(token)
                if i + 1 < len(rest):
                    options.append(rest[i + 1])
                    i += 2
                else:
                    i += 1
            elif token.startswith("--max-chars=") or token.startswith("--dir="):
                options.append(token)
                i += 1
            else:
                positionals.append(token)
                i += 1
        return prefix + options + positionals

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
            if token in ("-d", "--deps", "--dependencies", "--no-focus", "--no-paste", "--no-error-clipboard", "--force", "--no-cache", "--no-ui", "--index", "--index-no-files", "-g", "--git-diff", "--git-dif", "--diff", "--no-bundle", "--focus-deps"):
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
