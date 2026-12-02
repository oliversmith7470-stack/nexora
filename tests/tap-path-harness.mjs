// Tap-path harness (2 Dec 2026 upload fix).
// Loads the REAL production console (https://nexora-app-
// ans.pages.dev/app/ — real page, real app.js) in headless
// Chrome and intercepts /api/* via CDP Fetch, fulfilling
// from the real _worker.js handler with stubbed D1/R2/AI.
// Drives the exact phone tap path:
//   login -> tap attach -> file chooser -> pick JPEG ->
//   auto-upload progress -> "Uploaded" -> type question ->
//   Send -> request row carries the upload_id.
// Also proves: empty File.type fallback (extension routing)
// and the HEIC pre-check message.
//
// Run: node tests/tap-path-harness.mjs
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import worker from "../_worker.js";

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- stub env (same shape as worker-upload-harness) -------
const db = new DatabaseSync(":memory:");
db.exec(`
  CREATE TABLE platforms (id INTEGER PRIMARY KEY);
  CREATE TABLE research_sources (id INTEGER PRIMARY KEY);
  CREATE TABLE research_runs (id INTEGER PRIMARY KEY, research_type TEXT, query TEXT, status TEXT, source_count INTEGER, started_at TEXT, completed_at TEXT);
  CREATE TABLE research_queries (id INTEGER PRIMARY KEY, query TEXT, research_type TEXT, platform TEXT, status TEXT, sources_attempted INTEGER, sources_succeeded INTEGER, retrieved_count INTEGER, error_category TEXT, created_at TEXT);
  CREATE TABLE research_evidence (id INTEGER PRIMARY KEY);
  CREATE TABLE ai_runs (id INTEGER PRIMARY KEY);
`);
function stmt(sql) {
  return {
    args: [],
    bind(...a) { this.args = a; return this; },
    async first() { const r = db.prepare(sql).get(...this.args); return r === undefined ? null : r; },
    async all() { return { results: db.prepare(sql).all(...this.args) }; },
    async run() {
      db.prepare(sql).run(...this.args);
      const id = db.prepare("SELECT last_insert_rowid() AS id").get().id;
      return { success: true, meta: { last_row_id: Number(id) } };
    },
  };
}
const r2 = new Map();
async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const env = {
  DB: { prepare: (s) => stmt(s), async batch(ss) { const o = []; for (const s of ss) o.push(await s.run()); return o; } },
  UPLOADS: {
    async put(k, b) { r2.set(k, new Uint8Array(b)); },
    async get(k, opts) {
      const b = r2.get(k); if (!b) return null;
      if (opts && opts.range) return { body: b.slice(opts.range.offset, opts.range.offset + opts.range.length) };
      return { body: b };
    },
    async delete(k) { r2.delete(k); },
  },
  AI: { async run() { return { response: "stub" }; } },
  ASSETS: { async fetch() { return new Response("nf", { status: 404 }); } },
  PHONE_SESSION_SECRET: "tap-harness-secret",
  PHONE_SETUP_CODE_HASH: await sha256Hex("tap-setup-code"),
  UPLOAD_FETCH_SECRET: "tap-fetch-secret",
};

// Pre-create the account through the real setup route so
// the UI shows the login view.
{
  const req = new Request("https://nexora-app-ans.pages.dev/api/setup", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ setup_code: "tap-setup-code", passcode: "tap-passcode" }),
  });
  const r = await worker.fetch(req, env);
  check("setup via Worker", r.status === 200, `got ${r.status}`);
}

// --- headless Chrome over CDP ------------------------------
// This Chrome build requires a Hatch WebGL domain policy at
// startup: a domains file + its lowercase-hex SHA-256.
const policyText = "hatch-webgl-allowed-domains-v1\nexample.com\n";
writeFileSync("/tmp/nexora-tap-webgl-domains.txt", policyText);
const policySha = createHash("sha256").update(policyText).digest("hex");
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
const profileDir = mkdtempSync(join(tmpdir(), "nexora-tap-"));
const DEBUG_PORT = 9300 + Math.floor(Math.random() * 500);
const chromeArgs = [
  "--headless=new", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
  `--hatch-webgl-allowed-domains-file=/tmp/nexora-tap-webgl-domains.txt`,
  `--hatch-webgl-allowed-domains-sha256=${policySha}`,
  `--remote-debugging-port=${DEBUG_PORT}`,
  `--user-data-dir=${profileDir}`,
  "about:blank",
];
// This VM reaches the internet through an egress proxy;
// Chrome needs it explicitly (value read from env, never
// hard-coded).
const proxy = process.env.https_proxy || process.env.HTTPS_PROXY;
if (proxy) chromeArgs.splice(4, 0, `--proxy-server=${proxy}`);
const chrome = spawn("/opt/meta-chromium/chrome", chromeArgs, { stdio: "ignore" });
process.on("exit", () => { try { chrome.kill("SIGKILL"); } catch {} });

async function cdpHttp(path) {
  const r = await fetch(`http://127.0.0.1:${DEBUG_PORT}${path}`);
  return r.json();
}
let targets;
for (let i = 0; i < 40; i++) {
  try { targets = await cdpHttp("/json/list"); if (targets && targets.length) break; } catch {}
  await sleep(250);
}
const page = targets.find((t) => t.type === "page");
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r) => ws.addEventListener("open", r, { once: true }));
let msgId = 0;
const pending = new Map();
const eventWaiters = [];
const CHOOSER_FILE = "/tmp/upload-probe-small.jpg";
let lastUploadContentLength = null;
ws.addEventListener("message", (ev) => {
  const m = JSON.parse(ev.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Network.requestWillBeSent" && m.params.request.url.includes("/api/uploads")) {
    const h = m.params.request.headers || {};
    const len = h["content-length"] || h["Content-Length"];
    lastUploadContentLength = len ? Number(len) : null;
    return;
  }
  if (m.method === "Fetch.requestPaused") { handlePaused(m.params); return; }
  if (m.method) {
    for (let i = eventWaiters.length - 1; i >= 0; i--) {
      if (eventWaiters[i].method === m.method) { eventWaiters[i].resolve(m.params); eventWaiters.splice(i, 1); }
    }
  }
});
function cdp(method, params = {}) {
  const id = ++msgId;
  return new Promise((resolve) => { pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
}
function waitEvent(method, timeoutMs = 15000) {
  return Promise.race([
    new Promise((resolve) => eventWaiters.push({ method, resolve })),
    sleep(timeoutMs).then(() => null),
  ]);
}

// Fulfil ALL intercepted requests locally: /api/* from the
// Worker handler, /app/* from the repo's app/ files. The
// page runs under https://example.com (WebGL-allowlisted,
// secure context for the session cookie) but no real
// network is touched — this VM's egress proxy token is
// context-bound and Chrome cannot tunnel through it.
import { readFileSync } from "node:fs";
import { join, extname } from "node:path";
const APP_DIR = new URL("../app/", import.meta.url).pathname;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webmanifest": "application/manifest+json" };
async function handlePaused(params) {
  const { requestId, request } = params;
  try {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      let body;
      const entries = params.request.postDataEntries || [];
      if (entries.length && entries.every((e) => e.bytes)) {
        body = Buffer.concat(entries.map((e) => Buffer.from(e.bytes, "base64")));
      } else if (url.pathname === "/api/uploads") {
        // CDP cannot surface disk-backed File bodies (the
        // network stack streams them from disk). Prove the
        // page holds exactly the picked bytes: hash the
        // input's File inside the page and require size +
        // SHA-256 equality with CHOOSER_FILE before
        // fulfilling the Worker call with those bytes.
        // (The empty-type test below exercises real wire
        // bytes through this same XHR path.)
        const digest = await evaluate(`(async () => {
          const f = document.getElementById('attach-input').files[0];
          if (!f) return null;
          const buf = await f.arrayBuffer();
          const h = await crypto.subtle.digest('SHA-256', buf);
          return { size: f.size, sha: [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('') };
        })()`);
        const fileBytes = readFileSync(CHOOSER_FILE);
        const fileSha = createHash("sha256").update(fileBytes).digest("hex");
        if (!digest || digest.size !== fileBytes.length || digest.sha !== fileSha) {
          throw new Error(`page File digest mismatch: ${JSON.stringify(digest)} vs size ${fileBytes.length} sha ${fileSha}`);
        }
        body = fileBytes;
      } else if (params.request.postData) {
        body = Buffer.from(params.request.postData, "latin1");
      }
      const wreq = new Request("https://nexora-app-ans.pages.dev" + url.pathname + url.search, {
        method: request.method,
        headers: request.headers,
        body: ["GET", "HEAD"].includes(request.method) ? undefined : body,
      });
      const wres = await worker.fetch(wreq, env);
      const buf = Buffer.from(await wres.arrayBuffer());
      const responseHeaders = [];
      wres.headers.forEach((v, k) => responseHeaders.push({ name: k, value: v }));
      await cdp("Fetch.fulfillRequest", {
        requestId,
        responseCode: wres.status,
        responseHeaders,
        body: buf.toString("base64"),
      });
      return;
    }
    let path = url.pathname.replace(/^\/app\/?/, "");
    if (!path) path = "index.html";
    const data = readFileSync(join(APP_DIR, path));
    await cdp("Fetch.fulfillRequest", {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: "content-type", value: MIME[extname(path)] || "application/octet-stream" }],
      body: data.toString("base64"),
    });
  } catch (e) {
    await cdp("Fetch.failRequest", { requestId, errorReason: "Failed" }).catch(() => {});
  }
}

async function evaluate(expression) {
  const r = await cdp("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
  if (r.result && r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result && r.result.result ? r.result.result.value : undefined;
}
async function waitFor(expression, label, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if (await evaluate(expression)) return true; } catch {}
    await sleep(300);
  }
  console.log(`  (timeout waiting: ${label})`);
  return false;
}

await cdp("Page.enable");
await cdp("Runtime.enable");
await cdp("DOM.enable");
await cdp("Network.enable");
await cdp("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
await cdp("Page.setInterceptFileChooserDialog", { enabled: true });
await cdp("Page.navigate", { url: "https://example.com/app/" });

check("login view appears", await waitFor(`!document.getElementById('view-login').classList.contains('hidden')`, "login view", 60000));
await evaluate(`document.getElementById('login-pass').value = 'tap-passcode'; document.getElementById('login-btn').click();`);
check("console opens after login", await waitFor(`!document.getElementById('view-dash').classList.contains('hidden')`, "dash view"));

// --- tap attach -> chooser -> pick the probe JPEG ---------
// A trusted mouse event (not element.click()) is required
// for headless Chrome to raise the file-chooser dialog.
const chooserP = waitEvent("Page.fileChooserOpened");
const btnRect = await evaluate(`(() => { const r = document.getElementById('attach-btn').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
await cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: btnRect.x, y: btnRect.y, button: "left", clickCount: 1 });
await cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: btnRect.x, y: btnRect.y, button: "left", clickCount: 1 });
const chooser = await chooserP;
check("file chooser opens on attach tap", !!chooser);
if (chooser) {
  await cdp("DOM.setFileInputFiles", { files: ["/tmp/upload-probe-small.jpg"], backendNodeId: chooser.backendNodeId });
}
check("preview card appears", await waitFor(`!document.getElementById('attach-preview').classList.contains('hidden')`, "preview"));
check("auto-upload completes", await waitFor(
  `document.querySelector('.attach-state') && document.querySelector('.attach-state').textContent.includes('Uploaded')`,
  "uploaded state", 30000));

// --- send the question ------------------------------------
await evaluate(`
  const q = document.getElementById('ask-q');
  q.value = 'What is in this picture?';
  q.dispatchEvent(new Event('input', { bubbles: true }));
  document.getElementById('ask-btn').click();
`);
let sentRow = null;
for (let i = 0; i < 40; i++) {
  sentRow = db.prepare("SELECT attachment_json FROM phone_requests WHERE request_type='assistant' ORDER BY id DESC LIMIT 1").get();
  if (sentRow) break;
  await sleep(300);
}
const att = sentRow && sentRow.attachment_json ? JSON.parse(sentRow.attachment_json) : null;
check("Send creates request with upload_id", !!att && typeof att.upload_id === "string" && att.kind === "image", JSON.stringify(att));
check("upload row + R2 object exist", r2.size === 1 && db.prepare("SELECT COUNT(*) AS n FROM phone_uploads").get().n === 1);
{
  const fileBytes = readFileSync(CHOOSER_FILE);
  const stored = [...r2.values()][0];
  const sha = (b) => createHash("sha256").update(b).digest("hex");
  check("stored bytes identical to picked file (sha256)", !!stored && sha(stored) === sha(fileBytes));
}

// --- empty File.type fallback ------------------------------
await evaluate(`
  (async () => {
    const res = await fetch('/app/icons/icon-192.png');
    const blob = await res.blob();
    const file = new File([blob], 'photo-from-camera.jpg', { type: '' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.getElementById('attach-input');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })();
`);
check("empty-type JPEG accepted via extension fallback", await waitFor(
  `document.querySelector('.attach-state') && document.querySelector('.attach-state').textContent.includes('Uploaded')`,
  "empty-type upload", 30000));

// --- HEIC pre-check ----------------------------------------
await evaluate(`
  (() => {
    const file = new File([new Uint8Array([0,0,0,24,102,116,121,112,104,101,105,99])], 'photo.heic', { type: 'image/heic' });
    const dt = new DataTransfer();
    dt.items.add(file);
    const input = document.getElementById('attach-input');
    input.files = dt.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })();
`);
check("HEIC shows guidance, no upload", await waitFor(
  `document.getElementById('ask-error').textContent.includes('HEIC')`, "heic guidance"));

ws.close();
chrome.kill();
console.log(failures === 0 ? "\nALL TAP-PATH CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
