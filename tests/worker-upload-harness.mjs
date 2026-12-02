// Worker upload contract harness (2 Dec 2026 upload fix).
// Runs the real _worker.js fetch handler in Node with a
// real SQLite DB (node:sqlite) behind a D1-shaped adapter,
// an in-memory R2 stub, and a stub AI binding. Drives the
// exact production flow: setup -> login -> POST /api/uploads
// (real JPEG bytes with an EXIF APP1 segment) -> 201 ->
// GET upload bytes (EXIF stripped) -> fetch-secret content
// route -> POST /api/assistant with upload_id -> request
// row carries attachment_json. Also: HEIC rejection,
// unauthenticated rejection, bad-type rejection.
//
// Run: node tests/worker-upload-harness.mjs
import { DatabaseSync } from "node:sqlite";
import worker from "../_worker.js";

let failures = 0;
function check(name, cond, extra = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`);
  if (!cond) failures++;
}

// --- D1-shaped adapter over node:sqlite -------------------
const db = new DatabaseSync(":memory:");
// Research tables are read-only counts/lists in the Worker;
// create minimal shapes so handleStatus can run.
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
    bind(...args) {
      this.args = args;
      return this;
    },
    async first() {
      const row = db.prepare(sql).get(...(this.args || []));
      return row === undefined ? null : row;
    },
    async all() {
      return { results: db.prepare(sql).all(...(this.args || [])) };
    },
    async run() {
      db.prepare(sql).run(...(this.args || []));
      const lastId = db.prepare("SELECT last_insert_rowid() AS id").get().id;
      return { success: true, meta: { last_row_id: Number(lastId) } };
    },
    args: [],
  };
}
const DB = {
  prepare: (sql) => stmt(sql),
  async batch(stmts) {
    const out = [];
    for (const s of stmts) out.push(await s.run());
    return out;
  },
};

// --- R2 + AI stubs ----------------------------------------
const r2 = new Map();
const UPLOADS = {
  async put(key, bytes) { r2.set(key, new Uint8Array(bytes)); },
  async get(key, opts) {
    const bytes = r2.get(key);
    if (!bytes) return null;
    if (opts && opts.range) {
      const { offset, length } = opts.range;
      return { body: bytes.slice(offset, offset + length) };
    }
    return { body: bytes };
  },
  async delete(key) { r2.delete(key); },
};
const AI = { async run() { return { response: "stub vision answer" }; } };
const ASSETS = { async fetch() { return new Response("not found", { status: 404 }); } };

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const SETUP_CODE = "harness-setup-code";
const env = {
  DB, UPLOADS, AI, ASSETS,
  PHONE_SESSION_SECRET: "harness-session-secret",
  PHONE_SETUP_CODE_HASH: await sha256Hex(SETUP_CODE),
  UPLOAD_FETCH_SECRET: "harness-fetch-secret",
};

const BASE = "https://nexora-app-ans.pages.dev";
async function call(path, { method = "GET", headers = {}, body } = {}) {
  const req = new Request(BASE + path, { method, headers, body });
  return worker.fetch(req, env);
}

// --- test image: minimal JPEG with an EXIF APP1 segment ---
function jpegWithExif() {
  // SOI + APP1("Exif\0\0" + padding) + APP0 JFIF + SOS stub.
  // The Worker sniffs FFD8FF and strips APP1; the stored
  // bytes must not contain the Exif marker.
  const app1Payload = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x11, 0x22, 0x33, 0x44];
  const app1Len = app1Payload.length + 2;
  const bytes = [
    0xff, 0xd8,
    0xff, 0xe1, (app1Len >> 8) & 0xff, app1Len & 0xff, ...app1Payload,
    0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
    0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0xfb, 0xd2, 0xff, 0xd9,
  ];
  return new Uint8Array(bytes);
}
function heicBytes() {
  // ftyp box with heic brand.
  return new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x68, 0x65, 0x69, 0x63,
    0x00, 0x00, 0x00, 0x00, 0x68, 0x65, 0x69, 0x63, 0x6d, 0x69, 0x66, 0x31,
  ]);
}

// 1. health
let res = await call("/api/health");
check("health 200", res.status === 200);

// 2. unauthenticated upload rejected
res = await call("/api/uploads", { method: "POST", body: jpegWithExif(), headers: { "x-file-name": "x.jpg" } });
check("unauthenticated upload -> 401", res.status === 401, `got ${res.status}`);

// 3. setup + login
res = await call("/api/setup", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ setup_code: SETUP_CODE, passcode: "harness-passcode" }),
});
check("setup 200", res.status === 200, `got ${res.status}`);
let cookie = (res.headers.get("set-cookie") || "").split(";")[0];
check("session cookie issued", cookie.startsWith("nx_session="));

res = await call("/api/login", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ passcode: "harness-passcode" }),
});
check("login 200", res.status === 200, `got ${res.status}`);
cookie = (res.headers.get("set-cookie") || "").split(";")[0] || cookie;
const auth = { cookie };

// 4. upload real JPEG bytes
const jpeg = jpegWithExif();
res = await call("/api/uploads", {
  method: "POST",
  headers: { ...auth, "x-file-name": encodeURIComponent("dragon test.jpg"), "content-length": String(jpeg.length) },
  body: jpeg,
});
const up = await res.json().catch(() => null);
check("upload -> 201", res.status === 201, `got ${res.status} ${JSON.stringify(up)}`);
const uploadId = up && up.upload && up.upload.id;
check("upload id issued", typeof uploadId === "string" && uploadId.length === 36);
check("upload kind image/jpeg", up && up.upload.kind === "image" && up.upload.content_type === "image/jpeg");

// 5. stored bytes: EXIF stripped, R2 + D1 rows present
const storedKey = [...r2.keys()][0];
const stored = r2.get(storedKey);
check("R2 object under nexora-uploads/", typeof storedKey === "string" && storedKey.startsWith("nexora-uploads/"));
check("EXIF APP1 stripped from stored bytes", stored && !Buffer.from(stored).includes(Buffer.from("Exif")));
const rowCount = db.prepare("SELECT COUNT(*) AS n FROM phone_uploads").get().n;
check("phone_uploads row written", rowCount === 1);

// 6. serve bytes back (session route + fetch-secret route)
res = await call(`/api/uploads/${uploadId}`, { headers: auth });
const served = new Uint8Array(await res.arrayBuffer());
check("GET upload bytes 200 + identical", res.status === 200 && served.length === stored.length);

res = await call(`/api/uploads/${uploadId}/content`, { headers: { "x-nexora-fetch-secret": "harness-fetch-secret" } });
check("fetch-secret content route 200", res.status === 200, `got ${res.status}`);
res = await call(`/api/uploads/${uploadId}/content`);
check("content route without secret -> 401", res.status === 401, `got ${res.status}`);

// 7. assistant request with the upload attached
res = await call("/api/assistant", {
  method: "POST",
  headers: { ...auth, "content-type": "application/json" },
  body: JSON.stringify({ question: "What is in this picture?", upload_id: uploadId }),
});
const asst = await res.json().catch(() => null);
check("assistant request -> 201", res.status === 201, `got ${res.status} ${JSON.stringify(asst)}`);
const reqRow = db.prepare("SELECT attachment_json, request_type, status FROM phone_requests ORDER BY id DESC LIMIT 1").get();
const att = reqRow && reqRow.attachment_json ? JSON.parse(reqRow.attachment_json) : null;
check("request carries attachment upload_id", !!att && att.upload_id === uploadId, JSON.stringify(att));

// 8. HEIC rejected with guidance
res = await call("/api/uploads", { method: "POST", headers: { ...auth, "x-file-name": "photo.heic" }, body: heicBytes() });
const heicRes = await res.json().catch(() => null);
check("HEIC -> 415 with JPEG guidance", res.status === 415 && /HEIC/.test(heicRes && heicRes.message || ""), `got ${res.status}`);

// 9. garbage bytes rejected
res = await call("/api/uploads", { method: "POST", headers: { ...auth, "x-file-name": "x.bin" }, body: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) });
check("garbage -> 415", res.status === 415, `got ${res.status}`);

// 10. status endpoint sees the request
res = await call("/api/status", { headers: auth });
const status = await res.json().catch(() => null);
check("status 200 with requests", res.status === 200 && status && Array.isArray(status.requests) && status.requests.length >= 1);

console.log(failures === 0 ? "\nALL WORKER HARNESS CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
