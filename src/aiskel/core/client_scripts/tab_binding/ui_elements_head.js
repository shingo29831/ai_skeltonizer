  function createBindingUiController(actions) {
    const MINIMIZED_KEY = 'aiskel_tab_ui_minimized';
    let minimized = false;
    try {
      minimized = window.sessionStorage.getItem(MINIMIZED_KEY) === '1';
    } catch (_e) {}
    let actionPending = false;
    let splitPending = false;
    let configInferPending = false;
    let reverifyPending = false;
    let organizeMenuOpen = false;
    let maxTabsPending = false;
    let modePending = false;
    let cmdPending = false;
    let cmdPendingStartedAt = 0;
    let execTimer = null;
    let currentState = null;

    const host = document.createElement('div');
    host.setAttribute('data-aiskel-ui', 'true');
    host.setAttribute('data-aiskel-binding-ui', 'true');
    host.setAttribute('data-minimized', minimized ? '1' : '0');
    const shadow = host.attachShadow({ mode: 'open' });
