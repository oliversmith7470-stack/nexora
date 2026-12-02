"use strict";
const $ = (id) => document.getElementById(id);
const API = "/api";
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const AVATAR_SVG = '<svg viewBox="0 0 48 48" fill="none" aria-hidden="true"><path d="M13 36V12l22 24V12" stroke="currentColor" stroke-width="4.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 31h7l3-6 4 9 3-5h13" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".72"/></svg>';
let forceAssistantScroll = false;

function show(view) {
  for (const v of ["offline", "setup", "login", "dash"]) {
    $("view-" + v).classList.toggle("hidden", v !== view);
  }
  $("refresh-btn").classList.toggle("hidden", view !== "dash");
}
function setConn(text, ok) {
  const pill = $("conn-pill");
  pill.innerHTML = '<span class="pill-dot"></span>' + esc(text);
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
  if (status === "completed" || status === "done") return '<span class="chip chip-ok"><span class="cdot"></span>done</span>';
  if (status === "failed") {
    if (errorCategory === "persistence_error") return '<span class="chip chip-bad"><span class="cdot"></span>failed — guarded</span>';
    if (errorCategory) return `<span class="chip chip-bad"><span class="cdot"></span>failed — ${esc(errorCategory)}</span>`;
    return '<span class="chip chip-bad"><span class="cdot"></span>failed</span>';
  }
  if (status === "pending") return '<span class="chip chip-wait"><span class="cdot"></span>queued</span>';
  if (status === "running") return '<span class="chip chip-work"><span class="cdot"></span>running</span>';
  return `<span class="chip"><span class="cdot"></span>${esc(status)}</span>`;
}

function outcomeLine(status, errorCategory) {
  if (status === "failed" && errorCategory === "persistence_error") {
    return '<div class="outcome-line"><svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 3l7 3v5c0 4.6-3 8.4-7 10-4-1.6-7-5.4-7-10V6l7-3Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><span>Collected, but saving YouTube evidence is compliance-guarded. Web evidence saves normally.</span></div>';
  }
  return "";
}

function platformBadge(platform) {
  const p = String(platform || "").toLowerCase();
  const labels = { youtube: "YT", facebook: "FB", tiktok: "TT" };
  const label = labels[p] || "··";
  const cls = labels[p] ? "pbadge-" + p : "";
  return `<span class="pbadge ${cls}" title="${esc(platform || "platform")}">${label}</span>`;
}

function typeBadge(requestType) {
  return requestType === "assistant"
    ? '<span class="pbadge pbadge-type">AI</span>'
    : '<span class="pbadge pbadge-type">RQ</span>';
}

function fmtTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? esc(iso) : d.toLocaleString();
}

function fmtDate(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  return isNaN(d) ? esc(iso) : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
}

function relTime(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d)) return esc(iso);
  const secs = Math.max(0, Math.floor((Date.now() - d.getTime()) / 1000));
  let text;
  if (secs < 60) text = "just now";
  else if (secs < 3600) text = Math.floor(secs / 60) + "m ago";
  else if (secs < 86400) text = Math.floor(secs / 3600) + "h ago";
  else if (secs < 86400 * 7) text = Math.floor(secs / 86400) + "d ago";
  else text = d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return `<span title="${esc(d.toLocaleString())}">${text}</span>`;
}

function animateCount(el, target) {
  const n = Number(target);
  if (REDUCED_MOTION || !Number.isFinite(n) || n <= 0) { el.textContent = String(target); return; }
  const dur = 650; const start = performance.now();
  const tick = (t) => {
    const p = Math.min(1, (t - start) / dur);
    el.textContent = String(Math.round(n * (1 - Math.pow(1 - p, 3))));
    if (p < 1) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

function renderPickup(pickup) {
  const detail = $("pickup-detail");
  const pill = $("pickup-pill");
  if (!detail || !pill) return;
  if (!pickup || !pickup.last_run_at) {
    detail.textContent = "Starting…";
    pill.className = "status-pill status-wait";
    pill.innerHTML = '<span class="status-dot"></span>Starting';
    return;
  }
  if (pickup.healthy) {
    const mins = Math.max(0, Math.round((Date.now() - Date.parse(pickup.last_run_at)) / 60000));
    const ago = mins <= 0 ? "just now" : mins + "m ago";
    detail.textContent = "Last run " + ago + (pickup.pending ? ` · ${pickup.pending} queued` : "");
    pill.className = "status-pill status-live";
    pill.innerHTML = '<span class="status-dot"></span>Running';
  } else {
    detail.textContent = "Delayed — retrying automatically";
    pill.className = "status-pill status-wait";
    pill.innerHTML = '<span class="status-dot"></span>Delayed';
  }
}

function renderStatus(data) {
  const c = data.counts;
  renderPickup(data.pickup);
  const stats = [
    ["Platforms", c.platforms, "connected"],
    ["Sources", c.sources, "registered"],
    ["Runs", c.runs, "total"],
    ["Queries", c.queries, "total"],
    ["Evidence saved", c.evidence, "guard active"],
    ["AI runs", c.ai_runs, "total"],
  ];
  $("counts").innerHTML = stats.map(([label, n, micro]) =>
    `<div class="count"><b data-n="${esc(n)}">${esc(n)}</b><span>${esc(label)}</span><span class="micro">${esc(micro)}</span></div>`).join("");
  document.querySelectorAll("#counts .count b").forEach((b) => animateCount(b, b.dataset.n));

  $("queries-list").innerHTML = data.recent_queries.length
    ? data.recent_queries.map((q) => `
      <div class="row">
        <div class="row-top">${platformBadge(q.platform)}<div class="q">${esc(q.query)}</div>${statusChip(q.status, q.error_category)}</div>
        <div class="meta">
          <span class="m-item">${esc(q.research_type || "")}</span>
          <span class="m-item">sources ${esc(q.sources_succeeded)}/${esc(q.sources_attempted)}</span>
          <span class="m-item">retrieved ${esc(q.retrieved_count)}</span>
          <span class="m-item">${relTime(q.created_at)}</span>
        </div>
        ${outcomeLine(q.status, q.error_category)}
      </div>`).join("")
    : emptyState("No queries yet.", "Run your first research request to see it here.");

  $("runs-list").innerHTML = data.recent_runs.length
    ? data.recent_runs.map((r) => `
      <div class="row">
        <div class="row-top">${platformBadge("youtube")}<div class="q">${esc(r.query || r.research_type)}</div>${statusChip(r.status)}</div>
        <div class="meta">
          <span class="m-item">${esc(r.research_type || "")}</span>
          <span class="m-item">${relTime(r.started_at)}</span>
          ${r.completed_at ? `<span class="m-item">finished ${relTime(r.completed_at)}</span>` : ""}
        </div>
      </div>`).join("")
    : emptyState("No runs yet.", "Engine runs will appear here as they happen.");

  const researchRequests = (data.requests || []).filter((r) => r.request_type !== "assistant" && r.request_type !== "transcribe");
  $("requests-list").innerHTML = researchRequests.length
    ? researchRequests.map((r) => `
      <div class="row">
        <div class="row-top">${typeBadge(r.request_type)}<div class="q">${esc(r.query_text)}</div>${statusChip(r.status, r.error_category)}</div>
        <div class="meta">
          <span class="m-item">Research</span>
          <span class="m-item">${esc(r.platform)}</span>
          <span class="m-item">${relTime(r.created_at)}</span>
          ${r.finished_at ? `<span class="m-item">finished ${relTime(r.finished_at)}</span>` : ""}
        </div>
        ${(r.status === "running" || r.status === "pending") && progressText(r) ? `<div class="summary progress-line">${esc(progressText(r))}</div>` : ""}
        ${r.result_summary ? `<div class="summary">${esc(r.result_summary)}</div>` : ""}
        ${outcomeLine(r.status, r.error_category)}
      </div>`).join("")
    : emptyState("No research requests yet.", "Queue your first topic above.");

  renderAssistant(data.requests);
}

function emptyState(title, sub) {
  return `<div class="empty-state">
    <svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5" stroke="currentColor" stroke-width="1.6"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
    <p>${esc(title)}</p><span>${esc(sub)}</span></div>`;
}

// --- AI Assistant conversation ------------------------------------
// Questions are phone_requests rows with request_type='assistant'.
// The engine collects sources, reasons over them, and writes the
// answer to result_summary with the source list in sources_json.

function attachmentOf(r) {
  try {
    const a = JSON.parse(r.attachment_json || "null");
    return a && a.upload_id ? a : null;
  } catch { return null; }
}

// Honest progress (2 Dec 2026): the engine writes real
// stage boundaries to progress_stage; render those labels
// verbatim. A stage that has not moved for 45s says
// "Still working…" — never a fabricated percentage.
const PROGRESS_LABELS = {
  queued: "Queued — NEXORA is on it…",
  understanding_question: "Understanding your question…",
  searching_sources: "Searching independent sources…",
  reading_evidence: "Comparing the evidence…",
  checking_claims: "Checking the claims and citations…",
  writing_answer: "Preparing your answer…",
};

function progressText(r) {
  const stage = r.progress_stage;
  if (stage && PROGRESS_LABELS[stage]) {
    const updated = r.progress_updated_at ? Date.parse(r.progress_updated_at) : NaN;
    const stale = r.status === "running" && Number.isFinite(updated) && Date.now() - updated > 45000;
    return stale ? "Still working…" : PROGRESS_LABELS[stage];
  }
  return null;
}

function phaseText(r) {
  if (r.status === "pending") {
    if (r.attempts && r.attempts > 0) return `Retrying… (attempt ${r.attempts} of 3)`;
    return progressText(r) || "Queued — NEXORA is on it…";
  }
  if (r.status === "running") {
    const honest = progressText(r);
    if (honest) return honest;
    if (r.phase === "collecting") return "Searching independent sources…";
    if (r.phase === "looking") {
      const a = attachmentOf(r);
      return a && a.kind === "video" ? "Watching your video…" : a && a.kind === "audio" ? "Listening to your voice note…" : "Looking at your picture…";
    }
    if (r.phase === "thinking") return "Thinking…";
    return "Working…";
  }
  if (r.status === "done") return "Answered " + fmtTime(r.finished_at || r.created_at);
  if (r.status === "failed") return "Could not answer this one.";
  return esc(r.status);
}

function renderUploadMedia(r) {
  const a = attachmentOf(r);
  if (!a) return "";
  const src = API + "/uploads/" + encodeURIComponent(a.upload_id);
  const media = a.kind === "video"
    ? `<video src="${src}" controls preload="metadata" playsinline></video>`
    : a.kind === "audio"
      ? `<audio src="${src}" controls preload="metadata"></audio>`
      : `<img src="${src}" alt="${esc(a.name || "Attached picture")}" loading="lazy">`;
  return `<span class="upload-media">${media}</span><button type="button" class="upload-delete" data-upload-delete="${esc(a.upload_id)}">Delete attachment</button>`;
}

function parseSources(r) {
  try {
    const parsed = JSON.parse(r.sources_json || "[]");
    if (Array.isArray(parsed)) return { sources: parsed, notes: [] };
    return {
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      notes: Array.isArray(parsed.notes) ? parsed.notes : [],
    };
  } catch { return { sources: [], notes: [] }; }
}

function renderSources(r, sources, notes) {
  if (!sources.length && !notes.length) return "";
  const cards = sources.map((s, i) => {
    // Web sources render as title + domain + link and never show
    // view counts (YouTube statistics come only from compliant
    // YouTube routes).
    const isWeb = s.source_kind === "public_web";
    const meta = [
      isWeb ? "Web" : "",
      s.channel || s.domain || "",
      isWeb && Array.isArray(s.engines) && s.engines.length ? "via " + s.engines.join(", ") : "",
      s.published_at ? fmtDate(s.published_at) : "",
      !isWeb && typeof s.views === "number" ? s.views.toLocaleString() + " views" : "",
    ].filter(Boolean).join(" · ");
    return `
    <li class="source-card" id="asrc-${r.id}-${i + 1}">
      <span class="snum">${i + 1}</span>
      <span class="source-main"><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a>
      <span class="smeta">${esc(meta)}</span></span>
      <svg class="ext" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 5h5v5M19 5l-7 7M19 14v5H5V5h5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>
    </li>`;
  }).join("");
  const notesHtml = notes.length
    ? `<div class="sources-notes">${notes.map((n) => `<p>${esc(n)}</p>`).join("")}</div>`
    : "";
  // Answer-led: sources sit behind a collapsed toggle so
  // the reply reads like NEXORA thinking, not a
  // bibliography. Citation numbers open the toggle.
  return `<details class="sources-wrap" id="sources-${r.id}">
    <summary>Sources (${sources.length})</summary>
    ${notesHtml}
    <ol class="sources">${cards}</ol>
  </details>`;
}

function renderAnswer(r) {
  if (r.status === "failed") {
    const why = r.result_summary || "Something went wrong while answering. Please ask again.";
    return `<div class="answer failed-message"><p>${esc(why)}</p></div>`;
  }
  if (r.status !== "done" || !r.result_summary) return "";
  const { sources, notes } = parseSources(r);
  const body = esc(r.result_summary)
    .split(/\n\s*\n/)
    .map((p) => "<p>" + p.replace(/\[(\d+)\]/g, (m, n) =>
      sources[Number(n) - 1] ? `<sup><a href="#asrc-${r.id}-${n}" data-open-sources="${r.id}" aria-label="Source ${n}">${n}</a></sup>` : "") + "</p>")
    .join("");
  return `<div class="answer">${body}${renderSources(r, sources, notes)}</div>`;
}

const SPEAKER_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M4 9v6h4l5 4V5L8 9H4Z" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>';
const STOP_SVG = '<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" stroke="currentColor" stroke-width="2"/></svg>';

function renderFeedback(r) {
  if (r.status !== "done") return "";
  const rated = Number(r.feedback_rating || 0);
  const speakBtn = speechSupported()
    ? `<button type="button" class="feedback-btn speak-btn" data-speak="${r.id}" aria-label="Read this answer aloud" title="Read aloud">${SPEAKER_SVG}</button>`
    : "";
  return `<div class="feedback-row" data-feedback-row="${r.id}">
    ${speakBtn}
    <button type="button" class="feedback-btn${rated === 1 ? " is-on" : ""}" data-feedback="1" data-request-id="${r.id}" aria-label="Good answer" title="Good answer">👍</button>
    <button type="button" class="feedback-btn${rated === -1 ? " is-on" : ""}" data-feedback="-1" data-request-id="${r.id}" aria-label="This answer was wrong" title="This answer was wrong">👎</button>
    <span class="feedback-note-wrap hidden">
      <input type="text" class="feedback-note" maxlength="500" placeholder="What was wrong? (optional)" aria-label="What was wrong">
      <button type="button" class="feedback-send" data-feedback-send="${r.id}">Send</button>
    </span>
    <span class="feedback-thanks hidden">Thanks — NEXORA will learn from that.</span>
  </div>`;
}

function renderAssistantMessage(r) {
  let content = "";
  if (r.status === "pending" || r.status === "running") {
    content = `<div class="thinking" role="status"><span class="thinking-dots" aria-hidden="true"><span></span><span></span><span></span></span><span class="thinking-text">${esc(phaseText(r))}</span></div>`;
  } else {
    content = `${renderAnswer(r)}<div class="message-meta">${esc(phaseText(r))}</div>${renderFeedback(r)}`;
  }
  return `
    <div class="message-row assistant-row">
      <div class="avatar" aria-hidden="true">${AVATAR_SVG}</div>
      <div class="assistant-content">
        <p class="assistant-name">NEXORA</p>
        ${content}
      </div>
    </div>`;
}

function renderAssistant(requests) {
  const thread = $("assistant-thread");
  const panel = $("panel-assistant");
  const mine = (requests || [])
    .filter((r) => r.request_type === "assistant")
    .slice()
    .sort((a, b) => Number(a.id) - Number(b.id));
  lastAssistantRequests = mine;
  const wasNearBottom = !thread.dataset.rendered || (thread.scrollHeight - thread.scrollTop - thread.clientHeight < 190);

  panel.classList.toggle("is-empty", mine.length === 0);
  thread.innerHTML = `<div class="thread-inner">${mine.length
    ? mine.map((r) => `
      <article class="turn">
        <div class="message-row user-row"><div class="user-bubble">${renderUploadMedia(r)}${esc(r.query_text)}</div></div>
        ${renderAssistantMessage(r)}
      </article>`).join("")
    : `<div class="greeting">
        <div class="avatar" aria-hidden="true">${AVATAR_SVG}</div>
        <h2>Hi Shina, I’m NEXORA.<br>What shall we work on?</h2>
        <p>Talk with me freely — ideas, titles, plans. When a question needs evidence, I research it and answer with sources you can open. You can also attach a picture or video and ask about it.</p>
      </div>`}</div>`;
  thread.dataset.rendered = "1";

  if (wasNearBottom || forceAssistantScroll) {
    requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  }
  forceAssistantScroll = false;
}

let assistantPollTimer = null;
function pollAssistant(id, triesLeft) {
  clearTimeout(assistantPollTimer);
  assistantPollTimer = setTimeout(async () => {
    const { status, data } = await api("/requests/" + id);
    if (status === 401) { show("login"); return; }
    if (status === 200 && data && data.request) {
      const r = data.request;
      const { data: st } = await api("/status");
      if (st && st.requests) renderAssistant(st.requests);
      if (r.status === "done" || r.status === "failed") { await loadStatus(); return; }
    }
    if (triesLeft > 1) pollAssistant(id, triesLeft - 1);
  }, 1500);
}

async function loadStatus() {
  const btn = $("refresh-btn");
  if (btn) btn.classList.add("spinning");
  try {
    const { status, data } = await api("/status");
    if (status === 401) { show("login"); return; }
    if (status !== 200 || !data) { setConn("error", false); return; }
    setConn("live", true);
    renderStatus(data);
    show("dash");
  } finally {
    if (btn) btn.classList.remove("spinning");
  }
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

// --- Bottom navigation & platform chips ---------------------------
function selectTab(which) {
  stopSpeech();
  for (const name of ["assistant", "research", "overview"]) {
    const active = name === which;
    $("tab-" + name).classList.toggle("tab-active", active);
    $("tab-" + name).setAttribute("aria-selected", String(active));
    $("panel-" + name).classList.toggle("hidden", !active);
  }
  if (which === "assistant") {
    const thread = $("assistant-thread");
    requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  } else {
    $("panel-" + which).scrollTop = 0;
  }
}
$("tab-assistant").addEventListener("click", () => selectTab("assistant"));
$("tab-research").addEventListener("click", () => selectTab("research"));
$("tab-overview").addEventListener("click", () => selectTab("overview"));

document.querySelectorAll("#platform-chips .pchip").forEach((chip) => {
  chip.addEventListener("click", () => {
    document.querySelectorAll("#platform-chips .pchip").forEach((c) => c.classList.remove("pchip-active"));
    chip.classList.add("pchip-active");
    $("req-platform").value = chip.dataset.platform;
  });
});

function bindCounter(inputId, countId, max) {
  const input = $(inputId); const out = $(countId);
  if (!input || !out) return;
  const update = () => { out.textContent = input.value.length + " / " + max; };
  input.addEventListener("input", update);
  update();
}
bindCounter("ask-q", "ask-count", 500);
bindCounter("req-topic", "req-count", 200);

function autoGrowAsk() {
  const input = $("ask-q");
  input.style.height = "auto";
  input.style.height = Math.max(48, Math.min(input.scrollHeight, 132)) + "px";
}
$("ask-q").addEventListener("input", autoGrowAsk);
$("ask-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("ask-btn").click();
  }
});

// --- Attachments ---------------------------------------------------
// One picture (<=10 MB) or video (<=50 MB) per message; the
// backend contract carries a single upload_id, so the
// console keeps one attachment with perfect states rather
// than half-built multi-file. Upload state machine:
//   selected -> uploading -> uploaded
//                       \-> failed (retryable) / cancelled
// Retries are bounded (1s/3s/8s, max 3) and transient-only
// (network, 429, 5xx); validation/auth failures stop at
// once with a clear message. An uploaded attachment keeps
// its upload_id, so re-sending never re-uploads or
// duplicates the turn. Type and size are re-checked by
// the server from the file bytes.
let pendingAttachment = null;
// {file, kind, objectUrl, state, progress, error, attempts,
//  xhr, uploadId, retryTimer, settle}

const UPLOAD_RETRY_DELAYS = [1000, 3000, 8000];

function fmtSize(n) {
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}

function uploadErrorMessage(status, serverMessage) {
  if (status === 401) return "Your session has expired. Sign in again, then retry the upload.";
  if (status === 413) return serverMessage || "This file is too large to upload.";
  if (status === 415 || status === 400) return serverMessage || "This file type is not supported.";
  if (status === 429) return "Too many uploads just now. Wait a moment, then retry.";
  if (status === 0) return "Connection lost. Check your internet, then retry.";
  if (status >= 500) return "Upload failed temporarily. You can retry.";
  return serverMessage || "Upload failed. Please try again.";
}

function clearAttachment() {
  if (!pendingAttachment) return;
  const a = pendingAttachment;
  if (a.retryTimer) clearTimeout(a.retryTimer);
  if (a.xhr && a.state === "uploading") { try { a.xhr.abort(); } catch { /* already done */ } }
  URL.revokeObjectURL(a.objectUrl);
  pendingAttachment = null;
  $("attach-input").value = "";
  $("attach-preview").classList.add("hidden");
  $("attach-preview").innerHTML = "";
}

function attachmentStateText(a) {
  if (a.state === "uploading") {
    return a.attempts > 0
      ? `Retrying upload… ${a.progress}% (attempt ${a.attempts + 1} of 3)`
      : `Uploading… ${a.progress}%`;
  }
  if (a.state === "uploaded") return "Uploaded — ready to send.";
  if (a.state === "failed") return "Upload failed — " + (a.error || "please retry.");
  if (a.state === "cancelled") return "Upload cancelled. Retry or remove it.";
  return "Ready to send with your question.";
}

function renderAttachmentPreview() {
  const box = $("attach-preview");
  const a = pendingAttachment;
  if (!a) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  const media = a.kind === "video"
    ? `<video src="${a.objectUrl}" muted playsinline preload="metadata"></video>`
    : `<img src="${a.objectUrl}" alt="">`;
  const uploading = a.state === "uploading";
  const showBar = uploading || a.state === "uploaded";
  const actions = [
    uploading ? `<button type="button" class="attach-action" id="attach-cancel">Cancel upload</button>` : "",
    (a.state === "failed" || a.state === "cancelled") ? `<button type="button" class="attach-action attach-action-primary" id="attach-retry">Retry upload</button>` : "",
  ].join("");
  box.innerHTML = `<div class="attach-card${a.state === "failed" ? " is-failed" : ""}">${media}
    <div class="attach-meta"><b>${esc(a.file.name)}</b><span>${a.kind === "video" ? "Video" : "Picture"} · ${fmtSize(a.file.size)}</span>
    <span class="attach-state" role="status">${esc(attachmentStateText(a))}</span>
    ${showBar ? `<div class="attach-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${a.progress}" aria-label="Upload progress"><i style="width:${a.progress}%"></i></div>` : ""}
    ${actions ? `<div class="attach-actions">${actions}</div>` : ""}</div>
    <button type="button" class="attach-remove" id="attach-remove" aria-label="Remove attachment">×</button></div>`;
  box.classList.remove("hidden");
  $("attach-remove").addEventListener("click", clearAttachment);
  const cancel = $("attach-cancel");
  if (cancel) cancel.addEventListener("click", cancelUpload);
  const retry = $("attach-retry");
  if (retry) retry.addEventListener("click", () => { ensureUploaded().catch(() => {}); });
}

$("attach-btn").addEventListener("click", () => $("attach-input").click());
// Some Android content providers hand the WebView a File
// with an empty type; fall back to the file-name extension
// so a valid picture is not rejected (the server still
// decides the real type from the bytes).
function attachmentKind(file) {
  const type = String(file.type || "").toLowerCase();
  if (type.startsWith("video/")) return "video";
  if (type.startsWith("image/")) return "image";
  const ext = (String(file.name || "").split(".").pop() || "").toLowerCase();
  if (["jpg", "jpeg", "png", "gif", "webp"].includes(ext)) return "image";
  if (["mp4", "mov", "webm", "m4v", "3gp", "3gpp"].includes(ext)) return "video";
  return null;
}
function unsupportedModernImage(file) {
  const type = String(file.type || "").toLowerCase();
  const name = String(file.name || "").toLowerCase();
  return type === "image/heic" || type === "image/heif" || type === "image/avif"
    || /\.(heic|heif|avif)$/.test(name);
}
$("attach-input").addEventListener("change", () => {
  const file = $("attach-input").files && $("attach-input").files[0];
  if (!file) return;
  hideError("ask-error");
  if (unsupportedModernImage(file)) {
    showError("ask-error", "HEIC/AVIF photos are not supported yet. Please set your camera to JPEG (Most Compatible), or pick a JPG or PNG picture.");
    $("attach-input").value = "";
    return;
  }
  const kind = attachmentKind(file);
  if (!kind) { showError("ask-error", "Only pictures and videos can be attached."); $("attach-input").value = ""; return; }
  const cap = kind === "image" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
  if (file.size > cap) {
    showError("ask-error", kind === "image" ? "Pictures must be 10 MB or smaller." : "Videos must be 50 MB or smaller.");
    $("attach-input").value = "";
    return;
  }
  clearAttachment();
  pendingAttachment = {
    file, kind, objectUrl: URL.createObjectURL(file),
    state: "selected", progress: 0, error: "", attempts: 0,
    xhr: null, uploadId: null, retryTimer: null, settle: null,
  };
  renderAttachmentPreview();
  // Start uploading immediately so the attach tap gives
  // visible progress at once; Send awaits the same upload
  // (ensureUploaded is idempotent) and never re-uploads.
  ensureUploaded().catch(() => {});
});

function cancelUpload() {
  const a = pendingAttachment;
  if (!a || a.state !== "uploading") return;
  if (a.retryTimer) { clearTimeout(a.retryTimer); a.retryTimer = null; }
  a.state = "cancelled";
  a.error = "";
  if (a.xhr) { try { a.xhr.abort(); } catch { /* already done */ } }
  if (a.settle) { const s = a.settle; a.settle = null; s.reject(new Error("Upload cancelled.")); }
  renderAttachmentPreview();
}

// One upload attempt. Resolves with the upload record;
// rejects with {status, message, transient}.
function uploadAttempt(a) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    a.xhr = xhr;
    xhr.open("POST", API + "/uploads");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(a.file.name));
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && pendingAttachment === a && a.state === "uploading") {
        a.progress = Math.round((e.loaded / e.total) * 100);
        renderAttachmentPreview();
      }
    });
    xhr.addEventListener("load", () => {
      if (a.state === "cancelled") return; // settle already rejected
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      if (xhr.status === 201 && data && data.upload) { resolve(data.upload); return; }
      const status = xhr.status;
      reject({
        status,
        message: uploadErrorMessage(status, data && data.message),
        transient: status === 429 || status >= 500,
      });
    });
    xhr.addEventListener("error", () => {
      if (a.state === "cancelled") return;
      reject({ status: 0, message: uploadErrorMessage(0), transient: true });
    });
    xhr.addEventListener("abort", () => { /* cancelUpload settles */ });
    xhr.send(a.file);
  });
}

// Upload with bounded retries. Resolves with upload_id;
// rejects with an Error whose message is user-readable.
function ensureUploaded() {
  const a = pendingAttachment;
  if (!a) return Promise.resolve(null);
  if (a.state === "uploaded" && a.uploadId) return Promise.resolve(a.uploadId);
  if (a.state === "uploading" && a.settle) return a.settle.promise;

  a.state = "uploading";
  a.progress = 0;
  a.error = "";
  renderAttachmentPreview();

  const promise = (async () => {
    let lastErr = null;
    for (let attempt = 0; attempt <= UPLOAD_RETRY_DELAYS.length; attempt++) {
      if (pendingAttachment !== a) throw new Error("Attachment removed.");
      if (a.state === "cancelled") throw new Error("Upload cancelled.");
      a.attempts = attempt;
      if (attempt > 0) { a.progress = 0; renderAttachmentPreview(); }
      try {
        const upload = await uploadAttempt(a);
        if (pendingAttachment !== a) throw new Error("Attachment removed.");
        a.state = "uploaded";
        a.progress = 100;
        a.uploadId = upload.id;
        a.xhr = null;
        renderAttachmentPreview();
        return upload.id;
      } catch (err) {
        if (a.state === "cancelled") throw new Error("Upload cancelled.");
        lastErr = err;
        const retryable = err && err.transient && attempt < UPLOAD_RETRY_DELAYS.length;
        if (!retryable) break;
        const delay = UPLOAD_RETRY_DELAYS[attempt] + Math.random() * 400;
        await new Promise((res) => { a.retryTimer = setTimeout(res, delay); });
        a.retryTimer = null;
      }
    }
    a.state = "failed";
    a.error = (lastErr && lastErr.message) || "Upload failed. Please try again.";
    a.xhr = null;
    renderAttachmentPreview();
    throw new Error(a.error);
  })();

  a.settle = { promise, reject: () => {} };
  // cancelUpload needs a reject handle into the awaiting
  // caller; race the work against a cancellation promise.
  const raced = Promise.race([
    promise,
    new Promise((_, reject) => { a.settle.reject = reject; }),
  ]);
  a.settle.promise = raced;
  raced.catch(() => { if (a.settle && a.settle.promise === raced) a.settle = null; });
  return raced;
}

async function submitQuestion(rawQuestion) {
  hideError("ask-error");
  stopSpeech();
  if (voiceState.active) stopVoiceInput(false);
  const question = String(rawQuestion || "").trim();
  if (!pendingAttachment && question.length < 3) { showError("ask-error", "Enter a question of at least 3 characters."); return; }
  if (!navigator.onLine) { showError("ask-error", "You are offline. Reconnect, then tap Send again — your text and attachment are kept."); return; }
  $("ask-btn").disabled = true;
  let uploadId = null;
  if (pendingAttachment) {
    try {
      uploadId = await ensureUploaded();
    } catch (err) {
      // The attachment card carries the failure state and
      // the Retry/Cancel actions — no duplicate banner.
      $("ask-btn").disabled = false;
      return;
    }
  }
  const payload = { question };
  if (uploadId) payload.upload_id = uploadId;
  const { status, data } = await api("/assistant", { method: "POST", body: JSON.stringify(payload) });
  $("ask-btn").disabled = false;
  if (status === 201 && data && data.request) {
    $("ask-q").value = "";
    $("ask-q").dispatchEvent(new Event("input"));
    autoGrowAsk();
    clearAttachment();
    forceAssistantScroll = true;
    await loadStatus();
    pollAssistant(data.request.id, 240); // ~6 minutes of 1.5s polls
    return;
  }
  if (status === 401) { show("login"); return; }
  // The attachment (if any) stays uploaded and ready, so a
  // second Send does not re-upload or duplicate the turn.
  showError("ask-error", (data && data.message) || "Could not send the question. Your attachment is ready — tap Send to try again.");
}

// --- Voice: microphone input + spoken replies ----------------------
// Press-to-talk V1 (2 Dec 2026): browser speech recognition
// when available; otherwise MediaRecorder captures a voice
// note, the host transcribes it (Groq Whisper), and the
// transcript lands in the composer for review — it is
// never auto-sent. Spoken replies use the device's own
// speech synthesis; nothing plays without a tap.
const voiceState = {
  active: false, mode: null, recognition: null, recorder: null,
  stream: null, chunks: [], startedAt: 0, timer: null,
  baseText: "", separator: "", heardText: "", cancelled: false,
  fellBack: false, uploadId: null, pollTimer: null, uploadXhr: null,
};
const VOICE_MAX_SECONDS = 120;

function speechRecognitionCtor() {
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}
function recorderSupported() {
  return typeof MediaRecorder === "function" &&
    !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
}
function micSupported() {
  return !!speechRecognitionCtor() || recorderSupported();
}
function speechSupported() {
  return "speechSynthesis" in window && typeof SpeechSynthesisUtterance === "function";
}

function setVoiceNote(text, withRetry) {
  const note = $("voice-note");
  if (!text) { note.classList.add("hidden"); note.innerHTML = ""; return; }
  note.innerHTML = esc(text) + (withRetry
    ? ' <button type="button" class="voice-retry" id="voice-retry">Retry transcription</button>'
    : "");
  note.classList.remove("hidden");
  const retry = $("voice-retry");
  if (retry) retry.addEventListener("click", () => {
    if (voiceState.uploadId) runTranscription(voiceState.uploadId);
  });
}

function setVoiceBar(statusText, showTimer) {
  const bar = $("voice-bar");
  if (!statusText) { bar.classList.add("hidden"); return; }
  $("voice-status").textContent = statusText;
  $("voice-timer").classList.toggle("hidden", !showTimer);
  bar.classList.remove("hidden");
}

function setMicButton(recording) {
  const btn = $("mic-btn");
  btn.classList.toggle("is-recording", !!recording);
  btn.setAttribute("aria-pressed", String(!!recording));
  btn.setAttribute("aria-label", recording ? "Stop voice input" : "Voice input — tap and speak");
}

function voiceElapsed() {
  const secs = Math.floor((Date.now() - voiceState.startedAt) / 1000);
  return Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
}

function startVoiceTimer() {
  stopVoiceTimer();
  $("voice-timer").textContent = "0:00";
  voiceState.timer = setInterval(() => {
    $("voice-timer").textContent = voiceElapsed();
    if ((Date.now() - voiceState.startedAt) / 1000 >= VOICE_MAX_SECONDS) stopVoiceInput(true);
  }, 500);
}
function stopVoiceTimer() {
  if (voiceState.timer) { clearInterval(voiceState.timer); voiceState.timer = null; }
}

function releaseMicStream() {
  if (voiceState.stream) {
    voiceState.stream.getTracks().forEach((t) => { try { t.stop(); } catch { /* already stopped */ } });
    voiceState.stream = null;
  }
}

function endVoiceSession() {
  voiceState.active = false;
  voiceState.mode = null;
  voiceState.recognition = null;
  voiceState.recorder = null;
  if (voiceState.pollTimer) { clearTimeout(voiceState.pollTimer); voiceState.pollTimer = null; }
  stopVoiceTimer();
  releaseMicStream();
  setMicButton(false);
  setVoiceBar(null);
}

function composerSetVoiceText(text) {
  const input = $("ask-q");
  input.value = (voiceState.baseText + voiceState.separator + text).slice(0, 500);
  input.dispatchEvent(new Event("input"));
  autoGrowAsk();
}

function startVoiceInput() {
  if (voiceState.active) return;
  stopSpeech();
  hideError("ask-error");
  setVoiceNote("");
  voiceState.cancelled = false;
  voiceState.fellBack = false;
  voiceState.heardText = "";
  voiceState.uploadId = null;
  const current = $("ask-q").value;
  voiceState.baseText = current;
  voiceState.separator = current && !/\s$/.test(current) ? " " : "";
  if (speechRecognitionCtor()) startSpeechRecognition();
  else startRecorder();
}

function startSpeechRecognition() {
  const Ctor = speechRecognitionCtor();
  let rec;
  try { rec = new Ctor(); } catch { startRecorder(); return; }
  voiceState.active = true;
  voiceState.mode = "sr";
  voiceState.recognition = rec;
  voiceState.startedAt = Date.now();
  rec.lang = "en-NG";
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  setMicButton(true);
  setVoiceBar("Listening… speak now, then tap Stop.", true);
  startVoiceTimer();

  rec.onresult = (event) => {
    let text = "";
    for (let i = 0; i < event.results.length; i++) text += event.results[i][0].transcript;
    voiceState.heardText = text.trim();
    if (voiceState.heardText) composerSetVoiceText(voiceState.heardText);
  };
  rec.onerror = (event) => {
    const err = event.error || "";
    if (voiceState.cancelled) return;
    if (err === "not-allowed" || err === "service-not-allowed") {
      endVoiceSession();
      setVoiceNote("Microphone permission was denied. Allow microphone access in your browser or app settings, then tap the microphone again — or type instead.");
      return;
    }
    if (err === "no-speech") {
      endVoiceSession();
      setVoiceNote("I didn't catch that. Tap the microphone and try again, or type instead.");
      return;
    }
    if (err === "aborted") { endVoiceSession(); return; }
    // network / audio-capture / language-not-supported:
    // fall back to recording a voice note for the host.
    if (!voiceState.fellBack && recorderSupported()) {
      voiceState.fellBack = true;
      setVoiceNote("Live speech recognition isn't available here — recording a voice note instead.");
      startRecorder();
      return;
    }
    endVoiceSession();
    setVoiceNote("Voice input isn't working on this device right now. You can type instead.");
  };
  rec.onend = () => {
    if (voiceState.mode !== "sr") return; // fell back already
    const heard = voiceState.heardText;
    endVoiceSession();
    if (voiceState.cancelled) { setVoiceNote(""); return; }
    if (heard) {
      setVoiceNote("Voice text added — check it, then tap Send.");
      $("ask-q").focus();
    } else {
      setVoiceNote("I didn't catch that. Tap the microphone and try again, or type instead.");
    }
  };
  try { rec.start(); } catch { startRecorder(); }
}

async function startRecorder() {
  if (!recorderSupported()) {
    endVoiceSession();
    setVoiceNote("Voice input isn't supported on this device. You can type instead.");
    return;
  }
  voiceState.active = true;
  voiceState.mode = "rec";
  setMicButton(true);
  setVoiceBar("Opening the microphone…", false);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch (err) {
    endVoiceSession();
    setVoiceNote(err && err.name === "NotAllowedError"
      ? "Microphone permission was denied. Allow microphone access in your browser or app settings, then tap the microphone again — or type instead."
      : "Could not open the microphone. Check that no other app is using it, then try again — or type instead.");
    return;
  }
  if (voiceState.cancelled) { stream.getTracks().forEach((t) => t.stop()); endVoiceSession(); return; }
  voiceState.stream = stream;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus", "audio/ogg"];
  const mimeType = candidates.find((t) => { try { return MediaRecorder.isTypeSupported(t); } catch { return false; } });
  let recorder;
  try {
    recorder = mimeType
      ? new MediaRecorder(stream, { mimeType, audioBitsPerSecond: 24000 })
      : new MediaRecorder(stream);
  } catch {
    endVoiceSession();
    setVoiceNote("Recording isn't available on this device. You can type instead.");
    return;
  }
  voiceState.recorder = recorder;
  voiceState.chunks = [];
  voiceState.startedAt = Date.now();
  recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) voiceState.chunks.push(e.data); };
  recorder.onerror = () => {
    endVoiceSession();
    setVoiceNote("Recording failed. Tap the microphone to try again, or type instead.");
  };
  recorder.onstop = () => {
    const mime = recorder.mimeType || mimeType || "audio/webm";
    const blob = new Blob(voiceState.chunks, { type: mime });
    const cancelled = voiceState.cancelled;
    releaseMicStream();
    stopVoiceTimer();
    if (cancelled) { endVoiceSession(); setVoiceNote(""); return; }
    if (!blob.size) {
      endVoiceSession();
      setVoiceNote("That recording was empty. Tap the microphone and speak, or type instead.");
      return;
    }
    uploadVoiceNote(blob, mime);
  };
  recorder.start(1000);
  setVoiceBar("Recording… speak now, then tap Stop.", true);
  startVoiceTimer();
}

function stopVoiceInput(finish) {
  if (!voiceState.active) return;
  if (!finish) {
    voiceState.cancelled = true;
    if (voiceState.mode === "sr" && voiceState.recognition) { try { voiceState.recognition.abort(); } catch { /* done */ } }
    if (voiceState.mode === "rec" && voiceState.recorder && voiceState.recorder.state !== "inactive") {
      try { voiceState.recorder.stop(); } catch { endVoiceSession(); }
      return; // onstop ends the session
    }
    if (voiceState.uploadXhr) { try { voiceState.uploadXhr.abort(); } catch { /* done */ } }
    endVoiceSession();
    setVoiceNote("");
    return;
  }
  if (voiceState.mode === "sr" && voiceState.recognition) {
    try { voiceState.recognition.stop(); } catch { endVoiceSession(); }
    return;
  }
  if (voiceState.mode === "rec" && voiceState.recorder && voiceState.recorder.state !== "inactive") {
    setVoiceBar("Finishing your voice note…", false);
    try { voiceState.recorder.stop(); } catch { endVoiceSession(); }
    return;
  }
  // uploading / transcribing: Stop cancels the wait.
  stopVoiceInput(false);
}

function voiceFileName(mime) {
  if (mime.includes("mp4")) return "voice-note.m4a";
  if (mime.includes("ogg")) return "voice-note.ogg";
  if (mime.includes("wav")) return "voice-note.wav";
  if (mime.includes("mpeg")) return "voice-note.mp3";
  return "voice-note.webm";
}

function uploadVoiceAttempt(blob, mime) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    voiceState.uploadXhr = xhr;
    xhr.open("POST", API + "/uploads");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(voiceFileName(mime)));
    xhr.setRequestHeader("x-upload-kind", "audio");
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable && voiceState.active) {
        setVoiceBar(`Sending your voice note… ${Math.round((e.loaded / e.total) * 100)}%`, false);
      }
    });
    xhr.addEventListener("load", () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      if (xhr.status === 201 && data && data.upload) { resolve(data.upload); return; }
      reject({ status: xhr.status, message: uploadErrorMessage(xhr.status, data && data.message), transient: xhr.status === 429 || xhr.status >= 500 });
    });
    xhr.addEventListener("error", () => reject({ status: 0, message: uploadErrorMessage(0), transient: true }));
    xhr.addEventListener("abort", () => reject({ status: -1, message: "Voice note cancelled.", transient: false }));
    xhr.send(blob);
  });
}

async function uploadVoiceNote(blob, mime) {
  setVoiceBar("Sending your voice note…", false);
  let lastErr = null;
  for (let attempt = 0; attempt <= UPLOAD_RETRY_DELAYS.length; attempt++) {
    if (voiceState.cancelled) { endVoiceSession(); return; }
    try {
      const upload = await uploadVoiceAttempt(blob, mime);
      voiceState.uploadXhr = null;
      voiceState.uploadId = upload.id;
      runTranscription(upload.id);
      return;
    } catch (err) {
      voiceState.uploadXhr = null;
      if (voiceState.cancelled || (err && err.status === -1)) { endVoiceSession(); setVoiceNote(""); return; }
      lastErr = err;
      if (!(err && err.transient) || attempt >= UPLOAD_RETRY_DELAYS.length) break;
      setVoiceBar("Connection hiccup — retrying your voice note…", false);
      await new Promise((res) => setTimeout(res, UPLOAD_RETRY_DELAYS[attempt] + Math.random() * 400));
    }
  }
  endVoiceSession();
  setVoiceNote((lastErr && lastErr.message) || "Your voice note could not be sent. Tap the microphone to record again, or type instead.");
}

async function runTranscription(uploadId) {
  voiceState.active = true;
  voiceState.mode = "transcribe";
  setMicButton(true);
  setVoiceBar("NEXORA is listening to your voice note…", false);
  const { status, data } = await api("/transcribe", { method: "POST", body: JSON.stringify({ upload_id: uploadId }) });
  if (status === 401) { endVoiceSession(); show("login"); return; }
  if (status !== 201 || !data || !data.request) {
    endVoiceSession();
    setVoiceNote((data && data.message) || "Transcription could not start.", true);
    return;
  }
  pollTranscription(data.request.id, 60); // ~90 seconds
}

function pollTranscription(id, triesLeft) {
  voiceState.pollTimer = setTimeout(async () => {
    if (!voiceState.active || voiceState.mode !== "transcribe") return;
    const { status, data } = await api("/requests/" + id);
    if (status === 401) { endVoiceSession(); show("login"); return; }
    if (status === 200 && data && data.request) {
      const r = data.request;
      if (r.status === "done") {
        let transcript = String(r.result_summary || "").trim();
        if (!transcript) {
          try {
            const a = JSON.parse(r.attachment_json || "null");
            transcript = String((a && (a.transcript || a.analysis)) || "").trim();
          } catch { /* keep empty */ }
        }
        endVoiceSession();
        if (transcript) {
          composerSetVoiceText(transcript);
          setVoiceNote("Transcript ready — check it, then tap Send.");
          $("ask-q").focus();
        } else {
          setVoiceNote("I couldn't hear words in that voice note. Tap the microphone and try again, or type instead.");
        }
        return;
      }
      if (r.status === "failed") {
        endVoiceSession();
        const why = String(r.result_summary || "").trim();
        setVoiceNote(why || "Transcription failed. You can retry it, record again, or type instead.", true);
        return;
      }
    }
    if (triesLeft > 1) { pollTranscription(id, triesLeft - 1); return; }
    endVoiceSession();
    setVoiceNote("Transcription is taking longer than usual. You can retry it, or type instead.", true);
  }, 1500);
}

$("mic-btn").addEventListener("click", () => {
  if (voiceState.active) stopVoiceInput(true);
  else startVoiceInput();
});
$("voice-stop").addEventListener("click", () => stopVoiceInput(true));
$("voice-cancel").addEventListener("click", () => stopVoiceInput(false));
if (micSupported()) $("mic-btn").classList.remove("hidden");

// --- Spoken replies -------------------------------------------------
let lastAssistantRequests = [];
let speakingRequestId = null;

function pickSpeechVoice() {
  const voices = window.speechSynthesis.getVoices() || [];
  return voices.find((v) => /^en[-_]NG/i.test(v.lang))
    || voices.find((v) => /^en[-_]GB/i.test(v.lang))
    || voices.find((v) => /^en[-_]US/i.test(v.lang))
    || voices.find((v) => /^en/i.test(v.lang))
    || null;
}

function refreshSpeakButtons() {
  document.querySelectorAll("[data-speak]").forEach((btn) => {
    const speaking = speakingRequestId !== null && Number(btn.dataset.speak) === speakingRequestId;
    btn.innerHTML = speaking ? STOP_SVG : SPEAKER_SVG;
    btn.classList.toggle("is-speaking", speaking);
    btn.setAttribute("aria-label", speaking ? "Stop reading aloud" : "Read this answer aloud");
    btn.title = speaking ? "Stop" : "Read aloud";
  });
}

function stopSpeech() {
  if (speechSupported()) { try { window.speechSynthesis.cancel(); } catch { /* idle */ } }
  speakingRequestId = null;
  refreshSpeakButtons();
}

function speakAnswer(requestId) {
  if (!speechSupported()) return;
  if (speakingRequestId === requestId) { stopSpeech(); return; }
  const r = lastAssistantRequests.find((x) => Number(x.id) === Number(requestId));
  if (!r || !r.result_summary) return;
  stopSpeech();
  const text = String(r.result_summary)
    .replace(/\[(\d+)\]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return;
  const voice = pickSpeechVoice();
  const chunks = text.match(/[^.!?]+[.!?]+["')\]]*\s*|[^.!?]+$/g) || [text];
  speakingRequestId = Number(requestId);
  refreshSpeakButtons();
  let spoken = 0;
  const speakNext = () => {
    if (speakingRequestId !== Number(requestId)) return;
    if (spoken >= chunks.length) { stopSpeech(); return; }
    const u = new SpeechSynthesisUtterance(chunks[spoken++].trim());
    if (voice) { u.voice = voice; u.lang = voice.lang; } else u.lang = "en-NG";
    u.rate = 1.0;
    u.pitch = 1.0;
    u.onend = speakNext;
    u.onerror = () => {
      if (speakingRequestId === Number(requestId)) {
        stopSpeech();
        setVoiceNote("Could not play this answer aloud on this device.");
      }
    };
    window.speechSynthesis.speak(u);
  };
  speakNext();
}

if (speechSupported()) {
  window.speechSynthesis.getVoices();
  window.speechSynthesis.addEventListener?.("voiceschanged", () => window.speechSynthesis.getVoices());
}
document.addEventListener("visibilitychange", () => { if (document.hidden) stopSpeech(); });
window.addEventListener("pagehide", stopSpeech);

$("assistant-thread").addEventListener("click", async (e) => {
  const speak = e.target.closest("[data-speak]");
  if (speak) { speakAnswer(Number(speak.dataset.speak)); return; }
  const cite = e.target.closest("[data-open-sources]");
  if (cite) {
    const wrap = document.getElementById("sources-" + cite.dataset.openSources);
    if (wrap) wrap.open = true;
    return;
  }
  const del = e.target.closest("[data-upload-delete]");
  if (del) {
    del.disabled = true;
    const { status } = await api("/uploads/" + encodeURIComponent(del.dataset.uploadDelete), { method: "DELETE" });
    if (status === 200) await loadStatus();
    else del.disabled = false;
    return;
  }
  const fb = e.target.closest("[data-feedback]");
  if (fb) {
    const row = fb.closest("[data-feedback-row]");
    const rating = Number(fb.dataset.feedback);
    if (rating === -1) {
      // Ask what was wrong first; Send (or Enter) posts it.
      row.querySelector(".feedback-note-wrap").classList.remove("hidden");
      row.querySelector(".feedback-note").focus();
      row.querySelectorAll("[data-feedback]").forEach((b) => b.classList.toggle("is-on", b === fb));
      return;
    }
    fb.disabled = true;
    const { status } = await api("/feedback", {
      method: "POST",
      body: JSON.stringify({ request_id: Number(fb.dataset.requestId), rating }),
    });
    fb.disabled = false;
    if (status === 200) {
      row.querySelectorAll("[data-feedback]").forEach((b) => b.classList.toggle("is-on", b === fb));
      row.querySelector(".feedback-thanks").classList.remove("hidden");
    }
    return;
  }
  const send = e.target.closest("[data-feedback-send]");
  if (send) {
    const row = send.closest("[data-feedback-row]");
    const note = row.querySelector(".feedback-note").value.trim();
    send.disabled = true;
    const { status } = await api("/feedback", {
      method: "POST",
      body: JSON.stringify({ request_id: Number(send.dataset.feedbackSend), rating: -1, note }),
    });
    send.disabled = false;
    if (status === 200) {
      row.querySelector(".feedback-note-wrap").classList.add("hidden");
      row.querySelector(".feedback-thanks").classList.remove("hidden");
    }
  }
});

$("assistant-thread").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.classList.contains("feedback-note")) {
    e.preventDefault();
    const row = e.target.closest("[data-feedback-row]");
    row.querySelector("[data-feedback-send]").click();
  }
});

document.querySelectorAll(".suggestion-chip").forEach((chip) => {
  chip.addEventListener("click", () => submitQuestion(chip.dataset.question));
});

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
  if (status === 201) { $("req-topic").value = ""; $("req-topic").dispatchEvent(new Event("input")); await loadStatus(); return; }
  if (status === 401) { show("login"); return; }
  showError("req-error", (data && data.message) || "Could not queue the request.");
});

$("ask-btn").addEventListener("click", () => submitQuestion($("ask-q").value));

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

// Keep the composer above the Android keyboard: the
// assistant view tracks the visual viewport height, so
// opening the keyboard shrinks the thread instead of
// covering the composer. Falls back to 100dvh in CSS.
function fitViewport() {
  const vv = window.visualViewport;
  const h = vv ? vv.height : window.innerHeight;
  document.documentElement.style.setProperty("--app-h", Math.round(h) + "px");
  const thread = $("assistant-thread");
  if (thread && thread.dataset.rendered) {
    const nearBottom = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 220;
    if (nearBottom) requestAnimationFrame(() => { thread.scrollTop = thread.scrollHeight; });
  }
}
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", fitViewport);
  window.visualViewport.addEventListener("scroll", fitViewport);
}
window.addEventListener("resize", fitViewport);
fitViewport();

// Honest connectivity: the pill reflects real online
// state; text and attachments are kept while offline.
window.addEventListener("offline", () => setConn("offline", false));
window.addEventListener("online", () => { setConn("connected", true); loadStatus(); });

autoGrowAsk();
init();
