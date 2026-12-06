"""Module: @role: macOS JXA向けのAXWebArea走査・プロンプト入力欄空欄判定・空チャット検査ヘルパーJSを生成する。"""
from ..browser_paste_macos_prompt import build_macos_jxa_prompt_helpers

_MACOS_WEBAREA_PREFIX_JS = r"""    function findWebArea(node, depth) {
        if (depth > 14) return null;
        try { if (node.role() === "AXWebArea") return node; } catch (e) { return null; }
        var children = [];
        try { children = node.uiElements(); } catch (e) { return null; }
        for (var i = 0; i < children.length; i++) {
            var found = findWebArea(children[i], depth + 1);
            if (found) return found;
        }
        return null;
    }

    function isWebAreaLoaded(area) {
        try {
            if (area.attributes.byName("AXLoaded").value() === false) return false;
        } catch (e) {}
        return true;
    }"""

_MACOS_WEBAREA_SUFFIX_JS = r"""    function isInputElementEmpty(el, matchedLabel) {
        return isPromptValueEmpty(el, matchedLabel);
    }

    function isAxButtonDisabled(node, texts) {
        try {
            if (node.enabled() === false) return true;
        } catch (e) {}
        for (var i = 0; i < texts.length; i++) {
            var low = String(texts[i] || "").toLowerCase();
            for (var j = 0; j < disabledNewChatTooltips.length; j++) {
                if (low.indexOf(disabledNewChatTooltips[j]) !== -1) return true;
            }
        }
        return false;
    }

    function inspectWebAreaEmptyChat(webArea) {
        if (!webArea || !isWebAreaLoaded(webArea)) {
            return {empty: false, definiteNonEmpty: false};
        }
        var bestMatch = null;
        var hasChatTurns = false;
        var timedOut = false;
        var deadline = Math.min(Date.now() + 900, overallDeadline);

        function walk(node, depth) {
            if (hasChatTurns || timedOut) return;
            if (Date.now() > deadline) {
                timedOut = true;
                return;
            }
            if (depth > 64) return;
            var role = "";
            try { role = String(node.role() || ""); } catch (e) { return; }

            if (role === "AXButton") {
                var bSize = null;
                try { bSize = node.size(); } catch (eSz) {}
                if (!bSize || (bSize[0] > 0 && bSize[1] > 0)) {
                    var bTexts = collectTexts(node);
                    var bName = (bTexts[0] || "").trim().toLowerCase();
                    if (!bName && bTexts.length > 1) bName = bTexts[1].trim().toLowerCase();
                    if (bName) {
                        if (isAiStudio && newChatButtonNames.indexOf(bName) !== -1) {
                            if (!isAxButtonDisabled(node, bTexts)) { hasChatTurns = true; return; }
                        }
                        if (bName === "stop" || bName === "停止") { hasChatTurns = true; return; }
                        for (var k = 0; k < turnActionKeywords.length; k++) {
                            if (bName.indexOf(turnActionKeywords[k]) !== -1) { hasChatTurns = true; return; }
                        }
                    }
                }
            }

            if (role === "AXTextArea" || role === "AXTextField" || role === "AXGroup") {
                var isInput = (role === "AXTextArea" || role === "AXTextField");
                if (!isInput) {
                    try { if (node.attributes.byName("AXEditable").value()) isInput = true; } catch (e) {}
                }
                if (isInput) {
                    try {
                        var sz = null;
                        try { sz = node.size(); } catch (eSz) {}
                        if (node.enabled() && (!sz || (sz[0] > 0 && sz[1] > 0))) {
                            var sc = scoreTexts(collectTexts(node));
                            if (sc.score > 0 && (!bestMatch || sc.score > bestMatch.score)) {
                                bestMatch = {el: node, score: sc.score, label: sc.label};
                            }
                        }
                    } catch (e) {}
                }
            }

            var children = [];
            try { children = node.uiElements(); } catch (e) { return; }
            for (var i = 0; i < children.length; i++) {
                walk(children[i], depth + 1);
                if (hasChatTurns || timedOut) return;
            }
        }

        walk(webArea, 0);
        // 走査タイムアウト時は会話ありタブの誤判定を防ぐため必ずfalseとする
        if (timedOut || hasChatTurns || !bestMatch) {
            return {empty: false, definiteNonEmpty: hasChatTurns};
        }
        var inputEmpty = isInputElementEmpty(bestMatch.el, bestMatch.label);
        return {empty: inputEmpty, definiteNonEmpty: !inputEmpty};
    }

    function isWebAreaEmptyChat(webArea) {
        return inspectWebAreaEmptyChat(webArea).empty;
    }"""

def build_macos_webarea_helpers_js() -> str:
    """macOS JXA用のAXWebArea走査・プロンプト空欄判定・空チャット検査ヘルパー関数群を返す。"""
    return (
        f"{_MACOS_WEBAREA_PREFIX_JS}\n\n"
        f"{build_macos_jxa_prompt_helpers()}\n\n"
        f"{_MACOS_WEBAREA_SUFFIX_JS}"
    )
