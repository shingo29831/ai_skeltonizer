export const DEFAULT_BRIDGE_BASE_URL = 'http://127.0.0.1:18765';
export const DEFAULT_BASE_ACTION_TITLE = 'aiskel AI Studio Bridge';
export const BRIDGE_CONFIG_FILE = 'bridge_config.json';

export const ALLOW_REORGANIZE_STORAGE_KEY = 'aiskel_allow_reorganize';
export const ALLOW_REORGANIZE_DIRTY_KEY = 'aiskel_allow_reorganize_dirty';
export const APP_MODE_STORAGE_KEY = 'aiskel_app_mode';
export const APP_MODE_DIRTY_KEY = 'aiskel_app_mode_dirty';
export const DEFAULT_APP_MODE = 'coding';
export const SUPPORTED_APP_MODES = ['coding', 'slide'];
export const APP_MODE_LABELS = { coding: 'コーディング', slide: 'スライド作成' };

export const AUTO_VERSION_ENABLED_STORAGE_KEY = 'aiskel_auto_version_enabled';
export const AUTO_VERSION_PATH_STORAGE_KEY = 'aiskel_auto_version_path';
export const AUTO_VERSION_DIRTY_KEY = 'aiskel_auto_version_dirty';
export const DEFAULT_AUTO_VERSION_ENABLED = false;
export const DEFAULT_VERSION_FILE_PATH = '.aiskel/version.txt';

export const ALLOW_ALL_COMMANDS_STORAGE_KEY = 'aiskel_allow_all_commands';
export const ALLOW_ALL_COMMANDS_DIRTY_KEY = 'aiskel_allow_all_commands_dirty';

export const AISTUDIO_TAB_PATTERNS = ['https://aistudio.google.com/*', 'https://gemini.google.com/*'];

export const BRIDGE_PASTE_POLL_MS = 800;
export const BRIDGE_PASTE_IDLE_POLL_MS = 3000;

export const INTERRUPTED_TASK_STORAGE_KEY = 'aiskel_interrupted_task_state';

export const LATEST_INTENT_STORAGE_KEY = 'aiskel_latest_intent_state';
export const MAX_BG_INTENT_REASON_CHARS = 8000;
export const MAX_BG_INTENT_FILES = 200;
export const MAX_BG_INTENT_TITLE_CHARS = 200;
export const MAX_BG_INTENT_COMMIT_CHARS = 500;
export const MAX_BG_INTENT_STATUS_CHARS = 120;
