  const PATCH_COMMIT_TAG_RE = new RegExp(
    '<' + 'commit(?:\\s[^>]*)?>([\\s\\S]*?)</' + 'commit>',
    'gi'
  );
  const PATCH_COMMIT_OPEN_LINE_RE = new RegExp('^[ \\t]*<' + 'commit(?:\\s[^>]*)?>', 'i');
  const PATCH_COMMIT_CLOSE_RE = new RegExp('</' + 'commit>', 'i');
  const UNCLOSED_HANDOFF_OPEN_LINE_RE = /^[ \t]*<(?:task_handoff|aiskel_handoff)(?:\s[^>]*)?>/i;
  const UNCLOSED_HANDOFF_CLOSE_RE = /<\/(?:task_handoff|aiskel_handoff)>/i;
  const INVISIBLE_DELIMITER_CHARS_RE = /[\ufeff\u200b\u200c\u200d]/g;
  const PATCH_MOVE_DIRECTIVE_RE = /^[ \t]*(?:移動|名前変更|リネーム|ファイル移動|move|mv|rename|ファイルパス|ファイル|File(?:[ \t]+path)?|Path)[ \t]*[:：][ \t]*(.+?)[ \t]*(?:->|=>)[ \t]*(.+?)[ \t]*$/i;
  const PATCH_DELETE_DIRECTIVE_RE = /^[ \t]*(?:削除|delete|remove)[ \t]*[:：][ \t]*(.+?)[ \t]*$/i;
  const PATCH_FILE_DIRECTIVE_RE = /^[ \t]*(?:ファイルパス|ファイル|File(?:[ \t]+path)?|Path)[ \t]*[:：][ \t]*(.+?)[ \t]*$/i;
  const PATCH_DELETE_SUFFIX_RE = /(?:[ \t]*[\(\[（【][ \t]*(?:delete|remove|削除)[ \t]*[\)\]）】]|[ \t]+(?:delete|remove|削除))[ \t]*$/i;
  const PATCH_CREATE_SUFFIX_RE = /[ \t]*[\(\[（【][ \t]*(?:新規作成|新規|作成|new|create|created)[ \t]*[\)\]）】][ \t]*$/i;
  const PATCH_TARGET_NODE_PAREN_SUFFIX_RE = /[ \t]*\([A-Za-z_][A-Za-z0-9_.]*\)[ \t]*$/;
  const PATCH_TARGET_NODE_COLON_SUFFIX_RE = /(\.[A-Za-z0-9_+-]{1,16}):[A-Za-z_][A-Za-z0-9_.]*$/;
  const KNOWN_EXTENSIONLESS_FILENAMES = new Set([
    'makefile', 'dockerfile', 'jenkinsfile', 'procfile', 'rakefile', 'gemfile',
    'vagrantfile', 'justfile', 'brewfile', 'podfile', 'cartfile', 'fastfile',
    'license', 'licence', 'readme', 'changelog', 'authors', 'notice', 'copying',
    'codeowners', 'cname', 'build', 'workspace', 'todo', 'cmakelists',
  ]);
  const DISALLOWED_TARGET_LITERALS = new Set([
    'true', 'false', 'null', 'none', 'nil', 'undefined', 'yes', 'no', 'n/a', 'na',
    'なし', '不要', '未定', '完了',
  ]);

  function cleanPatchLineForScan(line) {
    return line ? String(line).replace(INVISIBLE_DELIMITER_CHARS_RE, '') : '';
  }

  function findNormalizedValidPatchLineIndices(lines) {
    const cleaned = lines.map(cleanPatchLineForScan);
    return findValidPatchLineIndices(cleaned);
  }

  function findFencedBlockRanges(lines, skipIndices) {
    const ranges = [];
    let fenceChar = '';
    let fenceLen = 0;
    let startIdx = -1;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (fenceChar) {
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
            ranges.push({ start: startIdx, end: i, closed: true });
            fenceChar = '';
            fenceLen = 0;
            startIdx = -1;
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
          startIdx = i;
        }
      }
    }
    if (fenceChar && startIdx !== -1) {
      ranges.push({ start: startIdx, end: lines.length - 1, closed: false });
    }
    return ranges;
  }

  function findPatchBodyLineIndices(lines, fencedRanges, precomputedValid) {
    // 未閉じパッチは包含フェンス終端と<commit>前で打ち切り、後続本文の巻き込み消失を防ぐ
    const excluded = precomputedValid ? new Set(precomputedValid) : findNormalizedValidPatchLineIndices(lines);
    const getEnclosingFenceEnd = (lineIdx) => {
      if (!Array.isArray(fencedRanges) || !fencedRanges.length) return lines.length;
      for (const r of fencedRanges) {
        if (lineIdx > r.start && lineIdx < (r.closed ? r.end : lines.length)) {
          return r.closed ? r.end : lines.length;
        }
      }
      return lines.length;
    };
    let inUnclosed = false;
    let unclosedLimit = lines.length;
    for (let i = 0; i < lines.length; i += 1) {
      if (excluded.has(i)) {
        inUnclosed = false;
        continue;
      }
      const cleaned = cleanPatchLineForScan(lines[i]);
      if (inUnclosed) {
        if (i >= unclosedLimit || PATCH_COMMIT_OPEN_LINE_RE.test(cleaned)) {
          inUnclosed = false;
          continue;
        }
        excluded.add(i);
        if (PATCH_END_RE.test(cleaned)) {
          inUnclosed = false;
        }
        continue;
      }
      if (PATCH_START_RE.test(cleaned)) {
        inUnclosed = true;
        unclosedLimit = getEnclosingFenceEnd(i);
        excluded.add(i);
      }
    }
    return excluded;
  }

  function findCommitBlockLineIndices(lines, skipIndices) {
    const indices = new Set();
    let inCommit = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (inCommit) {
        indices.add(i);
        if (PATCH_COMMIT_CLOSE_RE.test(line)) {
          inCommit = false;
        }
        continue;
      }
      if (PATCH_COMMIT_OPEN_LINE_RE.test(line)) {
        indices.add(i);
        if (!PATCH_COMMIT_CLOSE_RE.test(line)) {
          inCommit = true;
        }
      }
    }
    return indices;
  }

  function findUnclosedHandoffLineIndices(lines, skipIndices) {
    const indices = new Set();
    let inHandoff = false;
    for (let i = 0; i < lines.length; i += 1) {
      if (skipIndices && skipIndices.has(i)) continue;
      const line = cleanPatchLineForScan(lines[i]);
      if (inHandoff) {
        indices.add(i);
        if (UNCLOSED_HANDOFF_CLOSE_RE.test(line)) {
          inHandoff = false;
        }
        continue;
      }
      if (UNCLOSED_HANDOFF_OPEN_LINE_RE.test(line)) {
        indices.add(i);
        if (!UNCLOSED_HANDOFF_CLOSE_RE.test(line)) {
          inHandoff = true;
        }
      }
    }
    return indices;
  }

  function isOffsetInsideInlineBackticks(str, offset) {
    const lineStart = offset > 0 ? (str.lastIndexOf('\n', offset - 1) + 1) : 0;
    let openLen = 0;
    let i = lineStart;
    while (i < offset) {
      if (str[i] === '`') {
        let run = 1;
        while (i + run < offset && str[i + run] === '`') run += 1;
        if (openLen === 0) {
          openLen = run;
        } else if (run === openLen) {
          openLen = 0;
        }
        i += run;
        continue;
      }
      i += 1;
    }
    return openLen > 0;
  }

  function cleanExtractedTargetPath(rawPath, options) {
    if (!rawPath) return '';
    const allowTrailingSlash = Boolean(options && options.allowTrailingSlash);
    const trimmedRaw = cleanPatchLineForScan(rawPath).trim();
    const wasQuoted =
      (trimmedRaw.startsWith('`') && trimmedRaw.endsWith('`')) ||
      (trimmedRaw.startsWith('"') && trimmedRaw.endsWith('"')) ||
      (trimmedRaw.startsWith("'") && trimmedRaw.endsWith("'"));
    let p = trimmedRaw
      .replace(/^`+/, '').replace(/`+$/, '').trim()
      .replace(/^["']/, '').replace(/["']$/, '').trim();
    if (!p || p.length > 300) return '';
    if (/[\r\n<>|*?。、！？「」『』（）【】；]/.test(p)) return '';
    if (p.includes('://')) return '';
    if (DISALLOWED_TARGET_LITERALS.has(p.toLowerCase())) return '';
    // 自然文やYAML/JSリテラルをファイルパスとして誤抽出しないようパス構造を検証する
    if (!wasQuoted && /\s/.test(p)) {
      if (/[\u3040-\u30ff\u4e00-\u9fff]/.test(p) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(p) && !(allowTrailingSlash && /[\/\\]$/.test(p))) {
        return '';
      }
      if (!/[\/\\]/.test(p) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(p)) {
        return '';
      }
    }
    const normalized = p.replace(/\\/g, '/');
    const hasSlash = normalized.includes('/');
    const endsWithSlash = normalized.endsWith('/');
    if (endsWithSlash && !allowTrailingSlash) return '';
    const checkTarget = endsWithSlash ? normalized.replace(/\/+$/, '') : normalized;
    if (!checkTarget) return '';
    const baseName = checkTarget.split('/').pop() || '';
    if (!baseName) return '';
    if (!hasSlash) {
      const isDotfile = /^\.[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(baseName);
      const hasExt = /\.[A-Za-z0-9_+-]{1,16}$/.test(baseName) && baseName.indexOf('.') > 0;
      const isKnown = KNOWN_EXTENSIONLESS_FILENAMES.has(baseName.toLowerCase());
      if (!isDotfile && !hasExt && !isKnown) return '';
    } else if (!endsWithSlash && !wasQuoted && /\s/.test(baseName) && !/\.[A-Za-z0-9_+-]{1,16}$/.test(baseName)) {
      return '';
    }
    return p;
  }

  function stripTargetNodeSuffix(rawPath) {
    if (!rawPath) return '';
    return String(rawPath)
      .replace(PATCH_TARGET_NODE_PAREN_SUFFIX_RE, '')
      .replace(PATCH_TARGET_NODE_COLON_SUFFIX_RE, '$1');
  }

  function parsePatchFileDirectiveLine(line) {
    if (!line) return null;
    const cleanedLine = cleanPatchLineForScan(line);
    const moveMatch = PATCH_MOVE_DIRECTIVE_RE.exec(cleanedLine);
    if (moveMatch) {
      const fromPath = cleanExtractedTargetPath(moveMatch[1]);
      const toPath = cleanExtractedTargetPath(moveMatch[2], { allowTrailingSlash: true });
      if (fromPath && toPath) {
        return { label: fromPath + ' -> ' + toPath, isMoveOrDelete: true };
      }
      return null;
    }
    const delMatch = PATCH_DELETE_DIRECTIVE_RE.exec(cleanedLine);
    if (delMatch) {
      const raw = stripTargetNodeSuffix(String(delMatch[1] || '').replace(PATCH_DELETE_SUFFIX_RE, ''));
      const delPath = cleanExtractedTargetPath(raw);
      if (delPath) {
        return { label: delPath + ' (削除)', isMoveOrDelete: true };
      }
      return null;
    }
    const fileMatch = PATCH_FILE_DIRECTIVE_RE.exec(cleanedLine);
    if (fileMatch) {
      const rawVal = String(fileMatch[1] || '');
      const isDelete = PATCH_DELETE_SUFFIX_RE.test(rawVal);
      const stripped = stripTargetNodeSuffix(
        rawVal
          .replace(PATCH_DELETE_SUFFIX_RE, '')
          .replace(PATCH_CREATE_SUFFIX_RE, '')
      );
      const filePath = cleanExtractedTargetPath(stripped);
      if (!filePath) return null;
      return {
        label: isDelete ? (filePath + ' (削除)') : filePath,
        isMoveOrDelete: isDelete,
      };
    }
    return null;
  }

  function extractPatchCommitMessage(text) {
    if (!text) return '';
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const commitHintRe = new RegExp('<' + 'commit(?:\\s|>)', 'i');
    if (!commitHintRe.test(raw)) return '';
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchIndices = findPatchBodyLineIndices(lines, ranges, validPatchLines);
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
    let lastMsg = '';
    for (const seg of segments) {
      let m = null;
      PATCH_COMMIT_TAG_RE.lastIndex = 0;
      while ((m = PATCH_COMMIT_TAG_RE.exec(seg)) !== null) {
        if (isOffsetInsideInlineBackticks(seg, m.index)) continue;
        const body = String(m[1] || '').trim();
        if (body) lastMsg = body;
      }
    }
    return lastMsg;
  }

  function extractPatchTargetFiles(text) {
    if (!text) return [];
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchBodyLines = findPatchBodyLineIndices(lines, ranges, validPatchLines);
    const commitLines = findCommitBlockLineIndices(lines, patchBodyLines);
    const outFiles = [];
    const seen = new Set();

    const scanLineIndices = (indices) => {
      let hasPatchBody = false;
      let hasCommit = false;
      let hasMoveOrDelete = false;
      const found = [];
      for (const idx of indices) {
        if (patchBodyLines.has(idx)) {
          hasPatchBody = true;
          continue;
        }
        if (commitLines.has(idx)) {
          hasCommit = true;
          continue;
        }
        const directive = parsePatchFileDirectiveLine(lines[idx]);
        if (directive) {
          if (directive.isMoveOrDelete) hasMoveOrDelete = true;
          found.push(directive.label);
        }
      }
      if (hasPatchBody || hasCommit || hasMoveOrDelete) {
        for (const label of found) {
          if (!seen.has(label)) {
            seen.add(label);
            outFiles.push(label);
          }
        }
      }
    };

    if (ranges.length > 0) {
      const fencedSet = new Set();
      for (const r of ranges) {
        for (let i = r.start; i <= r.end; i += 1) fencedSet.add(i);
        const innerStart = r.start + 1;
        const innerEnd = r.closed ? (r.end - 1) : r.end;
        const innerIndices = [];
        for (let i = innerStart; i <= innerEnd; i += 1) innerIndices.push(i);
        scanLineIndices(innerIndices);
      }
      const outsideIndices = [];
      let hasOutsideEvidence = false;
      for (let i = 0; i < lines.length; i += 1) {
        if (fencedSet.has(i)) continue;
        outsideIndices.push(i);
        if (patchBodyLines.has(i) || commitLines.has(i)) hasOutsideEvidence = true;
      }
      if (hasOutsideEvidence) {
        scanLineIndices(outsideIndices);
      }
    } else {
      const allIndices = [];
      for (let i = 0; i < lines.length; i += 1) allIndices.push(i);
      scanLineIndices(allIndices);
    }
    return outFiles;
  }

  function extractReasonTextFromResponse(text) {
    if (!text) return '';
    const raw = stripTaskHandoffXmlOutsidePatches(String(text));
    const lines = raw.split(/\r?\n/);
    const validPatchLines = findNormalizedValidPatchLineIndices(lines);
    const ranges = findFencedBlockRanges(lines, validPatchLines);
    const patchBodyLines = findPatchBodyLineIndices(lines, ranges, validPatchLines);
    const commitLines = findCommitBlockLineIndices(lines, patchBodyLines);
    const fencedLines = new Set();
    for (const r of ranges) {
      for (let i = r.start; i <= r.end; i += 1) fencedLines.add(i);
    }
    const skipForUnclosedHandoff = new Set([...patchBodyLines, ...fencedLines]);
    const unclosedHandoffLines = findUnclosedHandoffLineIndices(lines, skipForUnclosedHandoff);
    const kept = [];
    for (let i = 0; i < lines.length; i += 1) {
      if (patchBodyLines.has(i) || commitLines.has(i) || fencedLines.has(i) || unclosedHandoffLines.has(i)) {
        continue;
      }
      const line = lines[i];
      if (HANDOFF_STOP_SIGNAL_LINE_RE.test(cleanPatchLineForScan(line))) continue;
      if (parsePatchFileDirectiveLine(line)) continue;
      kept.push(line);
    }
    const joined = kept.join('\n');
    const withoutInlineCommit = joined.replace(PATCH_COMMIT_TAG_RE, (match, _body, offset) => (
      isOffsetInsideInlineBackticks(joined, offset) ? match : ''
    ));
    return withoutInlineCommit
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractAiActionSummaryFromText(text) {
    if (!text) {
      return { reasonText: '', targetFiles: [], commitMessage: '' };
    }
    const raw = String(text);
    return {
      reasonText: extractReasonTextFromResponse(raw),
      targetFiles: extractPatchTargetFiles(raw),
      commitMessage: extractPatchCommitMessage(raw),
    };
  }

  function extractAiActionSummaryFromTurns(turns) {
    if (!Array.isArray(turns) || !turns.length) {
      return { reasonText: '', targetFiles: [], commitMessage: '' };
    }
    const hasNonCodeExtractor = typeof extractNonCodeResponseText === 'function';
    const nonCodeText = hasNonCodeExtractor ? extractNonCodeResponseText(turns) : '';
    let reasonText = extractReasonTextFromResponse(nonCodeText);
    const { codeTexts } = collectResponseTexts(turns);
    const targetFiles = [];
    const seenFiles = new Set();
    let commitMessage = '';
    for (const src of codeTexts) {
      const files = extractPatchTargetFiles(src);
      for (const fileLabel of files) {
        if (!seenFiles.has(fileLabel)) {
          seenFiles.add(fileLabel);
          targetFiles.push(fileLabel);
        }
      }
      const msg = extractPatchCommitMessage(src);
      if (msg) commitMessage = msg;
    }
    // DOMコード除外済みで空の応答をfullTextへフォールバックすると裸<pre>のコードが漏洩するため抑止する
    const needReasonFallback = !hasNonCodeExtractor && !reasonText;
    if (needReasonFallback || !targetFiles.length || !commitMessage) {
      const fullText = extractFullResponseText(turns);
      if (needReasonFallback) {
        reasonText = extractReasonTextFromResponse(fullText);
      }
      if (!targetFiles.length) {
        for (const fileLabel of extractPatchTargetFiles(fullText)) {
          if (!seenFiles.has(fileLabel)) {
            seenFiles.add(fileLabel);
            targetFiles.push(fileLabel);
          }
        }
      }
      if (!commitMessage) {
        commitMessage = extractPatchCommitMessage(fullText);
      }
    }
    return { reasonText, targetFiles, commitMessage };
  }
