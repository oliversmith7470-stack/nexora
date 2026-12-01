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
  if (status === "completed" || status === "done") return '<span class="chip chip-ok">done</span>';
  if (status === "failed") {
    const why = errorCategory === "persistence_error"
      ? "evidence saving blocked by compliance guard"
      : (errorCategory || "failed");
    return `<span class="chip chip-bad">failed — ${esc(why)}</span>`;
  }
  if (status === "pending") return '<span class="chip chip-wait">queued</span>';
  if (status === "running") return '<span class="chip chip-work">running</span>';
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
        <div class="q">${esc(r.query_text)} ${statusChip(r.status, r.error_category)}</div>
        <div class="meta">${esc(r.request_type === "assistant" ? "Assistant" : "Research")} · ${esc(r.platform)} · ${fmtTime(r.created_at)}${r.finished_at ? " · finished " + fmtTime(r.finished_at) : ""}</div>
        ${r.result_summary && r.request_type !== "assistant" ? `<div class="summary">${esc(r.result_summary)}</div>` : ""}
      </div>`).join("")
    : '<p class="note">No requests yet.</p>';

  renderAssistant(data.requests);
}

// --- AI Assistant -------------------------------------------------
// Questions are phone_requests rows with request_type='assistant'.
// The engine collects sources, reasons over them, and writes the
// answer to result_summary with the source list in sources_json.

function phaseText(r) {
  if (r.status === "pending") return "Queued — waiting for the engine…";
  if (r.status === "running") {
    if (r.phase === "collecting") return "Collecting sources…";
    if (r.phase === "thinking") return "Thinking…";
    return "Working…";
  }
  if (r.status === "done") return "Answered " + fmtTime(r.finished_at || r.created_at);
  if (r.status === "failed") return "Could not answer this one.";
  return esc(r.status);
}

function renderAnswer(r) {
  if (r.status === "failed") {
    const why = r.result_summary || "Something went wrong while answering. Please ask again.";
    return `<div class="answer"><p>${esc(why)}</p></div>`;
  }
  if (r.status !== "done" || !r.result_summary) return "";
  let sources = [];
  try { sources = JSON.parse(r.sources_json || "[]"); } catch { sources = []; }
  const body = esc(r.result_summary)
    .split(/\n\s*\n/)
    .map((p) => "<p>" + p.replace(/\[(\d+)\]/g, (m, n) =>
      sources[Number(n) - 1] ? `<sup><a href="#asrc-${r.id}-${n}">[${n}]</a></sup>` : "") + "</p>")
    .join("");
  const list = sources.length
    ? `<ol class="sources">${sources.map((s, i) => `
        <li id="asrc-${r.id}-${i + 1}"><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>
        <span class="smeta">${s.channel ? esc(s.channel) : ""}${s.channel && s.published_at ? " · " : ""}${s.published_at ? fmtTime(s.published_at) : ""}${typeof s.views === "number" ? " · " + s.views.toLocaleString() + " views" : ""}</span></li>`).join("")}</ol>`
    : "";
  return `<div class="answer">${body}${list}</div>`;
}

function renderAssistant(requests) {
  const mine = (requests || []).filter((r) => r.request_type === "assistant");
  $("assistant-thread").innerHTML = mine.length
    ? mine.map((r) => `
      <div class="qa">
        <div class="qa-q">${esc(r.query_text)}</div>
        <div class="phase-line">${esc(phaseText(r))}</div>
        ${renderAnswer(r)}
      </div>`).join("")
    : '<p class="note">No questions yet. Your answers will appear here.</p>';
}

let assistantPollTimer = null;
function pollAssistant(id, triesLeft) {
  clearTimeout(assistantPollTimer);
  assistantPollTimer = setTimeout(async () => {
    const { status, data } = await api("/requests/" + id);
    if (status === 401) { show("login"); return; }
    if (status === 200 && data && data.request) {
      const r = data.request;
      // Re-render the thread with this row updated in place.
      const { data: st } = await api("/status");
      if (st && st.requests) renderAssistant(st.requests);
      if (r.status === "done" || r.status === "failed") { await loadStatus(); return; }
    }
    if (triesLeft > 1) pollAssistant(id, triesLeft - 1);
  }, 4000);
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

$("ask-btn").addEventListener("click", async () => {
  hideError("ask-error");
  const question = $("ask-q").value.trim();
  if (question.length < 3) { showError("ask-error", "Enter a question of at least 3 characters."); return; }
  $("ask-btn").disabled = true;
  const { status, data } = await api("/assistant", { method: "POST", body: JSON.stringify({ question }) });
  $("ask-btn").disabled = false;
  if (status === 201 && data && data.request) {
    $("ask-q").value = "";
    await loadStatus();
    pollAssistant(data.request.id, 75); // ~5 minutes of 4s polls
    return;
  }
  if (status === 401) { show("login"); return; }
  showError("ask-error", (data && data.message) || "Could not send the question.");
});

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}
init();
