"""Module: @role: ai_metaスライド閲覧・編集HTML用のCSSスタイル定義定数を提供する。"""

SLIDE_STUDIO_CSS: str = r"""
:root {
  --ss-bg: #0f172a;
  --ss-panel: #1e293b;
  --ss-panel-alt: #273449;
  --ss-border: #334155;
  --ss-text: #f8fafc;
  --ss-muted: #94a3b8;
  --ss-accent: #38bdf8;
  --ss-primary: #2563eb;
  --ss-danger: #ef4444;
  --ss-ok: #22c55e;
  --ss-warn: #f59e0b;
}
* { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--ss-bg);
  color: var(--ss-text);
  font-family: 'Inter', 'Hiragino Sans', 'Noto Sans JP', system-ui, -apple-system, sans-serif;
}
.ss-app {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
}
.ss-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 14px;
  background: var(--ss-panel);
  border-bottom: 1px solid var(--ss-border);
  flex-shrink: 0;
  flex-wrap: wrap;
}
.ss-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}
.ss-title {
  font-size: 14px;
  font-weight: 700;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 240px;
}
.ss-badge {
  font-size: 11px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--ss-panel-alt);
  color: var(--ss-accent);
  border: 1px solid var(--ss-border);
  white-space: nowrap;
}
.ss-badge.dirty { color: var(--ss-warn); border-color: var(--ss-warn); }
.ss-badge.saved { color: var(--ss-ok); border-color: var(--ss-ok); }
.ss-toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.ss-btn {
  appearance: none;
  border: 1px solid var(--ss-border);
  background: var(--ss-panel-alt);
  color: var(--ss-text);
  font-size: 12px;
  font-weight: 600;
  padding: 6px 10px;
  border-radius: 6px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  transition: background 0.15s, border-color 0.15s;
}
.ss-btn:hover { background: #334155; border-color: #475569; }
.ss-btn.primary { background: var(--ss-primary); border-color: #3b82f6; }
.ss-btn.primary:hover { background: #1d4ed8; }
.ss-btn.active { background: #0284c7; border-color: var(--ss-accent); }
.ss-btn.danger { background: #7f1d1d; border-color: var(--ss-danger); }
.ss-btn.sm { padding: 4px 8px; font-size: 11px; }
.ss-banner {
  display: none;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 7px 14px;
  background: #422006;
  border-bottom: 1px solid #a16207;
  color: #fef3c7;
  font-size: 12px;
  flex-shrink: 0;
}
.ss-banner.visible { display: flex; }
.ss-banner-actions { display: flex; gap: 6px; flex-wrap: wrap; }
.ss-main {
  display: flex;
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
}
.ss-sidebar-left {
  width: 220px;
  background: var(--ss-panel);
  border-right: 1px solid var(--ss-border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
}
.ss-app.mode-present .ss-sidebar-left:not(.drawer-open) { display: none; }
.ss-app.mode-present .ss-sidebar-left.drawer-open {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  z-index: 30;
  box-shadow: 6px 0 24px rgba(0,0,0,0.45);
}
.ss-sidebar-right {
  width: 320px;
  background: var(--ss-panel);
  border-left: 1px solid var(--ss-border);
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  overflow-y: auto;
}
.ss-app.mode-present .ss-sidebar-right { display: none; }
.ss-panel-head {
  padding: 10px 12px;
  font-size: 12px;
  font-weight: 700;
  border-bottom: 1px solid var(--ss-border);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ss-slide-list {
  flex: 1;
  overflow-y: auto;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.ss-slide-item {
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ss-border);
  background: var(--ss-panel-alt);
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.ss-slide-item.active { border-color: var(--ss-accent); background: #1e3a5f; }
.ss-slide-item-title {
  font-size: 12px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.ss-slide-item-num {
  font-size: 11px;
  color: var(--ss-muted);
  margin-right: 4px;
}
.ss-stage-area {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  background: #090d16;
}
.ss-stage-viewport {
  flex: 1;
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 16px;
}
.ss-slide-canvas {
  width: 1280px;
  height: 720px;
  position: relative;
  overflow: hidden;
  background: #ffffff;
  color: #0f172a;
  border-radius: 8px;
  box-shadow: 0 20px 60px rgba(0, 0, 0, 0.55);
  transform-origin: center center;
  flex-shrink: 0;
}
.ss-bg-svg-layer {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 0;
  overflow: hidden;
}
.ss-bg-svg-layer > svg {
  width: 100%;
  height: 100%;
  display: block;
}
.ss-elements-layer {
  position: absolute;
  inset: 0;
  z-index: 1;
}
.ss-el {
  position: absolute;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  justify-content: flex-start;
  word-break: break-word;
  border-radius: 6px;
  transition: outline 0.1s;
}
.ss-app.mode-edit .ss-el {
  cursor: move;
  outline: 1px dashed rgba(56, 189, 248, 0.35);
}
.ss-app.mode-edit .ss-el:hover {
  outline: 1.5px solid rgba(56, 189, 248, 0.8);
}
.ss-app.mode-edit .ss-el.selected {
  outline: 2px solid #0284c7;
  box-shadow: 0 0 0 3px rgba(56, 189, 248, 0.25);
}
.ss-resize-handle {
  display: none;
  position: absolute;
  right: 2px;
  bottom: 2px;
  width: 14px;
  height: 14px;
  background: #0284c7;
  border: 2px solid #fff;
  border-radius: 3px;
  cursor: nwse-resize;
  z-index: 10;
}
.ss-app.mode-edit .ss-el.selected .ss-resize-handle { display: block; }
.ss-el-heading { font-weight: 800; line-height: 1.25; padding: 6px 10px; }
.ss-el-text { line-height: 1.55; padding: 8px 10px; }
.ss-el-callout {
  padding: 14px 18px;
  border-left: 6px solid #2563eb;
  background: rgba(37, 99, 235, 0.08);
  line-height: 1.5;
}
.ss-el-bullets { padding: 8px 12px; }
.ss-el-bullets ul { margin: 0; padding-left: 22px; line-height: 1.65; }
.ss-el-bullets li + li { margin-top: 6px; }
.ss-el-code {
  background: #0f172a;
  color: #e2e8f0;
  padding: 12px 14px;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 16px;
  line-height: 1.45;
}
.ss-el-code-lang {
  font-size: 11px;
  color: #38bdf8;
  text-transform: uppercase;
  margin-bottom: 6px;
  font-weight: 700;
}
.ss-el-code pre { margin: 0; white-space: pre-wrap; overflow: auto; }
.ss-el-image, .ss-el-svg {
  align-items: center;
  justify-content: center;
  padding: 4px;
}
.ss-el-image img {
  max-width: 100%;
  max-height: 100%;
  width: 100%;
  height: 100%;
  display: block;
}
.ss-svg-box {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.ss-svg-box > svg {
  max-width: 100%;
  max-height: 100%;
  width: 100%;
  height: 100%;
  display: block;
}
.ss-el-chart {
  padding: 10px 14px;
  background: rgba(255, 255, 255, 0.72);
  border: 1px solid rgba(148, 163, 184, 0.3);
}
.ss-chart-title {
  font-size: 18px;
  font-weight: 700;
  margin-bottom: 8px;
  text-align: center;
}
.ss-chart-wrap {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 18px;
  min-height: 0;
}
.ss-chart-legend {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 14px;
  max-width: 48%;
}
.ss-legend-row { display: flex; align-items: center; gap: 6px; }
.ss-legend-dot { width: 12px; height: 12px; border-radius: 3px; flex-shrink: 0; }
.ss-inline-code {
  background: rgba(15, 23, 42, 0.12);
  padding: 1px 6px;
  border-radius: 4px;
  font-family: ui-monospace, monospace;
  font-size: 0.9em;
}
.ss-mark { background: #fef08a; color: #0f172a; padding: 0 4px; border-radius: 3px; }
.ss-placeholder {
  width: 100%;
  height: 100%;
  border: 2px dashed #94a3b8;
  border-radius: 8px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  color: #64748b;
  font-size: 14px;
  padding: 12px;
}
.ss-footer-nav {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  background: var(--ss-panel);
  border-top: 1px solid var(--ss-border);
  gap: 12px;
  flex-shrink: 0;
}
.ss-progress-wrap {
  flex: 1;
  height: 6px;
  background: var(--ss-panel-alt);
  border-radius: 999px;
  overflow: hidden;
}
.ss-progress-bar { height: 100%; background: var(--ss-accent); transition: width 0.2s; }
.ss-notes-drawer {
  display: none;
  padding: 10px 16px;
  background: #172033;
  border-top: 1px solid var(--ss-border);
  font-size: 13px;
  color: #cbd5e1;
  max-height: 130px;
  overflow-y: auto;
}
.ss-notes-drawer.visible { display: block; }
.ss-form-group { padding: 10px 12px; border-bottom: 1px solid var(--ss-border); display: flex; flex-direction: column; gap: 8px; }
.ss-label { font-size: 11px; color: var(--ss-muted); font-weight: 600; display: block; margin-bottom: 3px; }
.ss-input, .ss-textarea, .ss-select {
  width: 100%;
  background: var(--ss-bg);
  color: var(--ss-text);
  border: 1px solid var(--ss-border);
  border-radius: 6px;
  padding: 6px 8px;
  font-size: 12px;
  font-family: inherit;
}
.ss-textarea { min-height: 74px; resize: vertical; font-family: ui-monospace, monospace; }
.ss-grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.ss-grid-4 { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; }
.ss-row { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.ss-modal-backdrop {
  display: none;
  position: fixed;
  inset: 0;
  background: rgba(2, 6, 23, 0.75);
  z-index: 100;
  align-items: center;
  justify-content: center;
  padding: 20px;
}
.ss-modal-backdrop.visible { display: flex; }
.ss-modal {
  width: min(840px, 100%);
  max-height: 88vh;
  background: var(--ss-panel);
  border: 1px solid var(--ss-border);
  border-radius: 10px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.ss-modal-body { padding: 12px; flex: 1; display: flex; flex-direction: column; gap: 8px; overflow: auto; }
.ss-modal-textarea {
  width: 100%;
  height: 400px;
  background: var(--ss-bg);
  color: #e2e8f0;
  border: 1px solid var(--ss-border);
  border-radius: 6px;
  padding: 10px;
  font-family: ui-monospace, monospace;
  font-size: 12px;
}
/* 未対応疑似クラス混在によるセレクタ全体破棄を防ぐため独立定義する */
.ss-app.is-fullscreen .ss-topbar,
.ss-app.is-fullscreen .ss-footer-nav,
.ss-app.is-fullscreen .ss-banner,
.ss-app.is-fullscreen .ss-notes-drawer,
.ss-app.is-fullscreen .ss-sidebar-left,
.ss-app.is-fullscreen .ss-sidebar-right {
  display: none !important;
}
.ss-app.is-fullscreen .ss-stage-area {
  background: #000000;
}
.ss-app.is-fullscreen .ss-stage-viewport {
  padding: 0;
}
.ss-app.is-fullscreen .ss-slide-canvas {
  border-radius: 0;
  box-shadow: none;
}
.ss-app.is-fullscreen .ss-el,
.ss-app.is-fullscreen .ss-el:hover,
.ss-app.is-fullscreen .ss-el.selected {
  cursor: default;
  outline: none;
  box-shadow: none;
}
.ss-app.is-fullscreen .ss-resize-handle {
  display: none !important;
}
.ss-app:fullscreen .ss-topbar,
.ss-app:fullscreen .ss-footer-nav,
.ss-app:fullscreen .ss-banner,
.ss-app:fullscreen .ss-notes-drawer,
.ss-app:fullscreen .ss-sidebar-left,
.ss-app:fullscreen .ss-sidebar-right {
  display: none !important;
}
.ss-app:fullscreen .ss-stage-area {
  background: #000000;
}
.ss-app:fullscreen .ss-stage-viewport {
  padding: 0;
}
.ss-app:fullscreen .ss-slide-canvas {
  border-radius: 0;
  box-shadow: none;
}
.ss-app:fullscreen .ss-el,
.ss-app:fullscreen .ss-el:hover,
.ss-app:fullscreen .ss-el.selected {
  cursor: default;
  outline: none;
  box-shadow: none;
}
.ss-app:fullscreen .ss-resize-handle {
  display: none !important;
}
.ss-app:-webkit-full-screen .ss-topbar,
.ss-app:-webkit-full-screen .ss-footer-nav,
.ss-app:-webkit-full-screen .ss-banner,
.ss-app:-webkit-full-screen .ss-notes-drawer,
.ss-app:-webkit-full-screen .ss-sidebar-left,
.ss-app:-webkit-full-screen .ss-sidebar-right {
  display: none !important;
}
.ss-app:-webkit-full-screen .ss-stage-area {
  background: #000000;
}
.ss-app:-webkit-full-screen .ss-stage-viewport {
  padding: 0;
}
.ss-app:-webkit-full-screen .ss-slide-canvas {
  border-radius: 0;
  box-shadow: none;
}
.ss-app:-webkit-full-screen .ss-el,
.ss-app:-webkit-full-screen .ss-el:hover,
.ss-app:-webkit-full-screen .ss-el.selected {
  cursor: default;
  outline: none;
  box-shadow: none;
}
.ss-app:-webkit-full-screen .ss-resize-handle {
  display: none !important;
}
@media (display-mode: fullscreen) {
  .ss-app.mode-present .ss-topbar,
  .ss-app.mode-present .ss-footer-nav,
  .ss-app.mode-present .ss-banner,
  .ss-app.mode-present .ss-notes-drawer,
  .ss-app.mode-present .ss-sidebar-left,
  .ss-app.mode-present .ss-sidebar-right {
    display: none !important;
  }
  .ss-app.mode-present .ss-stage-area {
    background: #000000;
  }
  .ss-app.mode-present .ss-stage-viewport {
    padding: 0;
  }
  .ss-app.mode-present .ss-slide-canvas {
    border-radius: 0;
    box-shadow: none;
  }
}
"""
