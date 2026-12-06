"""Module: @role: macOS JXA向けのAXWebArea内プロンプト入力欄属性収集・スコアリング・空欄判定ヘルパーJSを生成する。"""
import json

from .browser_paste_types import KNOWN_PROMPT_PLACEHOLDERS

_MACOS_JXA_PROMPT_HELPERS = r"""
    function collectOwnAttrsMap(el) {
        var out = [];
        var attrs = ["AXPlaceholderValue", "AXHelp", "AXDescription", "AXTitle"];
        for (var i = 0; i < attrs.length; i++) {
            try {
                var v = el.attributes.byName(attrs[i]).value();
                if (v) out.push({name: attrs[i], val: String(v)});
            } catch (e) {}
        }
        return out;
    }

    function collectTexts(el) {
        var pairs = collectOwnAttrsMap(el);
        var out = [];
        for (var i = 0; i < pairs.length; i++) {
            out.push(pairs[i].val);
        }
        if (out.length === 0) {
            try {
                var sub = el.uiElements();
                for (var j = 0; j < Math.min(sub.length, 4); j++) {
                    try {
                        var st = sub[j].value() || sub[j].title() || sub[j].description();
                        if (st) out.push(String(st));
                    } catch (e2) {}
                }
            } catch (e) {}
        }
        return out;
    }

    var KNOWN_PROMPT_PLACEHOLDERS = __KNOWN_PROMPT_PLACEHOLDERS__;

    function normalizePromptText(raw) {
        return String(raw || "")
            .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, "")
            .replace(/[\s\u00a0\u3000]+/g, " ")
            .trim()
            .toLowerCase();
    }

    function normalizePromptMatchKey(raw) {
        var norm = normalizePromptText(raw);
        if (!norm) return "";
        // 非ASCII文字と英数字境界のスペース有無（例: "Gemini に相談" / "Geminiに相談"）を吸収する
        norm = norm.replace(/([^\x00-\x7f])\s+([0-9a-z])/g, "$1$2");
        return norm.replace(/([0-9a-z])\s+([^\x00-\x7f])/g, "$1$2");
    }

    function addPromptKeys(target, raw) {
        var norm = normalizePromptText(raw);
        if (!norm) return;
        if (target.indexOf(norm) === -1) target.push(norm);
        var key = normalizePromptMatchKey(norm);
        if (key && target.indexOf(key) === -1) target.push(key);
    }

    function hasGeminiPromptContext(baseLabels, pairs) {
        for (var i = 0; i < baseLabels.length; i++) {
            if (baseLabels[i].indexOf("gemini") !== -1) return true;
        }
        for (var j = 0; j < pairs.length; j++) {
            if (normalizePromptText(pairs[j].val).indexOf("gemini") !== -1) return true;
        }
        return false;
    }

    function buildAllowedPlaceholders(el, matchedLabel) {
        var baseLabels = [];
        if (matchedLabel) addPromptKeys(baseLabels, matchedLabel);
        for (var i = 0; i < labels.length; i++) {
            addPromptKeys(baseLabels, labels[i]);
        }
        var allowed = baseLabels.slice();
        var pairs = collectOwnAttrsMap(el);
        if (hasGeminiPromptContext(baseLabels, pairs)) {
            for (var p = 0; p < KNOWN_PROMPT_PLACEHOLDERS.length; p++) {
                addPromptKeys(allowed, KNOWN_PROMPT_PLACEHOLDERS[p]);
            }
        }
        for (var j = 0; j < pairs.length; j++) {
            var attrName = pairs[j].name;
            var attrNorm = normalizePromptText(pairs[j].val);
            if (!attrNorm) continue;
            var attrKey = normalizePromptMatchKey(attrNorm);
            // 明示的プレースホルダー属性はラベル語彙非依存で許容し、Name系はラベル語彙を含む場合のみ許容する
            if (attrName === "AXPlaceholderValue" || attrName === "AXHelp") {
                addPromptKeys(allowed, attrNorm);
                continue;
            }
            for (var k = 0; k < baseLabels.length; k++) {
                if (attrNorm.indexOf(baseLabels[k]) !== -1 || (attrKey && attrKey.indexOf(baseLabels[k]) !== -1)) {
                    addPromptKeys(allowed, attrNorm);
                    break;
                }
            }
        }
        return allowed;
    }

    function isPlaceholderText(rawTxt, allowedPlaceholders) {
        var norm = normalizePromptText(rawTxt);
        if (!norm) return true;
        if (allowedPlaceholders.indexOf(norm) !== -1) return true;
        var key = normalizePromptMatchKey(norm);
        return !!(key && allowedPlaceholders.indexOf(key) !== -1);
    }

    function hasNonEmptyChildText(node, allowedPlaceholders, depth, state) {
        // ノード数上限到達時は未走査子孫の実テキスト上書きを防ぐため非空扱いとする
        if (state.visited >= 30) return true;
        state.visited += 1;
        var role = "";
        try { role = String(node.role() || ""); } catch (e) { return false; }
        if (depth > 0 && (role === "AXStaticText" || role === "AXTextArea" || role === "AXTextField")) {
            var txt = "";
            try { txt = String(node.value() || ""); } catch (e) {}
            if (!normalizePromptText(txt)) {
                try { txt = String(node.title() || ""); } catch (e) {}
            }
            if (!isPlaceholderText(txt, allowedPlaceholders)) {
                return true;
            }
        }
        var children = [];
        try { children = node.uiElements(); } catch (e) { return false; }
        if (children.length > 0 && depth >= 4) return true;
        for (var i = 0; i < children.length; i++) {
            if (hasNonEmptyChildText(children[i], allowedPlaceholders, depth + 1, state)) return true;
        }
        return false;
    }

    function isPromptValueEmpty(el, matchedLabel) {
        var allowedPlaceholders = buildAllowedPlaceholders(el, matchedLabel);
        try {
            var curVal = String(el.value() || "");
            if (!isPlaceholderText(curVal, allowedPlaceholders)) return false;
        } catch (e) {}
        return !hasNonEmptyChildText(el, allowedPlaceholders, 0, {visited: 0});
    }

    function scoreTexts(texts) {
        var best = 0;
        var matched = "";
        for (var i = 0; i < texts.length; i++) {
            var norm = normalizePromptText(texts[i]);
            if (!norm) continue;
            var normKey = normalizePromptMatchKey(norm);
            for (var j = 0; j < labels.length; j++) {
                var lbl = normalizePromptText(labels[j]);
                if (!lbl) continue;
                var lblKey = normalizePromptMatchKey(lbl);
                if (norm === lbl || (normKey && normKey === lblKey)) return {score: 100, label: lbl};
                if (
                    norm.indexOf(lbl) !== -1
                    || (lblKey && normKey.indexOf(lblKey) !== -1)
                    || (norm.length >= 4 && lbl.indexOf(norm) !== -1)
                    || (normKey.length >= 4 && lblKey.indexOf(normKey) !== -1)
                ) {
                    if (60 > best) {
                        best = 60;
                        matched = lbl;
                    }
                }
            }
        }
        return {score: best, label: matched};
    }
"""

def build_macos_jxa_prompt_helpers() -> str:
    """macOS JXA用のプロンプト入力欄属性収集・スコアリング・空欄判定ヘルパー関数群を返す。"""
    return _MACOS_JXA_PROMPT_HELPERS.replace(
        "__KNOWN_PROMPT_PLACEHOLDERS__",
        json.dumps(list(KNOWN_PROMPT_PLACEHOLDERS), ensure_ascii=False),
    ).strip("\n")
