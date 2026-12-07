// Taste Engine options page — server, pull sources, auto-sync and the pull
// trigger. Scope is deliberately save-only: no search, no seeding, no delete.
"use strict";

const $ = (id) => document.getElementById(id);

// A private build carries real values in defaults.js (rewritten at signing
// time); the public repo ships `null` there. Nothing personal lives in this
// file, so it is safe to publish.
const LOCAL = (typeof self !== "undefined" && self.TE_DEFAULTS) || {};
const DEFAULTS = ["http://127.0.0.1:8770"];

const SRC_MAP = [
  { platform: "twitter", check: "src-x", url: "src-x-url", def: "https://x.com/i/history" },
  { platform: "reddit", check: "src-reddit", url: "src-reddit-url", def: "" },
  { platform: "instagram", check: "src-ig", url: "src-ig-url", def: "" },
  { platform: "pinterest", check: "src-pin", url: "src-pin-url", def: "" },
];

function setStatus(elId, text, cls) {
  const el = $(elId);
  if (!el) return;
  el.textContent = text;
  el.className = "status" + (cls ? " " + cls : "");
}

function normServer(s) {
  return (s || "").trim().replace(/\/+$/, "");
}

function defaultSources() {
  const local = LOCAL.sources || {};
  const out = {};
  for (const s of SRC_MAP) {
    const o = local[s.platform] || {};
    out[s.platform] = {
      enabled: o.enabled !== undefined ? !!o.enabled : s.platform === "twitter",
      url: o.url !== undefined ? o.url : s.def,
    };
  }
  return out;
}

function readSourcesFields() {
  const out = {};
  for (const s of SRC_MAP) {
    out[s.platform] = { enabled: $(s.check).checked, url: $(s.url).value.trim() };
  }
  return out;
}

function applySourcesFields(sources) {
  const src = sources || defaultSources();
  for (const s of SRC_MAP) {
    const v = src[s.platform] || {};
    $(s.check).checked = !!v.enabled;
    $(s.url).value = v.url !== undefined && v.url !== null ? v.url : s.def;
  }
}

// ---------------------------------------------------------------------------
// Collapsible blocks. Every card is a header button plus a body; the open/closed
// state lives in storage.local (optionsOpen) so it survives a reopen.
// ---------------------------------------------------------------------------

const BLOCK_DEFAULT_OPEN = { server: true, shortcuts: true, sources: true, autosync: false };
let blockState = {};

function paintBlock(card, open) {
  card.dataset.open = open ? "true" : "false";
  const head = card.querySelector(".card-head");
  if (head) head.setAttribute("aria-expanded", open ? "true" : "false");
}

async function initBlocks() {
  let saved = {};
  try {
    saved = (await chrome.storage.local.get({ optionsOpen: {} })).optionsOpen || {};
  } catch (e) {}
  blockState = Object.assign({}, BLOCK_DEFAULT_OPEN, saved);
  for (const card of document.querySelectorAll(".card[data-block]")) {
    const key = card.dataset.block;
    paintBlock(card, blockState[key] !== false);
    const head = card.querySelector(".card-head");
    if (!head) continue;
    head.addEventListener("click", async () => {
      const open = card.dataset.open !== "true";
      paintBlock(card, open);
      blockState[key] = open;
      try {
        await chrome.storage.local.set({ optionsOpen: blockState });
      } catch (e) {}
    });
  }
}

// ---------------------------------------------------------------------------
// Load: every field is pre-filled. Values already in storage win; anything
// empty falls back to the build's defaults, which are written back so a pull
// works even if the user never presses save.
// ---------------------------------------------------------------------------

(async function init() {
  // Shortcuts need a physical keyboard. Hide the card on Android, where the
  // options page is reachable but the hotkeys never fire.
  if (/Android/i.test(navigator.userAgent)) {
    const hk = document.getElementById("card-shortcuts");
    if (hk) hk.remove();
  }
  initBlocks().catch(() => {});

  const cfg = await chrome.storage.local.get({
    server: "",
    user: "",
    pass: "",
    tags: [],
    sources: null,
    stopRatio: 0,
  });

  const seed = {};
  const server = normServer(cfg.server) || normServer(LOCAL.server) || DEFAULTS[0];
  const user = (cfg.user || "").trim() || (LOCAL.user || "");
  const pass = cfg.pass || LOCAL.pass || "";
  $("server").value = server;
  $("user").value = user;
  $("pass").value = pass;
  if (!cfg.server && normServer(LOCAL.server)) seed.server = normServer(LOCAL.server);
  if (!cfg.user && LOCAL.user) seed.user = LOCAL.user;
  if (!cfg.pass && LOCAL.pass) seed.pass = LOCAL.pass;

  const sources = cfg.sources || defaultSources();
  applySourcesFields(sources);
  if (!cfg.sources) {
    const real = Object.values(sources).some((s) => s.url);
    if (real) seed.sources = sources;
  }

  const ratioSel = $("stop-ratio");
  const wanted = Number(cfg.stopRatio) || Number(LOCAL.stopRatio) || 0.20;
  // Compare numerically: option values are "0.20"/"0.30", and a defaults file
  // may carry 0.3, which never string-matches.
  const ratioOpt = [...ratioSel.options].find((o) => Math.abs(Number(o.value) - wanted) < 1e-6);
  ratioSel.value = ratioOpt ? ratioOpt.value : "0.20";
  if (!cfg.stopRatio && Number(LOCAL.stopRatio)) seed.stopRatio = Number(LOCAL.stopRatio);

  if (Object.keys(seed).length) {
    try {
      await chrome.storage.local.set(seed);
    } catch (e) {}
  }

  ratioSel.addEventListener("change", () => {
    chrome.storage.local.set({ stopRatio: Number(ratioSel.value) }).catch(() => {});
  });
  restoreImp();
})();

async function saveAll() {
  const prior = await chrome.storage.local.get({ tags: [] });
  await chrome.storage.local.set({
    server: normServer($("server").value),
    user: $("user").value.trim(),
    pass: $("pass").value,
    tags: prior.tags || [],
    sources: readSourcesFields(),
    stopRatio: Number($("stop-ratio").value),
  });
}

// ---------------------------------------------------------------------------
// Editable hotkeys. Stored as combo strings ("alt+shift+s", "" = off) in
// chrome.storage.local (hotkeyImage / hotkeyLink). The content script in
// every tab listens for these — MV3 has no API to rebind chrome.commands.
// ---------------------------------------------------------------------------

const HK_FIELDS = [
  { key: "hotkeyImage", input: "hk-image", clear: "hk-image-clear" },
  { key: "hotkeyLink", input: "hk-link", clear: "hk-link-clear" },
];

function hkLabel(s) {
  return String(s || "").trim().toLowerCase().split("+").filter(Boolean)
    .map((p) => (p === "ctrl" || p === "meta") ? p.toUpperCase() : p.charAt(0).toUpperCase() + p.slice(1))
    .join(" + ");
}

function hkComboString(e) {
  const parts = [];
  if (e.altKey) parts.push("alt");
  if (e.ctrlKey) parts.push("ctrl");
  if (e.metaKey) parts.push("meta");
  if (e.shiftKey) parts.push("shift");
  let k = String(e.key || "").toLowerCase();
  if (!/^[a-z0-9]$/.test(k) && /^key([a-z0-9])$/i.test(e.code || "")) k = e.code.slice(3).toLowerCase();
  if (k === "esc") k = "escape";
  if (k === "space") k = "space";
  if (/^(control|ctrl|alt|option|meta|cmd|command|shift|hyper|super|fn|numlock|capslock|scrolllock)$/.test(k)) return null;
  if (k && !parts.includes(k)) parts.push(k);
  return parts.length ? parts.join("+") : null;
}

function hkRender() {
  for (const f of HK_FIELDS) {
    if (!$(f.input)) continue;
    // value re-read from the input's dataset mirror, set at load + after save
    const s = $(f.input).dataset.combo || "";
    $(f.input).value = s ? hkLabel(s) : "off";
  }
}

let hkRecording = null; // field config currently recording

function hkStopRecording(save) {
  if (!hkRecording) return;
  $(hkRecording.input).classList.remove("recording");
  hkRecording = null;
  if (!save) hkRender();
}

async function hkSave(field, combo) {
  const others = HK_FIELDS.filter((f) => f !== field);
  if (combo && others.some((f) => ($(f.input).dataset.combo || "") === combo)) {
    setStatus("hk-status", "that combo is already used by the other shortcut", "bad");
    return;
  }
  $(field.input).dataset.combo = combo || "";
  hkRender();
  try {
    await chrome.storage.local.set({ [field.key]: combo || "" });
    try {
      await chrome.runtime.sendMessage({ type: "tv-hotkeys-changed" });
    } catch (e) {}
    setStatus("hk-status", combo ? `saved — ${hkLabel(combo)}` : "saved — shortcut off", "ok");
  } catch (e) {
    setStatus("hk-status", "could not save the shortcut", "bad");
  }
}

for (const f of HK_FIELDS) {
  if (!$(f.input)) continue;
  $(f.clear).addEventListener("click", async () => {
    hkStopRecording(false);
    await hkSave(f, "");
  });
  $(f.input).addEventListener("focus", () => {
    hkStopRecording(false);
    hkRecording = f;
    $(f.input).classList.add("recording");
    $(f.input).value = "press keys\u2026";
    setStatus("hk-status", "", "");
  });
  $(f.input).addEventListener("blur", () => hkStopRecording(false));
}

document.addEventListener("keydown", (e) => {
  if (!hkRecording) return;
  e.preventDefault();
  e.stopPropagation();
  if (e.key === "Escape") { hkStopRecording(false); return; }
  if (e.key === "Backspace") {
    const f = hkRecording;
    hkStopRecording(false);
    hkSave(f, "");
    return;
  }
  const combo = hkComboString(e);
  if (!combo) return; // bare modifier — wait for the full combo
  if (!e.altKey && !e.ctrlKey && !e.metaKey) {
    setStatus("hk-status", "combo must include alt, ctrl, or cmd", "bad");
    return;
  }
  const field = hkRecording;
  hkStopRecording(false);
  hkSave(field, combo);
}, { capture: true });

(async function initHotkeys() {
  const cfg = await chrome.storage.local.get({ hotkeyImage: "alt+shift+s", hotkeyLink: "alt+shift+l" });
  for (const f of HK_FIELDS) {
    if (!$(f.input)) continue;
    $(f.input).dataset.combo = cfg[f.key] || "";
  }
  hkRender();
})();

// ---------------------------------------------------------------------------
// One primary action: save. It persists the form and proves the server answers,
// so there is no separate "test connection" button.
// ---------------------------------------------------------------------------

async function testConnection() {
  const server = normServer($("server").value);
  const user = $("user").value.trim();
  const pass = $("pass").value;
  if (!server) return { ok: false, msg: "enter a server URL" };
  try {
    const granted = await chrome.permissions.request({ origins: [new URL(server).origin + "/*"] });
    if (granted === false) return { ok: false, msg: "host permission denied" };
  } catch (e) {}
  try {
    const res = await fetch(server + "/api/meta", {
      headers: user ? { Authorization: "Basic " + btoa(user + ":" + pass) } : {},
      cache: "no-store",
    });
    if (res.status === 401) return { ok: false, msg: "wrong credentials" };
    if (!res.ok) return { ok: false, msg: "HTTP " + res.status };
    const meta = await res.json();
    // Credentials are valid — keep them so pulls use the same login.
    await chrome.storage.local.set({ server, user, pass });
    return { ok: true, msg: `connected — ${meta.total} items in vault` };
  } catch (e) {
    return { ok: false, msg: "cannot reach server" };
  }
}

$("save-all").addEventListener("click", async () => {
  await saveAll();
  const src = readSourcesFields();
  const n = Object.values(src).filter((s) => s.enabled && s.url).length;
  const base = n ? `saved — ${n} source${n === 1 ? "" : "s"} enabled` : "saved — no sources enabled";
  setStatus("sources-status", base + " · checking server…", "");
  const t = await testConnection();
  setStatus("sources-status", base + " · " + t.msg, t.ok ? "ok" : "bad");
});

// ---------------------------------------------------------------------------
// Pull trigger + live status
// ---------------------------------------------------------------------------

let impPoll = null;

function impSummary(st) {
  if (!st) return "";
  let out = `${st.pulled} pulled · ${st.created} new · ${st.dupes} already saved`;
  if (st.surface) {
    const s = st.surface;
    out += ` [act ${s.activity} · pins ${s.userpins} · page ${s.dom} · boards ${s.boards}]`;
  }
  if (st.failed) out += ` · ${st.failed} failed`;
  if (st.errors && st.errors.length) out += ` — ${st.errors[0]}`;
  return out;
}

function impSet(msg, cls) {
  setStatus("imp-status", msg, cls);
}

function stopPolling() {
  if (impPoll) clearInterval(impPoll);
  impPoll = null;
}

async function pollImp() {
  let st = null;
  try {
    st = await chrome.runtime.sendMessage({ type: "tv-import-status" });
  } catch (e) {
    stopPolling();
    impSet("cannot reach background", "bad");
    $("pull").hidden = false;
    $("stop").hidden = true;
    return;
  }
  if (!st) return;
  if (st.running) {
    $("pull").hidden = true;
    $("stop").hidden = false;
    impSet("pulling… " + impSummary(st), "");
    return;
  }
  stopPolling();
  $("pull").hidden = false;
  $("stop").hidden = true;
  const where = st.stopPlatform ? " on " + st.stopPlatform : "";
  const why = st.stopReason === "dupes"
    ? ` — stopped${where}: hit already-saved posts`
    : st.stopReason === "ratio"
      ? ` — stopped${where}: new items fell below 20% of the pull`
      : (st.aborted ? " — stopped" : " — done");
  impSet(impSummary(st) + why, st.failed ? "bad" : "ok");
}

$("pull").addEventListener("click", async () => {
  try {
    // Persist anything the user edited on screen (server, login, sources) so
    // the background uses exactly what is visible, not stale stored creds.
    await saveAll();
    const fields = readSourcesFields();
    const enabled = SRC_MAP.filter((s) => fields[s.platform] && fields[s.platform].enabled)
      .map((s) => s.platform);
    const r = await chrome.runtime.sendMessage({
      type: "tv-import-start",
      platforms: enabled,
    });
    if (r && r.ok) {
      impSet("pulling…", "");
      $("pull").hidden = true;
      $("stop").hidden = false;
      stopPolling();
      impPoll = setInterval(pollImp, 1000);
    } else {
      impSet((r && r.error) || "failed to start", "bad");
    }
  } catch (e) {
    impSet("cannot reach background", "bad");
  }
});

$("stop").addEventListener("click", async () => {
  try {
    await chrome.runtime.sendMessage({ type: "tv-import-stop" });
  } catch (e) {}
  impSet("stopping…", "");
  setTimeout(pollImp, 1200);
});

async function restoreImp() {
  const last = (await chrome.storage.local.get({ "tv-import-job": null }))["tv-import-job"];
  if (last) {
    if (last.running) {
      $("pull").hidden = true;
      $("stop").hidden = false;
      stopPolling();
      impPoll = setInterval(pollImp, 1000);
      impSet("pulling… " + impSummary(last), "");
    } else if (last.pulled || last.created || last.dupes || last.failed) {
      impSet(impSummary(last) + (last.aborted ? " — stopped" : " — done"), last.failed ? "bad" : "ok");
    }
  }
}

// ----- auto-sync controls -----
function autosyncStatusText(st, cfgSaved) {
  if (!st) return "";
  const every = Math.max(1, Number(st.intervalHours) || 6);
  let out = "off";
  if (st.enabled) out = `every ${every}h`;
  if (st.lastSync) {
    const when = new Date(st.lastSync);
    out += (st.enabled ? " · last " : " · last run ") + when.toLocaleString();
  }
  if (st.lastResult) out += " · " + st.lastResult;
  return out;
}

// The controls must mirror stored state on load. Without this the form sits on
// its HTML defaults (unchecked, first option = 1 hour) while storage holds the
// real schedule, and the next change event saves that stale default back over
// it — so "24 hours" looked like it reverted by itself.
let autosyncHydrated = false;

function paintAutoSyncControls(st) {
  if (!st) return;
  autosyncHydrated = true;
  const on = document.getElementById("autosync-on");
  const every = document.getElementById("autosync-every");
  const hours = Math.max(1, Number(st.intervalHours) || 6);
  if (on) on.checked = !!st.enabled;
  if (every) {
    let opt = [...every.options].find((o) => o.value === String(hours));
    if (!opt) {
      opt = document.createElement("option");
      opt.value = String(hours);
      opt.textContent = `${hours} hours`;
      every.appendChild(opt);
    }
    every.value = opt.value;
  }
}

async function refreshAutoSync() {
  try {
    const r = await chrome.runtime.sendMessage({ type: "tv-autosync-get" });
    if (r && r.ok) {
      paintAutoSyncControls(r.autoSync);
      document.getElementById("autosync-status").textContent = autosyncStatusText(r.autoSync);
    }
  } catch (e) {}
}

async function saveAutoSyncFromUI() {
  // Never write the form's defaults over a schedule we failed to load.
  if (!autosyncHydrated) return;
  const enabled = document.getElementById("autosync-on").checked;
  const intervalHours = Number(document.getElementById("autosync-every").value) || 6;
  const r = await chrome.runtime.sendMessage({
    type: "tv-autosync-save",
    autoSync: { enabled, intervalHours },
  });
  const el = document.getElementById("autosync-status");
  if (r && r.ok) el.textContent = autosyncStatusText(r.autoSync);
  else el.textContent = (r && r.error) || "failed to save";
}

document.getElementById("autosync-on").addEventListener("change", () => {
  saveAutoSyncFromUI().catch(() => {});
});
document.getElementById("autosync-every").addEventListener("change", () => {
  saveAutoSyncFromUI().catch(() => {});
});
document.getElementById("autosync-run").addEventListener("click", async () => {
  try {
    await saveAll();
    const r = await chrome.runtime.sendMessage({ type: "tv-autosync-run" });
    const el = document.getElementById("autosync-status");
    if (r && r.ok) {
      el.textContent = "running — watch the pull status above";
      stopPolling();
      impPoll = setInterval(pollImp, 1000);
      refreshAutoSync().catch(() => {});
    } else {
      el.textContent = (r && r.error) || "failed to start";
    }
  } catch (e) {
    document.getElementById("autosync-status").textContent = "cannot reach background";
  }
});

refreshAutoSync().catch(() => {});

// ---------------------------------------------------------------------------
// Tab log: what this extension did to tabs, and what died without it.
// ---------------------------------------------------------------------------
function renderDebugLog(entries) {
  const el = document.getElementById("debug-log");
  if (!el) return;
  if (!entries || !entries.length) {
    el.textContent = "no entries yet";
    return;
  }
  el.textContent = entries.map((e) => {
    const time = String(e.t || "").replace("T", " ").replace("Z", "");
    const bits = [];
    if (e.tabId !== undefined) bits.push("tab " + e.tabId);
    if (e.ours !== undefined) bits.push("ours:" + e.ours);
    if (e.wasActive) bits.push("was-active");
    if (e.active) bits.push("active");
    if (e.pinned) bits.push("pinned");
    if (e.windowClosing) bits.push("window-closing");
    if (e.platform) bits.push(e.platform);
    if (e.reason) bits.push(e.reason);
    if (e.error) bits.push("error: " + e.error);
    const url = e.url ? "  " + e.url : "";
    return time + "  " + e.kind + "  " + bits.join(" ") + url;
  }).join("\n");
}

async function loadDebugLog() {
  try {
    const r = await chrome.runtime.sendMessage({ type: "tv-debug-get" });
    renderDebugLog(r && r.log);
  } catch (e) {
    renderDebugLog([]);
  }
}

const debugRefresh = document.getElementById("debug-refresh");
if (debugRefresh) debugRefresh.addEventListener("click", () => { loadDebugLog().catch(() => {}); });

const debugClear = document.getElementById("debug-clear");
if (debugClear) {
  debugClear.addEventListener("click", async () => {
    try { await chrome.runtime.sendMessage({ type: "tv-debug-clear" }); } catch (e) {}
    renderDebugLog([]);
  });
}

loadDebugLog().catch(() => {});
