"""Module: @role: スライド閲覧・描画・SVGサニタイズ・装飾タグ・円グラフ描画用JavaScript定数を提供する。"""

SLIDE_STUDIO_SCRIPT_RENDER: str = r"""
const CANVAS_W = 1280;
const CANVAS_H = 720;
const CHART_COLORS = ["#2563eb", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899"];

const state = {
  data: normalizeData(FALLBACK_SLIDES_DATA),
  currentIndex: 0,
  mode: "present",
  selectedElementId: null,
  fileHandle: null,
  autoSave: true,
  dirty: false,
  saveTimer: null,
  sourceLabel: "初期テンプレート",
  drawerOpen: false,
  notesOpen: false,
  jsonModalOpen: false,
  dragState: null,
};

const dom = {
  app: document.getElementById("ssApp"),
  deckTitle: document.getElementById("ssDeckTitle"),
  saveStatus: document.getElementById("ssSaveStatus"),
  banner: document.getElementById("ssBanner"),
  bannerMsg: document.getElementById("ssBannerMsg"),
  slideList: document.getElementById("ssSlideList"),
  viewport: document.getElementById("ssViewport"),
  canvas: document.getElementById("ssCanvas"),
  bgSvgLayer: document.getElementById("ssBgSvgLayer"),
  elementsLayer: document.getElementById("ssElementsLayer"),
  sidebarLeft: document.getElementById("ssSidebarLeft"),
  inspector: document.getElementById("ssInspector"),
  notesDrawer: document.getElementById("ssNotesDrawer"),
  notesContent: document.getElementById("ssNotesContent"),
  pageIndicator: document.getElementById("ssPageIndicator"),
  progressBar: document.getElementById("ssProgressBar"),
  btnModeToggle: document.getElementById("btnModeToggle"),
  btnAutoSave: document.getElementById("btnAutoSave"),
  jsonModal: document.getElementById("ssJsonModal"),
  jsonTextarea: document.getElementById("ssJsonTextarea"),
  jsonError: document.getElementById("ssJsonError"),
  fileInputJson: document.getElementById("ssFileInputJson"),
  fileInputImage: document.getElementById("ssFileInputImage"),
};

function uid(prefix) {
  return prefix + "-" + Math.random().toString(36).slice(2, 9);
}

function escapeHtml(text) {
  return String(text == null ? "" : text)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeCssColor(val) {
  const v = String(val || "").trim();
  return /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{3,20}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1(?:\.0+)?|0?\.\d+))?\s*\))$/.test(v);
}

function isSafeMediaUrl(url) {
  const v = String(url || "").trim();
  if (!v) return false;
  const compact = v.replace(/[\u0000-\u0020]+/g, "");
  if (/^(javascript|vbscript):/i.test(compact)) return false;
  if (/^data:/i.test(compact)) return /^data:image\/(png|jpeg|jpg|gif|webp|svg\+xml);/i.test(compact);
  return true;
}

function formatRichText(raw) {
  let text = escapeHtml(raw == null ? "" : String(raw));
  const tagMap = [
    [/\[b\]([\s\S]*?)\[\/b\]/gi, "<strong>$1</strong>"],
    [/\[i\]([\s\S]*?)\[\/i\]/gi, "<em>$1</em>"],
    [/\[u\]([\s\S]*?)\[\/u\]/gi, "<u>$1</u>"],
    [/\[s\]([\s\S]*?)\[\/s\]/gi, "<s>$1</s>"],
    [/\[code\]([\s\S]*?)\[\/code\]/gi, '<code class="ss-inline-code">$1</code>'],
    [/\[(?:mark|hl)\]([\s\S]*?)\[\/(?:mark|hl)\]/gi, '<mark class="ss-mark">$1</mark>'],
    [/&lt;(strong|b|em|i|u|s)&gt;([\s\S]*?)&lt;\/\1&gt;/gi, "<$1>$2</$1>"],
    [/&lt;code&gt;([\s\S]*?)&lt;\/code&gt;/gi, '<code class="ss-inline-code">$1</code>'],
    [/&lt;mark&gt;([\s\S]*?)&lt;\/mark&gt;/gi, '<mark class="ss-mark">$1</mark>'],
    [/&lt;br\s*\/?&gt;/gi, "<br>"],
  ];
  for (const [pattern, replacement] of tagMap) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/\[color:([^\]]+)\]([\s\S]*?)\[\/color\]/gi, (_, color, inner) => {
    return isSafeCssColor(color) ? '<span style="color:' + color.trim() + '">' + inner + "</span>" : inner;
  });
  text = text.replace(/\[size:(\d{1,3}(?:px|rem|em|%))\]([\s\S]*?)\[\/size\]/gi, '<span style="font-size:$1">$2</span>');
  return text.replace(/\r?\n/g, "<br>");
}

function isUnsafeSvgAttr(name, val) {
  if (name.startsWith("on")) return true;
  if (name === "href" || name === "xlink:href") {
    const compact = String(val || "").replace(/[\u0000-\u0020]+/g, "");
    if (/^(javascript|vbscript):/i.test(compact)) return true;
    if (/^data:/i.test(compact) && !/^data:image\/(png|jpeg|jpg|gif|webp);/i.test(compact)) return true;
  }
  return false;
}

function sanitizeSvg(rawSvg) {
  const src = String(rawSvg || "").trim();
  if (!src) return "";
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(src, "image/svg+xml");
    if (doc.querySelector("parsererror")) return "";
    const root = doc.documentElement;
    if (!root || root.tagName.toLowerCase() !== "svg") return "";
    const blocked = new Set(["script", "foreignobject", "iframe", "object", "embed"]);
    const stripAttrs = (el) => {
      for (const attr of Array.from(el.attributes)) {
        if (isUnsafeSvgAttr(attr.name.toLowerCase(), attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
    };
    const walk = (node) => {
      for (const child of Array.from(node.children)) {
        if (blocked.has(child.tagName.toLowerCase())) {
          child.remove();
        } else {
          stripAttrs(child);
          walk(child);
        }
      }
    };
    stripAttrs(root);
    walk(root);
    if (!root.getAttribute("preserveAspectRatio")) {
      root.setAttribute("preserveAspectRatio", "xMidYMid meet");
    }
    return new XMLSerializer().serializeToString(root);
  } catch (_) {
    return "";
  }
}

function normalizeElement(el, idx) {
  const item = Object.assign({}, el || {});
  item.id = item.id ? String(item.id) : uid("el" + idx);
  item.kind = String(item.kind || "text").trim().toLowerCase();
  item.x = Number.isFinite(Number(item.x)) ? Number(item.x) : 6;
  item.y = Number.isFinite(Number(item.y)) ? Number(item.y) : 18;
  item.w = Number.isFinite(Number(item.w)) ? Math.max(4, Number(item.w)) : 88;
  item.h = Number.isFinite(Number(item.h)) ? Math.max(4, Number(item.h)) : 20;
  item.style = item.style && typeof item.style === "object" && !Array.isArray(item.style)
    ? Object.assign({}, item.style)
    : {};
  if (item.kind === "bullets" && !Array.isArray(item.items)) {
    item.items = typeof item.content === "string" && item.content.trim()
      ? item.content.split(/\r?\n/).filter(Boolean)
      : ["項目 1", "項目 2"];
  }
  if (item.kind === "chart") {
    item.chartType = String(item.chartType || "pie").trim().toLowerCase();
    item.data = Array.isArray(item.data) ? item.data : [];
  }
  return item;
}

function normalizeData(raw) {
  const base = raw && typeof raw === "object" && !Array.isArray(raw) ? Object.assign({}, raw) : {};
  const meta = Object.assign({ title: "Presentation", subtitle: "", author: "", aspectRatio: "16:9" }, base.meta || {});
  const theme = Object.assign({
    primaryColor: "#2563eb",
    accentColor: "#0ea5e9",
    backgroundColor: "#ffffff",
    textColor: "#0f172a",
  }, base.theme || {});
  const slides = Array.isArray(base.slides) && base.slides.length > 0
    ? base.slides.map((s, sIdx) => ({
        id: s && s.id ? String(s.id) : uid("slide" + sIdx),
        title: s && s.title ? String(s.title) : "Slide " + (sIdx + 1),
        layout: (s && s.layout) || "free",
        bgColor: (s && s.bgColor) || theme.backgroundColor || "#ffffff",
        bgGradient: (s && s.bgGradient) || "",
        bgSvg: (s && s.bgSvg) || "",
        notes: (s && s.notes) || "",
        elements: Array.isArray(s && s.elements) ? s.elements.map(normalizeElement) : [],
      }))
    : [{
        id: uid("slide"),
        title: "Title Slide",
        layout: "title",
        bgColor: theme.backgroundColor,
        bgGradient: "",
        bgSvg: "",
        notes: "",
        elements: [],
      }];
  return { version: Number(base.version || 1), meta, theme, slides };
}

function buildChartMarkup(el) {
  const titleHtml = el.title ? '<div class="ss-chart-title">' + formatRichText(el.title) + "</div>" : "";
  const rawRows = Array.isArray(el.data) ? el.data : [];
  const rows = rawRows.map((d, i) => {
    const parsedVal = Number(d && d.value);
    return {
      label: String((d && d.label) || ("Item " + (i + 1))),
      value: Number.isFinite(parsedVal) ? Math.max(0, parsedVal) : 0,
      color: (d && isSafeCssColor(d.color)) ? String(d.color).trim() : CHART_COLORS[i % CHART_COLORS.length],
    };
  });
  const total = rows.reduce((sum, r) => sum + r.value, 0);
  if (!Number.isFinite(total) || total <= 0) {
    return titleHtml + '<div class="ss-placeholder">円グラフデータがありません</div>';
  }
  const chartType = String(el.chartType || "pie").trim().toLowerCase();
  const isDonut = chartType === "donut";
  if (chartType === "bar") {
    const maxVal = Math.max(...rows.map((r) => r.value), 1);
    const bars = rows.map((r, idx) => {
      const bw = 200 / rows.length;
      const bh = (r.value / maxVal) * 140;
      const bx = 20 + idx * bw + bw * 0.15;
      const by = 165 - bh;
      return '<rect x="' + bx.toFixed(1) + '" y="' + by.toFixed(1) + '" width="' + (bw * 0.7).toFixed(1) + '" height="' + bh.toFixed(1) + '" rx="4" fill="' + r.color + '"></rect>';
    }).join("");
    const svg = '<svg viewBox="0 0 240 190" style="width:52%;height:100%">' + bars + "</svg>";
    const legend = '<div class="ss-chart-legend">' + rows.map((r) =>
      '<div class="ss-legend-row"><span class="ss-legend-dot" style="background:' + r.color + '"></span><span>' + escapeHtml(r.label) + ": " + r.value + "</span></div>"
    ).join("") + "</div>";
    return titleHtml + '<div class="ss-chart-wrap">' + svg + legend + "</div>";
  }

  let angle = -Math.PI / 2;
  const cx = 100, cy = 100, r = 82;
  const slices = rows.map((row) => {
    const ratio = row.value / total;
    if (ratio >= 0.9999) {
      return '<circle cx="' + cx + '" cy="' + cy + '" r="' + r + '" fill="' + row.color + '"></circle>';
    }
    if (ratio <= 0) return "";
    const nextAngle = angle + ratio * Math.PI * 2;
    const x1 = cx + r * Math.cos(angle);
    const y1 = cy + r * Math.sin(angle);
    const x2 = cx + r * Math.cos(nextAngle);
    const y2 = cy + r * Math.sin(nextAngle);
    const largeArc = ratio > 0.5 ? 1 : 0;
    angle = nextAngle;
    return '<path d="M ' + cx + " " + cy + " L " + x1.toFixed(2) + " " + y1.toFixed(2) +
      " A " + r + " " + r + " 0 " + largeArc + " 1 " + x2.toFixed(2) + " " + y2.toFixed(2) + ' Z" fill="' + row.color + '"></path>';
  }).join("");
  const donutHole = isDonut ? '<circle cx="100" cy="100" r="44" fill="#ffffff"></circle>' : "";
  const svg = '<svg viewBox="0 0 200 200" style="width:48%;height:100%">' + slices + donutHole + "</svg>";
  const legend = '<div class="ss-chart-legend">' + rows.map((row) => {
    const pct = ((row.value / total) * 100).toFixed(1);
    return '<div class="ss-legend-row"><span class="ss-legend-dot" style="background:' + row.color +
      '"></span><span>' + escapeHtml(row.label) + " (" + pct + "%)</span></div>";
  }).join("") + "</div>";
  return titleHtml + '<div class="ss-chart-wrap">' + svg + legend + "</div>";
}

function applyElementStyles(node, el) {
  node.style.left = el.x + "%";
  node.style.top = el.y + "%";
  node.style.width = el.w + "%";
  node.style.height = el.h + "%";
  const st = el.style || {};
  if (st.fontSize) node.style.fontSize = String(st.fontSize);
  if (st.color && isSafeCssColor(st.color)) node.style.color = st.color;
  if (st.bgColor && isSafeCssColor(st.bgColor)) node.style.backgroundColor = st.bgColor;
  if (st.borderColor && isSafeCssColor(st.borderColor)) node.style.border = "1px solid " + st.borderColor;
  if (st.textAlign) node.style.textAlign = st.textAlign;
  if (st.fontWeight) node.style.fontWeight = st.fontWeight;
  if (st.borderRadius) node.style.borderRadius = st.borderRadius;
}

function createResizeHandle() {
  const handle = document.createElement("div");
  handle.className = "ss-resize-handle";
  handle.dataset.resize = "1";
  return handle;
}

function renderElementContent(node, el) {
  if (el.kind === "heading") {
    node.classList.add("ss-el-heading");
    if (!el.style.fontSize) node.style.fontSize = "44px";
    node.innerHTML = formatRichText(el.content || "");
  } else if (el.kind === "callout") {
    node.classList.add("ss-el-callout");
    if (!el.style.fontSize) node.style.fontSize = "22px";
    node.innerHTML = formatRichText(el.content || "");
  } else if (el.kind === "bullets") {
    node.classList.add("ss-el-bullets");
    if (!el.style.fontSize) node.style.fontSize = "24px";
    const lis = (el.items || []).map((it) => "<li>" + formatRichText(it) + "</li>").join("");
    node.innerHTML = "<ul>" + lis + "</ul>";
  } else if (el.kind === "code") {
    node.classList.add("ss-el-code");
    const lang = el.language ? '<div class="ss-el-code-lang">' + escapeHtml(el.language) + "</div>" : "";
    node.innerHTML = lang + "<pre><code>" + escapeHtml(el.content || "") + "</code></pre>";
  } else if (el.kind === "chart") {
    node.classList.add("ss-el-chart");
    node.innerHTML = buildChartMarkup(el);
  } else if (el.kind === "svg") {
    node.classList.add("ss-el-svg");
    const safeSvg = sanitizeSvg(el.svgContent);
    node.innerHTML = safeSvg
      ? '<div class="ss-svg-box">' + safeSvg + "</div>"
      : '<div class="ss-placeholder">SVG未設定 (右パネルでsvgContentを入力)</div>';
  } else if (el.kind === "image") {
    node.classList.add("ss-el-image");
    const safeSvg = sanitizeSvg(el.svgContent);
    if (isSafeMediaUrl(el.src)) {
      const img = document.createElement("img");
      img.src = el.src;
      img.alt = el.alt || "";
      img.style.objectFit = el.fit === "cover" ? "cover" : "contain";
      img.onerror = () => {
        node.innerHTML = safeSvg
          ? '<div class="ss-svg-box">' + safeSvg + "</div>"
          : '<div class="ss-placeholder">画像読込エラー / SVG未設定</div>';
        node.appendChild(createResizeHandle());
      };
      node.appendChild(img);
    } else if (safeSvg) {
      node.innerHTML = '<div class="ss-svg-box">' + safeSvg + "</div>";
    } else {
      node.innerHTML = '<div class="ss-placeholder">画像パス未設定 (アップロードまたはSVG生成可)</div>';
    }
  } else {
    node.classList.add("ss-el-text");
    if (!el.style.fontSize) node.style.fontSize = "24px";
    node.innerHTML = formatRichText(el.content || "");
  }
}

function isFullscreenActive() {
  return Boolean(document.fullscreenElement || document.webkitFullscreenElement);
}

function isPresentationFullscreen() {
  if (isFullscreenActive()) return true;
  return Boolean(
    state.mode === "present" &&
    window.matchMedia &&
    window.matchMedia("(display-mode: fullscreen)").matches
  );
}

function fitCanvas() {
  const rect = dom.viewport.getBoundingClientRect();
  const pad = isPresentationFullscreen() ? 0 : 24;
  const availW = Math.max(200, rect.width - pad);
  const availH = Math.max(150, rect.height - pad);
  const scale = Math.min(availW / CANVAS_W, availH / CANVAS_H);
  dom.canvas.style.transform = "scale(" + scale.toFixed(4) + ")";
}

function getCurrentSlide() {
  if (state.currentIndex >= state.data.slides.length) state.currentIndex = state.data.slides.length - 1;
  if (state.currentIndex < 0) state.currentIndex = 0;
  return state.data.slides[state.currentIndex];
}

function renderStage() {
  const slide = getCurrentSlide();
  dom.canvas.style.background = slide.bgGradient || slide.bgColor || state.data.theme.backgroundColor || "#ffffff";
  dom.canvas.style.color = state.data.theme.textColor || "#0f172a";
  dom.bgSvgLayer.innerHTML = sanitizeSvg(slide.bgSvg || "");
  dom.elementsLayer.innerHTML = "";
  for (const el of slide.elements) {
    const node = document.createElement("div");
    node.className = "ss-el" + (el.id === state.selectedElementId ? " selected" : "");
    node.dataset.elId = el.id;
    applyElementStyles(node, el);
    renderElementContent(node, el);
    node.appendChild(createResizeHandle());
    dom.elementsLayer.appendChild(node);
  }
  dom.notesContent.textContent = slide.notes || "(発表者ノートはありません)";
  const total = state.data.slides.length;
  dom.pageIndicator.textContent = (state.currentIndex + 1) + " / " + total;
  dom.progressBar.style.width = (((state.currentIndex + 1) / Math.max(1, total)) * 100).toFixed(1) + "%";
  fitCanvas();
}

function renderSlideList() {
  dom.slideList.innerHTML = "";
  state.data.slides.forEach((s, idx) => {
    const item = document.createElement("div");
    item.className = "ss-slide-item" + (idx === state.currentIndex ? " active" : "");
    item.innerHTML = '<div class="ss-slide-item-title"><span class="ss-slide-item-num">' + (idx + 1) + ".</span>" + escapeHtml(s.title) + "</div>";
    item.onclick = () => {
      state.currentIndex = idx;
      state.selectedElementId = null;
      renderAll();
    };
    dom.slideList.appendChild(item);
  });
}

function updateTopbar() {
  dom.deckTitle.textContent = state.data.meta.title || "Presentation";
  dom.app.className = "ss-app " + (state.mode === "edit" ? "mode-edit" : "mode-present") + (isFullscreenActive() ? " is-fullscreen" : "");
  dom.sidebarLeft.classList.toggle("drawer-open", state.drawerOpen);
  dom.notesDrawer.classList.toggle("visible", state.notesOpen);
  dom.btnModeToggle.textContent = state.mode === "edit" ? "閲覧モードへ" : "編集モードへ";
  dom.btnModeToggle.classList.toggle("active", state.mode === "edit");
  dom.btnAutoSave.textContent = "自動保存: " + (state.autoSave ? "ON" : "OFF");
  dom.btnAutoSave.classList.toggle("active", state.autoSave);
  dom.saveStatus.className = "ss-badge " + (state.dirty ? "dirty" : "saved");
  dom.saveStatus.textContent = state.dirty ? "未保存変更あり" : (state.fileHandle ? "JSON連携保存済" : state.sourceLabel);
}

function renderAll() {
  updateTopbar();
  renderSlideList();
  renderStage();
  if (typeof renderInspector === "function") renderInspector();
}

function handleFullscreenChange() {
  updateTopbar();
  fitCanvas();
  // 全画面遷移直後のレイアウト確定後に再計算してフィット崩れを防ぐ
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(fitCanvas);
  }
}

document.addEventListener("fullscreenchange", handleFullscreenChange);
document.addEventListener("webkitfullscreenchange", handleFullscreenChange);
if (window.matchMedia) {
  const fsMediaQuery = window.matchMedia("(display-mode: fullscreen)");
  if (typeof fsMediaQuery.addEventListener === "function") {
    fsMediaQuery.addEventListener("change", handleFullscreenChange);
  } else if (typeof fsMediaQuery.addListener === "function") {
    fsMediaQuery.addListener(handleFullscreenChange);
  }
}
"""
