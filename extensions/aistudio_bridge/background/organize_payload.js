import { attachSenderSiteMetadata, formatTabId, getSenderTabId } from './tab_utils.js';

const ORGANIZE_OPTION_TOKEN_MAP = {
  split: 'allow_split',
  allow_split: 'allow_split',
  allowsplit: 'allow_split',
  code_split: 'allow_split',
  codesplit: 'allow_split',
  split_code: 'allow_split',
  splitcode: 'allow_split',
  rename: 'allow_rename',
  allow_rename: 'allow_rename',
  allowrename: 'allow_rename',
  file_rename: 'allow_rename',
  filerename: 'allow_rename',
  rename_file: 'allow_rename',
  renamefile: 'allow_rename',
  rename_files: 'allow_rename',
  move: 'allow_move',
  allow_move: 'allow_move',
  allowmove: 'allow_move',
  hierarchy: 'allow_move',
  hierarchy_move: 'allow_move',
  hierarchymove: 'allow_move',
  change_hierarchy: 'allow_move',
  changehierarchy: 'allow_move',
  move_files: 'allow_move',
  file_move: 'allow_move',
  filemove: 'allow_move',
};

const ORGANIZE_FORWARD_MESSAGE_TYPES = new Set([
  'AISKEL_GET_PROMPT',
  'AISKEL_GET_SUMMARY_PROMPT',
  'AISKEL_GET_MODE_PROMPT',
  'AISKEL_GET_AUTO_ORGANIZE_PROMPT',
  'AISKEL_START_AUTO_ORGANIZE',
  'AISKEL_INSERT_AUTO_ORGANIZE_PROMPT',
  'AISKEL_GET_ORGANIZE_TARGETS',
  'AISKEL_GET_ORGANIZE_FILES',
  'AISKEL_GET_ORGANIZE_PROMPT',
  'AISKEL_GET_ORGANIZE_FILE_PROMPT',
  'AISKEL_ORGANIZE_HANDOFF',
  'AISKEL_ORGANIZE_FILE_HANDOFF',
  'AISKEL_GET_SPLIT_PROMPT',
  'AISKEL_SPLIT_HANDOFF',
  'AISKEL_INSERT_SUMMARY_PROMPT',
  'AISKEL_SET_REORGANIZE_OPTION',
]);

export function normalizeOrganizeOptionsObject(rawOpts, config) {
  const allowArray = !config || config.allowArray !== false;
  const allowEmptyArray = Boolean(config && config.allowEmptyArray);
  const allowShortKeys = Boolean(config && config.allowShortKeys);
  const strictBoolShortKeys = Boolean(config && config.strictBoolShortKeys);
  if (Array.isArray(rawOpts)) {
    if (!allowArray) return null;
    if (rawOpts.length === 0 && !allowEmptyArray) return null;
    const out = { allow_split: false, allow_rename: false, allow_move: false };
    let matched = rawOpts.length === 0;
    for (const item of rawOpts) {
      if (typeof item !== 'string') continue;
      const token = item.trim().toLowerCase().replace(/[\s-]+/g, '_');
      const mapped = ORGANIZE_OPTION_TOKEN_MAP[token];
      if (mapped) {
        out[mapped] = true;
        matched = true;
      }
    }
    return matched ? out : null;
  }
  if (!rawOpts || typeof rawOpts !== 'object') return null;
  const out = {};
  const keyGroups = [
    ['allow_split', ['allow_split', 'allowSplit'], allowShortKeys ? ['split', 'code_split', 'codeSplit'] : []],
    ['allow_rename', ['allow_rename', 'allowRename'], allowShortKeys ? ['rename', 'file_rename', 'fileRename', 'rename_file', 'renameFile'] : []],
    ['allow_move', ['allow_move', 'allowMove'], allowShortKeys ? ['move', 'hierarchy_move', 'hierarchyMove', 'change_hierarchy', 'changeHierarchy', 'hierarchy'] : []],
  ];
  for (const [targetKey, canonicalKeys, shortKeys] of keyGroups) {
    let resolvedVal;
    let found = false;
    for (const cand of canonicalKeys) {
      if (rawOpts[cand] !== undefined) {
        resolvedVal = rawOpts[cand];
        found = true;
        break;
      }
    }
    if (!found) {
      for (const cand of shortKeys) {
        if (rawOpts[cand] !== undefined && (!strictBoolShortKeys || typeof rawOpts[cand] === 'boolean')) {
          resolvedVal = rawOpts[cand];
          found = true;
          break;
        }
      }
    }
    if (found) {
      out[targetKey] = resolvedVal;
    }
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function applyOrganizeOptionsFromSource(target, source, config) {
  if (!target || typeof target !== 'object' || !source || typeof source !== 'object') return target;
  const isOrganizeContext = Boolean(config && config.isOrganizeContext);
  const rawOpts = source.organize_options !== undefined ? source.organize_options : source.organizeOptions;

  // 配列オプションのfalse補完で明示フラットキーが上書きされるのを防ぐためフラットキーを先に解決
  const keyPairs = [
    ['allow_split', 'allowSplit'],
    ['allow_rename', 'allowRename'],
    ['allow_move', 'allowMove'],
    ['allow_reorganize', 'allowReorganize'],
  ];
  for (const [snake, camel] of keyPairs) {
    if (target[snake] === undefined) {
      if (source[snake] !== undefined) {
        target[snake] = source[snake];
      } else if (source[camel] !== undefined) {
        target[snake] = source[camel];
      }
    }
  }
  if (isOrganizeContext) {
    for (const [flatKey, shortKey] of [['allow_split', 'split'], ['allow_rename', 'rename'], ['allow_move', 'move']]) {
      if (target[flatKey] === undefined && typeof source[shortKey] === 'boolean') {
        target[flatKey] = source[shortKey];
      }
    }
  }
  for (const nestedSrc of [rawOpts, source.options]) {
    if (nestedSrc && typeof nestedSrc === 'object' && !Array.isArray(nestedSrc) && target.allow_reorganize === undefined) {
      if (typeof nestedSrc.allow_reorganize === 'boolean') {
        target.allow_reorganize = nestedSrc.allow_reorganize;
      } else if (typeof nestedSrc.allowReorganize === 'boolean') {
        target.allow_reorganize = nestedSrc.allowReorganize;
      }
    }
  }

  const normalizedFromOrganize = rawOpts !== undefined && rawOpts !== null
    ? normalizeOrganizeOptionsObject(rawOpts, { allowArray: true, allowEmptyArray: true, allowShortKeys: true })
    : null;
  const normalizedFromOptions = (isOrganizeContext && source.options !== undefined && source.options !== null)
    ? normalizeOrganizeOptionsObject(source.options, {
        allowArray: true,
        allowEmptyArray: true,
        allowShortKeys: true,
        strictBoolShortKeys: true,
      })
    : null;
  const normalizedOpts = normalizedFromOrganize || normalizedFromOptions;
  if (normalizedOpts) {
    if (!target.organize_options || typeof target.organize_options !== 'object' || Array.isArray(target.organize_options)) {
      target.organize_options = {};
    }
    for (const k of ['allow_split', 'allow_rename', 'allow_move']) {
      if (normalizedOpts[k] !== undefined) {
        const effectiveVal = target[k] !== undefined ? target[k] : normalizedOpts[k];
        if (target.organize_options[k] === undefined) {
          target.organize_options[k] = effectiveVal;
        }
        if (target[k] === undefined) {
          target[k] = effectiveVal;
        }
      }
    }
  } else if (rawOpts !== undefined && rawOpts !== null && target.organize_options === undefined) {
    target.organize_options = rawOpts;
  }

  if (target.organize_options && typeof target.organize_options === 'object' && !Array.isArray(target.organize_options)) {
    for (const k of ['allow_split', 'allow_rename', 'allow_move']) {
      if (target.organize_options[k] === undefined && target[k] !== undefined) {
        target.organize_options[k] = target[k];
      }
    }
  } else if (
    typeof target.allow_split === 'boolean'
    && typeof target.allow_rename === 'boolean'
    && typeof target.allow_move === 'boolean'
  ) {
    target.organize_options = {
      allow_split: target.allow_split,
      allow_rename: target.allow_rename,
      allow_move: target.allow_move,
    };
  }
  return target;
}

export function extractOrganizeQueryOptions(message) {
  const merged = {};
  if (message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)) {
    applyOrganizeOptionsFromSource(merged, message.payload, { isOrganizeContext: true });
  }
  if (message && typeof message === 'object') {
    applyOrganizeOptionsFromSource(merged, message, { isOrganizeContext: true });
  }
  const opts = merged.organize_options && typeof merged.organize_options === 'object' && !Array.isArray(merged.organize_options)
    ? merged.organize_options
    : null;
  const resolved = {};
  for (const key of ['allow_reorganize', 'allow_split', 'allow_rename', 'allow_move']) {
    if (typeof merged[key] === 'boolean') {
      resolved[key] = merged[key];
    } else if (opts && typeof opts[key] === 'boolean') {
      resolved[key] = opts[key];
    }
  }
  return resolved;
}

export function buildForwardPayload(message, sender) {
  const isOrganizeContext = Boolean(message && ORGANIZE_FORWARD_MESSAGE_TYPES.has(message.type));
  const rawPayload = message && message.payload && typeof message.payload === 'object' && !Array.isArray(message.payload)
    ? message.payload
    : {};
  const payload = Object.assign({}, rawPayload);
  // rawPayloadの未正規化organize_optionsがapplyOrganizeOptionsFromSourceを素通りするのを防ぐ
  delete payload.organize_options;
  delete payload.organizeOptions;
  applyOrganizeOptionsFromSource(payload, rawPayload, { isOrganizeContext });
  for (const camel of ['organizeOptions', 'allowSplit', 'allowRename', 'allowMove', 'allowReorganize']) {
    delete payload[camel];
  }
  if (message && typeof message === 'object') {
    for (const [snake, camel] of [
      ['selected_files', 'selectedFiles'],
      ['target_file', 'targetFile'],
      ['file_index', 'fileIndex'],
    ]) {
      if (payload[snake] === undefined && payload[camel] !== undefined) {
        payload[snake] = payload[camel];
      }
      if (payload[snake] === undefined) {
        if (message[snake] !== undefined) {
          payload[snake] = message[snake];
        } else if (message[camel] !== undefined) {
          payload[snake] = message[camel];
        }
      }
      delete payload[camel];
    }
    for (const key of ['target_files', 'selected_dirs', 'target_dirs', 'pattern', 'two_stage']) {
      if (payload[key] === undefined && message[key] !== undefined) {
        payload[key] = message[key];
      }
    }
    if (isOrganizeContext && payload.options === undefined && message.options !== undefined) {
      payload.options = message.options;
    }
    applyOrganizeOptionsFromSource(payload, message, { isOrganizeContext });
  }
  const senderTabId = getSenderTabId(sender);
  if (senderTabId) {
    payload.tab_id = senderTabId;
  } else if (message && message.tabId != null) {
    payload.tab_id = formatTabId(message.tabId);
  } else if (!payload.tab_id && message && typeof message.tab_id === 'string' && message.tab_id.trim()) {
    payload.tab_id = message.tab_id.trim();
  }
  return attachSenderSiteMetadata(payload, message, sender);
}
