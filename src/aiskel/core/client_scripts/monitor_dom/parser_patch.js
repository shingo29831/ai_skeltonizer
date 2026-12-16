  const HANDOFF_STOP_SIGNAL = __HANDOFF_STOP_SIGNAL__;
  const HANDOFF_STOP_SIGNALS = __HANDOFF_STOP_SIGNALS__;
  const HANDOFF_STOP_SIGNAL_ALT = HANDOFF_STOP_SIGNALS
    .map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|');
  const HANDOFF_STOP_SIGNAL_LINE_RE = new RegExp(
    '^[ \\t]*(?:[-*•][ \\t]+)?\\**`?(?:' + HANDOFF_STOP_SIGNAL_ALT + ')`?\\**[ \\t。.]*$'
  );
  const HANDOFF_STOP_SIGNAL_TRAILING_RE = new RegExp(
    '(?:^|\\s)\\**(?:' + HANDOFF_STOP_SIGNAL_ALT + ')\\**[ \\t。.]*$'
  );
  const HANDOFF_STOP_EXAMPLE_HINT_RE = /(?:出力してください|出力せよ|記述せよ|ではなく|例[:：])/;
  const HANDOFF_FENCE_OPEN_RE = /^[ \t]*(`{3,}|~{3,})(.*)$/;
  const PATCH_START_WITH_FLAG_RE = /^[ \t]*<{4,}(?:[ \t]+(-{0,2}(?:[rdwapb]|replace|del(?:ete)?|write|new|create|append|prepend|block)))?[ \t]*$/i;
  const PATCH_INVISIBLE_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const SINGLE_SECTION_PATCH_FLAGS = new Set([
    'd', 'del', 'delete',
    'w', 'write', 'new', 'create',
    'a', 'append',
    'p', 'prepend',
    'b', 'block',
  ]);

  function matchPatchStartLine(line) {
    if (!line) return null;
    const cleaned = String(line).replace(PATCH_INVISIBLE_CHARS_RE, '');
    const m = PATCH_START_WITH_FLAG_RE.exec(cleaned);
    if (!m) return null;
    const flag = m[1] ? m[1].replace(/^-+/, '').toLowerCase() : '';
    return {
      flag,
      allowSingleSection: SINGLE_SECTION_PATCH_FLAGS.has(flag),
    };
  }

  function findValidPatchLineIndices(lines) {
    const excluded = new Set();
    let i = 0;
    while (i < lines.length) {
      const startInfo = matchPatchStartLine(lines[i]);
      if (startInfo) {
        let hasMid = false;
        let endIdx = -1;
        for (let j = i + 1; j < lines.length; j += 1) {
          if (matchPatchStartLine(lines[j])) break;
          const cleanedLine = lines[j] ? String(lines[j]).replace(PATCH_INVISIBLE_CHARS_RE, '') : '';
          if (PATCH_MID_RE.test(cleanedLine)) {
            hasMid = true;
            continue;
          }
          if (PATCH_END_RE.test(cleanedLine)) {
            if (hasMid || startInfo.allowSingleSection) endIdx = j;
            break;
          }
        }
        if (endIdx !== -1) {
          for (let k = i; k <= endIdx; k += 1) excluded.add(k);
          i = endIdx + 1;
          continue;
        }
      }
      i += 1;
    }
    return excluded;
  }

  function stripTaskHandoffXmlOutsidePatches(text) {
    if (!text) return '';
    const raw = String(text);
    if (!/task_handoff|aiskel_handoff/i.test(raw)) return raw;
    const lines = raw.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const handoffTagRe = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi;
    if (patchIndices.size === 0) {
      return raw.replace(handoffTagRe, '');
    }
    const out = [];
    let buf = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (patchIndices.has(i)) {
        if (buf.length) {
          out.push(buf.join('\n').replace(handoffTagRe, ''));
          buf = [];
        }
        out.push(lines[i]);
      } else {
        buf.push(lines[i]);
      }
    }
    if (buf.length) {
      out.push(buf.join('\n').replace(handoffTagRe, ''));
    }
    return out.join('\n');
  }

  function extractTaskHandoffXmlOutsidePatches(text) {
    if (!text) return '';
    const raw = String(text);
    if (!/task_handoff|aiskel_handoff/i.test(raw)) return '';
    const lines = raw.split(/\r?\n/);
    const patchIndices = findValidPatchLineIndices(lines);
    const segments = [];
    if (patchIndices.size === 0) {
      segments.push(raw);
    } else {
      let buf = [];
      for (let i = 0; i < lines.length; i += 1) {
        if (patchIndices.has(i)) {
          if (buf.length) {
            segments.push(buf.join('\n'));
            buf = [];
          }
        } else {
          buf.push(lines[i]);
        }
      }
      if (buf.length) segments.push(buf.join('\n'));
    }
    const bodies = [];
    const seen = new Set();
    const handoffTagRe = /<(task_handoff|aiskel_handoff)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi;
    for (const seg of segments) {
      let m = null;
      handoffTagRe.lastIndex = 0;
      while ((m = handoffTagRe.exec(seg)) !== null) {
        const body = String(m[2] || '').trim();
        if (body && !seen.has(body)) {
          seen.add(body);
          bodies.push(body);
        }
      }
    }
    if (!bodies.length) return '';
    return '<task_handoff>\n' + bodies.join('\n\n') + '\n</task_handoff>';
  }

  function hasPatchBlockInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const commitTagPattern = '(?:^|\\n)[ \\t]*<' + 'commit>[ \\t]*(?:\\n|$)';
    const structureHintRe = new RegExp(
      '(?:^|\\n)[ \\t]*(?:ファイルパス|File(?:\\s+path)?|Path|削除|移動|名前変更|リネーム|ファイル移動|move|mv|rename)[ \\t]*[:：]|' + commitTagPattern,
      'i'
    );
    const moveOnlyLineRe = /^[ \t]*(?:移動|名前変更|リネーム|ファイル移動|move|mv|rename)[ \t]*[:：][ \t]*.+?[ \t]*(?:->|=>)[ \t]*.+?[ \t]*$/im;
    const deleteOnlyLineRe = /^[ \t]*(?:(?:削除|delete|remove)[ \t]*:[ \t]*`?[A-Za-z0-9_\/.\-:\\]+`?(?:[ \t]*[\(\[]?(?:delete|remove|削除)[\)\]]?)?|(?:ファイルパス|File|ファイル)[ \t]*:[ \t]*`?[A-Za-z0-9_\/.\-:\\]+`?(?:[ \t]*[\(\[][ \t]*(?:delete|remove|削除)[ \t]*[\)\]]|[ \t]+(?:delete|remove|削除)))[ \t]*$/im;
    const { codeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const rawSrc of codeTexts.concat(bodyTexts)) {
      const src = stripTaskHandoffXmlOutsidePatches(rawSrc);
      if (!src || !structureHintRe.test(src)) continue;
      const lines = src.split(/\r?\n/);
      if (findValidPatchLineIndices(lines).size > 0) return true;
    }
    for (const rawSrc of codeTexts) {
      const src = stripTaskHandoffXmlOutsidePatches(rawSrc);
      if (src && (moveOnlyLineRe.test(src) || deleteOnlyLineRe.test(src))) return true;
    }
    const fullText = stripTaskHandoffXmlOutsidePatches(extractFullResponseText(turns));
    if (!fullText || !structureHintRe.test(fullText)) return false;
    if (findValidPatchLineIndices(fullText.split(/\r?\n/)).size > 0) return true;
    return new RegExp(commitTagPattern, 'i').test(fullText) && (moveOnlyLineRe.test(fullText) || deleteOnlyLineRe.test(fullText));
  }

  function hasUnclosedPatchStructure(text) {
    if (!text) return false;
    const lines = text.split(/\r?\n/);
    let inPatchBlock = false;
    for (const line of lines) {
      const cleaned = line ? String(line).replace(PATCH_INVISIBLE_CHARS_RE, '') : '';
      if (matchPatchStartLine(cleaned)) {
        inPatchBlock = true;
      } else if (PATCH_END_RE.test(cleaned)) {
        inPatchBlock = false;
      }
    }
    if (inPatchBlock) return true;
    const openCommitRe = new RegExp('(?:^|\\n)[ \\t]*<' + 'commit>(?:\\s|$)', 'i');
    const closeCommitRe = new RegExp('</' + 'commit>', 'i');
    if (openCommitRe.test(text) && !closeCommitRe.test(text)) {
      return true;
    }
    return false;
  }

  function hasIncompletePatchInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    if (!hasPatchBlockInTurns(turns)) return false;
    const { codeTexts, bodyTexts } = collectResponseTexts(turns);
    for (const src of codeTexts.concat(bodyTexts)) {
      if (hasUnclosedPatchStructure(src)) return true;
    }
    return hasUnclosedPatchStructure(extractFullResponseText(turns));
  }

  function findExcludedStopSignalLineIndices(lines) {
    // パッチ内自己言及やコードブロック内例示による誤停止を防ぐため対象範囲を除外
    const excluded = findValidPatchLineIndices(lines);
    let fenceChar = '';
    let fenceLen = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (fenceChar) {
        excluded.add(i);
        const trimmed = line.trim();
        if (trimmed.length >= fenceLen) {
          let allSame = true;
          for (let k = 0; k < trimmed.length; k += 1) {
            if (trimmed[k] !== fenceChar) {
              allSame = false;
              break;
            }
          }
          if (allSame) {
            fenceChar = '';
            fenceLen = 0;
          }
        }
        continue;
      }
      const m = HANDOFF_FENCE_OPEN_RE.exec(line);
      if (m) {
        const marker = m[1];
        const info = m[2] || '';
        if (marker[0] === '~' || !info.includes('`')) {
          fenceChar = marker[0];
          fenceLen = marker.length;
          excluded.add(i);
        }
      }
    }
    return excluded;
  }

  function hasHandoffStopSignalInText(text) {
    if (!text) return false;
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    if (!HANDOFF_STOP_SIGNALS.some((sig) => raw.includes(sig))) return false;
    const lines = raw.split(/\r?\n/);
    const excludedIndices = findExcludedStopSignalLineIndices(lines);
    let lastNonEmptyLine = '';
    for (let i = 0; i < lines.length; i += 1) {
      if (excludedIndices.has(i)) continue;
      if (HANDOFF_STOP_SIGNAL_LINE_RE.test(lines[i])) return true;
      if (lines[i].trim()) lastNonEmptyLine = lines[i];
    }
    if (
      lastNonEmptyLine &&
      HANDOFF_STOP_SIGNAL_TRAILING_RE.test(lastNonEmptyLine) &&
      !HANDOFF_STOP_EXAMPLE_HINT_RE.test(lastNonEmptyLine)
    ) {
      return true;
    }
    return false;
  }

  function hasHandoffStopSignalInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const { bodyTexts } = collectResponseTexts(turns);
    for (const src of bodyTexts) {
      if (hasHandoffStopSignalInText(src)) return true;
    }
    return hasHandoffStopSignalInText(extractFullResponseText(turns));
  }

  function hasCodeBlockInTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) return false;
    const { codeTexts } = collectResponseTexts(turns);
    if (codeTexts.length > 0) return true;
    const fullText = extractFullResponseText(turns);
    return /^[ \t]*(?:`{3,}|~{3,})/m.test(fullText);
  }
