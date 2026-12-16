  const MONITOR_COPY_SUBCOMMANDS = __COPY_SUBCOMMANDS__;
  const MONITOR_EXPLORE_SUBCOMMANDS = __EXPLORE_SUBCOMMANDS__;
  const MONITOR_COPY_SUBCOMMAND_SET = new Set(MONITOR_COPY_SUBCOMMANDS.map((s) => String(s).toLowerCase()));
  const MONITOR_EXPLORE_SUBCOMMAND_SET = new Set(MONITOR_EXPLORE_SUBCOMMANDS.map((s) => String(s).toLowerCase()));
  const MONITOR_ALLOWED_SUBCOMMANDS_ALT = MONITOR_COPY_SUBCOMMANDS
    .concat(MONITOR_EXPLORE_SUBCOMMANDS)
    .map((s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const MONITOR_COMMAND_PREFIX_RE = new RegExp(
    '^(?:aiskel|skelify)\\s+(?:' + MONITOR_ALLOWED_SUBCOMMANDS_ALT + ')(?:\\s+|$)',
    'i'
  );
  const MONITOR_FORBIDDEN_SHELL_META_RE = /[;&|`$<>\r\n]/;
  const MONITOR_FENCE_BOUNDARY_RE = /^(?:`{3,}|~{3,})/;
  const MONITOR_TASK_HANDOFF_INLINE_RE = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
  const MONITOR_PROSE_PUNCT_RE = /[。、！？「」『』（）]/;
  const MONITOR_HIRAGANA_RE = /[\u3040-\u309f]/;
  const MONITOR_PATH_HINT_RE = /[/\\:.]/;
  const MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW = __SUBCOMMAND_BOOL_FLAGS__;
  const MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW = __SUBCOMMAND_VALUE_FLAGS__;
  const MONITOR_SUBCOMMAND_BOOL_FLAGS = {};
  const MONITOR_SUBCOMMAND_VALUE_FLAGS = {};
  Object.keys(MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW).forEach((kind) => {
    MONITOR_SUBCOMMAND_BOOL_FLAGS[kind] = new Set(MONITOR_SUBCOMMAND_BOOL_FLAGS_RAW[kind] || []);
  });
  Object.keys(MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW).forEach((kind) => {
    MONITOR_SUBCOMMAND_VALUE_FLAGS[kind] = new Set(MONITOR_SUBCOMMAND_VALUE_FLAGS_RAW[kind] || []);
  });

  function normalizeSubcommandKind(rawSubcmd) {
    const lowered = String(rawSubcmd || '').toLowerCase();
    if (MONITOR_COPY_SUBCOMMAND_SET.has(lowered)) return 'copy';
    if (MONITOR_EXPLORE_SUBCOMMAND_SET.has(lowered)) return lowered;
    return null;
  }

  function unwrapSingleOuterBacktick(token) {
    const s = String(token || '');
    if (s.length >= 2 && s.startsWith('`') && s.endsWith('`') && !s.slice(1, -1).includes('`')) {
      return s.slice(1, -1);
    }
    return s;
  }

  function unwrapInlineBacktickLine(line) {
    const trimmed = String(line || '').trim();
    const wrappedTicks = /^`+([^`\r\n]+)`+$/.exec(trimmed);
    return wrappedTicks ? wrappedTicks[1].trim() : trimmed;
  }

  function isPlaceholderOrEllipsis(token) {
    const s = unwrapSingleOuterBacktick(token).trim();
    if (!s) return true;
    if (s === '...' || s === '…') {
      return true;
    }
    if ((s.startsWith('<') && s.includes('>')) || /:<[^<>\s]+>/.test(s)) {
      return true;
    }
    return false;
  }

  function isProseToken(token) {
    const s = unwrapSingleOuterBacktick(token).trim();
    // 日本語パスやオプション記号を誤除外しないようPython側(_is_prose_token)と基準を統一
    if (!s || s.startsWith('-') || MONITOR_PATH_HINT_RE.test(s) || /^[\x00-\x7f]+$/.test(s)) {
      return false;
    }
    return MONITOR_PROSE_PUNCT_RE.test(s) || MONITOR_HIRAGANA_RE.test(s);
  }

  function scanCommandTokenEntries(line) {
    const src = String(line || '');
    if (src.includes('\r') || src.includes('\n')) return [];
    const entries = [];
    let buf = '';
    let rawBuf = '';
    let tokenStarted = false;
    let quoted = false;
    let inQuote = null;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inQuote !== null) {
        rawBuf += ch;
        if (ch === inQuote) {
          inQuote = null;
        } else {
          buf += ch;
        }
        continue;
      }
      if (ch === '\'' || ch === '"') {
        inQuote = ch;
        tokenStarted = true;
        quoted = true;
        rawBuf += ch;
        continue;
      }
      if (/\s/.test(ch)) {
        if (tokenStarted) {
          entries.push({ value: buf, quoted, raw: rawBuf });
          buf = '';
          rawBuf = '';
          tokenStarted = false;
          quoted = false;
        }
        continue;
      }
      if (ch === '#' && !tokenStarted) {
        break;
      }
      buf += ch;
      rawBuf += ch;
      tokenStarted = true;
    }
    if (tokenStarted) {
      entries.push({ value: buf, quoted, raw: rawBuf });
    }
    return entries;
  }

  function scanCommandTokens(line) {
    return scanCommandTokenEntries(line).map((entry) => entry.value);
  }

  function hasUnquotedForbiddenShellMeta(commandLine) {
    const src = String(commandLine || '');
    let inQuote = null;
    let prevIsSpace = true;
    for (let i = 0; i < src.length; i += 1) {
      const ch = src[i];
      if (inQuote !== null) {
        if (ch === inQuote) inQuote = null;
        prevIsSpace = false;
        continue;
      }
      if (ch === '\'' || ch === '"') {
        inQuote = ch;
        prevIsSpace = false;
        continue;
      }
      if (ch === '#' && prevIsSpace) {
        break;
      }
      if (MONITOR_FORBIDDEN_SHELL_META_RE.test(ch)) {
        return true;
      }
      prevIsSpace = /\s/.test(ch);
    }
    return false;
  }

  function trimTrailingProseFromCommand(commandLine) {
    if (hasUnquotedForbiddenShellMeta(commandLine)) {
      return commandLine;
    }
    const entries = scanCommandTokenEntries(commandLine);
    if (entries.length < 3) return commandLine;
    const first = entries[0].value.toLowerCase();
    if (first !== 'aiskel' && first !== 'skelify') return commandLine;
    const cmdKind = normalizeSubcommandKind(entries[1].value);
    if (!cmdKind) return commandLine;
    const valueFlags = MONITOR_SUBCOMMAND_VALUE_FLAGS[cmdKind] || new Set();
    let endIdx = entries.length;
    while (endIdx > 2) {
      const cand = entries[endIdx - 1];
      if (endIdx - 2 >= 2 && valueFlags.has(entries[endIdx - 2].value)) {
        break;
      }
      if (isProseToken(cand.value) && !cand.quoted) {
        endIdx -= 1;
        continue;
      }
      break;
    }
    if (endIdx === entries.length) return commandLine;
    if (endIdx <= 2) return '';
    return entries.slice(0, endIdx).map((entry) => entry.raw).join(' ');
  }

  function hasValidCommandArguments(line, options) {
    if (!MONITOR_COMMAND_PREFIX_RE.test(line)) return false;
    const entries = scanCommandTokenEntries(line);
    if (entries.length < 2) return false;
    const first = entries[0].value.toLowerCase();
    if (first !== 'aiskel' && first !== 'skelify') return false;
    const cmdKind = normalizeSubcommandKind(entries[1].value);
    if (!cmdKind) return false;

    const allowBareOutline = !(options && options.allowBareOutline === false);
    const boolFlags = MONITOR_SUBCOMMAND_BOOL_FLAGS[cmdKind] || new Set();
    const valueFlags = MONITOR_SUBCOMMAND_VALUE_FLAGS[cmdKind] || new Set();
    const valueFlagPrefixes = [];
    valueFlags.forEach((flag) => {
      if (flag.startsWith('--')) valueFlagPrefixes.push(flag + '=');
    });
    const matchesValueFlagPrefix = (tok) => valueFlagPrefixes.some((prefix) => tok.startsWith(prefix));

    if (cmdKind === 'outline') {
      if (entries.length === 2) return allowBareOutline;
      let i = 2;
      while (i < entries.length) {
        const entry = entries[i];
        const tok = unwrapSingleOuterBacktick(entry.value);
        if (!tok) {
          i += 1;
          continue;
        }
        if (boolFlags.has(tok)) {
          i += 1;
          continue;
        }
        if (matchesValueFlagPrefix(tok)) {
          const eqVal = unwrapSingleOuterBacktick(tok.slice(tok.indexOf('=') + 1).trim());
          if (isPlaceholderOrEllipsis(eqVal)) return false;
          i += 1;
          continue;
        }
        if (valueFlags.has(tok)) {
          if (i + 1 < entries.length && isPlaceholderOrEllipsis(unwrapSingleOuterBacktick(entries[i + 1].value))) {
            return false;
          }
          i += 2;
          continue;
        }
        if (tok.startsWith('-')) {
          i += 1;
          continue;
        }
        if (isPlaceholderOrEllipsis(tok) || (isProseToken(tok) && !entry.quoted)) {
          return false;
        }
        i += 1;
      }
      return true;
    }

    if (entries.length < 3) return false;

    let queryCapturedAfterDash = false;
    let hasTarget = false;
    let i = 2;
    while (i < entries.length) {
      const entry = entries[i];
      const tok = unwrapSingleOuterBacktick(entry.value);
      if (!tok) {
        i += 1;
        continue;
      }
      // findで--直後に検索クエリを1つ取得した後は後続オプションも通常解析へ戻す
      if (tok === '--' && cmdKind === 'find' && !queryCapturedAfterDash) {
        if (i + 1 >= entries.length) return false;
        const qTok = unwrapSingleOuterBacktick(entries[i + 1].value);
        if (!qTok || isPlaceholderOrEllipsis(qTok)) return false;
        queryCapturedAfterDash = true;
        i += 2;
        continue;
      }
      if (boolFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (matchesValueFlagPrefix(tok)) {
        const eqVal = unwrapSingleOuterBacktick(tok.slice(tok.indexOf('=') + 1).trim());
        if (isPlaceholderOrEllipsis(eqVal)) return false;
        i += 1;
        continue;
      }
      if (valueFlags.has(tok)) {
        if (i + 1 < entries.length && isPlaceholderOrEllipsis(unwrapSingleOuterBacktick(entries[i + 1].value))) {
          return false;
        }
        i += 2;
        continue;
      }
      if (tok.startsWith('-')) {
        i += 1;
        continue;
      }
      if (isPlaceholderOrEllipsis(tok)) {
        i += 1;
        continue;
      }
      if (isProseToken(tok) && !(cmdKind === 'find' && entry.quoted)) {
        i += 1;
        continue;
      }
      hasTarget = true;
      i += 1;
    }
    return hasTarget || queryCapturedAfterDash;
  }

  function hasCopyTargetArgument(line) {
    return hasValidCommandArguments(line);
  }

  function extractCommandsFromBlock(blockText, options) {
    if (!blockText) return [];
    const cleanedBlock = stripTaskHandoffXmlOutsidePatches(blockText);
    const lines = cleanedBlock.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const found = [];
    let i = 0;
    while (i < lines.length) {
      if (patchIndices.has(i)) {
        i += 1;
        continue;
      }
      const lineWithoutInlineXml = lines[i].replace(MONITOR_TASK_HANDOFF_INLINE_RE, '');
      let line = unwrapInlineBacktickLine(lineWithoutInlineXml.replace(/^\s*(?:[$>]\s+)?/, ''));
      if (!line || line.startsWith('#')) {
        i += 1;
        continue;
      }
      // 末尾バックスラッシュ継続行を安全に1行へ結合して途中途切れを防止
      if (MONITOR_COMMAND_PREFIX_RE.test(line)) {
        while (line.endsWith(' \\') && (i + 1) < lines.length) {
          const nextIdx = i + 1;
          if (patchIndices.has(nextIdx)) break;
          const nextRaw = lines[nextIdx].replace(MONITOR_TASK_HANDOFF_INLINE_RE, '').trim();
          if (
            !nextRaw ||
            nextRaw.startsWith('#') ||
            MONITOR_FENCE_BOUNDARY_RE.test(nextRaw) ||
            MONITOR_COMMAND_PREFIX_RE.test(nextRaw)
          ) {
            break;
          }
          line = line.slice(0, -1).trimEnd() + ' ' + nextRaw;
          i = nextIdx;
        }
        line = trimTrailingProseFromCommand(line);
      }
      if (line && hasValidCommandArguments(line, options)) {
        found.push(line);
      }
      i += 1;
    }
    return found;
  }

  function extractLatestCommands(turns) {
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    const unique = [];
    const seen = new Set();
    const collectFrom = (sources, options) => {
      for (const src of sources) {
        for (const cmd of extractCommandsFromBlock(src, options)) {
          if (!seen.has(cmd)) {
            seen.add(cmd);
            unique.push(cmd);
          }
        }
      }
    };
    collectFrom(codeTexts);
    // 文中の説明言及(`aiskel outline`)での誤検知を防ぎつつ引数付きインラインコマンドは維持する
    collectFrom(inlineCodeTexts, { allowBareOutline: false });
    collectFrom(bodyTexts);
    return unique;
  }

  function hasApplyCommandInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const applyLineRe = /^(?:aiskel|skelify)\s+(?:a|apply)(?:\s+(?:-[A-Za-z]|--[A-Za-z0-9-]+))*\s*$/i;
    const applyInlineRe = /(?:^|\s|`)(?:aiskel|skelify)\s+(?:a|apply)(?:\s+(?:-[A-Za-z]|--[A-Za-z0-9-]+))*(?:\s|$|`|[。.,、])/i;
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const src of inlineCodeTexts) {
      const cleanedInline = String(src || '').replace(/^\s*(?:[$>]\s+)?/, '').trim();
      if (cleanedInline && applyLineRe.test(cleanedInline)) return true;
    }
    for (const src of codeTexts.concat(bodyTexts)) {
      if (!src) continue;
      const lines = src.split(/\r?\n/);
      const patchIndices = findValidPatchLineIndices(lines);
      for (let i = 0; i < lines.length; i += 1) {
        if (patchIndices.has(i)) continue;
        const cleaned = lines[i].replace(/^\s*(?:[$>]\s+)?/, '').trim();
        if (!cleaned || cleaned.startsWith('#')) continue;
        if (applyInlineRe.test(cleaned)) return true;
      }
    }
    return false;
  }
