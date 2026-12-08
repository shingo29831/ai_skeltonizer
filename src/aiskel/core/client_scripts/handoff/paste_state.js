  const HANDOFF_PASTE_TIMEOUT_MS = 25000;
  const HANDOFF_PASTE_POLL_MS = 250;
  const HANDOFF_HYDRATION_SETTLE_MS = 400;
  const HANDOFF_AUTH_READY_SETTLE_MS = 600;
  const HANDOFF_VERIFY_DELAY_MS = 350;
  const HANDOFF_QUILL_SYNC_DELAY_MS = 220;
  const HANDOFF_MAX_PASTE_RETRIES = 2;
  const SUMMARY_PROMPT_PASTE_TIMEOUT_MS = 10000;
  let activePasteTask = null;
  let pasteTaskSeq = 0;
  let handoffSessionActive = false;

  function hasActiveHandoffUrlMarker() {
    if (typeof readExtensionHandoffIdFromHash === 'function' && readExtensionHandoffIdFromHash()) {
      return true;
    }
    if (typeof readPendingUserscriptHandoffId === 'function' && readPendingUserscriptHandoffId()) {
      return true;
    }
    return false;
  }

  function isHandoffPendingOrActive() {
    if (handoffSessionActive || hasActiveHandoffUrlMarker()) return true;
    return Boolean(activePasteTask && activePasteTask.priority === 'handoff');
  }
