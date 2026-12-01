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
  // Transient-retry columns (1 Dec 2026 queue reliability):
  // attempts counts retries used; next_attempt_at is the
  // backoff gate the poller's claim query respects.
  if (!cols.includes("attempts")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0"));
  if (!cols.includes("next_attempt_at")) add.push(env.DB.prepare("ALTER TABLE phone_requests ADD COLUMN next_attempt_at TEXT"));
  if (add.length) await env.DB.batch(add);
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
    "SELECT id, query_text, platform, request_type, status, phase, result_summary, sources_json, error_category, created_at, claimed_at, finished_at, attempts, next_attempt_at FROM phone_requests ORDER BY id DESC LIMIT 20"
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
  const question = String(body.question || "").trim();
  if (question.length < 3 || question.length > 500) {
    return json({ error: "bad_question", message: "Question must be 3–500 characters." }, 400);
  }
  const createdAt = new Date().toISOString();
  const res = await env.DB.prepare(
    "INSERT INTO phone_requests (query_text, platform, request_type, status, created_at) VALUES (?, 'youtube', 'assistant', 'pending', ?)"
  ).bind(question, createdAt).run();
  return json({ ok: true, request: { id: res.meta.last_row_id, query_text: question, platform: "youtube", request_type: "assistant", status: "pending", created_at: createdAt } }, 201);
}

async function handleGetRequest(env, id) {
  await ensureTables(env);
  const row = await env.DB.prepare(
    "SELECT id, query_text, platform, request_type, status, phase, result_summary, sources_json, error_category, created_at, claimed_at, finished_at, attempts, next_attempt_at FROM phone_requests WHERE id = ?"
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
