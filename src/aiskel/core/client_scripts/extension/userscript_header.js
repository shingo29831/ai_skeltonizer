// ==UserScript==
// @name         aiskel AI Studio Auto-Runner
// @namespace    https://github.com/aiskel
// @version      __EXTENSION_VERSION__
// @description  Google AI Studio / Gemini 推論完了時に応答内の aiskel c コマンドを自動実行 (Tampermonkey/Violentmonkey専用)
// @match        https://aistudio.google.com/*
// @match        https://gemini.google.com/*
// @run-at       document-idle
// @grant        GM_xmlhttpRequest
// @grant        GM_openInTab
// @grant        GM_setClipboard
// @connect      __CLIENT_HOST__
// ==/UserScript==
