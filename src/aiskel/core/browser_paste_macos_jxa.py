"""Module: @role: macOSブラウザ自動貼り付けおよびCmd+Enter送信を実行するJXAスクリプト群を組み立てる。"""
from .browser_paste_macos_prompt import build_macos_jxa_prompt_helpers
from .browser_paste_macos_window import build_macos_jxa_window_helpers

_MACOS_FOCUS_AND_PASTE_TEMPLATE = r"""
function run(argv) {
    var payload = JSON.parse(argv[0]);
    var bundleId = payload.bundleId;
    var labels = payload.labels;
    var titleKeywords = payload.titleKeywords;
    var loginRegex = payload.loginRegex || "";
    var loadingRegex = payload.loadingRegex || "";
    var browserSuffixRegex = payload.browserSuffixRegex || "";
    var standaloneProfileRegex = payload.standaloneProfileRegex || "";
    var trailingCustomProfileSuffixRegex = payload.trailingCustomProfileSuffixRegex || "";
    var customProfileSuffixRegex = payload.customProfileSuffixRegex || "";
    var serviceTitleKeywordsRegex = payload.serviceTitleKeywordsRegex || "";
    var allowNonEmpty = payload.allowNonEmpty;
    var quickProbe = !!payload.quickProbe;
    var verifyStability = !!payload.verifyStability;
    var allowFrontmostFallback = !!payload.allowFrontmostFallback;
    var knownBrowserBundleIds = payload.knownBrowserBundleIds || [];
    var frontmostWaitMs = quickProbe ? 700 : 1000;
    var webAreaWaitMs = quickProbe ? 400 : 1200;
    var findPromptTimeoutMs = quickProbe ? 1200 : 2500;
    var suffixRe = browserSuffixRegex ? new RegExp(browserSuffixRegex, "i") : null;
    var standaloneProfileRe = standaloneProfileRegex ? new RegExp(standaloneProfileRegex, "i") : null;
    var trailingCustomProfileSuffixRe = trailingCustomProfileSuffixRegex ? new RegExp(trailingCustomProfileSuffixRegex, "i") : null;
    var customProfileSuffixRe = customProfileSuffixRegex ? new RegExp(customProfileSuffixRegex) : null;
    var serviceKeywordsRe = serviceTitleKeywordsRegex ? new RegExp(serviceTitleKeywordsRegex, "i") : null;
    var loadingRe = loadingRegex ? new RegExp(loadingRegex, "i") : null;
    var loginRe = loginRegex ? new RegExp(loginRegex, "i") : null;
    var NON_INPUT_ROLES = {
        "AXButton": true, "AXLink": true, "AXMenuItem": true,
        "AXCheckBox": true, "AXRadioButton": true, "AXPopUpButton": true,
        "AXDisclosureTriangle": true, "AXTab": true, "AXSwitch": true,
        "AXSlider": true, "AXIncrementor": true
    };
    var CONTAINER_ROLES = {
        "AXApplication": true, "AXWindow": true, "AXWebArea": true,
        "AXScrollArea": true, "AXToolbar": true, "AXTabGroup": true,
        "AXMenuBar": true, "AXMenu": true, "AXSheet": true, "AXDrawer": true
    };
    var LEAF_SKIP_ROLES = {
        "AXButton": true, "AXLink": true, "AXMenuItem": true,
        "AXCheckBox": true, "AXRadioButton": true, "AXPopUpButton": true,
        "AXDisclosureTriangle": true, "AXTab": true, "AXSwitch": true,
        "AXSlider": true, "AXIncrementor": true, "AXStaticText": true,
        "AXImage": true, "AXScrollBar": true, "AXMenuBar": true,
        "AXMenu": true, "AXBusyIndicator": true, "AXProgressIndicator": true,
        "AXValueIndicator": true, "AXRuler": true
    };
    var cgAvailable = false;
    try {
        ObjC.import("CoreGraphics");
        cgAvailable = (typeof $.CGWindowListCopyWindowInfo === "function");
    } catch (e) {}

__WINDOW_HELPERS__

    var se = Application("System Events");
    var appProc = resolveTargetBrowserProcess(se, bundleId, allowFrontmostFallback, knownBrowserBundleIds);
    if (!appProc) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "対象ブラウザプロセスが見つかりません"});
    }
    var appPid = 0;
    try { appPid = Number(appProc.unixId() || 0); } catch (e) {}

    var deadline = Date.now() + frontmostWaitMs;
    while (!appProc.frontmost() && Date.now() < deadline) {
        if (allowFrontmostFallback) {
            var switchedProc = resolveTargetBrowserProcess(se, bundleId, true, knownBrowserBundleIds);
            if (switchedProc && switchedProc.frontmost()) {
                appProc = switchedProc;
                try { appPid = Number(appProc.unixId() || 0); } catch (e) {}
                break;
            }
        }
        delay(0.05);
    }
    var actualBundleId = bundleId;
    try {
        var resolvedBid = String(appProc.bundleIdentifier() || "");
        if (resolvedBid) actualBundleId = resolvedBid;
    } catch (e) {}
    if (!appProc.frontmost()) {
        // Space切替アニメーション等で最前面化が遅れた場合は再フォーカス付きリトライへ委ねる
        return JSON.stringify({ok: false, retryable: true, errorKind: "window_lost", reason: "対象ブラウザが最前面にないため再試行します", bundleId: actualBundleId});
    }

    // Chromium/Safari/Firefoxのアクセシビリティツリー公開を有効化する
    try { appProc.attributes.byName("AXManualAccessibility").value = true; } catch (e) {}
    try { appProc.attributes.byName("AXEnhancedUserInterface").value = true; } catch (e) {}

    var frontWin = getFrontBrowserWindow(appProc);
    if (!frontWin) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "ブラウザウィンドウが存在しません", bundleId: actualBundleId});
    }
    var initialCgInfo = getProcessCGWindowIds(appPid, frontWin);
    var initialWinId = initialCgInfo ? initialCgInfo.frontId : null;
    var winTitle = getWindowTitle(frontWin);
    if (winTitle && loginRe && loginRe.test(winTitle)) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "login_required", reason: "認証・ログイン画面のため自動貼り付けを中断しました (title: " + winTitle + ")", bundleId: actualBundleId});
    }
    if (isLoadingTitle(winTitle)) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "サイトを読み込み中のため完了を待機しています (title: " + winTitle + ")", bundleId: actualBundleId});
    }
    if (titleKeywords.length > 0) {
        var titleLower = winTitle.toLowerCase();
        var allowed = titleKeywords.some(function(kw) {
            var k = String(kw || "").trim().toLowerCase();
            return k && titleLower.indexOf(k) !== -1;
        });
        if (!allowed) {
            return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "許可対象外のページのため自動貼り付けをスキップしました (title: " + winTitle + ")", bundleId: actualBundleId});
        }
    }

    function collectLoadedWebAreas(win) {
        var areas = [];
        findWebAreas(win, 0, areas);
        var loaded = [];
        for (var i = 0; i < areas.length; i++) {
            if (isWebAreaLoaded(areas[i])) loaded.push(areas[i]);
        }
        return {all: areas, loaded: loaded};
    }

    var areaInfo = {all: [], loaded: []};
    var waitWebDeadline = Date.now() + webAreaWaitMs;
    while (Date.now() < waitWebDeadline) {
        areaInfo = collectLoadedWebAreas(frontWin);
        if (areaInfo.all.length > 0) break;
        delay(0.06);
    }
    if (areaInfo.all.length === 0) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "Webコンテンツ領域(AXWebArea)が検出できませんでした", bundleId: actualBundleId});
    }
    if (areaInfo.loaded.length === 0) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "Webページを読み込み中のため完了を待機しています", bundleId: actualBundleId});
    }

    // AXManualAccessibility有効化直後はAXWebArea子要素構築が非同期完了するため短時間待機する
    var treeSettleDeadline = Date.now() + 350;
    while (Date.now() < treeSettleDeadline) {
        var hasChildren = areaInfo.loaded.some(function(area) {
            try { return area.uiElements().length > 0; } catch (e) { return false; }
        });
        if (hasChildren) break;
        delay(0.05);
    }

__PROMPT_HELPERS__

    function isEditableInputElement(node, role) {
        if (role === "AXTextArea" || role === "AXTextField") {
            return true;
        }
        if (role === "AXWebArea" || role === "AXWindow" || role === "AXApplication" || LEAF_SKIP_ROLES[role]) {
            return false;
        }
        try {
            return Boolean(node.attributes.byName("AXEditable").value());
        } catch (e) {
            return false;
        }
    }

    function isInsideAnyWebArea(el) {
        var cur = el;
        for (var step = 0; step < 48; step++) {
            var r = "";
            try { r = String(cur.role() || ""); } catch (e) { return false; }
            if (r === "AXWebArea") return true;
            if (r === "AXWindow" || r === "AXApplication" || r === "AXToolbar") return false;
            try { cur = cur.attributes.byName("AXParent").value(); } catch (e) { return false; }
            if (!cur) return false;
        }
        return false;
    }

    function evaluatePromptCandidate(node) {
        try {
            var sz = null;
            try { sz = node.size(); } catch (eSize) {}
            if (node.enabled() && (!sz || (sz[0] > 0 && sz[1] > 0))) {
                var res = scoreTexts(collectTexts(node));
                if (res.score > 0) {
                    return {el: node, score: res.score, label: res.label};
                }
            }
        } catch (e) {}
        return null;
    }

    var startTime = Date.now();
    var bestMatch = null;
    function findPrompt(node, depth) {
        if (depth > 48 || (Date.now() - startTime) > findPromptTimeoutMs) return;
        var role = "";
        try { role = String(node.role() || ""); } catch (e) { return; }
        if (LEAF_SKIP_ROLES[role]) return;

        if (isEditableInputElement(node, role)) {
            var cand = evaluatePromptCandidate(node);
            if (cand && (!bestMatch || cand.score > bestMatch.score)) {
                bestMatch = cand;
                if (cand.score >= 100) return;
            }
        }
        var children = [];
        try { children = node.uiElements(); } catch (e) { return; }
        // チャット履歴より入力欄が末尾にあるため逆順走査でタイムアウトを防ぐ
        for (var i = children.length - 1; i >= 0; i--) {
            findPrompt(children[i], depth + 1);
            if (bestMatch && bestMatch.score >= 100) return;
        }
    }

    function findBestPromptAcrossAreas(loadedAreas) {
        bestMatch = null;
        try {
            var focusedEl = appProc.attributes.byName("AXFocusedUIElement").value();
            if (focusedEl) {
                var fRole = String(focusedEl.role() || "");
                if (isEditableInputElement(focusedEl, fRole) && isInsideAnyWebArea(focusedEl)) {
                    var fastMatch = evaluatePromptCandidate(focusedEl);
                    if (fastMatch && fastMatch.score >= 60) {
                        bestMatch = fastMatch;
                        return;
                    }
                }
            }
        } catch (e) {}
        startTime = Date.now();
        for (var a = 0; a < loadedAreas.length; a++) {
            findPrompt(loadedAreas[a], 0);
            if (bestMatch && bestMatch.score >= 100) return;
        }
    }

    findBestPromptAcrossAreas(areaInfo.loaded);
    if (!bestMatch) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "ページ内に対象のプロンプト入力欄が見つかりませんでした", bundleId: actualBundleId});
    }

    if (verifyStability) {
        // リダイレクトやSPA再描画中の誤貼付を防ぐため待機後にウィンドウ・AXWebArea・要素を再検証する
        delay(0.35);
        var midWinCheck = validateActiveWindow(appPid, initialWinId, "ページ安定確認中に別アプリまたは別ウィンドウへ切り替わったため中断しました", actualBundleId);
        if (midWinCheck.err) return midWinCheck.err;
        frontWin = midWinCheck.win;

        var midTitle = getWindowTitle(frontWin);
        if (midTitle && loginRe && loginRe.test(midTitle)) {
            return JSON.stringify({ok: false, retryable: false, errorKind: "login_required", reason: "認証・ログイン画面のため自動貼り付けを中断しました (title: " + midTitle + ")", bundleId: actualBundleId});
        }
        areaInfo = collectLoadedWebAreas(frontWin);
        if (areaInfo.loaded.length === 0 || midTitle !== winTitle || isLoadingTitle(midTitle)) {
            return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "ページ遷移または読み込み中のため安定完了を待機しています", bundleId: actualBundleId});
        }
        findBestPromptAcrossAreas(areaInfo.loaded);
        if (!bestMatch) {
            return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "ページ描画更新中のため再試行します", bundleId: actualBundleId});
        }
    }

    var promptEl = bestMatch.el;
    if (!allowNonEmpty && !isPromptValueEmpty(promptEl, bestMatch.label)) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "user_aborted", reason: "入力欄に既存テキストが存在するため自動貼り付けをスキップしました", bundleId: actualBundleId});
    }

    try {
        promptEl.focused = true;
    } catch (e) {
        try {
            promptEl.actions.byName("AXPress").perform();
        } catch (e2) {
            if (!clickPromptSafeRegion(se, promptEl, frontWin)) {
                return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "プロンプト入力欄へのフォーカス設定に失敗しました", bundleId: actualBundleId});
            }
        }
    }

    delay(0.05);
    if (!verifyPromptFocused(promptEl)) {
        try {
            promptEl.actions.byName("AXPress").perform();
            delay(0.06);
        } catch (e3) {}
        if (!verifyPromptFocused(promptEl)) {
            if (clickPromptSafeRegion(se, promptEl, frontWin)) {
                delay(0.06);
            }
        }
        if (!verifyPromptFocused(promptEl)) {
            return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "プロンプト入力欄がフォーカスを受け付けないため再試行します", bundleId: actualBundleId});
        }
    }

    var prePasteCheck = validateActiveWindow(appPid, initialWinId, "貼り付け直前に別アプリまたは別ウィンドウへ切り替わったため中断しました", actualBundleId);
    if (prePasteCheck.err) return prePasteCheck.err;
    // 日本語IME有効時でも確実にCmd+Vを送るためkeystrokeではなく仮想キーコード9(V)を使用
    se.keyCode(9, {using: "command down"});
    delay(0.05);
    return JSON.stringify({ok: true, retryable: false, errorKind: "none", reason: "", bundleId: actualBundleId});
}
"""

_MACOS_TRIGGER_RUN_TEMPLATE = r"""
function run(argv) {
    var payload = JSON.parse(argv[0]);
    var bundleId = payload.bundleId;
    var allowFrontmostFallback = !!payload.allowFrontmostFallback;
    var knownBrowserBundleIds = payload.knownBrowserBundleIds || [];
    var titleKeywords = payload.titleKeywords || [];
    var loginRe = payload.loginRegex ? new RegExp(payload.loginRegex, "i") : null;
    var loadingRe = payload.loadingRegex ? new RegExp(payload.loadingRegex, "i") : null;
    var suffixRe = payload.browserSuffixRegex ? new RegExp(payload.browserSuffixRegex, "i") : null;
    var standaloneProfileRe = payload.standaloneProfileRegex ? new RegExp(payload.standaloneProfileRegex, "i") : null;
    var trailingCustomProfileSuffixRe = payload.trailingCustomProfileSuffixRegex ? new RegExp(payload.trailingCustomProfileSuffixRegex, "i") : null;
    var customProfileSuffixRe = payload.customProfileSuffixRegex ? new RegExp(payload.customProfileSuffixRegex) : null;
    var serviceKeywordsRe = payload.serviceTitleKeywordsRegex ? new RegExp(payload.serviceTitleKeywordsRegex, "i") : null;
    var NON_INPUT_ROLES = {
        "AXButton": true, "AXLink": true, "AXMenuItem": true,
        "AXCheckBox": true, "AXRadioButton": true, "AXPopUpButton": true,
        "AXDisclosureTriangle": true, "AXTab": true, "AXSwitch": true,
        "AXSlider": true, "AXIncrementor": true
    };
    var CONTAINER_ROLES = {
        "AXApplication": true, "AXWindow": true, "AXWebArea": true,
        "AXScrollArea": true, "AXToolbar": true, "AXTabGroup": true,
        "AXMenuBar": true, "AXMenu": true, "AXSheet": true, "AXDrawer": true
    };
    var cgAvailable = false;

__WINDOW_HELPERS__

    var se = Application("System Events");
    var appProc = resolveTargetBrowserProcess(se, bundleId, allowFrontmostFallback, knownBrowserBundleIds);
    if (!appProc) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "failed", reason: "対象ブラウザプロセスが見つかりません"});
    }
    var actualBundleId = bundleId;
    try {
        var resolvedBid = String(appProc.bundleIdentifier() || "");
        if (resolvedBid) actualBundleId = resolvedBid;
    } catch (e) {}
    if (!appProc.frontmost()) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "user_aborted", reason: "対象ブラウザが最前面にありません", bundleId: actualBundleId});
    }
    var frontWin = getFrontBrowserWindow(appProc);
    if (!frontWin) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "failed", reason: "ブラウザウィンドウが存在しません", bundleId: actualBundleId});
    }
    var winTitle = getWindowTitle(frontWin);
    if (winTitle && loginRe && loginRe.test(winTitle)) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "login_required", reason: "認証・ログイン画面のため自動送信を中断しました (title: " + winTitle + ")", bundleId: actualBundleId});
    }
    if (isLoadingTitle(winTitle)) {
        return JSON.stringify({ok: false, retryable: true, errorKind: "transient", reason: "サイトを読み込み中のため自動送信をスキップしました (title: " + winTitle + ")", bundleId: actualBundleId});
    }
    if (titleKeywords.length > 0) {
        var titleLower = winTitle.toLowerCase();
        var allowed = titleKeywords.some(function(kw) {
            var k = String(kw || "").trim().toLowerCase();
            return k && titleLower.indexOf(k) !== -1;
        });
        if (!allowed) {
            return JSON.stringify({ok: false, retryable: false, errorKind: "user_aborted", reason: "許可対象外のページのため自動送信をスキップしました (title: " + winTitle + ")", bundleId: actualBundleId});
        }
    }
    // アドレスバー等へのCmd+Enter誤爆を防ぐためWebコンテンツ領域内の入力フォーカスを確認する
    try { appProc.attributes.byName("AXManualAccessibility").value = true; } catch (e) {}
    try { appProc.attributes.byName("AXEnhancedUserInterface").value = true; } catch (e) {}
    var focusedEl = null;
    try { focusedEl = appProc.attributes.byName("AXFocusedUIElement").value(); } catch (e) {}
    if (!focusedEl) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "failed", reason: "フォーカス中の入力要素を検出できませんでした", bundleId: actualBundleId});
    }
    var inWebArea = false;
    var cur = focusedEl;
    for (var step = 0; step < 48; step++) {
        var role = "";
        try { role = String(cur.role() || ""); } catch (e) { break; }
        if (role === "AXWebArea") {
            inWebArea = true;
            break;
        }
        if (role === "AXWindow" || role === "AXApplication" || role === "AXToolbar") break;
        try { cur = cur.attributes.byName("AXParent").value(); } catch (e) { cur = null; }
        if (!cur) break;
    }
    if (!inWebArea) {
        return JSON.stringify({ok: false, retryable: false, errorKind: "failed", reason: "Webコンテンツ領域外にフォーカスがあるため自動送信を中止しました", bundleId: actualBundleId});
    }
    se.keyCode(36, {using: "command down"});
    delay(0.05);
    return JSON.stringify({ok: true, retryable: false, errorKind: "none", reason: "", bundleId: actualBundleId});
}
"""

def build_macos_focus_and_paste_jxa() -> str:
    """macOSブラウザのプロンプトフォーカス・Cmd+V貼り付け用JXAスクリプトを組み立てる。"""
    return (
        _MACOS_FOCUS_AND_PASTE_TEMPLATE
        .replace("__WINDOW_HELPERS__", build_macos_jxa_window_helpers())
        .replace("__PROMPT_HELPERS__", build_macos_jxa_prompt_helpers())
    )

def build_macos_trigger_run_jxa() -> str:
    """macOSブラウザのWeb領域内Cmd+Enter送信確認用JXAスクリプトを返す。"""
    return _MACOS_TRIGGER_RUN_TEMPLATE.replace("__WINDOW_HELPERS__", build_macos_jxa_window_helpers())
