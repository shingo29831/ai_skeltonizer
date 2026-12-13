import { bgState } from '../runtime_state.js';
import { sendMessageToTabSafe } from '../tab_utils.js';
import {
  fetchLatestIntentFromBridge,
  getLatestIntentState,
  normalizeLatestIntentSummary,
  readStoredLatestIntentState,
  resolveIntentTargetTab,
  writeStoredLatestIntentState,
} from '../latest_intent_sync.js';

export function handleIntentMessage(message, sender, sendResponse) {
  if (message.type === 'AISKEL_GET_LATEST_INTENT') {
    let settled = false;
    const reply = (payload) => {
      if (settled) return;
      settled = true;
      sendResponse(payload);
    };
    const shouldRefresh = message.refresh !== false;
    if (!shouldRefresh) {
      readStoredLatestIntentState()
        .then((stored) => {
          const current = getLatestIntentState();
          const state = current.has_latest_intent ? current : stored;
          reply({
            ok: true,
            reachable: true,
            connected: true,
            status: 200,
            has_latest_intent: state.has_latest_intent,
            latest_intent: state.latest_intent,
            data: {
              has_latest_intent: state.has_latest_intent,
              latest_intent: state.latest_intent,
            },
            error: '',
          });
        })
        .catch((err) => {
          reply({
            ok: false,
            reachable: false,
            connected: false,
            status: 0,
            has_latest_intent: false,
            latest_intent: null,
            data: { has_latest_intent: false, latest_intent: null },
            error: String(err),
          });
        });
      return true;
    }
    fetchLatestIntentFromBridge({ skipAutoOpen: true })
      .then(({ res, state }) => {
        const connected = Boolean(res && res.connected);
        const reachable = Boolean(res && res.reachable);
        reply({
          ok: connected,
          reachable,
          connected,
          status: (res && res.status) || 0,
          has_latest_intent: state.has_latest_intent,
          latest_intent: state.latest_intent,
          data: Object.assign({}, (res && res.data) || {}, {
            has_latest_intent: state.has_latest_intent,
            latest_intent: state.latest_intent,
            stored: !connected && state.has_latest_intent,
          }),
          error: connected ? '' : ((res && res.error) || 'ローカルブリッジへ接続できませんでした'),
        });
      })
      .catch(async (err) => {
        const stored = await readStoredLatestIntentState();
        reply({
          ok: false,
          reachable: false,
          connected: false,
          status: 0,
          has_latest_intent: stored.has_latest_intent,
          latest_intent: stored.latest_intent,
          data: {
            has_latest_intent: stored.has_latest_intent,
            latest_intent: stored.latest_intent,
            stored: stored.has_latest_intent,
          },
          error: String(err),
        });
      });
    return true;
  }
  if (
    message.type === 'AISKEL_SHOW_INTENT_POPUP' ||
    message.type === 'AISKEL_TOGGLE_INTENT_POPUP' ||
    message.type === 'AISKEL_HIDE_INTENT_POPUP'
  ) {
    let settled = false;
    const reply = (payload) => {
      if (settled) return;
      settled = true;
      sendResponse(payload);
    };
    const explicitTabId = message.tabId != null
      ? message.tabId
      : (typeof message.tab_id === 'string' && message.tab_id.trim()
        ? message.tab_id.trim()
        : (sender && sender.tab && sender.tab.id != null ? sender.tab.id : null));
    const rawExplicitSummary = message.intent_summary ||
      message.latest_intent ||
      message.summary ||
      (message.payload && (message.payload.intent_summary || message.payload.latest_intent || message.payload.summary)) ||
      null;
    const explicitSummary = normalizeLatestIntentSummary(rawExplicitSummary);
    const popupOpts = Object.assign(
      {},
      (message.options && typeof message.options === 'object' ? message.options : {}),
      {
        backdropDismiss: message.backdrop_dismiss !== undefined
          ? message.backdrop_dismiss !== false
          : (message.backdropDismiss !== false),
        forceOpen: true,
      }
    );

    (async () => {
      if (message.type === 'AISKEL_HIDE_INTENT_POPUP') {
        const target = await resolveIntentTargetTab(explicitTabId, explicitSummary || getLatestIntentState().latest_intent);
        if (!target.ok) {
          reply({ ok: false, closed: false, is_open: false, error: target.error });
          return;
        }
        const tabRes = await sendMessageToTabSafe(target.numericTabId, { type: 'AISKEL_HIDE_INTENT_POPUP' });
        reply({
          ok: Boolean(tabRes && tabRes.ok),
          closed: Boolean(tabRes && tabRes.closed),
          is_open: Boolean(tabRes && tabRes.is_open),
          tab_id: target.tabId,
          error: (tabRes && tabRes.error) || '',
        });
        return;
      }

      let summary = explicitSummary;
      if (summary) {
        bgState.bridgeLatestIntentState = {
          has_latest_intent: true,
          latest_intent: summary,
          updated_at: summary.updated_at || Date.now(),
        };
        bgState.bridgeLatestIntentHydrated = true;
        await writeStoredLatestIntentState(bgState.bridgeLatestIntentState);
      } else {
        if (message.refresh === true || !getLatestIntentState().has_latest_intent) {
          await fetchLatestIntentFromBridge({ skipAutoOpen: true }).catch(() => null);
        }
        const state = getLatestIntentState();
        summary = state.latest_intent;
        if (!summary) {
          const stored = await readStoredLatestIntentState();
          summary = stored.latest_intent;
        }
      }

      if (message.type === 'AISKEL_SHOW_INTENT_POPUP' && !summary) {
        reply({
          ok: false,
          shown: false,
          is_open: false,
          has_latest_intent: false,
          latest_intent: null,
          error: '表示できるAIの実行内容がまだありません',
        });
        return;
      }

      const target = await resolveIntentTargetTab(explicitTabId, summary);
      if (!target.ok) {
        reply({
          ok: false,
          shown: false,
          is_open: false,
          has_latest_intent: Boolean(summary),
          latest_intent: summary,
          error: target.error,
        });
        return;
      }

      const tabRes = await sendMessageToTabSafe(target.numericTabId, {
        type: message.type,
        intent_summary: summary,
        latest_intent: summary,
        options: popupOpts,
      });
      if (!tabRes || !tabRes.ok) {
        reply({
          ok: false,
          shown: false,
          is_open: Boolean(tabRes && tabRes.is_open),
          has_latest_intent: Boolean(summary),
          latest_intent: summary,
          tab_id: target.tabId,
          error: (tabRes && tabRes.error) || '対象タブへ表示指示を送信できませんでした',
        });
        return;
      }
      reply({
        ok: true,
        shown: Boolean(tabRes.shown !== false),
        is_open: Boolean(tabRes.is_open),
        has_latest_intent: Boolean(summary),
        latest_intent: summary,
        tab_id: target.tabId,
        data: tabRes,
        error: '',
      });
    })().catch((err) => {
      reply({
        ok: false,
        shown: false,
        is_open: false,
        error: String(err),
      });
    });
    return true;
  }
  return undefined;
}
