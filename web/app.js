/* Taste Engine SPA — no deps. Auth'd fetch everywhere. */
"use strict";
try { const _k = "tv-debug-log"; const _a = JSON.parse(localStorage.getItem(_k) || "[]"); _a.push({ t: Date.now(), e: "script-top", href: location.href }); localStorage.setItem(_k, JSON.stringify(_a.slice(-50))); } catch (_) {}

const $ = (id) => document.getElementById(id);
const AUTH_KEY = "tv-auth";
const SERVER_KEY = "tv-server";

let state = {
  creds: null,
  filter: { kind: "", hue: "", source: "", tag: "", palette: "" },
  sort: "random",
  offset: 0,
  query: "",
  mode: "auto",
  loading: false,
  hasMore: true,
  seed: Math.floor(Math.random() * 1e9),
};
const bulkSelected = new Set();
const BULK_MAX = 200;
let bulkRangeAnchor = null; // shift-click range start (card element)
let lastMeta = null;

function serverBase() {
  return localStorage.getItem(SERVER_KEY) || "";
}

function authHeader() {
  if (!state.creds) return {};
  return { Authorization: "Basic " + btoa(state.creds.user + ":" + state.creds.pass) };
}

async function api(path, opts = {}) {
  opts.headers = Object.assign(authHeader(), opts.headers || {});
  if (opts.body && !(opts.body instanceof FormData)) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(opts.body);
  }
  const res = await fetch(serverBase() + path, opts);
  if (res.status === 401) {
    showLogin();
    throw new Error("auth required");
  }
  if (!res.ok) {
    let detail = res.statusText;
    try { detail = (await res.json()).detail || detail; } catch (e) {}
    throw new Error(detail);
  }
  return res.json();
}

/* ---------- media with auth → object URLs ---------- */
const blobCache = new Map();

const BLOB_CACHE_MAX = 240;
function mediaUrl(name) {
  if (!name) return "";
  if (name.startsWith("http")) return name;
  return serverBase() + "/media/" + encodeURIComponent(name);
}
function evictBlobCache() {
  while (blobCache.size > BLOB_CACHE_MAX) {
    const oldest = blobCache.keys().next().value;
    const url = blobCache.get(oldest);
    blobCache.delete(oldest);
    if (url) URL.revokeObjectURL(url);
  }
}
async function authedBlob(name) {
  if (blobCache.has(name)) {
    const hit = blobCache.get(name);
    blobCache.delete(name);
    blobCache.set(name, hit);
    return hit;
  }
  const res = await fetch(mediaUrl(name), { headers: authHeader() });
  if (!res.ok) throw new Error("media " + res.status);
  const url = URL.createObjectURL(await res.blob());
  blobCache.set(name, url);
  evictBlobCache();
  return url;
}
function clearBlobCache() {
  for (const u of blobCache.values()) URL.revokeObjectURL(u);
  blobCache.clear();
}

/* ---------- screens ---------- */
function showLogin() {
  $("main").classList.add("hidden");
  $("login").classList.remove("hidden");
}
function showMain() {
  $("login").classList.add("hidden");
  $("main").classList.remove("hidden");
  syncTopbarVar();
}

/* ---------- login ---------- */
$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const user = $("login-user").value.trim();
  const pass = $("login-pass").value;
  state.creds = { user, pass };
  $("login-error").classList.add("hidden");
  try {
    const meta = await api("/api/meta");
    state.creds = { user, pass };
    localStorage.setItem(AUTH_KEY, JSON.stringify(state.creds));
    const settingsUser = $("settings-username");
    if (settingsUser) settingsUser.textContent = user;
    showMain();
    hydrateMeta(meta);
    await loadServerSettings();
    syncSortUI();
    await refresh({ replace: true });
    if (!new URLSearchParams(location.search).get("saved")) restoreView();
    clearBootPending();
  } catch (err) {
    state.creds = null;
    $("login-error").textContent = "wrong credentials: " + err.message;
    $("login-error").classList.remove("hidden");
  }
});

/* ---------- quick note composer (inline card) ---------- */
const noteFiles = [];
let noteRecorder = null;
let noteRecordChunks = [];
let noteRecordStartedAt = 0;
let noteRecordTimer = null;
let noteRecordStopResolve = null;
let noteDiscardRecording = false;

const NOTE_MIC_ICON = '<svg viewBox="0 0 24 24"><rect x="9" y="2" width="6" height="13" rx="3"/><path d="M5 10a7 7 0 0 0 14 0"/><line x1="12" y1="17" x2="12" y2="22"/><line x1="8" y1="22" x2="16" y2="22"/></svg>';
const NOTE_ATTACH_ICON = '<svg viewBox="0 0 24 24"><path d="M12 16V4"/><polyline points="8 8 12 4 16 8"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/></svg>';

function quickNoteHtml() {
  return `<div class="card card-note" data-note-composer="">
    <div class="note-tag">quick note</div>
    <textarea id="note-text" class="note-textarea" rows="1" placeholder="start typing here…" autocomplete="off" spellcheck="false"></textarea>
    <div id="note-attachments" class="note-attachments"></div>
    <div class="note-actions">
      <button id="note-attach" type="button" class="note-icon note-icon-attach" title="attach a file" aria-label="attach a file"><span class="ic">${NOTE_ATTACH_ICON}</span><span class="nl">attach</span></button>
      <input id="note-files" type="file" multiple accept="*/*" hidden>
      <button id="note-record" type="button" class="note-icon note-icon-attach" data-ic="voice" title="record a voice note" aria-label="record a voice note"><span class="ic">${NOTE_MIC_ICON}</span><span class="nl">voice</span></button>
      <span id="note-record-status" class="note-record-status" aria-live="polite"></span>
      <span class="note-hint">ctrl + enter to save</span>
    </div>
    <p id="note-status" class="import-status" aria-live="polite"></p>
  </div>`;
}

function installQuickNote() {
  const grid = $("grid");
  if (!grid || grid.querySelector(".card-note")) return;
  grid.insertAdjacentHTML("afterbegin", quickNoteHtml());
  wireQuickNote();
}

function wireQuickNote() {
  const text = $("note-text");
  const attach = $("note-attach");
  const files = $("note-files");
  const record = $("note-record");
  const card = document.querySelector(".card-note");
  if (!text || !files || !record || !card) return;
  if (attach) attach.addEventListener("click", () => files.click());
  files.addEventListener("change", (e) => { addNoteFiles(e.target.files); e.target.value = ""; });
  text.addEventListener("paste", (e) => {
    const pasted = [...(e.clipboardData?.items || [])].filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter(Boolean);
    if (pasted.length) { e.preventDefault(); addNoteFiles(pasted); }
  });
  text.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); submitQuickNote(); return; }
  });
  text.addEventListener("input", () => {
    text.rows = Math.min(8, Math.max(1, text.value.split("\n").length));
    requestAnimationFrame(masonry);
  });
  record.addEventListener("click", () => {
    if (noteRecorder && noteRecorder.state === "recording") stopNoteRecording();
    else startNoteRecording();
  });
  card.addEventListener("dragover", (e) => { if (e.dataTransfer?.files?.length) e.preventDefault(); });
  card.addEventListener("drop", (e) => {
    if (!e.dataTransfer?.files?.length) return;
    e.preventDefault();
    addNoteFiles(e.dataTransfer.files);
  });
  card.addEventListener("click", (e) => {
    if (e.target.closest("button, input, textarea, a")) return;
    text.focus();
  });
}

function clearQuickNote() {
  if (noteRecorder && noteRecorder.state === "recording") {
    noteDiscardRecording = true;
    stopNoteRecording();
  }
  const text = $("note-text");
  if (text) { text.value = ""; text.rows = 1; }
  noteFiles.splice(0, noteFiles.length);
  const att = $("note-attachments");
  if (att) att.innerHTML = "";
  const st = $("note-status");
  if (st) { st.textContent = ""; st.className = "import-status"; }
  const rs = $("note-record-status");
  if (rs) rs.textContent = "";
}
function noteFileLabel(file) {
  const size = file.size < 1024 * 1024 ? `${Math.max(1, Math.round(file.size / 1024))} KB` : `${(file.size / 1024 / 1024).toFixed(1)} MB`;
  return `${file.name || "attachment"} · ${size}`;
}
function renderNoteAttachments() {
  const wrap = $("note-attachments");
  wrap.innerHTML = noteFiles.map((file, index) => `
    <div class="note-attachment">
      <span class="note-attachment-kind">${esc((file.type || "file").split("/")[0])}</span>
      <span class="note-attachment-name">${esc(noteFileLabel(file))}</span>
      <button type="button" class="note-attachment-remove" data-index="${index}" title="remove attachment">${ICONS.x}</button>
    </div>`).join("");
  wrap.querySelectorAll(".note-attachment-remove").forEach((button) => button.addEventListener("click", () => {
    noteFiles.splice(Number(button.dataset.index), 1);
    renderNoteAttachments();
  }));
}
function addNoteFiles(files) {
  for (const file of files || []) {
    if (!file || !file.size) continue;
    const duplicate = noteFiles.some((old) => old.name === file.name && old.size === file.size && old.lastModified === file.lastModified);
    if (!duplicate) noteFiles.push(file);
  }
  renderNoteAttachments();
}
function noteRecordTime() {
  const seconds = Math.floor((Date.now() - noteRecordStartedAt) / 1000);
  const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
  const ss = String(seconds % 60).padStart(2, "0");
  return `${mm}:${ss}`;
}
function startNoteRecording() {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    $("note-record-status").textContent = "audio recording is not supported here";
    return;
  }
  navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
    noteRecordChunks = [];
    noteDiscardRecording = false;
    noteRecorder = new MediaRecorder(stream);
    noteRecordStartedAt = Date.now();
    noteRecorder.addEventListener("dataavailable", (event) => { if (event.data.size) noteRecordChunks.push(event.data); });
    noteRecorder.addEventListener("stop", () => {
      stream.getTracks().forEach((track) => track.stop());
      clearInterval(noteRecordTimer);
      const type = noteRecorder.mimeType || "audio/webm";
      const blob = new Blob(noteRecordChunks, { type });
      if (!noteDiscardRecording) {
        addNoteFiles([new File([blob], `note-recording-${new Date().toISOString().replace(/[:.]/g, "-")}.webm`, { type })]);
      }
      noteDiscardRecording = false;
      $("note-record").classList.remove("recording");
      $("note-record").classList.add("record-done");
      $("note-record").innerHTML = `<span class="ic">${NOTE_MIC_ICON}</span>`;
      $("note-record").title = "record a voice note";
      $("note-record-status").textContent = "recording attached";
      if (noteRecordStopResolve) {
        noteRecordStopResolve();
        noteRecordStopResolve = null;
      }
    });
    noteRecorder.start();
    $("note-record").classList.add("recording");
    $("note-record").classList.remove("record-done");
    $("note-record").innerHTML = `<span class="ic">${NOTE_MIC_ICON}</span>`;
    $("note-record").title = "stop recording";
    $("note-record-status").textContent = "00:00";
    noteRecordTimer = setInterval(() => { $("note-record-status").textContent = noteRecordTime(); }, 1000);
  }).catch(() => { $("note-record-status").textContent = "microphone access was denied"; });
}
function stopNoteRecording() {
  if (!noteRecorder || noteRecorder.state !== "recording") return Promise.resolve();
  return new Promise((resolve) => {
    noteRecordStopResolve = resolve;
    noteRecorder.stop();
  });
}
async function submitQuickNote() {
  if (noteRecorder && noteRecorder.state === "recording") await stopNoteRecording();
  const status = $("note-status");
  if (!status) return;
  const text = $("note-text");
  const content = text ? text.value : "";
  if (!content.trim() && !noteFiles.length) {
    status.className = "import-status error";
    status.textContent = "write something or attach a file";
    return;
  }
  status.className = "import-status";
  status.textContent = "saving note…";
  try {
    const body = new FormData();
    body.append("text", content);
    for (const file of noteFiles) body.append("files", file, file.name);
    const result = await api("/api/notes", { method: "POST", body });
    let fresh = null;
    try { fresh = await api("/api/items/" + result.id); } catch (fetchErr) {}
    clearQuickNote();
    status.className = "import-status success";
    status.textContent = "saved";
    try { hydrateMeta(await api("/api/meta")); } catch (metaErr) {}
    if (fresh) {
      const grid = $("grid");
      const composer = document.querySelector(".card-note");
      if (composer) composer.insertAdjacentHTML("afterend", cardHtml(fresh));
      else if (grid) grid.insertAdjacentHTML("afterbegin", cardHtml(fresh));
      masonry();
      await hydrateCards([fresh]);
      const freshCard = fresh && document.querySelector(`#grid .card[data-id="${fresh.id}"]`);
      if (freshCard) {
        freshCard.classList.add("is-opening");
        setTimeout(() => freshCard.classList.remove("is-opening"), 260);
      }
    }
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "save failed: " + err.message;
  }
}

/* ---------- follow-ups ---------- */
let fuOpen = false;
let fuItems = [];        // every row fetched so far (server pages, in order)
let fuOffset = 0;        // rows already fetched == the next page's offset
let fuTotal = 0;         // rows matching the current filter, server-side
let fuLoading = false;
let fuFlashTimer = 0;
const FU_PAGE = 60;      // cards per chunk: 300 mounted at once cost ~55ms per
                         // sidebar toggle and stutter on every repaint
let fuQuery = "";        // server-side search term for the follow-ups
let fuTargetItem = "";   // follow-ups scoped to one post (detail chip)
let fuTargetTitle = "";
let fuFilterKind = "";   // kind filter, resolved server-side with the page request
let fuStatus = "open";   // server-side status filter
const FU_KIND_FILTERS = ["listen", "watch", "app", "build", "games", "wishlist", "buy", "recipe", "visit"];

function renderFuStatusChips() {
  const wrap = $("chips-fu-status");
  if (!wrap) return;
  wrap.innerHTML = "";
  ["open", "done", "dismissed"].forEach((st) => {
    const b = document.createElement("button");
    b.className = "chip" + (fuStatus === st ? " active" : "");
    b.textContent = st;
    b.addEventListener("click", () => {
      fuStatus = st;
      renderFuStatusChips();
      loadFollowups();
    });
    wrap.appendChild(b);
  });
}

function closeFollowupsView() {
  closeRecipeReader();
  replaceViewFor("followups");
  fuOpen = false;
  $("main").classList.remove("followup-open");
  $("followups").classList.add("hidden");
  // Empty on the next frame: this view can hold 300 cards, and doing the
  // teardown in the same frame as the hide made the rail close feel stuck.
  requestAnimationFrame(() => {
    // Re-check: a fast tab switch can re-open this view before the frame runs,
    // and an unconditional clear would wipe the list that just rendered.
    if (!fuOpen && $("followups").classList.contains("hidden")) $("followups-list").innerHTML = "";
  });
  fuQuery = "";
  fuTargetItem = "";
  fuTargetTitle = "";
  fuFilterKind = "";
  fuOffset = 0;
  fuTotal = 0;
  $("filters").classList.remove("fu-mode");
  $("filters").classList.remove("trash-mode");
  $("search-q").placeholder = "search the vault…";
  syncViewRefreshSlot();
  syncViewPanelOffset();
  if (lastMeta && $("chips-kind")) renderChips("kind", lastMeta.kinds);
  syncGridSizeButton();
}
function openFollowupsView() {
  closeDetail();
  closeInspireView();
  closeCleanupView(); // also collapses follow-ups (fuOpen=false) — harmless here
  closeTrashView();
  closeGroupsView();
  $("settings").classList.add("hidden");
  // Collapse the hover-expanded rail BEFORE measuring: full-page views render
  // at the collapsed 60px rail width, so the follow-ups do not open in a denser
  // layout just because the mouse is sitting over the rail.
  collapseHoverRail();
  fuOpen = true;
  $("filters").classList.add("fu-mode");
  renderFuKindChips();
  renderFuStatusChips();
  $("search-q").placeholder = "search follow-ups…";
  // follow-ups has no per-view refresh button: clear the toolbar slot.
  setViewRefreshSlot(false);
  hideInspireSlot();
  fadeInView($("followups"));
  $("main").classList.add("followup-open");
  // Append the next chunk when the tail comes into reach. Cards are absolute,
  // so a static "load more" button cannot sit in this list — it would render
  // under the packed columns.
  if (!$("followups").dataset.scrollHook) {
    $("followups").dataset.scrollHook = "1";
    $("followups").addEventListener("scroll", () => {
      const el = $("followups");
      if (el.scrollTop + el.clientHeight < el.scrollHeight - 700) return;
      if (fuLoading || fuOffset >= fuTotal) return;
      loadFollowups(false);
    }, { passive: true });
  }
  loadFollowups();
  pushView("followups");
}
function isFollowupsOpen() { return fuOpen; }

/* ---------- active-view memory ----------
   The sidebar tabs are single-page navigation — clicking the tab you are
   already on stays put (no toggle back to posts). The current view is also
   written to the URL path (/posts, /cleanup, /trash, /settings, /followups,
   /inspire) so every page is reloadable and shareable; localStorage is the
   fallback for file:// or sandboxed contexts where history may fail. */
const VIEW_KEY = "te_view_v1";
const VIEW_PATHS = ["posts", "followups", "cleanup", "groups", "trash", "settings", "inspire"];
function explicitViewPath() {
  // "" when the URL names no view (root "/"). currentViewPath() collapses that
  // case onto "posts", which made an explicit /posts look unset, so the saved
  // view (often "settings") overwrote it on every load.
  try {
    const seg = location.pathname.split("/").filter(Boolean)[0];
    if (VIEW_PATHS.includes(seg)) return seg;
  } catch (e) {}
  return "";
}
function currentViewPath() {
  return explicitViewPath() || "posts";
}
/* openers push ONE history entry; closers only REPLACE the URL so nested
   close-inside-open calls never create junk intermediate entries.
   Both no-op the URL write while the login screen is up: the global
   outside-click handler fires during the login submit and its close-view
   calls would otherwise rewrite a deep-linked /settings (etc.) to /posts
   before restoreView() ever reads it. */
function routerReady() {
  const login = $("login");
  return !!(login && login.classList.contains("hidden"));
}
/* the deep-linked view, captured once at script load — the URL can be
   rewritten by stray handlers during the login/boot window, but this
   snapshot is what restoreView() trusts */
const INITIAL_VIEW = currentViewPath();
function pushView(v) {
  if (!routerReady()) { persistView(v); return; }
  try {
    const target = "/" + v;
    if (currentViewPath() !== v) history.pushState({ teView: v }, "", target);
    else history.replaceState({ teView: v }, "", target);
  } catch (e) {}
  persistView(v);
}
function replaceView(v) {
  if (!routerReady()) { persistView(v); return; }
  try { history.replaceState({ teView: v }, "", "/" + v); } catch (e) {}
  persistView(v);
}
/* closers use this: only rewrite the URL when the entry being left actually
   belongs to the view that is closing — a nested close-inside-open (e.g.
   openCleanupView also calling closeFollowupsView) must not rewrite the
   entry of the view the user deep-linked to */
/* One reveal for every full-page view (follow-ups / inspire / cleanup / trash /
   settings). Each opener builds its DOM in the same task that unhides the
   element, so an element-level animation can be swallowed by that build and the
   view lands in a single frame — which is the "snap" some tabs had and others
   did not, purely because their lists were cheaper to build. This unhides, pins
   opacity to 0, commits that paint, and only then transitions to 1: the fade is
   always one composited 160ms fade over a layout that is already final. */
function fadeInView(el) {
  if (!el) return;
  el.classList.remove("hidden");
  // Every full-page view comes through here: re-evaluate the selection tray so
  // it never floats over a surface its scope does not cover.
  requestAnimationFrame(() => { if (typeof setBulkBar === "function") setBulkBar(); });
  if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
    el.style.transition = "none";
    el.style.opacity = "";
    return;
  }
  el.style.transition = "none";
  el.style.opacity = "0";
  // While the incoming view is held invisible, the vault wall underneath is
  // still painted — so a slow view (trash, settings) flashed the posts grid for
  // a frame before its own fade began. Hide the wall for the duration of the
  // switch: the page background is what shows during the hold, not the grid.
  const mainEl = $("main");
  if (mainEl) {
    mainEl.classList.add("view-switching");
    // Safety: a close/reopen race must never leave the wall hidden.
    clearTimeout(mainEl.__switchTimer);
    mainEl.__switchTimer = setTimeout(() => mainEl.classList.remove("view-switching"), 1200);
  }
  // Reveal when the view HAS CONTENT, not when it is first shown. Every one of
  // these views fetches and then builds its list, so fading immediately faded in
  // an empty page while the cards landed afterwards — which reads as a snap even
  // though a fade did run. Holding at opacity 0 costs nothing visually: the
  // previous view is still painted underneath, so it works as a crossfade.
  el.__revealed = 0;
  // Did an invisible frame actually reach the screen yet? Timing is not a
  // reliable proxy: a heavy build can run for 100ms inside one task, so
  // "elapsed > 48ms" says nothing about whether a paint happened. This flag is
  // set from the frame callback AFTER the one that carries the opacity-0 paint.
  el.__painted = 0;
  requestAnimationFrame(() => requestAnimationFrame(() => { el.__painted = 1; }));
  el.__reveal = () => {
    if (el.__revealed) return;
    el.__revealed = 1;
    const go = () => {
      el.style.transition = "opacity 160ms ease-out";
      el.style.opacity = "1";
      // Bring the wall back only AFTER the fade has finished. Unhiding it at the
      // start put the posts grid back under a still-transparent view, which is
      // the flash the user saw. At 220ms the view is fully opaque, so restoring
      // the wall cannot be seen.
      const m = $("main");
      if (m) {
        clearTimeout(m.__wallTimer);
        m.__wallTimer = setTimeout(() => m.classList.remove("view-switching"), 220);
      }
    };
    if (el.__painted) {
      go();
    } else {
      // No invisible frame on screen yet: writing 0 and 1 inside one frame does
      // not animate, so wait for a real "before" state first.
      el.style.transition = "none";
      requestAnimationFrame(() => requestAnimationFrame(go));
    }
  };
  clearTimeout(el.__revealTimer);
  // Hard cap so a slow or failed fetch can never leave a view invisible.
  el.__revealTimer = setTimeout(() => { if (el.__reveal) el.__reveal(); }, 600);
}
function revealView(el) { if (el && el.__reveal) el.__reveal(); }

function replaceViewFor(view) {
  if (currentViewPath() !== view) return;
  replaceView("posts");
}
function persistView(v) {
  try { localStorage.setItem(VIEW_KEY, v); } catch (e) {}
}
function viewFromSaved() {
  let v = "";
  try { v = localStorage.getItem(VIEW_KEY) || ""; } catch (e) {}
  return v;
}
function restoreView() {
  // URL wins over localStorage — the URL is what the user navigated to.
  // Only the bare "/" falls back to the last view; /posts is a real target and
  // must not be rewritten to whatever was open last.
  let v = explicitViewPath();
  if (v === "") {
    const stored = viewFromSaved();
    if (VIEW_PATHS.includes(stored)) v = stored;
    else v = "posts";
  }
  if (v === "followups") openFollowupsView();
  else if (v === "trash") openTrashView();
  else if (v === "cleanup") openCleanupView();
  else if (v === "inspire") openInspireView();
  else if (v === "settings") { fadeInView($("settings")); syncSettingsUI(); revealView($("settings")); }
  else { v = "posts"; }
  try { history.replaceState({ teView: v }, "", "/" + v); } catch (e) {}
  return v;
}
window.addEventListener("popstate", () => {
  // Our own history.back() from closing an overlay: the URL rewound, the view
  // did not change. Reacting here wiped a tab the user had just switched to.
  if (isSelfPop()) { backIntent = 0; return; }
  const v = currentViewPath();
  if (v === "posts") {
    if (isFollowupsOpen()) closeFollowupsView();
    if (isTrashOpen()) closeTrashView();
    if (isGroupsOpen()) closeGroupsView();
    if (!$("cleanup").classList.contains("hidden")) closeCleanupView();
    if (!$("settings").classList.contains("hidden")) { $("settings").classList.add("hidden"); }
    closeInspireView();
    persistView("posts");
    return;
  }
  const alreadyOpen = {
    followups: isFollowupsOpen(),
    trash: isTrashOpen(),
    groups: isGroupsOpen(),
    cleanup: !$("cleanup").classList.contains("hidden"),
    settings: !$("settings").classList.contains("hidden"),
    inspire: $("inspire") && !$("inspire").classList.contains("hidden"),
  }[v];
  if (!alreadyOpen) {
    if (v === "followups") openFollowupsView();
    else if (v === "trash") openTrashView();
      else if (v === "cleanup") openCleanupView();
    else if (v === "inspire") openInspireView();
    else if (v === "settings") { fadeInView($("settings")); syncTopbarVar(); syncSettingsUI(); revealView($("settings")); }
  }
});

function renderFuKindChips() {
  const wrap = $("chips-kind");
  if (!wrap) return;
  const all = document.createElement("button");
  all.className = "chip" + (fuFilterKind === "" ? " active" : "");
  all.textContent = "all";
  all.addEventListener("click", () => {
    if (fuFilterKind === "") return;
    fuFilterKind = "";
    renderFuKindChips();
    loadFollowups(true);
  });
  wrap.innerHTML = "";
  wrap.appendChild(all);
  for (const kind of FU_KIND_FILTERS) {
    const btn = document.createElement("button");
    btn.className = "chip" + (fuFilterKind === kind ? " active" : "");
    btn.appendChild(document.createTextNode(kind));
    // Counts come from the rows already loaded, so they are only shown once the
    // whole filtered set is in — a number that creeps up as you scroll is worse
    // than no number.
    const complete = fuTotal > 0 && fuOffset >= fuTotal;
    if (complete) {
      const cnt = document.createElement("span");
      cnt.className = "cnt";
      cnt.textContent = fuItems.filter((f) => f.kind === kind).length;
      btn.appendChild(cnt);
    }
    btn.addEventListener("click", () => {
      fuFilterKind = fuFilterKind === kind ? "" : kind;
      renderFuKindChips();
      loadFollowups(true);
    });
    wrap.appendChild(btn);
  }
}
$("btn-followups").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!isFollowupsOpen()) openFollowupsView();
});

/* Returning to the wall must land where it was left: opening inspire used to
   scroll you to the top of the grid on the way back. */
let postsScrollY = 0;
function rememberPostsScroll() {
  const main = $("main");
  const onWall = main
    && !main.classList.contains("inspire-open")
    && !main.classList.contains("cleanup-open")
    && !main.classList.contains("groups-open")
    && $("cleanup").classList.contains("hidden")
    && $("settings").classList.contains("hidden")
    && $("trash").classList.contains("hidden")
    && $("followups").classList.contains("hidden");
  if (onWall) postsScrollY = window.scrollY || 0;
}
function restorePostsScroll() {
  requestAnimationFrame(() => window.scrollTo({ top: postsScrollY, behavior: "auto" }));
}

document.getElementById("btn-search-side")?.addEventListener("click", (e) => {
  e.stopPropagation();
  const wasAway = !$("inspire").classList.contains("hidden")
    || !$("followups").classList.contains("hidden")
    || !$("trash").classList.contains("hidden")
    || !$("cleanup").classList.contains("hidden")
    || !$("settings").classList.contains("hidden");
  $("sort-menu").classList.add("hidden");
  $("filters").classList.add("collapsed");
  $("settings").classList.add("hidden");
  closeDetail();
  closeCleanupView();
  closeTrashView();
  closeGroupsView();
  closeInspireView();
  if (isFollowupsOpen()) closeFollowupsView();
  $("search-q").focus();
  if (wasAway) restorePostsScroll();
  else window.scrollTo(0, 0);
});

const FU_KINDS = ["listen", "games", "app", "buy", "watch", "read", "recipe", "build", "visit", "todo"];

/* Follow-ups page like the wall: 60 rows per request, more when the tail comes
   into reach. It used to pull 300 rows and then mount them 60 at a time — a
   300-row payload and ~1500 listeners for a list nobody scrolls to the bottom. */
async function loadFollowups(reset = true) {
  const list = $("followups-list");
  if (fuLoading) return;
  if (reset) {
    fuItems = [];
    fuOffset = 0;
    fuTotal = 0;
    list.innerHTML = "";
  }
  if (fuOffset >= fuTotal && fuOffset > 0) return;   // nothing left to fetch
  fuLoading = true;
  // Filter, search, sort and page window all resolve server-side: a browser
  // filter only ever saw the rows it had already fetched.
  const params = new URLSearchParams({
    status: fuStatus,
    limit: String(FU_PAGE),
    offset: String(fuOffset),
    sort: followupSortParam(),
  });
  if (fuQuery.trim()) params.set("q", fuQuery.trim());
  if (fuFilterKind) params.set("kind", fuFilterKind);
  // Exact scope from a post's follow-up chip; the search box carries its title.
  if (fuTargetItem) params.set("item_id", fuTargetItem);
  try {
    const data = await api("/api/followups?" + params.toString());
    if (data.error) throw new Error(data.error);
    const rows = data.items || [];
    fuTotal = Number.isFinite(Number(data.total)) ? Number(data.total) : fuOffset + rows.length;
    fuOffset += rows.length;
    fuItems = fuItems.concat(rows);
    fuRenderRows(rows);
    revealView($("followups"));
  } catch (err) {
    if (err.message !== "auth required") {
      list.innerHTML = `<div class="fu-empty">follow-ups failed: ${err.message}</div>`;
      revealView($("followups"));
      fuTotal = fuOffset;   // do not keep retrying on scroll
    }
  } finally {
    fuLoading = false;
  }
  if (reset && fuTargetItem) fuPulseFirst();
}

/* The wall sorts on the server, so the follow-ups must too: a page window cannot
   be re-sorted in the browser without scrambling the order across pages. */
function followupSortParam() {
  switch (state.sort) {
    case "oldest": return "oldest";
    case "alpha_asc": return "alpha_asc";
    case "alpha_desc": return "alpha_desc";
    default: return "newest";   // "random" included on purpose, see followups_query
  }
}

function fuRenderRows(rows) {
  const list = $("followups-list");
  if (!rows.length) {
    if (!fuItems.length) {
      const filtered = fuQuery.trim() || fuFilterKind || (fuStatus && fuStatus !== "open");
      list.innerHTML = filtered
        ? `<div class="fu-empty">no follow-ups match this filter.</div>`
        : `<div class="fu-empty">nothing waiting — songs, shows, books, recipes, or games found in saved posts land here</div>`;
    }
    if (isFollowupsOpen()) renderFuKindChips();
    return;
  }
  const empty = list.querySelector(".fu-empty");
  if (empty) empty.remove();
  list.insertAdjacentHTML("beforeend", rows.map(fuCardHtml).join(""));
  bindFuActions(list);
  fuMasonry();
  if (isFollowupsOpen()) renderFuKindChips();
}

/* Repaint the rows already loaded — after a dismiss/done or a local mutation. */
function renderFollowups() {
  const list = $("followups-list");
  list.innerHTML = "";
  if (!fuItems.length) { fuRenderRows([]); return; }
  fuRenderRows(fuItems);
}

/* Landed from a post's follow-up chip. The view is scoped to that post through
   fuTargetItem and the search box shows its title, so a post with four follow-ups
   shows four cards. Pulse the first one so the eye lands. */
function fuPulseFirst() {
  if (!fuTargetItem) return;
  const list = $("followups-list");
  const card = Array.from(list.querySelectorAll(".fu-card")).find((c) => c.dataset.item === fuTargetItem);
  if (!card) return;
  card.scrollIntoView({ block: "center", behavior: "auto" });
  card.classList.add("fu-flash");
  clearTimeout(fuFlashTimer);
  fuFlashTimer = setTimeout(() => card.classList.remove("fu-flash"), 2200);
}

function sortFollowups(items) {
  const arr = [...items];
  const s = state.sort;
  if (s === "alpha_asc") arr.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
  else if (s === "alpha_desc") arr.sort((a, b) => String(b.title || "").localeCompare(String(a.title || "")));
  else if (s === "oldest") arr.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  else if (s === "random") {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  } else {
    arr.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  }
  return arr;
}

function fuCardHtml(f) {
  const title = f.title || f.url || "?";
  const icon = FU_ICONS[f.kind] || FU_ICONS.todo;
  const kind = escAttr(f.kind);
  const titleHtml = f.url
    ? `<a class="fu-title" href="${escHtmlAttr(f.url)}" target="_blank" rel="noopener">${esc(title)} <span class="fu-open">↗</span></a>`
    : `<span class="fu-title">${esc(title)}</span>`;
  const storeKinds = ["amazon", "alibaba", "aliexpress", "temu", "seeed", "shopping"];
  const appHost = (f.url || "").toLowerCase();
  const appLabel = appHost.includes("apps.apple.com") || appHost.includes("itunes.apple.com")
    ? "app store"
    : appHost.includes("play.google.com")
      ? "google play"
      : "";
  // app-kind cards already say APP in the chip — no need for a duplicate store
  // sub-label. Keep it only for non-app links (amazon/alibaba/... etc.).
  const isAppKind = String(f.kind || "").toLowerCase() === "app";
  const storeKind = (!isAppKind && appLabel) || storeKinds.includes(String(f.kind || "").toLowerCase());
  const storeLabel = storeKind
    ? `<span class="fu-store-label">${esc(appLabel || (f.kind === "shopping" ? "store" : f.kind))}</span>`
    : "";
  const sourceThumb = storeKind && f.item_thumb
    ? `<img class="fu-product-thumb" data-src="${escHtmlAttr(f.item_thumb)}" alt="" loading="lazy">`
    : "";
  const why = f.why ? `<div class="fu-why">${esc(f.why)}</div>` : "";
  // Recipe cards are compact: they show a clamped preview and open the full
  // recipe in the reader overlay when clicked. The body is not dumped inline.
  const isRecipe = f.kind === "recipe";
  // Recipe cards show no ingredients preview — just the read-recipe link.
  const recipeBlock = "";
  const recipeHint = isRecipe
    ? `<a class="fu-open-recipe" data-recipe="${escAttr(f.id)}" title="read the full recipe"><span class="fu-ic-sm">${FU_ICONS.recipe}</span><span class="fu-open-label">read recipe</span></a>`
    : "";
  const src = f.item_title && f.item_title !== title
    ? `<button type="button" class="fu-src" data-item="${escAttr(f.item_id)}" title="open saved post">${esc(f.item_title)}</button>`
    : "";
  const wikiBtn = f.kind === "recipe" && f.body
    ? `<button type="button" class="ghost fu-wiki" data-fid="${escAttr(f.id)}" title="save this recipe to the wiki" aria-label="add recipe to the wiki"><svg viewBox="0 0 24 24" class="fu-btn-ic"><rect x="2" y="2" width="20" height="20"/><line x1="12" y1="6" x2="12" y2="18"/><line x1="6" y1="12" x2="18" y2="12"/></svg><span>add</span></button>`
    : "";
  return `<article class="fu-card" data-id="${escAttr(f.id)}" data-item="${escAttr(f.item_id || "")}" data-kind="${kind}"${isRecipe ? ` data-open="${escAttr(f.id)}"` : ""}>
    <div class="fu-head">
      <span class="fu-chip fu-kind-${kind}" title="${kind}">${icon}<span class="fu-kind-label">${esc(f.kind)}</span></span>
    </div>
    <div class="fu-main">${sourceThumb}${storeLabel}${titleHtml}${why}${recipeBlock}${recipeHint}${src}</div>
    <div class="fu-actions">
      ${wikiBtn}
      ${isRecipe ? "" : `<button type="button" class="ghost fu-done" title="mark done" aria-label="mark done"><svg viewBox="0 0 24 24" class="fu-btn-ic"><path d="M20 6L9 17l-5-5"/></svg></button>`}
      <button type="button" class="ghost fu-x" title="dismiss" aria-label="dismiss"><svg viewBox="0 0 24 24" class="fu-btn-ic"><line x1="4" y1="12" x2="20" y2="12"/></svg></button>
    </div>
  </article>`;
}

const FU_ICONS = {
  listen: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>',
  games: '<svg viewBox="0 0 24 24" class="fu-ic"><line x1="6" y1="12" x2="10" y2="12"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="15" y1="13" x2="15.01" y2="13"/><line x1="18" y1="11" x2="18.01" y2="11"/><rect x="2" y="6" width="20" height="12" rx="2"/></svg>',
  dev: '<svg viewBox="0 0 24 24" class="fu-ic"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>',
  buy: '<svg viewBox="0 0 24 24" class="fu-ic"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg>',
  watch: '<svg viewBox="0 0 24 24" class="fu-ic"><polygon points="23 7 16 12 23 17 23 7"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg>',
  read: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
  recipe: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M8 3h2M12 3h2M16 3h1"/><path d="M5 9h14M5 9l1 11h12l1-11"/><path d="M19 10h2a2 2 0 0 1 0 4h-2"/></svg>',
  app: '<svg viewBox="0 0 24 24" class="fu-ic"><rect x="3" y="3" width="8" height="8" rx="1"/><rect x="13" y="3" width="8" height="8" rx="1"/><rect x="3" y="13" width="8" height="8" rx="1"/><rect x="13" y="13" width="8" height="8" rx="1"/></svg>',
  build: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"/></svg>',
  visit: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  wishlist: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>',
  todo: '<svg viewBox="0 0 24 24" class="fu-ic"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
};

function bindFuActions(root) {
  const scope = root || document;
  // Chunks re-enter this function, so every target is bound once and only once:
  // without this a second chunk doubles the handlers on the first chunk's cards.
  const fresh = (el) => {
    if (!el || el.dataset.fuBound) return false;
    el.dataset.fuBound = "1";
    return true;
  };
  scope.querySelectorAll("#followups-list .fu-product-thumb[data-src]").forEach((im) => {
    if (!fresh(im)) return;
    authedBlob(im.dataset.src).then((url) => { im.src = url; }).catch(() => { im.remove(); });
  });
  scope.querySelectorAll("#followups-list .fu-src").forEach((b) => {
    if (!fresh(b)) return;
    b.addEventListener("click", () => {
      const id = b.dataset.item;
      if (id) openDetail(id);
    });
  });
  scope.querySelectorAll("#followups-list .fu-wiki").forEach((b) => {
    if (!fresh(b)) return;
    b.addEventListener("click", async () => {
      if (b.disabled) return;
      b.disabled = true;
      const label = b.querySelector("span");
      if (label) label.textContent = "saving…";
      try {
        await api(`/api/followups/${b.dataset.fid}/wiki`, { method: "POST", body: {} });
        // Saving to the wiki finishes the follow-up: auto-mark it done.
        setStatus(b, "done");
        if (isFollowupsOpen()) renderFuKindChips();
      } catch (err) {
        if (err.message !== "auth required") {
          if (label) label.textContent = "retry";
          b.disabled = false;
          console.error(err);
        }
      }
    });
  });
  const setStatus = async (btn, status) => {
    const row = btn.closest(".fu-card");
    if (!row) return;
    try {
      await api(`/api/followups/${row.dataset.id}`, { method: "POST", body: { status } });
      row.remove();
      fuItems = fuItems.filter((f) => f.id !== row.dataset.id);
      const left = document.querySelectorAll("#followups-list .fu-card").length;
      if (!left) {
        $("followups-list").innerHTML = `<div class="fu-empty">nothing waiting — songs, shows, books, recipes, or games found in saved posts land here</div>`;
        $("followups-list").style.height = "";
      } else {
        fuMasonry();
      }
      if (isFollowupsOpen()) renderFuKindChips();
    } catch (err) {
      if (err.message !== "auth required") console.error(err);
    }
  };
  scope.querySelectorAll("#followups-list .fu-done").forEach((b) => {
    if (!fresh(b)) return;
    b.addEventListener("click", () => setStatus(b, "done"));
  });
  scope.querySelectorAll("#followups-list .fu-x").forEach((b) => {
    if (!fresh(b)) return;
    b.addEventListener("click", () => setStatus(b, "dismissed"));
  });
  // ctrl/cmd toggles, shift ranges — the same selection module as posts and the
  // briefs grid. A modifier click never opens the recipe reader.
  scope.querySelectorAll("#followups-list .fu-card").forEach((card) => {
    if (!fresh(card)) return;
    card.addEventListener("click", (e) => {
      if (e.target.closest("button, a")) return;
      selModifierClick(e, card);
    });
  });
  // Clicking the recipe preview link (or the "read recipe" hint) opens the
  // reader with the raw text. The card body itself also opens it (not the
  // source post — the recipe IS the content here).
  scope.querySelectorAll("#followups-list .fu-card[data-open]").forEach((card) => {
    if (!fresh(card)) return;
    card.addEventListener("click", (e) => {
      if (e.target.closest("button")) return;
      const recipeId = e.target.closest("[data-recipe]")?.dataset.recipe || card.dataset.open;
      if (recipeId) openRecipeReader(recipeId);
    });
  });
}

/* ---------- recipe reader (click a recipe follow-up) ---------- */
let recipeOpenFid = "";
function openRecipeReader(fid) {
  const f = fuItems.find((x) => x.id === fid);
  if (!f) return;
  recipeOpenFid = fid;
  $("rr-title").textContent = f.title || "recipe";
  const metaBits = [];
  if (f.item_title) metaBits.push(f.item_title);
  if (f.why) metaBits.push(f.why);
  $("rr-meta").textContent = metaBits.join(" · ");
  $("rr-body").textContent = f.body || "no recipe text on this one.";
  $("recipe-reader").classList.remove("hidden");
}
function closeRecipeReader() {
  $("recipe-reader").classList.add("hidden");
  recipeOpenFid = "";
}
$("rr-close").addEventListener("click", closeRecipeReader);
// The reader is read-only: no add/dismiss inside — those live on the card.
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("recipe-reader").classList.contains("hidden")) closeRecipeReader();
});

/* ---------- follow-ups masonry (mirrors the main grid) ---------- */
let fuMasonryTimer = 0;
function scheduleFuMasonry() {
  if (fuMasonryTimer) return;
  fuMasonryTimer = requestAnimationFrame(() => {
    fuMasonryTimer = 0;
    fuMasonry();
  });
}
/* Column count for every masonry host (wall, follow-ups, trash, cleanup).
   On a phone the density preset picks the count outright: clamping the target
   width to 150px — the old rule — collapsed all three presets to the same two
   columns, so the density button did nothing on a phone. */
function masonryCols(width, gap) {
  if (width <= 600) {
    const preset = gridSizePreset(settings.gridSize);
    return preset === "dense" ? 3 : preset === "exploded" ? 1 : 2;
  }
  return Math.max(1, Math.min(6, Math.floor((width + gap) / (settings.gridSize + gap))));
}

function fuMasonry() {
  const list = $("followups-list");
  if (!list) return;
  const cards = [...list.querySelectorAll(".fu-card")];
  if (!cards.length) { list.style.height = ""; return; }
  // Same masonry as the main vault grid: card width follows the grid-size
  // setting (dense/regular/exploded), columns pack into the shortest column.
  // Honour the list padding so nothing bleeds past the right edge.
  const padL = parseFloat(getComputedStyle(list).paddingLeft) || 0;
  const padR = parseFloat(getComputedStyle(list).paddingRight) || 0;
  const padT = parseFloat(getComputedStyle(list).paddingTop) || 0;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const width = list.clientWidth - padL - padR;
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  const tops = new Array(cols).fill(0);
  for (const card of cards) {
    card.style.width = colW + "px";
    let best = 0;
    for (let i = 1; i < cols; i++) if (tops[i] < tops[best]) best = i;
    card.style.left = (padL + best * (colW + gap)) + "px";
    card.style.top = (padT + tops[best]) + "px";
    tops[best] += card.offsetHeight + gap;
  }
  list.style.height = (padT + Math.max(...tops, 0)) + "px";
}


/* ---------- trash (soft-deleted posts) ---------- */
let trashOpen = false;
let trashItems = [];
let trashQuery = "";
let trashFilterKind = "";
let trashDays = 7;

/* Full-page views measure at the collapsed 60px rail width. If the mouse is
   still sitting over the rail when a view opens, the expanded 236px rail
   narrows the field and the view lays out denser than intended. Collapse it
   deliberately at open; the rail re-expands on hover afterwards. */
function collapseHoverRail() {
  // A tab click comes from the rail, so the pointer is still over it. Collapsing
  // now narrows the rail out from under the cursor: the next click misses and
  // the user must hover again. Skip it; the mouseleave handler collapses later.
  const rail = document.querySelector(".topbar");
  if (rail && rail.matches(":hover")) return;
  document.body.classList.remove("rail-hover");
  try { syncTopbarVar(); } catch (e) {}
}

function closeTrashView() {
  trashOpen = false;
  $("main").classList.remove("trash-open");
  $("trash").classList.add("hidden");
  $("trash-list").innerHTML = "";
  trashItems = [];
  trashQuery = "";
  trashFilterKind = "";
  $("filters").classList.remove("trash-mode");
  $("filters").classList.remove("fu-mode");
  replaceViewFor("trash");
  $("search-q").placeholder = "search the vault…";
  syncViewRefreshSlot();
  syncViewPanelOffset();
  if (lastMeta && $("chips-kind")) renderChips("kind", lastMeta.kinds);
  syncGridSizeButton();
}
function openTrashView() {
  collapseHoverRail();
  closeDetail();
  closeInspireView();
  closeCleanupView();
  closeFollowupsView(); // full-page views are exclusive
  closeGroupsView();
  $("settings").classList.add("hidden");
  trashOpen = true;
  fadeInView($("trash"));
  $("main").classList.add("trash-open");
  $("filters").classList.remove("fu-mode");
  $("filters").classList.add("trash-mode");
  renderTrashKindChips();
  $("search-q").placeholder = "search trash…";
  setViewRefreshSlot(true);
  loadTrash();
  pushView("trash");
}
function isTrashOpen() { return trashOpen; }

async function loadTrash() {
  const list = $("trash-list");
  const status = $("trash-status");
  // Same shimmer skeleton as the posts grid: lay out a card-shaped loading
  // grid instead of a "loading trash…" text line, so the view feels instant
  // while the /api/trash payload (up to hundreds of items) is in flight.
  showTrashLoadingSkeleton();
  try {
    const data = await api("/api/trash");
    const items = data.items || [];
    trashItems = items;
    trashDays = Number(data.trash_days || 7);
    status.className = "import-status";
    status.textContent = items.length
      ? `${items.length} trashed · auto-purge after ${trashDays} days`
      : "trash is empty";
    renderTrash();
    revealView($("trash"));
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "trash failed: " + err.message;
    list.innerHTML = '<div class="trash-empty">trash failed to load.</div>';
    revealView($("trash"));
  }
}

function showTrashLoadingSkeleton() {
  const list = $("trash-list");
  if (!list) return;
  list.innerHTML = Array.from({ length: 12 }, (_, i) => `
    <div class="card card-skeleton" aria-hidden="true" style="--skeleton-delay:${i * 35}ms">
      <div class="skeleton-media"></div>
      <div class="skeleton-body">
        <span class="skeleton-line skeleton-line-wide"></span>
        <span class="skeleton-line skeleton-line-short"></span>
      </div>
    </div>`).join("");
  trashMasonry();
}

function maybeRenderTrashEmpty() {
  if (trashItems.length) return;
  const list = $("trash-list");
  if (list) list.innerHTML = '<div class="trash-empty">nothing in the trash — deleted posts land here and purge automatically.</div>';
  const status = $("trash-status");
  if (status) { status.className = "import-status"; status.textContent = "trash is empty"; }
  renderTrashKindChips();
}

function sortTrash(items) {
  const arr = [...items];
  const s = state.sort;
  if (s === "alpha_asc") arr.sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
  else if (s === "alpha_desc") arr.sort((a, b) => String(b.title || "").localeCompare(String(a.title || "")));
  else if (s === "oldest") arr.sort((a, b) => String(a.deleted_at || "").localeCompare(String(b.deleted_at || "")));
  else if (s === "frequent") { /* no click data for trashed items; keep deleted_at */ arr.sort((a, b) => String(b.deleted_at || "").localeCompare(String(a.deleted_at || ""))); }
  else if (s === "random") {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
  } else {
    arr.sort((a, b) => String(b.deleted_at || "").localeCompare(String(a.deleted_at || "")));
  }
  return arr;
}

function renderTrash() {
  const list = $("trash-list");
  const status = $("trash-status");
  let items = trashItems;
  const q = trashQuery.trim().toLowerCase();
  if (q) {
    items = items.filter((it) =>
      [it.title, it.source, it.kind, it.text].some((v) => String(v || "").toLowerCase().includes(q)));
  }
  if (trashFilterKind) items = items.filter((it) => it.kind === trashFilterKind);
  items = sortTrash(items);
  if (!items.length) {
    if (q || trashFilterKind) {
      list.innerHTML = '<div class="trash-empty">no trashed posts match this filter.</div>';
    } else {
      list.innerHTML = '<div class="trash-empty">nothing in the trash — deleted posts land here and purge automatically.</div>';
    }
    status.className = "import-status";
    status.textContent = trashItems.length
      ? `${trashItems.length} trashed · auto-purge after ${trashDays} days`
      : "trash is empty";
    renderTrashKindChips();
    return;
  }
  status.className = "import-status";
  const filteredNote = (q || trashFilterKind) && items.length !== trashItems.length
    ? ` · showing ${items.length} of ${trashItems.length}`
    : "";
  status.textContent = `${items.length} trashed${filteredNote} · auto-purge after ${trashDays} days`;
  renderTrashChunked(list, items);
}

// Rendering 700+ trash cards in one innerHTML string + one masonry pass
// blocks the main thread for seconds. Paint the first page immediately, then
// append the rest in idle/rAF chunks.
let _trashChunkId = 0;
function renderTrashChunked(list, items) {
  const myId = ++_trashChunkId;
  const view = $("trash");
  const savedScroll = view ? view.scrollTop : 0;
  list.innerHTML = items.slice(0, 48).map(trashCardHtml).join("");
  bindTrashActions();
  renderTrashKindChips();
  trashMasonry(); // positions the first page + seeds _trashTops
  // A delete/restore mid-list must not yank the user back to the top:
  // restore the scroll position once the first chunk (and the region above
  // the current viewport) has painted and been laid out.
  if (view && savedScroll > 0) view.scrollTop = savedScroll;
  const append = (start) => {
    if (myId !== _trashChunkId || !isTrashOpen()) return;
    const chunk = items.slice(start, start + 120);
    list.insertAdjacentHTML("beforeend", chunk.map(trashCardHtml).join(""));
    bindTrashActions();
    // Position ONLY the freshly appended cards, continuing the column tops
    // saved by the last trashMasonry() call. Full re-masonry per chunk would
    // re-read 700+ cards every frame and re-stall the thread.
    trashMasonryAppend(start === 48 ? 48 : start, chunk.length, list);
    if (start + 120 < items.length) {
      requestAnimationFrame(() => append(start + 120));
    }
  };
  if (items.length > 48) requestAnimationFrame(() => append(48));
}

function trashMasonryAppend(skipCount, newCount, grid) {
  if (!grid) return;
  const firstNew = [...grid.querySelectorAll(".card")].slice(skipCount, skipCount + newCount);
  if (!firstNew.length) return;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const padL = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
  const padT = parseFloat(getComputedStyle(grid).paddingTop) || 0;
  const width = grid.clientWidth - padL - (parseFloat(getComputedStyle(grid).paddingRight) || 0);
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  const tops = (_trashTops && _trashTops.length === cols) ? [..._trashTops] : new Array(cols).fill(0);
  for (const card of firstNew) {
    card.style.width = colW + "px";
    let best = 0;
    for (let i = 1; i < cols; i++) if (tops[i] < tops[best]) best = i;
    card.style.left = (padL + best * (colW + gap)) + "px";
    card.style.top = (padT + tops[best]) + "px";
    tops[best] += card.offsetHeight + gap;
  }
  grid.style.height = (padT + Math.max(...tops, 0)) + "px";
  _trashTops = tops;
}

function renderTrashKindChips() {
  const wrap = $("chips-kind");
  if (!wrap || !$("filters").classList.contains("trash-mode")) return;
  const counts = {};
  for (const it of trashItems) counts[it.kind] = (counts[it.kind] || 0) + 1;
  const kinds = Object.keys(counts).sort();
  const all = document.createElement("button");
  all.className = "chip" + (trashFilterKind === "" ? " active" : "");
  all.textContent = "all";
  all.addEventListener("click", (e) => {
    e.stopPropagation();
    trashFilterKind = ""; renderTrashKindChips(); renderTrash();
  });
  wrap.innerHTML = "";
  wrap.appendChild(all);
  for (const kind of kinds) {
    const btn = document.createElement("button");
    btn.className = "chip" + (trashFilterKind === kind ? " active" : "");
    btn.appendChild(document.createTextNode(kind));
    const cnt = document.createElement("span");
    cnt.className = "cnt";
    cnt.textContent = counts[kind];
    btn.appendChild(cnt);
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      trashFilterKind = trashFilterKind === kind ? "" : kind;
      renderTrashKindChips();
      renderTrash();
    });
    wrap.appendChild(btn);
  }
}

function trashCardHtml(it) {
  // The exact same card as the posts tab, so clicking it opens the full
  // detail view. Only the hover actions differ: restore / delete now.
  const html = cardHtml(it);
  const marked = html.replace(/<div class="card/, "<div data-trash=\"1\" class=\"card\"");
  const trashActions = `<div class="card-hover-actions">
      <button type="button" class="card-hover-btn tr-hover-restore" data-card-id="${escAttr(it.id)}" title="restore this post to the vault" aria-label="restore this post">${ic("restore", "sm")}</button>
      <button type="button" class="card-hover-btn card-hover-delete tr-hover-destroy" data-card-id="${escAttr(it.id)}" title="permanently delete now — no undo" aria-label="permanently delete now">${ic("trash", "sm")}</button>
    </div>`;
  return marked.replace(/<div class="card-hover-actions">[\s\S]*?<\/div>/, trashActions);
}

function bindTrashActions() {
  // Lazy-load the same card media as the posts grid: observe placeholders so
  // an image only downloads as its card approaches the viewport. Eagerly
  // hydrating all ~700 trashed cards at once is what made the view stall.
  document.querySelectorAll("#trash-list .card-img.placeholder[data-media]").forEach((ph) => {
    if (!ph.dataset.loaded) observeCardLoad(ph);
  });
  // Removing one card must NOT re-render the whole list: a full re-render
  // (a) yanks the scroll back to the top, and (b) while the chunked rebuild
  // is in flight a re-click can land on another card's hover button under the
  // cursor → a second confirm, then "not found" once the id is gone. Remove
  // the card node in place and re-masonry incrementally instead.
  document.querySelectorAll("#trash-list .tr-hover-restore").forEach((b) => {
    b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      try {
        await api(`/api/trash/${b.dataset.cardId}/restore`, { method: "POST", body: {} });
        _trashChunkId++; // cancel any in-flight chunked render
        trashItems = trashItems.filter((it) => it.id !== b.dataset.cardId);
        const card = b.closest(".card");
        if (card) card.remove();
        renderTrashKindChips();
        trashMasonry();
        refresh({ replace: true });
        maybeRenderTrashEmpty();
      } catch (err) {
        if (err.message !== "auth required") window.alert("restore failed: " + err.message);
      }
    });
  });
  document.querySelectorAll("#trash-list .tr-hover-destroy").forEach((b) => {
    b.addEventListener("click", async (ev) => {
      ev.stopPropagation();
      // Pre-cancel chunked renders so the confirm + delete path never races
      // with a rebuild.
      if (!window.confirm("permanently delete this post? this cannot be undone.")) return;
      try {
        await api(`/api/trash/${b.dataset.cardId}/destroy`, { method: "POST", body: {} });
        _trashChunkId++; // cancel any in-flight chunked render
        trashItems = trashItems.filter((it) => it.id !== b.dataset.cardId);
        const card = b.closest(".card");
        if (card) card.remove();
        renderTrashKindChips();
        trashMasonry();
        maybeRenderTrashEmpty();
      } catch (err) {
        if (err.message !== "auth required") window.alert("delete failed: " + err.message);
      }
    });
  });
}

// Click a trash card -> the same detail view as the posts tab, but
// stripped: no refresh, no inspire (restore/delete live on the card hover).
// Bound ONCE at module scope — bindTrashActions() re-renders the list and
// must not re-add this listener every time (it used to stack duplicates).
$("trash-list").addEventListener("click", (e) => {
  const hoverBtn = e.target.closest(".card-hover-btn");
  const card = e.target.closest(".card");
  if (!card) return;
  if (hoverBtn) return; // handled above
  if (card.classList.contains("card-unavailable")) return;
  pulseCard(card);
  openDetail(card.dataset.id, { trash: true });
});

$("btn-trash").addEventListener("click", (e) => {
  e.stopPropagation();
  if (!isTrashOpen()) openTrashView();
});

/* ---------- cleanup similar posts ---------- */
let cleanupSel = {}; // itemId -> true (keep) / false (delete)
let cleanupGroups = [];
let cleanupFilter = ""; // evidence channel: "" | "source" | "text" | "media"
let cleanupScanned = 0;
let cleanupSort = "size_desc"; // sort key within the current filter
let cleanupQuery = ""; // text filter over the loaded groups

const CLEANUP_SORTS = [
  { value: "size_desc", label: "biggest groups first" },
  { value: "size_asc", label: "smallest groups first" },
  { value: "score_desc", label: "strongest match" },
  { value: "recent", label: "newest first" },
  { value: "oldest", label: "oldest first" },
];


function applyCleanupSort(value) {
  cleanupSort = value;
  // Sort re-orders the SAME group set: preserve marks, just re-render.
  cleanupSel = {};
  // Keep the sort menu open after selecting (like the filter drawer); the
  // user closes it with the sort button or an outside click.
  syncCleanupSortUI();
  if (cleanupGroups.length) renderCleanupGroups(cleanupGroups);
}

function renderCleanupSortMenu() {
  const wrap = $("cleanup-sort-options");
  if (!wrap) return;
  wrap.innerHTML = "";
  for (const opt of CLEANUP_SORTS) {
    const btn = document.createElement("button");
    btn.className = "sort-option" + (cleanupSort === opt.value ? " active" : "");
    btn.dataset.sort = opt.value;
    btn.textContent = opt.label;
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      applyCleanupSort(opt.value);
    });
    wrap.appendChild(btn);
  }
  syncCleanupSortUI();
}

function syncCleanupSortUI() {
  document.querySelectorAll("#cleanup-sort-options .sort-option").forEach((option) => {
    option.classList.toggle("active", option.dataset.sort === cleanupSort);
  });
  const label = CLEANUP_SORTS.find((s) => s.value === cleanupSort)?.label || "";
  // The toolbar sort button's icon/title are owned by syncToolbarDrawers(): it
  // has to show X while its drawer is open and the sort label otherwise.
  syncToolbarDrawers();
  const btn = $("btn-cleanup-sort");
  if (btn) btn.title = label ? "sort: " + label : "sort cleanup groups";
}

// The search-box slot shows a refresh button inside full-page views
// (cleanup / follow-ups / trash); the vault's own search box stays plain.
function setViewRefreshSlot(showRefresh) {
  const insp = $("btn-inspire");
  if (insp) insp.classList.toggle("hidden", !!showRefresh);
  const refr = $("btn-view-refresh");
  if (refr) refr.classList.toggle("hidden", !showRefresh);
}

// The slot must ALWAYS match the open full-page view. Deriving it from the
// live view state (instead of hard-coding on each open/close) kills the whole
// class of bugs where one view's close() wiped another view's refresh button.
function syncViewRefreshSlot() {
  const main = $("main");
  // Follow-ups deliberately has no toolbar refresh button, so it hides the
  // whole slot instead of borrowing it (inspire/refresh are both absent).
  if (isFollowupsOpen()) { setViewRefreshSlot(false); hideInspireSlot(); return; }
  const open = isTrashOpen() || isGroupsOpen() ||
    !!(main && main.classList.contains("cleanup-open"));
  setViewRefreshSlot(open);
}

function hideInspireSlot() {
  const insp = $("btn-inspire");
  if (insp) insp.classList.add("hidden");
}

// The refresh button in the toolbar slot dispatches to whichever view is open.
function runViewRefresh() {
  if ($("main").classList.contains("cleanup-open")) { runCleanupRefresh(); return; }
  if (isGroupsOpen()) { loadGroups(); return; }
  if (isTrashOpen()) { loadTrash(); return; }
}

function openCleanupFilterMenu() { setDrawer("filter", true); }

function closeCleanupFilterMenu() { setDrawer("filter", false); }
function closeCleanupFilterMenuNow() { setDrawer("filter", false, { instant: true }); }

function closeCleanupSortMenu() { setDrawer("sort", false); }
function closeCleanupSortMenuNow() { setDrawer("sort", false, { instant: true }); }

// Full-page views lay out the card grid against .trash-list / .followups-list
// / .cleanup-groups. The filter/sort drawers float OVER those views (they
// live outside the view element), so opening a drawer would cover the first
// card row — with hover X/delete buttons peeking around the drawer edges.
// This marks #main so CSS can push the view content down under the drawer.
function syncViewPanelOffset() {
  const main = $("main");
  if (!main) return;
  const fOpen = !$("filters").classList.contains("collapsed");
  const sOpen = !$("sort-menu").classList.contains("hidden");
  const cfOpen = $("cleanup-filter-menu") && !$("cleanup-filter-menu").classList.contains("hidden");
  const csOpen = $("cleanup-sort-menu") && !$("cleanup-sort-menu").classList.contains("hidden");
  main.classList.toggle("view-filter-open", fOpen && (isTrashOpen() || isFollowupsOpen()));
  main.classList.toggle("view-sort-open", sOpen && (isTrashOpen() || isFollowupsOpen()));
  main.classList.toggle("cleanup-panel-open", (cfOpen || csOpen) && $("main").classList.contains("cleanup-open"));
  // Publish the open drawer's real height. The CSS push used to be hardcoded
  // (57/44/50px) and went stale the moment a drawer grew — in follow-ups a
  // 93px drawer pushed the list only 57px, so the first card row sat 37px
  // under the drawer. Measure the box instead of guessing its size.
  const panel = fOpen ? $("filters")
    : sOpen ? $("sort-menu")
    : cfOpen ? $("cleanup-filter-menu")
    : csOpen ? $("cleanup-sort-menu")
    : null;
  // Push from the panel's real BOTTOM, not its height. Height + 1 left 2px of
  // page background between the drawer's bottom border and the first card row,
  // which read as a second line. This also self-corrects for any header stack.
  const view = isFollowupsOpen() ? $("followups")
    : isTrashOpen() ? $("trash")
    : $("main").classList.contains("cleanup-open") ? $("cleanup")
    : null;
  const toolsSel = isFollowupsOpen() ? ".followups-tools"
    : isTrashOpen() ? ".trash-tools"
    : $("main").classList.contains("cleanup-open") ? ".cleanup-tools"
    : "";
  const tools = toolsSel ? document.querySelector(toolsSel) : null;
  const toolsH = tools ? Math.ceil(tools.getBoundingClientRect().height) : 0;
  document.documentElement.style.setProperty("--view-tools-h", toolsH + "px");
  // The list's natural top sits right under the tools row (view top + tools
  // height). The push must carry it from there to the drawer's bottom border —
  // measuring from the view top instead overshot by the tools height (143px
  // against a 92px drawer), which is what left the stray 1px line.
  const push = panel && view
    // round, not ceil: the drawer's bottom lands on a fractional pixel
    // (214.43), so ceil turned a 0px gap into 1px of page background — the
    // second line. Rounding keeps it flush.
    ? Math.max(0, Math.round(
        panel.getBoundingClientRect().bottom
        - view.getBoundingClientRect().top
        - toolsH))
    : 0;
  document.documentElement.style.setProperty("--panel-push", push + "px");
  // The drawer's sticky `top` has to land exactly on the tools row's bottom
  // edge. It was a hardcoded 51/52px against a 50px row, so 1px of page
  // background sat between the row's border-bottom and the drawer's top edge
  // and read as a second line. A negative margin could not fix it: sticky pins
  // to `top`, so the margin never moved it. Measure the row instead.

}

const CLEANUP_EVIDENCE = [
  { value: "source", label: "same link" },
  { value: "media", label: "same image" },
  { value: "image", label: "same picture" },
  { value: "empty", label: "empty link" },
];



function applyCleanupFilter(value) {
  cleanupFilter = value;
  cleanupSel = {};
  const bar = $("cleanup-bulk-bar");
  if (bar) bar.classList.add("hidden");
  const del = $("cleanup-delete");
  if (del) del.setAttribute("data-state", "idle");
  closeCleanupSortMenu();
  renderCleanupFilterChips();
  syncCleanupTypeDeleteBtn();
  if (cleanupGroups.length) renderCleanupGroups(cleanupGroups);
}

function renderCleanupFilterChips() {
  const wrap = $("chips-cleanup-evidence");
  if (!wrap) return;
  const cur = cleanupFilter;
  const all = document.createElement("button");
  all.className = "chip" + (cur === "" ? " active" : "");
  all.textContent = "all";
  all.addEventListener("click", (e) => {
    // The re-render detaches this button before the click bubbles; without
    // stopPropagation the document outside-click handler sees a detached
    // target (closest('#cleanup') === null) and closes the whole view.
    e.stopPropagation();
    if (cleanupFilter !== "") applyCleanupFilter("");
  });
  wrap.innerHTML = "";
  wrap.appendChild(all);
  for (const ev of CLEANUP_EVIDENCE) {
    const count = cleanupGroups.filter((g) => (g.evidence || []).includes(ev.value)).length;
    const btn = document.createElement("button");
    btn.className = "chip" + (cur === ev.value ? " active" : "");
    const lbl = document.createElement("span");
    lbl.textContent = ev.label;
    btn.appendChild(lbl);
    const cnt = document.createElement("span");
    cnt.className = "cnt";
    cnt.textContent = count;
    btn.appendChild(cnt);
    btn.addEventListener("click", (e) => {
      // Same detachment issue as the "all" chip: keep the click from
      // bubbling to the document outside-click handler.
      e.stopPropagation();
      applyCleanupFilter(cur === ev.value ? "" : ev.value);
    });
    wrap.appendChild(btn);
  }
}

function closeCleanupView() {
  replaceViewFor("cleanup");
  $("main").classList.remove("cleanup-open");
  $("cleanup").classList.add("hidden");
  $("cleanup-groups").innerHTML = "";
  cleanupGroups = [];
  cleanupSel = {};
  cleanupFilter = "";
  cleanupScanned = 0;
  disconnectCleanupObserver();
  // Restore the search-box slot: only a full-page view keeps the refresh
  // button; derive from what is actually open (2026-08-26: an unconditional
  // reset here made cleanup's row-refresh revert the slot to inspire).
  syncViewRefreshSlot();
  $("search-q").placeholder = "search the vault…";
  cleanupQuery = "";
  syncSortUI(); // sort button title returns to the vault sort
  const bar = $("cleanup-bulk-bar");
  if (bar) bar.classList.add("hidden");
  const count = $("cleanup-bulk-count");
  if (count) count.textContent = "0";
  const del = $("cleanup-delete");
  if (del) del.setAttribute("data-state", "idle");
  // The cleanup drawers go with the view; the toolbar returns to the vault.
  resetDrawers();
  syncCleanupTypeDeleteBtn();
  syncViewPanelOffset();
}
function openCleanupView() {
  collapseHoverRail();
  // Both vault drawers close before the view flips: the toolbar now belongs to
  // cleanup, and each button must show its closed glyph.
  closeDetail();
  closeInspireView();
  closeFollowupsView(); // full-page views are exclusive
  closeTrashView();
  closeGroupsView();
  $("settings").classList.add("hidden");
  fadeInView($("cleanup"));
  $("main").classList.add("cleanup-open");
  // From the search box: hide inspire, show the view refresh in its slot.
  setViewRefreshSlot(true);
  resetDrawers();
  renderCleanupSortMenu();
  syncGridSizeButton();
  $("search-q").placeholder = "search groups…";
  runCleanupScan();
  pushView("cleanup");
}
$("btn-cleanup").addEventListener("click", (e) => {
  e.stopPropagation();
  const view = $("cleanup");
  if (view.classList.contains("hidden")) openCleanupView();
});
function runCleanupRefresh() {
  cleanupSel = {};
  const bar = $("cleanup-bulk-bar");
  if (bar) bar.classList.add("hidden");
  runCleanupScan();
}
$("btn-view-refresh").addEventListener("click", runViewRefresh);
$("btn-cleanup-filters").addEventListener("click", (e) => {
  e.stopPropagation();
  setDrawer("filter", !drawerIntent.filter);
});
$("btn-cleanup-sort").addEventListener("click", (e) => {
  e.stopPropagation();
  setDrawer("sort", !drawerIntent.sort);
});

async function runCleanupScan() {
  const status = $("cleanup-status");
  $("cleanup-bulk-bar").classList.add("hidden");
  const td = $("cleanup-type-delete");
  if (td) td.classList.add("hidden");
  status.className = "import-status";
  status.textContent = "scanning for similar posts…";
  $("cleanup-groups").innerHTML = "";
  cleanupGroups = [];
  cleanupSel = {};
  try {
    const data = await api("/api/cleanup/groups");
    if (data.error) throw new Error(data.error);
    status.className = "import-status";
    cleanupScanned = Number(data.scanned || 0);
    if (!data.groups || !data.groups.length) {
      status.textContent = "no similar posts found across " + cleanupScanned.toLocaleString() + " saved";
      cleanupGroups = [];
      renderCleanupFilterChips();
      syncCleanupTypeDeleteBtn();
      revealView($("cleanup"));
      return;
    }
    cleanupGroups = data.groups;
    renderCleanupFilterChips();
    renderCleanupSortMenu();
    renderCleanupGroups(data.groups);
    revealView($("cleanup"));
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "cleanup scan failed: " + err.message;
  }
}

// One word for what makes these two the same: link, picture, or empty.
function evidenceWord(group) {
  const ev = group.evidence || [];
  if (ev.includes("source")) return "link";
  if (ev.includes("media") || ev.includes("image")) return "picture";
  if (ev.includes("empty")) return "empty";
  return "similar";
}

// Cleanup icons.
const CLEANUP_ICON_KEEP = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12.5l5 5L20 6.5"/></svg>';
const CLEANUP_ICON_DEL = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';
const CLEANUP_ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13"/></svg>';

// Cleanup is a flat list: one card per copy that should go. No groups, no
// sections, no keeper cards. Rescuing a card leaves it in the vault and the id
// is remembered so the next scan does not offer it again.
function cleanupDupeRows(groups) {
  const rows = [];
  for (const g of groups) {
    const keeper = (g.members || []).find((m) => m.id === g.leader) || null;
    const ev = evidenceWord(g);
    for (const m of g.members || []) {
      if (keeper && m.id === keeper.id) continue;
      const keeperTitle = keeper ? (keeper.title || keeper.url || "") : "";
      rows.push({
        id: m.id,
        title: m.title || m.url || "",
        cover: m.cover,
        url: m.url,
        saved_at: m.saved_at || "",
        ev,
        gev: g.evidence || [],
        why: keeper ? `${ev} duplicate of “${keeperTitle.slice(0, 60)}”` : "saved with no url",
      });
    }
  }
  return rows;
}

function cleanupRescuedList() {
  const raw = settings && settings.cleanupRescued;
  return Array.isArray(raw) ? raw : [];
}

function rescueCleanupItem(id) {
  const list = cleanupRescuedList().filter((x) => x !== id);
  list.push(id);
  settings.cleanupRescued = list.slice(-500);
  saveSettings();
}

function cleanupDupeHtml(row) {
  const ar = coverAR(row);
  const inner = row.cover && row.cover.thumb
    ? `<div class="cleanup-ph" data-ph="${esc(row.cover.thumb)}" data-id="${esc(row.id)}" style="aspect-ratio:${ar}"><span class="thumb-skeleton" aria-hidden="true"></span></div>`
    : `<div class="cleanup-ph" style="aspect-ratio:${ar}"></div>`;
  return `<article class="cleanup-dupe" data-id="${esc(row.id)}" data-ar="${ar}" title="${esc(row.why)}">
    ${inner}
    <button class="cleanup-badge" type="button" title="${esc(row.why)} — click to keep this copy">${CLEANUP_ICON_DEL}</button>
  </article>`;
}

function renderCleanupGroups(groups) {
  cleanupGroups = groups;
  const rescued = new Set(cleanupRescuedList());
  let rows = cleanupDupeRows(groups).filter((r) => {
    if (rescued.has(r.id)) return false;
    return !cleanupFilter || r.gev.includes(cleanupFilter);
  });
  const q = cleanupQuery.trim().toLowerCase();
  if (q) rows = rows.filter((r) => (r.title + " " + r.why).toLowerCase().includes(q));
  const ascending = cleanupSort === "oldest";
  rows.sort((a, b) => ascending
    ? String(a.saved_at).localeCompare(String(b.saved_at))
    : String(b.saved_at).localeCompare(String(a.saved_at)));
  const status = $("cleanup-status");
  status.className = "import-status";
  const n = rows.length;
  status.textContent = `${n} cop${n === 1 ? "y" : "ies"} to review · ${Number(cleanupScanned || 0).toLocaleString()} scanned · click keep moves it out of this list`;
  const wrap = $("cleanup-groups");
  wrap.innerHTML = rows.map(cleanupDupeHtml).join("");
  cleanupSel = {};
  for (const r of rows) cleanupSel[r.id] = false;
  wrap.querySelectorAll(".cleanup-dupe").forEach((card) => {
    const id = card.dataset.id;
    const badge = card.querySelector(".cleanup-badge");
    if (badge) badge.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      rescueCleanupItem(id);
      delete cleanupSel[id];
      card.remove();
      syncCleanupDeleteBar();
      cleanupMasonry();
    });
    card.addEventListener("click", () => openDetail(id));
  });
  hydrateCleanupMedia(wrap);
  syncCleanupDeleteBar();
  applyCleanupGridSize();
  cleanupMasonry();
}

let cleanupCardObserver = null;

function observeCleanupMedia(ph) {
  if (!cleanupCardObserver) {
    cleanupCardObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        if (el.dataset.loaded) continue;
        el.dataset.loaded = "1";
        cleanupCardObserver.unobserve(el);
        hydrateCleanupPh(el);
      }
    }, { rootMargin: "300px" });
  }
  cleanupCardObserver.observe(ph);
}

function hydrateCleanupPh(ph) {
  authedBlob(ph.dataset.ph).then((url) => {
    if (!ph.isConnected) return;
    const im = document.createElement("img");
    im.className = "cleanup-img";
    im.style.aspectRatio = ph.style.aspectRatio || "1";
    im.loading = "eager";
    im.decoding = "async";
    const reveal = () => {
      if (!ph.isConnected) return;
      ph.replaceWith(im);
    };
    im.addEventListener("load", reveal, { once: true });
    im.addEventListener("error", () => {
      if (!ph.isConnected) return;
      ph.classList.add("media-unavailable");
      ph.innerHTML = '<span class="media-status-mark">×</span>';
    }, { once: true });
    im.src = url;
    if (im.complete && im.naturalWidth) reveal();
  }).catch(() => {
    if (!ph.isConnected) return;
    ph.classList.add("media-unavailable");
    ph.innerHTML = '<span class="media-status-mark">×</span>';
  });
}

function hydrateCleanupMedia(root) {
  if (!root) return;
  // Lazy: a cleanup review can hold hundreds of groups (~1,000+ member
  // thumbs). Observe so blobs download as groups approach the viewport,
  // never all at once on open.
  root.querySelectorAll(".cleanup-ph[data-ph]").forEach((ph) => {
    if (ph.dataset.loaded) return;
    observeCleanupMedia(ph);
  });
}

function disconnectCleanupObserver() {
  if (cleanupCardObserver) {
    cleanupCardObserver.disconnect();
    cleanupCardObserver = null;
  }
}

// Per-group delete: only the copies marked delete in THIS group go; every card
// marked keep stays. The top bar still works for a whole-page sweep.


// Dismissed groups: "nothing to do here" must survive a reload, so the
// signature (sorted member ids) goes into the server-backed settings blob and
// the group never renders again.
// Hashed on purpose: the settings blob is capped at 20 KB server-side, and raw
// id lists would blow past that after a few hundred dismissals.

function cleanupDismissedList() {
  const raw = settings && settings.cleanupDismissed;
  return Array.isArray(raw) ? raw : [];
}



function syncCleanupDeleteBar() {
  const delIds = Object.entries(cleanupSel).filter(([, keep]) => !keep).map(([id]) => id);
  const bar = $("cleanup-bulk-bar");
  const count = $("cleanup-bulk-count");
  const del = $("cleanup-delete");
  if (!delIds.length) {
    bar.classList.add("hidden");
    del.setAttribute("data-state", "idle");
    return;
  }
  bar.classList.remove("hidden");
  count.textContent = delIds.length;
  del.title = `delete ${delIds.length} post${delIds.length === 1 ? "" : "s"}`;
}

$("cleanup-delete").addEventListener("click", async (e) => {
  const del = $("cleanup-delete");
  const bar = $("cleanup-bulk-bar");
  const count = $("cleanup-bulk-count");
  const delIds = Object.entries(cleanupSel).filter(([, keep]) => !keep).map(([id]) => id);
  if (!delIds.length) return;
  if (!window.confirm(`delete ${delIds.length} post${delIds.length === 1 ? "" : "s"}?`)) return;
  const status = $("cleanup-status");
  del.disabled = true;
  del.title = "deleting…";
  status.className = "import-status";
  status.textContent = `deleting ${delIds.length} posts…`;
  try {
    const result = await api("/api/cleanup/delete", { method: "POST", body: { ids: delIds } });
    status.className = "import-status success";
    status.textContent = `deleted ${Number(result.deleted || 0).toLocaleString()} · ${Number(result.missing || 0).toLocaleString()} missing`;
    const trashedIds = delIds.filter((id) => !(result.missing || []).includes(id));
    if (trashedIds.length) pushUndo(`trashed ${trashedIds.length} cards`, () => restoreItems(trashedIds));
    // Rebuild selection state and rescan.
    cleanupSel = {};
    cleanupGroups = [];
    del.setAttribute("data-state", "idle");
    bar.classList.add("hidden");
    if (count) count.textContent = "0";
    await runCleanupScan();
    const meta = await api("/api/meta");
    hydrateMeta(meta);
    state.offset = 0;
    state.seed = Math.floor(Math.random() * 1e9);
    await refresh({ replace: true });
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "delete failed: " + err.message;
    del.setAttribute("data-state", "idle");
    syncCleanupDeleteBar();
  } finally {
    del.disabled = false;
  }
});

/* ---- one-click: delete every non-suggested member (active type or ALL) ---- */
// Count = non-leader members. With an evidence filter active, only groups of
// that evidence count; with no filter ("all"), every group counts — the same
// set the backend /api/cleanup/delete-type resolves for channel "all".
function cleanupMarkedDeleteIds() {
  // Only what is visible and still marked delete. Dismissed groups are gone
  // from the DOM, so their copies can never be swept by accident.
  return [...document.querySelectorAll("#cleanup-groups .cleanup-dupe")]
    .filter((c) => cleanupSel[c.dataset.id] === false)
    .map((c) => c.dataset.id);
}

function cleanupTypeDeleteCount() {
  return cleanupMarkedDeleteIds().length;
}

function cleanupTypeDeleteLabel() {
  if (!cleanupFilter) return "";
  return CLEANUP_EVIDENCE.find((e) => e.value === cleanupFilter)?.label || cleanupFilter;
}

function syncCleanupTypeDeleteBtn() {
  const btn = $("cleanup-type-delete");
  if (!btn) return;
  const n = cleanupTypeDeleteCount();
  if (!n) { btn.classList.add("hidden"); return; }
  btn.classList.remove("hidden");
  const label = cleanupTypeDeleteLabel();
  // Empty-link groups have NO suggested keeper (leader is None): every
  // member is a delete candidate, so phrase the action as a plain sweep,
  // not "keep the suggested keeper".
  const title = label === "empty link"
    ? `delete ${n} empty link posts (no URL saved)`
    : label
      ? `keep the suggested keeper, delete ${n} other ${label} posts`
      : `keep the suggested keeper, delete ${n} copies across all groups`;
  btn.title = title;
  btn.setAttribute("aria-label", title);
}

$("cleanup-type-delete").addEventListener("click", async (e) => {
  e.stopPropagation();
  const btn = $("cleanup-type-delete");
  const n = cleanupTypeDeleteCount();
  if (!n) { btn.classList.add("hidden"); return; }
  const label = cleanupTypeDeleteLabel();
  const scope = label ? `${label} ` : "";
  let msg;
  if (label === "empty link") {
    msg = `delete ${n} empty link posts? No URL was saved for them.`;
  } else if (label) {
    msg = `delete ${n} non-suggested ${label} posts? The suggested keeper in each group stays.`;
  } else {
    msg = `delete ${n} non-suggested posts? The suggested keeper in each group stays.`;
  }
  if (!window.confirm(msg)) return;
  const ids = cleanupMarkedDeleteIds();
  if (!ids.length) return;
  btn.disabled = true;
  const status = $("cleanup-status");
  status.className = "import-status";
  status.textContent = `deleting ${n} ${scope}posts…`;
  try {
    const result = await api("/api/cleanup/delete", { method: "POST", body: { ids } });
    status.className = "import-status success";
    status.textContent = `deleted ${Number(result.deleted || 0).toLocaleString()} · ${Number(result.missing || 0).toLocaleString()} missing`;
    const trashedIds = ids.filter((id) => !(result.missing || []).includes(id));
    if (trashedIds.length) pushUndo(`trashed ${trashedIds.length} cards`, () => restoreItems(trashedIds));
    cleanupSel = {};
    cleanupGroups = [];
    btn.classList.add("hidden");
    const bar = $("cleanup-bulk-bar");
    if (bar) bar.classList.add("hidden");
    const count = $("cleanup-bulk-count");
    if (count) count.textContent = "0";
    const del = $("cleanup-delete");
    if (del) del.setAttribute("data-state", "idle");
    await runCleanupScan();
    const meta = await api("/api/meta");
    hydrateMeta(meta);
    state.offset = 0;
    state.seed = Math.floor(Math.random() * 1e9);
    await refresh({ replace: true });
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "delete failed: " + err.message;
  } finally {
    btn.disabled = false;
  }
});

/* ---------- groups (similarity clusters, server-side k-means) ----------
   Tiles render the cluster list; a tile click (or the shuffle button) swaps
   to the group detail: the same .card component as the vault grid, so card
   clicks reuse the shared openDetail(). Cover thumbs resolve each covers[]
   item id through /api/items/{id} (cached), then lazy-load like any card. */
let groupsOpen = false;
let groupsCluster = null;     // the one cluster on screen
let groupsItems = [];         // its cards
let groupsMatched = -1;       // how many pass the current filter (-1 = unknown)
const groupsSeen = new Set(); // cluster ids already shown — sent to /random as exclude
let groupsFilter = { kind: "", source: "", hue: "", tag: "" };

function isGroupsOpen() { return groupsOpen; }

function closeGroupsView() {
  // The groups view was removed from the page. Every other view calls this on
  // open, so a missing element here used to throw and kill the tab switch.
  if (!$("groups")) {
    $("main").classList.remove("groups-open");
    return;
  }
  replaceViewFor("groups");
  $("main").classList.remove("groups-open");
  $("groups").classList.add("hidden");
  $("groups-items").innerHTML = "";
  groupsCluster = null;
  groupsItems = [];
  groupsMatched = -1;
  groupsFilter = { kind: "", source: "", hue: "", tag: "" };
  $("filters").classList.remove("groups-mode");
  $("search-q").placeholder = "search the vault…";
  syncViewRefreshSlot();
  syncViewPanelOffset();
  // our rows replaced the vault's, so put all four back
  if (lastMeta) {
    for (const group of ["kind", "source", "hue", "tag"]) {
      if ($("chips-" + group)) renderChips(group, lastMeta[group + "s"]);
    }
  }
  syncGridSizeButton();
}

function openGroupsView() {
  // The groups view is gone; the clustering API is no longer served either.
  if (!$("groups")) return;
  $("sort-menu").classList.add("hidden");
  $("filters").classList.add("collapsed");
  closeDetail();
  closeInspireView();
  closeCleanupView();
  closeFollowupsView(); // full-page views are exclusive
  closeTrashView();
  $("settings").classList.add("hidden");
  collapseHoverRail();
  groupsOpen = true;
  $("groups").classList.remove("hidden");
  $("main").classList.add("groups-open");
  $("search-q").placeholder = "search the vault…";
  $("filters").classList.add("groups-mode");
  setViewRefreshSlot(true);
  if (lastMeta) renderGroupChips();
  loadGroupRandom();
  pushView("groups");
}
const groupsNavBtn = $("btn-groups");
if (groupsNavBtn) groupsNavBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  const view = $("groups");
  if (view && view.classList.contains("hidden")) openGroupsView();
});

/* One cluster at a time. No tile list, no cluster names. */
async function loadGroupRandom() {
  const status = $("groups-status");
  status.className = "import-status";
  status.textContent = "loading cluster…";
  const params = new URLSearchParams({ min_size: "6", limit: "120" });
  if (groupsSeen.size) params.set("exclude", Array.from(groupsSeen).slice(-12).join(","));
  for (const k of ["kind", "source", "hue", "tag"]) {
    if (groupsFilter[k]) params.set(k, groupsFilter[k]);
  }
  try {
    const data = await api("/api/groups/random?" + params.toString());
    if (data.error) throw new Error(data.error);
    if (data.cluster && data.cluster.id != null) {
      groupsSeen.add(String(data.cluster.id));
      while (groupsSeen.size > 24) groupsSeen.delete(groupsSeen.values().next().value);
    }
    renderGroup(data.cluster || {}, data.items || [], data.cluster ? data.cluster.matched : -1);
  } catch (err) {
    if (err.message === "auth required") return;
    status.className = "import-status error";
    status.textContent = "cluster failed: " + err.message;
  }
}

/* Filters narrow the cluster on screen. If nothing survives them, the server
   is asked for a cluster that does have matches. */
async function applyGroupsFilters() {
  if (!groupsCluster || !groupsCluster.id) return loadGroupRandom();
  const params = new URLSearchParams({ limit: "120" });
  for (const k of ["kind", "source", "hue", "tag"]) {
    if (groupsFilter[k]) params.set(k, groupsFilter[k]);
  }
  try {
    const data = await api("/api/groups/" + encodeURIComponent(groupsCluster.id) + "?" + params.toString());
    if (data.error) throw new Error(data.error);
    const items = data.items || [];
    const active = Object.values(groupsFilter).some(Boolean);
    if (!items.length && active) return loadGroupRandom();
    renderGroup(data.cluster || groupsCluster, items, data.cluster ? data.cluster.matched : -1);
  } catch (err) {
    if (err.message === "auth required") return;
    $("groups-status").textContent = "filter failed: " + err.message;
  }
}

function renderGroup(cluster, items, matched) {
  groupsCluster = cluster;
  groupsItems = Array.isArray(items) ? items : [];
  groupsMatched = typeof matched === "number" ? matched : -1;
  const total = Number(cluster.size || 0);
  const shown = groupsItems.length;
  $("groups-status").className = "import-status";
  $("groups-status").textContent = total > shown
    ? `${shown} of ${total}`
    : `${shown} ${shown === 1 ? "card" : "cards"}`;
  const wrap = $("groups-items");
  if (!shown) {
    wrap.innerHTML = '<div class="groups-empty">nothing in this cluster — next for another.</div>';
    wrap.style.height = "";
    return;
  }
  wrap.innerHTML = groupsItems.map(cardHtml).join("");
  wrap.querySelectorAll(".card-img.placeholder[data-media]").forEach((ph) => {
    if (!ph.dataset.loaded) observeCardLoad(ph);
  });
  requestAnimationFrame(groupsMasonry);
}

function groupChipRow(container, name, options, current) {
  if (!container) return;
  container.innerHTML = "";
  const all = document.createElement("button");
  all.className = "chip" + (current === "" ? " active" : "");
  all.textContent = "all";
  all.addEventListener("click", () => {
    groupsFilter[name] = "";
    renderGroupChips();
    applyGroupsFilters();
  });
  container.appendChild(all);
  for (const [value, count] of options) {
    const btn = document.createElement("button");
    btn.className = "chip" + (current === value ? " active" : "");
    btn.appendChild(document.createTextNode(value));
    if (typeof count === "number") {
      const cnt = document.createElement("span");
      cnt.className = "cnt";
      cnt.textContent = count;
      btn.appendChild(cnt);
    }
    btn.addEventListener("click", () => {
      groupsFilter[name] = current === value ? "" : value;
      renderGroupChips();
      applyGroupsFilters();
    });
    container.appendChild(btn);
  }
}

function renderGroupChips() {
  if (!lastMeta) return;
  groupChipRow($("chips-kind"), "kind", lastMeta.kinds || [], groupsFilter.kind);
  groupChipRow($("chips-source"), "source", lastMeta.sources || [], groupsFilter.source);
  groupChipRow($("chips-hue"), "hue", lastMeta.hues || [], groupsFilter.hue);
  groupChipRow($("chips-tag"), "tag", lastMeta.tags || [], groupsFilter.tag);
}

function groupsMasonry() {
  const grid = $("groups-items");
  if (!grid) return;
  const cards = [...grid.querySelectorAll(".card")];
  if (!cards.length) { grid.style.height = ""; return; }
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const padL = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
  const padR = parseFloat(getComputedStyle(grid).paddingRight) || 0;
  const padT = parseFloat(getComputedStyle(grid).paddingTop) || 0;
  const width = grid.clientWidth - padL - padR;
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  for (let i = 0; i < cards.length; i++) cards[i].style.width = colW + "px";
  for (let i = 0; i < cards.length; i++) heights[i] = cards[i].offsetHeight;
  const tops = new Array(cols).fill(0);
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    card.style.setProperty("--stagger", Math.min(i, 14));
    let best = 0;
    for (let c = 1; c < cols; c++) if (tops[c] < tops[best]) best = c;
    card.style.left = (padL + best * (colW + gap)) + "px";
    card.style.top = (padT + tops[best]) + "px";
    tops[best] += heights[i] + gap;
  }
  grid.style.height = (padT + Math.max(...tops, 0)) + "px";
}

/* Delegated, bound once — re-renders must not stack listeners. */
if ($("groups-shuffle")) $("groups-shuffle").addEventListener("click", (e) => {
  e.stopPropagation();
  loadGroupRandom();
});
if ($("groups-items")) $("groups-items").addEventListener("click", async (e) => {
  const hoverBtn = e.target.closest(".card-hover-btn");
  const card = e.target.closest(".card");
  if (hoverBtn) {
    e.preventDefault();
    e.stopPropagation();
    const id = hoverBtn.dataset.cardId;
    if (!id) return;
    if (hoverBtn.classList.contains("card-hover-open")) {
      openExternalUrl(hoverBtn.dataset.url);
      return;
    }
    if (hoverBtn.classList.contains("card-hover-copy")) {
      copyCardContent(id).then((message) => {
        flashHoverButton(hoverBtn, true, message);
      }).catch((err) => {
        flashHoverButton(hoverBtn, false, err.message);
      });
      return;
    }
    if (hoverBtn.classList.contains("card-hover-inspire")) {
      if (steerHoldSwallowed(hoverBtn)) return;
      $("sort-menu").classList.add("hidden");
      $("filters").classList.add("collapsed");
      closeGroupsView();
      openInspireView();
      runInspire("", id);
      return;
    }
    if (hoverBtn.classList.contains("card-hover-refresh")) {
      refreshCardFromHover(hoverBtn, id, groupsMasonry);
      return;
    }
    if (hoverBtn.classList.contains("card-hover-delete")) {
      const ok = await deleteItem(id);
      if (ok) {
        const c = hoverBtn.closest(".card");
        if (c) { c.remove(); groupsMasonry(); }
      }
      return;
    }
    return;
  }
  if (!card) return;
  if (e.button !== 0) return;
  if (card.classList.contains("card-unavailable")) return;
  pulseCard(card);
  openDetail(card.dataset.id);
});

/* ---------- avatar menu / logout ---------- */
$("avatar").addEventListener("click", (e) => {
  e.stopPropagation();
  $("sort-menu").classList.add("hidden");
  closeDetail();
  closeCleanupView();
  closeInspireView();
  closeFollowupsView(); // settings is a full-page view too
  closeTrashView();
  closeGroupsView();
  $("filters").classList.add("collapsed");
  syncTopbarVar(); // the toolbar just went display:none; do not keep its height
  syncSettingsUI();
  // Unhide LAST: the settings form is built synchronously, so revealing it first
  // meant the reveal was buried under that build and the page just appeared.
  fadeInView($("settings"));
  requestAnimationFrame(() => revealView($("settings")));
  pushView("settings");
});

// Toolbar clicks (search/filters/sort/grid-size, including their icon SVGs)
// always mark a recent hit. The outside-click handler below honors it, so
// using any vault control never closes the follow-ups or cleanup views.
document.querySelectorAll("#toolbar, #filters, #sort-menu").forEach((el) => {
  el.addEventListener("click", () => { window.__toolbarHit = Date.now(); }, { passive: true });
});

document.addEventListener("click", (e) => {
  // Mobile chrome is a view SWITCHER, not a click outside the view. The bottom
  // bar and the command drawer replay a chip; without this the view opened by
  // that chip was closed again by this same handler, so follow-ups / inspire /
  // cleanup looked dead on a phone (settings survived only because it is not in
  // the close list below).
  // #fab-wrap too: the FAB is the per-tab verb button, so tapping it must not
  // read as "clicked outside the view" and close follow-ups / inspire before
  // its own sheet opens.
  // #cmd-park holds panels that were parked out of the drawer; a dismiss can
  // reparent the clicked chip there before this handler runs, so it has to count
  // as chrome too or the view it belongs to closes behind it.
  const chromeHit = !!(e.target.closest && e.target.closest("#mobnav, #cmd-overlay, #fab-wrap, #cmd-park"));
  const toolbarHit = chromeHit || (window.__toolbarHit && Date.now() - window.__toolbarHit < 700);
  // A click that re-renders its own list detaches the clicked node mid-dispatch;
  // closest() then fails on the orphaned target and the view would wrongly close.
  const gone = e.target instanceof Element && !e.target.isConnected;
  // Drawers close on an outside click through the owner, so their button glyph
  // flips back in the same step. The vault filter drawer is sticky on purpose
  // (posts/trash/follow-ups browse with it open) — only cleanup's closes here.
  if (!e.target.closest("#sort-menu") && !e.target.closest("#btn-sort") &&
      !e.target.closest("#cleanup-sort-menu") && !e.target.closest("#btn-cleanup-sort")) {
    if (drawerIntent.sort) setDrawer("sort", false);
  }
  if (drawerIntent.filter && drawerView() === "cleanup" &&
      !e.target.closest("#cleanup-filter-menu") && !e.target.closest("#btn-filters") &&
      !e.target.closest("#btn-cleanup-filters")) {
    setDrawer("filter", false);
  }
  if (!gone && !e.target.closest("#cleanup") && !e.target.closest("#btn-cleanup") && !e.target.closest("#followups") && !e.target.closest("#btn-followups") && !e.target.closest("#detail") && !e.target.closest(".topbar") && !toolbarHit) {
    closeCleanupView();
  }
  if (!gone && !e.target.closest("#followups") && !e.target.closest("#btn-followups") && !e.target.closest("#detail") && !e.target.closest("#recipe-reader") && !e.target.closest(".topbar") && !toolbarHit) {
    closeFollowupsView();
  }
  if (!gone && !e.target.closest("#groups") && !e.target.closest("#btn-groups") && !e.target.closest("#detail") && !e.target.closest(".topbar") && !toolbarHit) {
    closeGroupsView();
  }
  if (!gone && !e.target.closest("#trash") && !e.target.closest("#btn-trash") && !e.target.closest("#detail") && !e.target.closest(".topbar") && !toolbarHit) {
    closeTrashView();
  }
  if (!gone && !toolbarHit && !e.target.closest("#inspire") && !e.target.closest("#btn-inspire") && !e.target.closest("#btn-inspire-nav") && !e.target.closest("#search-form") && !e.target.closest("#detail") && !e.target.closest("#bulk-bar") && !e.target.closest(".topbar")) closeInspireView();
});
function logout() {
  localStorage.removeItem(AUTH_KEY);
  state.creds = null;
  clearBlobCache();
  $("settings").classList.add("hidden");
  showLogin();
}

/* ---------- settings store ---------- */
const SETTINGS_KEY = "te_settings_v1";
const GRID_SIZE = { min: 120, max: 420, step: 10, default: 260 };
const GRID_SIZE_PRESETS = { dense: 150, regular: 260, exploded: 380 };
function gridSizePreset(value) {
  const n = Number(value);
  const entries = Object.entries(GRID_SIZE_PRESETS);
  return entries.reduce((best, entry) => Math.abs(entry[1] - n) < Math.abs(best[1] - n) ? entry : best, entries[1])[0];
}
function normalizeGridSize(value) {
  const legacy = { compact: 220, standard: 300, spacious: 360 };
  const raw = typeof value === "string" && GRID_SIZE_PRESETS[value]
    ? GRID_SIZE_PRESETS[value]
    : typeof value === "string" && legacy[value]
      ? legacy[value]
      : Number(value);
  const n = Number.isFinite(raw) ? raw : GRID_SIZE.default;
  return GRID_SIZE_PRESETS[gridSizePreset(n)] || GRID_SIZE.default;
}
const BRIEF_KINDS = [
  ["auto", "auto"], ["website", "website"], ["app", "app"], ["game", "game"],
  ["object", "object"], ["electronics", "electronics"], ["3dprint", "3d print"],
  ["interior", "interior"], ["print", "print"],
];
const BRIEF_KIND_VALUES = BRIEF_KINDS.map(([v]) => v);
const DEFAULT_SETTINGS = {
  theme: "dark",
  style: "dithering",
  animations: true,
  gridSize: GRID_SIZE.default,
  sort: "random",
  sidebarOpen: false,
  briefKind: "auto",
  rows: { meta: false, note: false, explainer: false, similar: true },
  // brief (inspire direction) section collapse state, keyed by section label.
  // Empty = every section starts open; a key appears once you touch one.
  briefRows: {},
};
function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}");
    return {
      ...DEFAULT_SETTINGS,
      ...s,
      style: DEFAULT_SETTINGS.style,  // only dithering; flat was removed
      sort: ["random", "alpha_asc", "alpha_desc", "recent", "oldest", "frequent"].includes(s.sort) ? s.sort : DEFAULT_SETTINGS.sort,
      gridSize: normalizeGridSize(s.gridSize ?? s.density),
      briefKind: BRIEF_KIND_VALUES.includes(s.briefKind) ? s.briefKind : "auto",
      rows: { ...DEFAULT_SETTINGS.rows, ...(s.rows || {}) },
      briefRows: { ...(s.briefRows || {}) },
    };
  } catch (e) {
    return { ...DEFAULT_SETTINGS, rows: { ...DEFAULT_SETTINGS.rows }, briefRows: {} };
  }
}
let settings = loadSettings();
state.sort = settings.sort;
let settingsSyncTimer = null;
let settingsSyncReady = false;
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  if (!settingsSyncReady || !state.creds) return;
  clearTimeout(settingsSyncTimer);
  settingsSyncTimer = setTimeout(() => {
    api("/api/settings", { method: "PUT", body: { settings } }).catch(() => {});
  }, 180);
}
async function loadServerSettings() {
  try {
    const data = await api("/api/settings");
    if (data.settings && typeof data.settings === "object") {
      const remote = data.settings;
  settings = {
        ...DEFAULT_SETTINGS,
        ...remote,
        theme: remote.theme === "light" ? "light" : "dark",
        style: DEFAULT_SETTINGS.style,  // only dithering; flat was removed
        animations: remote.animations !== false,
        sort: ["random", "alpha_asc", "alpha_desc", "recent", "oldest", "frequent"].includes(remote.sort) ? remote.sort : DEFAULT_SETTINGS.sort,
        gridSize: normalizeGridSize(remote.gridSize ?? remote.density),
        briefKind: BRIEF_KIND_VALUES.includes(remote.briefKind) ? remote.briefKind : "auto",
        rows: { ...DEFAULT_SETTINGS.rows, ...(remote.rows || {}) },
        briefRows: { ...(remote.briefRows || {}) },
      };
      state.sort = settings.sort;
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
      applySettings();
      if (typeof syncGridSizeButton === "function") syncGridSizeButton();
    } else {
      settingsSyncReady = true;
      saveSettings();
      return;
    }
    settingsSyncReady = true;
  } catch (err) {
    settingsSyncReady = true;
  }
}
function applySettings() {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.style = settings.style;
  document.documentElement.classList.toggle("no-anim", !settings.animations);
}
applySettings();
// NOTE: syncGridSizeButton() and initHuePopup() read ICONS/HUE_COLORS,
// which are const-declared LATER in this file. Calling them here hits the
// temporal dead zone and kills the whole script (blank app after refresh).
// They run at the top of boot() instead.

/* ---------- settings ui ---------- */
const $s = (sel) => $("settings").querySelector(sel);
function syncSettingsUI() {
  const username = $("settings-username");
  if (username) username.textContent = state.creds ? state.creds.user : "";
  for (const [seg, val] of [["#seg-theme", settings.theme]]) {
    $s(seg).querySelectorAll(".seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.v === val));
  }
  syncGridSizeButton();
  const sws = { "#sw-anim": settings.animations, "#sw-sidebar": settings.sidebarOpen };
  for (const k of Object.keys(DEFAULT_SETTINGS.rows)) sws["#sw-row-" + k] = settings.rows[k];
  for (const [sel, val] of Object.entries(sws)) {
    const el = $s(sel);
    if (el) el.setAttribute("aria-checked", String(val));
  }
}
$("btn-settings-logout").addEventListener("click", logout);
// NOTE: no click-outside-to-close on settings anymore. It is a full-page
// view like follow-ups/cleanup: only the X in its toolbar closes it.
$s("#seg-theme").querySelectorAll(".seg-btn").forEach((b) => b.addEventListener("click", () => {
  settings.theme = b.dataset.v; saveSettings(); applySettings(); syncSettingsUI();
}));
/* topbar grid-size toggle: dense -> regular -> exploded -> dense */
const GRID_ORDER = ["dense", "regular", "exploded"];
function syncGridSizeButton() {
  const btn = $("btn-gridsize");
  if (!btn) return;
  const preset = gridSizePreset(settings.gridSize);
  // swap the visible icon to match the current density
  const icWrap = btn.querySelector(".ic");
  const variant = ICONS["grid-" + preset] || ICONS["grid-regular"];
  if (icWrap) icWrap.innerHTML = variant;
  btn.title = "grid size: " + preset;
  btn.setAttribute("aria-label", "grid size: " + preset);
}
$("btn-gridsize").addEventListener("click", (e) => {
  e.stopPropagation();
  $("sort-menu").classList.add("hidden");
  if (isFollowupsOpen()) {
    // In the follow-ups the button drives the same density setting as the grid.
    const preset = gridSizePreset(settings.gridSize);
    const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
    settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
    saveSettings();
    syncGridSizeButton();
    fuMasonry();
    return;
  }
  if ($("main").classList.contains("cleanup-open")) {
    const preset = gridSizePreset(settings.gridSize);
    const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
    settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
    saveSettings();
    syncGridSizeButton();
    applyCleanupGridSize();
    cleanupMasonry();
    return;
  }
  if (isTrashOpen()) {
    const preset = gridSizePreset(settings.gridSize);
    const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
    settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
    saveSettings();
    syncGridSizeButton();
    trashMasonry();
    return;
  }
  const preset = gridSizePreset(settings.gridSize);
  const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
  settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
  saveSettings();
  syncGridSizeButton();
  masonry();
});
dbgMark("gridsize-handler-bound");
function bindSwitch(sel, key) {
  $s(sel).addEventListener("click", () => {
    settings[key] = !settings[key]; saveSettings(); applySettings(); syncSettingsUI();
  });
}
bindSwitch("#sw-anim", "animations");
bindSwitch("#sw-sidebar", "sidebarOpen");
for (const k of Object.keys(DEFAULT_SETTINGS.rows)) {
  $s("#sw-row-" + k).addEventListener("click", () => {
    settings.rows[k] = !settings.rows[k]; saveSettings(); syncSettingsUI();
  });
}
$("btn-settings-reset").addEventListener("click", () => {
  settings = { ...DEFAULT_SETTINGS, rows: { ...DEFAULT_SETTINGS.rows } };
  state.sort = settings.sort;
  saveSettings(); applySettings(); syncSettingsUI(); syncSortUI(); masonry();
});

/* ---------- sort ---------- */
const SORT_LABELS = {
  random: "random",
  alpha_asc: "alphabetical A to Z",
  alpha_desc: "alphabetical Z to A",
  recent: "recent to last",
  oldest: "last to recent",
  frequent: "frequently clicked",
};
function syncSortUI() {
  document.querySelectorAll("#sort-menu .sort-option").forEach((option) => {
    option.classList.toggle("active", option.dataset.sort === state.sort);
  });
  syncToolbarDrawers();
}
$("btn-sort").addEventListener("click", (e) => {
  e.stopPropagation();
  const open = drawerIntent.sort;
  // Opening the vault sort leaves whatever view is up: same as before.
  if (!open && drawerView() !== "cleanup") {
    if (!isTrashOpen()) closeCleanupView();
    closeInspireView();
    $("settings").classList.add("hidden");
  }
  setDrawer("sort", !open);
});
document.querySelectorAll(".sort-option").forEach((option) => option.addEventListener("click", (e) => {
  e.stopPropagation();
  state.sort = option.dataset.sort || "random";
  settings.sort = state.sort;
  saveSettings();
  // Keep the sort menu open after selecting, exactly like the filter drawer:
  // the user can try several options and closes it with the button/outside.
  state.offset = 0;
  syncSortUI();
  if (isFollowupsOpen()) renderFollowups();
  else if (isTrashOpen()) renderTrash();
  else refresh({ replace: true });
}));

/* ---------- icons ---------- */
const ICONS = {
  filters: '<svg viewBox="0 0 24 24"><polygon points="22 3 2 3 10 12.46 10 19 14 21 14 12.46 22 3"/></svg>',
  x: '<svg viewBox="0 0 24 24"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>',
  zap: '<svg viewBox="0 0 24 24"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="3" x2="12" y2="15"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" y1="11" x2="10" y2="17"/><line x1="14" y1="11" x2="14" y2="17"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="1"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>',
  external: '<svg viewBox="0 0 24 24"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>',
  restore: '<svg viewBox="0 0 24 24"><path d="M4 16h16v3H4"/><path d="M12 15V7"/><path d="M12 7l-4 3 8 0"/></svg>',
  "chev-r": '<svg viewBox="0 0 24 24"><polyline points="9 6 15 12 9 18"/></svg>',
  "chev-l": '<svg viewBox="0 0 24 24"><polyline points="15 6 9 12 15 18"/></svg>',
  "panel-open": '<svg viewBox="0 0 24 24"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>',
  "panel-close": '<svg viewBox="0 0 24 24"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>',
  instagram: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18"/><circle cx="12" cy="12" r="4"/><circle cx="17.5" cy="6.5" r="1" fill="currentColor" stroke="none"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>',
  check: '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="1"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>',
  play: '<svg viewBox="0 0 24 24"><polygon points="7 4 20 12 7 20 7 4"/></svg>',
  stack: '<svg viewBox="0 0 24 24"><rect x="3" y="7" width="13" height="13" rx="1"/><path d="M8 7V4h13v13h-3"/></svg>',
  minus: '<svg viewBox="0 0 24 24"><line x1="4" y1="12" x2="20" y2="12"/></svg>',
  "grid-dense": '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M4 4h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4zM4 10h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4zM4 16h4v4H4zm6 0h4v4h-4zm6 0h4v4h-4z"/></svg>',
  "grid-regular": '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M3 11V3h8v8zm0 10v-8h8v8zm10-10V3h8v8zm0 10v-8h8v8z"/></svg>',
  "grid-exploded": '<svg viewBox="0 0 24 24"><path fill="currentColor" stroke="none" d="M2 11V4h20v7zm8 9v-7h12v7zm-8 0v-7h6v7z"/></svg>',
};
function ic(name, cls = "") {
  return `<span class="ic ${cls}">${ICONS[name] || ""}</span>`;
}

async function copyText(text) {
  const value = String(text || "");
  if (!value) throw new Error("nothing to copy");
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch (err) {
      // Plain HTTP and browser permission rules can reject the Clipboard API.
    }
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  area.style.top = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  area.focus();
  area.select();
  area.setSelectionRange(0, area.value.length);
  let copied = false;
  try {
    copied = document.execCommand("copy");
  } finally {
    area.remove();
  }
  if (!copied) throw new Error("copy is not available in this browser");
}

async function copyCardContent(id) {
  const item = await api("/api/items/" + encodeURIComponent(id));
  const media = item.cover && (item.cover.file || item.cover.thumb);
  if (media && navigator.clipboard && window.ClipboardItem) {
    try {
      const res = await fetch(mediaUrl(media), { headers: authHeader() });
      if (!res.ok) throw new Error("media " + res.status);
      const blob = await res.blob();
      if (!blob.type.startsWith("image/")) throw new Error("clipboard image is not supported");
      let imageBlob = blob;
      if (blob.type !== "image/png") {
        const image = await createImageBitmap(blob);
        const canvas = document.createElement("canvas");
        canvas.width = image.width; canvas.height = image.height;
        canvas.getContext("2d").drawImage(image, 0, 0);
        imageBlob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
        image.close();
      }
      await navigator.clipboard.write([new ClipboardItem({ "image/png": imageBlob })]);
      return "picture copied";
    } catch (err) {
      // fall through to the text/link clipboard below
    }
  }
  // No image clipboard (Firefox/Zen, plain-HTTP context) or the image fetch
  // failed: still copy something useful. Prefer the source link, then text.
  const url = (item.url || "").trim();
  const text = [item.title, item.text].filter((value) => String(value || "").trim()).join("\n\n").trim();
  const payload = url || text;
  if (!payload) throw new Error("nothing to copy");
  await copyText(payload);  // textarea fallback works everywhere
  return url ? "image link copied" : "text copied";
}

/* ---------- panel exit ----------
   A CSS transition can not animate `display: none` here: support for discrete
   display transitions is not reliable across engines, so the drawer was cut
   before any frame of the close ran. Instead the panel fades out while it is
   still displayed, and the hide lands after the transition ends. */
function panelOut(el, applyHide) {
  if (!el) { applyHide(); return; }
  const alreadyHidden = el.classList.contains("hidden") || el.classList.contains("collapsed");
  if (alreadyHidden || el.getBoundingClientRect().height === 0) {
    el.classList.remove("panel-out");
    applyHide();
    return;
  }
  el.classList.remove("panel-out");
  // Pin the current height first: `height: auto` cannot transition, so the
  // collapse from 92px to 0 needs a real number to start from. Without this the
  // panel faded in place and everything below it snapped up when it vanished.
  el.style.height = el.getBoundingClientRect().height + "px";
  void el.offsetWidth;            // commit the pinned height, restart any mid-flight transition
  el.classList.add("panel-out");
  el.style.height = "0px";
  // Pull the list up in the same window: the drawer is not in the view's flow
  // (the view is fixed), so the list follows on --panel-push, and both run on
  // one 150-180ms curve so nothing jumps.
  document.documentElement.style.setProperty("--panel-push", "0px");
  let done = false;
  const seq = el.__panelSeq || 0;
  const finish = () => {
    if (done) return;
    done = true;
    // A reopen landed while this close was in flight (setDrawer bumps the
    // sequence): drop the stale hide instead of collapsing the drawer the user
    // just asked for. This is what made a fast filter -> sort -> filter click
    // sequence leave an icon and a panel disagreeing.
    if ((el.__panelSeq || 0) !== seq) return;
    el.classList.remove("panel-out");
    el.style.height = "";
    applyHide();
  };
  el.addEventListener("transitionend", (e) => { if (e.propertyName === "opacity") finish(); }, { once: true });
  setTimeout(finish, 200);        // safety net: no transitionend if the tab is hidden
}

/* ---------- toolbar drawers: filters + sort, ONE owner ----------
   Both drawers share one toolbar, so at most one is open at a time and each
   button's glyph must follow ITS OWN drawer. Every handler used to paint its
   own icon, which is how filter stayed on X while sort was open and why the
   next filter click toggled from a state that no longer matched the screen.
   Every path (toolbar click, outside click, chip apply, view switch) now calls
   setDrawer(), which owns the mutual exclusion, the intent flags and both
   icons. -- filters/sort, 2026-12-07 */
const drawerIntent = { filter: false, sort: false };
const SORT_ICON = '<svg viewBox="0 0 24 24"><path d="M8 6h13M8 12h9M8 18h5"/><path d="M3 6h.01M3 12h.01M3 18h.01"/></svg>';
const FILTER_TITLE = {
  cleanup: ["filter cleanup groups", "close cleanup filters"],
  trash: ["filter trash", "close trash filters"],
  followups: ["filter follow-ups", "close follow-up filters"],
  posts: ["filters", "close filters"],
};

function drawerView() {
  const main = $("main");
  if (main.classList.contains("cleanup-open")) return "cleanup";
  if (isTrashOpen()) return "trash";
  if (isFollowupsOpen()) return "followups";
  return "posts";
}
function drawerPanel(which) {
  const v = drawerView();
  if (v === "cleanup") return which === "filter" ? $("cleanup-filter-menu") : $("cleanup-sort-menu");
  return which === "filter" ? $("filters") : $("sort-menu");
}
function currentSortLabel() {
  if (drawerView() === "cleanup") return (CLEANUP_SORTS.find((s) => s.value === cleanupSort) || {}).label || "";
  return SORT_LABELS[state.sort] || SORT_LABELS.random;
}
// Repaint both toolbar buttons from the intent flags. Called after every
// drawer change and after anything that changes the active view or sort.
function syncToolbarDrawers() {
  const v = drawerView();
  const fIcon = $("filters-ic");
  if (fIcon) fIcon.innerHTML = drawerIntent.filter ? ICONS.x : ICONS.filters;
  const sIcon = $("sort-ic");
  if (sIcon) sIcon.innerHTML = drawerIntent.sort ? ICONS.x : SORT_ICON;
  const fbtn = $("btn-filters");
  if (fbtn) fbtn.title = FILTER_TITLE[v][drawerIntent.filter ? 1 : 0];
  const sbtn = $("btn-sort");
  if (sbtn) {
    sbtn.title = drawerIntent.sort
      ? (v === "cleanup" ? "close cleanup sort" : "close sort")
      : (v === "cleanup" ? "sort cleanup groups" : "sort: " + currentSortLabel());
  }
}
function setDrawer(which, open, opts = {}) {
  const panel = drawerPanel(which);
  if (!panel) return;
  if (open) {
    // one drawer at a time, in either direction
    const other = which === "filter" ? "sort" : "filter";
    if (drawerIntent[other]) setDrawer(other, false, { instant: true });
    drawerIntent[which] = true;
    panel.__panelSeq = (panel.__panelSeq || 0) + 1;   // cancels a pending close
    panel.classList.remove("panel-out", "hidden", "collapsed");
    panel.style.height = "";
    if (drawerView() === "cleanup") {
      if (which === "filter") renderCleanupFilterChips(); else renderCleanupSortMenu();
    }
  } else {
    drawerIntent[which] = false;
    const hideClass = which === "filter" && drawerView() !== "cleanup" ? "collapsed" : "hidden";
    const applyHide = () => {
      if (drawerIntent[which]) return;                 // reopened meanwhile
      panel.classList.add(hideClass);
      syncToolbarDrawers();
      syncViewPanelOffset();
    };
    if (opts.instant) {
      panel.__panelSeq = (panel.__panelSeq || 0) + 1;
      panel.classList.remove("panel-out");
      panel.style.height = "";
      applyHide();
    } else {
      panelOut(panel, applyHide);
    }
  }
  syncToolbarDrawers();
  syncViewPanelOffset();
}
// A view switch owns the toolbar: both drawers close and both icons reset.
function resetDrawers() {
  setDrawer("filter", false, { instant: true });
  setDrawer("sort", false, { instant: true });
}

$("btn-filters").addEventListener("click", (e) => {
  e.stopPropagation();
  // One toggle, every view: the cleanup evidence panel, the trash/follow-up
  // drawers and the vault drawer all go through setDrawer, so the icon and the
  // panel can never end up describing different states.
  setDrawer("filter", !drawerIntent.filter);
});

/* ---------- meta / filter chips ---------- */
const HUE_DOTS = {
  "warm-neutral": "#c9a37e", orange: "#d98b4a", amber: "#d9b45a", yellow: "#d9c96a",
  olive: "#a8b06a", green: "#7fae7f", teal: "#6fb3a8", cyan: "#7fb5c9",
  blue: "#7f9fd9", purple: "#9b7fd9", pink: "#d98fae", magenta: "#d97fb0",
  red: "#d97a7a", "neutral-dark": "#5a5363", "neutral-light": "#c7c0d1",
  "cool-neutral": "#9aa3b8",
};

function hydrateMeta(meta) {
  lastMeta = meta;
  const groups = [
    ["kind", meta.kinds],
    ["hue", meta.hues],
    ["source", meta.sources],
    ["tag", meta.tags],
  ];
  for (const [group, entries] of groups) {
    if (group !== "hue") renderChips(group, entries);
  }
  refreshHuePopup(meta.hues);
  $("meta-count").textContent = Number(meta.total || 0).toLocaleString();
}

function renderChips(group, entries) {
  const wrap = $("chips-" + group);
  const cur = state.filter[group];
  if (!Array.isArray(entries)) entries = []; // never nuke the row on bad data
  const all = document.createElement("button");
  all.className = "chip" + (cur === "" ? " active" : "");
  all.textContent = "all";
  all.addEventListener("click", () => {
    state.filter[group] = "";
    state.offset = 0;
    refresh({ replace: true });
    if (lastMeta) renderChips(group, lastMeta[group + "s"]);
  });
  wrap.innerHTML = "";
  wrap.appendChild(all);
  for (const [value, count] of entries.slice(0, group === "tag" ? 14 : 10)) {
    if (group === "source" && value === "mymind") continue; // legacy rows
    const btn = document.createElement("button");
    btn.className = "chip" + (cur === value ? " active" : "");
    if (group === "hue" && HUE_DOTS[value]) {
      const dot = document.createElement("span");
      dot.className = "dot";
      dot.style.background = HUE_DOTS[value];
      btn.appendChild(dot);
    }
    const label = document.createElement("span");
    label.textContent = group === "source"
      ? value.charAt(0).toUpperCase() + value.slice(1)
      : value;
    btn.appendChild(label);
    const cnt = document.createElement("span");
    cnt.className = "cnt";
    cnt.textContent = count;
    btn.appendChild(cnt);
    btn.addEventListener("click", () => {
      state.filter[group] = state.filter[group] === value ? "" : value;
      state.offset = 0;
      refresh({ replace: true });
      if (lastMeta) renderChips(group, lastMeta[group + "s"]);
    });
    wrap.appendChild(btn);
  }
}

/* ---------- hue popup picker ---------- */
const HUE_COLORS = {
  red: "#d94f4f", orange: "#d98b3a", amber: "#d9a83a", yellow: "#d9c94a",
  olive: "#9aa83a", green: "#5fae5f", teal: "#5fb3a0", cyan: "#5fb5d9",
  blue: "#5f8fd9", purple: "#8b5fd9", magenta: "#d95fb0", pink: "#d96fa0",
  "warm-neutral": "#c9a37e", "neutral-dark": "#4a4353",
  "neutral-light": "#c7c0d1", "cool-neutral": "#8a93a8",
};

function initHuePopup() {
  const trigger = $("hue-trigger");
  const popup = $("hue-popup");
  const grid = $("hue-popup-grid");
  const clearBtn = $("hue-popup-clear");
  if (!trigger || !popup || !grid) return;

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    popup.classList.toggle("hidden");
    if (!popup.classList.contains("hidden")) repaintHuePicker();
  });

  document.addEventListener("click", (e) => {
    if (!popup.classList.contains("hidden") && !popup.contains(e.target) && e.target !== trigger) {
      popup.classList.add("hidden");
    }
  });

  clearBtn.addEventListener("click", () => {
    state.filter.hue = "";
    state.offset = 0;
    refresh({ replace: true });
    updateHueTrigger();
    popup.classList.add("hidden");
  });

  initHuePicker();
}

/* ---------- multi-colour palette search ----------
   Picks colours from a native colour input and requires EVERY one of them to
   show up in the cover palette. The vault stores ~10 quantised swatches per
   image, so a click on a saved swatch matches exactly; hand-typed hexes are
   widened by ~3 buckets server-side. Empty string = filter off. */
function paletteList() {
  return (state.filter.palette || "").split(",").map((s) => s.trim()).filter(Boolean);
}

function updatePaletteTrigger() {
  const trigger = $("palette-trigger");
  if (!trigger) return;
  const list = paletteList();
  trigger.textContent = list.length ? `${list.length} colour${list.length > 1 ? "s" : ""}` : "all";
  trigger.classList.toggle("is-set", list.length > 0);
}

function repaintPalettePicker() {
  updatePaletteTrigger();
  const picked = $("palette-picked");
  if (!picked) return;
  const list = paletteList();
  picked.innerHTML = list.length
    ? list
        .map(
          (hex) =>
            `<button type="button" class="palette-chip" data-hex="${esc(hex)}" title="remove this colour">` +
            `<span class="palette-dot" style="background:${esc(hex)}"></span>${esc(hex)}` +
            `<span class="palette-x">×</span></button>`
        )
        .join("")
    : '<span class="palette-hint">no colours yet</span>';
  for (const chip of picked.querySelectorAll(".palette-chip")) {
    chip.addEventListener("click", () => {
      state.filter.palette = paletteList().filter((h) => h !== chip.dataset.hex).join(",");
      applyPaletteFilter();
    });
  }
}

function applyPaletteFilter() {
  state.offset = 0;
  repaintPalettePicker();
  refresh({ replace: true });
}

function initPalettePicker() {
  const trigger = $("palette-trigger");
  const popup = $("palette-popup");
  const input = $("palette-input");
  const addBtn = $("palette-add");
  const clearBtn = $("palette-clear");
  if (!trigger || !popup || !input || !addBtn) return;

  trigger.addEventListener("click", (e) => {
    e.stopPropagation();
    popup.classList.toggle("hidden");
    if (!popup.classList.contains("hidden")) repaintPalettePicker();
  });
  document.addEventListener("click", (e) => {
    if (!popup.classList.contains("hidden") && !popup.contains(e.target) && e.target !== trigger) {
      popup.classList.add("hidden");
    }
  });

  const addCurrent = () => {
    const hex = (input.value || "").toLowerCase();
    if (!/^#[0-9a-f]{6}$/.test(hex)) return;
    const list = paletteList();
    if (list.includes(hex)) return;
    state.filter.palette = [...list, hex].join(",");
    applyPaletteFilter();
  };
  addBtn.addEventListener("click", addCurrent);
  input.addEventListener("change", addCurrent);

  clearBtn.addEventListener("click", () => {
    state.filter.palette = "";
    applyPaletteFilter();
    popup.classList.add("hidden");
  });

  repaintPalettePicker();
}

/* ---------- free hue picker (SV pad + spectrum + hex) ---------- */
let huePickerHsv = { h: 0, s: 1, v: 1 };
let hueSnapTimer = null;

function hsvToRgb(h, s, v) {
  const f = (n) => {
    const k = (n + h * 6) % 6;
    return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return [Math.round(f(5) * 255), Math.round(f(3) * 255), Math.round(f(1) * 255)];
}
function rgbToHsv(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) {
    if (mx === r) h = ((g - b) / d) % 6;
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: mx ? d / mx : 0, v: mx };
}
function hsvToHex(h, s, v) {
  const [r, g, b] = hsvToRgb(h, s, v);
  return "#" + [r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("");
}
function hexToHsv(hex) {
  let raw = (hex || "").trim().replace(/^#/, "");
  if (raw.length === 3) raw = raw.split("").map((c) => c + c).join("");
  if (!/^[0-9a-fA-F]{6}$/.test(raw)) return null;
  const r = parseInt(raw.slice(0, 2), 16);
  const g = parseInt(raw.slice(2, 4), 16);
  const b = parseInt(raw.slice(4, 6), 16);
  return rgbToHsv(r, g, b);
}

function repaintHuePicker() {
  const pad = $("hue-pad"), spec = $("hue-spectrum"), hexIn = $("hue-hex");
  const padMarker = $("hue-pad-marker"), specMarker = $("hue-spec-marker");
  if (!pad || !spec || !hexIn) return;
  const { h, s, v } = huePickerHsv;
  const hueCss = `hsl(${Math.round(h)}, 100%, 50%)`;
  pad.style.background =
    `linear-gradient(to top, #000, rgba(0,0,0,0)), linear-gradient(to right, #fff, rgba(255,255,255,0)), ${hueCss}`;
  spec.style.background = "linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)";
  if (padMarker) {
    padMarker.style.left = `${s * 100}%`;
    padMarker.style.top = `${(1 - v) * 100}%`;
  }
  if (specMarker) specMarker.style.left = `${(h / 360) * 100}%`;
  if (hexIn.value !== hsvToHex(h, s, v) && document.activeElement !== hexIn) {
    hexIn.value = hsvToHex(h, s, v);
  }
  scheduleHueSnap();
}

function scheduleHueSnap() {
  clearTimeout(hueSnapTimer);
  hueSnapTimer = setTimeout(async () => {
    const snap = $("hue-snap");
    if (!snap) return;
    const hex = hsvToHex(huePickerHsv.h, huePickerHsv.s, huePickerHsv.v).slice(1);
    try {
      const res = await api("/api/hue-from-hex?hex=" + hex);
      if (res && res.hue) {
        const c = HUE_COLORS[res.hue] || "#888";
        snap.innerHTML = `<span class="dot" style="background:${c}"></span>filter → ${res.hue}`;
      }
    } catch (e) {
      snap.textContent = "";
    }
  }, 160);
}

async function applyHuePicker() {
  const hex = hsvToHex(huePickerHsv.h, huePickerHsv.s, huePickerHsv.v).slice(1);
  try {
    const res = await api("/api/hue-from-hex?hex=" + hex);
    if (res && res.hue) {
      state.filter.hue = res.hue;
      state.offset = 0;
      await refresh({ replace: true });
      updateHueTrigger();
    }
  } catch (e) {
    // leave filter unchanged
  }
  $("hue-popup").classList.add("hidden");
}

function initHuePicker() {
  const pad = $("hue-pad"), spec = $("hue-spectrum"), hexIn = $("hue-hex");
  const applyBtn = $("hue-apply");
  if (!pad || !spec || !hexIn) return;

  let dragging = null;

  const padPos = (ev) => {
    const r = pad.getBoundingClientRect();
    const s = Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
    const v = 1 - Math.min(1, Math.max(0, (ev.clientY - r.top) / r.height));
    return { s, v };
  };
  pad.addEventListener("pointerdown", (ev) => {
    dragging = "pad";
    pad.setPointerCapture(ev.pointerId);
    const { s, v } = padPos(ev);
    huePickerHsv.s = s; huePickerHsv.v = v;
    repaintHuePicker();
  });
  pad.addEventListener("pointermove", (ev) => {
    if (dragging !== "pad") return;
    const { s, v } = padPos(ev);
    huePickerHsv.s = s; huePickerHsv.v = v;
    repaintHuePicker();
  });
  pad.addEventListener("pointerup", () => {
    if (dragging === "pad") { dragging = null; applyHuePicker(); }
  });

  const specPos = (ev) => {
    const r = spec.getBoundingClientRect();
    return Math.min(1, Math.max(0, (ev.clientX - r.left) / r.width));
  };
  spec.addEventListener("pointerdown", (ev) => {
    dragging = "spec";
    spec.setPointerCapture(ev.pointerId);
    huePickerHsv.h = specPos(ev) * 360;
    repaintHuePicker();
  });
  spec.addEventListener("pointermove", (ev) => {
    if (dragging !== "spec") return;
    huePickerHsv.h = specPos(ev) * 360;
    repaintHuePicker();
  });
  spec.addEventListener("pointerup", () => {
    if (dragging === "spec") { dragging = null; applyHuePicker(); }
  });

  hexIn.addEventListener("input", () => {
    const hsv = hexToHsv(hexIn.value);
    if (hsv) {
      huePickerHsv = hsv;
      repaintHuePicker();
    }
  });
  hexIn.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter") {
      const hsv = hexToHsv(hexIn.value);
      if (hsv) { huePickerHsv = hsv; repaintHuePicker(); }
      applyHuePicker();
    }
  });
  if (applyBtn) applyBtn.addEventListener("click", applyHuePicker);
  repaintHuePicker();
}

function buildHuePopupGrid(entries) {
  const grid = $("hue-popup-grid");
  if (!grid) return;
  grid.innerHTML = "";
  if (!Array.isArray(entries)) entries = [];
  const cur = state.filter.hue;

  for (const [value, count] of entries) {
    const swatch = document.createElement("button");
    swatch.className = "hue-swatch" + (cur === value ? " active" : "");
    swatch.title = `${value} · ${count}`;
    swatch.style.background = HUE_COLORS[value] || "#888";
    swatch.addEventListener("click", () => {
      state.filter.hue = state.filter.hue === value ? "" : value;
      state.offset = 0;
      refresh({ replace: true });
      updateHueTrigger();
      $("hue-popup").classList.add("hidden");
    });
    grid.appendChild(swatch);
  }
}

function updateHueTrigger() {
  const trigger = $("hue-trigger");
  if (!trigger) return;
  const cur = state.filter.hue;
  if (cur && HUE_COLORS[cur]) {
    trigger.innerHTML = `<span class="dot" style="background:${HUE_COLORS[cur]}"></span>${cur}`;
    trigger.classList.add("active");
  } else {
    trigger.textContent = "all";
    trigger.classList.remove("active");
  }
}

// Expose for hydrateMeta to rebuild the popup grid when meta refreshes
function refreshHuePopup(entries) {
  buildHuePopupGrid(entries);
  updateHueTrigger();
}

function wedgeClip(startDeg, endDeg) {
  const r = 50, cx = 50, cy = 50;
  const points = [`${cx} ${cy}`];
  const steps = 8;
  for (let i = 0; i <= steps; i++) {
    const a = (startDeg + (endDeg - startDeg) * i / steps) * Math.PI / 180 - Math.PI / 2;
    points.push(`${(cx + r * Math.cos(a)).toFixed(1)} ${(cy + r * Math.sin(a)).toFixed(1)}`);
  }
  return `polygon(${points.join(",")})`;
}

$("f-clear").addEventListener("click", () => {
  state.filter = { kind: "", hue: "", source: "", tag: "", palette: "" };
  repaintPalettePicker();
  $("f-clear").classList.add("hidden");
  state.offset = 0;
  refresh({ replace: true });
  if (lastMeta) {
    for (const [group, entries] of [["kind", lastMeta.kinds], ["hue", lastMeta.hues], ["source", lastMeta.sources], ["tag", lastMeta.tags]]) {
      renderChips(group, entries);
    }
  }
});

/* ---------- search / load ---------- */
/* A clear (×) inside every search / ask bar, shown only while there is text.
   Posts, follow-ups, trash and cleanup re-run the search so the list actually
   comes back; the inspire ask boxes only empty (submitting an empty brief would
   build nothing). Call syncClearState() after setting a field's value in code,
   since that fires no input event. */
function syncClearState(input) {
  const targets = input ? [input] : ["search-q", "brief-q", "cmd-search-q", "cmd-ask-q"]
    .map((id) => $(id)).filter(Boolean);
  for (const el of targets) {
    const btn = document.querySelector(`[data-clear-for="${el.id}"]`);
    if (btn) btn.classList.toggle("hidden", !el.value);
  }
}
/* Delegated, not per-node: the inspire bar and the command sheet are rebuilt on
   view switches, and a node that gets replaced takes its listener with it. */
document.addEventListener("click", (e) => {
  const btn = e.target && e.target.closest ? e.target.closest("[data-clear-for]") : null;
  if (!btn) return;
  const input = $(btn.dataset.clearFor);
  if (!input) return;
  e.preventDefault();
  e.stopPropagation();
  if (!input.value) { syncClearState(input); return; }
  input.value = "";
  syncClearState(input);
  input.focus();
  // The inspire ask boxes only empty: submitting an empty ask builds nothing.
  if (input.id === "brief-q" || input.id === "cmd-ask-q") return;
  const form = input.form || input.closest("form");
  if (form) {
    if (form.requestSubmit) form.requestSubmit();
    else form.dispatchEvent(new Event("submit", { cancelable: true, bubbles: true }));
  }
});
document.addEventListener("mousedown", (e) => {
  const btn = e.target && e.target.closest ? e.target.closest("[data-clear-for]") : null;
  if (btn) e.preventDefault();   // keep the caret in the field
}, true);
document.addEventListener("input", (e) => {
  const t = e.target;
  if (t && t.matches && t.matches("input[type='search']")) syncClearState(t);
}, true);
for (const btn of document.querySelectorAll("[data-clear-for]")) {
  btn.type = "button";
  syncClearState($(btn.dataset.clearFor));
}

$("search-form").addEventListener("submit", (e) => {
  e.preventDefault();
  doSearch();
});
$("search-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    doSearch();
  }
});
function doSearch() {
  const q = $("search-q").value.trim();
  if (isFollowupsOpen()) {
    fuQuery = q;
    fuTargetItem = "";
    loadFollowups(true);
    return;
  }
  // In the cleanup view the search box filters the loaded duplicate groups
  // client-side (same toolbar slot, no separate search box). Do NOT write
  // state.query — the vault search must stay untouched by a cleanup pass.
  if ($("main").classList.contains("cleanup-open")) {
    cleanupQuery = q;
    if (cleanupGroups.length) renderCleanupGroups(cleanupGroups);
    return;
  }
  // Groups view: clusters carry no names to filter, so the search box stays
  // inert here rather than writing vault search state.
  if (isGroupsOpen()) return;
  // Trash: client-side filter over the loaded trash items.
  if (isTrashOpen()) {
    trashQuery = q;
    renderTrash();
    return;
  }
  state.query = q;
  state.offset = 0;
  closeCleanupView();
  closeInspireView();
  refresh({ replace: true });
}

function showPageLoading() {
  const grid = $("grid");
  clearCardObserver();
  $("empty").classList.add("hidden");
  $("loadmore-wrap").classList.add("hidden");
  grid.classList.add("is-loading");
  grid.setAttribute("aria-busy", "true");
  grid.innerHTML = Array.from({ length: 12 }, (_, i) => `
    <div class="card card-skeleton" aria-hidden="true" style="--skeleton-delay:${i * 35}ms">
      <div class="skeleton-media"></div>
      <div class="skeleton-body">
        <span class="skeleton-line skeleton-line-wide"></span>
        <span class="skeleton-line skeleton-line-short"></span>
      </div>
    </div>`).join("");
  masonry();
}

function showSearchLoading() {
  showPageLoading();
}

function hideSearchLoading() {
  const grid = $("grid");
  grid.classList.remove("is-loading");
  grid.removeAttribute("aria-busy");
}

async function refresh({ replace = false } = {}) {
  if (state.loading) return;
  state.loading = true;
  const showLoading = replace && state.offset === 0;
  if (showLoading) showPageLoading();
  const f = state.filter;
  const params = new URLSearchParams({ offset: state.offset });
  if (state.query) {
    params.set("q", state.query);
    params.set("mode", "auto");
  }
  if (f.kind) params.set("kind", f.kind);
  if (f.hue) params.set("hue", f.hue);
  if (f.source) params.set("source", f.source);
  if (f.tag) params.set("tag", f.tag);
  if (f.palette) params.set("palette", f.palette);
  params.set("sort", state.sort);
  if (!state.query) {
    params.set("seed", state.seed);
  }
  try {
    const ep = state.query ? "/api/search?" + params : "/api/items?" + params;
    const data = await api(ep);
    if (state.offset === 0) {
      $("grid").innerHTML = "";
      installQuickNote();
      hideSearchLoading();
      $("loadmore-wrap").classList.add("hidden");
      clearCardObserver();
      $("empty").classList.add("hidden");
    }
    // Only dedupe on append: offset 0 just cleared the grid, so the DOM can
    // hold fresh cards (e.g. a just-saved note) that a later feed page may
    // return again. Drop those ids here so scroll never duplicates.
    const rendered = new Set([...$("grid").querySelectorAll(".card[data-id]")].map((el) => el.dataset.id));
    const items = data.items.filter((it) => !rendered.has(it.id));
    $("grid").insertAdjacentHTML("beforeend", items.map(cardHtml).join(""));
    masonry(); // sync layout before paint — prevents top-left pile-up flash
    await hydrateCards(items);
    state.offset += data.items.length;
    // The search API and the library feed both report has_more now.
    state.hasMore = data.has_more !== undefined ? data.has_more : (data.items.length > 0);
    if (state.hasMore) {
      $("loadmore-wrap").classList.remove("hidden");
      setupScrollObserver();
    } else {
      $("loadmore-wrap").classList.add("hidden");
      teardownScrollObserver();
    }
    if (!data.items.length && state.offset === data.items.length) {
      $("empty").textContent = state.query || Object.values(f).some(Boolean)
        ? "nothing matches — adjust filters or the query."
        : "nothing here yet.";
      $("empty").classList.remove("hidden");
    }
    // Freshly imported items hit the grid before their background pipeline
    // job has downloaded media. A coverless card falls back to raw post text,
    // so poll those items and re-render each card in place when its cover
    // arrives (2026-09-01: import showed caption-text cards instead of shots).
    startCoverPoll();
  } catch (err) {
    hideSearchLoading();
    if (err.message === "auth required") return;
    $("empty").textContent = "error: " + err.message;
    $("empty").classList.remove("hidden");
  } finally {
    state.loading = false;
  }
}

/* ---------- infinite scroll ---------- */
let scrollObserver = null;

function setupScrollObserver() {
  if (scrollObserver) return; // already observing
  const sentinel = $("scroll-sentinel");
  if (!sentinel) return;
  scrollObserver = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && !state.loading && state.hasMore) {
      refresh();
    }
  }, { rootMargin: "400px" });
  scrollObserver.observe(sentinel);
}

function teardownScrollObserver() {
  if (scrollObserver) {
    scrollObserver.disconnect();
    scrollObserver = null;
  }
}

const BRAND_MARK = '<img class="ui-mark" src="/assets/taste-engine-logo-transparent.png" alt="">';
const KIND_GLYPH = { image: BRAND_MARK, video: "▶", text: "¶", link: "↗" };

function hueFromId(id) {
  let h = 0;
  for (let i = 0; i < id.length; i += 2) h = (h * 31 + id.charCodeAt(i)) % 360;
  return h;
}

function coverColor(it) {
  const hue = it.cover && it.cover.hue;
  if (hue && HUE_DOTS[hue]) return HUE_DOTS[hue];
  return "hsl(" + hueFromId(it.id) + " 45% 62%)";
}

function coverAR(it) {
  const c = it.cover;
  if (c && c.width > 1 && c.height > 1) {
    const w = Math.min(4, Math.max(0.25, c.width / c.height));
    return (Math.round(w * 100) / 100) + "/1";
  }
  return "4/3";
}

function previewState(it) {
  if (it && it.cover && it.cover.thumb) return "ready";
  const job = it && it.job ? it.job.state : "";
  return job === "queued" || job === "working" ? "queued" : "unavailable";
}

function previewStatusHtml(it, compact = false) {
  const queued = previewState(it) === "queued";
  const label = queued ? "preview queued" : "media unavailable";
  const detail = queued ? "processing" : platformLabel(it && it.url);
  return `<div class="media-status${compact ? " compact" : ""}">
    <span class="media-status-mark${queued ? " is-loading" : ""}">${queued ? BRAND_MARK : "×"}</span>
    <span class="media-status-label">${label}</span>
    <span class="media-status-detail">${esc(detail)}</span>
  </div>`;
}

function platformLabel(url) {
  const h = (url || "").replace(/^https?:\/\//, "").split("/")[0].toLowerCase();
  if (!h) return "link";
  if (h.includes("x.com") || h.includes("twitter.com")) return "x";
  if (h.includes("reddit.com")) return "reddit";
  if (h.includes("instagram.com")) return "instagram";
  if (h.includes("pinterest.com")) return "pinterest";
  if (h.includes("youtube.com") || h.includes("youtu.be")) return "youtube";
  return h.split(".")[0] || h;
}

function handleFromUrl(url) {
  const u = url || "";
  let m = u.match(/^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
  if (m && m[1] !== "i") return "@" + m[1];
  m = u.match(/^(?:https?:\/\/)?(?:www\.)?reddit\.com\/r\/([^/?#]+)/i);
  if (m) return "r/" + m[1];
  m = u.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/(?:reel|reels|p|tv)\/([^/?#]+)/i);
  if (m) return "Instagram post";
  m = u.match(/^(?:https?:\/\/)?(?:www\.)?instagram\.com\/([^/?#]+)/i);
  if (m && m[1] !== "explore") return "@" + m[1];
  return "";
}

function hostNoWww(u) {
  return (u || "").toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0];
}
function isRedditItem(it) {
  return hostNoWww(it && it.url) === "reddit.com";
}

function isXItem(it) {
  const h = hostNoWww(it && it.url);
  return h === "x.com" || h === "twitter.com";
}
function xHandle(u) {
  const m = (u || "").match(/^(?:https?:\/\/)?(?:www\.)?(?:x|twitter)\.com\/([^/?#]+)/i);
  return m && m[1] && m[1] !== "i" ? m[1] : "";
}
function instagramHasMedia(it) {
  if (it.cover && it.cover.thumb) return true;
  if (Number(it.media_count || 0) > 0) return true;
  return Array.isArray(it.media) && it.media.some((media) => !media.placeholder && (media.thumb || media.file));
}

function isPrivateInstagramItem(it) {
  if (!/instagram\.com/i.test(it.url || "")) return false;
  const body = String(it.text || "").trim();
  if (/(?:account|profile|page).{0,100}private|private.{0,100}(?:account|profile|instagram)|(?:login|log in|sign up|authentication).{0,100}(?:private|profile)/i.test(body)) return true;
  if (it.job && ["queued", "working"].includes(it.job.state)) return false;
  const title = String(it.title || "").trim();
  const bareTitle = !title || /^(?:instagram(?:\.com)?|instagram post)$/i.test(title);
  const idTitle = /^[a-z0-9_-]{18,}$/i.test(title);
  return !body && !instagramHasMedia(it) && (bareTitle || idTitle);
}

function isUnavailableGfycat(it) {
  return /gfycat\.com/i.test(it.url || "");
}

function redditPostTitle(it) {
  const m = (it.url || "").match(/reddit\.com\/r\/([^/?#]+)\/comments\/[^/?#]+\/([^/?#]+)/i);
  if (!m) return "";
  let slug = "";
  try { slug = decodeURIComponent(m[2]); } catch (e) { slug = m[2]; }
  slug = slug.replace(/[-_]+/g, " ").replace(/\s+/g, " ").trim();
  if (!slug) return "r/" + m[1] + " post";
  return slug.charAt(0).toUpperCase() + slug.slice(1);
}

function displayTitle(it) {
  if (isPrivateInstagramItem(it)) return "Instagram post";
  if (isUnavailableGfycat(it)) return "Archived link";
  const reddit = redditPostTitle(it);
  if (reddit) return reddit;
  const t = (it.title || "").trim();
  if (t && !/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/\s]*)$/i.test(t)) return t;
  if (isRedditItem(it)) return "reddit link";
  return linkSummary(it);
}

function realText(it) {
  const t = (it.text || it.title || "").trim();
  if (!t) return "";
  // bare-domain titles ("reddit.com") carry no info. Treat them as empty.
  if (/^(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:[/\s]*)$/i.test(t)) return "";
  return t;
}

function displayText(it) {
  if (isPrivateInstagramItem(it)) return "Account private";
  if (isUnavailableGfycat(it)) return "Archived link";
  const text = cleanInstagramText(it) || realText(it);
  if (!isRedditItem(it)) return text;
  const title = (it.title || "").trim();
  // The importer copied its generated post summary into both fields.
  if (title && text && title === text) return "";
  if (/^reddit-gallery-/i.test(title)) return "";
  return text;
}

function cleanInstagramText(it) {
  const text = (it.text || "").trim();
  if (!/instagram\.com/i.test(it.url || "") || !text) return text;
  if (/(?:account|profile|page).{0,100}private|private.{0,100}(?:account|profile|instagram)|(?:login|log in|sign up|authentication).{0,100}(?:private|profile)/i.test(text)) return "Account private";
  let t = text
    .replace(/^this is an instagram social media post page\.?\s*/i, "Instagram post")
    .replace(/^an instagram social media post\.?\s*/i, "Instagram post")
    .replace(/^an instagram social media profile page\s*/i, "Instagram profile ")
    .replace(/^this is an instagram social media profile page\s*/i, "Instagram profile ")
    .replace(/^this instagram page is private\.?\s*/i, "Private Instagram page. ")
    .replace(/^this is a private instagram profile page\s*/i, "Private Instagram profile. ")
    .replace(/^this is a private instagram profile\s*/i, "Private Instagram profile. ")
    .replace(/^this page is a private instagram profile\s*/i, "Private Instagram profile. ")
    .replace(/^this instagram profile is private\.?\s*/i, "Private Instagram profile. ")
    .replace(/^this page is private\.?\s*/i, "Private Instagram page. ");
  // Private-profile saves scrape as boilerplate about follow requests. One
  // short label is all the card needs.
  return t
    .replace(/\s*\.\s*/g, ". ")
    .replace(/\.\s+([a-z])/g, " $1")
    .replace(/\s+/g, " ")
    .trim();
}

function handledLabel(it) {
  const sub = handleFromUrl(it && it.url);
  if (sub) return sub;
  return platformLabel(it && it.url);
}

/* Single source identity for a card line: for reddit -> "r/<sub>",
   for x/twitter -> "@<handle>", else the platform name. Used by the
   card-sub chip and the ce-head handle. */
function sourceHandle(it) {
  const u = (it && it.url) || "";
  const h = (u || "").replace(/^https?:\/\//, "").split("/")[0].toLowerCase();
  if (h.includes("reddit.com")) {
    const m = u.match(/reddit\.com\/r\/([^/?#]+)/i);
    return m ? "r/" + m[1] : "reddit";
  }
  if (h.includes("x.com") || h.includes("twitter.com")) {
    const handle = xHandle(u);
    if (handle) return "@" + handle;
    const author = String((it && it.author) || "").trim();
    if (author) return "@" + author.replace(/^@/, "");
    return "x";
  }
  return platformLabel(u);
}

function footLabel(it) {
  const plat = platformLabel(it.url);
  const sub = handleFromUrl(it.url);
  const sc = (it.source || "").trim();
  const scl = sc.toLowerCase();
  // Text/embed cards: footer shows the platform, header shows the handle.
  if (!sc || scl === plat) return plat;
  if (scl.startsWith(plat)) return sc;
  if (plat.startsWith(scl)) return plat;
  return plat + " · " + sc;
}

function linkSummary(it) {
  if (isUnavailableGfycat(it)) return "video unavailable";
  const text = cleanInstagramText(it) || realText(it);
  if (text) return text;
  if (isPrivateInstagramItem(it)) return "Account private";
  if (/instagram\.com/i.test(it.url || "")) return "Instagram post";
  const raw = (it.url || "").trim();
  if (!raw) return "saved link";
  try {
    const u = new URL(raw);
    const parts = u.pathname.split("/").filter(Boolean).map((p) => decodeURIComponent(p));
    const lower = parts.map((p) => p.toLowerCase());
    const ci = lower.indexOf("comments");
    const ri = lower.indexOf("r");
    if (u.hostname.toLowerCase().includes("reddit.com") && ri >= 0 && parts[ri + 1]) {
      if (ci < 0 || !parts[ci + 2]) return "r/" + parts[ri + 1] + " link";
    }
    let value = ci >= 0 && parts[ci + 2] ? parts[ci + 2] : parts[parts.length - 1];
    if (!value || /^\d+$/.test(value)) value = u.hostname.replace(/^www\./, "");
    value = value.replace(/\.(?:html?|php|aspx?)$/i, "").replace(/[-_]+/g, " ").trim();
    if (u.hostname.toLowerCase().includes("gfycat.com")) return "Archived link";
    return value || u.hostname.replace(/^www\./, "");
  } catch (e) {
    return "saved link";
  }
}

function embedHtml(it, compact) {
  const unavailable = isUnavailableGfycat(it);
  const privateItem = isPrivateInstagramItem(it);
  const problem = unavailable || privateItem;
  const text = unavailable
    ? "Archived link"
    : isRedditItem(it)
      ? (redditPostTitle(it) || (/^reddit-gallery-/i.test(it.title || "") ? (displayText(it) || "Reddit post") : displayText(it)))
      : linkSummary(it);
  const plat = platformLabel(it.url);
  const mark = problem ? "×" : KIND_GLYPH[it.kind] || BRAND_MARK;
  // Media still in flight: the pipeline job is queued/working, so the image
  // may still arrive (cover poll swaps the card when it does). Flag the
  // embed so the card reads as "processing", not as a finished text card.
  const pulling = !problem && !!it.url
    && !!it.job && (it.job.state === "queued" || it.job.state === "working");
  return `
    <div class="card-embed${compact ? " compact" : ""} plat-${escAttr(plat)}${privateItem ? " ig-private" : ""}${unavailable ? " is-unavailable" : ""}${problem ? " is-problem" : ""}${pulling ? " is-pulling" : ""}">
      <div class="ce-head"><span class="ce-mark">${mark}</span><span class="ce-handle">${esc(sourceHandle(it))}</span></div>
      ${text ? `<p class="ce-text${problem ? " ce-status" : ""}">${esc(text.slice(0, compact ? 140 : 280))}</p>` : ""}
      <div class="ce-foot">${esc(footLabel(it))}${pulling ? `<span class="ce-pull"><span class="ce-pull-dot"></span>pulling media</span>` : ""}</div>
    </div>`;
}

function cardHtml(it) {
  const ar = coverAR(it);
  const postText = displayText(it);
  // How much media, and does any of it move? `has_video` comes from the list
  // payload (server aggregates media rows); `cover.kind` is the fallback for
  // older responses. Stack = pictures only, play = contains a video.
  const mediaCount = Number(it.media_count || 0);
  const hasVideo = it.has_video === true || it.has_video === 1 || (it.cover && it.cover.kind === "video") || it.kind === "video";
  const mediaLabel = hasVideo
    ? (mediaCount > 1 ? `${mediaCount} items, includes video` : "video")
    : `${mediaCount} pictures`;
  const mediaBadge = (hasVideo || mediaCount > 1)
    ? `<span class="card-media${hasVideo ? " is-video" : ""}" title="${escHtmlAttr(mediaLabel)}">${ic(hasVideo ? "play" : "stack", "sm")}${mediaCount > 1 ? `<span>${mediaCount}</span>` : ""}</span>`
    : "";
  const noCover = !it.cover || !it.cover.thumb;
  // No usable cover -> prefer the text embed over a dead card, whatever the kind.
  const embed = (noCover && (postText || displayTitle(it) || it.url)) ? embedHtml({ ...it, text: postText }, false) : "";
  const phStyle = it.cover && it.cover.hue
    ? `style="aspect-ratio:${ar}; background-color:${coverColor(it)}55; color:${coverColor(it)}"`
    : `style="aspect-ratio:${ar}"`;
  const unavailable = isUnavailableGfycat(it);
  const privateItem = isPrivateInstagramItem(it);
  return `
    <div class="card${unavailable ? " card-unavailable" : ""}${privateItem ? " card-private" : ""}" data-id="${it.id}" data-ar="${ar}" title="${esc(displayTitle(it) || it.url || "")}"${unavailable ? " aria-label=\"video unavailable\"" : ""}>
      ${it.open_followups ? `<span class="card-fu" title="${it.open_followups === 1 ? "1 open follow-up" : it.open_followups + " open follow-ups"}">${it.open_followups}</span>` : ""}
      ${mediaBadge}
      ${it.cover && it.cover.thumb && (isRedditItem(it) || isXItem(it)) ? `<span class="card-sub">${esc(sourceHandle(it))}</span>` : ""}
      ${it.cover && it.cover.thumb
        ? `<div class="card-img placeholder media-loading" data-media="${esc(it.cover.thumb)}" style="aspect-ratio:${ar}"><span class="thumb-skeleton" aria-hidden="true"></span></div>`
        : embed
          ? `<div class="card-img placeholder" ${phStyle}>${embed}</div>`
          : `<div class="card-img placeholder" ${phStyle}>${previewStatusHtml(it)}</div>`}
      ${it.cover && !it.cover.thumb && it.cover.hue ? `<div class="card-hue-stripe" style="background:${coverColor(it)}"></div>` : ""}
      <div class="card-hover-actions">
        <button type="button" class="card-hover-btn card-hover-inspire" data-card-id="${escAttr(it.id)}" title="inspire from this post (hold to steer)" aria-label="inspire from this post">${ic("zap", "sm")}</button>
        <button type="button" class="card-hover-btn card-hover-refresh" data-card-id="${escAttr(it.id)}" title="refresh post — re-pull media, colors, OCR, explainer" aria-label="refresh post">${ic("refresh", "sm")}</button>
        ${it.url ? `<button type="button" class="card-hover-btn card-hover-open" data-card-id="${escAttr(it.id)}" data-url="${escHtmlAttr(it.url)}" title="open link" aria-label="open link">${ic("external", "sm")}</button>` : ""}
        <button type="button" class="card-hover-btn card-hover-copy" data-card-id="${escAttr(it.id)}" title="copy" aria-label="copy">${ic("copy", "sm")}</button>
        <button type="button" class="card-hover-btn card-hover-delete" data-card-id="${escAttr(it.id)}" title="delete card" aria-label="delete card">${ic("trash", "sm")}</button>
      </div>
    </div>`;
}

/* ---------- lazy card images ----------
   Cards render a placeholder (with a spinner). Its media blob downloads
   only when the card approaches the viewport, so a page never forces the
   whole batch of images at once. */
let cardObserver = null;

function observeCardLoad(ph) {
  if (!cardObserver) {
    cardObserver = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target;
        if (el.dataset.loaded) continue;
        el.dataset.loaded = "1";
        cardObserver.unobserve(el);
        hydrateCard(el);
      }
    }, { rootMargin: "300px" });
  }
  cardObserver.observe(ph);
}

function clearCardObserver() {
  if (cardObserver) {
    cardObserver.disconnect();
    cardObserver = null;
  }
}

async function hydrateCards(items) {
  for (const it of items) {
    const el = $("grid").querySelector(`.card[data-id="${it.id}"]`);
    if (!el) continue;
    const ph = el.querySelector(".card-img.placeholder[data-media]");
    if (!ph || ph.dataset.loaded) continue;
    observeCardLoad(ph);
  }
  requestAnimationFrame(scheduleMasonry);
}

/* ---------- cover poll ----------
   A card whose item has no cover yet renders the text embed. While the
   pipeline job downloads media, poll those items and swap the card to a
   media skeleton as soon as a cover exists (the normal lazy loader takes
   over from there). Stops when nothing is pending or after 6 rounds. */
let coverPollTimer = 0;
let coverPollRounds = 0;

function pendingCoverCards() {
  return [...$("grid").querySelectorAll(".card[data-id]")]
    .filter((el) => {
      if (el.querySelector(".card-img[data-media]")) return false;
      return !!el.querySelector(".card-img .card-embed");
    });
}

function startCoverPoll() {
  if (coverPollTimer) return;
  coverPollRounds = 0;
  scheduleCoverPoll(800);
}

function scheduleCoverPoll(delay) {
  clearTimeout(coverPollTimer);
  coverPollTimer = setTimeout(runCoverPoll, delay);
}

async function runCoverPoll() {
  coverPollTimer = 0;
  const pending = pendingCoverCards();
  if (!pending.length || coverPollRounds >= 6) return;
  coverPollRounds += 1;
  let unresolved = 0;
  for (const el of pending) {
    const id = el.dataset.id;
    try {
      const d = await api(`/api/items/${id}`);
      const it = d.item || d;
      const stillCoverless = !it.cover || !it.cover.thumb;
      if (stillCoverless) {
        // The pipeline finished without media: this item is text-only for
        // good (e.g. a link note). Stop polling it — the embed IS the card.
        if (it.job && it.job.state === "done") continue;
        // Still pulling: make sure the embed carries the processing look
        // even if it rendered before the job state existed.
        const emb = el.querySelector(".card-img .card-embed");
        if (emb) emb.classList.add("is-pulling");
        unresolved += 1;
        continue;
      }
      el.querySelector(".card-img").outerHTML =
        `<div class="card-img placeholder media-loading" data-media="${escAttr(it.cover.thumb)}" style="aspect-ratio:${coverAR(it)}"><span class="thumb-skeleton" aria-hidden="true"></span></div>`;
      const ph = el.querySelector(".card-img[data-media]");
      if (ph) observeCardLoad(ph);
      requestAnimationFrame(scheduleMasonry);
    } catch (e) {
      unresolved += 1;
    }
  }
  if (unresolved) scheduleCoverPoll(3000);
}

async function hydrateCard(ph) {
  const name = ph.dataset.media;
  if (!name) return;
  try {
    const url = await authedBlob(name);
    const im = document.createElement("img");
    im.className = "card-img card-media-enter";
    // Keep the shimmer in the DOM while the eager image fetches.
    // Lazy loading can defer a detached image until it never appears.
    im.loading = "eager";
    im.decoding = "async";
    im.style.aspectRatio = ph.style.aspectRatio || "4/3";
    const reveal = () => {
      if (!ph.isConnected) return;
      ph.replaceWith(im);
      requestAnimationFrame(() => im.classList.add("is-ready"));
      scheduleMasonry();
    };
    im.addEventListener("load", reveal, { once: true });
    im.addEventListener("error", () => {
      if (!ph.isConnected) return;
      ph.classList.add("media-unavailable");
      const skeleton = ph.querySelector(".thumb-skeleton");
      if (skeleton) skeleton.remove();
      ph.innerHTML = '<span class="media-status-mark">×</span>';
    }, { once: true });
    im.src = url;
    if (im.complete && im.naturalWidth) reveal();
  } catch (e) {
    if (!ph.isConnected) return;
    ph.classList.add("media-unavailable");
    const skeleton = ph.querySelector(".thumb-skeleton");
    if (skeleton) skeleton.remove();
  }
}

/* pick the vertical band with the most detail (entropy proxy) for cover crops */
function smartCropY(img) {
  return new Promise((resolve) => {
    img.addEventListener("error", () => resolve({ y: 50, brightness: 255 }), { once: true });
    try {
      const S = 48, win = 24;
      const c = document.createElement("canvas"); c.width = S; c.height = S;
      const ctx = c.getContext("2d", { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, S, S);
      const d = ctx.getImageData(0, 0, S, S).data;
      const rows = [];
      let total = 0;
      for (let y = 0; y < S; y++) {
        let s1 = 0, s2 = 0;
        for (let x = 0; x < S; x++) {
          const i = (y * S + x) * 4;
          const l = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
          s1 += l; s2 += l * l;
          total += l;
        }
        const m = s1 / S;
        rows.push(s2 / S - m * m);
      }
      let bestY = Math.floor(S / 2), bestV = -1;
      for (let y = 0; y + win <= S; y++) {
        let v = 0;
        for (let i = y; i < y + win; i++) v += rows[i];
        if (v > bestV) { bestV = v; bestY = y; }
      }
      resolve({ y: ((bestY + win / 2) / S) * 100, brightness: total / (S * S) });
    } catch (e) {
      resolve({ y: 50, brightness: 255 });
    }
  });
}
let masonryTimer = 0;
function scheduleMasonry() {
  if (masonryTimer) return;
  masonryTimer = requestAnimationFrame(() => {
    masonryTimer = 0;
    masonry();
  });
}
function masonry() {
  const grid = $("grid");
  const cards = [...grid.querySelectorAll(".card")];
  if (!cards.length) return;
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const padL = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
  const padR = parseFloat(getComputedStyle(grid).paddingRight) || 0;
  const padT = parseFloat(getComputedStyle(grid).paddingTop) || 0;
  const width = grid.clientWidth - padL - padR;
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  // Three passes, not one loop. The old loop wrote style.width and then read
  // offsetHeight on the SAME card, so the browser flushed layout once per card:
  // 300 cards meant 300 reflows. Write all widths, read all heights in one
  // flush, then write positions.
  const spans = new Array(cards.length);
  for (let i = 0; i < cards.length; i++) {
    // The quick-note composer spans two columns so typing has room.
    const span = cards[i].classList.contains("card-note") ? Math.min(2, cols) : 1;
    spans[i] = span;
    cards[i].style.width = (colW * span + gap * (span - 1)) + "px";
  }
  const heights = new Array(cards.length);
  for (let i = 0; i < cards.length; i++) heights[i] = cards[i].offsetHeight;
  const tops = new Array(cols).fill(0);
  for (let i = 0; i < cards.length; i++) {
    const span = spans[i];
    const card = cards[i];
    card.style.setProperty("--stagger", Math.min(i, 14)); // entrance order, capped
    let best = 0;
    if (span === 1) {
      for (let c = 1; c < cols; c++) if (tops[c] < tops[best]) best = c;
    } else {
      // leftmost adjacent pair whose tallest column is shortest
      let bestV = Infinity;
      for (let c = 0; c + span <= cols; c++) {
        const h = Math.max(...tops.slice(c, c + span));
        if (h < bestV - 0.5) { bestV = h; best = c; }
      }
    }
    card.style.left = (padL + best * (colW + gap)) + "px";
    const baseTop = Math.max(...tops.slice(best, best + span));
    card.style.top = (padT + baseTop) + "px";
    for (let c = best; c < best + span; c++) tops[c] = baseTop + heights[i] + gap;
  }
  grid.style.height = (padT + Math.max(...tops, 0)) - gap + "px";
}

/* Trash reuses the posts-tab cards, so it needs the same masonry layout.
   This mirrors masonry() but targets #trash-list and its .card children. */
function trashMasonry() {
  const grid = $("trash-list");
  if (!grid) return;
  const cards = [...grid.querySelectorAll(".card")];
  if (!cards.length) { grid.style.height = ""; return; }
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const padL = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
  const padR = parseFloat(getComputedStyle(grid).paddingRight) || 0;
  const padT = parseFloat(getComputedStyle(grid).paddingTop) || 0;
  const width = grid.clientWidth - padL - padR;
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  const heights = new Array(cards.length);
  // Batched like masonry(): write widths, read heights once, write positions.
  for (let i = 0; i < cards.length; i++) cards[i].style.width = colW + "px";
  for (let i = 0; i < cards.length; i++) heights[i] = cards[i].offsetHeight;
  const tops = new Array(cols).fill(0);
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    card.style.setProperty("--stagger", Math.min(i, 14));
    let best = 0;
    for (let c = 1; c < cols; c++) if (tops[c] < tops[best]) best = c;
    card.style.left = (padL + best * (colW + gap)) + "px";
    card.style.top = (padT + tops[best]) + "px";
    tops[best] += heights[i] + gap;
  }
  grid.style.height = (padT + Math.max(...tops, 0)) + "px";
  _trashTops = tops; // chunked append continues from here
}
let _trashTops = null;

/* The cleanup GROUP is the masonry card now: it packs like a post card and
   its member thumbnails sit inside it in a padded grid. */
function cleanupMasonry() {
  const grid = $("cleanup-groups");
  if (!grid) return;
  const cards = [...grid.children].filter(
    (el) => el.classList && (el.classList.contains("cleanup-group") || el.classList.contains("cleanup-dupe"))
  );
  if (!cards.length) { grid.style.height = ""; return; }
  const gap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--grid-gap")) || 12;
  const padL = parseFloat(getComputedStyle(grid).paddingLeft) || 0;
  const padR = parseFloat(getComputedStyle(grid).paddingRight) || 0;
  const padT = parseFloat(getComputedStyle(grid).paddingTop) || 0;
  const width = grid.clientWidth - padL - padR;
  const cols = masonryCols(width, gap);
  const colW = (width - gap * (cols - 1)) / cols;
  const heights = new Array(cards.length);
  const tops = new Array(cols).fill(0);
  for (const card of cards) {
    card.style.width = colW + "px";
    let best = 0;
    for (let i = 1; i < cols; i++) if (tops[i] < tops[best]) best = i;
    card.style.left = (padL + best * (colW + gap)) + "px";
    card.style.top = (padT + tops[best]) + "px";
    tops[best] += card.offsetHeight + gap;
  }
  grid.style.height = (padT + Math.max(...tops, 0)) + "px";
}

/* The group's member grid min-column follows the density: the bigger the
   outer card, the roomier each member thumb. */
function applyCleanupGridSize() {
  document.querySelectorAll(".cleanup-group").forEach((g) => {
    const size = settings.gridSize;
    const min = size <= 150 ? 76 : size >= 380 ? 120 : 92;
    const cards = g.querySelector(".cleanup-cards");
    if (cards) cards.style.gridTemplateColumns = `repeat(auto-fill, minmax(${min}px, 1fr))`;
  });
}

function clearBootPending() {
  document.documentElement.removeAttribute("data-boot-pending");
}
function syncTopbarVar() {
  // The inspire tab hides the vault toolbar (display:none), so measuring it
  // returned 0 there and every sticky panel in that view pinned to the very
  // top of the screen — over the brief bar and the first card row. Measure the
  // bar that is actually at the top of the current view.
  const inspire = $("main") && $("main").classList.contains("inspire-open");
  const t = inspire
    ? document.getElementById("brief-bar")
    : document.getElementById("toolbar") || document.querySelector(".topbar");
  if (t) document.documentElement.style.setProperty("--topbar-h", t.offsetHeight + "px");
}
function onResize() {
  syncTopbarVar();
  if (!$("main").classList.contains("hidden")) scheduleMasonry();
  if (fuOpen) scheduleFuMasonry();
  if (isTrashOpen()) trashMasonry();
  if ($("main").classList.contains("cleanup-open")) { applyCleanupGridSize(); cleanupMasonry(); }
}
addEventListener("resize", onResize);

function motionAllowed() {
  return settings.animations && !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
}

function pressTarget(e) {
  const target = e.target.closest(".card, .sim-card");
  if (!target || !target.dataset.id || target.classList.contains("card-skeleton")) return null;
  return target;
}

function clearPressedTargets() {
  document.querySelectorAll(".is-pressing").forEach((el) => el.classList.remove("is-pressing"));
}

function pulseCard(card) {
  if (!card || !motionAllowed()) return;
  card.classList.remove("is-opening");
  void card.offsetWidth;
  card.classList.add("is-opening");
  setTimeout(() => card.classList.remove("is-opening"), 240);
}

function recordInteraction(card) {
  const id = card && card.dataset.id;
  if (!id) return;
  api("/api/items/" + encodeURIComponent(id) + "/interact", { method: "POST" }).catch(() => {});
}

/* ---------- undo stack ----------
   Every action the API can reverse pushes its inverse here. The newest entry
   runs from the toast button or ⌘Z / Ctrl+Z. Capped so a long session cannot
   pin stale closures. Nothing here decides what is undoable — the callers do,
   because only they know the inverse call. */
const UNDO_LIMIT = 20;
const undoStack = [];
let undoTimer = 0;

function undoToastEl() {
  let el = document.getElementById("undo-toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "undo-toast";
    el.className = "undo-toast hidden";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML =
      '<span class="undo-toast-label"></span>' +
      '<button type="button" class="undo-toast-btn">undo</button>' +
      '<button type="button" class="undo-toast-dismiss" aria-label="dismiss">×</button>';
    document.body.appendChild(el);
    el.querySelector(".undo-toast-btn").addEventListener("click", () => runUndo());
    el.querySelector(".undo-toast-dismiss").addEventListener("click", hideUndoToast);
  }
  return el;
}

function showUndoToast(label) {
  const el = undoToastEl();
  el.querySelector(".undo-toast-label").textContent = label;
  el.classList.remove("hidden");
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideUndoToast, 8000);
}

function hideUndoToast() {
  const el = document.getElementById("undo-toast");
  if (el) el.classList.add("hidden");
}

function pushUndo(label, undoFn) {
  undoStack.push({ label, undo: undoFn });
  if (undoStack.length > UNDO_LIMIT) undoStack.shift();
  showUndoToast(label);
}

async function runUndo() {
  const entry = undoStack.pop();
  if (!entry) return;
  hideUndoToast();
  try {
    await entry.undo();
  } catch (err) {
    pushUndo("undo failed — " + entry.label, entry.undo);
  }
}

function undoKeyIsTyping(e) {
  const t = e.target;
  return !!t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable);
}

document.addEventListener("keydown", (e) => {
  if (!(e.key === "z" || e.key === "Z")) return;
  if (!(e.metaKey || e.ctrlKey) || e.shiftKey) return;
  if (undoKeyIsTyping(e) || !undoStack.length) return;
  if (!$("detail")?.classList.contains("hidden") && document.activeElement?.closest?.("#detail")) return;
  e.preventDefault();
  runUndo();
});

async function restoreItems(ids) {
  for (const id of ids) {
    await api(`/api/trash/${encodeURIComponent(id)}/restore`, { method: "POST", body: {} });
  }
  hideUndoToast();
  await refresh({ replace: true });
}

async function deleteItem(id) {
  if (!window.confirm("move this card to trash? you can restore it later.")) return false;
  try {
    await api("/api/items/" + id, { method: "DELETE" });
    closeDetail();
    const card = [...document.querySelectorAll("#grid .card")].find((el) => el.dataset.id === id);
    if (card) {
      card.remove();
      state.offset = Math.max(0, state.offset - 1);
    }
    document.querySelectorAll(".sim-card").forEach((el) => {
      if (el.dataset.id === id) el.remove();
    });
    try {
      hydrateMeta(await api("/api/meta"));
    } catch (metaError) {
      const count = $("meta-count");
      const match = count && count.textContent.match(/[\d,]+/);
      if (match) count.textContent = Math.max(0, parseInt(match[0].replace(/,/g, ""), 10) - 1).toLocaleString();
    }
    masonry();
    pushUndo("card trashed", () => restoreItems([id]));
    return true;
  } catch (err) {
    if (err.message !== "auth required") window.alert("delete failed: " + err.message);
    return false;
  }
}

document.addEventListener("pointerdown", (e) => {
  if (e.button !== 0) return;
  const target = pressTarget(e);
  if (target && target.classList.contains("card-unavailable")) return;
  if (target) target.classList.add("is-pressing");
});
addEventListener("pointerup", clearPressedTargets);
addEventListener("pointercancel", clearPressedTargets);

/* ---------- bulk selection (ctrl/cmd + click, or long-press on touch) ---------- */
function isTouch() {
  return !!(window.matchMedia && window.matchMedia("(hover: none)").matches);
}

/* One selection state, three surfaces. Posts, the inspire briefs grid and
   follow-ups share the SAME id set and the SAME tray; the host container names
   the scope and the scope picks the verbs. A scope change clears the set so a
   stale post id can never delete a brief. */
const SEL_HOSTS = {
  posts: { host: "grid", card: ".card[data-id]", idAttr: "id" },
  briefs: { host: "inspire-gallery", card: ".inspire-gallery-card[data-job]", idAttr: "job" },
  followups: { host: "followups-list", card: ".fu-card[data-id]", idAttr: "id" },
};
const SEL_VERBS = {
  posts: ["bulk-inspire", "bulk-delete"],
  briefs: ["bulk-export", "bulk-brief-delete"],
  followups: ["bulk-done", "bulk-dismiss"],
};
let selScope = "posts";

function selIdOf(el, scope) {
  const s = SEL_HOSTS[scope];
  return el && s ? (el.dataset[s.idAttr] || "") : "";
}
function selScopeOf(el) {
  if (!el) return "";
  if (el.closest("#inspire-gallery")) return "briefs";
  if (el.closest("#followups-list")) return "followups";
  if (el.closest("#grid")) return "posts";
  return "";
}
function selPaint() {
  Object.keys(SEL_HOSTS).forEach((scope) => {
    const s = SEL_HOSTS[scope];
    const host = $(s.host);
    if (!host) return;
    host.querySelectorAll(".selected").forEach((el) => el.classList.remove("selected"));
    if (scope !== selScope) return;
    host.querySelectorAll(s.card).forEach((el) => {
      if (bulkSelected.has(selIdOf(el, scope))) el.classList.add("selected");
    });
  });
}
function selSetScope(scope) {
  if (!scope || selScope === scope) return;
  selScope = scope;
  bulkSelected.clear();
  bulkRangeAnchor = null;
  selPaint();
}
function selToggle(scope, el) {
  const id = selIdOf(el, scope);
  if (!id) return;
  selSetScope(scope);
  if (bulkSelected.has(id)) {
    bulkSelected.delete(id);
    el.classList.remove("selected");
  } else {
    if (bulkSelected.size >= BULK_MAX) return;
    bulkSelected.add(id);
    el.classList.add("selected");
  }
  bulkRangeAnchor = el;
  setBulkBar();
}
function selRange(scope, el) {
  selSetScope(scope);
  const s = SEL_HOSTS[scope];
  const host = $(s.host);
  if (!host) return;
  const cards = [...host.querySelectorAll(s.card)];
  const a = cards.indexOf(bulkRangeAnchor);
  const b = cards.indexOf(el);
  if (a === -1 || b === -1) { selToggle(scope, el); return; }
  const [lo, hi] = a < b ? [a, b] : [b, a];
  for (let i = lo; i <= hi; i++) {
    const id = selIdOf(cards[i], scope);
    if (!id || bulkSelected.has(id)) continue;
    if (bulkSelected.size >= BULK_MAX) break;
    bulkSelected.add(id);
    cards[i].classList.add("selected");
  }
  bulkRangeAnchor = el;
  setBulkBar();
}
/* Modify-click on any of the three surfaces: same modifier, same range. */
function selModifierClick(e, el) {
  if (!(e.ctrlKey || e.metaKey || e.shiftKey)) return false;
  const scope = selScopeOf(el);
  if (!scope) return false;
  e.preventDefault();
  e.stopPropagation();
  if (e.shiftKey && bulkRangeAnchor) selRange(scope, el);
  else selToggle(scope, el);
  return true;
}
function selAllowed() {
  const main = $("main");
  if (selScope === "briefs") {
    const results = $("inspire-results");
    return !!(results && results.classList.contains("hidden"));
  }
  if (selScope === "followups") return isFollowupsOpen();
  if (selScope !== "posts") return false;
  return !(main && (main.classList.contains("inspire-open") || main.classList.contains("cleanup-open") || main.classList.contains("groups-open")))
    && $("cleanup").classList.contains("hidden")
    && !isTrashOpen() && !isFollowupsOpen();
}

function toggleBulkSelect(id) {
  if (bulkSelected.has(id)) {
    bulkSelected.delete(id);
    const card = document.querySelector(`#grid .card[data-id="${id}"]`);
    if (card) card.classList.remove("selected");
  } else {
    if (bulkSelected.size >= BULK_MAX) return;
    bulkSelected.add(id);
    const card = document.querySelector(`#grid .card[data-id="${id}"]`);
    if (card) card.classList.add("selected");
  }
  setBulkBar();
}

function setBulkBar() {
  const bar = $("bulk-bar");
  if (!bar) return;
  const n = bulkSelected.size;
  if (!n || !selAllowed()) { bar.classList.add("hidden"); return; }
  bar.classList.remove("hidden");
  const count = $("bulk-count");
  const del = $("bulk-delete");
  const ins = $("bulk-inspire");
  if (count) count.textContent = n + " selected";
  Object.keys(SEL_VERBS).forEach((scope) => {
    SEL_VERBS[scope].forEach((id) => {
      const b = $(id);
      if (b) b.classList.toggle("hidden", scope !== selScope);
    });
  });
  if (del) del.title = del.getAttribute("data-state") === "armed"
    ? `confirm delete ${n}?`
    : `delete ${n}`;
  if (ins) ins.title = `inspire from ${n}`;
  const exp = $("bulk-export");
  if (exp) exp.title = `export ${n} brief${n === 1 ? "" : "s"} as markdown`;
  const bdel = $("bulk-brief-delete");
  if (bdel) bdel.title = `delete ${n} brief${n === 1 ? "" : "s"}`;
  // keep card visuals in sync with the set (every surface, not just the grid)
  selPaint();
}

function clearBulkSelection() {
  bulkSelected.clear();
  bulkRangeAnchor = null;
  selPaint();
  // touch: the long-press row is part of the selection, so it closes with it
  document.querySelectorAll(".card.touch-actions").forEach((el) => el.classList.remove("touch-actions"));
  const del = $("bulk-delete");
  if (del) del.setAttribute("data-state", "idle");
  setBulkBar();
}

async function bulkDeleteSelected() {
  const ids = [...bulkSelected];
  if (!ids.length) return;
  const del = $("bulk-delete");
  if (!del) return;
  if (!window.confirm(`delete ${ids.length} card${ids.length === 1 ? "" : "s"}?`)) return;
  del.disabled = true;
  del.title = "deleting…";
  const removed = ids.slice(0, 100);
  try {
    const result = await api("/api/cleanup/delete", { method: "POST", body: { ids: removed } });
    const trashedIds = removed.filter((id) => !(result.missing || []).includes(id));
    if (trashedIds.length) pushUndo(`trashed ${trashedIds.length} cards`, () => restoreItems(trashedIds));
    const gone = new Set(removed);
    document.querySelectorAll("#grid .card[data-id]").forEach((el) => {
      if (gone.has(el.dataset.id)) el.remove();
    });
    document.querySelectorAll(".sim-card").forEach((el) => {
      if (gone.has(el.dataset.id)) el.remove();
    });
    const detailEl = $("detail");
    if (detailEl && detailEl.dataset.itemId && gone.has(detailEl.dataset.itemId)) closeDetail();
    state.offset = Math.max(0, state.offset - gone.size);
    clearBulkSelection();
    if (result && result.deleted < removed.length) {
      window.alert(`deleted ${result.deleted} of ${removed.length} — ${result.missing.length} were already gone`);
    }
    try {
      hydrateMeta(await api("/api/meta"));
    } catch (metaError) {}
    scheduleMasonry();
  } catch (err) {
    if (err.message !== "auth required") window.alert("delete failed: " + err.message);
  } finally {
    del.disabled = false;
    del.removeAttribute("data-state");
    setBulkBar();
  }
}

function bulkInspireSelected() {
  const ids = [...bulkSelected];
  if (!ids.length) return;
  $("sort-menu").classList.add("hidden");
  $("filters").classList.add("collapsed");
  closeCleanupView();
  openInspireView();
  // the tray must not survive into the inspire view: the seeds are spent
  clearBulkSelection();
  openSteerSheet("", ids, ids.length + " selected posts");
}

/* Briefs tray verb: each brief already has a markdown artifact server-side, so
   export is the honest bulk verb here (there is no brief delete route). */
/* Finished briefs and spark sheets are deletable from the gallery, the same way
   the app does it: one tray, one confirm, one route. */
async function bulkDeleteBriefs() {
  const ids = [...bulkSelected];
  if (!ids.length) return;
  if (!window.confirm(`delete ${ids.length} brief${ids.length === 1 ? "" : "s"}?`)) return;
  const btn = $("bulk-brief-delete");
  if (btn) btn.disabled = true;
  try {
    const result = await api("/api/inspire/delete", { method: "POST", body: { job_ids: ids } });
    const gone = new Set(ids);
    document.querySelectorAll("#inspire-gallery .inspire-gallery-card[data-job]").forEach((el) => {
      if (gone.has(el.dataset.job)) el.remove();
    });
    clearBulkSelection();
    if (Date.now() - galleryLoaded > 800) loadInspireGallery(true);
    const n = result && result.deleted != null ? Number(result.deleted) : ids.length;
    if (n !== ids.length) console.warn("some briefs were skipped", result);
  } catch (err) {
    if (err.message !== "auth required") console.warn("brief delete failed:", err.message);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function bulkExportBriefs() {
  const ids = [...bulkSelected];
  if (!ids.length) return;
  const out = [];
  for (const job of ids) {
    try {
      const res = await fetch(serverBase() + "/api/inspire/" + encodeURIComponent(job) + "/brief.md", {
        headers: authHeader(),
      });
      if (res.ok) out.push((await res.text()).trim());
    } catch (_) {}
  }
  clearBulkSelection();
  if (!out.length) return;
  const blob = new Blob([out.join("\n\n---\n\n") + "\n"], { type: "text/markdown" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `inspire-briefs-${out.length}.md`;
  a.addEventListener("click", (ev) => ev.stopPropagation());
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

/* Follow-ups tray verb: bulk done / dismissed over the per-row status route. */
async function bulkFollowupStatus(status) {
  const ids = [...bulkSelected];
  if (!ids.length) return;
  clearBulkSelection();
  let failed = 0;
  for (const id of ids) {
    try {
      await api(`/api/followups/${encodeURIComponent(id)}`, { method: "POST", body: { status } });
      fuItems = fuItems.filter((f) => f.id !== id);
      const card = document.querySelector(`#followups-list .fu-card[data-id="${id}"]`);
      if (card) card.remove();
    } catch (err) {
      if (err.message === "auth required") return;
      failed++;
    }
  }
  if (!fuItems.length) {
    $("followups-list").innerHTML = `<div class="fu-empty">nothing waiting — songs, shows, books, recipes, or games found in saved posts land here</div>`;
    $("followups-list").style.height = "";
  } else {
    fuMasonry();
  }
  if (isFollowupsOpen()) renderFuKindChips();
  if (failed) console.warn(`follow-ups: ${failed} could not be updated`);
}

document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  if (bulkSelected.size) { clearBulkSelection(); return; }
  // The detail has no close button any more: outside-click and ESC are the ways
  // out, so ESC has to actually close it. Skip while a text field or another
  // sheet is on top, or editing a note would slam the card shut.
  const detail = $("detail");
  if (!detail || detail.classList.contains("hidden")) return;
  const t = e.target;
  if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
  if (!$("steer-sheet")?.classList.contains("hidden")) return;
  if (!$("cmd-overlay")?.classList.contains("hidden")) return;
  closeDetail();
});

$("bulk-clear")?.addEventListener("click", clearBulkSelection);
$("bulk-delete")?.addEventListener("click", bulkDeleteSelected);
$("bulk-inspire")?.addEventListener("click", bulkInspireSelected);
$("bulk-export")?.addEventListener("click", bulkExportBriefs);
$("bulk-brief-delete")?.addEventListener("click", bulkDeleteBriefs);
$("bulk-done")?.addEventListener("click", () => bulkFollowupStatus("done"));
$("bulk-dismiss")?.addEventListener("click", () => bulkFollowupStatus("dismissed"));
// icon-only buttons, real Material Symbols SVGs (single source: ICONS)
if ($("bulk-delete")) $("bulk-delete").innerHTML = ic("trash");
if ($("bulk-inspire")) { $("bulk-inspire").innerHTML = ic("zap"); $("bulk-inspire").classList.add("is-accent"); }
if ($("bulk-clear")) $("bulk-clear").innerHTML = ic("x");
if ($("bulk-export")) { $("bulk-export").innerHTML = ic("download"); $("bulk-export").classList.add("is-accent"); }
if ($("bulk-brief-delete")) $("bulk-brief-delete").innerHTML = ic("trash");
if ($("bulk-done")) { $("bulk-done").innerHTML = ic("check"); $("bulk-done").classList.add("is-accent"); }
if ($("bulk-dismiss")) {
  $("bulk-dismiss").innerHTML = ic("minus");
  // same weight as the posts bulk delete: dismiss is the destructive verb here
  $("bulk-dismiss").classList.add("danger");
}

/* Card-hover refresh: same POST the detail head uses, then swap only this card
   when the worker settles — the grid never re-renders under the reader. */
async function refreshCardFromHover(hoverBtn, id, relayout) {
  if (!hoverBtn || hoverBtn.dataset.pending === "true") return;
  hoverBtn.dataset.pending = "true";
  hoverBtn.classList.add("is-pending");
  hoverBtn.disabled = true;
  try {
    await api("/api/items/" + encodeURIComponent(id) + "/refresh", { method: "POST" });
    flashHoverButton(hoverBtn, true, "pulling");
    // The refresh handler returns as soon as it spawns its thread, so give the
    // worker a beat before reading the item back.
    await new Promise((r) => setTimeout(r, 2500));
    const it = await api("/api/items/" + encodeURIComponent(id));
    const card = document.querySelector(`.card[data-id="${id}"]`);
    if (card && it && it.id) {
      card.outerHTML = cardHtml(it);
      const fresh = document.querySelector(`.card[data-id="${id}"]`);
      const ph = fresh && fresh.querySelector(".card-img.placeholder[data-media]");
      if (ph) observeCardLoad(ph);
      if (typeof relayout === "function") relayout();
    }
  } catch (err) {
    flashHoverButton(hoverBtn, false, err.message);
  } finally {
    hoverBtn.dataset.pending = "false";
    hoverBtn.classList.remove("is-pending");
    hoverBtn.disabled = false;
  }
}

function flashHoverButton(button, ok, message) {
  if (!button) return;
  button.classList.add(ok ? "flash-ok" : "flash-fail");
  button.classList.add("tooltip-visible");
  button.dataset.flash = message || (ok ? "copied" : "failed");
  setTimeout(() => {
    button.classList.remove("flash-ok", "flash-fail", "tooltip-visible");
    delete button.dataset.flash;
  }, 1400);
}

/* ---------- inspire steer sheet ----------
   A plain click on the bolt still fires immediately (fast path unchanged).
   Press and HOLD the bolt (550ms) — or right-click it — and one prefilled line
   opens instead: "build around <seed> — keep <trait from its explainer>". Edit
   it, hit build, and the same seed goes out steered. Nothing modal stands
   between a click and a job. */
const STEER_HOLD_MS = 550;
let steerHoldTimer = 0;
let steerHoldFired = false;
let steerHoldTarget = null;
let steerCtx = { seedId: "", seedIds: [], title: "", mode: "brief" };

function steerHoldSwallowed(btn) {
  if (steerHoldTarget !== btn || !steerHoldFired) return false;
  steerHoldFired = false;
  steerHoldTarget = null;
  return true;
}

function steerTraitFrom(explainer) {
  const raw = typeof explainer === "string"
    ? explainer
    : (explainer && (explainer.text || explainer.summary)) || "";
  const line = String(raw).split(/\n/).map((s) => s.trim()).find((s) => s.length > 12) || "";
  const clause = line.split(/(?<=[a-z0-9])\s*[—–·|]\s*|[.;]\s/)[0] || "";
  return clause.replace(/\s+/g, " ").trim().slice(0, 90);
}

function steerPrefillText(seedId, title) {
  let name = String(title || "").replace(/\s+/g, " ").trim();
  // a card title can just be the outbound link — that is not a build subject
  if (/^https?:\/\//i.test(name) || /^t\.co\//i.test(name)) name = "";
  return name ? `build around ${name}` : "build around this post";
}

function openSteerSheet(seedId, seedIds, title) {
  const sheet = $("steer-sheet");
  const text = $("steer-text");
  if (!sheet || !text) return;
  steerCtx = { seedId: seedId || "", seedIds: Array.isArray(seedIds) ? seedIds : [], title: title || "", mode: "brief" };
  const n = steerCtx.seedIds.length || (steerCtx.seedId ? 1 : 0);
  const seeds = $("steer-seeds");
  if (seeds) seeds.textContent = n > 1 ? `${n} posts` : n === 1 ? "1 post" : "";
  text.value = steerPrefillText(steerCtx.seedId, steerCtx.title);
  sheet.classList.remove("hidden");
  text.focus();
  text.setSelectionRange(text.value.length, text.value.length);
  // the seed's own explainer carries the trait worth keeping; fetch it lazily
  if (steerCtx.seedId) {
    const wanted = steerCtx.seedId;
    api("/api/items/" + encodeURIComponent(wanted)).then((it) => {
      if (!it || steerCtx.seedId !== wanted) return;
      const trait = steerTraitFrom(it.explainer);
      if (!trait) return;
      const untouched = text.value === steerPrefillText(wanted, steerCtx.title);
      if (!untouched) return;
      const name = steerCtx.title ? `build around ${steerCtx.title}` : "build around this post";
      text.value = `${name} — keep ${trait}`;
    }).catch(() => {});
  }
}

function closeSteerSheet() {
  $("steer-sheet")?.classList.add("hidden");
  steerCtx = { seedId: "", seedIds: [], title: "", mode: "brief" };
}

/* One build or a spread of ideas is the only choice left in this sheet, and it
   is the choice itself: two buttons, no mode strip, no separate cancel. The
   fast path (a plain bolt click) is still one build. */
function fireSteerSheet(mode) {
  const text = $("steer-text");
  const about = (text && text.value || "").trim();
  const { seedId, seedIds } = steerCtx;
  closeSteerSheet();
  $("sort-menu").classList.add("hidden");
  $("filters").classList.add("collapsed");
  closeCleanupView();
  openInspireView();
  clearBulkSelection();
  runInspire(about, seedId, seedIds, mode === "sparks" ? "sparks" : "brief");
}

$("steer-form")?.addEventListener("submit", (e) => {
  e.preventDefault();
  fireSteerSheet("brief");
});
$("steer-build")?.addEventListener("click", () => fireSteerSheet("brief"));
$("steer-sparks")?.addEventListener("click", () => fireSteerSheet("sparks"));
$("steer-text")?.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
    e.preventDefault();
    fireSteerSheet("brief");
  }
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !$("steer-sheet")?.classList.contains("hidden")) closeSteerSheet();
});

// hold-to-steer: start a timer on pointerdown over any seed bolt
document.addEventListener("pointerdown", (e) => {
  const btn = e.target.closest?.(".card-hover-inspire, #btn-inspire-seed, #btn-inspire-seed-mini");
  if (!btn || e.button !== 0) return;
  clearTimeout(steerHoldTimer);
  steerHoldFired = false;
  steerHoldTarget = btn;
  steerHoldTimer = setTimeout(() => {
    steerHoldTimer = 0;
    steerHoldFired = true;
    const card = btn.closest(".card");
    const id = btn.dataset.cardId || (card && card.dataset.id) || ($("detail").dataset.itemId || "");
    const title = (card && card.getAttribute("title")) || "";
    openSteerSheet(id, [], title.slice(0, 120));
  }, STEER_HOLD_MS);
}, true);
["pointerup", "pointercancel"].forEach((ev) => {
  document.addEventListener(ev, () => {
    if (steerHoldTimer) { clearTimeout(steerHoldTimer); steerHoldTimer = 0; }
  }, true);
});

$("grid").addEventListener("click", (e) => {
  const hoverBtn = e.target.closest(".card-hover-btn");
  // Touch has no ctrl/shift, so the seed tray cannot be fed with a modifier.
  // While the tray is up a tap on a card toggles it instead of opening it —
  // except the buttons in a long-press row, which keep their own action.
  if (bulkSelected.size && e.button === 0 && isTouch()
      && !e.target.closest(".card.touch-actions .card-hover-btn")) {
    const tcard = pressTarget(e);
    if (tcard && !tcard.classList.contains("card-unavailable")) {
      e.preventDefault();
      e.stopPropagation();
      toggleBulkSelect(tcard.dataset.id);
      bulkRangeAnchor = tcard;
      return;
    }
  }
  if (hoverBtn) {
    e.preventDefault();
    e.stopPropagation();
    const id = hoverBtn.dataset.cardId;
    if (!id) return;
    if (hoverBtn.classList.contains("card-hover-open")) {
      if (!openExternalUrl(hoverBtn.dataset.url)) return;
      return;
    }
    if (hoverBtn.classList.contains("card-hover-copy")) {
      copyCardContent(id).then((message) => {
        flashHoverButton(hoverBtn, true, message);
      }).catch((err) => {
        flashHoverButton(hoverBtn, false, err.message);
      });
      return;
    }
    if (hoverBtn.classList.contains("card-hover-inspire")) {
      $("sort-menu").classList.add("hidden");
      $("filters").classList.add("collapsed");
      closeCleanupView();
      openInspireView();
      // a hold on the bolt opened the steer sheet already (steerHoldFired);
      // a plain click still fires immediately with this post as the seed.
      runInspire("", id);
      return;
    }
    if (hoverBtn.classList.contains("card-hover-refresh")) {
      refreshCardFromHover(hoverBtn, id, masonry);
      return;
    }
    if (hoverBtn.classList.contains("card-hover-delete")) {
      deleteItem(id);
      return;
    }
  }
  if (e.button !== 0) return;
  const card = pressTarget(e);
  if (!card) return;
  // Ctrl/cmd toggles, shift extends — identical on all three selection hosts.
  if (selModifierClick(e, card)) return;
  if (card.classList.contains("card-unavailable")) return;
  pulseCard(card);
  recordInteraction(card);
  openDetail(card.dataset.id);
});

/* ---------- detail ---------- */
const DETAIL_MOTION_MS = 220;
/* Detail open/close is INSTANT by request (2026-12-03). The card fade+scale and
   the pre-paint wait are off: the panel appears and disappears in one frame.
   Keep the constant above for the drawer timings, which still use it.
   The dither veil is unaffected — it was already static. */
const DETAIL_ANIMATE = false;
let explainerWatchToken = 0;

/* ---------- hardware back on a phone ---------- */
/* Mobile has no visible close on every surface, so BACK must pop whatever is on
   top: the open post, then the command drawer, then leave the app. Each layer
   pushes one history entry while it is open and consumes that entry when it
   closes by any route — otherwise one back press gets eaten per view change. */
let backIntent = 0;   // 1 = the popstate we just caused ourselves
function pushBackEntry(kind) {
  // One armed entry per layer is enough: the sheet is opened and closed many
  // times per session and each open used to stack another entry to walk back
  // through.
  if (history.state && history.state.teBack === kind) return;
  try { history.pushState({ teBack: kind }, ""); } catch (e) {}
}

/* A pop WE caused (closing an overlay pops its own entry). Three separate
   popstate listeners react to back, and only two of them used to check
   backIntent — so a self-pop that landed a frame late could reset the view the
   user had just opened. A timestamp is shared by all of them. */
let selfPopAt = 0;
function isSelfPop() {
  return backIntent === 1 || (selfPopAt > 0 && Date.now() - selfPopAt < 900);
}
/* Turn an armed overlay entry into a plain view entry: no navigation, no URL
   rewind, nothing left behind for a later back press to trip over. */
function settleBackEntry(kind) {
  if (!history.state || history.state.teBack !== kind) return;
  try { history.replaceState({ teView: currentViewPath() }, "", location.pathname); } catch (e) {}
}
/* Resolves once our own history.back() has landed (or after a short beat if the
   browser fires nothing, e.g. sandboxed history). Callers that push a view right
   after closing an overlay await this so the two history writes stay ordered. */
function afterHistoryPop() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.removeEventListener("popstate", finish);
      resolve();
    };
    window.addEventListener("popstate", finish, { once: true });
    setTimeout(finish, 140);
  });
}
function releaseBackEntry(kind) {
  if (!history.state || history.state.teBack !== kind) return;
  backIntent = 1;
  selfPopAt = Date.now();
  try { history.back(); } catch (e) { backIntent = 0; selfPopAt = 0; }
}

function closeDetail() {
  const overlay = $("detail");
  if (!overlay || overlay.classList.contains("hidden") || overlay.classList.contains("is-closing")) return;
  releaseBackEntry("detail");
  overlay.classList.remove("is-opening");
  if (!motionAllowed() || !DETAIL_ANIMATE) {
    overlay.classList.remove("is-closing");
    overlay.classList.add("hidden");
    return;
  }
  overlay.classList.add("is-closing");
  setTimeout(() => {
    if (!overlay.classList.contains("is-closing")) return;
    overlay.classList.add("hidden");
    overlay.classList.remove("is-closing");
  }, DETAIL_MOTION_MS);
}

async function openDetail(id, options = {}) {
  const overlay = $("detail");
  overlay.dataset.itemId = id;
  overlay.dataset.trash = options.trash ? "1" : "";
  const wasHidden = overlay.classList.contains("hidden");
  const animate = wasHidden && motionAllowed() && DETAIL_ANIMATE;
  overlay.classList.remove("is-closing", "is-opening");
  // The animation used to start BEFORE the content existed, so the fetch, the
  // hero image decode and the 12 similar cards all landed in the middle of the
  // 220ms curve. That swap is the hitch, not the transform. Build first, paint
  // once, then move: `no-motion` keeps the overlay laid out but invisible.
  if (animate) overlay.classList.add("no-motion");
  overlay.classList.remove("hidden");
  if (wasHidden) pushBackEntry("detail");
  $("detail-body").innerHTML = '<p class="detail-text loading-copy"><span class="spin ui-mark-wrap">' + BRAND_MARK + '</span> loading…</p>';
  try {
    const it = await api("/api/items/" + id);
    renderDetail(it, options);
  } catch (e) {
    $("detail-body").innerHTML = '<p class="error">' + esc(e.message) + "</p>";
  }
  // Decode the hero image before the first frame so it never pops in mid-flight.
  const hero = overlay.querySelector(".detail-media");
  if (hero && !hero.complete && hero.decode) {
    try { await hero.decode(); } catch (e) {}
  }
  if (animate) {
    overlay.classList.remove("no-motion");
    void overlay.offsetWidth;   // commit the built layout
    // Let the browser PAINT the built card once before it moves. Rasterizing a
    // 920x920 card with the hero image and 12 similar cards is the last big
    // piece of work; done on the first animation frame it reads as a hitch at
    // the start of the fade. Racing with a timeout keeps the open from stalling
    // if frames are throttled (background tab, reduced compositing).
    await new Promise((resolve) => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      requestAnimationFrame(() => requestAnimationFrame(finish));
      setTimeout(finish, 64);
    });
    overlay.classList.add("is-opening");
    setTimeout(() => overlay.classList.remove("is-opening"), DETAIL_MOTION_MS);
  }
}

function rowMarkup(key, label, extra, body, openOverride = null) {
  const open = openOverride == null ? !!settings.rows[key] : openOverride;
  return `<button class="row-toggle${open ? " open" : ""}" type="button" data-row="${key}" aria-expanded="${open}"><span>${label}</span>${extra || ""}<span class="row-chev">${ic("chev-r", "sm")}</span></button>` +
         `<div class="row-body${open ? "" : " hidden"}" data-body="${key}">${body}</div>`;
}

const SIMILAR_PAGE_SIZE = 48;

function similarCardHtml(s, index) {
  const simText = displayText(s);
  const simTitle = displayTitle(s);
  const isUsableTitle = (item) => {
    const t = (item.title || "").trim();
    return !!t && t.toLowerCase() !== "reddit.com" && t.toLowerCase() !== "gfycat.com";
  };
  const hasUsablePostText = !!simText && (!isRedditItem(s) || !((s.title || "").trim() === simText));
  const simEmbed = ((s.kind === "text" || s.kind === "link") &&
    (!s.cover || !s.cover.thumb || !hasUsablePostText || !isUsableTitle(s)) &&
    (hasUsablePostText || simTitle || s.url))
    ? embedHtml({ ...s, text: hasUsablePostText ? simText : "" }, true)
    : "";
  const unavailable = isUnavailableGfycat(s);
  const privateItem = isPrivateInstagramItem(s);
  return `
    <div class="sim-card sim-card-enter${unavailable ? " sim-card-unavailable" : ""}${privateItem ? " sim-card-private" : ""}" data-id="${s.id}" style="--sim-delay:${Math.min(420, index * 35)}ms">
      ${simEmbed
        ? `<div class="card-img placeholder" style="background:${coverColor(s)}2e">${simEmbed}</div>`
        : s.cover && s.cover.thumb
          ? `<div class="card-img placeholder sim-card-loading" data-ph="${esc(s.cover.thumb)}"><span class="sim-thumb-skeleton" aria-hidden="true"></span></div>`
          : `<div class="card-img placeholder" style="background:${coverColor(s)}44;color:${coverColor(s)}">${previewStatusHtml(s, true)}</div>`}
    </div>`;
}

function bindSimilarCards(root) {
  if (!root) return;
  root.querySelectorAll(".sim-card").forEach((sc) => {
    if (sc.dataset.bound) return;
    sc.dataset.bound = "1";
    sc.addEventListener("click", () => {
      if (sc.classList.contains("sim-card-unavailable")) return;
      pulseCard(sc);
      recordInteraction(sc);
      openDetail(sc.dataset.id);
    });
  });
}

function hydrateSimilarMedia(root, items, detailItem) {
  if (!root) return;
  const itemById = new Map((items || []).map((item) => [item.id, item]));
  for (const s of root.querySelectorAll(".sim-card .card-img[data-ph]")) {
    const card = s.closest(".sim-card");
    const simItem = itemById.get(card && card.dataset.id);
    authedBlob(s.dataset.ph).then((u) => {
      const im = document.createElement("img");
      im.loading = "eager";
      im.className = "card-img sim-card-media-enter";
      im.style.aspectRatio = "1";
      const showFallback = () => {
        if (!s.isConnected) return;
        s.innerHTML = previewStatusHtml(simItem || detailItem, true);
        s.classList.add("media-unavailable");
      };
      const reveal = () => {
        if (!s.isConnected) return;
        s.replaceWith(im);
        requestAnimationFrame(() => im.classList.add("is-ready"));
      };
      im.addEventListener("load", reveal, { once: true });
      im.addEventListener("error", showFallback, { once: true });
      im.src = u;
      if (im.complete && im.naturalWidth) reveal();
      const settle = () => {
        if (im.dataset.settled) return;
        im.dataset.settled = "1";
        smartCropY(im).then(({ y, brightness }) => {
          if (brightness < 28) {
            const simCard = im.closest(".sim-card");
            if (simItem && (simItem.text || simItem.title)) {
              const holder = document.createElement("div");
              holder.className = "card-img placeholder";
              holder.style.backgroundColor = coverColor(simItem) + "2e";
              holder.innerHTML = embedHtml(simItem, true);
              im.replaceWith(holder);
              if (simCard) simCard.classList.add("has-embed");
              return;
            }
          }
          im.style.objectPosition = "50% " + y.toFixed(0) + "%";
        });
      };
      const whenLoaded = (cb) => (im.complete ? cb() : im.addEventListener("load", cb, { once: true }));
      if (simItem && simItem.kind === "video") whenLoaded(() => setTimeout(settle, 1000));
      else whenLoaded(settle);
    }).catch(() => {
      if (!s.isConnected) return;
      s.innerHTML = previewStatusHtml(simItem || detailItem, true);
      s.classList.add("media-unavailable");
    });
  }
}

function renderDetail(it, options = {}) {
  const trashMode = !!options.trash;
  const detailTitle = /reddit\.com\/gallery\//i.test(it.url || "") ? "Reddit post" : displayTitle(it);
  const fuCount = Number(it.open_followups || 0);
  const fuChip = fuCount
    ? `<button type="button" class="detail-fu-chip" title="show this post's follow-ups" aria-label="show this post's follow-ups"><span class="fu-dot"></span>${fuCount} follow-up${fuCount === 1 ? "" : "s"}</button>`
    : "";
  const { media, mediaFallback, multiMedia, viewableCount, hasVideo } = detailMediaHtml(it);
  // Same shape as the follow-up chip, but muted: a picture/video count tells the
  // reader what they are about to open without opening the panel first.
  const mediaChip = mediaChipHtml(viewableCount, hasVideo);
  const transcriptText = (it.transcripts || []).map((t) => t.text).filter(Boolean).join("\n\n");
  const primaryText = displayText(it) || transcriptText;
  const isMyMindItem = it.is_mymind === true || !!it.mymind_id || it.source === "mymind";
  const explHtml = detailExplainerHtml(it, primaryText, isMyMindItem);
  const simItems = it.similar || [];
  const sim = simItems.map(similarCardHtml).join("");
  const similarTotal = Number(it.similar_total || simItems.length);
  const similarHasMore = it.similar_has_more !== false;

  $("detail-body").innerHTML = `
    <div class="detail-layout${settings.sidebarOpen ? " panel-open" : ""}">
      <div class="detail-media-col${multiMedia ? " is-carousel" : ""}">
        ${multiMedia
          ? `<div class="media-carousel" id="media-carousel">
               <div class="media-track">${media}</div>
               <button type="button" class="media-nav media-nav-prev" title="previous" aria-label="previous picture">${ic("chev-l", "sm")}</button>
               <button type="button" class="media-nav media-nav-next" title="next" aria-label="next picture">${ic("chev-r", "sm")}</button>
               <span class="media-counter">1 / ${viewableCount}</span>
             </div>`
          : (media || mediaFallback)}
      </div>
      <div class="detail-minibar">
        ${mediaChip}
        <div class="detail-actions">
          ${trashMode ? "" : `<button class="icbtn" id="btn-inspire-seed-mini" title="use this post as an inspire seed" aria-label="use this post as an inspire seed">${ic("zap", "sm")}</button>`}
          ${trashMode ? "" : `<button class="icbtn js-re-expl" id="btn-re-expl-mini" title="refresh post — re-pull media, colors, OCR, explainer, follow-ups">${ic("refresh", "sm")}</button>`}
          <button class="icbtn danger js-delete" id="btn-delete-mini" title="delete">${ic("trash", "sm")}</button>
          <button class="icbtn js-open-url" id="btn-open-url-mini" title="open original" ${it.url ? "" : "disabled"}>${ic("external", "sm")}</button>
          <button class="icbtn" id="btn-panel-open" title="expand panel">${ic("panel-open", "sm")}</button>
        </div>
      </div>
      <div class="detail-panel">
        <div class="panel-head">
          <h2 class="detail-title">${esc(detailTitle || "untitled")}${fuChip}${mediaChip}</h2>
          <div class="detail-actions">
            ${trashMode ? "" : `<button class="icbtn" id="btn-inspire-seed" title="use this post as an inspire seed" aria-label="use this post as an inspire seed">${ic("zap", "sm")}</button>`}
            ${trashMode ? "" : `<button class="icbtn js-re-expl" id="btn-re-expl" title="refresh post — re-pull media, colors, OCR, explainer, follow-ups">${ic("refresh", "sm")}</button>`}
            <button class="icbtn danger js-delete" id="btn-delete" title="delete">${ic("trash", "sm")}</button>
            <button class="icbtn js-open-url" id="btn-open-url" title="open original" ${it.url ? "" : "disabled"}>${ic("external", "sm")}</button>
            <button class="icbtn" id="btn-panel-close" title="collapse panel">${ic("panel-close", "sm")}</button>
          </div>
        </div>
        <div class="panel-rows">
          ${rowMarkup("meta", "meta", "", `<p class="detail-sub">${esc(it.source || "")}${(isRedditItem(it) || isXItem(it)) ? " · " + esc(sourceHandle(it)) : ""} · ${esc(it.kind || "")} · ${it.saved_at ? esc(it.saved_at) : ""}</p>`)}
          ${it.note ? rowMarkup("note", "note", "", `<p class="detail-text">${esc(it.note)}</p>`) : ""}
          ${["pending", "working"].includes(it.explanation_status) ? explainerPendingMarkup() : rowMarkup("explainer", "explainer", "", explHtml, options.explainerOpen)}
          ${sim ? rowMarkup("similar", "similar", `<span class="row-count">${similarTotal}</span>`, `<div class="sim-scroll"><div class="sim-grid">${sim}</div><div class="sim-load-state" role="status"></div></div>`) : ""}
        </div>
      </div>
    </div>`;

  bindDetailEvents(it, { simItems, simTotal: similarTotal, similarHasMore, explainerOpen: options.explainerOpen, trashMode });
}

function detailMediaHtml(it) {
  const mediaList = it.media || [];
  const isViewable = (m) => m.kind !== "audio" && m.kind !== "file";
  const viewableCount = mediaList.filter(isViewable).length;
  const multiMedia = viewableCount > 1;
  const media = mediaList.map((m) => {
    const src = m.thumb || m.file || "";
    if (m.kind === "audio") {
      return `<div class="detail-media detail-audio"><span class="detail-file-kind">audio</span><audio controls preload="metadata" data-src="${esc(src)}"></audio><span class="detail-file-name">${esc(m.original_name || "audio attachment")}</span></div>`;
    }
    if (m.kind === "file") {
      return `<div class="detail-media detail-file"><span class="detail-file-kind">file</span><span class="detail-file-name">${esc(m.original_name || "file attachment")}</span><a class="detail-file-download" data-src="${esc(src)}" download="${esc(m.original_name || "attachment")}">download</a></div>`;
    }
    if (m.kind === "video" && (m.file || m.thumb)) {
      // inline playback — the old panel only ever showed the poster image, so
      // every reel/gif meant closing the card and opening the source site.
      return `<div class="detail-video-wrap"><video class="detail-media detail-video" controls playsinline preload="metadata" loop data-src="${esc(m.file || m.thumb)}"></video></div>`;
    }
    return src ? `<img class="detail-media" data-src="${esc(src)}">` : "";
  }).join("");
  const mediaFallback = (it.kind === "text" || it.kind === "link")
    ? `<div class="detail-media placeholder detail-link-card">${isRedditItem(it) && /^reddit-gallery-/i.test(it.title || "") ? embedHtml({ ...it, title: "Reddit post", text: displayText(it) }, false) : embedHtml(it, false)}</div>`
    : `<div class="detail-media placeholder detail-unavailable">${previewStatusHtml(it)}</div>`;
  const hasVideo = mediaList.some((m) => m.kind === "video" && (m.file || m.thumb));
  return { media, mediaFallback, multiMedia, viewableCount, hasVideo };
}

/* A post's media shape, in one chip: play mark for a video, stacked-frames mark
   and a count when there is more than one picture. Silent (no click) — the
   carousel and the player are the controls. */
function mediaChipHtml(count, hasVideo) {
  if (!count && !hasVideo) return "";
  if (!hasVideo && count < 2) return "";
  const label = hasVideo
    ? (count > 1 ? `${count} items, includes video` : "video")
    : `${count} pictures`;
  const icon = hasVideo ? ic("play", "sm") : ic("stack", "sm");
  return `<span class="detail-media-chip${hasVideo ? " is-video" : ""}" title="${esc(label)}" aria-label="${esc(label)}">${icon}${count > 1 ? `<span class="media-chip-count">${count}</span>` : ""}</span>`;
}

function paletteSwatchesHtml(it) {
  const palette = Array.isArray(it.cover?.palette) ? it.cover.palette.slice(0, 6) : [];
  if (!palette.length) return "";
  return `<div class="explainer-palette"><span class="explainer-context-label">colors</span><div class="swatch-row">${palette.map((color) => {
    const hex = String(color.hex || "").toLowerCase();
    const rgb = hexToRgb(hex);
    const hsv = rgbToHsvArr(rgb);
    const numeric = rgb ? `rgb(${rgb.join(", ")}) · hsv(${hsv.join(", ")})` : "";
    const inFilter = paletteList().includes(hex);
    return `<button type="button" class="swatch${inFilter ? " in-filter" : ""}" style="background:${esc(hex)}" data-hex="${esc(hex)}" data-copy="${esc(hex)}" title="click copies the hex · shift-click filters the wall by this colour" aria-label="color ${esc(hex)}"><span class="swatch-check" aria-hidden="true">✓</span><span class="swatch-code">#${esc(hex.replace(/^#/, ""))}<span class="swatch-num">${esc(numeric)}</span></span></button>`;
  }).join("")}</div></div>`;
}

function bindPaletteSwatches(container) {
  for (const sw of container.querySelectorAll(".swatch")) {
    sw.addEventListener("mouseenter", () => {
      sw.classList.remove("swatch-data-left", "swatch-data-right");
      const panel = container.closest(".detail-card") || container;
      const panelRect = panel.getBoundingClientRect();
      const swRect = sw.getBoundingClientRect();
      const tooltipW = Math.min(320, swRect.width + 220);
      if (tooltipW > swRect.left - panelRect.left) sw.classList.add("swatch-data-left");
      else if (swRect.right + 220 > panelRect.right) sw.classList.add("swatch-data-right");
    });
    sw.addEventListener("click", async (e) => {
      e.stopPropagation();
      const hex = String(sw.dataset.hex || "").toLowerCase();
      // Shift / cmd / alt: collect colours into the palette filter and search.
      // Repeat with another swatch to make it a multi-colour search.
      if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) {
        const list = paletteList();
        const next = list.includes(hex) ? list.filter((h) => h !== hex) : [...list, hex];
        state.filter.palette = next.join(",");
        applyPaletteFilter();
        for (const el of container.querySelectorAll(".swatch")) {
          el.classList.toggle("in-filter", next.includes(String(el.dataset.hex || "").toLowerCase()));
        }
        return;
      }
      try {
        await copyText(sw.dataset.copy);
        const prev = sw.getAttribute("aria-label");
        // A 2px ring was the only feedback and it was invisible at a glance:
        // the swatch now carries a tick for a beat and says so while hovering.
        sw.classList.add("copied");
        sw.setAttribute("aria-label", "copied " + hex);
        clearTimeout(sw.__copiedTimer);
        sw.__copiedTimer = setTimeout(() => {
          sw.classList.remove("copied");
          sw.setAttribute("aria-label", prev);
        }, 1500);
      } catch (err) {
        /* copy unavailable — do nothing except keep the swatch usable */
      }
    });
  }
}

/* The palette row already shows every hex, so repeating them inside the prose
   ("near-black (almost #000000) … blood red (#8B0000 to #DC143C)") is noise —
   the owner wants to look at the colours, not read their codes. Drop any
   parenthetical that only carries colour values, then bare hexes. */
function stripHexCodes(text) {
  return String(text == null ? "" : text)
    .replace(/\s*[(\[]\s*[^)\]]*#[0-9a-f]{3,8}[^)\]]*[)\]]/gi, "")
    .replace(/#[0-9a-f]{6}\b/gi, "")
    .replace(/\s+([,.;:])/g, "$1")
    .replace(/[(\[]\s*[)\]]/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

function detailExplainerHtml(it, primaryText, isMyMindItem) {
  const expl = it.explanation;
  const explainerTags = (it.tags || []).map((tag) => `<span class="chip-tag">${esc(tag)}</span>`).join("");
  const explainerTagsMarkup = explainerTags
    ? `<div class="explainer-tags"><span class="explainer-context-label">tags</span><div class="tag-row">${explainerTags}</div></div>`
    : "";
  const paletteMarkup = paletteSwatchesHtml(it);
  const explainerText = primaryText
    ? section(isMyMindItem ? "saved text" : "text", esc(primaryText))
    : "";
  const explSections = expl ? [
    expl.summary && section("summary", esc(stripHexCodes(expl.summary))),
    expl.visuals && section("visuals", esc(stripHexCodes(Array.isArray(expl.visuals) ? expl.visuals.join(", ") : expl.visuals))),
    expl.mood && section("mood", esc(stripHexCodes(expl.mood))),
    expl.style_dna && section("style dna", esc(stripHexCodes(Array.isArray(expl.style_dna) ? expl.style_dna.join(" · ") : expl.style_dna))),
    expl.why_it_fits && section("why it fits you", esc(stripHexCodes(expl.why_it_fits))),
    expl.color_words && section("color words", esc(expl.color_words)),
    expl.video_note && section("video note", esc(expl.video_note)),
  ].filter(Boolean) : (it.text ? [] : [`<p class="detail-text">explainer not generated.</p>`]);
  return [explainerTagsMarkup, paletteMarkup, ...explSections, explainerText].filter(Boolean).join("");
}

function bindDetailEvents(it, opts) {
  const { simItems, simTotal, similarHasMore, trashMode } = opts;
  const body = $("detail-body");
  for (const m of body.querySelectorAll("[data-src]")) {
    authedBlob(m.dataset.src).then((u) => {
      if (m.tagName === "A") m.href = u;
      else m.src = u;
      m.addEventListener("error", () => {
        if (m.tagName !== "IMG") return;
        const fallback = document.createElement("div");
        fallback.className = "detail-media placeholder detail-unavailable";
        fallback.innerHTML = previewStatusHtml(it);
        m.replaceWith(fallback);
      }, { once: true });
    }).catch(() => {
      if (m.tagName === "A") {
        m.textContent = "download unavailable";
        m.removeAttribute("href");
        return;
      }
      if (m.tagName === "AUDIO") {
        m.replaceWith(document.createTextNode("audio unavailable"));
        return;
      }
      const fallback = document.createElement("div");
      fallback.className = "detail-media placeholder detail-unavailable";
      fallback.innerHTML = previewStatusHtml(it);
      m.replaceWith(fallback);
    });
  }
  const simScroll = body.querySelector(".sim-scroll");
  bindPaletteSwatches(body);
  const carousel = body.querySelector("#media-carousel");
  if (carousel) {
    const track = carousel.querySelector(".media-track");
    const slides = [...track.querySelectorAll(".detail-media")];
    const prev = carousel.querySelector(".media-nav-prev");
    const next = carousel.querySelector(".media-nav-next");
    const counter = carousel.querySelector(".media-counter");
    const slideWidth = () => (slides[0] ? slides[0].getBoundingClientRect().width : track.clientWidth);
    const current = () => Math.round(track.scrollLeft / Math.max(1, slideWidth()));
    const update = () => {
      const idx = Math.min(slides.length, Math.max(0, current() + 1));
      if (counter) counter.textContent = `${idx} / ${slides.length}`;
      const maxScroll = track.scrollWidth - track.clientWidth - 4;
      prev.classList.toggle("is-disabled", track.scrollLeft <= 4);
      next.classList.toggle("is-disabled", track.scrollLeft >= maxScroll);
    };
    const go = (dir) => {
      const target = Math.min(slides.length - 1, Math.max(0, current() + dir));
      track.scrollTo({ left: target * slideWidth(), behavior: motionAllowed() ? "smooth" : "auto" });
    };
    prev.addEventListener("click", () => go(-1));
    next.addEventListener("click", () => go(1));
    track.addEventListener("scroll", () => requestAnimationFrame(update), { passive: true });
    update();
  }
  const simGrid = body.querySelector(".sim-grid");
  const simLoadState = body.querySelector(".sim-load-state");
  let simOffset = simItems.length;
  let simLoading = false;
  let simDone = !similarHasMore;
  const updateSimilarLoadState = () => {
    if (!simLoadState) return;
    if (simDone) {
      simLoadState.textContent = simTotal ? `all ${simTotal.toLocaleString()} similar shown` : "no similar items";
      simLoadState.classList.add("done");
      return;
    }
    simLoadState.classList.remove("done");
    simLoadState.innerHTML = `<span>showing ${simOffset.toLocaleString()} of ${simTotal.toLocaleString()}</span><button type="button" class="sim-load-btn">show more</button>`;
    simLoadState.querySelector(".sim-load-btn").addEventListener("click", loadMoreSimilar);
  };
  async function loadMoreSimilar() {
    if (simLoading || simDone || !simGrid) return;
    simLoading = true;
    if (simLoadState) simLoadState.innerHTML = "loading more similar…";
    try {
      const params = new URLSearchParams({ offset: simOffset, limit: SIMILAR_PAGE_SIZE });
      const data = await api("/api/items/" + it.id + "/similar?" + params);
      const items = data.items || [];
      const start = simOffset;
      simGrid.insertAdjacentHTML("beforeend", items.map((item, index) => similarCardHtml(item, start + index)).join(""));
      simOffset += items.length;
      simDone = !data.has_more || !items.length;
      bindSimilarCards(simGrid);
      hydrateSimilarMedia(simGrid, items, it);
    } catch (err) {
      if (simLoadState) simLoadState.textContent = "could not load more similar";
    } finally {
      simLoading = false;
      updateSimilarLoadState();
    }
  }
  const maybeLoadSimilar = () => {
    if (!simScroll || simLoading || simDone) return;
    if (simScroll.scrollTop + simScroll.clientHeight >= simScroll.scrollHeight - 360) loadMoreSimilar();
  };
  hydrateSimilarMedia(body, simItems, it);
  bindSimilarCards(body);
  updateSimilarLoadState();
  if (simScroll) simScroll.addEventListener("scroll", maybeLoadSimilar, { passive: true });
  requestAnimationFrame(maybeLoadSimilar);
  const layout = body.querySelector(".detail-layout");
  // Panel open/closed is a SETTING ("sidebar open by default"), not per-card
  // markup state. The buttons used to only toggle the class, so the next card
  // re-read settings.sidebarOpen and snapped back to the old default.
  const setPanel = (open) => {
    layout.classList.toggle("panel-open", open);
    if (settings.sidebarOpen !== open) {
      settings.sidebarOpen = open;
      saveSettings();
      syncSettingsUI();
    }
  };
  const po = body.querySelector("#btn-panel-open");
  if (po) po.addEventListener("click", () => setPanel(true));
  const pc = body.querySelector("#btn-panel-close");
  if (pc) pc.addEventListener("click", () => setPanel(false));
  // No close button inside the detail: outside-click, ESC and browser-back all
  // call closeDetail (see the outside-click listener and the keydown handler).
  body.querySelectorAll(".row-toggle").forEach((rw) => rw.addEventListener("click", () => {
    const open = rw.classList.toggle("open");
    rw.setAttribute("aria-expanded", String(open));
    const rowBody = body.querySelector(`[data-body="${rw.dataset.row}"]`);
    if (rowBody) rowBody.classList.toggle("hidden", !open);
    // track the state: the next open card starts from what you left collapsed
    if (rw.dataset.row && settings.rows && rw.dataset.row in settings.rows) {
      settings.rows[rw.dataset.row] = open;
      saveSettings();
    }
    if (open && rw.dataset.row === "similar") requestAnimationFrame(maybeLoadSimilar);
  }));
  // refresh / delete / open-original exist twice: once in the expanded panel
  // head, once in the floating minibar for the collapsed panel. Bind by class so
  // both copies work.
  body.querySelectorAll("#btn-re-expl, .js-re-expl").forEach((re) => re.addEventListener("click", async () => {
    if (re.dataset.pending === "true") return;
    const runToken = ++explainerWatchToken;
    const explainerToggle = body.querySelector('.row-toggle[data-row="explainer"]');
    const explainerOpen = !!explainerToggle?.classList.contains("open");
    // Snapshot the status BEFORE the POST: the refresh handler returns the
    // instant it spawns the background thread, so a poll right after can still
    // read the OLD 'done'/'failed' until the worker flips it to 'pending'. We
    // only accept a result that actually advanced past that snapshot (see
    // waitForExplainer) instead of papering over a no-op refresh with a timer.
    const priorStatus = it.explanation_status || null;
    re.dataset.pending = "true";
    re.disabled = true;
    setExplainerPending();
    try {
      await api("/api/items/" + it.id + "/refresh", { method: "POST" });
      await waitForExplainer(it.id, runToken, explainerOpen, priorStatus);
    } catch (err) {
      if (runToken !== explainerWatchToken) return;
      showExplainerError(err.message);
    }
  }));
  const startSeedInspire = (ev) => {
    // detail bolts: tap fires, hold opens the steer sheet (see steer sheet)
    const btn = ev && ev.currentTarget;
    if (btn && steerHoldSwallowed(btn)) return;
    closeDetail();
    $("sort-menu").classList.add("hidden");
    $("filters").classList.add("collapsed");
    closeCleanupView();
    openInspireView();
    runInspire("", it.id);
  };
  const seedButtons = body.querySelectorAll("#btn-inspire-seed, #btn-inspire-seed-mini");
  seedButtons.forEach((button) => button.addEventListener("click", startSeedInspire));
  body.querySelectorAll("#btn-delete, .js-delete").forEach((delBox) => delBox.addEventListener("click", () => deleteItem(it.id)));
  const fuChipEl = body.querySelector(".detail-fu-chip");
  if (fuChipEl) {
    fuChipEl.addEventListener("click", async (e) => {
      e.stopPropagation();
      // Scope the follow-ups to THIS post and come back scrolled to the card,
      // instead of opening the whole list with nothing marking the post.
      // Scope to the post AND put its title in the search box: the box is the
      // visible state, the item id is what makes the match exact. Searching a
      // single follow-up's title here showed one card for a post with four.
      fuTargetItem = it.id;
      fuTargetTitle = displayTitle(it) || "";
      fuQuery = fuTargetTitle;
      const q = $("search-q");
      if (q) { q.value = fuQuery; syncClearState(q); }
      closeDetail();
      // closeDetail pops the detail's history entry, and that pop is async: the
      // view push has to wait for it or the URL rewinds to /posts a frame later
      // while the follow-ups view is on screen.
      await afterHistoryPop();
      openFollowupsView();
    });
  }
  body.querySelectorAll("#btn-open-url, .js-open-url").forEach((openUrl) => {
    if (isUnavailableGfycat(it)) {
      openUrl.disabled = true;
      openUrl.title = "source unavailable";
      return;
    }
    openUrl.addEventListener("click", () => window.open(it.url, "_blank"));
  });
  if (it.source === "note" && ((it.job && ["queued", "working"].includes(it.job.state)) ||
      ["pending", "working"].includes(it.explanation_status))) {
    setTimeout(() => {
      if (!$("detail").classList.contains("hidden")) openDetail(it.id);
    }, 900);
  }
}

function explainerPendingMarkup() {
  return `<div class="explainer-pending" data-explainer-pending="true" role="status" aria-live="polite" aria-busy="true">
    <div class="explainer-pending-head"><span>explainer</span><span class="explainer-pending-status">regenerating…</span></div>
    <div class="explainer-skeleton" aria-hidden="true">
      <span class="explainer-skeleton-line explainer-skeleton-line-wide"></span>
      <span class="explainer-skeleton-line"></span>
      <span class="explainer-skeleton-line explainer-skeleton-line-short"></span>
    </div>
  </div>`;
}

function setExplainerPending() {
  const rows = $("detail-body").querySelector(".panel-rows");
  if (!rows) return;
  const pending = rows.querySelector("[data-explainer-pending]");
  if (pending) {
    pending.outerHTML = explainerPendingMarkup();
    return;
  }
  const toggle = rows.querySelector('.row-toggle[data-row="explainer"]');
  const body = rows.querySelector('.row-body[data-body="explainer"]');
  if (!toggle) return;
  body?.remove();
  toggle.outerHTML = explainerPendingMarkup();
}

function showExplainerError(message) {
  const pending = $("detail-body").querySelector("[data-explainer-pending]");
  if (!pending) return;
  pending.classList.add("error");
  pending.setAttribute("aria-busy", "false");
  const status = pending.querySelector(".explainer-pending-status");
  if (status) status.textContent = "regeneration failed: " + message;
  pending.querySelectorAll(".explainer-skeleton-line").forEach((line) => line.remove());
  const button = $("detail-body").querySelector("#btn-re-expl");
  if (button) {
    button.disabled = false;
    delete button.dataset.pending;
  }
}

async function waitForExplainer(id, runToken, explainerOpen, priorStatus) {
  // A refresh POST returns the instant the background thread is spawned; the
  // worker then flips explanation_status to 'pending' (queue_explain force)
  // and later to 'done'/'failed'. The poller must NOT re-render on the OLD
  // done/failed that still lingers for a poll or two after the POST — that is
  // exactly what used to make the stub refresh look like a no-op. So we only
  // accept a done/failed that either (a) was preceded by a 'pending' sighting
  // (proves this job went through the worker) or (b) differs from the status
  // captured before the POST (a genuine change). A bare time-based guard is
  // dropped because it both hides a stale result and delays a real one.
  let sawPending = false;
  const startedAt = Date.now();
  while (runToken === explainerWatchToken) {
    await new Promise((resolve) => setTimeout(resolve, 900));
    const detail = $("detail");
    if (runToken !== explainerWatchToken || detail.classList.contains("hidden") || detail.dataset.itemId !== id) return;
    const latest = await api("/api/items/" + id);
    const st = latest.explanation_status;
    if (st === "pending") { sawPending = true; continue; }
    if (!["done", "failed"].includes(st)) continue;
    // Only a result that advanced past the snapshot counts as fresh.
    if (!sawPending && st === priorStatus && Date.now() - startedAt < 8000) continue;
    if (runToken !== explainerWatchToken || detail.classList.contains("hidden") || detail.dataset.itemId !== id) return;
    renderDetail(latest, { explainerOpen });
    return;
  }
}

function section(h, body) {
  return `<div class="section"><h3>${h}</h3><p class="detail-text">${body}</p></div>`;
}

$("detail-close").addEventListener("click", closeDetail);
$("detail").addEventListener("click", (e) => { if (e.target === $("detail")) closeDetail(); });

/* ---------- inspire (bolt runs on the search-box text) ---------- */
function closeInspireView() {
  $("main").classList.remove("inspire-open");
  syncTopbarVar();   // back to the vault toolbar's height
  $("inspire").classList.add("hidden");
  setBulkBar();
}
function openInspireView() {
  collapseHoverRail();
  rememberPostsScroll();
  closeDetail();
  closeFollowupsView(); // full-page views are exclusive
  closeTrashView();
  closeGroupsView();
  fadeInView($("inspire"));
  $("main").classList.add("inspire-open");
  // The vault toolbar is hidden in this view, so --topbar-h has to be measured
  // from the brief bar or the kind/sort panels pin to the top of the screen.
  syncTopbarVar();
  loadInspireGallery();
  pushView("inspire");
}
function resetInspireControls() {
  const tools = $("inspire-tools");
  const actions = $("inspire-tool-actions");
  const copy = $("inspire-copy");
  if (tools && actions) tools.appendChild(actions);
  if (tools) tools.classList.remove("hidden");
  if (copy) {
    copy.classList.add("hidden");
    copy.classList.remove("copied");
    copy.title = "copy direction";
  }
}

// no close button: the sidebar tabs are the way out of a full-page view

/* ---------- follow-ups search ----------
   There is ONE search box for follow-ups: the vault search (FAB / command bar)
   mirrors into fuQuery through doSearch. The in-view box was a second field for
   the same job (owner: "keep the top one, drop the second"). */

// brief bar: one input, one go. Blank means "pick something from the vault".
const briefAsk = () => {
  const q = $("brief-q");
  runInspire(q ? q.value.trim() : "");
};
$("brief-go").addEventListener("click", briefAsk);
$("brief-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    briefAsk();
  }
});
// inspire is a first-class nav tab: opening it shows the gallery, never an
// instant generation. Asking is an explicit act with the bar.
const inspireTab = (e) => {
  if (e) e.preventDefault();
  $("sort-menu").classList.add("hidden");
  $("filters").classList.add("collapsed");
  closeCleanupView();
  closeFollowupsView();
  closeTrashView();
  $("settings").classList.add("hidden");
  openInspireView();
  resetInspirePreview();
  $("inspire-results").classList.add("hidden");
  const status = $("insp-status");
  if (status) { status.className = "import-status"; status.textContent = ""; }
  setInspireGalleryVisible(true);
};
$("btn-inspire-nav").addEventListener("click", inspireTab);

// Back inside Inspire closes the open brief and stays here; only a second back
// (with no brief on screen) leaves the tab.
window.addEventListener("popstate", () => {
  if (isSelfPop()) { backIntent = 0; return; }
  const main = $("main");
  if (!main || !main.classList.contains("inspire-open")) return;
  // A post opened from a ref wall owns this back press: closing it must land
  // back on the sparks/brief that spawned it, not wipe it for the gallery.
  const det = $("detail");
  if (det && !det.classList.contains("hidden")) return;
  if (backIntent) { backIntent = 0; return; }
  const results = $("inspire-results");
  if (results && !results.classList.contains("hidden")) {
    results.classList.add("hidden");
    results.innerHTML = "";
    resetInspireControls();
    resetInspirePreview();
    setInspireGalleryVisible(true);
    const s = $("insp-status");
    if (s) { s.className = "import-status"; s.textContent = ""; }
    
  }
});
$("cmd-inspire").addEventListener("click", inspireTab);

function runInspire(about, seedId = "", seedIds = [], mode = "brief") {
  const sparks = mode === "sparks";
  resetInspireControls();
  resetInspirePreview();
  const askBox = $("brief-q");
  if (askBox && typeof about === "string") askBox.value = about;
  const status = $("insp-status");
  status.className = "import-status";
  const nSeeds = seedIds.length || (seedId ? 1 : 0);
  status.textContent = nSeeds > 1
    ? `using ${nSeeds} posts as visual seeds…`
    : seedId
      ? "using this post as the visual seed…"
      : about ? `finding ${sparks ? "sparks" : "a brief"} for: ` + about : `picking ${sparks ? "ideas" : "an idea"} from the vault…`;
  $("inspire-results").classList.add("hidden");
  setInspireGalleryVisible(false);
  const body = { mode: sparks ? "sparks" : "brief", project: "mixed", platform: "any", about, seed_id: seedId, seed_ids: seedIds };
  if (sparks) body.count = 6;
  api("/api/inspire", { method: "POST", body })
    .then((started) => watchInspireJob(started.job_id, status))
    .catch((err) => {
      if (err.message === "auth required") return;
      status.className = "import-status error";
      status.textContent = "inspire failed: " + err.message;
    });
}

async function watchInspireJob(jobId, status) {
  const phase = { queued: "sampling your vault…", working: "writing it…" };
  while (true) {
    await new Promise((resolve) => setTimeout(resolve, 1300));
    let job;
    try {
      job = await api("/api/inspire/" + encodeURIComponent(jobId));
    } catch (err) {
      if (err.message === "auth required") return;
      status.textContent = "polling failed: " + err.message;
      continue;
    }
    if (!job || job.state === "missing") {
      status.className = "import-status error";
      status.textContent = "inspire job vanished";
      return;
    }
    if (job.state === "error") {
      status.className = "import-status error";
      status.textContent = "inspire failed: " + (job.error || "unknown");
      return;
    }
    if (job.state === "done") {
      status.className = "import-status";
      status.textContent = "";
      const result = job.result || {};
      if (result.mode === "brief") {
        renderBrief(result, jobId, job);
        if (Date.now() - galleryLoaded > 1500) loadInspireGallery(true);
        return;
      }
      if (result.mode === "sparks") {
        renderSparks(result, jobId);
        if (Date.now() - galleryLoaded > 1500) loadInspireGallery(true);
        return;
      }
      renderInspireResult(result);
      renderInspirePreviewComposer(result, jobId);
      const exportBtn = $("inspire-export");
      if (exportBtn) exportBtn.classList.remove("hidden");
      return;
    }
    status.classList.remove("error");
    status.textContent = phase[job.state] || "working…";
  }
}

function resolveInspRef(token, candidates) {
  if (token == null) return "";
  const t = String(token);
  const m = t.match(/^r(\d{1,2})$/i);
  const idx = m ? Number(m[1]) : -1;
  if (idx >= 0 && idx < candidates.length) return candidates[idx].id;
  return candidates.some((c) => c.id === t) ? t : "";
}

/* A spark row says "build a drink with R0, R10". R-tokens are internal ref
   keys; swap them for the saved card's own title so the line reads in English. */
function refTokensToTitles(text, candidates) {
  const src = String(text == null ? "" : text);
  if (!src) return "";
  const list = Array.isArray(candidates) ? candidates : [];
  return src.replace(/\bR(\d{1,2})\b/g, (m, n) => {
    const item = list[Number(n)];
    if (!item) return m;
    const t = String(item.title || item.text || "").trim().replace(/\s+/g, " ");
    return t ? t.slice(0, 40) : m;
  });
}

/* Inline vault refs: the saved cards themselves, one sideways strip. The app
   shows refs inside the row; this is that, not a badge with a number. */
function vaultRefStrip(cands) {
  const list = (Array.isArray(cands) ? cands : []).filter((c) => c && c.id);
  if (!list.length) return "";
  const cards = list.map((c) => {
    const title = String(c.title || c.text || "").trim().replace(/\s+/g, " ");
    const thumb = c.cover && c.cover.thumb ? String(c.cover.thumb) : "";
    const img = thumb ? `<img src="${escHtmlAttr(mediaUrl(thumb))}" alt="" loading="lazy">` : "";
    return `<button type="button" class="spark-ref" data-id="${escAttr(String(c.id))}" title="${escAttr(title.slice(0, 90) || "open saved post")}">${img}</button>`;
  }).join("");
  return cards ? `<div class="spark-refs">${cards}</div>` : "";
}

function rowRefCards(tokens, candidates) {
  const list = Array.isArray(candidates) ? candidates : [];
  const values = Array.isArray(tokens) ? tokens : tokens == null ? [] : [tokens];
  const seen = new Set();
  const out = [];
  values.forEach((token) => {
    const id = resolveInspRef(token, list);
    if (!id || seen.has(id)) return;
    seen.add(id);
    const hit = list.find((c) => c && String(c.id) === String(id));
    if (hit) out.push(hit);
  });
  return out;
}

/* Any inline vault ref strip opens the saved post in place. */
document.addEventListener("click", (e) => {
  const ref = e.target.closest && e.target.closest(".spark-ref[data-id], .steal-post-link[data-id]");
  if (!ref) return;
  e.preventDefault();
  e.stopPropagation();
  openDetail(ref.dataset.id);
});

function inspRefChips(refs, candidates) {
  const values = Array.isArray(refs) ? refs : refs == null ? [] : [refs];
  const seen = new Set();
  return values.map((ref) => {
    const id = resolveInspRef(ref, candidates);
    if (!id || seen.has(id)) return "";
    seen.add(id);
    const rawRef = String(ref == null ? "" : ref);
    const idxMatch = rawRef.match(/^r(\d{1,2})$/i);
    const item = idxMatch
      ? (candidates || [])[Number(idxMatch[1])]
      : (candidates || []).find((c) => c && c.id === id);
    const title = String((item && (item.title || item.text)) || "").trim().replace(/\s+/g, " ").slice(0, 26);
    const label = title || ("saved #" + id.slice(0, 6));
    return `<button type="button" class="chip inspire-ref-chip" data-ref-id="${escAttr(id)}" title="open this saved item">${esc(label)}</button>`;
  }).join("");
}

/* Google Fonts preview helpers */
const SYSTEM_FONTS = new Set(["system-ui", "sans-serif", "serif", "monospace", "ui-sans-serif", "ui-serif", "ui-monospace", "arial", "helvetica", "georgia", "times new roman", "courier new", "times", "courier", "impact", "verdana"]);

function cssFamilyString(family) {
  const clean = String(family || "").trim().replace(/["'\\]/g, "");
  return clean ? "'" + clean + "', system-ui, sans-serif" : "system-ui, sans-serif";
}

function canLoadGoogleFont(family) {
  const f = String(family || "").trim().toLowerCase();
  if (!/^[a-z0-9 .&()-]+$/i.test(String(family || "").trim())) return false;
  return !SYSTEM_FONTS.has(f) && f.length > 1 && f.length < 80;
}

function loadGoogleFont(family) {
  const clean = String(family || "").trim();
  if (!canLoadGoogleFont(clean)) return;
  const href = "https://fonts.googleapis.com/css2?family=" + encodeURIComponent(clean) + ":wght@400;600;800&display=swap";
  if (document.querySelector(`link[href="${href}"]`)) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

function familySpecimenUrl(family) {
  const clean = String(family || "").trim();
  if (!clean) return "";
  return "https://fonts.google.com/?query=" + encodeURIComponent(clean);
}

/* ---------- inspire result rendering ---------- */
function buildInspireCopy(direction) {
  const lines = [];
  if (direction.title) lines.push("DIRECTION: " + direction.title.toUpperCase() + "\n");
  if (direction.summary) lines.push(direction.summary + "\n");
  const palette = Array.isArray(direction.palette) ? direction.palette : [];
  if (palette.length) {
    lines.push("palette");
    palette.forEach((p) => lines.push(`- ${p.hex || ""}${p.name ? " " + p.name : ""}${p.role ? " / " + p.role : ""}`));
  }
  const typo = direction.typography || {};
  if (typo.direction) lines.push("\ntypography\n" + typo.direction);
  (typo.families || []).forEach((f) => lines.push(`- ${f.family || ""} (${f.role || "body"}): ${f.why || ""}`));
  const materials = direction.materials || direction.material_language || null;
  if (materials && (materials.name || materials.concept || (materials.facets || []).length)) {
    lines.push("\nmaterials — " + (materials.name || "one system"));
    if (materials.concept) lines.push(materials.concept);
    (materials.facets || []).forEach((x) => lines.push(`- ${x.name || ""}: ${x.what || ""}${x.ref ? " (" + x.ref + ")" : ""}`));
  } else {
    const treatments = Array.isArray(direction.treatments) ? direction.treatments : [];
    if (treatments.length) {
      lines.push("\ntreatments");
      treatments.forEach((x) => lines.push(`- ${x.name || ""}: ${x.what || ""}`));
    }
  }
  const tags = Array.isArray(direction.tags) ? direction.tags : Array.isArray(direction.mood) ? direction.mood : [];
  if (tags.length) lines.push("\ntags: " + tags.join(", "));
  return lines.join("\n");
}

function contrastText(hex) {
  const rgb = hexToRgb(String(hex || "").replace(/^#/, ""));
  if (!rgb) return "#17121f";
  const [r, g, b] = rgb.map((v) => v / 255);
  const lin = [r, g, b].map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  const L = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  return L > 0.33 ? "#17121f" : "#f2eefa";
}

/* ---------- build brief: one thing to make, from saved taste ---------- */

/* ---------- inspire gallery: every finished brief, newest first ---------- */

let galleryLoaded = 0;
let galleryJobs = [];
let inspireSort = "newest";
let inspireKind = "";
// Columns per grid-size preset, the same three the vault and follow-ups use:
// exploded 2, regular 3, dense 6. Derived from settings.gridSize so one control
// drives every tab instead of inspire keeping a private column count.
const GRID_COLS = { exploded: 2, regular: 3, dense: 6 };
function inspireColsNow() {
  // A phone gets the same collapsed scale as every other masonry host
  // (dense 3 / regular 2 / exploded 1); the 6/3/2 desktop counts put six
  // thumbnails across a 390px screen.
  if (window.matchMedia && window.matchMedia("(max-width: 560px)").matches) {
    const p = gridSizePreset(settings.gridSize);
    return p === "dense" ? 3 : p === "exploded" ? 1 : 2;
  }
  return GRID_COLS[gridSizePreset(settings.gridSize)] || GRID_COLS.regular;
}

/* The ask bar, filter/sort/grid-size controls belong to the GALLERY. With a
   brief open the page is the brief, so the controls go away and come back with
   the grid (owner: "controls belong to the gallery, not to a brief"). */
function setInspireControlsVisible(show) {
  const bar = $("brief-bar");
  if (bar) bar.classList.toggle("hidden", !show);
  if (show) return;
  ["brief-filter-panel", "brief-sort-panel", "inspire-preview"].forEach((id) => {
    const el = $(id);
    if (el) el.classList.add("hidden");
  });
}

function setInspireGalleryVisible(show) {
  const host = $("inspire-gallery");
  if (host) host.classList.toggle("hidden", !show);
  setInspireControlsVisible(show);
  setBulkBar();
}

let gallerySig = "";

/* Hover verbs on a brief card: pull the picture down, or drop the brief. */
function downloadMediaName(name) {
  if (!name) return;
  const a = document.createElement("a");
  a.href = mediaUrl(name);
  a.download = String(name).split("/").pop() || "taste-engine";
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function deleteBriefFromCard(jobId) {
  if (!jobId) return;
  if (!window.confirm("delete this brief?")) return;
  try {
    await api("/api/inspire/delete", { method: "POST", body: { job_ids: [jobId] } });
    const el = document.querySelector(`#inspire-gallery .inspire-gallery-card[data-job="${jobId}"]`);
    if (el) el.remove();
    if (Date.now() - galleryLoaded > 800) loadInspireGallery(true);
  } catch (err) {
    if (err.message !== "auth required") console.warn("brief delete failed:", err.message);
  }
}
function renderInspireGallery(jobs) {
  const host = $("inspire-gallery");
  if (!host) return;
  galleryJobs = Array.isArray(jobs) ? jobs.slice() : [];
  if (inspireKind) jobs = jobs.filter((j) => String(j.kind || "").toLowerCase() === inspireKind);
  jobs = (jobs || []).slice().sort((a, b) => {
    if (inspireSort === "oldest") return String(a.updated_at).localeCompare(String(b.updated_at));
    if (inspireSort === "best") return (Number(b.slop && b.slop.score) || -1) - (Number(a.slop && a.slop.score) || -1);
    return String(b.updated_at).localeCompare(String(a.updated_at));
  });
  if (!jobs || !jobs.length) {
    if (host.innerHTML) host.innerHTML = "";
    gallerySig = "";
    return;
  }
  // Same cards, same order, same density: leave the DOM alone. Replacing it
  // re-requests every thumbnail, which is the visible flicker on every open.
  const sig = inspireSort + "|" + inspireKind + "|" + inspireColsNow() + "|" +
    jobs.map((j) => j.job_id + ":" + j.updated_at + ":" + (j.thumb || "")).join(",");
  if (sig === gallerySig && host.childElementCount) return;
  gallerySig = sig;
  host.innerHTML = `
    <div class="inspire-gallery-grid" style="column-count:${inspireColsNow()};column-width:auto">
      ${jobs.map((j) => {
        const score = j.slop && j.slop.score != null ? Number(j.slop.score) : null;
        const band = j.slop ? j.slop.band || "" : "";
        // Two rows, always: month-day on top, clock underneath. A single
        // "MM-DD HH:MM" string wrapped wherever the card's width ran out, so
        // cards side by side showed the stamp in different shapes.
        const stamp = String(j.updated_at || "").slice(5, 16).replace("T", " ");
        const whenDate = stamp.slice(0, 5);
        const whenTime = stamp.slice(6, 11);
        const aspect = j.aspect ? ` style="aspect-ratio:${Number(j.aspect) || 1.6}"` : "";
        const thumb = j.thumb
          ? `<img class="gc-img"${aspect} src="${escHtmlAttr(mediaUrl(j.thumb))}" alt="" decoding="async" onerror="const c=this.closest('.inspire-gallery-card');this.remove();c&&c.classList.add('text-only')">`
          : "";
        const rawTitle = String(j.title || "").trim();
        const title = (/^untitled( brief)?$/i.test(rawTitle) ? "" : rawTitle) || String(j.about || "").trim();
        const thumbName = String(j.thumb || "");
        return `<button type="button" class="inspire-gallery-card${thumb ? "" : " text-only"}" data-job="${escAttr(j.job_id)}">
          ${thumb}
          <span class="card-hover-actions inspire-hover">
            ${thumbName ? `<span class="card-hover-btn inspire-dl" role="button" tabindex="0" title="download the picture" data-thumb="${escAttr(thumbName)}">${ic("download")}</span>` : ""}
            <span class="card-hover-btn card-hover-delete inspire-del" role="button" tabindex="0" title="delete this brief">${ic("trash")}</span>
          </span>
          <span class="gc-body">
            <span class="gc-title">${title ? esc(title) : "untitled brief"}</span>
          </span>
        </button>`;
      }).join("")}
    </div>`;
  host.querySelectorAll(".inspire-gallery-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      const dl = e.target.closest && e.target.closest(".inspire-dl");
      if (dl) { e.preventDefault(); e.stopPropagation(); downloadMediaName(dl.dataset.thumb); return; }
      const del = e.target.closest && e.target.closest(".inspire-del");
      if (del) { e.preventDefault(); e.stopPropagation(); deleteBriefFromCard(card.dataset.job); return; }
      // same modifier as posts and follow-ups: ctrl/cmd toggles, shift ranges
      if (selModifierClick(e, card)) return;
      openInspireJob(card.dataset.job);
    });
  });
  selPaint();
  bindInspireControls();
}

// One painter for the inspire tool buttons: the glyph carries the open state.
function paintBriefToolBtn(btn, open, closedIcon) {
  if (!btn) return;
  const wrap = btn.querySelector(".ic");
  if (wrap && closedIcon) wrap.innerHTML = open ? ICONS.x : closedIcon;
  btn.classList.toggle("active", !!open);
  btn.setAttribute("aria-expanded", open ? "true" : "false");
}

function bindInspireControls() {
  const fbtn = $("brief-kind-filter");
  const sbtn = $("brief-sort");
  const cbtn = $("brief-cols");
  const fpanel = $("brief-filter-panel");
  const spanel = $("brief-sort-panel");
  const setOpen = (panel, other, btn, otherBtn) => {
    const open = panel.classList.toggle("hidden") === false;
    other.classList.add("hidden");
    // The glyph follows its own panel, exactly like the vault toolbar: X while
    // open, the original mark when closed. Color-only "active" left the filter
    // showing a funnel with its panel open.
    paintBriefToolBtn(btn, open, ICONS.filters);
    paintBriefToolBtn(otherBtn, false, SORT_ICON);
  };
  if (fbtn && fpanel) {
    fbtn.onclick = () => {
      const kinds = [...new Set(galleryJobs.map((j) => String(j.kind || "").toLowerCase()).filter(Boolean))].sort();
      // escAttr("") returns the fallback slug "link", which turned the "all"
      // chip into a filter for kind=link and emptied the gallery on tap.
      const chips = ["", ...kinds].map((k) =>
        `<button type="button" class="chip${k === inspireKind ? " active" : ""}" data-kind="${k ? escAttr(k) : ""}">${esc(k || "all")}</button>`
      ).join("");
      const host = $("brief-kind-chips");
      if (host) host.innerHTML = chips;
      if (host) host.querySelectorAll(".chip").forEach((c) => {
        c.onclick = () => {
          inspireKind = c.dataset.kind || "";
          renderInspireGallery(galleryJobs);
          fpanel.classList.add("hidden");
          paintBriefToolBtn(fbtn, false, ICONS.filters);
        };
      });
      setOpen(fpanel, spanel, fbtn, sbtn);
    };
  }
  if (sbtn && spanel) {
    sbtn.onclick = () => {
      const opts = [["newest", "newest"], ["oldest", "oldest"], ["best", "best quality"], ["worst", "worst quality"]];
      const host = $("brief-sort-chips");
      if (host) {
        host.innerHTML = opts.map(([v, label]) =>
          `<button type="button" class="sort-option${v === inspireSort ? " active" : ""}" data-sort="${escAttr(v)}">${esc(label)}</button>`
        ).join("");
        host.querySelectorAll(".sort-option").forEach((c) => {
          c.onclick = () => {
            inspireSort = c.dataset.sort || "newest";
            renderInspireGallery(galleryJobs);
            spanel.classList.add("hidden");
            paintBriefToolBtn(sbtn, false, SORT_ICON);
          };
        });
      }
      setOpen(spanel, fpanel, sbtn, fbtn);
    };
  }
  if (cbtn) {
    // Same presets, same glyphs and same order as the vault button: dense (6
    // columns, 9-block mark), regular (3 columns), exploded (2 columns). The
    // click writes settings.gridSize, so the choice carries to every tab.
    const preset = gridSizePreset(settings.gridSize);
    cbtn.title = "grid size: " + preset;
    cbtn.setAttribute("aria-label", cbtn.title);
    const ic = $("brief-cols-ic");
    if (ic) ic.innerHTML = ICONS["grid-" + preset] || ICONS["grid-regular"];
    cbtn.onclick = () => {
      const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
      settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
      saveSettings();
      if (typeof syncGridSizeButton === "function") syncGridSizeButton();
      renderInspireGallery(galleryJobs);
    };
  }
}

async function loadInspireGallery(force) {
  // Opening the tab used to refetch and rebuild the whole gallery every time,
  // which is the flash you see after multi-select -> inspire. A gallery that is
  // already painted and younger than the window is simply revealed; anything
  // that must be current (a finished job) passes force.
  const host = $("inspire-gallery");
  if (!force && host && host.childElementCount && Date.now() - galleryLoaded < 30000) {
    revealView($("inspire"));
    return;
  }
  galleryLoaded = Date.now();
  try {
    const data = await api("/api/inspire/recent?limit=30");
    renderInspireGallery(data.jobs || []);
  } catch (err) {
    if (err.message !== "auth required") renderInspireGallery([]);
  }
  revealView($("inspire"));
}

async function openInspireJob(jobId) {
  if (!jobId) return;
  ["brief-filter-panel", "brief-sort-panel"].forEach((id) => {
    const el = $(id);
    if (el) el.classList.add("hidden");
  });
  paintBriefToolBtn($("brief-kind-filter"), false, ICONS.filters);
  paintBriefToolBtn($("brief-sort"), false, SORT_ICON);
  try { history.pushState({ view: "inspire", job: jobId }, "", "/inspire"); } catch (_) {}
  const status = $("insp-status");
  if (status) {
    status.className = "import-status";
    status.textContent = "opening earlier brief…";
  }
  try {
    const job = await api("/api/inspire/" + encodeURIComponent(jobId));
    if (!job || job.state !== "done" || !job.result) {
      if (status) status.textContent = "that brief is not ready";
      return;
    }
    resetInspireControls();
    resetInspirePreview();
    if (status) status.textContent = "";
    const result = job.result;
    if (result.mode === "brief") {
      renderBrief(result, jobId, job);
    } else if (result.mode === "sparks") {
      renderSparks(result, jobId);
    } else {
      renderInspireResult(result);
      renderInspirePreviewComposer(result, jobId);
      const exportBtn = $("inspire-export");
      if (exportBtn) exportBtn.classList.remove("hidden");
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  } catch (err) {
    if (status) status.textContent = "could not open that brief: " + err.message;
  }
}

/* Every brief section is a collapsible block (no hairline dividers). The
   collapsed/expanded state is remembered per section, the same way the detail
   panel's rows are, so a section you closed stays closed on the next brief. */
function briefRowKey(label) {
  return String(label || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}
function briefRowOpen(key, fallback) {
  const rows = settings.briefRows || {};
  return key in rows ? !!rows[key] : fallback;
}
function briefSetRow(key, open) {
  if (!key) return;
  settings.briefRows = settings.briefRows || {};
  settings.briefRows[key] = !!open;
  saveSettings();
}
function briefSection(label, body, open = true) {
  if (!body) return "";
  const key = briefRowKey(label);
  const isOpen = briefRowOpen(key, open);
  return `<section class="brief-block">
    <button class="row-toggle${isOpen ? " open" : ""}" type="button" data-brief-row="${key}" aria-expanded="${isOpen ? "true" : "false"}"><span>${esc(label)}</span><span class="row-chev">${ic("chev-r", "sm")}</span></button>
    <div class="row-body${isOpen ? "" : " hidden"}">${body}</div>
  </section>`;
}

function bindBriefSections(host) {
  host.querySelectorAll(".brief-block > .row-toggle").forEach((btn) => {
    if (btn.id === "brief-renders-toggle") return; // bindBriefRenders owns that one
    btn.addEventListener("click", () => {
      const open = btn.classList.toggle("open");
      btn.setAttribute("aria-expanded", String(open));
      const body = btn.nextElementSibling;
      if (body) body.classList.toggle("hidden", !open);
      briefSetRow(btn.dataset.briefRow, open);
    });
  });
}

function renderBrief(result, jobId, job) {
  const host = $("inspire-results");
  if (!host) return;
  const b = result.brief || {};
  const refs = Array.isArray(result.refs) ? result.refs : [];
  const pal = Array.isArray(b.palette) ? b.palette : [];
  const themes = Array.isArray(b.themes) ? b.themes : [];
  const make = Array.isArray(b.make) ? b.make : [];
  const steal = Array.isArray(b.steal) ? b.steal : [];
  const ts = b.type_system && typeof b.type_system === "object" ? b.type_system : null;
  const fams = ts && Array.isArray(ts.families) ? ts.families : [];
  fams.forEach((f) => loadGoogleFont(f.family));

  const themesHtml = themes.length
    ? `<ul class="brief-list">${themes.map((t) => `<li><strong>${esc(t.name || "")}</strong><p>${esc(t.why || "")}</p>${t.refs ? `<div class="inspire-facet-refs">${inspRefChips(t.refs, refs)}</div>` : ""}</li>`).join("")}</ul>`
    : "";

  const palHtml = pal.length
    ? `<div class="inspire-swatches">${pal.map((p) => {
        const hex = (p.hex || "#888").toLowerCase();
        const ink = contrastText(hex);
        return `<button type="button" class="swatch" data-hex="${escHtmlAttr(p.hex || "")}" style="background:${escHtmlAttr(hex)};color:${ink}" title="copy ${escHtmlAttr(p.hex || "")}">
        <span class="swatch-name">${esc(p.name || "")}</span>
        <span class="swatch-role">${esc(p.role || "")}</span>
        <span class="swatch-hex">${esc(hex)}</span></button>`;
      }).join("")}</div>`
    : "";

  // Font section: five real candidates from the local font engine, not a
  // family name the model guessed. No typography explainer line: "one fat
  // display weight at 3x" tells a builder nothing (owner, Dec 6).
  const fontQuery = [themes.map((t) => t.name).join(" "), b.one_liner || "", b.kind || ""]
    .join(" ").trim().slice(0, 200);
  const typeHtml = fontQuery
    ? `<div class="inspire-families" id="brief-font-picks" data-q="${escHtmlAttr(fontQuery)}"><span class="inspire-families-empty">loading fonts…</span></div>`
    : "";

  const makeHtml = make.length
    ? `<ol class="brief-steps">${make.map((s) => `<li>${esc(s.step || "")}${s.detail ? `<em>${esc(s.detail)}</em>` : ""}</li>`).join("")}</ol>`
    : "";

  // The brief prompt asks for plain strings, but the model answers with
  // {ref, text} objects just as often. Read every shape it has used — the
  // object-only form left the steal block with a header and no lines.
  const stealLine = (s) => {
    if (s && typeof s === "object") {
      for (const k of ["line", "text", "what", "why", "note", "step", "takeaway", "lesson"]) {
        const v = s[k];
        if (typeof v === "string" && v.trim()) return v;
      }
      const extra = Object.entries(s).find(([k, v]) =>
        k !== "ref" && k !== "id" && typeof v === "string" && v.trim() && v !== s.ref);
      return extra ? extra[1] : "";
    }
    return String(s || "");
  };
  const stealItems = steal.map((s) => {
    // ref token hides under ref, detail or hex depending on the writer
    const tokenOf = (o) => {
      if (!o || typeof o !== "object") return "";
      for (const k of ["ref", "detail", "hex"]) {
        const v = String(o[k] || "").trim();
        if (/^r\d{1,2}$/i.test(v)) return v;
      }
      for (const v of Object.values(o)) {
        const t = String(v || "").trim();
        if (/^r\d{1,2}$/i.test(t)) return t;
      }
      return "";
    };
    const token = tokenOf(s);
    const hit = token ? rowRefCards([token], refs)[0] : null;
    const hitTitle = hit ? String(hit.title || hit.text || "").trim().replace(/\s+/g, " ") : "";
    let line = stealLine(s).trim().replace(/^r\d{1,2}\s*:\s*/i, "");
    // a bare r-token is an internal key, not a sentence: show the post instead
    if (/^r\d{1,2}$/i.test(line)) line = hitTitle;
    if (!line) return "";
    // the saved post itself, small, under the line — same shape as the sparks strip
    const strip = hit ? vaultRefStrip([hit]) : "";
    return `<li>${esc(line)}${strip}</li>`;
  }).join("");
  // Nothing readable in the list: drop the section instead of drawing a header
  // over an empty box.
  const stealHtml = stealItems ? `<ul class="brief-steal">${stealItems}</ul>` : "";

  const promptHtml = b.build_prompt
    ? `<div class="brief-prompt" id="brief-prompt-box"><button type="button" class="brief-copy" id="brief-copy">copy</button>${esc(b.build_prompt)}</div>`
    : "";

  const logo = b.logo && b.logo.id ? b.logo : null;
  const logoHtml = logo
    ? `<div class="brief-logo">
        <div class="brief-logo-mark" data-ph><img id="brief-logo-img" data-src="/logos/${escAttr(String(logo.id))}.jpg" alt="suggested logo mark"></div>
        <div class="brief-logo-text"><p class="inspire-text">${esc(logo.why || "")}</p>
        <p class="inspire-refs-note">Logo Modernism plate ${esc(String(logo.id))}${logo.caption ? " · " + esc(logo.caption) : ""}</p></div>
      </div>`
    : "";

  const rendersOpen = briefRowOpen("renders", false);
  const rendersHtml = `
    <section class="brief-block brief-renders">
      <button class="row-toggle${rendersOpen ? " open" : ""}" type="button" id="brief-renders-toggle" data-brief-row="renders" aria-expanded="${rendersOpen ? "true" : "false"}"><span>renders</span><span class="row-chev">${ic("chev-r", "sm")}</span></button>
      <div class="row-body${rendersOpen ? "" : " hidden"}" id="brief-renders-body">
        <div class="brief-render-actions">
          <button type="button" class="chip render-quality" id="brief-render-quality" title="render quality: medium">M</button>
          <div class="render-group">
            <button type="button" class="chip render-step" id="brief-render-minus" aria-label="fewer renders">−</button>
            <span class="render-count-n" id="brief-render-count">2</span>
            <button type="button" class="chip render-step" id="brief-render-plus" aria-label="more renders">+</button>
          </div>
          <button type="button" class="btn-primary" id="brief-render-btn" title="render samples" aria-label="render samples">${ic("image")}</button>
        </div>
        <p class="import-status" id="brief-render-status"></p>
        <div class="inspire-preview-shots" id="brief-render-shots"></div>
      </div>
    </section>`;

  const refsHtml = refs.length
    ? '<div class="inspire-refs">' + refs.map((c, i) => '<div class="brief-ref">' + similarCardHtml(c, i) + "</div>").join("") + '</div><p class="inspire-refs-note">click any card to open it.</p>'
    : "";

  const brainstorm = result.brainstorm && result.brainstorm.name
    ? `<p class="inspire-refs-note">open brainstorm · lens: ${esc(result.brainstorm.name)}</p>`
    : "";

  setInspireGalleryVisible(false);
  const about = (result.about || "").trim();
  // ask -> kind -> quality. The ask IS the name (the chip echoing it was
  // redundant and is gone).
  const chips = [
    b.kind ? `<span class="brief-chip">${esc(b.kind)}</span>` : "",
    result.slop
      ? `<span class="brief-chip quality ${escAttr(result.slop.band || "")}" title="${escAttr((result.slop.fired || []).map((r) => r.label).join(" · "))}">quality ${Number(result.slop.score) || 0} · ${esc(result.slop.band || "")}${result.slop.repaired ? " · repaired" : ""}</span>`
      : "",
  ].filter(Boolean).join("");
  const heading = about || String(b.title || "").trim() || "build brief";
  host.innerHTML = `
  <div class="inspire-output">
    <div class="inspire-head"><h3>${esc(heading)}</h3></div>
    ${chips ? `<div class="brief-chips">${chips}</div>` : ""}
    ${b.one_liner ? `<p class="brief-one-liner">${esc(b.one_liner)}</p>` : ""}
    ${briefSection("logo", logoHtml)}
    ${briefSection("themes", themesHtml)}
    ${briefSection("palette", palHtml)}
    ${briefSection("font", typeHtml)}
    ${rendersHtml}
    ${briefSection("make", makeHtml)}
    ${briefSection("steal", stealHtml)}
    ${briefSection("build prompt", promptHtml)}
    ${briefSection("from your vault", refsHtml)}
    ${brainstorm}
  </div>`;
  host.classList.remove("hidden");
  bindBriefSections(host);

  const copyBtn = $("inspire-copy");
  if (copyBtn) copyBtn.classList.add("hidden");
  const exportBtn = $("inspire-export");
  if (exportBtn) exportBtn.classList.add("hidden");

  const pcopy = $("brief-copy");
  if (pcopy) pcopy.addEventListener("click", async () => {
    try {
      await copyText(b.build_prompt || "");
      pcopy.classList.add("copied");
      pcopy.textContent = "copied";
      setTimeout(() => { pcopy.classList.remove("copied"); pcopy.textContent = "copy"; }, 1200);
    } catch (_) {}
  });
  host.querySelectorAll(".swatch").forEach((sw) => sw.addEventListener("click", () => {
    const hex = sw.dataset.hex || "";
    if (!hex) return;
    copyText(hex).then(() => {
      sw.classList.add("copied");
      setTimeout(() => sw.classList.remove("copied"), 700);
    }).catch(() => {});
  }));
  host.querySelectorAll(".inspire-ref-chip").forEach((chip) => chip.addEventListener("click", () => {
    const id = chip.dataset.refId;
    if (id) openDetail(id);
  }));
  bindSimilarCards(host);
  hydrateSimilarMedia(host, refs, null);
  bindBriefRenders(b, pal, themes, jobId, result, job);
  loadBriefFontPicks();
  bakeBriefFonts(host);
  const logoImg = host.querySelector("#brief-logo-img");
  if (logoImg && logoImg.dataset.src) {
    // Plain <img src>, like /media thumbs: /logos is outside the /api auth layer,
    // so no header or blob round-trip is needed.
    logoImg.addEventListener("error", () => {
      const box = logoImg.closest(".brief-logo");
      if (box) box.remove();
    });
    logoImg.src = logoImg.dataset.src;
  }
}

/* Resolve every brief type family through the local font engine and serve the
   real file through our own origin, so the sample text IS the typeface. */
const bakedBriefFaces = new Set();
async function bakeBriefFonts(host) {
  const cards = [...host.querySelectorAll(".inspire-family[data-family]")];
  await Promise.all(cards.map(async (card) => {
    const fam = (card.dataset.family || "").trim();
    if (!fam) return;
    try {
      // A font-roulette pick already carries its catalogue id, so skip the
      // exact-name lookup (which misses names like "Patrick Hand SC").
      const pickId = (card.dataset.fontId || "").trim();
      let match = null;
      if (/^[0-9]+$/.test(pickId)) {
        match = { id: pickId, source_url: "" };
      } else {
        const data = await api("/api/fonts/lookup?family=" + encodeURIComponent(fam));
        match = data && data.match;
      }
      if (!match || !/^[a-z0-9_-]+$/i.test(String(match.id || ""))) return;
      const face = "bf-" + match.id;
      if (!bakedBriefFaces.has(face)) {
        const st = document.createElement("style");
        // /fontfile is outside /api: an @font-face src carries no Basic header.
        st.textContent = `@font-face{font-family:'${face}';src:url('/fontfile/${match.id}');font-display:swap;}`;
        document.head.appendChild(st);
        bakedBriefFaces.add(face);
      }
      try {
        await document.fonts.load(`16px '${face}'`);
      } catch (_) {}
      if (!document.fonts.check(`16px '${face}'`)) return;  // no TTF (Google row)
      card.style.fontFamily = `'${face}', ${cssFamilyString(fam)}`;
      const link = card.querySelector(".family-name-link");
      if (link) {
        link.style.fontFamily = "inherit";
        if (match.source_url) {
          link.href = match.source_url;
          link.title = "open this font on its source";
        }
      }
    } catch (_) {}
  }));
}

/* Sparks: a scan sheet, not a brief. Same reference wall, none of the sections a
   single build needs (no palette, no fonts, no steps). Server already dropped
   malformed rows, so this only lays out what survived. */
function renderSparks(result, jobId) {
  setInspireGalleryVisible(false);
  const host = $("inspire-results");
  if (!host) return;
  const rows = Array.isArray(result.sparks) ? result.sparks : [];
  const refs = Array.isArray(result.refs) ? result.refs : [];
  const about = (result.about || "").trim();
  const heading = about || "sparks";
  const chip = `<span class="brief-chip">sparks · ${rows.length}</span>`;
  const listHtml = rows.length
    ? `<ol class="brief-steps spark-list">${rows.map((s) => {
        const title = refTokensToTitles(String(s.title || "").trim(), refs);
        const line = refTokensToTitles(String(s.one_liner || "").trim(), refs);
        const why = refTokensToTitles(String(s.why_now || "").trim(), refs);
        const chips = Array.isArray(s.refs) && s.refs.length ? vaultRefStrip(rowRefCards(s.refs, refs)) : "";
        return `<li><strong>${esc(title)}</strong>${line ? ` ${esc(line)}` : ""}${why ? `<em>${esc(why)}</em>` : ""}${chips}</li>`;
      }).join("")}</ol>`
    : `<p class="inspire-refs-note">no sparks survived the schema — run it again.</p>`;
  const refsHtml = refs.length
    ? '<div class="inspire-refs">' + refs.map((c, i) => '<div class="brief-ref">' + similarCardHtml(c, i) + "</div>").join("") + '</div><p class="inspire-refs-note">click any card to open it.</p>'
    : "";
  host.innerHTML = `
  <div class="inspire-output">
    <div class="inspire-head"><h3>${esc(heading)}</h3></div>
    <div class="brief-chips">${chip}</div>
    ${briefSection("sparks", listHtml)}
    ${briefSection("from your vault", refsHtml, false)}
  </div>`;
  host.classList.remove("hidden");
  bindBriefSections(host);
  const copyBtn = $("inspire-copy");
  if (copyBtn) copyBtn.classList.add("hidden");
  const exportBtn = $("inspire-export");
  if (exportBtn) exportBtn.classList.add("hidden");
  host.querySelectorAll(".inspire-ref-chip").forEach((c) => c.addEventListener("click", () => {
    const id = c.dataset.refId;
    if (id) openDetail(id);
  }));
  bindSimilarCards(host);
  hydrateSimilarMedia(host, refs, null);
  if (Date.now() - galleryLoaded > 1500) loadInspireGallery(true);
}

function renderInspireResult(result) {
  setInspireGalleryVisible(false);
  const host = $("inspire-results");
  if (!host) return;
  const direction = result.direction || {};
  const candidates = result.candidates || [];
  const palette = Array.isArray(direction.palette) ? direction.palette : [];
  const guidance = result.palette_guidance || {};
  const guidanceWarnings = Array.isArray(guidance.warnings) ? guidance.warnings : [];
  const guidanceHtml = guidanceWarnings.length
    ? `<p class="inspire-palette-note">palette note: ${guidanceWarnings.map((warning) => esc(warning)).join(" ")}</p>`
    : "";
  const typo = direction.typography || {};
  const families = Array.isArray(typo.families) ? typo.families : [];
  const tags = Array.isArray(direction.tags) ? direction.tags : Array.isArray(direction.mood) ? direction.mood : [];
  const refIds = (direction.refs || []).map((t) => resolveInspRef(t, candidates)).filter(Boolean);
  // Show the full sampled mix (not just the cited refs) — more material to browse.
  const refs = candidates;

  const tagsHtml = tags.length ? `<div class="inspire-tags">${tags.map((t) => `<span class="chip-tag">${esc(t)}</span>`).join("")}</div>` : "";

  const palHtml = palette.length ? `<h4>palette</h4>${guidanceHtml}<div class="inspire-swatches">${palette.map((p) => {
    const hex = (p.hex || "#888").toLowerCase();
    const ink = contrastText(hex);
    return `
    <button type="button" class="swatch" data-hex="${escHtmlAttr(p.hex || "")}" style="background:${escHtmlAttr(hex)};color:${ink}" title="copy ${escHtmlAttr(p.hex || "")}">
      <span class="swatch-name">${esc(p.name || "")}</span>
      <span class="swatch-role">${esc(p.role || "")}</span>
      <span class="swatch-hex">${esc(hex)}</span>
    </button>`;
  }).join("")}</div>` : "";

  // Live font preview: load each unique family from Google Fonts and render a specimen.
  const uniqueFamilies = [];
  families.forEach((f) => {
    const fam = String(f.family || "").trim();
    if (fam && !uniqueFamilies.includes(fam)) uniqueFamilies.push(fam);
  });
  uniqueFamilies.forEach(loadGoogleFont);

  const typoHtml = (typo.direction || families.length) ? `<h4>typography</h4>${typo.direction ? `<p class="inspire-text">${esc(typo.direction)}</p>` : ""}${families.length ? `<div class="inspire-families">${families.map((f) => {
    const fam = String(f.family || "").trim();
    const specimen = familySpecimenUrl(fam);
    const famStyle = cssFamilyString(fam);
    // One name only, and it IS the link. The whole card renders in the font
    // so the user reads the actual face instead of a separate specimen.
    const famEl = specimen
      ? `<a class="family-name-link" style="font-family:${famStyle}" href="${esc(specimen)}" target="_blank" rel="noopener" title="open ${esc(fam)} on Google Fonts">${esc(fam || "Untitled")} ↗</a>`
      : `<span class="family-name" style="font-family:${famStyle}">${esc(fam || "Untitled")}</span>`;
    return `
    <div class="inspire-family" style="font-family:${famStyle}">
      <div class="family-meta">${famEl}<span class="family-role">${esc(f.role || "body")}</span></div>
      <p class="family-why">${esc(f.why || "")}</p>
    </div>`;
  }).join("")}</div>` : ""}` : "";

  // One cohesive material language (new) with legacy treatments fallback.
  const materials = direction.materials || direction.material_language || null;
  const legacyTreatments = Array.isArray(direction.treatments) ? direction.treatments : [];
  let materialsHtml = "";
  if (materials && (materials.name || materials.concept || (materials.facets || []).length)) {
    const facets = Array.isArray(materials.facets) ? materials.facets : [];
    materialsHtml = `<h4>materials · one language</h4>
      <div class="inspire-material">
        ${materials.name ? `<span class="material-name">${esc(materials.name)}</span>` : ""}
        ${materials.concept ? `<p class="material-concept">${esc(materials.concept)}</p>` : ""}
        ${facets.length ? `<ul class="inspire-treatments">${facets.map((x) => `<li><strong>${esc(x.name || "")}</strong><p>${esc(x.what || "")}</p><div class="inspire-facet-refs">${inspRefChips(x.refs || x.ref, candidates)}</div></li>`).join("")}</ul>` : ""}
      </div>`;
  } else if (legacyTreatments.length) {
    materialsHtml = `<h4>materials · treatments</h4><ul class="inspire-treatments">${legacyTreatments.map((x) => `<li><strong>${esc(x.name || "")}</strong><p>${esc(x.what || "")}</p><div class="inspire-facet-refs">${inspRefChips(x.refs || x.ref, candidates)}</div></li>`).join("")}</ul>`;
  }

  const threshold = result.threshold != null ? Number(result.threshold) : 0;
  const refsHtml = refs.length ? `<h4>drawn from your vault — ${refs.length} at similarity ≥ ${threshold.toFixed(2)}</h4><div class="inspire-refs">${refs.map((c, i) => similarCardHtml(c, i)).join("")}</div><p class="inspire-refs-note">all of these are your saved cards — click one to open it.</p>` : "";

  host.innerHTML = `
  <div class="inspire-output">
    <div class="inspire-head">
      <h3>${esc(direction.title || "direction")}</h3>
    </div>
    ${direction.summary ? `<p class="inspire-summary">${esc(direction.summary)}</p>` : ""}
    ${tagsHtml}
    ${palHtml}
    ${typoHtml}
    ${materialsHtml}
    ${refsHtml}
  </div>`;
  const tools = $("inspire-tools");
  const actions = $("inspire-tool-actions");
  const head = host.querySelector(".inspire-head");
  if (head && actions) head.appendChild(actions);
  if (tools) tools.classList.add("hidden");
  host.classList.remove("hidden");
  host.querySelectorAll(".swatch").forEach((sw) => sw.addEventListener("click", () => {
    const hex = sw.dataset.hex || "";
    if (!hex) return;
    copyText(hex).then(() => {
      sw.classList.add("copied");
      setTimeout(() => sw.classList.remove("copied"), 700);
    }).catch(() => {});
  }));
  host.querySelectorAll(".inspire-ref-chip").forEach((b) => b.addEventListener("click", () => {
    const id = b.dataset.refId;
    if (id) openDetail(id);
  }));
  const copyBtn = $("inspire-copy");
  if (copyBtn) {
    copyBtn.classList.remove("hidden");
    copyBtn.onclick = async () => {
      copyBtn.disabled = true;
      try {
        await copyText(buildInspireCopy(direction));
        copyBtn.classList.add("copied");
        copyBtn.title = "direction copied";
        copyBtn.setAttribute("aria-label", "direction copied");
        setTimeout(() => {
          copyBtn.classList.remove("copied");
          copyBtn.title = "copy direction";
          copyBtn.setAttribute("aria-label", "copy direction");
        }, 1400);
      } catch (err) {
        copyBtn.classList.add("copy-failed");
        copyBtn.title = err.message || "copy failed";
        copyBtn.setAttribute("aria-label", err.message || "copy failed");
        setTimeout(() => {
          copyBtn.classList.remove("copy-failed");
          copyBtn.title = "copy direction";
          copyBtn.setAttribute("aria-label", "copy direction");
        }, 1800);
      } finally {
        copyBtn.disabled = false;
      }
    };
  }
  bindSimilarCards(host);
  hydrateSimilarMedia(host, refs, null);
}

/* ---------- inspire preview: render the direction as images ---------- */
let inspPreviewCtx = null; // { inspireJobId, direction } of the shown result

function resetInspirePreview() {
  inspPreviewCtx = null;
  const wrap = $("inspire-preview");
  if (wrap) wrap.classList.add("hidden");
  const q = $("inspire-preview-q");
  if (q) q.value = "";
  const exportBtn = $("inspire-export");
  if (exportBtn) {
    exportBtn.classList.add("hidden");
    exportBtn.disabled = false;
    exportBtn.title = "download this page as a self-contained HTML file";
  }
  const status = $("inspire-preview-status");
  if (status) {
    status.className = "import-status";
    status.textContent = "";
  }
  const shots = $("inspire-preview-shots");
  if (shots) shots.innerHTML = "";
}

function armBriefPreview(b, ctx, jobId) {
  if (!jobId) return;
  const pal = Array.isArray(ctx.palette) ? ctx.palette : [];
  const parts = Array.isArray(ctx.parts) ? ctx.parts : [];
  const themes = Array.isArray(ctx.themes) ? ctx.themes : [];
  const shape = (b.build && b.build.shape) || "";
  const direction = {
    title: b.title || "",
    summary: [b.one_liner, shape].filter(Boolean).join(" — "),
    palette: pal,
    materials: {
      name: (themes[0] && themes[0].name) || "build",
      concept: shape,
      facets: parts.map((p) => ({ name: p.name || "", what: p.what || "" })),
    },
    tags: themes.map((t) => t.name).filter(Boolean),
  };
  renderInspirePreviewComposer({ direction }, jobId);
}

/* Renders must survive a reopen. The browser keeps the last artifact per brief
   job (the API predates per-job render reads), and if the service ever exposes
   `/api/inspire/{id}/renders` that answer wins. */
const RENDER_STORE_KEY = "te_brief_renders_v1";
function renderStoreAll() {
  try { return JSON.parse(localStorage.getItem(RENDER_STORE_KEY) || "{}") || {}; } catch (_) { return {}; }
}
function renderStoreGet(jobId) {
  if (!jobId) return [];
  const all = renderStoreAll();
  return Array.isArray(all[jobId]) ? all[jobId] : [];
}
function renderStoreSave(jobId, images) {
  if (!jobId || !Array.isArray(images) || !images.length) return;
  try {
    const all = renderStoreAll();
    all[jobId] = images.slice(0, 8);
    // 40 jobs is plenty and keeps the entry far under a localStorage quota
    const keys = Object.keys(all);
    if (keys.length > 40) keys.slice(0, keys.length - 40).forEach((k) => delete all[k]);
    localStorage.setItem(RENDER_STORE_KEY, JSON.stringify(all));
  } catch (_) {}
}

/* Renders section: one button, no prompt box. It renders two samples from the
   brief already on screen (that is the whole point of inspire) and the section
   expands once the pictures land. */
function bindBriefRenders(b, pal, themes, jobId, result, job) {
  const toggle = $("brief-renders-toggle");
  const body = $("brief-renders-body");
  const btn = $("brief-render-btn");
  const status = $("brief-render-status");
  const shots = $("brief-render-shots");
  if (!toggle || !body || !btn || !shots) return;
  const setOpen = (open) => {
    toggle.classList.toggle("open", open);
    toggle.setAttribute("aria-expanded", String(open));
    body.classList.toggle("hidden", !open);
  };
  toggle.addEventListener("click", () => {
    const open = body.classList.contains("hidden");
    setOpen(open);
    briefSetRow("renders", open);
  });

  /* Same three controls as the app: quality cycles, a count stepper, one verb. */
  const qBtn = $("brief-render-quality");
  const minus = $("brief-render-minus");
  const plus = $("brief-render-plus");
  const countEl = $("brief-render-count");
  // S / M / L, exactly like the app's single quality toggle
  const QUALITIES = ["small", "medium", "large"];
  const SHORT = { small: "S", medium: "M", large: "L" };
  let quality = "medium";
  let renderCount = 2;
  const paintCount = () => {
    if (countEl) countEl.textContent = String(renderCount);
    if (minus) minus.classList.toggle("is-off", renderCount <= 1);
    if (plus) plus.classList.toggle("is-off", renderCount >= 5);
  };
  if (qBtn) {
    qBtn.addEventListener("click", () => {
      quality = QUALITIES[(QUALITIES.indexOf(quality) + 1) % QUALITIES.length];
      qBtn.textContent = SHORT[quality];
      qBtn.title = "render quality: " + quality;
      qBtn.classList.toggle("is-on", quality !== "medium");
    });
  }
  if (minus) minus.addEventListener("click", () => { if (renderCount > 1) { renderCount -= 1; paintCount(); } });
  if (plus) plus.addEventListener("click", () => { if (renderCount < 5) { renderCount += 1; paintCount(); } });
  paintCount();

  /* Paint one render artifact (media names, same-origin /media thumbs). */
  const paintShots = (images) => {
    if (!images || !images.length) return false;
    const variants = ["quiet variant", "material variant", "bold variant"];
    shots.innerHTML = images.map((n, i) => previewShotHtml(n, variants[i] || ("variant " + (i + 1)))).join("");
    shots.querySelectorAll(".preview-shot").forEach((fig) => {
      const holder = fig.querySelector(".preview-shot-img");
      const name = fig.dataset.media || "";
      const im = document.createElement("img");
      im.alt = "sample render";
      im.src = mediaUrl(name);
      im.addEventListener("load", () => {
        if (!holder.isConnected) return;
        holder.replaceWith(im);
        requestAnimationFrame(() => im.classList.add("is-ready"));
      }, { once: true });
      im.addEventListener("error", () => {
        if (holder.isConnected) holder.innerHTML = "<span class='preview-shot-pending'>render unavailable</span>";
      }, { once: true });
    });
    shots.querySelectorAll(".shot-dl").forEach((d) => d.addEventListener("click", (e) => {
      e.preventDefault();
      const fig = e.target.closest(".preview-shot");
      if (fig) downloadShot(fig);
    }));
    setOpen(true);
    return true;
  };

  // Renders belong to the BRIEF, not to the browser: the server attaches every
  // finished render to the brief's own result (result.renders[], newest last,
  // six kept), so that copy is the truth and it follows the brief to any other
  // device. localStorage is only a paint-fast cache for the same link — it used
  // to be the only copy, which made renders look lost in a fresh browser.
  // Order of truth: the status payload's most recent finished preview run for
  // this job, then the history the server attaches to the brief's own result,
  // then the localStorage cache (a paint shortcut, never the source).
  const statusRenders = job && job.renders && Array.isArray(job.renders.images)
    ? job.renders.images.filter(Boolean) : [];
  const briefRenders = Array.isArray(result && result.renders) ? result.renders : [];
  const newest = briefRenders.length ? briefRenders[briefRenders.length - 1] : null;
  const historicRenders = newest && Array.isArray(newest.images) ? newest.images.filter(Boolean) : [];
  const serverRenders = statusRenders.length ? statusRenders : historicRenders;
  if (serverRenders.length) {
    paintShots(serverRenders);
    if (jobId) renderStoreSave(jobId, serverRenders);
  } else {
    const storedRenders = renderStoreGet(jobId);
    if (storedRenders.length) paintShots(storedRenders);
  }
  const parts = (b.build && Array.isArray(b.build.parts)) ? b.build.parts : [];
  const shape = (b.build && b.build.shape) || "";
  const direction = {
    title: b.title || "",
    summary: [b.one_liner, shape].filter(Boolean).join(" — "),
    palette: Array.isArray(pal) ? pal : [],
    materials: {
      name: (themes[0] && themes[0].name) || b.kind || "build",
      concept: shape,
      facets: parts.map((p) => ({ name: p.name || "", what: p.what || "" })),
    },
    tags: (themes || []).map((t) => t.name).filter(Boolean),
  };
  const subject = [b.title, b.one_liner].filter(Boolean).join(" — ") || "this build";
  btn.addEventListener("click", async () => {
    if (btn.disabled) return;
    btn.disabled = true;
    btn.classList.add("is-busy");
    if (status) { status.className = "import-status"; status.textContent = ""; }
    shots.innerHTML = "";
    setOpen(true);
    try {
      const started = await api("/api/inspire/preview", {
        method: "POST",
        body: { inspire_job_id: jobId || "", direction, subject, quality, count: renderCount },
      });
      while (true) {
        await new Promise((r) => setTimeout(r, 1600));
        let job;
        try {
          job = await api("/api/inspire/preview/" + encodeURIComponent(started.job_id));
        } catch (err) {
          if (err.message === "auth required") return;
          continue;
        }
        if (!job || job.state === "missing") {
          if (status) { status.className = "import-status error"; status.textContent = "render job vanished"; }
          return;
        }
        if (job.state === "error") {
          if (status) { status.className = "import-status error"; status.textContent = "render failed: " + (job.error || "unknown"); }
          return;
        }
        if (job.state === "done") {
          const imgs = (job.result && job.result.images) || [];
          renderStoreSave(jobId, imgs);
          paintShots(imgs);
          return;
        }
      }
    } catch (err) {
      if (err.message !== "auth required" && status) {
        status.className = "import-status error";
        status.textContent = "render failed: " + err.message;
      }
    } finally {
      btn.disabled = false;
      btn.classList.remove("is-busy");
    }
  });
}

/* Five real fonts from the local engine, baked into their own faces. */
async function loadBriefFontPicks() {
  const host = $("brief-font-picks");
  if (!host) return;
  const q = (host.dataset.q || "").trim();
  if (!q) { host.remove(); return; }
  try {
    const data = await api("/api/fonts/pick?n=5&q=" + encodeURIComponent(q));
    const fonts = (data && data.fonts) || [];
    if (!fonts.length) { host.remove(); return; }
    host.innerHTML = fonts.map((f) => {
      const name = String(f.name || "").trim();
      const link = f.source_url || "";
      const nameEl = link
        ? `<a class="family-name-link" href="${escHtmlAttr(link)}" target="_blank" rel="noopener">${esc(name)} ↗</a>`
        : `<span class="family-name">${esc(name)}</span>`;
      const meta = [f.category, f.license].filter(Boolean).map((x) => `<span class="family-role">${esc(x)}</span>`).join("");
      return `<div class="inspire-family" data-family="${escHtmlAttr(name)}" data-font-id="${escHtmlAttr(String(f.id || ""))}"><div class="family-meta">${nameEl}${meta}</div><p class="family-why">the quick brown fox jumps over the lazy dog</p></div>`;
    }).join("");
    bakeBriefFonts(host);
  } catch (_) {
    host.remove();
  }
}

function renderInspirePreviewComposer(result, inspireJobId) {
  inspPreviewCtx = {
    inspireJobId: inspireJobId || "",
    direction: result.direction || {},
  };
  const wrap = $("inspire-preview");
  if (wrap) wrap.classList.remove("hidden");
}

function previewShotHtml(name, variantLabel) {
  return `
  <figure class="preview-shot" data-media="${escHtmlAttr(name)}">
    <div class="preview-shot-img" data-ph><span class="preview-shot-pending">${esc(variantLabel)}</span></div>
    <button type="button" class="shot-dl" title="download this render" aria-label="download this render"><span class="ic"><svg viewBox="0 0 24 24"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="3" x2="12" y2="15"/></svg></span></button>
  </figure>`;
}

function downloadShot(fig) {
  const name = fig.dataset.media || "";
  if (!name) return;
  authedBlob(name).then((u) => {
    const a = document.createElement("a");
    a.href = u;
    a.download = name;
    // body-attached clicks bubble to the document outside-click handler,
    // which would close the whole inspire view. Stay inside #inspire and
    // stop the synthetic click from bubbling at all.
    a.addEventListener("click", (e) => e.stopPropagation());
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }).catch(() => {});
}

async function runInspirePreview() {
  const q = $("inspire-preview-q");
  const status = $("inspire-preview-status");
  const shots = $("inspire-preview-shots");
  const btn = $("inspire-preview-btn");
  const subject = (q && q.value || "").trim();
  if (!subject) {
    if (q) q.focus();
    return;
  }
  if (!inspPreviewCtx || !inspPreviewCtx.direction || !Object.keys(inspPreviewCtx.direction).length) {
    if (status) {
      status.className = "import-status error";
      status.textContent = "run inspire first — there is no direction to apply";
    }
    return;
  }
  if (status) {
    status.className = "import-status";
    status.textContent = "rendering 3 previews of your subject in this direction…";
  }
  if (shots) shots.innerHTML = "";
  // a fresh render should be visible even if the user collapsed the grid
  shots.classList.remove("collapsed");
  const toggleBtn = $("inspire-preview-toggle");
  if (toggleBtn) toggleBtn.setAttribute("aria-expanded", "true");
  if (btn) btn.disabled = true;
  const restoreBtn = () => { if (btn) btn.disabled = false; };
  try {
    const started = await api("/api/inspire/preview", {
      method: "POST",
      body: {
        inspire_job_id: inspPreviewCtx.inspireJobId,
        direction: inspPreviewCtx.direction,
        subject,
      },
    });
    const phase = { queued: "queued…", working: "rendering…" };
    while (true) {
      await new Promise((resolve) => setTimeout(resolve, 1600));
      let job;
      try {
        job = await api("/api/inspire/preview/" + encodeURIComponent(started.job_id));
      } catch (err) {
        if (err.message === "auth required") { restoreBtn(); return; }
        if (status) status.textContent = "polling failed: " + err.message;
        continue;
      }
      if (!job || job.state === "missing") {
        if (status) { status.className = "import-status error"; status.textContent = "preview job vanished"; }
        restoreBtn();
        return;
      }
      if (job.state === "error") {
        if (status) { status.className = "import-status error"; status.textContent = "preview failed: " + (job.error || "unknown"); }
        restoreBtn();
        return;
      }
      if (job.state === "done") {
        const imgs = (job.result && job.result.images) || [];
        if (status) { status.className = "import-status"; status.textContent = ""; }
        if (shots) {
          const variants = ["quiet variant", "material variant", "bold variant"];
          shots.innerHTML = imgs.map((n, i) => previewShotHtml(n, variants[i] || ("variant " + (i + 1)))).join("");
          for (const fig of shots.querySelectorAll(".preview-shot")) {
            const holder = fig.querySelector(".preview-shot-img");
            const name = fig.dataset.media || "";
            authedBlob(name).then((u) => {
              if (!holder.isConnected) return;
              const im = document.createElement("img");
              im.loading = "eager";
              im.alt = "design preview";
              im.addEventListener("load", () => {
                if (!holder.isConnected) return;
                holder.replaceWith(im);
                requestAnimationFrame(() => im.classList.add("is-ready"));
              }, { once: true });
              im.addEventListener("error", () => {
                if (holder.isConnected) holder.innerHTML = "<span class='preview-shot-pending'>render unavailable</span>";
              }, { once: true });
              im.src = u;
            }).catch(() => {
              if (holder.isConnected) holder.innerHTML = "<span class='preview-shot-pending'>render unavailable</span>";
            });
          }
          shots.querySelectorAll(".preview-shot .shot-dl").forEach((b) => {
            b.addEventListener("click", (e) => {
              e.preventDefault();
              const fig = e.target.closest(".preview-shot");
              if (fig) downloadShot(fig);
            });
          });
        }
        restoreBtn();
        return;
      }
      if (status) status.textContent = phase[job.state] || "rendering…";
    }
  } catch (err) {
    if (err.message !== "auth required" && status) {
      status.className = "import-status error";
      status.textContent = "preview failed: " + err.message;
    }
    restoreBtn();
  }
}

function initInspirePreview() {
  const btn = $("inspire-preview-btn");
  const q = $("inspire-preview-q");
  const exportBtn = $("inspire-export");
  const toggle = $("inspire-preview-toggle");
  if (btn) btn.addEventListener("click", (e) => { e.preventDefault(); runInspirePreview(); });
  if (q) q.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runInspirePreview(); }
  });
  if (exportBtn) exportBtn.addEventListener("click", downloadInspireExport);
  if (toggle) toggle.addEventListener("click", (e) => {
    e.preventDefault();
    const shots = $("inspire-preview-shots");
    if (!shots) return;
    const collapsed = shots.classList.toggle("collapsed");
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = collapsed ? "show the renders" : "hide the renders";
  });
}

async function downloadInspireExport() {
  const btn = $("inspire-export");
  if (!btn || btn.disabled) return;
  if (!inspPreviewCtx || !inspPreviewCtx.inspireJobId) return;
  btn.disabled = true;
  btn.title = "building export…";
  try {
    const res = await fetch(serverBase() + "/api/inspire/" + encodeURIComponent(inspPreviewCtx.inspireJobId) + "/export", { headers: authHeader() });
    if (res.status === 401) { showLogin(); return; }
    if (!res.ok) throw new Error("export " + res.status);
    const blob = await res.blob();
    const cd = res.headers.get("Content-Disposition") || "";
    const mf = cd.match(/filename="([^"]+)"/);
    const u = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = u;
    a.download = mf ? mf[1] : "inspire-export.html";
    // see downloadShot: a body-attached click must not bubble to the
    // document outside-click handler (it would close the inspire view).
    a.addEventListener("click", (e) => e.stopPropagation());
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 6000);
    btn.title = "export saved";
  } catch (err) {
    if (err && err.message) btn.title = err.message;
  } finally {
    btn.disabled = false;
  }
}

/* ---------- helpers ---------- */
function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function hexToRgb(hex) {
  const value = String(hex || "").replace(/^#/, "");
  if (!/^[0-9a-f]{6}$/i.test(value)) return null;
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

function rgbToHsvArr(rgb) {
  if (!rgb) return [0, 0, 0];
  const values = rgb.map((value) => value / 255);
  const max = Math.max(...values);
  const min = Math.min(...values);
  const delta = max - min;
  let hue = 0;
  if (delta) {
    if (max === values[0]) hue = 60 * (((values[1] - values[2]) / delta) % 6);
    else if (max === values[1]) hue = 60 * ((values[2] - values[0]) / delta + 2);
    else hue = 60 * ((values[0] - values[1]) / delta + 4);
  }
  if (hue < 0) hue += 360;
  const saturation = max ? delta / max : 0;
  return [Math.round(hue), Math.round(saturation * 100), Math.round(max * 100)];
}

function escAttr(s) {
  return String(s == null ? "" : s).replace(/[^a-z0-9_-]/gi, "-").replace(/^-+|-+$/g, "") || "link";
}

/* Real HTML attribute escaper. escAttr() is a slugify (used for ids/classes);
   never feed URLs through it — it turns "https://x.com/a" into "https---x-com-a". */
function escHtmlAttr(s) {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/* Open an external URL only when it actually is http(s). A schemeless or
   slugified value would resolve as a path on the vault origin. */
function openExternalUrl(url) {
  if (url && /^https?:\/\//i.test(url)) {
    window.open(url, "_blank", "noopener");
    return true;
  }
  return false;
}

/* ---------- boot ---------- */
(async function boot() {
  // The whole file has evaluated by now, so ICONS/HUE_COLORS exist.
  syncGridSizeButton();
  initHuePopup();
  initPalettePicker();
  initFab();
  initRailHover();
  initInspirePreview();

  /* ---------- sidebar hover-expand (desktop) ---------- */
  function initRailHover() {
    const rail = document.querySelector(".topbar");
    if (!rail) return;
    // Hover intent. A pointer crossing the strip on its way to the page used to
    // expand the rail and collapse it again in a couple of hundred ms: the
    // content snaps 176px sideways while the rail slides, which reads as the
    // sidebar exploding out and snapping back. Expanding only after the pointer
    // RESTS on the strip (and collapsing only after it has left for a moment)
    // makes a fast sweep a no-op.
    const RAIL_OPEN_MS = 160;
    const RAIL_CLOSE_MS = 220;
    let railTimer = 0;
    let railHovered = false;   // tracked, not guessed with :hover — the timers
                               // fire after the event that scheduled them
    rail.addEventListener("mouseenter", () => {
      railHovered = true;
      clearTimeout(railTimer);
      railTimer = setTimeout(() => {
        if (!railHovered) return;
        document.body.classList.add("rail-hover");
        syncTopbarVar();
      }, RAIL_OPEN_MS);
    });
    rail.addEventListener("mouseleave", () => {
      railHovered = false;
      clearTimeout(railTimer);
      railTimer = setTimeout(() => {
        if (railHovered) return;
        document.body.classList.remove("rail-hover");
        syncTopbarVar();
      }, RAIL_CLOSE_MS);
    });
    // The rail width transition is 220ms. When the rail expands/collapses the
    // visible field width changes; re-flow the active masonry after the
    // transition finishes so cards never keep a stale column layout.
    let railReflowTimer = 0;
    function scheduleRailReflow() {
      if (railReflowTimer) return;
      railReflowTimer = setTimeout(() => {
        railReflowTimer = 0;
        if (typeof $ != "function") return;
        if (isFollowupsOpen() && typeof fuMasonry === "function") fuMasonry();
        else if (typeof masonry === "function") masonry();
      }, 240);
    }
    rail.addEventListener("mouseenter", scheduleRailReflow);
    rail.addEventListener("mouseleave", scheduleRailReflow);
  }

  /* ---------- FAB command overlay (experiment) ---------- */
  function initFab() {
    const fab = $("fab");
    const overlay = $("cmd-overlay");
    const close = $("cmd-close");
    const slot = $("cmd-panel-slot");
    if (!fab || !overlay) return;

    // Hidden parking container. Elements moved out of the slot land here,
    // NOT detached from the document — getElementById must keep finding
    // them, or unrelated handlers (cleanup/openCleanupView etc.) throw.
    const park = document.createElement("div");
    park.id = "cmd-park";
    park.style.display = "none";
    document.body.appendChild(park);

    /* The sheet is one surface with a per-tab verb: vault search on posts, a
       scoped search inside follow-ups / trash / cleanup, and the ask-a-brief
       field on inspire. Same chips below it in every case. */
    let askMode = "brief";
    function cmdCtx() {
      const main = $("main");
      if (main && main.classList.contains("inspire-open")) return "inspire";
      if (isFollowupsOpen()) return "followups";
      if (isTrashOpen()) return "trash";
      if (!$("cleanup").classList.contains("hidden")) return "cleanup";
      if (typeof isGroupsOpen === "function" && isGroupsOpen()) return "groups";
      return "posts";
    }
    const SEARCH_PLACEHOLDER = {
      posts: "search the vault…",
      followups: "search follow-ups…",
      trash: "search trash…",
      cleanup: "search these groups…",
      groups: "search the vault…",
    };
    function syncCmdContext() {
      const ctx = cmdCtx();
      const ask = ctx === "inspire";
      const askForm = $("cmd-ask-form");
      const askModes = $("cmd-ask-modes");
      const searchForm = $("cmd-search-form");
      if (askForm) askForm.classList.toggle("hidden", !ask);
      if (askModes) askModes.classList.toggle("hidden", !ask);
      if (searchForm) searchForm.classList.toggle("hidden", ask);
      const q = $("cmd-search-q");
      if (q) q.placeholder = SEARCH_PLACEHOLDER[ctx] || SEARCH_PLACEHOLDER.posts;
      if (overlay) overlay.dataset.ctx = ctx;
      return ctx;
    }
    function openOverlay() {
      overlay.classList.remove("hidden");
      setDrill(false);
      const ctx = syncCmdContext();
      const input = ctx === "inspire" ? $("cmd-ask-q") : $("cmd-search-q");
      if (input) setTimeout(() => input.focus(), 50);
    }
    const askModeRow = $("cmd-ask-modes");
    if (askModeRow) {
      askModeRow.addEventListener("click", (e) => {
        const b = e.target.closest(".cmd-mode");
        if (!b) return;
        e.stopPropagation();
        askMode = b.dataset.mode === "sparks" ? "sparks" : "brief";
        askModeRow.querySelectorAll(".cmd-mode").forEach((x) => x.classList.toggle("is-on", x === b));
      });
    }
    const askFormEl = $("cmd-ask-form");
    if (askFormEl) {
      askFormEl.addEventListener("submit", (e) => {
        e.preventDefault();
        const about = ($("cmd-ask-q") ? $("cmd-ask-q").value : "").trim();
        closeOverlay(true);
        if (typeof runInspire === "function") runInspire(about, "", [], askMode);
      });
    }
    /* pop=true when the sheet is dismissed on the view it opened on (veil, Esc,
       X, submit): the entry it pushed is popped so back stays clean. pop=false
       when the close is part of a VIEW SWITCH — popping there rewinds the URL
       after the new view pushed its own entry, which left the URL describing a
       different view than the one on screen. In that case the entry is settled
       into a plain view state instead. */
    function closeOverlay(pop) {
      overlay.classList.add("hidden");
      clearSlot();
      setDrill(false);
      if (pop) releaseBackEntry("cmd");
      else settleBackEntry("cmd");
    }
    function clearSlot() {
      while (slot && slot.firstChild) park.appendChild(slot.firstChild);
    }
    function parkEl(el) {
      if (el && el.parentElement) park.appendChild(el);
    }
    /* Drill-in: filters or sort replaces the whole sheet (search field and both
       chip rows step aside) and one back control returns to the list. On a phone
       the old inline panel opened in a cramped strip under the chips, which read
       as "a weird region" rather than a screen. */
    function setDrill(on) {
      const bar = overlay.querySelector(".cmd-bar");
      if (bar) bar.classList.toggle("cmd-drill", !!on);
      const back = $("cmd-back");
      if (back) back.classList.toggle("hidden", !on);
    }
    const backBtn = $("cmd-back");
    if (backBtn) backBtn.addEventListener("click", (e) => { e.stopPropagation(); clearSlot(); setDrill(false); });

    fab.addEventListener("click", openOverlay);
    // Quick-action fan: hover the FAB, click a mini button → open overlay
    // and trigger the matching command chip.
    document.querySelectorAll(".fab-mini").forEach((mini) => {
      mini.addEventListener("click", (e) => {
        e.stopPropagation(); // keep the global outside-click handler from
        // instantly closing the view this fan button just opened
        const target = $(mini.dataset.cmd);
        if (!target) return;
        openOverlay();
        target.click();
      });
    });
    close.addEventListener("click", () => closeOverlay(true));
    overlay.addEventListener("click", (e) => {
      if (e.target === overlay) closeOverlay(true);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && !overlay.classList.contains("hidden")) {
        closeOverlay(true);
      }
    });

    // Search: submit, close overlay, results show in background
    $("cmd-search-form").addEventListener("submit", (e) => {
      e.preventDefault();
      const q = $("cmd-search-q").value.trim();
      // Hand the term to the real toolbar field and let doSearch() route it:
      // follow-ups filter their own list, trash and cleanup filter theirs, and
      // posts run the vault search. Writing state.query directly here is what
      // dumped a follow-ups search into the posts tab.
      $("search-q").value = q;
      syncClearState($("search-q"));
      closeOverlay(true);
      doSearch();
    });

    // Inspire: close overlay, open the tab (asking is a separate act)
    $("cmd-inspire").addEventListener("click", () => {
      closeOverlay();
      inspireTab();
    });

    // Filters: toggle inline in the panel slot (don't close overlay)
    $("cmd-filters").addEventListener("click", (e) => {
      e.stopPropagation();
      // On the inspire tab "filters" means brief kinds, which live in their own
      // panel; the vault filter is meaningless for a gallery of briefs.
      if (cmdCtx() === "inspire") {
        const fbtn = $("brief-kind-filter");
        const panel = $("brief-filter-panel");
        if (fbtn && panel) {
          fbtn.click();                  // populates the kind chips
          clearSlot();
          slot.appendChild(panel);
          panel.classList.remove("hidden");
          setDrill(true);
        }
        return;
      }
      const filters = $("filters");
      const inSlot = slot && slot.contains(filters);
      if (inSlot) {
        filters.classList.add("collapsed");
        parkEl(filters);
        setDrill(false);
      } else {
        filters.classList.remove("collapsed");
        clearSlot();
        slot.appendChild(filters);
        setDrill(true);
      }
    });

    // Sort: toggle inline in the panel slot
    $("cmd-sort").addEventListener("click", (e) => {
      e.stopPropagation();
      if (cmdCtx() === "inspire") {
        const sbtn = $("brief-sort");
        const panel = $("brief-sort-panel");
        if (sbtn && panel) {
          sbtn.click();                  // populates the sort options
          clearSlot();
          slot.appendChild(panel);
          panel.classList.remove("hidden");
          setDrill(true);
        }
        return;
      }
      const menu = $("sort-menu");
      const inSlot = slot && slot.contains(menu);
      if (inSlot) {
        menu.classList.add("hidden");
        parkEl(menu);
        setDrill(false);
      } else {
        clearSlot();
        slot.appendChild(menu);
        menu.classList.remove("hidden");
        syncSortUI();
        setDrill(true);
      }
    });

    // Grid size: cycle in place, don't close overlay
    $("cmd-gridsize").addEventListener("click", (e) => {
      e.stopPropagation();
      // The brief gallery owns its own column count; the wall and list hosts
      // re-lay below through their masonry.
      if (cmdCtx() === "inspire") {
        const p0 = gridSizePreset(settings.gridSize);
        const nx = GRID_ORDER[(GRID_ORDER.indexOf(p0) + 1) % GRID_ORDER.length];
        settings.gridSize = GRID_SIZE_PRESETS[nx] || GRID_SIZE.default;
        saveSettings();
        syncGridSizeButton();
        if (typeof renderInspireGallery === "function") renderInspireGallery(galleryJobs);
        return;
      }
      const preset = gridSizePreset(settings.gridSize);
      const next = GRID_ORDER[(GRID_ORDER.indexOf(preset) + 1) % GRID_ORDER.length];
      settings.gridSize = GRID_SIZE_PRESETS[next] || GRID_SIZE.default;
      saveSettings();
      syncGridSizeButton();
      // update the chip icon inline
      const chip = $("cmd-gridsize");
      if (chip) {
        const icWrap = chip.querySelector(".ic");
        if (icWrap) icWrap.innerHTML = ICONS["grid-" + next] || ICONS["grid-regular"];
      }
      // Re-lay whichever host is on screen. Density used to call masonry() only,
      // so on follow-ups / trash / cleanup the tap changed the setting and the
      // layout never moved.
      if (isTrashOpen()) trashMasonry();
      else if (!$("cleanup").classList.contains("hidden")) cleanupMasonry();
      else if (isFollowupsOpen()) fuMasonry();
      else masonry();
    });

    // A brief kind / sort pick hides its own panel, which would leave the sheet
    // empty: dismiss it instead and let the re-rendered gallery show through.
    if (slot) slot.addEventListener("click", (e) => {
      if (cmdCtx() !== "inspire") return;
      if (e.target.closest(".chip, .sort-option")) closeOverlay();
    });

    // Posts: close overlay, back to the vault grid (mobile has no sidebar —
    // this is the "home" escape hatch from inside a full-page view)
    $("cmd-posts").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      closeDetail();
      if (isFollowupsOpen()) closeFollowupsView();
      if (isTrashOpen()) closeTrashView();
      if (isGroupsOpen()) closeGroupsView();
      if (!$("cleanup").classList.contains("hidden")) closeCleanupView();
      if (!$("settings").classList.contains("hidden")) { $("settings").classList.add("hidden"); pushView("posts"); }
      if ($("inspire") && !$("inspire").classList.contains("hidden")) { closeInspireView(); pushView("posts"); }
      $("filters").classList.add("collapsed");
    });

    // Follow-ups: close overlay, open follow-ups view
    $("cmd-followups").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      if (!isFollowupsOpen()) openFollowupsView();
    });

    // Trash: close overlay, open trash view
    $("cmd-trash").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      if (!isTrashOpen()) openTrashView();
    });

    // Cleanup: close overlay, open cleanup view
    $("cmd-cleanup").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      const view = $("cleanup");
      if (view.classList.contains("hidden")) openCleanupView();
    });

    // Groups: close overlay, open groups view
    if ($("cmd-groups")) $("cmd-groups").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      const view = $("groups");
      if (view && view.classList.contains("hidden")) openGroupsView();
    });

    // Settings: close overlay, open settings (never hide the FAB — the page
    // is left via the sidebar like the other full pages)
    $("cmd-settings").addEventListener("click", (e) => {
      e.stopPropagation();
      closeOverlay();
      $("settings").classList.remove("hidden");
      syncSettingsUI();
      pushView("settings");
    });
  }

  const saved = new URLSearchParams(location.search).get("saved");
  const stored = localStorage.getItem(AUTH_KEY);
  if (stored) {
    try {
      state.creds = JSON.parse(stored);
      const meta = await api("/api/meta");
      const settingsUser = $("settings-username");
      if (settingsUser) settingsUser.textContent = state.creds.user;
      showMain();
      hydrateMeta(meta);
      await loadServerSettings();
      syncSortUI();
      // The browser can restore old form text after a reload. The landing
      // feed starts without a query, so keep the field consistent with it.
      $("search-q").value = state.query;
      syncClearState($("search-q"));
      await refresh({ replace: true });
      if (!saved) restoreView();
      if (saved) openDetail(saved);
      clearBootPending();
      return;
    } catch (e) {
      localStorage.removeItem(AUTH_KEY);
      state.creds = null;
    }
  }
  showLogin();
})();

/* ---------- TEMPORARY client debug beacon (remove after grid-size fix) ---------- */
function dbgMark(ev, extra) {
  try {
    const K = "tv-debug-log";
    const a = JSON.parse(localStorage.getItem(K) || "[]");
    a.push(Object.assign({ t: Date.now(), e: ev }, extra || {}));
    localStorage.setItem(K, JSON.stringify(a.slice(-50)));
  } catch (_) {}
}
dbgMark("script-end", { href: location.href });
window.addEventListener("error", (e) => {
  dbgMark("jserr", { msg: String(e.message).slice(0, 200), src: String(e.filename).slice(-40), line: e.lineno, stack: String(e.error && e.error.stack || "").slice(0, 300) });
});
window.addEventListener("unhandledrejection", (e) => {
  dbgMark("jsrej", { msg: String(e.reason && e.reason.message || e.reason).slice(0, 200), stack: String(e.reason && e.reason.stack || "").slice(0, 300) });
});
document.addEventListener("click", (e) => {
  const btn = $("btn-gridsize");
  if (!btn) { dbgMark("click-nobtn"); return; }
  const path = e.composedPath ? e.composedPath() : [];
  if (!path.includes(btn) && !(e.target && e.target.closest && e.target.closest("#btn-gridsize"))) return;
  const hit = document.elementFromPoint(e.clientX, e.clientY);
  const chain = [];
  let n = hit;
  for (let i = 0; i < 4 && n; i++) { chain.push(n.id || n.tagName + "." + String(n.className).slice(0, 40)); n = n.parentElement; }
  dbgMark("btn-click-capture", { trusted: e.isTrusted, x: Math.round(e.clientX), y: Math.round(e.clientY), hit: chain.join(" < "), gridSize: settings.gridSize, title: btn.title, rect: JSON.stringify(btn.getBoundingClientRect()) });
  setTimeout(() => {
    const card = document.querySelector("#grid .card[data-id]");
    dbgMark("after-click", { gridSize: settings.gridSize, title: btn.title, cardW: card ? Math.round(card.getBoundingClientRect().width) : -1, cards: document.querySelectorAll("#grid .card[data-id]").length });
  }, 120);
}, true);
/* ---------- mobile chrome: bottom nav, back button, long-press ---------- */
/* Everything here is phone-only. The nav replays the existing command chips so
   a view has exactly one code path, whether it was opened from the drawer or
   from the bar. */
(function mobileChrome() {
  const nav = $("mobnav");
  const cmd = $("cmd-overlay");

  function navTarget() {
    if ($("settings") && !$("settings").classList.contains("hidden")) return "cmd-settings";
    if ($("cleanup") && !$("cleanup").classList.contains("hidden")) return "cmd-cleanup";
    if ($("followups") && !$("followups").classList.contains("hidden")) return "cmd-followups";
    if ($("trash") && !$("trash").classList.contains("hidden")) return "cmd-trash";
    if ($("main") && $("main").classList.contains("inspire-open")) return "cmd-inspire";
    return "cmd-posts";
  }

  function syncNav() {
    if (!nav) return;
    const active = navTarget();
    nav.querySelectorAll("button[data-cmd]").forEach((b) => {
      const on = b.dataset.cmd === active;
      b.classList.toggle("is-active", on);
      if (on) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
  }

  if (nav) {
    nav.addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-cmd]");
      if (!btn) return;
      const chip = $(btn.dataset.cmd);
      if (chip) chip.click();
      syncNav();
      // the view switches on the next frames (fetch + render)
      setTimeout(syncNav, 150);
      setTimeout(syncNav, 600);
    });
    // a view can also be closed from inside (back button, chip, esc)
    const obs = new MutationObserver(syncNav);
    ["main", "settings", "followups", "cleanup", "trash", "inspire"].forEach((id) => {
      const el = $(id);
      if (el) obs.observe(el, { attributes: true, attributeFilter: ["class"] });
    });
    syncNav();
  }

  /* back: post → drawer → leave */
  window.addEventListener("popstate", () => {
    if (isSelfPop()) { backIntent = 0; return; }
    const detail = $("detail");
    if (detail && !detail.classList.contains("hidden")) { closeDetail(); return; }
    if (cmd && !cmd.classList.contains("hidden")) {
      const close = $("cmd-close");
      if (close) close.click();
      return;
    }
  });

  document.addEventListener("click", (e) => {
    const fab = e.target.closest && e.target.closest("#fab");
    if (fab) {
      if (cmd && !cmd.classList.contains("hidden") && !(history.state && history.state.teBack === "cmd")) {
        pushBackEntry("cmd");
      }
      return;
    }
    if (e.target.closest && e.target.closest("#cmd-close, .cmd-chip")) releaseBackEntry("cmd");
  });
})();

/* Long-press a card to reveal its action row and start a selection. On touch
   there is no :hover, so the row was unreachable from the grid, and there is
   no ctrl/shift, so the seed tray had no way in. 420ms, cancelled by a drag,
   and the tap that ends the press does not open the post. */
(function cardLongPress() {
  let timer = 0, cardEl = null, x0 = 0, y0 = 0, swallowClick = false;
  const clear = () => { if (timer) { clearTimeout(timer); timer = 0; } };

  document.addEventListener("pointerdown", (e) => {
    if (e.pointerType && e.pointerType !== "touch") return;
    // a press that starts on a card button belongs to that button (the bolt's
    // hold opens the steer sheet), never to selection
    if (e.target.closest && e.target.closest(".card-hover-btn")) return;
    const card = e.target.closest && e.target.closest("#grid .card, #followups .card");
    if (!card || card.classList.contains("card-note")) return;
    clear();
    document.querySelectorAll(".card.touch-actions").forEach((c) => {
      if (c !== card) c.classList.remove("touch-actions");
    });
    cardEl = card;
    x0 = e.clientX; y0 = e.clientY;
    timer = setTimeout(() => {
      timer = 0;
      card.classList.add("touch-actions");
      // hold = seed it: the tray appears with this card in it
      if (card.dataset.id && card.closest("#grid") && !bulkSelected.has(card.dataset.id)) {
        toggleBulkSelect(card.dataset.id);
        bulkRangeAnchor = card;
      }
      swallowClick = true;
      if (navigator.vibrate) navigator.vibrate(8);
    }, 420);
  }, true);

  document.addEventListener("pointermove", (e) => {
    if (!timer) return;
    if (Math.abs(e.clientX - x0) > 10 || Math.abs(e.clientY - y0) > 10) clear();
  }, true);

  document.addEventListener("pointerup", clear, true);
  document.addEventListener("pointercancel", clear, true);

  document.addEventListener("click", (e) => {
    if (swallowClick && cardEl && cardEl.contains(e.target)) {
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    swallowClick = false;
    if (!e.target.closest || !e.target.closest(".card.touch-actions")) {
      document.querySelectorAll(".card.touch-actions").forEach((c) => c.classList.remove("touch-actions"));
    }
  }, true);
})();
