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

  const researchRequests = (data.requests || []).filter((r) => r.request_type !== "assistant");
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

function phaseText(r) {
  if (r.status === "pending") {
    if (r.attempts && r.attempts > 0) return `Retrying… (attempt ${r.attempts} of 3)`;
    return "Queued — NEXORA is on it…";
  }
  if (r.status === "running") {
    if (r.phase === "collecting") return "Collecting sources…";
    if (r.phase === "looking") {
      const a = attachmentOf(r);
      return a && a.kind === "video" ? "Watching your video…" : "Looking at your picture…";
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

function renderFeedback(r) {
  if (r.status !== "done") return "";
  const rated = Number(r.feedback_rating || 0);
  return `<div class="feedback-row" data-feedback-row="${r.id}">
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
  input.style.height = Math.max(40, Math.min(input.scrollHeight, 132)) + "px";
}
$("ask-q").addEventListener("input", autoGrowAsk);
$("ask-q").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("ask-btn").click();
  }
});

// --- Attachments ---------------------------------------------------
// One picture (<=10 MB) or video (<=50 MB) per message. The
// file uploads first (with progress), then the question is
// sent with its upload_id. Type and size are re-checked by
// the server from the file bytes.
let pendingAttachment = null; // {file, kind, objectUrl}

function fmtSize(n) {
  if (n >= 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + " MB";
  return Math.max(1, Math.round(n / 1024)) + " KB";
}

function clearAttachment() {
  if (pendingAttachment) URL.revokeObjectURL(pendingAttachment.objectUrl);
  pendingAttachment = null;
  $("attach-input").value = "";
  $("attach-preview").classList.add("hidden");
  $("attach-preview").innerHTML = "";
}

function renderAttachmentPreview(progress) {
  const box = $("attach-preview");
  if (!pendingAttachment) { box.classList.add("hidden"); box.innerHTML = ""; return; }
  const { file, kind, objectUrl } = pendingAttachment;
  const media = kind === "video"
    ? `<video src="${objectUrl}" muted playsinline preload="metadata"></video>`
    : `<img src="${objectUrl}" alt="">`;
  box.innerHTML = `<div class="attach-card">${media}
    <div class="attach-meta"><b>${esc(file.name)}</b><span>${kind === "video" ? "Video" : "Picture"} · ${fmtSize(file.size)}${progress != null ? " · uploading " + progress + "%" : ""}</span>
    ${progress != null ? `<div class="attach-progress"><i style="width:${progress}%"></i></div>` : ""}</div>
    <button type="button" class="attach-remove" id="attach-remove" aria-label="Remove attachment">×</button></div>`;
  box.classList.remove("hidden");
  $("attach-remove").addEventListener("click", clearAttachment);
}

$("attach-btn").addEventListener("click", () => $("attach-input").click());
$("attach-input").addEventListener("change", () => {
  const file = $("attach-input").files && $("attach-input").files[0];
  if (!file) return;
  hideError("ask-error");
  const kind = file.type.startsWith("video/") ? "video" : file.type.startsWith("image/") ? "image" : null;
  if (!kind) { showError("ask-error", "Only pictures and videos can be attached."); $("attach-input").value = ""; return; }
  const cap = kind === "image" ? 10 * 1024 * 1024 : 50 * 1024 * 1024;
  if (file.size > cap) {
    showError("ask-error", kind === "image" ? "Pictures must be 10 MB or smaller." : "Videos must be 50 MB or smaller.");
    $("attach-input").value = "";
    return;
  }
  clearAttachment();
  pendingAttachment = { file, kind, objectUrl: URL.createObjectURL(file) };
  renderAttachmentPreview(null);
});

function uploadAttachment() {
  return new Promise((resolve, reject) => {
    const { file } = pendingAttachment;
    const xhr = new XMLHttpRequest();
    xhr.open("POST", API + "/uploads");
    xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
    xhr.upload.addEventListener("progress", (e) => {
      if (e.lengthComputable) renderAttachmentPreview(Math.round((e.loaded / e.total) * 100));
    });
    xhr.addEventListener("load", () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* non-JSON */ }
      if (xhr.status === 201 && data && data.upload) resolve(data.upload);
      else reject(new Error((data && data.message) || "Upload failed. Please try again."));
    });
    xhr.addEventListener("error", () => reject(new Error("Upload failed. Check your connection and try again.")));
    xhr.send(file);
  });
}

async function submitQuestion(rawQuestion) {
  hideError("ask-error");
  const question = String(rawQuestion || "").trim();
  if (!pendingAttachment && question.length < 3) { showError("ask-error", "Enter a question of at least 3 characters."); return; }
  $("ask-btn").disabled = true;
  let uploadId = null;
  if (pendingAttachment) {
    try {
      const upload = await uploadAttachment();
      uploadId = upload.id;
    } catch (err) {
      $("ask-btn").disabled = false;
      renderAttachmentPreview(null);
      showError("ask-error", err.message || "Upload failed. Please try again.");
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
  showError("ask-error", (data && data.message) || "Could not send the question.");
}

$("assistant-thread").addEventListener("click", async (e) => {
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
autoGrowAsk();
init();
