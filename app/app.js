"use strict";
const $ = (id) => document.getElementById(id);
const API = "/api";

function show(view) {
  for (const v of ["offline", "setup", "login", "dash"]) {
    $("view-" + v).classList.toggle("hidden", v !== view);
  }
}
function setConn(text, ok) {
  const pill = $("conn-pill");
  pill.textContent = text;
  pill.classList.toggle("pill-ok", !!ok);
}
function showError(id, msg) {
  const el = $(id);
  el.textContent = msg;
  el.classList.remove("hidden");
}
function hideError(id) { $(id).classList.add("hidden"); }

async function api(path, opts = {}) {
  const res = await fetch(API + path, {
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    ...opts,
  });
  let data = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, data };
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function statusChip(status, errorCategory) {
  if (status === "completed") return '<span class="chip chip-ok">completed</span>';
  if (status === "failed") {
    const why = errorCategory === "persistence_error"
      ? "evidence saving blocked by compliance guard"
      : (errorCategory || "failed");
    return `<span class="chip chip-bad">failed — ${esc(why)}</span>`;
  }
  if (status === "pending") return '<span class="chip chip-wait">queued</span>';
  return `<span class="chip">${esc(status)}</span>`;
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? esc(iso) : d.toLocaleString();
}

function renderStatus(data) {
  const c = data.counts;
  $("counts").innerHTML = [
    ["Platforms", c.platforms], ["Sources", c.sources], ["Runs", c.runs],
    ["Queries", c.queries], ["Evidence saved", c.evidence], ["AI runs", c.ai_runs],
  ].map(([label, n]) => `<div class="count"><b>${esc(n)}</b><span>${esc(label)}</span></div>`).join("");

  $("queries-list").innerHTML = data.recent_queries.length
    ? data.recent_queries.map((q) => `
      <div class="row">
        <div class="q">${esc(q.query)} ${statusChip(q.status, q.error_category)}</div>
        <div class="meta">${esc(q.platform || "")} · ${esc(q.research_type || "")} · sources ${esc(q.sources_succeeded)}/${esc(q.sources_attempted)} · retrieved ${esc(q.retrieved_count)} · ${fmtTime(q.created_at)}</div>
      </div>`).join("")
    : '<p class="note">No queries yet.</p>';

  $("runs-list").innerHTML = data.recent_runs.length
    ? data.recent_runs.map((r) => `
      <div class="row">
        <div class="q">${esc(r.query || r.research_type)} ${statusChip(r.status)}</div>
        <div class="meta">${esc(r.research_type || "")} · ${fmtTime(r.started_at)}</div>
      </div>`).join("")
    : '<p class="note">No runs yet.</p>';

  $("requests-list").innerHTML = data.requests.length
    ? data.requests.map((r) => `
      <div class="row">
        <div class="q">${esc(r.query_text)} ${statusChip(r.status)}</div>
        <div class="meta">${esc(r.platform)} · ${fmtTime(r.created_at)}</div>
      </div>`).join("")
    : '<p class="note">No requests yet.</p>';
}

async function loadStatus() {
  const { status, data } = await api("/status");
  if (status === 401) { show("login"); return; }
  if (status !== 200 || !data) { setConn("error", false); return; }
  setConn("live", true);
  renderStatus(data);
  show("dash");
}

async function init() {
  let health;
  try {
    health = await api("/health");
  } catch {
    setConn("offline", false);
    show("offline");
    return;
  }
  if (health.status !== 200 || !health.data || health.data.app !== "nexora-phone-console") {
    setConn("offline", false);
    show("offline");
    return;
  }
  setConn("connected", true);
  if (!health.data.setup_done) { show("setup"); return; }
  await loadStatus();
}

$("setup-btn").addEventListener("click", async () => {
  hideError("setup-error");
  const code = $("setup-code").value.trim();
  const pass = $("setup-pass").value;
  const pass2 = $("setup-pass2").value;
  if (pass !== pass2) { showError("setup-error", "The two passcodes do not match."); return; }
  $("setup-btn").disabled = true;
  const { status, data } = await api("/setup", { method: "POST", body: JSON.stringify({ setup_code: code, passcode: pass }) });
  $("setup-btn").disabled = false;
  if (status === 200) { await loadStatus(); return; }
  showError("setup-error", (data && data.message) || "Setup failed. Check the code and try again.");
});

$("login-btn").addEventListener("click", async () => {
  hideError("login-error");
  $("login-btn").disabled = true;
  const { status, data } = await api("/login", { method: "POST", body: JSON.stringify({ passcode: $("login-pass").value }) });
  $("login-btn").disabled = false;
  if (status === 200) { await loadStatus(); return; }
  if (status === 409) { show("setup"); return; }
  showError("login-error", (data && data.message) || "Login failed.");
});

$("login-pass").addEventListener("keydown", (e) => { if (e.key === "Enter") $("login-btn").click(); });

$("refresh-btn").addEventListener("click", loadStatus);

$("req-btn").addEventListener("click", async () => {
  hideError("req-error");
  const topic = $("req-topic").value.trim();
  const platform = $("req-platform").value;
  if (topic.length < 3) { showError("req-error", "Enter a topic of at least 3 characters."); return; }
  $("req-btn").disabled = true;
  const { status, data } = await api("/requests", { method: "POST", body: JSON.stringify({ query_text: topic, platform }) });
  $("req-btn").disabled = false;
  if (status === 201) { $("req-topic").value = ""; await loadStatus(); return; }
  if (status === 401) { show("login"); return; }
  showError("req-error", (data && data.message) || "Could not queue the request.");
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
