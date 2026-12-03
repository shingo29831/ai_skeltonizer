"""Module: @role: スライド編集・要素操作・JSON読込保存・自動保存・ローカルフォールバック用JavaScript定数を提供する。"""

SLIDE_STUDIO_SCRIPT_EDITOR: str = r"""
const STORAGE_KEY = "aiskel_slide_studio_draft:" + (window.location.pathname || "default");

function serializeJson() {
  state.data.meta.updatedAt = new Date().toISOString();
  return JSON.stringify(state.data, null, 2) + "\n";
}

function cancelScheduledSave() {
  if (state.saveTimer) {
    clearTimeout(state.saveTimer);
    state.saveTimer = null;
  }
}

function isValidSlidesPayload(parsed) {
  return Boolean(
    parsed &&
    typeof parsed === "object" &&
    !Array.isArray(parsed) &&
    Array.isArray(parsed.slides) &&
    parsed.slides.length > 0
  );
}

function showBanner(msg, showRestoreDraft) {
  dom.bannerMsg.textContent = msg;
  const restoreBtn = document.getElementById("btnRestoreDraft");
  if (restoreBtn) restoreBtn.style.display = showRestoreDraft ? "inline-flex" : "none";
  dom.banner.classList.add("visible");
}

function hideBanner() {
  dom.banner.classList.remove("visible");
}

function saveDraftToLocalStorage() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.data));
  } catch (_) {}
}

async function writeToLinkedFileHandle(interactive) {
  if (!state.fileHandle) return false;
  try {
    let perm = await state.fileHandle.queryPermission({ mode: "readwrite" });
    if (perm !== "granted" && interactive) {
      perm = await state.fileHandle.requestPermission({ mode: "readwrite" });
    }
    if (perm !== "granted") return false;
    const writable = await state.fileHandle.createWritable();
    await writable.write(serializeJson());
    await writable.close();
    state.dirty = false;
    state.sourceLabel = "slides.json自動保存済";
    updateTopbar();
    return true;
  } catch (_) {
    return false;
  }
}

function markDirty() {
  state.dirty = true;
  saveDraftToLocalStorage();
  updateTopbar();
  if (state.autoSave && state.fileHandle) {
    cancelScheduledSave();
    state.saveTimer = setTimeout(() => {
      state.saveTimer = null;
      writeToLinkedFileHandle(false);
    }, 500);
  }
}

function downloadJsonFile() {
  const blob = new Blob([serializeJson()], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "slides.json";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  state.dirty = false;
  state.sourceLabel = "slides.json書出済";
  updateTopbar();
}

async function openJsonWithPicker() {
  if (typeof window.showOpenFilePicker === "function") {
    try {
      const [handle] = await window.showOpenFilePicker({
        types: [{ description: "Slides JSON", accept: { "application/json": [".json"] } }],
        multiple: false,
      });
      const file = await handle.getFile();
      const parsed = JSON.parse(await file.text());
      if (!isValidSlidesPayload(parsed)) {
        showBanner("選択したJSONに有効な slides 配列が含まれていません。", false);
        return;
      }
      cancelScheduledSave();
      state.fileHandle = handle;
      state.data = normalizeData(parsed);
      state.currentIndex = 0;
      state.selectedElementId = null;
      state.dirty = false;
      state.sourceLabel = file.name + " 連携中";
      saveDraftToLocalStorage();
      hideBanner();
      renderAll();
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  dom.fileInputJson.click();
}

async function saveJsonAction() {
  cancelScheduledSave();
  if (state.fileHandle) {
    const ok = await writeToLinkedFileHandle(true);
    if (ok) return;
  }
  if (typeof window.showSaveFilePicker === "function") {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: "slides.json",
        types: [{ description: "Slides JSON", accept: { "application/json": [".json"] } }],
      });
      state.fileHandle = handle;
      await writeToLinkedFileHandle(true);
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  downloadJsonFile();
}

function openJsonModal() {
  dom.jsonTextarea.value = serializeJson();
  dom.jsonError.textContent = "";
  state.jsonModalOpen = true;
  dom.jsonModal.classList.add("visible");
}

function closeJsonModal() {
  state.jsonModalOpen = false;
  dom.jsonModal.classList.remove("visible");
}

function applyJsonModalText() {
  try {
    const parsed = JSON.parse(dom.jsonTextarea.value);
    if (!isValidSlidesPayload(parsed)) {
      dom.jsonError.textContent = "JSON構造エラー: 1件以上の slides 配列を含むJSONオブジェクトが必要です。";
      return;
    }
    cancelScheduledSave();
    state.data = normalizeData(parsed);
    state.currentIndex = 0;
    state.selectedElementId = null;
    markDirty();
    renderAll();
    closeJsonModal();
  } catch (err) {
    dom.jsonError.textContent = "JSON構文エラー: " + (err && err.message ? err.message : err);
  }
}

function addNewElement(kind) {
  const slide = getCurrentSlide();
  const base = { id: uid("el"), kind, x: 10, y: 24, w: 80, h: 24, style: {} };
  if (kind === "heading") {
    base.h = 14;
    base.content = "[b]見出しテキスト[/b]";
  } else if (kind === "bullets") {
    base.h = 40;
    base.items = ["[b]ポイント1[/b]: 詳細", "ポイント2: 詳細"];
  } else if (kind === "chart") {
    base.w = 50;
    base.h = 52;
    base.title = "比率円グラフ";
    base.chartType = "pie";
    base.data = [
      { label: "項目A", value: 45, color: "#2563eb" },
      { label: "項目B", value: 35, color: "#0ea5e9" },
      { label: "項目C", value: 20, color: "#10b981" },
    ];
  } else if (kind === "svg") {
    base.w = 42;
    base.h = 44;
    base.svgContent = '<svg viewBox="0 0 200 120" xmlns="http://www.w3.org/2000/svg"><rect x="10" y="10" width="180" height="100" rx="14" fill="#e0f2fe" stroke="#0284c7" stroke-width="3"/><text x="100" y="66" text-anchor="middle" font-size="20" fill="#0369a1" font-weight="bold">SVG Graphic</text></svg>';
  } else if (kind === "image") {
    base.w = 42;
    base.h = 44;
    base.src = "";
    base.alt = "Image";
    base.fit = "contain";
  } else if (kind === "code") {
    base.h = 36;
    base.language = "python";
    base.content = 'def hello():\n    return "Hello Slide Studio"';
  } else if (kind === "callout") {
    base.h = 18;
    base.content = "[mark]注目ポイント[/mark]をここに記述します。";
  } else {
    base.content = "テキストを入力してください（[b]太字[/b], [color:#2563eb]色指定[/color]対応）";
  }
  slide.elements.push(base);
  state.selectedElementId = base.id;
  markDirty();
  renderAll();
}

function renderInspector() {
  if (state.mode !== "edit") return;
  const slide = getCurrentSlide();
  const el = slide.elements.find((item) => item.id === state.selectedElementId) || null;
  let html = "";
  html += '<div class="ss-form-group"><div class="ss-label">スライド設定</div>' +
    '<input id="inpSlideTitle" class="ss-input" placeholder="スライドタイトル" value="' + escapeHtml(slide.title) + '">' +
    '<div class="ss-grid-2"><div><span class="ss-label">背景色</span><input id="inpSlideBg" class="ss-input" value="' + escapeHtml(slide.bgColor) + '"></div>' +
    '<div><span class="ss-label">タイトル文字</span><input id="inpDeckTitle" class="ss-input" value="' + escapeHtml(state.data.meta.title) + '"></div></div>' +
    '<span class="ss-label">背景SVG (bgSvg)</span>' +
    '<textarea id="inpSlideBgSvg" class="ss-textarea" placeholder="<svg viewBox=...>...</svg>">' + escapeHtml(slide.bgSvg || "") + "</textarea>" +
    '<span class="ss-label">発表者ノート</span>' +
    '<textarea id="inpSlideNotes" class="ss-textarea" style="min-height:52px">' + escapeHtml(slide.notes || "") + "</textarea></div>";

  html += '<div class="ss-form-group"><div class="ss-label">要素追加</div><div class="ss-row">' +
    '<button class="ss-btn sm" data-add-el="heading">+見出し</button>' +
    '<button class="ss-btn sm" data-add-el="text">+本文</button>' +
    '<button class="ss-btn sm" data-add-el="bullets">+箇条書き</button>' +
    '<button class="ss-btn sm" data-add-el="callout">+強調</button>' +
    '<button class="ss-btn sm" data-add-el="chart">+円グラフ</button>' +
    '<button class="ss-btn sm" data-add-el="image">+画像</button>' +
    '<button class="ss-btn sm" data-add-el="svg">+SVG</button>' +
    '<button class="ss-btn sm" data-add-el="code">+コード</button></div></div>';

  if (el) {
    html += '<div class="ss-form-group"><div class="ss-row" style="justify-content:space-between">' +
      '<span class="ss-label" style="margin:0">選択要素 (' + escapeHtml(el.kind) + ")</span>" +
      '<button id="btnDeleteEl" class="ss-btn sm danger">要素削除</button></div>' +
      '<div class="ss-grid-4">' +
      '<div><span class="ss-label">X%</span><input id="inpElX" type="number" class="ss-input" value="' + el.x + '"></div>' +
      '<div><span class="ss-label">Y%</span><input id="inpElY" type="number" class="ss-input" value="' + el.y + '"></div>' +
      '<div><span class="ss-label">W%</span><input id="inpElW" type="number" class="ss-input" value="' + el.w + '"></div>' +
      '<div><span class="ss-label">H%</span><input id="inpElH" type="number" class="ss-input" value="' + el.h + '"></div></div>' +
      '<div class="ss-grid-2"><div><span class="ss-label">文字サイズ</span><input id="inpElFont" class="ss-input" placeholder="24px" value="' + escapeHtml(el.style.fontSize || "") + '"></div>' +
      '<div><span class="ss-label">文字色</span><input id="inpElColor" class="ss-input" placeholder="#0f172a" value="' + escapeHtml(el.style.color || "") + '"></div></div>';

    if (el.kind === "bullets") {
      html += '<span class="ss-label">箇条書き (1行1項目・装飾タグ可)</span>' +
        '<textarea id="inpElBullets" class="ss-textarea">' + escapeHtml((el.items || []).join("\n")) + "</textarea>";
    } else if (el.kind === "chart") {
      html += '<span class="ss-label">グラフタイトル</span><input id="inpChartTitle" class="ss-input" value="' + escapeHtml(el.title || "") + '">' +
        '<span class="ss-label">種別</span><select id="inpChartType" class="ss-select">' +
        '<option value="pie"' + (el.chartType === "pie" ? " selected" : "") + '>円グラフ (pie)</option>' +
        '<option value="donut"' + (el.chartType === "donut" ? " selected" : "") + '>ドーナツ (donut)</option>' +
        '<option value="bar"' + (el.chartType === "bar" ? " selected" : "") + ">棒グラフ (bar)</option></select>" +
        '<span class="ss-label">データJSON ([{label,value,color}])</span>' +
        '<textarea id="inpChartData" class="ss-textarea">' + escapeHtml(JSON.stringify(el.data || [], null, 2)) + "</textarea>";
    } else if (el.kind === "image") {
      html += '<span class="ss-label">画像パス / URL</span><input id="inpImgSrc" class="ss-input" value="' + escapeHtml(el.src || "") + '">' +
        '<div class="ss-row"><button id="btnUploadImg" class="ss-btn sm">画像アップロード</button></div>' +
        '<span class="ss-label">未指定時フォールバックSVG (svgContent)</span>' +
        '<textarea id="inpElSvg" class="ss-textarea">' + escapeHtml(el.svgContent || "") + "</textarea>";
    } else if (el.kind === "svg") {
      html += '<span class="ss-label">SVGコード (svgContent)</span>' +
        '<textarea id="inpElSvg" class="ss-textarea" style="min-height:140px">' + escapeHtml(el.svgContent || "") + "</textarea>";
    } else {
      html += '<span class="ss-label">テキスト (装飾: [b] [i] [code] [mark] [color:#hex])</span>' +
        '<textarea id="inpElContent" class="ss-textarea" style="min-height:110px">' + escapeHtml(el.content || "") + "</textarea>";
    }
    html += "</div>";
  }
  dom.inspector.innerHTML = html;
  bindInspectorEvents(slide, el);
}

function bindInspectorEvents(slide, el) {
  const bindVal = (id, fn) => {
    const node = document.getElementById(id);
    if (node) node.oninput = () => { fn(node.value); markDirty(); renderStage(); renderSlideList(); };
  };
  bindVal("inpSlideTitle", (v) => { slide.title = v; });
  bindVal("inpSlideBg", (v) => { slide.bgColor = v; });
  bindVal("inpDeckTitle", (v) => { state.data.meta.title = v; updateTopbar(); });
  bindVal("inpSlideBgSvg", (v) => { slide.bgSvg = v; });
  bindVal("inpSlideNotes", (v) => { slide.notes = v; });
  dom.inspector.querySelectorAll("[data-add-el]").forEach((btn) => {
    btn.onclick = () => addNewElement(btn.dataset.addEl);
  });
  if (!el) return;
  const delBtn = document.getElementById("btnDeleteEl");
  if (delBtn) delBtn.onclick = () => {
    slide.elements = slide.elements.filter((item) => item.id !== el.id);
    state.selectedElementId = null;
    markDirty();
    renderAll();
  };
  bindVal("inpElX", (v) => { const n = Number(v); el.x = Number.isFinite(n) ? n : 0; });
  bindVal("inpElY", (v) => { const n = Number(v); el.y = Number.isFinite(n) ? n : 0; });
  bindVal("inpElW", (v) => { const n = Number(v); el.w = Number.isFinite(n) ? Math.max(4, n) : 10; });
  bindVal("inpElH", (v) => { const n = Number(v); el.h = Number.isFinite(n) ? Math.max(4, n) : 10; });
  bindVal("inpElFont", (v) => { el.style.fontSize = v; });
  bindVal("inpElColor", (v) => { el.style.color = v; });
  bindVal("inpElContent", (v) => { el.content = v; });
  bindVal("inpElBullets", (v) => { el.items = v.split(/\r?\n/); });
  bindVal("inpElSvg", (v) => { el.svgContent = v; });
  bindVal("inpImgSrc", (v) => { el.src = v; });
  bindVal("inpChartTitle", (v) => { el.title = v; });
  const chartType = document.getElementById("inpChartType");
  if (chartType) chartType.onchange = () => { el.chartType = chartType.value; markDirty(); renderStage(); };
  const chartData = document.getElementById("inpChartData");
  if (chartData) chartData.oninput = () => {
    try {
      const parsed = JSON.parse(chartData.value);
      if (Array.isArray(parsed)) {
        el.data = parsed;
        markDirty();
        renderStage();
      }
    } catch (_) {}
  };
  const uploadBtn = document.getElementById("btnUploadImg");
  if (uploadBtn) uploadBtn.onclick = () => dom.fileInputImage.click();
}

function setupStagePointerInteractions() {
  dom.elementsLayer.addEventListener("pointerdown", (ev) => {
    if (state.mode !== "edit") return;
    const elNode = ev.target.closest(".ss-el");
    if (!elNode) {
      state.selectedElementId = null;
      renderAll();
      return;
    }
    const slide = getCurrentSlide();
    const el = slide.elements.find((item) => item.id === elNode.dataset.elId);
    if (!el) return;
    state.selectedElementId = el.id;
    const isResize = Boolean(ev.target.dataset.resize);
    const rect = dom.canvas.getBoundingClientRect();
    state.dragState = {
      el,
      isResize,
      moved: false,
      startX: ev.clientX,
      startY: ev.clientY,
      origX: el.x,
      origY: el.y,
      origW: el.w,
      origH: el.h,
      scaleX: rect.width / 100,
      scaleY: rect.height / 100,
    };
    renderAll();
  });

  window.addEventListener("pointermove", (ev) => {
    if (!state.dragState) return;
    const d = state.dragState;
    const dxPct = (ev.clientX - d.startX) / Math.max(1, d.scaleX);
    const dyPct = (ev.clientY - d.startY) / Math.max(1, d.scaleY);
    if (d.isResize) {
      const nextW = Math.max(6, Math.min(100 - d.el.x, Math.round((d.origW + dxPct) * 10) / 10));
      const nextH = Math.max(6, Math.min(100 - d.el.y, Math.round((d.origH + dyPct) * 10) / 10));
      if (nextW !== d.el.w || nextH !== d.el.h) d.moved = true;
      d.el.w = nextW;
      d.el.h = nextH;
    } else {
      const nextX = Math.max(0, Math.min(100 - d.el.w, Math.round((d.origX + dxPct) * 10) / 10));
      const nextY = Math.max(0, Math.min(100 - d.el.h, Math.round((d.origY + dyPct) * 10) / 10));
      if (nextX !== d.el.x || nextY !== d.el.y) d.moved = true;
      d.el.x = nextX;
      d.el.y = nextY;
    }
    if (d.moved) renderStage();
  });

  const finishDrag = () => {
    if (!state.dragState) return;
    const wasMoved = state.dragState.moved;
    state.dragState = null;
    if (wasMoved) {
      markDirty();
      renderInspector();
    }
  };
  window.addEventListener("pointerup", finishDrag);
  window.addEventListener("pointercancel", () => { state.dragState = null; });
}

function goSlide(delta) {
  const next = Math.max(0, Math.min(state.data.slides.length - 1, state.currentIndex + delta));
  if (next !== state.currentIndex) {
    state.currentIndex = next;
    state.selectedElementId = null;
    renderAll();
  }
}

function setupControls() {
  document.getElementById("btnPrev").onclick = () => goSlide(-1);
  document.getElementById("btnNext").onclick = () => goSlide(1);
  document.getElementById("btnDrawer").onclick = () => { state.drawerOpen = !state.drawerOpen; updateTopbar(); };
  document.getElementById("btnNotes").onclick = () => { state.notesOpen = !state.notesOpen; updateTopbar(); };
  document.getElementById("btnFullscreen").onclick = () => {
    if (!document.fullscreenElement) dom.app.requestFullscreen && dom.app.requestFullscreen();
    else document.exitFullscreen && document.exitFullscreen();
  };
  dom.btnModeToggle.onclick = () => {
    state.mode = state.mode === "edit" ? "present" : "edit";
    renderAll();
  };
  dom.btnAutoSave.onclick = () => { state.autoSave = !state.autoSave; updateTopbar(); };
  document.getElementById("btnOpenJson").onclick = openJsonWithPicker;
  document.getElementById("btnSaveJson").onclick = saveJsonAction;
  document.getElementById("btnDownloadJson").onclick = downloadJsonFile;
  document.getElementById("btnJsonModal").onclick = openJsonModal;
  document.getElementById("btnJsonClose").onclick = closeJsonModal;
  document.getElementById("btnJsonCopy").onclick = () => navigator.clipboard && navigator.clipboard.writeText(dom.jsonTextarea.value);
  document.getElementById("btnJsonApply").onclick = applyJsonModalText;
  document.getElementById("btnBannerOpenJson").onclick = openJsonWithPicker;
  document.getElementById("btnBannerClose").onclick = hideBanner;
  document.getElementById("btnRestoreDraft").onclick = () => {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (!isValidSlidesPayload(parsed)) return;
        cancelScheduledSave();
        state.data = normalizeData(parsed);
        state.currentIndex = 0;
        state.selectedElementId = null;
        state.sourceLabel = "ローカル下書き復元";
        hideBanner();
        renderAll();
      }
    } catch (_) {}
  };
  document.getElementById("btnAddSlide").onclick = () => {
    state.data.slides.splice(state.currentIndex + 1, 0, {
      id: uid("slide"),
      title: "New Slide " + (state.data.slides.length + 1),
      layout: "free",
      bgColor: state.data.theme.backgroundColor || "#ffffff",
      bgGradient: "",
      bgSvg: "",
      notes: "",
      elements: [{ id: uid("el"), kind: "heading", x: 6, y: 8, w: 88, h: 12, content: "新しいスライド", style: {} }],
    });
    state.currentIndex += 1;
    state.selectedElementId = null;
    markDirty();
    renderAll();
  };
  document.getElementById("btnDelSlide").onclick = () => {
    if (state.data.slides.length <= 1) return;
    state.data.slides.splice(state.currentIndex, 1);
    state.currentIndex = Math.max(0, state.currentIndex - 1);
    state.selectedElementId = null;
    markDirty();
    renderAll();
  };

  dom.fileInputJson.onchange = async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (!isValidSlidesPayload(parsed)) {
        showBanner("選択したJSONに有効な slides 配列が含まれていません。", false);
        dom.fileInputJson.value = "";
        return;
      }
      cancelScheduledSave();
      state.data = normalizeData(parsed);
      state.fileHandle = null;
      state.currentIndex = 0;
      state.selectedElementId = null;
      state.dirty = false;
      state.sourceLabel = file.name + " 読込済";
      saveDraftToLocalStorage();
      hideBanner();
      renderAll();
    } catch (_) {
      showBanner("JSONファイルの読み込みに失敗しました。", false);
    }
    dom.fileInputJson.value = "";
  };

  dom.fileInputImage.onchange = (ev) => {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const slide = getCurrentSlide();
    const el = slide.elements.find((item) => item.id === state.selectedElementId);
    if (!el) return;
    const reader = new FileReader();
    reader.onload = () => {
      el.src = String(reader.result || "");
      markDirty();
      renderAll();
    };
    reader.readAsDataURL(file);
    dom.fileInputImage.value = "";
  };

  window.addEventListener("keydown", (ev) => {
    if (state.jsonModalOpen) {
      if (ev.key === "Escape") closeJsonModal();
      return;
    }
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const tag = (ev.target && ev.target.tagName || "").toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (ev.key === "ArrowRight" || ev.key === "PageDown" || (state.mode === "present" && ev.key === " ")) {
      ev.preventDefault();
      goSlide(1);
    } else if (ev.key === "ArrowLeft" || ev.key === "PageUp") {
      ev.preventDefault();
      goSlide(-1);
    } else if (ev.key === "e" || ev.key === "E") {
      state.mode = state.mode === "edit" ? "present" : "edit";
      renderAll();
    } else if (ev.key === "f" || ev.key === "F") {
      if (!document.fullscreenElement) dom.app.requestFullscreen && dom.app.requestFullscreen();
    }
  });
  window.addEventListener("resize", fitCanvas);
}

async function init() {
  setupControls();
  setupStagePointerInteractions();
  const params = new URLSearchParams(window.location.search);
  if (params.get("mode") === "edit") state.mode = "edit";
  const targetUrl = params.get("data") || DEFAULT_JSON_URL;
  let hasDraft = false;
  try { hasDraft = Boolean(localStorage.getItem(STORAGE_KEY)); } catch (_) {}

  try {
    const resp = await fetch(targetUrl, { cache: "no-store" });
    if (!resp.ok) throw new Error("HTTP " + resp.status);
    const parsed = await resp.json();
    state.data = normalizeData(parsed);
    state.sourceLabel = targetUrl + " 読込済";
    if (hasDraft) {
      showBanner("ローカル保存された編集下書きがあります。必要に応じて復元してください。", true);
    }
  } catch (_) {
    let loadedDraft = false;
    if (hasDraft) {
      try {
        const draftParsed = JSON.parse(localStorage.getItem(STORAGE_KEY));
        if (isValidSlidesPayload(draftParsed)) {
          state.data = normalizeData(draftParsed);
          state.sourceLabel = "ローカル保存キャッシュ";
          loadedDraft = true;
        }
      } catch (_) {}
    }
    showBanner(
      loadedDraft
        ? "ローカル閲覧モード: slides.json を自動取得できないためキャッシュを表示しています。"
        : "ローカル閲覧モード: fetch('./slides.json') に失敗しました。「slides.jsonを開く」からファイルを選択してください。",
      false
    );
  }
  renderAll();
}

init();
"""
