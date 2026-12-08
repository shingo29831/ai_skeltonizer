  function scanCommandTokens(line) {
    const tokens = [];
    let buf = '';
    let tokenStarted = false;
    let inQuote = null;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (inQuote !== null) {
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
        continue;
      }
      if (/\s/.test(ch)) {
        if (tokenStarted) {
          tokens.push(buf);
          buf = '';
          tokenStarted = false;
        }
        continue;
      }
      if (ch === '#' && !tokenStarted) {
        break;
      }
      buf += ch;
      tokenStarted = true;
    }
    if (tokenStarted) {
      tokens.push(buf);
    }
    return tokens;
  }

  function hasCopyTargetArgument(line) {
    if (!COMMAND_PREFIX_RE.test(line)) return false;
    const tokens = scanCommandTokens(line);
    if (tokens.length < 3) return false;
    let i = 2;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (!tok) {
        i += 1;
        continue;
      }
      if (ALLOWED_BOOL_FLAGS.has(tok) || tok.startsWith('--max-chars=')) {
        i += 1;
        continue;
      }
      if (tok === '--max-chars') {
        i += 2;
        continue;
      }
      if (tok.startsWith('-')) {
        i += 1;
        continue;
      }
      if (tok === '...' || tok === '…' || (tok.startsWith('<') && tok.includes('>'))) {
        i += 1;
        continue;
      }
      return true;
    }
    return false;
  }

  function extractCommandsFromBlock(blockText) {
    if (!blockText) return [];
    const cleanedBlock = stripTaskHandoffXmlOutsidePatches(blockText);
    const lines = cleanedBlock.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const found = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (patchIndices.has(i)) continue;
      let line = lines[i].replace(/^\s*(?:[$>]\s+)?/, '').trim();
      const wrappedTicks = /^`+([^`]+)`+$/.exec(line);
      if (wrappedTicks) line = wrappedTicks[1].trim();
      if (!line || line.startsWith('#')) continue;
      if (hasCopyTargetArgument(line)) {
        found.push(line);
      }
    }
    return found;
  }

  function extractLatestCommands(turns) {
    const { codeTexts, inlineCodeTexts, bodyTexts } = collectResponseTexts(turns);
    const allSources = codeTexts.concat(inlineCodeTexts, bodyTexts);
    const unique = [];
    const seen = new Set();
    for (const src of allSources) {
      for (const cmd of extractCommandsFromBlock(src)) {
        if (!seen.has(cmd)) {
          seen.add(cmd);
          unique.push(cmd);
        }
      }
    }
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
