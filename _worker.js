// NEXORA phone console API — Advanced Mode worker for the nexora-app Pages project.
// Routes /api/* to the console API; everything else falls through to static assets.
// Auth: one-time setup code (hash in env) -> owner passcode (salted hash in D1) -> HMAC session cookie.
// No secrets in client code. D1 binding: DB. Tables phone_settings / phone_requests are
// created lazily on first authenticated use; research tables are read-only here.

const COOKIE = "nx_session";
const SESSION_DAYS = 30;
const loginAttempts = new Map(); // ip -> {count, windowStart}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...extraHeaders },
  });
}

async function sha256Hex(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function timingSafeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(secret, text) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(text));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function b64urlEncode(text) {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function b64urlDecode(text) {
  return atob(text.replace(/-/g, "+").replace(/_/g, "/"));
}

async function makeSession(env) {
  const payload = JSON.stringify({ exp: Date.now() + SESSION_DAYS * 86400 * 1000 });
  const body = b64urlEncode(payload);
  const sig = await hmacHex(env.PHONE_SESSION_SECRET, body);
  return `${body}.${sig}`;
}

async function verifySession(env, request) {
  const cookieHeader = request.headers.get("cookie") || "";
  const match = cookieHeader.match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  if (!match) return false;
  const [body, sig] = match[1].split(".");
  if (!body || !sig) return false;
  const expected = await hmacHex(env.PHONE_SESSION_SECRET, body);
  if (!timingSafeEqual(sig, expected)) return false;
  try {
    const payload = JSON.parse(b64urlDecode(body));
    return typeof payload.exp === "number" && payload.exp > Date.now();
  } catch {
    return false;
  }
}

function sessionCookie(value) {
  return `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}`;
}

function rateLimited(request) {
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  const now = Date.now();
  const rec = loginAttempts.get(ip);
  if (!rec || now - rec.windowStart > 10 * 60 * 1000) {
    loginAttempts.set(ip, { count: 1, windowStart: now });
    return false;
  }
  rec.count += 1;
  return rec.count > 10;
}

async function ensureTables(env) {
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS phone_settings (key TEXT PRIMARY KEY, value TEXT)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS phone_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, query_text TEXT NOT NULL, platform TEXT NOT NULL, request_type TEXT NOT NULL DEFAULT 'research', status TEXT NOT NULL DEFAULT 'pending', result_summary TEXT, error_category TEXT, claimed_at TEXT, finished_at TEXT, created_at TEXT NOT NULL)"),
  ]);
  // Lazy, idempotent column migration (1 Dec 2026): production's
  // table predates the poller/assistant columns, and CREATE IF
  // NOT EXISTS cannot add them. Status values stay stable:
  // pending -> running -> done | failed.
  const cols = (await env.DB.prepare("SELECT name FROM pragma_table_info('phone_requests')").all()).results.map((r) => r.name);
  const add = [];
  if (!cols.includes("request_type")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN request_type TEXT NOT NULL DEFAULT 'research'"));
  if (!cols.includes("result_summary")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN result_summary TEXT"));
  if (!cols.includes("error_category")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN error_category TEXT"));
  if (!cols.includes("claimed_at")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN claimed_at TEXT"));
  if (!cols.includes("finished_at")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN finished_at TEXT"));
  if (!cols.includes("sources_json")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN sources_json TEXT"));
  if (!cols.includes("phase")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN phase TEXT"));
  // Progress stages (2 Dec 2026 overnight sprint): the
  // engine writes honest stage boundaries while a turn
  // runs (queued/understanding_question/searching_sources/
  // reading_evidence/checking_claims/writing_answer), the
  // console renders them instead of a frozen spinner.
  if (!cols.includes("progress_stage")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN progress_stage TEXT"));
  if (!cols.includes("progress_updated_at")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN progress_updated_at TEXT"));
  // Transient-retry columns (1 Dec 2026 queue reliability):
  // attempts counts retries used; next_attempt_at is the
  // backoff gate the poller's claim query respects.
  if (!cols.includes("attempts")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0"));
  if (!cols.includes("next_attempt_at")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN next_attempt_at TEXT"));
  // Conversational upgrade (1 Dec 2026): attachment_json
  // carries {upload_id, kind, name, size, analysis} for
  // assistant turns with a picture/video attached.
  if (!cols.includes("attachment_json")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN attachment_json TEXT"));
  if (add.length) await env.DB.batch(add);
  // Uploads + personal memory tables (1 Dec 2026). Upload
  // bytes live in R2 under the nexora-uploads/ prefix;
  // nexora_memory is NEXORA's durable memory of Shina.
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS phone_uploads (id TEXT PRIMARY KEY, kind TEXT NOT NULL, content_type TEXT NOT NULL, size INTEGER NOT NULL, name TEXT, r2_key TEXT NOT NULL, created_at TEXT NOT NULL)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS nexora_memory (id INTEGER PRIMARY KEY AUTOINCREMENT, fact TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'fact', source TEXT NOT NULL DEFAULT 'conversation', created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
    // Feedback learning (1 Dec 2026): Shina's thumbs on
    // answers. Down+note becomes a correction the
    // assistant respects; up answers become exemplars.
    // This table is also the dataset for a future
    // fine-tune (phase 2).
    env.DB.prepare("CREATE TABLE IF NOT EXISTS assistant_feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, request_id INTEGER NOT NULL, rating INTEGER NOT NULL, note TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')))"),
  ]);
}

async function getSetting(env, key) {
  const row = await env.DB.prepare("SELECT value FROM phone_settings WHERE key = ?").bind(key).first();
  return row ? row.value : null;
}

async function setupDone(env) {
  try {
    return (await getSetting(env, "passcode_hash")) !== null;
  } catch {
    return false; // table may not exist yet
  }
}

async function handleHealth(env) {
  return json({ ok: true, app: "nexora-phone-console", setup_done: await setupDone(env) });
}

async function handleSetup(env, request) {
  if (rateLimited(request)) return json({ error: "too_many_attempts" }, 429);
  await ensureTables(env);
  if (await setupDone(env)) return json({ error: "setup_already_done" }, 409);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const code = String(body.setup_code || "").trim();
  const passcode = String(body.passcode || "");
  if (passcode.length < 6) return json({ error: "passcode_too_short", message: "Passcode must be at least 6 characters." }, 400);
  const codeHash = await sha256Hex(code);
  if (!timingSafeEqual(codeHash, env.PHONE_SETUP_CODE_HASH || "")) {
    return json({ error: "bad_setup_code", message: "That setup code is not correct." }, 401);
  }
  const salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const passHash = await sha256Hex(`${salt}:${passcode}`);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO phone_settings (key, value) VALUES ('passcode_salt', ?)").bind(salt),
    env.DB.prepare("INSERT INTO phone_settings (key, value) VALUES ('passcode_hash', ?)").bind(passHash),
    env.DB.prepare("INSERT INTO phone_settings (key, value) VALUES ('setup_at', ?)").bind(new Date().toISOString()),
  ]);
  const session = await makeSession(env);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(session) });
}

async function handleLogin(env, request) {
  if (rateLimited(request)) return json({ error: "too_many_attempts" }, 429);
  await ensureTables(env);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const passcode = String(body.passcode || "");
  const salt = await getSetting(env, "passcode_salt");
  const expected = await getSetting(env, "passcode_hash");
  if (!salt || !expected) return json({ error: "setup_required" }, 409);
  const actual = await sha256Hex(`${salt}:${passcode}`);
  if (!timingSafeEqual(actual, expected)) {
    return json({ error: "bad_passcode", message: "That passcode is not correct." }, 401);
  }
  const session = await makeSession(env);
  return json({ ok: true }, 200, { "set-cookie": sessionCookie(session) });
}

async function count(env, table) {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first();
  return row ? row.n : 0;
}

async function handleStatus(env) {
  await ensureTables(env);
  const [platforms, sources, runs, queries, evidence, aiRuns] = await Promise.all([
    count(env, "platforms"), count(env, "research_sources"), count(env, "research_runs"),
    count(env, "research_queries"), count(env, "research_evidence"), count(env, "ai_runs"),
  ]);
  const recentRuns = (await env.DB.prepare(
    "SELECT id, research_type, query, status, source_count, started_at, completed_at FROM research_runs ORDER BY id DESC LIMIT 10"
  ).all()).results;
  const recentQueries = (await env.DB.prepare(
    "SELECT id, query, research_type, platform, status, sources_attempted, sources_succeeded, retrieved_count, error_category, created_at FROM research_queries ORDER BY id DESC LIMIT 10"
  ).all()).results;
  const requests = (await env.DB.prepare(
    "SELECT r.id, r.query_text, r.platform, r.request_type, r.status, r.phase, r.progress_stage, r.progress_updated_at, r.result_summary, r.sources_json, r.attachment_json, r.error_category, r.created_at, r.claimed_at, r.finished_at, r.attempts, r.next_attempt_at, (SELECT f.rating FROM assistant_feedback f WHERE f.request_id = r.id ORDER BY f.id DESC LIMIT 1) AS feedback_rating FROM phone_requests r ORDER BY r.id DESC LIMIT 20"
  ).all()).results;
  // Pickup health (1 Dec 2026): the VM poller upserts a
  // heartbeat into phone_settings on every successful run.
  // Healthy = a successful run within the last 15 minutes.
  let pickup = { last_run_at: null, healthy: false, pending: 0 };
  try {
    const hb = await getSetting(env, "poller_heartbeat");
    const pendingRow = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM phone_requests WHERE status = 'pending'"
    ).first();
    let lastRunAt = null;
    if (hb) {
      try { lastRunAt = JSON.parse(hb).at || null; } catch { lastRunAt = null; }
    }
    const ageMs = lastRunAt ? Date.now() - Date.parse(lastRunAt) : null;
    pickup = {
      last_run_at: lastRunAt,
      healthy: ageMs !== null && ageMs <= 15 * 60 * 1000,
      pending: pendingRow ? pendingRow.n : 0,
    };
  } catch { /* heartbeat table/row may not exist yet */ }
  return json({
    counts: { platforms, sources, runs, queries, evidence, ai_runs: aiRuns },
    recent_runs: recentRuns,
    recent_queries: recentQueries,
    requests,
    pickup,
    posture: {
      web_research: "independent",
      youtube_evidence: "compliance_guarded",
      evidence_guard: "active",
      engine: "vm_hosted",
      request_pickup: "vm_poller",
    },
  });
}

async function handleCreateRequest(env, request) {
  await ensureTables(env);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const queryText = String(body.query_text || "").trim();
  const platform = String(body.platform || "youtube").toLowerCase();
  const requestType = String(body.request_type || "research").toLowerCase();
  if (queryText.length < 3 || queryText.length > 200) {
    return json({ error: "bad_query", message: "Research topic must be 3–200 characters." }, 400);
  }
  if (!["youtube", "facebook", "tiktok"].includes(platform)) {
    return json({ error: "bad_platform", message: "Platform must be youtube, facebook or tiktok." }, 400);
  }
  if (!["research", "assistant"].includes(requestType)) {
    return json({ error: "bad_request_type", message: "Request type must be research or assistant." }, 400);
  }
  const createdAt = new Date().toISOString();
  const res = await env.DB.prepare(
    "INSERT INTO phone_requests (query_text, platform, request_type, status, created_at) VALUES (?, ?, ?, 'pending', ?)"
  ).bind(queryText, platform, requestType, createdAt).run();
  return json({ ok: true, request: { id: res.meta.last_row_id, query_text: queryText, platform, request_type: requestType, status: "pending", created_at: createdAt } }, 201);
}

// AI Assistant (1 Dec 2026): a question becomes a phone_requests
// row with request_type='assistant'. The VM poller dispatches it
// to the assistant runner, which collects fresh sources, reasons
// over them in-session, and writes the answer to result_summary
// with the source list in sources_json. Evidence rows are never
// persisted for assistant answers (provenance guard intact).
async function handleAssistant(env, request) {
  await ensureTables(env);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const uploadId = String(body.upload_id || "").trim();
  let question = String(body.question || "").trim();
  let attachmentJson = null;
  if (uploadId) {
    const upload = await env.DB.prepare(
      "SELECT id, kind, content_type, size, name FROM phone_uploads WHERE id = ?"
    ).bind(uploadId).first();
    if (!upload) return json({ error: "bad_upload", message: "That attachment was not found. Please attach it again." }, 400);
    attachmentJson = JSON.stringify({
      upload_id: upload.id, kind: upload.kind,
      content_type: upload.content_type, size: upload.size,
      name: upload.name || "",
    });
    if (!question) question = upload.kind === "video" ? "What happens in this video?" : upload.kind === "audio" ? "What does this voice note say?" : "What do you see in this picture?";
  }
  if (question.length < 3 || question.length > 500) {
    return json({ error: "bad_question", message: "Question must be 3–500 characters." }, 400);
  }
  const createdAt = new Date().toISOString();
  const res = await env.DB.prepare(
    "INSERT INTO phone_requests (query_text, platform, request_type, status, attachment_json, created_at) VALUES (?, 'youtube', 'assistant', 'pending', ?, ?)"
  ).bind(question, attachmentJson, createdAt).run();
  return json({ ok: true, request: { id: res.meta.last_row_id, query_text: question, platform: "youtube", request_type: "assistant", status: "pending", attachment_json: attachmentJson, created_at: createdAt } }, 201);
}

// Voice notes (2 Dec 2026): the console uploads mic audio
// via /api/uploads (kind=audio), then asks for a transcript.
// The job is a phone_requests row with request_type=
// 'transcribe'; the host engine transcribes with Groq
// Whisper and writes the transcript to result_summary.
// The console polls /api/requests/:id and drops the text
// into the composer for review — never auto-sent.
async function handleTranscribe(env, request) {
  await ensureTables(env);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const uploadId = String(body.upload_id || "").trim();
  if (!uploadId) return json({ error: "bad_upload", message: "No voice note was attached." }, 400);
  const upload = await env.DB.prepare(
    "SELECT id, kind, content_type, size, name FROM phone_uploads WHERE id = ?"
  ).bind(uploadId).first();
  if (!upload) return json({ error: "bad_upload", message: "That voice note was not found. Please record it again." }, 400);
  if (upload.kind !== "audio") return json({ error: "bad_upload", message: "Only voice notes can be transcribed." }, 400);
  const attachmentJson = JSON.stringify({
    upload_id: upload.id, kind: upload.kind,
    content_type: upload.content_type, size: upload.size,
    name: upload.name || "",
  });
  const createdAt = new Date().toISOString();
  const res = await env.DB.prepare(
    "INSERT INTO phone_requests (query_text, platform, request_type, status, attachment_json, created_at) VALUES (?, 'youtube', 'transcribe', 'pending', ?, ?)"
  ).bind("Voice note transcription", attachmentJson, createdAt).run();
  return json({ ok: true, request: { id: res.meta.last_row_id, request_type: "transcribe", status: "pending", attachment_json: attachmentJson, created_at: createdAt } }, 201);
}

// --- Feedback learning (1 Dec 2026) ------------------------------
// Shina rates an answer up or down; a down vote can carry
// a "what was wrong" note. The engine reads these back as
// corrections + exemplars. One row per rating action; the
// latest rating per request wins in the console.

async function handleFeedback(env, request) {
  await ensureTables(env);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const requestId = Number(body.request_id);
  const rating = Number(body.rating);
  const note = String(body.note || "").trim().slice(0, 500);
  if (!Number.isInteger(requestId) || requestId <= 0) return json({ error: "bad_request" }, 400);
  if (rating !== 1 && rating !== -1) return json({ error: "bad_rating" }, 400);
  const row = await env.DB.prepare(
    "SELECT id FROM phone_requests WHERE id = ? AND request_type = 'assistant'"
  ).bind(requestId).first();
  if (!row) return json({ error: "not_found" }, 404);
  await env.DB.prepare(
    "INSERT INTO assistant_feedback (request_id, rating, note) VALUES (?, ?, ?)"
  ).bind(requestId, rating, note || null).run();
  return json({ ok: true, request_id: requestId, rating });
}

// --- Uploads (1 Dec 2026) ---------------------------------------
// Pictures (<=10 MB) and videos (<=50 MB) Shina attaches in
// the console. Bytes live in R2 under nexora-uploads/ (the
// UPLOADS binding points at the account's R2 bucket; the
// prefix is enforced here so the console can only ever
// reach its own objects). Type is decided by magic bytes,
// never by name; JPEG APP1 (EXIF) segments and PNG text/
// EXIF chunks are stripped before storage. The engine
// fetches bytes via /content with a shared-secret header;
// vision runs through the AI binding via /api/vision.

const UPLOAD_PREFIX = "nexora-uploads/";
const IMAGE_MAX = 10 * 1024 * 1024;
const VIDEO_MAX = 50 * 1024 * 1024;
// Voice notes (2 Dec 2026): mic recordings from the
// console. 8 MB is far beyond a 2-minute Opus note; the
// cap keeps transcription uploads small and fast.
const AUDIO_MAX = 8 * 1024 * 1024;

function sniffUpload(bytes, kindHint) {
  if (bytes.length < 12) return null;
  const b = bytes;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return { kind: "image", mime: "image/png", ext: "png" };
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46) return { kind: "image", mime: "image/gif", ext: "gif" };
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return { kind: "image", mime: "image/webp", ext: "webp" };
  // WAV: RIFF....WAVE
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x41 && b[10] === 0x56 && b[11] === 0x45) return { kind: "audio", mime: "audio/wav", ext: "wav" };
  // Ogg (Opus/Vorbis voice notes)
  if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) return { kind: "audio", mime: "audio/ogg", ext: "ogg" };
  // MP3: ID3 tag or MPEG frame sync
  if ((b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    // HEIC/HEIF and AVIF stills share the ftyp box but are
    // not videos; the vision path cannot read them, so
    // reject with guidance instead of mis-storing as MP4.
    if (["heic", "heix", "hevc", "hevx", "mif1", "mif2", "msf1", "heim", "heis"].includes(brand)) {
      return { unsupported: "HEIC photos are not supported yet. Please set your camera to JPEG (Most Compatible), or pick a JPG or PNG picture." };
    }
    if (brand === "avif" || brand === "avis") {
      return { unsupported: "AVIF pictures are not supported yet. Please pick a JPG or PNG picture." };
    }
    if (brand.startsWith("3gp")) return { kind: "video", mime: "video/3gpp", ext: "3gp" };
    // M4A/M4B brands are audio-only; a client kind hint of
    // "audio" (mic recordings) also maps MP4-family bytes
    // to audio. Magic bytes still gate the container —
    // the hint only disambiguates audio vs video.
    if (brand.startsWith("M4A") || brand.startsWith("M4B") || kindHint === "audio") return { kind: "audio", mime: "audio/mp4", ext: "m4a" };
    return brand.startsWith("qt") ? { kind: "video", mime: "video/quicktime", ext: "mov" } : { kind: "video", mime: "video/mp4", ext: "mp4" };
  }
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
    // EBML: WebM video or WebM/Opus audio — same magic.
    return kindHint === "audio"
      ? { kind: "audio", mime: "audio/webm", ext: "webm" }
      : { kind: "video", mime: "video/webm", ext: "webm" };
  }
  return null;
}

function stripJpegExif(bytes) {
  // Drop APP1 (EXIF/XMP) and COM segments; keep everything
  // else byte-identical. Malformed input returns unchanged.
  try {
    const out = [0xff, 0xd8];
    let i = 2;
    while (i + 4 <= bytes.length) {
      if (bytes[i] !== 0xff) return bytes;
      const marker = bytes[i + 1];
      if (marker === 0xda) { // SOS: rest is scan data
        for (; i < bytes.length; i++) out.push(bytes[i]);
        return new Uint8Array(out);
      }
      const len = (bytes[i + 2] << 8) + bytes[i + 3];
      if (len < 2 || i + 2 + len > bytes.length) return bytes;
      if (marker !== 0xe1 && marker !== 0xfe) {
        for (let j = i; j < i + 2 + len; j++) out.push(bytes[j]);
      }
      i += 2 + len;
    }
    return bytes;
  } catch { return bytes; }
}

function stripPngMetadata(bytes) {
  // Keep critical chunks + tRNS; drop eXIf/tEXt/iTXt/zTXt
  // and other ancillary text. Malformed input unchanged.
  try {
    const keep = new Set(["IHDR", "PLTE", "IDAT", "IEND", "tRNS", "gAMA", "cHRM", "sRGB", "iCCP"]);
    const out = [...bytes.slice(0, 8)];
    let i = 8;
    while (i + 12 <= bytes.length) {
      const len = (bytes[i] << 24) | (bytes[i + 1] << 16) | (bytes[i + 2] << 8) | bytes[i + 3];
      const type = String.fromCharCode(bytes[i + 4], bytes[i + 5], bytes[i + 6], bytes[i + 7]);
      if (len < 0 || i + 12 + len > bytes.length) return bytes;
      if (keep.has(type)) for (let j = i; j < i + 12 + len; j++) out.push(bytes[j]);
      i += 12 + len;
      if (type === "IEND") break;
    }
    return new Uint8Array(out);
  } catch { return bytes; }
}

async function handleUploadCreate(env, request) {
  await ensureTables(env);
  const declared = Number(request.headers.get("content-length") || 0);
  if (declared > VIDEO_MAX) return json({ error: "too_large", message: "Videos must be 50 MB or smaller." }, 413);
  const buf = new Uint8Array(await request.arrayBuffer());
  const kindHint = String(request.headers.get("x-upload-kind") || "").toLowerCase();
  const sniffed = sniffUpload(buf, kindHint === "audio" ? "audio" : "");
  if (!sniffed) return json({ error: "bad_type", message: "Only pictures (JPG, PNG, GIF, WebP), videos (MP4, MOV, WebM) and voice notes are supported." }, 415);
  if (sniffed.unsupported) return json({ error: "bad_type", message: sniffed.unsupported }, 415);
  const cap = sniffed.kind === "image" ? IMAGE_MAX : sniffed.kind === "audio" ? AUDIO_MAX : VIDEO_MAX;
  if (buf.length > cap) return json({ error: "too_large", message: sniffed.kind === "image" ? "Pictures must be 10 MB or smaller." : sniffed.kind === "audio" ? "Voice notes must be 8 MB or smaller." : "Videos must be 50 MB or smaller." }, 413);
  let bytes = buf;
  if (sniffed.mime === "image/jpeg") bytes = stripJpegExif(buf);
  if (sniffed.mime === "image/png") bytes = stripPngMetadata(buf);
  const id = crypto.randomUUID();
  const key = `${UPLOAD_PREFIX}${id}.${sniffed.ext}`;
  const name = String(request.headers.get("x-file-name") || "").slice(0, 120);
  await env.UPLOADS.put(key, bytes, { httpMetadata: { contentType: sniffed.mime } });
  await env.DB.prepare(
    "INSERT INTO phone_uploads (id, kind, content_type, size, name, r2_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).bind(id, sniffed.kind, sniffed.mime, bytes.length, name, key, new Date().toISOString()).run();
  return json({ ok: true, upload: { id, kind: sniffed.kind, content_type: sniffed.mime, size: bytes.length, name } }, 201);
}

async function getUploadRow(env, id) {
  await ensureTables(env);
  return env.DB.prepare("SELECT id, kind, content_type, size, name, r2_key FROM phone_uploads WHERE id = ?").bind(id).first();
}

async function serveUpload(env, request, id) {
  const row = await getUploadRow(env, id);
  if (!row || !row.r2_key.startsWith(UPLOAD_PREFIX)) return json({ error: "not_found" }, 404);
  const rangeHeader = request.headers.get("range");
  let object;
  let status = 200;
  const headers = { "content-type": row.content_type, "cache-control": "private, max-age=3600", "accept-ranges": "bytes" };
  if (rangeHeader) {
    const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Number(m[2]) : row.size - 1;
      object = await env.UPLOADS.get(row.r2_key, { range: { offset: start, length: end - start + 1 } });
      if (object) {
        status = 206;
        headers["content-range"] = `bytes ${start}-${end}/${row.size}`;
        headers["content-length"] = String(end - start + 1);
      }
    }
  }
  if (!object) object = await env.UPLOADS.get(row.r2_key);
  if (!object) return json({ error: "not_found" }, 404);
  return new Response(object.body, { status, headers });
}

async function handleUploadDelete(env, id) {
  const row = await getUploadRow(env, id);
  if (!row) return json({ error: "not_found" }, 404);
  if (row.r2_key.startsWith(UPLOAD_PREFIX)) await env.UPLOADS.delete(row.r2_key);
  await env.DB.prepare("DELETE FROM phone_uploads WHERE id = ?").bind(id).run();
  return json({ ok: true });
}

function fetchSecretOk(env, request) {
  const given = request.headers.get("x-nexora-fetch-secret") || "";
  return timingSafeEqual(given, env.UPLOAD_FETCH_SECRET || "\0");
}

async function handleVision(env, request) {
  if (!fetchSecretOk(env, request)) return json({ error: "unauthenticated" }, 401);
  let body;
  try { body = await request.json(); } catch { return json({ error: "bad_json" }, 400); }
  const imageBase64 = String(body.image_base64 || "");
  const prompt = String(body.prompt || "Describe this image.").slice(0, 1000);
  if (!imageBase64 || imageBase64.length > 8 * 1024 * 1024) return json({ error: "bad_image" }, 400);
  const model = "@cf/meta/llama-3.2-11b-vision-instruct";
  const runVision = () => env.AI.run(model, {
    messages: [{
      role: "user",
      content: [
        { type: "text", text: prompt },
        { type: "image_url", image_url: { url: `data:image/jpeg;base64,${imageBase64}` } },
      ],
    }],
    max_tokens: Math.min(Number(body.max_tokens) || 512, 1024),
  });
  try {
    let result;
    try {
      result = await runVision();
    } catch (err) {
      // Llama vision needs a one-time license agreement:
      // send "agree" once, then retry the real prompt.
      if (String(err && err.message ? err.message : err).toLowerCase().includes("agree")) {
        await env.AI.run(model, { prompt: "agree" });
        result = await runVision();
      } else throw err;
    }
    const text = String(result.response || result.description || "").trim();
    if (!text) return json({ error: "vision_empty" }, 502);
    return json({ ok: true, text });
  } catch (err) {
    return json({ error: "vision_failed", message: String(err && err.message ? err.message : err).slice(0, 200) }, 502);
  }
}

async function handleGetRequest(env, id) {
  await ensureTables(env);
  const row = await env.DB.prepare(
    "SELECT r.id, r.query_text, r.platform, r.request_type, r.status, r.phase, r.progress_stage, r.progress_updated_at, r.result_summary, r.sources_json, r.attachment_json, r.error_category, r.created_at, r.claimed_at, r.finished_at, r.attempts, r.next_attempt_at, (SELECT f.rating FROM assistant_feedback f WHERE f.request_id = r.id ORDER BY f.id DESC LIMIT 1) AS feedback_rating FROM phone_requests r WHERE r.id = ?"
  ).bind(id).first();
  if (!row) return json({ error: "not_found" }, 404);
  return json({ request: row });
}

async function handleApi(env, request, url) {
  const path = url.pathname;
  if (path === "/api/health" && request.method === "GET") return handleHealth(env);
  if (path === "/api/setup" && request.method === "POST") return handleSetup(env, request);
  if (path === "/api/login" && request.method === "POST") return handleLogin(env, request);
  if (path === "/api/status" && request.method === "GET") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleStatus(env);
  }
  if (path === "/api/requests" && request.method === "POST") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleCreateRequest(env, request);
  }
  if (path === "/api/assistant" && request.method === "POST") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleAssistant(env, request);
  }
  if (path === "/api/transcribe" && request.method === "POST") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleTranscribe(env, request);
  }
  if (path === "/api/feedback" && request.method === "POST") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleFeedback(env, request);
  }
  if (path === "/api/uploads" && request.method === "POST") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    return handleUploadCreate(env, request);
  }
  if (path === "/api/vision" && request.method === "POST") {
    return handleVision(env, request);
  }
  if (path.startsWith("/api/uploads/")) {
    const rest = path.slice("/api/uploads/".length);
    const [id, sub] = rest.split("/");
    if (!/^[0-9a-f-]{36}$/i.test(id || "")) return json({ error: "not_found" }, 404);
    if (sub === "content" && request.method === "GET") {
      if (!fetchSecretOk(env, request)) return json({ error: "unauthenticated" }, 401);
      return serveUpload(env, request, id);
    }
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    if (request.method === "GET" && !sub) return serveUpload(env, request, id);
    if (request.method === "DELETE" && !sub) return handleUploadDelete(env, id);
    return json({ error: "not_found" }, 404);
  }
  if (path.startsWith("/api/requests/") && request.method === "GET") {
    if (!(await verifySession(env, request))) return json({ error: "unauthenticated" }, 401);
    const id = Number(path.slice("/api/requests/".length));
    if (!Number.isInteger(id) || id <= 0) return json({ error: "not_found" }, 404);
    return handleGetRequest(env, id);
  }
  return json({ error: "not_found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(env, request, url);
      } catch (err) {
        return json({ error: "server_error", message: String(err && err.message ? err.message : err) }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
};
