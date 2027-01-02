// Slate Workspace API — Cloudflare Worker (D1 + KV/R2 Media + REST + Streamable HTTP MCP)

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB chunks (fits safely under KV 25 MiB limit & enables streaming Range reads)
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const MEDIA_SIG_TTL_SECONDS = 60 * 60 * 12; // 12 hours
const D1_IN_CHUNK = 80; // Safely below Cloudflare D1's 100 bound SQL parameter cap
const OPT_KV_KEY = "sys:d1_opt_v2";
const FTS_KV_KEY = "sys:d1_fts_v1";
const SNAP_THROTTLE_MS = 30 * 60 * 1000; // Max 1 KV snapshot write per key every 30 min (stays well under 1k KV writes/day)
const AGENT_LAST_SEEN_THROTTLE_MS = 15 * 60 * 1000; // Update agent last_seen_at in D1 at most every 15 min
const AGENT_RPM_LIMIT = 180; // Per-isolate runaway-loop guard for MCP/agent keys
const D1_QUOTA_RESET_LABEL = "00:00 UTC (5:30 AM IST)";

let d1OptStatus = "unknown"; // "unknown" | "ready" | "pending"
let d1FtsReady = false;
let d1OptInFlight = null;
let cacheEpoch = 1;
const snapLastWrite = new Map();
const agentLastSeenMap = new Map();
const agentRateMap = new Map();
const revokedTokenHashes = new Set();

function chunkArray(arr, size = D1_IN_CHUNK) {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

function isD1QuotaError(err) {
  const msg = String(err?.message || err || "").toLowerCase();
  return (
    msg.includes("exceeded d1's free tier") ||
    msg.includes("daily row read limit") ||
    msg.includes("daily row write limit") ||
    (msg.includes("d1_error") && (msg.includes("limit") || msg.includes("quota"))) ||
    msg.includes("sqlite_full")
  );
}

function bumpCacheEpoch() {
  cacheEpoch += 1;
}

function base64UrlEncode(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(b64) {
  const norm = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function signHmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret || "slate-fallback-secret"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(message));
  return hexFromBytes(new Uint8Array(sig));
}

async function issueSessionToken(secret, user) {
  const payload = {
    id: user.id,
    email: user.email,
    name: user.name,
    role: user.role,
    created_at: user.created_at || new Date().toISOString(),
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const encoded = base64UrlEncode(JSON.stringify(payload));
  const sig = await signHmacHex(secret, `slate_ses_v2:${encoded}`);
  return `v2.${encoded}.${sig}`;
}

async function verifySessionToken(secret, token) {
  if (!token || !token.startsWith("v2.")) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [, encoded, sig] = parts;
  const expected = await signHmacHex(secret, `slate_ses_v2:${encoded}`);
  if (!constantTimeEqual(sig, expected)) return null;
  try {
    const payload = JSON.parse(base64UrlDecode(encoded));
    if (!payload?.id || !payload?.email || !payload?.exp) return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return {
      id: payload.id,
      email: payload.email,
      name: payload.name,
      role: payload.role,
      created_at: payload.created_at,
    };
  } catch {
    return null;
  }
}

async function saveUserToKv(env, userObj) {
  if (!env.MEDIA_KV || !userObj?.email || !userObj?.password_hash) return;
  try {
    const email = String(userObj.email).trim().toLowerCase();
    await env.MEDIA_KV.put(
      `auth:user:${email}`,
      JSON.stringify({
        id: userObj.id,
        email,
        name: userObj.name,
        role: userObj.role,
        password_hash: userObj.password_hash,
        created_at: userObj.created_at || new Date().toISOString(),
      })
    );
  } catch {
    // non-fatal if KV write fails
  }
}

async function deleteUserFromKv(env, email) {
  if (!env.MEDIA_KV || !email) return;
  try {
    await env.MEDIA_KV.delete(`auth:user:${String(email).trim().toLowerCase()}`);
  } catch {}
}

async function saveAgentToKv(env, keyHash, agentObj) {
  if (!env.MEDIA_KV || !keyHash || !agentObj) return;
  try {
    await env.MEDIA_KV.put(`auth:agent:${keyHash}`, JSON.stringify(agentObj), {
      expirationTtl: 60 * 60 * 24 * 7,
    });
  } catch {}
}

async function deleteAgentFromKv(env, keyHash) {
  if (!env.MEDIA_KV || !keyHash) return;
  try {
    await env.MEDIA_KV.delete(`auth:agent:${keyHash}`);
  } catch {}
}

async function saveSnapshotThrottled(env, key, payload, force = false) {
  if (!env.MEDIA_KV || !key) return;
  const now = Date.now();
  const prev = snapLastWrite.get(key) || 0;
  if (!force && now - prev < SNAP_THROTTLE_MS) return;
  snapLastWrite.set(key, now);
  try {
    const serialized = JSON.stringify({ saved_at: new Date(now).toISOString(), data: payload });
    // Keep snapshots compact (<1.5 MiB) so KV writes remain fast and cheap
    if (serialized.length > 1500000) return;
    await env.MEDIA_KV.put(`snap:${key}`, serialized, { expirationTtl: 60 * 60 * 48 });
  } catch {}
}

async function loadSnapshot(env, key) {
  if (!env.MEDIA_KV || !key) return null;
  try {
    return await env.MEDIA_KV.get(`snap:${key}`, "json");
  } catch {
    return null;
  }
}

function checkAgentRateLimit(agentId) {
  const now = Date.now();
  const windowMs = 60 * 1000;
  let list = agentRateMap.get(agentId) || [];
  list = list.filter((ts) => now - ts < windowMs);
  if (list.length >= AGENT_RPM_LIMIT) {
    agentRateMap.set(agentId, list);
    return false;
  }
  list.push(now);
  agentRateMap.set(agentId, list);
  return true;
}

async function edgeCacheGet(keyPath) {
  try {
    if (typeof caches === "undefined" || !caches.default) return null;
    const req = new Request(`https://slate-cache.internal/e${cacheEpoch}${keyPath}`);
    const hit = await caches.default.match(req);
    if (!hit) return null;
    return await hit.json();
  } catch {
    return null;
  }
}

async function edgeCachePut(keyPath, data, ttlSeconds = 30) {
  try {
    if (typeof caches === "undefined" || !caches.default) return;
    const req = new Request(`https://slate-cache.internal/e${cacheEpoch}${keyPath}`);
    const res = new Response(JSON.stringify(data), {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${ttlSeconds}`,
      },
    });
    await caches.default.put(req, res);
  } catch {}
}

function degradedHeaders(savedAt = null) {
  const h = { "X-Slate-Degraded": "d1-quota" };
  if (savedAt) h["X-Slate-Snapshot-At"] = savedAt;
  return h;
}

function buildFtsQuery(raw) {
  const tokens = String(raw || "").match(/[a-zA-Z0-9]{2,}/g);
  if (!tokens || tokens.length === 0) return "";
  const unique = Array.from(new Set(tokens.slice(0, 8).map((t) => t.toLowerCase())));
  return unique.map((t) => `"${t}"*`).join(" AND ");
}

async function ensureD1Optimized(env, forceCheck = false) {
  if (!forceCheck && d1OptStatus === "ready") return true;
  if (!forceCheck && env.MEDIA_KV) {
    try {
      const [flag, ftsFlag] = await Promise.all([
        env.MEDIA_KV.get(OPT_KV_KEY),
        env.MEDIA_KV.get(FTS_KV_KEY),
      ]);
      if (flag === "1") {
        d1OptStatus = "ready";
        d1FtsReady = ftsFlag === "1";
        return true;
      }
    } catch {}
  }
  if (d1OptInFlight) return await d1OptInFlight;

  d1OptInFlight = (async () => {
    try {
      // 1. Add row_count column to databases if missing
      try {
        await env.DB.prepare(`ALTER TABLE databases ADD COLUMN row_count INTEGER NOT NULL DEFAULT 0`).run();
      } catch (e) {
        const msg = String(e?.message || e || "").toLowerCase();
        if (isD1QuotaError(e)) throw e;
        if (!msg.includes("duplicate column")) throw e;
      }

      // 2. Create row_links table & all critical indexes
      const ddlStmts = [
        `CREATE TABLE IF NOT EXISTS row_links (
           source_row_id TEXT NOT NULL,
           target_row_id TEXT NOT NULL,
           column_id TEXT NOT NULL DEFAULT '',
           PRIMARY KEY (source_row_id, target_row_id, column_id)
         )`,
        `CREATE INDEX IF NOT EXISTS idx_row_links_target ON row_links(target_row_id)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_db_pos ON rows(database_id, position DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_db_parent_pos ON rows(database_id, parent_row_id, position ASC, updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_db_parent_title ON rows(database_id, parent_row_id, title COLLATE NOCASE ASC, position ASC)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_db_parent_updated ON rows(database_id, parent_row_id, updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_parent_updated ON rows(parent_row_id, updated_at DESC)`,
        `CREATE INDEX IF NOT EXISTS idx_rows_parent ON rows(parent_row_id) WHERE parent_row_id IS NOT NULL`,
        `CREATE INDEX IF NOT EXISTS idx_rows_approval ON rows(approval_status, updated_at DESC) WHERE approval_status != 'none'`,
        `CREATE INDEX IF NOT EXISTS idx_attachments_row ON attachments(row_id, created_at ASC)`,
        `CREATE INDEX IF NOT EXISTS idx_comments_row ON comments(row_id, created_at ASC)`,
        `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash)`,
        `CREATE INDEX IF NOT EXISTS idx_agent_keys_hash ON agent_keys(key_hash)`,
      ];
      for (const sql of ddlStmts) {
        await env.DB.prepare(sql).run();
      }

      // 3. Backfill databases.row_count & install automatic triggers
      await env.DB.prepare(
        `UPDATE databases SET row_count = (
           SELECT COUNT(*) FROM rows r WHERE r.database_id = databases.id AND r.parent_row_id IS NULL
         )`
      ).run();

      const triggerStmts = [
        `DROP TRIGGER IF EXISTS trg_rows_count_ins`,
        `DROP TRIGGER IF EXISTS trg_rows_count_del`,
        `DROP TRIGGER IF EXISTS trg_rows_count_upd`,
        `CREATE TRIGGER trg_rows_count_ins AFTER INSERT ON rows
         WHEN NEW.parent_row_id IS NULL
         BEGIN
           UPDATE databases SET row_count = row_count + 1 WHERE id = NEW.database_id;
         END`,
        `CREATE TRIGGER trg_rows_count_del AFTER DELETE ON rows
         WHEN OLD.parent_row_id IS NULL
         BEGIN
           UPDATE databases SET row_count = MAX(0, row_count - 1) WHERE id = OLD.database_id;
         END`,
        `CREATE TRIGGER trg_rows_count_upd AFTER UPDATE OF database_id, parent_row_id ON rows
         BEGIN
           UPDATE databases SET row_count = MAX(0, row_count - 1)
           WHERE id = OLD.database_id AND OLD.parent_row_id IS NULL AND (NEW.database_id != OLD.database_id OR NEW.parent_row_id IS NOT NULL);
           UPDATE databases SET row_count = row_count + 1
           WHERE id = NEW.database_id AND NEW.parent_row_id IS NULL AND (NEW.database_id != OLD.database_id OR OLD.parent_row_id IS NOT NULL);
         END`,
      ];
      for (const sql of triggerStmts) {
        await env.DB.prepare(sql).run();
      }

      // 4. One-time backfill of row_links for existing relations/doc links
      const linkRowsRes = await env.DB.prepare(
        `SELECT id, properties_json FROM rows WHERE properties_json LIKE '%row_%'`
      ).all();
      const insertStmts = [];
      for (const r of linkRowsRes.results || []) {
        const pairs = collectLinkedDocPairs(safeJsonParse(r.properties_json, {}));
        for (const p of pairs) {
          insertStmts.push(
            env.DB.prepare(
              `INSERT OR IGNORE INTO row_links (source_row_id, target_row_id, column_id) VALUES (?, ?, ?)`
            ).bind(r.id, p.targetId, p.columnId)
          );
        }
      }
      for (const batch of chunkArray(insertStmts, 40)) {
        await env.DB.batch(batch);
      }

      // 5. FTS5 Full-Text Search index + triggers (turns 4,600-row LIKE scans into ~15-row lookups!)
      let ftsOk = false;
      try {
        await env.DB.prepare(
          `CREATE VIRTUAL TABLE IF NOT EXISTS rows_fts USING fts5(
             row_id UNINDEXED,
             database_id UNINDEXED,
             title,
             properties_json,
             body_text,
             tokenize='unicode61'
           )`
        ).run();
        const ftsTriggers = [
          `DROP TRIGGER IF EXISTS trg_rows_fts_ins`,
          `DROP TRIGGER IF EXISTS trg_rows_fts_del`,
          `DROP TRIGGER IF EXISTS trg_rows_fts_upd`,
          `CREATE TRIGGER trg_rows_fts_ins AFTER INSERT ON rows
           BEGIN
             INSERT INTO rows_fts(row_id, database_id, title, properties_json, body_text)
             VALUES (NEW.id, NEW.database_id, NEW.title, NEW.properties_json, CASE WHEN NEW.doc_html != '' THEN NEW.doc_html ELSE NEW.blocks_json END);
           END`,
          `CREATE TRIGGER trg_rows_fts_del AFTER DELETE ON rows
           BEGIN
             DELETE FROM rows_fts WHERE row_id = OLD.id;
           END`,
          `CREATE TRIGGER trg_rows_fts_upd AFTER UPDATE OF title, properties_json, doc_html, blocks_json, database_id ON rows
           BEGIN
             DELETE FROM rows_fts WHERE row_id = OLD.id;
             INSERT INTO rows_fts(row_id, database_id, title, properties_json, body_text)
             VALUES (NEW.id, NEW.database_id, NEW.title, NEW.properties_json, CASE WHEN NEW.doc_html != '' THEN NEW.doc_html ELSE NEW.blocks_json END);
           END`,
        ];
        for (const sql of ftsTriggers) {
          await env.DB.prepare(sql).run();
        }
        await env.DB.prepare(`DELETE FROM rows_fts`).run();
        await env.DB.prepare(
          `INSERT INTO rows_fts(row_id, database_id, title, properties_json, body_text)
           SELECT id, database_id, title, properties_json, CASE WHEN doc_html != '' THEN doc_html ELSE blocks_json END FROM rows`
        ).run();
        ftsOk = true;
      } catch (ftsErr) {
        if (isD1QuotaError(ftsErr)) throw ftsErr;
        console.error("FTS5 setup skipped:", ftsErr?.message || String(ftsErr));
      }

      // 6. Mirror all existing team users into KV for D1-independent login
      const usersRes = await env.DB.prepare(
        `SELECT id, email, name, role, password_hash, created_at FROM users`
      ).all();
      for (const u of usersRes.results || []) {
        await saveUserToKv(env, u);
      }

      d1FtsReady = ftsOk;
      if (env.MEDIA_KV) {
        await env.MEDIA_KV.put(OPT_KV_KEY, "1");
        if (ftsOk) await env.MEDIA_KV.put(FTS_KV_KEY, "1");
      }
      d1OptStatus = "ready";
      return true;
    } catch (err) {
      if (isD1QuotaError(err)) {
        d1OptStatus = "pending";
        return false;
      }
      console.error("ensureD1Optimized error:", err?.message || String(err));
      return false;
    } finally {
      d1OptInFlight = null;
    }
  })();

  return await d1OptInFlight;
}

// ─── Crypto & Helpers ────────────────────────────────────────────────────────

function hexFromBytes(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function bytesFromHex(hex) {
  const arr = new Uint8Array(hex.length / 2);
  for (let i = 0; i < arr.length; i++) {
    arr[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return arr;
}

function randomHex(byteLength = 24) {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return hexFromBytes(bytes);
}

function makeId(prefix = "id") {
  return `${prefix}_${randomHex(8)}`;
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return hexFromBytes(new Uint8Array(digest));
}

async function hashPassword(password) {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt, iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return `pbkdf2$${hexFromBytes(salt)}$${hexFromBytes(new Uint8Array(derived))}`;
}

async function verifyPassword(password, stored) {
  if (!stored || !stored.startsWith("pbkdf2$")) return false;
  const [, saltHex, expectedHex] = stored.split("$");
  if (!saltHex || !expectedHex) return false;
  const keyMaterial = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(password),
    "PBKDF2",
    false,
    ["deriveBits"]
  );
  const derived = await crypto.subtle.deriveBits(
    { name: "PBKDF2", salt: bytesFromHex(saltHex), iterations: 100000, hash: "SHA-256" },
    keyMaterial,
    256
  );
  return constantTimeEqual(hexFromBytes(new Uint8Array(derived)), expectedHex);
}

async function signMediaToken(secret, attachmentId, exp) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret || "slate-fallback-secret"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`${attachmentId}:${exp}`)
  );
  return hexFromBytes(new Uint8Array(sig)).slice(0, 32);
}

async function buildMediaUrl(env, requestUrl, attachment) {
  if (attachment.storage_backend === "external" && attachment.external_url) {
    return attachment.external_url;
  }
  const exp = Math.floor(Date.now() / 1000) + MEDIA_SIG_TTL_SECONDS;
  const sig = await signMediaToken(env.APP_SECRET, attachment.id, exp);
  const base = env.PUBLIC_WORKER_URL || new URL(requestUrl).origin;
  return `${base}/api/media/file/${attachment.id}?exp=${exp}&sig=${sig}`;
}

function inferMimeType(mimeType = "", filename = "") {
  const clean = String(mimeType || "").split(";")[0].trim().toLowerCase();
  if (clean && clean !== "application/octet-stream" && !clean.startsWith("multipart/")) {
    return clean;
  }
  const ext = (String(filename || "").toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || "";
  const map = {
    mp4: "video/mp4",
    m4v: "video/mp4",
    mov: "video/quicktime",
    webm: "video/webm",
    mkv: "video/x-matroska",
    avi: "video/x-msvideo",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    m4a: "audio/mp4",
    ogg: "audio/ogg",
    aac: "audio/aac",
    flac: "audio/flac",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    gif: "image/gif",
    webp: "image/webp",
    svg: "image/svg+xml",
    avif: "image/avif",
    pdf: "application/pdf",
  };
  return map[ext] || "application/octet-stream";
}

function stripMultipartEnvelopeIfPresent(bytes) {
  if (!bytes || bytes.length < 64 || bytes[0] !== 0x2d || bytes[1] !== 0x2d) {
    return { bytes, filename: "", mimeType: "" };
  }
  const headText = new TextDecoder("latin1").decode(bytes.subarray(0, Math.min(bytes.length, 1024)));
  const firstCrlf = headText.indexOf("\r\n");
  if (firstCrlf < 4 || firstCrlf > 120) return { bytes, filename: "", mimeType: "" };
  const boundary = headText.slice(0, firstCrlf);
  const headerEnd = headText.indexOf("\r\n\r\n", firstCrlf);
  if (headerEnd === -1) return { bytes, filename: "", mimeType: "" };
  const partHeaders = headText.slice(firstCrlf + 2, headerEnd);
  if (!/content-disposition\s*:\s*form-data/i.test(partHeaders)) {
    return { bytes, filename: "", mimeType: "" };
  }
  const fnMatch = partHeaders.match(/filename="([^"]+)"/i);
  const ctMatch = partHeaders.match(/content-type\s*:\s*([^\r\n;]+)/i);
  const bodyStart = headerEnd + 4;
  // Find closing boundary near the end of the buffer
  const tailLen = Math.min(bytes.length - bodyStart, 512);
  const tailStart = bytes.length - tailLen;
  const tailText = new TextDecoder("latin1").decode(bytes.subarray(tailStart));
  const closeMarker = `\r\n${boundary}`;
  const closePos = tailText.lastIndexOf(closeMarker);
  const bodyEnd = closePos !== -1 ? tailStart + closePos : bytes.length;
  if (bodyEnd <= bodyStart) return { bytes, filename: "", mimeType: "" };
  return {
    bytes: bytes.subarray(bodyStart, bodyEnd),
    filename: fnMatch ? fnMatch[1] : "",
    mimeType: ctMatch ? ctMatch[1].trim() : "",
  };
}

function inferMediaType(mimeType = "", filename = "") {
  const m = (mimeType || "").toLowerCase();
  const f = (filename || "").toLowerCase();
  if (m.startsWith("video/") || /\.(mp4|mov|webm|m4v|mkv|avi)$/.test(f)) return "video";
  if (m.startsWith("audio/") || /\.(mp3|wav|m4a|ogg|aac|flac)$/.test(f)) return "audio";
  if (m.startsWith("image/") || /\.(png|jpg|jpeg|gif|webp|svg|avif)$/.test(f)) return "image";
  return "file";
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Credentials": origin ? "true" : "false",
    "Access-Control-Allow-Methods": "GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type, X-Slate-Session, X-Filename, X-Mime-Type, X-Column-Id, Mcp-Session-Id",
    "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length, X-Slate-Degraded, X-Slate-Snapshot-At",
  };
}

function jsonResponse(request, data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...corsHeaders(request),
      ...extraHeaders,
    },
  });
}

function errorResponse(request, message, status = 400) {
  return jsonResponse(request, { error: message }, status);
}

function safeJsonParse(str, fallback) {
  try {
    return str ? JSON.parse(str) : fallback;
  } catch {
    return fallback;
  }
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unescapeHtml(str = "") {
  return String(str)
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function stripTags(html = "") {
  return unescapeHtml(String(html).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

function extractAttr(tag, name) {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i");
  const m = String(tag || "").match(re);
  return m ? unescapeHtml(m[1] ?? m[2] ?? m[3] ?? "") : "";
}

function extractAttachmentIdFromUrl(raw = "") {
  const s = String(raw || "").trim();
  if (!s) return "";
  const m1 = s.match(/^slate-att:\/\/([a-zA-Z0-9_-]+)/);
  if (m1) return m1[1];
  const m2 = s.match(/\/api\/media\/file\/([a-zA-Z0-9_-]+)/);
  if (m2) return m2[1];
  return "";
}

async function signAttachmentUrlById(env, requestUrl, attId) {
  const exp = Math.floor(Date.now() / 1000) + MEDIA_SIG_TTL_SECONDS;
  const sig = await signMediaToken(env.APP_SECRET, attId, exp);
  const base = env.PUBLIC_WORKER_URL || new URL(requestUrl).origin;
  return `${base}/api/media/file/${attId}?exp=${exp}&sig=${sig}`;
}

function normalizeDocHtmlForStorage(html = "") {
  if (!html || typeof html !== "string") return "";
  let out = html;

  // 1. Replace any expiring /api/media/file/<att_id>?exp=...&sig=... URLs with permanent slate-att://<att_id>
  out = out.replace(
    /(\b(?:src|poster)\s*=\s*["'])([^"']*\/api\/media\/file\/([a-zA-Z0-9_-]+)(?:\?[^"']*)?)(["'])/gi,
    (_m, pre, _fullUrl, attId, suf) => `${pre}slate-att://${attId}${suf}`
  );

  // 2. Normalize bare <figure> containing <img> (without data-type="slate-image") into slate-image figure
  out = out.replace(/<figure(?![^>]*data-type=)([^>]*)>([\s\S]*?)<\/figure>/gi, (full, _attrs, inner) => {
    const imgMatch = inner.match(/<img\b[^>]*>/i);
    if (imgMatch) {
      const src = extractAttr(imgMatch[0], "src");
      const alt = extractAttr(imgMatch[0], "alt");
      const capMatch = inner.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i);
      const caption = capMatch ? stripTags(capMatch[1]) : "";
      const attId = extractAttr(imgMatch[0], "data-attachment-id") || extractAttachmentIdFromUrl(src);
      const storedSrc = attId ? `slate-att://${attId}` : src;
      return `<figure data-type="slate-image" data-src="${escapeHtml(storedSrc)}" data-alt="${escapeHtml(alt)}" data-caption="${escapeHtml(caption)}" data-attachment-id="${escapeHtml(attId)}"><img src="${escapeHtml(storedSrc)}" alt="${escapeHtml(alt)}" />${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
    }
    const vidMatch = inner.match(/<video\b[^>]*>([\s\S]*?)<\/video>/i);
    if (vidMatch) {
      const tag = vidMatch[0];
      const srcTag = vidMatch[1]?.match(/<source\b[^>]*>/i);
      const src = extractAttr(tag, "src") || (srcTag ? extractAttr(srcTag[0], "src") : "");
      const poster = extractAttr(tag, "poster");
      const capMatch = inner.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i);
      const caption = capMatch ? stripTags(capMatch[1]) : "";
      const attId = extractAttr(tag, "data-attachment-id") || extractAttachmentIdFromUrl(src);
      const posterAttId = extractAttr(tag, "data-poster-attachment-id") || extractAttachmentIdFromUrl(poster);
      const storedSrc = attId ? `slate-att://${attId}` : src;
      const storedPoster = posterAttId ? `slate-att://${posterAttId}` : poster;
      return `<figure data-type="slate-video" data-src="${escapeHtml(storedSrc)}" data-poster="${escapeHtml(storedPoster)}" data-caption="${escapeHtml(caption)}" data-attachment-id="${escapeHtml(attId)}" data-poster-attachment-id="${escapeHtml(posterAttId)}"><video src="${escapeHtml(storedSrc)}"${storedPoster ? ` poster="${escapeHtml(storedPoster)}"` : ""} controls playsinline preload="metadata"></video>${caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : ""}</figure>`;
    }
    return full;
  });

  return out;
}

async function resignDocMedia(env, requestUrl, docHtml = "", blocks = []) {
  const attIds = new Set();
  const scanStr = (s) => {
    if (!s || typeof s !== "string") return;
    for (const m of s.matchAll(/slate-att:\/\/([a-zA-Z0-9_-]+)/g)) attIds.add(m[1]);
    for (const m of s.matchAll(/\/api\/media\/file\/([a-zA-Z0-9_-]+)/g)) attIds.add(m[1]);
    for (const m of s.matchAll(/data-(?:poster-)?attachment-id=["']([a-zA-Z0-9_-]+)["']/gi)) attIds.add(m[1]);
  };
  scanStr(docHtml);
  if (Array.isArray(blocks)) {
    for (const b of blocks) {
      if (b?.attachment_id) attIds.add(b.attachment_id);
      if (b?.poster_attachment_id) attIds.add(b.poster_attachment_id);
      if (b?.src) scanStr(b.src);
      if (b?.poster) scanStr(b.poster);
    }
  }
  if (attIds.size === 0) return { docHtml, blocks };

  const signedMap = new Map();
  await Promise.all(
    Array.from(attIds).map(async (id) => {
      signedMap.set(id, await signAttachmentUrlById(env, requestUrl, id));
    })
  );

  const replaceRefs = (str) => {
    if (!str || typeof str !== "string") return str;
    let res = str.replace(/slate-att:\/\/([a-zA-Z0-9_-]+)/g, (_m, id) => signedMap.get(id) || _m);
    res = res.replace(
      /(https?:\/\/[^"'\s<>]*)?\/api\/media\/file\/([a-zA-Z0-9_-]+)(\?[^"'\s<>]*)?/g,
      (_m, _origin, id) => signedMap.get(id) || _m
    );
    return res;
  };

  const nextHtml = replaceRefs(docHtml);
  const nextBlocks = Array.isArray(blocks)
    ? blocks.map((b) => {
        if (!b || typeof b !== "object") return b;
        const copy = { ...b };
        if (copy.attachment_id && signedMap.has(copy.attachment_id)) {
          copy.src = signedMap.get(copy.attachment_id);
        } else if (copy.src) {
          copy.src = replaceRefs(copy.src);
        }
        if (copy.poster_attachment_id && signedMap.has(copy.poster_attachment_id)) {
          copy.poster = signedMap.get(copy.poster_attachment_id);
        } else if (copy.poster) {
          copy.poster = replaceRefs(copy.poster);
        }
        return copy;
      })
    : blocks;

  return { docHtml: nextHtml, blocks: nextBlocks };
}

function inlineMdToHtml(text = "") {
  return escapeHtml(text)
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/\*(.+?)\*/g, "<em>$1</em>")
    .replace(/`([^`]+)`/g, "<code>$1</code>");
}

function blocksToHtml(blocks = []) {
  if (!Array.isArray(blocks) || blocks.length === 0) return "";
  const parts = [];
  let inUl = false;
  let inTodo = false;
  const closeLists = () => {
    if (inUl) { parts.push("</ul>"); inUl = false; }
    if (inTodo) { parts.push("</ul>"); inTodo = false; }
  };
  for (const b of blocks) {
    const t = b.type || "paragraph";
    const txt = inlineMdToHtml(b.text || "");
    if (t === "bullet") {
      if (inTodo) { parts.push("</ul>"); inTodo = false; }
      if (!inUl) { parts.push("<ul>"); inUl = true; }
      parts.push(`<li><p>${txt}</p></li>`);
    } else if (t === "todo") {
      if (inUl) { parts.push("</ul>"); inUl = false; }
      if (!inTodo) { parts.push(`<ul data-type="taskList">`); inTodo = true; }
      parts.push(`<li data-type="taskItem" data-checked="${b.checked ? "true" : "false"}"><label><input type="checkbox"${b.checked ? " checked" : ""}><span></span></label><div><p>${txt}</p></div></li>`);
    } else {
      closeLists();
      if (t === "heading1") parts.push(`<h1>${txt}</h1>`);
      else if (t === "heading2") parts.push(`<h2>${txt}</h2>`);
      else if (t === "heading3") parts.push(`<h3>${txt}</h3>`);
      else if (t === "image") {
        const attId = b.attachment_id || extractAttachmentIdFromUrl(b.src || "");
        const src = attId ? `slate-att://${attId}` : (b.src || "");
        const alt = b.alt || b.caption || "";
        const cap = b.caption || "";
        parts.push(`<figure data-type="slate-image" data-src="${escapeHtml(src)}" data-alt="${escapeHtml(alt)}" data-caption="${escapeHtml(cap)}" data-attachment-id="${escapeHtml(attId)}"><img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" />${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ""}</figure>`);
      } else if (t === "video") {
        const attId = b.attachment_id || extractAttachmentIdFromUrl(b.src || "");
        const posterAttId = b.poster_attachment_id || extractAttachmentIdFromUrl(b.poster || "");
        const src = attId ? `slate-att://${attId}` : (b.src || "");
        const poster = posterAttId ? `slate-att://${posterAttId}` : (b.poster || "");
        const cap = b.caption || "";
        parts.push(`<figure data-type="slate-video" data-src="${escapeHtml(src)}" data-poster="${escapeHtml(poster)}" data-caption="${escapeHtml(cap)}" data-attachment-id="${escapeHtml(attId)}" data-poster-attachment-id="${escapeHtml(posterAttId)}"><video src="${escapeHtml(src)}"${poster ? ` poster="${escapeHtml(poster)}"` : ""} controls playsinline preload="metadata"></video>${cap ? `<figcaption>${escapeHtml(cap)}</figcaption>` : ""}</figure>`);
      } else if (t === "callout") {
        const tone = b.tone || "note";
        parts.push(`<div data-type="callout" data-tone="${escapeHtml(tone)}"><p>${txt}</p></div>`);
      } else if (t === "toggle") {
        const summary = escapeHtml(b.summary || b.text || "Toggle section");
        const bodyHtml = Array.isArray(b.children) ? blocksToHtml(b.children) : `<p>${inlineMdToHtml(b.body || "")}</p>`;
        parts.push(`<details data-type="toggle" open><summary>${summary}</summary><div data-type="toggle-content">${bodyHtml}</div></details>`);
      } else if (t === "columns") {
        const cols = Array.isArray(b.columns) ? b.columns : [];
        const inner = cols.map((colBlocks) => `<div data-type="column">${Array.isArray(colBlocks) ? blocksToHtml(colBlocks) : `<p>${inlineMdToHtml(String(colBlocks || ""))}</p>`}</div>`).join("");
        parts.push(`<div data-type="columns">${inner}</div>`);
      } else if (t === "code") parts.push(`<pre><code>${escapeHtml(b.text || "")}</code></pre>`);
      else if (t === "divider") parts.push("<hr>");
      else if (t === "html" && b.html) parts.push(b.html);
      else parts.push(`<p>${txt}</p>`);
    }
  }
  closeLists();
  return parts.join("");
}

function htmlToBlocks(html = "") {
  if (!html || typeof html !== "string" || !html.trim()) return [];
  const blocks = [];
  const norm = normalizeDocHtmlForStorage(html);

  // Match top-level structural elements in document order
  const tokenRe = /<figure\b[^>]*>[\s\S]*?<\/figure>|<details\b[^>]*>[\s\S]*?<\/details>|<div\b[^>]*data-type=["'](?:columns|callout)["'][^>]*>[\s\S]*?<\/div>(?:\s*<\/div>)?|<pre\b[^>]*>[\s\S]*?<\/pre>|<blockquote\b[^>]*>[\s\S]*?<\/blockquote>|<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>|<li\b[^>]*>([\s\S]*?)<\/li>|<p\b[^>]*>([\s\S]*?)<\/p>|<img\b[^>]*>|<video\b[^>]*>[\s\S]*?<\/video>|<hr\s*\/?>/gi;

  let m;
  while ((m = tokenRe.exec(norm)) !== null) {
    const full = m[0];
    const lower = full.toLowerCase();

    if (lower.startsWith("<figure")) {
      const imgM = full.match(/<img\b[^>]*>/i);
      const vidM = full.match(/<video\b[^>]*>/i);
      const capM = full.match(/<figcaption[^>]*>([\s\S]*?)<\/figcaption>/i);
      const caption = capM ? stripTags(capM[1]) : extractAttr(full, "data-caption");
      if (vidM) {
        const src = extractAttr(full, "data-src") || extractAttr(vidM[0], "src");
        const poster = extractAttr(full, "data-poster") || extractAttr(vidM[0], "poster");
        const attId = extractAttr(full, "data-attachment-id") || extractAttachmentIdFromUrl(src);
        const posterAttId = extractAttr(full, "data-poster-attachment-id") || extractAttachmentIdFromUrl(poster);
        blocks.push({
          id: makeId("blk"),
          type: "video",
          src: attId ? `slate-att://${attId}` : src,
          poster: posterAttId ? `slate-att://${posterAttId}` : poster,
          caption,
          attachment_id: attId || undefined,
          poster_attachment_id: posterAttId || undefined,
        });
      } else if (imgM) {
        const src = extractAttr(full, "data-src") || extractAttr(imgM[0], "src");
        const alt = extractAttr(full, "data-alt") || extractAttr(imgM[0], "alt");
        const attId = extractAttr(full, "data-attachment-id") || extractAttachmentIdFromUrl(src);
        blocks.push({
          id: makeId("blk"),
          type: "image",
          src: attId ? `slate-att://${attId}` : src,
          alt,
          caption,
          attachment_id: attId || undefined,
        });
      }
    } else if (lower.startsWith("<img")) {
      const src = extractAttr(full, "src");
      const alt = extractAttr(full, "alt");
      const attId = extractAttr(full, "data-attachment-id") || extractAttachmentIdFromUrl(src);
      blocks.push({
        id: makeId("blk"),
        type: "image",
        src: attId ? `slate-att://${attId}` : src,
        alt,
        caption: extractAttr(full, "data-caption") || "",
        attachment_id: attId || undefined,
      });
    } else if (lower.startsWith("<video")) {
      const src = extractAttr(full, "src");
      const poster = extractAttr(full, "poster");
      const attId = extractAttr(full, "data-attachment-id") || extractAttachmentIdFromUrl(src);
      const posterAttId = extractAttr(full, "data-poster-attachment-id") || extractAttachmentIdFromUrl(poster);
      blocks.push({
        id: makeId("blk"),
        type: "video",
        src: attId ? `slate-att://${attId}` : src,
        poster: posterAttId ? `slate-att://${posterAttId}` : poster,
        caption: extractAttr(full, "data-caption") || "",
        attachment_id: attId || undefined,
        poster_attachment_id: posterAttId || undefined,
      });
    } else if (lower.startsWith("<details")) {
      const sumM = full.match(/<summary[^>]*>([\s\S]*?)<\/summary>/i);
      const summary = sumM ? stripTags(sumM[1]) : "Toggle";
      const bodyPart = full.replace(/<summary[^>]*>[\s\S]*?<\/summary>/i, "").replace(/^<details[^>]*>|<\/details>$/gi, "");
      blocks.push({ id: makeId("blk"), type: "toggle", summary, text: stripTags(bodyPart) });
    } else if (lower.startsWith("<div") && /data-type=["']callout["']/i.test(full)) {
      const tone = extractAttr(full, "data-tone") || "note";
      blocks.push({ id: makeId("blk"), type: "callout", tone, text: stripTags(full) });
    } else if (lower.startsWith("<div") && /data-type=["']columns["']/i.test(full)) {
      blocks.push({ id: makeId("blk"), type: "columns", text: stripTags(full) });
    } else if (lower.startsWith("<blockquote")) {
      const txt = stripTags(full);
      if (txt) blocks.push({ id: makeId("blk"), type: "callout", tone: "note", text: txt });
    } else if (lower.startsWith("<pre")) {
      blocks.push({ id: makeId("blk"), type: "code", text: stripTags(full) });
    } else if (lower.startsWith("<hr")) {
      blocks.push({ id: makeId("blk"), type: "divider", text: "" });
    } else if (m[1]) {
      const lvl = Number(m[1]);
      const txt = stripTags(m[2]);
      if (txt) blocks.push({ id: makeId("blk"), type: lvl === 1 ? "heading1" : lvl === 3 ? "heading3" : "heading2", text: txt });
    } else if (lower.startsWith("<li")) {
      const txt = stripTags(m[3] || "");
      if (!txt) continue;
      if (/data-type=["']taskItem["']/i.test(full)) {
        const checked = /data-checked=["']true["']/i.test(full);
        blocks.push({ id: makeId("blk"), type: "todo", checked, text: txt });
      } else {
        blocks.push({ id: makeId("blk"), type: "bullet", text: txt });
      }
    } else if (lower.startsWith("<p")) {
      // Check if paragraph wraps a bare <img>
      const imgInP = full.match(/<img\b[^>]*>/i);
      if (imgInP) {
        const src = extractAttr(imgInP[0], "src");
        const alt = extractAttr(imgInP[0], "alt");
        const attId = extractAttr(imgInP[0], "data-attachment-id") || extractAttachmentIdFromUrl(src);
        blocks.push({
          id: makeId("blk"),
          type: "image",
          src: attId ? `slate-att://${attId}` : src,
          alt,
          caption: "",
          attachment_id: attId || undefined,
        });
      }
      const txt = stripTags(m[4] || "");
      if (txt) blocks.push({ id: makeId("blk"), type: "paragraph", text: txt });
    }
  }
  return blocks;
}

function markdownToBlocks(md) {
  if (!md || typeof md !== "string") return [];
  const lines = md.split(/\r?\n/);
  const blocks = [];
  let inCode = false;
  let codeLines = [];

  for (const raw of lines) {
    const line = raw.trimEnd();
    if (line.trim().startsWith("```")) {
      if (inCode) {
        blocks.push({ id: makeId("blk"), type: "code", text: codeLines.join("\n") });
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(raw);
      continue;
    }
    const trimmed = line.trim();
    if (!trimmed) continue;

    // Video markdown: !video[caption](src) or !video[caption](src|poster)
    const vidMd = trimmed.match(/^!video\[([^\]]*)\]\(([^)\s|]+)(?:\|([^)\s]+))?\)$/);
    if (vidMd) {
      const caption = vidMd[1].trim();
      const src = vidMd[2].trim();
      const poster = (vidMd[3] || "").trim();
      const attId = extractAttachmentIdFromUrl(src);
      const posterAttId = extractAttachmentIdFromUrl(poster);
      blocks.push({
        id: makeId("blk"),
        type: "video",
        src: attId ? `slate-att://${attId}` : src,
        poster: posterAttId ? `slate-att://${posterAttId}` : poster,
        caption,
        attachment_id: attId || undefined,
        poster_attachment_id: posterAttId || undefined,
      });
      continue;
    }

    // Standard Markdown image: ![alt or caption](url "optional caption")
    const imgMd = trimmed.match(/^!\[([^\]]*)\]\(([^)\s]+)(?:\s+"([^"]*)")?\)$/);
    if (imgMd) {
      const alt = imgMd[1].trim();
      const src = imgMd[2].trim();
      const caption = (imgMd[3] || alt).trim();
      const attId = extractAttachmentIdFromUrl(src);
      blocks.push({
        id: makeId("blk"),
        type: "image",
        src: attId ? `slate-att://${attId}` : src,
        alt,
        caption,
        attachment_id: attId || undefined,
      });
      continue;
    }

    // Raw HTML <img> / <video> line in markdown
    if (/^<img\b[^>]*>$/i.test(trimmed)) {
      const src = extractAttr(trimmed, "src");
      const alt = extractAttr(trimmed, "alt");
      const attId = extractAttr(trimmed, "data-attachment-id") || extractAttachmentIdFromUrl(src);
      blocks.push({
        id: makeId("blk"),
        type: "image",
        src: attId ? `slate-att://${attId}` : src,
        alt,
        caption: extractAttr(trimmed, "data-caption") || alt,
        attachment_id: attId || undefined,
      });
      continue;
    }

    if (trimmed.startsWith("# ")) {
      blocks.push({ id: makeId("blk"), type: "heading1", text: trimmed.slice(2).trim() });
    } else if (trimmed.startsWith("### ")) {
      blocks.push({ id: makeId("blk"), type: "heading3", text: trimmed.slice(4).trim() });
    } else if (trimmed.startsWith("## ")) {
      blocks.push({ id: makeId("blk"), type: "heading2", text: trimmed.slice(3).trim() });
    } else if (/^[-*]\s+\[[ xX]\]\s+/.test(trimmed)) {
      const checked = /^[-*]\s+\[[xX]\]/.test(trimmed);
      blocks.push({
        id: makeId("blk"),
        type: "todo",
        checked,
        text: trimmed.replace(/^[-*]\s+\[[ xX]\]\s+/, "").trim(),
      });
    } else if (/^[-*]\s+/.test(trimmed)) {
      blocks.push({ id: makeId("blk"), type: "bullet", text: trimmed.replace(/^[-*]\s+/, "").trim() });
    } else if (trimmed.startsWith("> ")) {
      blocks.push({ id: makeId("blk"), type: "callout", tone: "note", text: trimmed.slice(2).trim() });
    } else if (trimmed === "---") {
      blocks.push({ id: makeId("blk"), type: "divider", text: "" });
    } else {
      blocks.push({ id: makeId("blk"), type: "paragraph", text: trimmed });
    }
  }
  if (inCode && codeLines.length) {
    blocks.push({ id: makeId("blk"), type: "code", text: codeLines.join("\n") });
  }
  return blocks;
}

// ─── Auth Helpers ────────────────────────────────────────────────────────────

async function getSessionUser(request, env) {
  const cookies = parseCookies(request.headers.get("Cookie"));
  let token = cookies.slate_session || request.headers.get("X-Slate-Session");
  if (!token) {
    const auth = request.headers.get("Authorization") || "";
    const match = auth.match(/^Bearer\s+(.+)$/i);
    if (match && !match[1].startsWith("sk_slate_")) {
      token = match[1];
    }
  }
  if (!token) return null;

  // Fast path: stateless HMAC-signed v2 session token (0 D1 reads, 0 KV reads!)
  if (token.startsWith("v2.")) {
    const tokenHash = await sha256Hex(token);
    if (revokedTokenHashes.has(tokenHash)) return null;
    return await verifySessionToken(env.APP_SECRET, token);
  }

  // Legacy DB-backed token: check KV first, then D1 (gracefully handling D1 quota)
  const tokenHash = await sha256Hex(token);
  if (revokedTokenHashes.has(tokenHash)) return null;
  if (env.MEDIA_KV) {
    try {
      const cached = await env.MEDIA_KV.get(`auth:session:${tokenHash}`, "json");
      if (cached && (!cached.expires_at || new Date(cached.expires_at).getTime() >= Date.now())) {
        return {
          id: cached.id,
          email: cached.email,
          name: cached.name,
          role: cached.role,
          created_at: cached.created_at,
        };
      }
    } catch {}
  }

  try {
    const row = await env.DB.prepare(
      `SELECT u.id, u.email, u.name, u.role, u.created_at, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    ).bind(tokenHash).first();
    if (!row) return null;
    if (new Date(row.expires_at).getTime() < Date.now()) {
      await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(tokenHash).run();
      return null;
    }
    const userObj = { id: row.id, email: row.email, name: row.name, role: row.role, created_at: row.created_at };
    if (env.MEDIA_KV) {
      try {
        await env.MEDIA_KV.put(
          `auth:session:${tokenHash}`,
          JSON.stringify({ ...userObj, expires_at: row.expires_at }),
          { expirationTtl: SESSION_TTL_SECONDS }
        );
      } catch {}
    }
    return userObj;
  } catch (err) {
    if (isD1QuotaError(err)) return null;
    throw err;
  }
}

async function getAgentFromRequest(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(sk_slate_.+)$/i);
  if (!match) return null;
  const rawKey = match[1].trim();
  const keyHash = await sha256Hex(rawKey);

  // Check KV cache first (0 D1 reads per MCP call!)
  let agent = null;
  if (env.MEDIA_KV) {
    try {
      agent = await env.MEDIA_KV.get(`auth:agent:${keyHash}`, "json");
    } catch {}
  }

  if (!agent) {
    agent = await env.DB.prepare(
      `SELECT id, name, key_prefix, permissions, last_seen_at, created_at
       FROM agent_keys WHERE key_hash = ?`
    ).bind(keyHash).first();
    if (!agent) return null;
    await saveAgentToKv(env, keyHash, agent);
  }

  // Throttle last_seen_at D1 write to at most once every 15 minutes per agent
  const now = Date.now();
  const lastWrite = agentLastSeenMap.get(agent.id) || 0;
  if (now - lastWrite >= AGENT_LAST_SEEN_THROTTLE_MS) {
    agentLastSeenMap.set(agent.id, now);
    try {
      await env.DB.prepare(
        `UPDATE agent_keys SET last_seen_at = datetime('now') WHERE id = ?`
      ).bind(agent.id).run();
    } catch {
      // non-fatal (including D1 quota)
    }
  }
  return agent;
}

async function getActor(request, env) {
  const agent = await getAgentFromRequest(request, env);
  if (agent) return { kind: "agent", id: agent.id, name: agent.name, role: "agent", agent };
  const user = await getSessionUser(request, env);
  if (user) return { kind: "user", id: user.id, name: user.name, role: user.role, user };
  return null;
}

// ─── Data Serializers ────────────────────────────────────────────────────────

function serializeDatabase(dbRow) {
  return {
    id: dbRow.id,
    title: dbRow.title,
    icon: dbRow.icon,
    description: dbRow.description,
    folder: dbRow.folder || "",
    kind: dbRow.kind || "table",
    columns: safeJsonParse(dbRow.columns_json, []),
    views: safeJsonParse(dbRow.views_json, []),
    position: dbRow.position,
    row_count: dbRow.row_count ?? undefined,
    created_at: dbRow.created_at,
    updated_at: dbRow.updated_at,
  };
}

async function serializeAttachment(env, requestUrl, att) {
  return {
    id: att.id,
    row_id: att.row_id,
    column_id: att.column_id || "",
    filename: att.filename,
    mime_type: att.mime_type,
    media_type: att.media_type,
    size_bytes: att.size_bytes,
    storage_backend: att.storage_backend,
    external_url: att.external_url,
    uploaded_by: att.uploaded_by,
    created_at: att.created_at,
    slate_ref: att.storage_backend === "external" ? (att.external_url || "") : `slate-att://${att.id}`,
    url: await buildMediaUrl(env, requestUrl, att),
  };
}

function serializeRow(row, attachments = [], commentsCount = 0) {
  const blocks = safeJsonParse(row.blocks_json, []);
  const docHtml = row.doc_html && row.doc_html.trim() ? row.doc_html : blocksToHtml(blocks);
  return {
    id: row.id,
    database_id: row.database_id,
    parent_row_id: row.parent_row_id,
    title: row.title,
    icon: row.icon,
    properties: safeJsonParse(row.properties_json, {}),
    blocks,
    doc_html: docHtml,
    approval_status: row.approval_status,
    created_by: row.created_by,
    position: row.position,
    created_at: row.created_at,
    updated_at: row.updated_at,
    attachments,
    comments_count: commentsCount,
    database_title: row.database_title ?? undefined,
    match_source: row.__match_source ?? undefined,
  };
}

function collectLinkedDocPairs(props = {}) {
  const pairs = [];
  const seen = new Set();
  if (!props || typeof props !== "object") return pairs;
  for (const [colId, val] of Object.entries(props)) {
    const items = Array.isArray(val) ? val : [val];
    for (const item of items) {
      if (typeof item === "string" && item.startsWith("row_")) {
        const key = `${colId}:${item}`;
        if (!seen.has(key)) {
          seen.add(key);
          pairs.push({ columnId: colId, targetId: item });
        }
      }
    }
  }
  return pairs;
}

function collectLinkedDocIds(props = {}) {
  return collectLinkedDocPairs(props).map((p) => p.targetId);
}

function buildSyncRowLinksStatements(env, sourceRowId, props = {}) {
  const stmts = [
    env.DB.prepare(`DELETE FROM row_links WHERE source_row_id = ?`).bind(sourceRowId),
  ];
  for (const p of collectLinkedDocPairs(props)) {
    if (p.targetId === sourceRowId) continue;
    stmts.push(
      env.DB.prepare(
        `INSERT OR IGNORE INTO row_links (source_row_id, target_row_id, column_id) VALUES (?, ?, ?)`
      ).bind(sourceRowId, p.targetId, p.columnId)
    );
  }
  return stmts;
}

async function resolveLinkedDocsMap(env, docIds) {
  const unique = Array.from(new Set(docIds));
  if (!unique.length) return {};
  const map = {};
  for (const batch of chunkArray(unique, D1_IN_CHUNK)) {
    const placeholders = batch.map(() => "?").join(",");
    const res = await env.DB.prepare(
      `SELECT r.id, r.database_id, d.title as database_title, r.title, r.icon, r.approval_status, r.updated_at
       FROM rows r LEFT JOIN databases d ON d.id = r.database_id
       WHERE r.id IN (${placeholders})`
    ).bind(...batch).all();
    for (const r of res.results || []) map[r.id] = r;
  }
  return map;
}

async function resolveBacklinks(env, rowId) {
  // Always use indexed row_links table (0-5 rows read instead of scanning all 4,600+ rows!)
  const ready = await ensureD1Optimized(env);
  if (!ready) return [];
  const res = await env.DB.prepare(
    `SELECT rl.column_id, r.id, r.database_id, r.title, r.icon, d.title as database_title, d.columns_json
     FROM row_links rl
     JOIN rows r ON r.id = rl.source_row_id
     JOIN databases d ON d.id = r.database_id
     WHERE rl.target_row_id = ? AND rl.source_row_id != ?
     ORDER BY r.updated_at DESC LIMIT 80`
  ).bind(rowId, rowId).all();
  const out = [];
  const seen = new Set();
  for (const r of res.results || []) {
    if (seen.has(r.id)) continue;
    seen.add(r.id);
    const cols = safeJsonParse(r.columns_json, []);
    const colMap = new Map(cols.map((c) => [c.id, c.name]));
    out.push({
      id: r.id,
      database_id: r.database_id,
      database_title: r.database_title,
      title: r.title,
      icon: r.icon,
      column_id: r.column_id,
      column_name: colMap.get(r.column_id) || r.column_id,
    });
  }
  return out;
}

async function enrichRows(env, requestUrl, rows, _databaseId = null) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const attRows = [];
  const cmtRows = [];
  // Always query strictly by row_id IN (...) so SQLite uses idx_attachments_row & idx_comments_row
  // instead of scanning all rows in database_id!
  for (const batch of chunkArray(ids, D1_IN_CHUNK)) {
    const placeholders = batch.map(() => "?").join(",");
    const [attRes, cmtRes] = await Promise.all([
      env.DB.prepare(
        `SELECT * FROM attachments WHERE row_id IN (${placeholders}) ORDER BY created_at ASC`
      ).bind(...batch).all(),
      env.DB.prepare(
        `SELECT row_id, COUNT(*) as cnt FROM comments WHERE row_id IN (${placeholders}) GROUP BY row_id`
      ).bind(...batch).all(),
    ]);
    if (attRes.results?.length) attRows.push(...attRes.results);
    if (cmtRes.results?.length) cmtRows.push(...cmtRes.results);
  }

  const allLinkedIds = [];
  for (const r of rows) {
    allLinkedIds.push(...collectLinkedDocIds(safeJsonParse(r.properties_json, {})));
  }
  const linkedMap = await resolveLinkedDocsMap(env, allLinkedIds);

  const attMap = new Map();
  for (const att of attRows) {
    const serialized = await serializeAttachment(env, requestUrl, att);
    if (!attMap.has(att.row_id)) attMap.set(att.row_id, []);
    attMap.get(att.row_id).push(serialized);
  }
  const cmtMap = new Map();
  for (const c of cmtRows) {
    cmtMap.set(c.row_id, Number(c.cnt));
  }
  return await Promise.all(
    rows.map(async (r) => {
      const ser = serializeRow(r, attMap.get(r.id) || [], cmtMap.get(r.id) || 0);
      if ((ser.doc_html && (ser.doc_html.includes("slate-att://") || ser.doc_html.includes("/api/media/file/"))) ||
          (ser.blocks && ser.blocks.some((b) => b.type === "image" || b.type === "video"))) {
        const resigned = await resignDocMedia(env, requestUrl, ser.doc_html, ser.blocks);
        ser.doc_html = resigned.docHtml;
        ser.blocks = resigned.blocks;
      }
      return {
        ...ser,
        linked_docs: linkedMap,
      };
    })
  );
}

async function getFullRow(env, requestUrl, rowId, opts = {}) {
  const includeBacklinks = opts.includeBacklinks !== false;
  const row = await env.DB.prepare(
    `SELECT r.*, d.title as database_title
     FROM rows r JOIN databases d ON d.id = r.database_id
     WHERE r.id = ?`
  ).bind(rowId).first();
  if (!row) return null;

  const [attRes, cmtRes, subRes, backlinks] = await Promise.all([
    env.DB.prepare(`SELECT * FROM attachments WHERE row_id = ? ORDER BY created_at ASC`).bind(rowId).all(),
    env.DB.prepare(`SELECT * FROM comments WHERE row_id = ? ORDER BY created_at ASC`).bind(rowId).all(),
    env.DB.prepare(`SELECT id, title, icon, approval_status, updated_at FROM rows WHERE parent_row_id = ? ORDER BY position ASC, created_at ASC`).bind(rowId).all(),
    includeBacklinks ? resolveBacklinks(env, rowId) : Promise.resolve([]),
  ]);

  const attachments = await Promise.all(
    (attRes.results || []).map((a) => serializeAttachment(env, requestUrl, a))
  );
  const linkedMap = await resolveLinkedDocsMap(
    env,
    collectLinkedDocIds(safeJsonParse(row.properties_json, {}))
  );
  const ser = serializeRow(row, attachments, (cmtRes.results || []).length);
  const resigned = await resignDocMedia(env, requestUrl, ser.doc_html, ser.blocks);
  ser.doc_html = resigned.docHtml;
  ser.blocks = resigned.blocks;

  return {
    ...ser,
    comments: cmtRes.results || [],
    subpages: subRes.results || [],
    linked_docs: linkedMap,
    backlinks,
  };
}

// ─── Storage Helpers (R2 if bound, else chunked KV) ──────────────────────────

async function putChunk(env, storageKey, index, bytes) {
  if (env.MEDIA_R2) {
    await env.MEDIA_R2.put(`${storageKey}:${index}`, bytes);
  } else {
    await env.MEDIA_KV.put(`${storageKey}:${index}`, bytes);
  }
}

async function getChunk(env, backend, storageKey, index) {
  if (backend === "r2" && env.MEDIA_R2) {
    const obj = await env.MEDIA_R2.get(`${storageKey}:${index}`);
    return obj ? new Uint8Array(await obj.arrayBuffer()) : null;
  }
  const buf = await env.MEDIA_KV.get(`${storageKey}:${index}`, "arrayBuffer");
  return buf ? new Uint8Array(buf) : null;
}

async function deleteStoredFile(env, att) {
  if (att.storage_backend === "external") return;
  const count = Math.max(1, Number(att.chunk_count || 1));
  for (let i = 0; i < count; i++) {
    const key = `${att.storage_key}:${i}`;
    try {
      if (att.storage_backend === "r2" && env.MEDIA_R2) {
        await env.MEDIA_R2.delete(key);
      } else if (env.MEDIA_KV) {
        await env.MEDIA_KV.delete(key);
      }
    } catch {
      // ignore missing chunk cleanup errors
    }
  }
}

async function handleServeMedia(request, env, attachmentId) {
  const url = new URL(request.url);
  const expStr = url.searchParams.get("exp");
  const sig = url.searchParams.get("sig");

  let authorized = false;
  if (expStr && sig) {
    const exp = Number(expStr);
    if (Number.isFinite(exp) && exp >= Math.floor(Date.now() / 1000)) {
      const expected = await signMediaToken(env.APP_SECRET, attachmentId, exp);
      if (constantTimeEqual(sig, expected)) authorized = true;
    }
  }
  if (!authorized) {
    const actor = await getActor(request, env);
    if (actor) authorized = true;
  }
  if (!authorized) return errorResponse(request, "Unauthorized media access", 401);

  // Cache attachment metadata in free Cloudflare Edge Cache (eliminates 10-50 D1 reads per video Range play!)
  let att = await edgeCacheGet(`/media-meta/${attachmentId}`);
  if (!att) {
    att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attachmentId).first();
    if (att) await edgeCachePut(`/media-meta/${attachmentId}`, att, 600);
  }
  if (!att) return errorResponse(request, "Media not found", 404);
  if (att.storage_backend === "external" && att.external_url) {
    return Response.redirect(att.external_url, 302);
  }

  const totalSize = Number(att.size_bytes || 0);
  const chunkSize = Number(att.chunk_size || CHUNK_SIZE);
  const rangeHeader = request.headers.get("Range");

  let start = 0;
  let end = totalSize > 0 ? totalSize - 1 : 0;
  let isPartial = false;

  if (rangeHeader && totalSize > 0) {
    const m = rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (m) {
      isPartial = true;
      start = m[1] ? parseInt(m[1], 10) : 0;
      // Cap each range slice to 8 MiB so large video streaming stays fast & memory-safe
      const requestedEnd = m[2] ? parseInt(m[2], 10) : Math.min(totalSize - 1, start + 8 * 1024 * 1024 - 1);
      end = Math.min(totalSize - 1, requestedEnd);
      if (start > end || start >= totalSize) {
        return new Response("Requested range not satisfiable", {
          status: 416,
          headers: { "Content-Range": `bytes */${totalSize}`, ...corsHeaders(request) },
        });
      }
    }
  }

  const resolvedMime = inferMimeType(att.mime_type, att.filename);

  if (totalSize === 0) {
    return new Response(request.method === "HEAD" ? null : new Uint8Array(0), {
      status: 200,
      headers: {
        "Content-Type": resolvedMime,
        "Content-Length": "0",
        "Accept-Ranges": "bytes",
        ...corsHeaders(request),
      },
    });
  }

  const outputLength = end - start + 1;
  if (request.method === "HEAD") {
    const headHeaders = {
      "Content-Type": resolvedMime,
      "Content-Length": String(outputLength),
      "Accept-Ranges": "bytes",
      "Content-Disposition": `inline; filename="${att.filename.replace(/"/g, "")}"`,
      "Cache-Control": "private, max-age=3600",
      ...corsHeaders(request),
    };
    if (isPartial) {
      headHeaders["Content-Range"] = `bytes ${start}-${end}/${totalSize}`;
    }
    return new Response(null, {
      status: isPartial ? 206 : 200,
      headers: headHeaders,
    });
  }

  const firstChunk = Math.floor(start / chunkSize);
  const lastChunk = Math.floor(end / chunkSize);
  const out = new Uint8Array(outputLength);
  let writeOffset = 0;

  for (let idx = firstChunk; idx <= lastChunk; idx++) {
    const chunk = await getChunk(env, att.storage_backend, att.storage_key, idx);
    if (!chunk) return errorResponse(request, `Missing media chunk ${idx}`, 404);
    const chunkStartByte = idx * chunkSize;
    const sliceStart = Math.max(0, start - chunkStartByte);
    const sliceEnd = Math.min(chunk.length, end - chunkStartByte + 1);
    const slice = chunk.subarray(sliceStart, sliceEnd);
    out.set(slice, writeOffset);
    writeOffset += slice.length;
  }

  const headers = {
    "Content-Type": resolvedMime,
    "Content-Length": String(writeOffset),
    "Accept-Ranges": "bytes",
    "Content-Disposition": `inline; filename="${att.filename.replace(/"/g, "")}"`,
    "Cache-Control": "private, max-age=3600",
    ...corsHeaders(request),
  };
  if (isPartial) {
    headers["Content-Range"] = `bytes ${start}-${start + writeOffset - 1}/${totalSize}`;
  }
  return new Response(out.subarray(0, writeOffset), {
    status: isPartial ? 206 : 200,
    headers,
  });
}

// ─── Domain Logic (Shared by Web UI, Agent REST & MCP) ───────────────────────

function defaultColumnsForTemplate(template = "content") {
  if (template === "ideas") {
    return [
      { id: "status", name: "Stage", type: "select", options: [
        { label: "Raw Idea", color: "gray" },
        { label: "Validating", color: "blue" },
        { label: "Ready to Script", color: "purple" },
        { label: "Approved", color: "green" },
      ]},
      { id: "owner", name: "Owner / Agent", type: "person" },
      { id: "platform", name: "Channel", type: "select", options: [
        { label: "YouTube", color: "red" },
        { label: "Reels / Shorts", color: "amber" },
        { label: "LinkedIn", color: "blue" },
        { label: "X / Twitter", color: "gray" },
      ]},
      { id: "link", name: "Reference Link", type: "url" },
    ];
  }
  if (template === "tasks") {
    return [
      { id: "status", name: "Status", type: "select", options: [
        { label: "To Do", color: "gray" },
        { label: "In Progress", color: "blue" },
        { label: "Needs Approval", color: "amber" },
        { label: "Done", color: "green" },
      ]},
      { id: "owner", name: "Assigned To", type: "person" },
      { id: "priority", name: "Priority", type: "select", options: [
        { label: "High", color: "red" },
        { label: "Medium", color: "amber" },
        { label: "Low", color: "gray" },
      ]},
      { id: "due_date", name: "Due Date", type: "date" },
      { id: "link", name: "Link", type: "url" },
    ];
  }
  return [
    { id: "status", name: "Status", type: "select", options: [
      { label: "Idea", color: "gray" },
      { label: "Agent Draft", color: "purple" },
      { label: "In Production", color: "blue" },
      { label: "Needs Approval", color: "amber" },
      { label: "Changes Requested", color: "red" },
      { label: "Approved", color: "green" },
    ]},
    { id: "owner", name: "Agent / Owner", type: "person" },
    { id: "format", name: "Format", type: "select", options: [
      { label: "YouTube Short (9:16)", color: "amber" },
      { label: "Long-Form Video", color: "blue" },
      { label: "Script", color: "purple" },
      { label: "Carousel / Post", color: "green" },
    ]},
    { id: "link", name: "Links", type: "url" },
  ];
}

function defaultViews() {
  return [
    { id: "v_table", name: "Table", type: "table" },
    { id: "v_board", name: "Board", type: "board", groupBy: "status" },
    { id: "v_list", name: "List", type: "list" },
    { id: "v_gallery", name: "Gallery", type: "gallery" },
  ];
}

async function validateAndNormalizeProperties(env, dbRow, rawProps = {}, { persistOptions = true } = {}) {
  const props = { ...(rawProps || {}) };
  if (!dbRow) return { props, columnsChanged: false, columns: [] };
  const columns = safeJsonParse(dbRow.columns_json, []);
  let columnsChanged = false;

  for (const col of columns) {
    if (!(col.id in props)) continue;
    const val = props[col.id];
    if (val === undefined || val === null) continue;

    if (col.type === "multi_select") {
      let arr = [];
      if (Array.isArray(val)) {
        arr = val.map((x) => String(x || "").trim()).filter(Boolean);
      } else if (typeof val === "string") {
        const trimmed = val.trim();
        if (trimmed) {
          arr = trimmed.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
        }
      } else {
        arr = [String(val).trim()].filter(Boolean);
      }
      const opts = Array.isArray(col.options) ? col.options : (col.options = []);
      const normalized = [];
      const seen = new Set();
      for (const item of arr) {
        const existingOpt = opts.find((o) => o.label.toLowerCase() === item.toLowerCase());
        const canonical = existingOpt ? existingOpt.label : item;
        if (!existingOpt && canonical.length <= 80 && !/[\r\n]/.test(canonical)) {
          opts.push({ label: canonical, color: PILL_PALETTE[opts.length % PILL_PALETTE.length] });
          columnsChanged = true;
        }
        if (!seen.has(canonical.toLowerCase())) {
          seen.add(canonical.toLowerCase());
          normalized.push(canonical);
        }
      }
      props[col.id] = normalized;
    } else if (col.type === "select") {
      let str = "";
      if (Array.isArray(val)) str = String(val[0] ?? "").trim();
      else str = String(val).trim();
      if (!str) {
        props[col.id] = "";
        continue;
      }
      const opts = Array.isArray(col.options) ? col.options : (col.options = []);
      const existingOpt = opts.find((o) => o.label.toLowerCase() === str.toLowerCase());
      if (existingOpt) {
        props[col.id] = existingOpt.label;
      } else {
        const looksLikeProse = str.length > 80 || /[\r\n]/.test(str) || /\.\s+[A-Z]/.test(str);
        if (opts.length > 0 && looksLikeProse) {
          const allowed = opts.slice(0, 12).map((o) => o.label).join(", ");
          throw {
            status: 400,
            message: `Invalid value for select column "${col.name}" (${col.id}): received free-form text instead of an option label. Allowed options: ${allowed}${opts.length > 12 ? " ..." : ""}`,
          };
        }
        opts.push({ label: str, color: PILL_PALETTE[opts.length % PILL_PALETTE.length] });
        columnsChanged = true;
        props[col.id] = str;
      }
    } else if (col.type === "relation" || col.type === "doc") {
      if (typeof val === "string") {
        const trimmed = val.trim();
        props[col.id] = trimmed ? trimmed.split(/[\s,]+/).filter(Boolean) : [];
      } else if (Array.isArray(val)) {
        props[col.id] = Array.from(new Set(val.map((x) => String(x || "").trim()).filter(Boolean)));
      }
    }
  }

  if (columnsChanged && persistOptions && dbRow.id) {
    await env.DB.prepare(`UPDATE databases SET columns_json = ?, updated_at = datetime('now') WHERE id = ?`)
      .bind(JSON.stringify(columns), dbRow.id)
      .run();
    dbRow.columns_json = JSON.stringify(columns);
  }
  return { props, columnsChanged, columns };
}

async function createRowDomain(env, requestUrl, databaseId, actor, body) {
  const db = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(databaseId).first();
  if (!db) throw { status: 404, message: "Table not found" };

  const id = makeId("row");
  const title = (body.title || "Untitled").trim() || "Untitled";
  const icon = body.icon || "file-text";
  const parentRowId = body.parent_row_id || null;
  const rawProps = { ...(body.properties || {}) };
  if (!rawProps.owner) rawProps.owner = actor.name;

  let approvalStatus = body.approval_status || "none";
  if (body.submit_for_approval) {
    approvalStatus = "needs_approval";
    rawProps.status = "Needs Approval";
  } else if (rawProps.status === "Needs Approval") {
    approvalStatus = "needs_approval";
  } else if (rawProps.status === "Approved") {
    approvalStatus = "approved";
  }

  const { props } = await validateAndNormalizeProperties(env, db, rawProps);

  let blocks = Array.isArray(body.blocks) ? body.blocks : [];
  let docHtml = "";
  if (typeof body.doc_html === "string" && body.doc_html.trim()) {
    docHtml = normalizeDocHtmlForStorage(body.doc_html);
    blocks = htmlToBlocks(docHtml);
  } else if (typeof body.html === "string" && body.html.trim()) {
    docHtml = normalizeDocHtmlForStorage(body.html);
    blocks = htmlToBlocks(docHtml);
  } else {
    if (!blocks.length && typeof body.markdown === "string") {
      blocks = markdownToBlocks(body.markdown);
    }
    if (!blocks.length && typeof body.script === "string") {
      blocks = markdownToBlocks(body.script);
    }
    docHtml = normalizeDocHtmlForStorage(blocksToHtml(blocks));
  }

  const maxPos = await env.DB.prepare(
    `SELECT COALESCE(MAX(position), -1) as p FROM rows WHERE database_id = ?`
  ).bind(databaseId).first();

  await env.DB.prepare(
    `INSERT INTO rows (id, database_id, parent_row_id, title, icon, properties_json, blocks_json, doc_html, approval_status, created_by, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    databaseId,
    parentRowId,
    title,
    icon,
    JSON.stringify(props),
    JSON.stringify(blocks),
    docHtml,
    approvalStatus,
    actor.name,
    Number(maxPos?.p ?? -1) + 1
  ).run();

  if (body.media_url) {
    const attId = makeId("att");
    const filename = body.media_filename || body.media_url.split("/").pop()?.split("?")[0] || "Attached Media";
    const mediaType = body.media_type || inferMediaType("", filename);
    await env.DB.prepare(
      `INSERT INTO attachments (id, row_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
       VALUES (?, ?, ?, ?, ?, 0, 'external', '', ?, ?)`
    ).bind(attId, id, filename, "application/octet-stream", mediaType, body.media_url, actor.name).run();
  }

  if (body.submit_for_approval || body.note) {
    await env.DB.prepare(
      `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
       VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(
      makeId("cmt"),
      id,
      actor.name,
      actor.kind === "agent" ? "agent" : "human",
      body.submit_for_approval ? "submitted" : "comment",
      body.note || `${actor.name} created this page and submitted it for approval.`
    ).run();
  }

  if (await ensureD1Optimized(env)) {
    const linkPairs = collectLinkedDocPairs(props);
    if (linkPairs.length > 0) {
      await env.DB.batch(buildSyncRowLinksStatements(env, id, props));
    }
  }
  bumpCacheEpoch();
  return await getFullRow(env, requestUrl, id, { includeBacklinks: false });
}

async function updateRowDomain(env, requestUrl, rowId, actor, body, opts = {}) {
  const existing = await env.DB.prepare(`SELECT * FROM rows WHERE id = ?`).bind(rowId).first();
  if (!existing) throw { status: 404, message: "Row not found" };

  const currentProps = safeJsonParse(existing.properties_json, {});
  const propsRequested = Boolean(body.properties || body.submit_for_approval);
  const mergedProps = body.properties ? { ...currentProps, ...body.properties } : currentProps;

  let nextApproval = body.approval_status ?? existing.approval_status;
  if (body.submit_for_approval) {
    nextApproval = "needs_approval";
    mergedProps.status = "Needs Approval";
  } else if (body.properties?.status === "Needs Approval") {
    nextApproval = "needs_approval";
  } else if (body.properties?.status === "Approved") {
    nextApproval = "approved";
  } else if (body.properties?.status === "Changes Requested") {
    nextApproval = "changes_requested";
  }

  // Only read databases table when properties are actually being validated!
  let nextProps = mergedProps;
  if (propsRequested) {
    const db = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(existing.database_id).first();
    const res = await validateAndNormalizeProperties(env, db, mergedProps);
    nextProps = res.props;
  }

  const nextPropsJson = propsRequested ? JSON.stringify(nextProps) : existing.properties_json;
  const propsChanged = nextPropsJson !== existing.properties_json;

  let bodyChanged = false;
  let nextBlocksJson = existing.blocks_json;
  let nextDocHtml = existing.doc_html || "";
  if (typeof body.doc_html === "string") {
    const normHtml = normalizeDocHtmlForStorage(body.doc_html);
    if (normHtml !== nextDocHtml) {
      nextDocHtml = normHtml;
      nextBlocksJson = JSON.stringify(htmlToBlocks(nextDocHtml));
      bodyChanged = true;
    }
  } else if (typeof body.html === "string") {
    const normHtml = normalizeDocHtmlForStorage(body.html);
    if (normHtml !== nextDocHtml) {
      nextDocHtml = normHtml;
      nextBlocksJson = JSON.stringify(htmlToBlocks(nextDocHtml));
      bodyChanged = true;
    }
  } else if (Array.isArray(body.blocks)) {
    const candidateJson = JSON.stringify(body.blocks);
    const candidateHtml = normalizeDocHtmlForStorage(blocksToHtml(body.blocks));
    if (candidateJson !== existing.blocks_json || candidateHtml !== nextDocHtml) {
      nextBlocksJson = candidateJson;
      nextDocHtml = candidateHtml;
      bodyChanged = true;
    }
  } else if (typeof body.markdown === "string") {
    const blks = markdownToBlocks(body.markdown);
    const candidateHtml = normalizeDocHtmlForStorage(blocksToHtml(blks));
    if (candidateHtml !== nextDocHtml) {
      nextBlocksJson = JSON.stringify(blks);
      nextDocHtml = candidateHtml;
      bodyChanged = true;
    }
  } else if (typeof body.script === "string") {
    const blks = markdownToBlocks(body.script);
    const candidateHtml = normalizeDocHtmlForStorage(blocksToHtml(blks));
    if (candidateHtml !== nextDocHtml) {
      nextBlocksJson = JSON.stringify(blks);
      nextDocHtml = candidateHtml;
      bodyChanged = true;
    }
  }

  const nextTitle = body.title !== undefined ? String(body.title) : existing.title;
  const nextIcon = body.icon !== undefined ? String(body.icon) : existing.icon;
  const nextPos = body.position !== undefined ? Number(body.position) : existing.position;

  // Build minimal partial UPDATE containing ONLY changed columns (avoids FTS/blob churn & skips no-op writes!)
  const sets = [];
  const binds = [];
  if (nextTitle !== existing.title) {
    sets.push(`title = ?`);
    binds.push(nextTitle);
  }
  if (nextIcon !== existing.icon) {
    sets.push(`icon = ?`);
    binds.push(nextIcon);
  }
  if (propsChanged) {
    sets.push(`properties_json = ?`);
    binds.push(nextPropsJson);
  }
  if (bodyChanged) {
    sets.push(`blocks_json = ?`, `doc_html = ?`);
    binds.push(nextBlocksJson, nextDocHtml);
  }
  if (nextApproval !== existing.approval_status) {
    sets.push(`approval_status = ?`);
    binds.push(nextApproval);
  }
  if (nextPos !== existing.position) {
    sets.push(`position = ?`);
    binds.push(nextPos);
  }

  const nowIso = new Date().toISOString();
  if (sets.length > 0) {
    sets.push(`updated_at = datetime('now')`);
    await env.DB.prepare(`UPDATE rows SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, rowId).run();
    bumpCacheEpoch();
  }

  // Only rewrite row_links if the set of linked row_* IDs actually changed!
  if (propsChanged && (await ensureD1Optimized(env))) {
    const oldLinkKey = collectLinkedDocPairs(currentProps)
      .map((p) => `${p.columnId}:${p.targetId}`)
      .sort()
      .join(",");
    const newLinkKey = collectLinkedDocPairs(nextProps)
      .map((p) => `${p.columnId}:${p.targetId}`)
      .sort()
      .join(",");
    if (oldLinkKey !== newLinkKey) {
      await env.DB.batch(buildSyncRowLinksStatements(env, rowId, nextProps));
    }
  }

  if (body.submit_for_approval) {
    await env.DB.prepare(
      `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
       VALUES (?, ?, ?, ?, 'submitted', ?)`
    ).bind(
      makeId("cmt"),
      rowId,
      actor.name,
      actor.kind === "agent" ? "agent" : "human",
      body.note || `${actor.name} updated this item and marked it ready for approval.`
    ).run();
    bumpCacheEpoch();
  }

  // Minimal response mode (for TableView/BoardView inline cell edits): 0 extra D1 SELECTs!
  if (opts.minimal) {
    const mergedRow = {
      ...existing,
      title: nextTitle,
      icon: nextIcon,
      properties_json: nextPropsJson,
      blocks_json: nextBlocksJson,
      doc_html: nextDocHtml,
      approval_status: nextApproval,
      position: nextPos,
      updated_at: sets.length > 0 ? nowIso : existing.updated_at,
    };
    const ser = serializeRow(mergedRow, undefined, undefined);
    const linkedIds = collectLinkedDocIds(nextProps);
    const linked_docs = linkedIds.length ? await resolveLinkedDocsMap(env, linkedIds) : {};
    return {
      ...ser,
      attachments: undefined,
      comments_count: undefined,
      linked_docs,
    };
  }

  return await getFullRow(env, requestUrl, rowId, {
    includeBacklinks: opts.includeBacklinks !== false,
  });
}

async function updateRowsBatchDomain(env, actor, updates) {
  if (!Array.isArray(updates) || updates.length === 0) {
    throw { status: 400, message: "updates must be a non-empty array of { row_id, ... } objects" };
  }
  if (updates.length > 100) {
    throw { status: 400, message: "Maximum 100 rows per update_rows_batch call" };
  }
  const optReady = await ensureD1Optimized(env);
  const rowIds = Array.from(
    new Set(updates.map((u) => String(u?.row_id || u?.id || "").trim()).filter(Boolean))
  );
  if (!rowIds.length) throw { status: 400, message: "Each update item requires row_id" };

  // Fetch all target rows in 1-2 chunked queries
  const existingMap = new Map();
  const dbIds = new Set();
  for (const batch of chunkArray(rowIds, D1_IN_CHUNK)) {
    const placeholders = batch.map(() => "?").join(",");
    const res = await env.DB.prepare(`SELECT * FROM rows WHERE id IN (${placeholders})`).bind(...batch).all();
    for (const r of res.results || []) {
      existingMap.set(r.id, r);
      dbIds.add(r.database_id);
    }
  }

  // Fetch referenced databases once
  const dbMap = new Map();
  const dbIdList = Array.from(dbIds);
  for (const batch of chunkArray(dbIdList, D1_IN_CHUNK)) {
    const placeholders = batch.map(() => "?").join(",");
    const res = await env.DB.prepare(`SELECT * FROM databases WHERE id IN (${placeholders})`).bind(...batch).all();
    for (const d of res.results || []) dbMap.set(d.id, d);
  }

  const stmts = [];
  const changedDbIds = new Set();
  const results = [];

  for (const item of updates) {
    const rowId = String(item?.row_id || item?.id || "").trim();
    const existing = existingMap.get(rowId);
    if (!existing) {
      results.push({ row_id: rowId, ok: false, error: "Row not found" });
      continue;
    }
    const db = dbMap.get(existing.database_id);
    const currentProps = safeJsonParse(existing.properties_json, {});
    const propsRequested = Boolean(item.properties || item.submit_for_approval);
    const mergedProps = item.properties ? { ...currentProps, ...item.properties } : currentProps;

    let nextApproval = item.approval_status ?? existing.approval_status;
    if (item.submit_for_approval) {
      nextApproval = "needs_approval";
      mergedProps.status = "Needs Approval";
    } else if (item.properties?.status === "Needs Approval") {
      nextApproval = "needs_approval";
    } else if (item.properties?.status === "Approved") {
      nextApproval = "approved";
    } else if (item.properties?.status === "Changes Requested") {
      nextApproval = "changes_requested";
    }

    let nextProps = mergedProps;
    if (propsRequested && db) {
      const normRes = await validateAndNormalizeProperties(env, db, mergedProps, { persistOptions: false });
      nextProps = normRes.props;
      if (normRes.columnsChanged) {
        db.columns_json = JSON.stringify(normRes.columns);
        changedDbIds.add(db.id);
      }
    }

    const nextPropsJson = propsRequested ? JSON.stringify(nextProps) : existing.properties_json;
    const propsChanged = nextPropsJson !== existing.properties_json;

    let bodyChanged = false;
    let nextBlocksJson = existing.blocks_json;
    let nextDocHtml = existing.doc_html || "";
    if (typeof item.doc_html === "string") {
      const h = normalizeDocHtmlForStorage(item.doc_html);
      if (h !== nextDocHtml) {
        nextDocHtml = h;
        nextBlocksJson = JSON.stringify(htmlToBlocks(h));
        bodyChanged = true;
      }
    } else if (typeof item.markdown === "string") {
      const blks = markdownToBlocks(item.markdown);
      const h = normalizeDocHtmlForStorage(blocksToHtml(blks));
      if (h !== nextDocHtml) {
        nextDocHtml = h;
        nextBlocksJson = JSON.stringify(blks);
        bodyChanged = true;
      }
    }

    const nextTitle = item.title !== undefined ? String(item.title) : existing.title;
    const nextIcon = item.icon !== undefined ? String(item.icon) : existing.icon;
    const nextPos = item.position !== undefined ? Number(item.position) : existing.position;

    const sets = [];
    const binds = [];
    if (nextTitle !== existing.title) {
      sets.push(`title = ?`);
      binds.push(nextTitle);
    }
    if (nextIcon !== existing.icon) {
      sets.push(`icon = ?`);
      binds.push(nextIcon);
    }
    if (propsChanged) {
      sets.push(`properties_json = ?`);
      binds.push(nextPropsJson);
    }
    if (bodyChanged) {
      sets.push(`blocks_json = ?`, `doc_html = ?`);
      binds.push(nextBlocksJson, nextDocHtml);
    }
    if (nextApproval !== existing.approval_status) {
      sets.push(`approval_status = ?`);
      binds.push(nextApproval);
    }
    if (nextPos !== existing.position) {
      sets.push(`position = ?`);
      binds.push(nextPos);
    }

    if (sets.length > 0) {
      sets.push(`updated_at = datetime('now')`);
      stmts.push(env.DB.prepare(`UPDATE rows SET ${sets.join(", ")} WHERE id = ?`).bind(...binds, rowId));
    }

    if (propsChanged && optReady) {
      const oldKey = collectLinkedDocPairs(currentProps).map((p) => `${p.columnId}:${p.targetId}`).sort().join(",");
      const newKey = collectLinkedDocPairs(nextProps).map((p) => `${p.columnId}:${p.targetId}`).sort().join(",");
      if (oldKey !== newKey) {
        stmts.push(...buildSyncRowLinksStatements(env, rowId, nextProps));
      }
    }

    if (item.submit_for_approval) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
           VALUES (?, ?, ?, ?, 'submitted', ?)`
        ).bind(
          makeId("cmt"),
          rowId,
          actor.name,
          actor.kind === "agent" ? "agent" : "human",
          item.note || `${actor.name} updated this item and marked it ready for approval.`
        )
      );
    }

    results.push({ row_id: rowId, ok: true, changed: sets.length > 0 });
  }

  for (const dbId of changedDbIds) {
    const db = dbMap.get(dbId);
    if (db) {
      stmts.push(
        env.DB.prepare(`UPDATE databases SET columns_json = ?, updated_at = datetime('now') WHERE id = ?`)
          .bind(db.columns_json, dbId)
      );
    }
  }

  for (const batch of chunkArray(stmts, 50)) {
    await env.DB.batch(batch);
  }
  if (stmts.length > 0) bumpCacheEpoch();

  return {
    ok: true,
    updated_count: results.filter((r) => r.ok && r.changed).length,
    unchanged_count: results.filter((r) => r.ok && !r.changed).length,
    results,
  };
}

async function reviewRowDomain(env, requestUrl, rowId, actor, decision, feedback = "") {
  const existing = await env.DB.prepare(`SELECT * FROM rows WHERE id = ?`).bind(rowId).first();
  if (!existing) throw { status: 404, message: "Row not found" };

  const valid = ["approved", "changes_requested", "needs_approval", "none"];
  if (!valid.includes(decision)) throw { status: 400, message: "Invalid approval decision" };

  const props = safeJsonParse(existing.properties_json, {});
  if (decision === "approved") props.status = "Approved";
  else if (decision === "changes_requested") props.status = "Changes Requested";
  else if (decision === "needs_approval") props.status = "Needs Approval";

  await env.DB.prepare(
    `UPDATE rows SET approval_status = ?, properties_json = ?, updated_at = datetime('now') WHERE id = ?`
  ).bind(decision, JSON.stringify(props), rowId).run();

  const defaultBody =
    decision === "approved"
      ? "Approved this item."
      : decision === "changes_requested"
      ? "Requested changes."
      : "Submitted for approval.";

  await env.DB.prepare(
    `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(
    makeId("cmt"),
    rowId,
    actor.name,
    actor.kind === "agent" ? "agent" : "human",
    decision === "needs_approval" ? "submitted" : decision,
    feedback?.trim() || defaultBody
  ).run();

  bumpCacheEpoch();
  return await getFullRow(env, requestUrl, rowId);
}

const VALID_COLUMN_TYPES = new Set([
  "text",
  "number",
  "select",
  "multi_select",
  "person",
  "url",
  "date",
  "checkbox",
  "media",
  "doc",
  "relation",
]);

const COLUMN_TYPE_ALIASES = {
  string: "text",
  long_text: "text",
  rich_text: "text",
  textarea: "text",
  markdown: "text",
  email: "text",
  phone: "text",
  int: "number",
  integer: "number",
  float: "number",
  decimal: "number",
  currency: "number",
  percent: "number",
  dropdown: "select",
  status: "select",
  single_select: "select",
  enum: "select",
  category: "select",
  multiselect: "multi_select",
  tags: "multi_select",
  labels: "multi_select",
  user: "person",
  assignee: "person",
  owner: "person",
  people: "person",
  agent: "person",
  link: "url",
  uri: "url",
  website: "url",
  href: "url",
  datetime: "date",
  timestamp: "date",
  bool: "checkbox",
  boolean: "checkbox",
  toggle: "checkbox",
  file: "media",
  files: "media",
  attachment: "media",
  attachments: "media",
  video: "media",
  image: "media",
  audio: "media",
  page: "doc",
  pages: "doc",
  document: "doc",
  documents: "doc",
  docs: "doc",
  script: "doc",
  reference: "relation",
  ref: "relation",
  link_row: "relation",
  related: "relation",
};

const PILL_PALETTE = ["gray", "blue", "green", "amber", "purple", "red"];

function slugifyColumnId(raw, fallbackIdx = 0) {
  const s = String(raw || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return s || `col_${fallbackIdx + 1}`;
}

function normalizeColumns(rawColumns) {
  if (rawColumns === undefined || rawColumns === null) return null;
  let parsed = rawColumns;
  if (typeof rawColumns === "string") {
    try {
      parsed = JSON.parse(rawColumns);
    } catch {
      throw {
        status: 400,
        message: "Invalid columns JSON string. Expected an array of column objects: [{ id, name, type, options? }].",
      };
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw {
      status: 400,
      message: "Invalid columns: expected a non-empty array of column definitions [{ id, name, type, options? }].",
    };
  }
  const usedIds = new Set();
  return parsed.map((rawCol, idx) => {
    const col = typeof rawCol === "string" ? { name: rawCol, type: "text" } : rawCol;
    if (!col || typeof col !== "object") {
      throw { status: 400, message: `Invalid column definition at index ${idx}` };
    }
    const name = String(col.name || col.label || col.title || col.id || `Column ${idx + 1}`).trim();
    let id = slugifyColumnId(col.id || name, idx);
    while (usedIds.has(id)) id = `${id}_${idx + 1}`;
    usedIds.add(id);

    const rawType = String(col.type || "text").toLowerCase().trim();
    const type = VALID_COLUMN_TYPES.has(rawType)
      ? rawType
      : COLUMN_TYPE_ALIASES[rawType] || "text";

    const normalized = { id, name, type };
    if (type === "relation") {
      const relDb = col.relation_database_id || col.target_database_id || col.related_table_id || "";
      if (relDb) normalized.relation_database_id = String(relDb).trim();
    }
    if (Array.isArray(col.options)) {
      normalized.options = col.options
        .map((opt, oi) => {
          if (typeof opt === "string") {
            const label = opt.trim();
            return label ? { label, color: PILL_PALETTE[oi % PILL_PALETTE.length] } : null;
          }
          if (opt && typeof opt === "object") {
            const label = String(opt.label || opt.name || opt.value || "").trim();
            if (!label) return null;
            const color = PILL_PALETTE.includes(String(opt.color || "").toLowerCase())
              ? String(opt.color).toLowerCase()
              : PILL_PALETTE[oi % PILL_PALETTE.length];
            return { label, color };
          }
          return null;
        })
        .filter(Boolean);
    }
    return normalized;
  });
}

function normalizeViews(rawViews, cols = []) {
  if (rawViews === undefined || rawViews === null) return null;
  let parsed = rawViews;
  if (typeof rawViews === "string") {
    try {
      parsed = JSON.parse(rawViews);
    } catch {
      throw { status: 400, message: "Invalid views JSON string. Expected an array of view definitions." };
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    throw { status: 400, message: "Invalid views: expected a non-empty array of view definitions." };
  }
  const validTypes = new Set(["table", "board", "list", "gallery"]);
  const firstSelect = cols.find((c) => c.type === "select")?.id;
  return parsed.map((v, idx) => {
    const type = validTypes.has(String(v?.type || "").toLowerCase())
      ? String(v.type).toLowerCase()
      : "table";
    const name = String(v?.name || v?.title || (type[0].toUpperCase() + type.slice(1))).trim();
    const out = {
      id: String(v?.id || `v_${slugifyColumnId(name, idx)}`),
      name,
      type,
    };
    if (type === "board") {
      out.groupBy = v?.groupBy || v?.group_by || firstSelect || "status";
    }
    if (v?.filterStatus || v?.filter_status) {
      out.filterStatus = String(v.filterStatus || v.filter_status);
    }
    return out;
  });
}

async function createTableDomain(env, body) {
  const id = makeId("db");
  const cols = normalizeColumns(body.columns) || defaultColumnsForTemplate(body.template || "content");
  const views = normalizeViews(body.views, cols) || defaultViews();
  const folder = String(body.folder || "").trim();
  const maxPos = await env.DB.prepare(`SELECT COALESCE(MAX(position), -1) as p FROM databases`).first();
  await env.DB.prepare(
    `INSERT INTO databases (id, title, icon, description, folder, columns_json, views_json, position)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    String(body.title || "Untitled Table").trim() || "Untitled Table",
    body.icon || "table",
    String(body.description || ""),
    folder,
    JSON.stringify(cols),
    JSON.stringify(views),
    Number(maxPos?.p ?? -1) + 1
  ).run();
  const created = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
  bumpCacheEpoch();
  return serializeDatabase(created);
}

async function updateTableDomain(env, databaseId, body) {
  const existing = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(databaseId).first();
  if (!existing) throw { status: 404, message: "Table not found" };
  const nextCols = body.columns !== undefined ? normalizeColumns(body.columns) : safeJsonParse(existing.columns_json, []);
  const nextViews = body.views !== undefined ? normalizeViews(body.views, nextCols) : safeJsonParse(existing.views_json, []);
  const nextFolder = body.folder !== undefined ? String(body.folder || "").trim() : (existing.folder || "");
  await env.DB.prepare(
    `UPDATE databases SET title = ?, icon = ?, description = ?, folder = ?, columns_json = ?, views_json = ?, updated_at = datetime('now') WHERE id = ?`
  ).bind(
    body.title !== undefined ? String(body.title) : existing.title,
    body.icon !== undefined ? String(body.icon) : existing.icon,
    body.description !== undefined ? String(body.description) : existing.description,
    nextFolder,
    JSON.stringify(nextCols),
    JSON.stringify(nextViews),
    databaseId
  ).run();
  const updated = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(databaseId).first();
  bumpCacheEpoch();
  return serializeDatabase(updated);
}

async function deleteTableDomain(env, databaseId) {
  if (databaseId === "db_workspace_docs") {
    throw { status: 400, message: "Cannot delete the built-in Docs & Notes system table" };
  }
  const existing = await env.DB.prepare(`SELECT id, title FROM databases WHERE id = ?`).bind(databaseId).first();
  if (!existing) throw { status: 404, message: "Table not found" };
  const atts = await env.DB.prepare(
    `SELECT a.* FROM attachments a JOIN rows r ON r.id = a.row_id WHERE r.database_id = ?`
  ).bind(databaseId).all();
  for (const a of atts.results || []) await deleteStoredFile(env, a);
  if (await ensureD1Optimized(env)) {
    await env.DB.prepare(
      `DELETE FROM row_links WHERE source_row_id IN (SELECT id FROM rows WHERE database_id = ?) OR target_row_id IN (SELECT id FROM rows WHERE database_id = ?)`
    ).bind(databaseId, databaseId).run();
  }
  await env.DB.prepare(`DELETE FROM rows WHERE database_id = ?`).bind(databaseId).run();
  await env.DB.prepare(`DELETE FROM databases WHERE id = ?`).bind(databaseId).run();
  bumpCacheEpoch();
  return { ok: true, deleted_id: databaseId, title: existing.title };
}

async function deleteRowDomain(env, rowId) {
  const existing = await env.DB.prepare(`SELECT id, title FROM rows WHERE id = ?`).bind(rowId).first();
  if (!existing) throw { status: 404, message: "Row not found" };
  const atts = await env.DB.prepare(`SELECT * FROM attachments WHERE row_id = ?`).bind(rowId).all();
  for (const a of atts.results || []) await deleteStoredFile(env, a);
  if (await ensureD1Optimized(env)) {
    await env.DB.prepare(`DELETE FROM row_links WHERE source_row_id = ? OR target_row_id = ?`).bind(rowId, rowId).run();
  }
  await env.DB.prepare(`DELETE FROM rows WHERE id = ?`).bind(rowId).run();
  bumpCacheEpoch();
  return { ok: true, deleted_id: rowId, title: existing.title };
}

async function deleteRowsBatchDomain(env, rowIds) {
  if (!Array.isArray(rowIds) || rowIds.length === 0) {
    throw { status: 400, message: "row_ids must be a non-empty array of row IDs" };
  }
  if (rowIds.length > 100) {
    throw { status: 400, message: "Maximum 100 row_ids per delete_rows_batch call" };
  }
  const uniqueIds = Array.from(new Set(rowIds.map((id) => String(id).trim()).filter(Boolean)));
  const optReady = await ensureD1Optimized(env);
  let deletedCount = 0;
  for (const batch of chunkArray(uniqueIds, D1_IN_CHUNK)) {
    const placeholders = batch.map(() => "?").join(",");
    const atts = await env.DB.prepare(
      `SELECT * FROM attachments WHERE row_id IN (${placeholders})`
    ).bind(...batch).all();
    for (const a of atts.results || []) await deleteStoredFile(env, a);
    if (optReady) {
      await env.DB.prepare(
        `DELETE FROM row_links WHERE source_row_id IN (${placeholders}) OR target_row_id IN (${placeholders})`
      ).bind(...batch, ...batch).run();
    }
    const delRes = await env.DB.prepare(
      `DELETE FROM rows WHERE id IN (${placeholders})`
    ).bind(...batch).run();
    deletedCount += Number(delRes.meta?.changes || 0);
  }
  bumpCacheEpoch();
  return { ok: true, deleted_count: deletedCount, requested_ids: uniqueIds };
}

function buildRowsFilterSql(databaseId, opts = {}) {
  const includeSub = opts.include_subpages === true || opts.include_subpages === "true";
  let where = `database_id = ?`;
  const binds = [databaseId];

  if (!includeSub) {
    where += ` AND parent_row_id IS NULL`;
  }
  if (opts.approval_status) {
    where += ` AND approval_status = ?`;
    binds.push(String(opts.approval_status));
  }
  if (opts.status) {
    where += ` AND LOWER(COALESCE(CAST(json_extract(properties_json, '$.status') AS TEXT), '')) = LOWER(?)`;
    binds.push(String(opts.status));
  }
  const applyColFilter = (colRaw, valRaw) => {
    if (!colRaw || valRaw === undefined || valRaw === null || valRaw === "") return;
    const col = String(colRaw).trim();
    if (!/^[a-zA-Z0-9_-]+$/.test(col)) {
      throw { status: 400, message: "Invalid filter_col identifier" };
    }
    if (valRaw === "__EMPTY__") {
      where += ` AND COALESCE(CAST(json_extract(properties_json, '$."${col}"') AS TEXT), '') = ''`;
    } else {
      where += ` AND LOWER(COALESCE(CAST(json_extract(properties_json, '$."${col}"') AS TEXT), '')) = LOWER(?)`;
      binds.push(String(valRaw));
    }
  };
  applyColFilter(opts.filter_col, opts.filter_val);
  applyColFilter(opts.filter_col2, opts.filter_val2);

  const qTrim = opts.q ? String(opts.q).trim() : "";
  if (qTrim) {
    const ftsQuery = d1FtsReady ? buildFtsQuery(qTrim) : "";
    if (ftsQuery) {
      where += ` AND id IN (SELECT row_id FROM rows_fts WHERE rows_fts MATCH ? AND database_id = ?)`;
      binds.push(ftsQuery, databaseId);
    } else {
      const pattern = `%${qTrim}%`;
      where += ` AND (title LIKE ? OR properties_json LIKE ? OR (CASE WHEN doc_html != '' THEN doc_html ELSE blocks_json END) LIKE ?)`;
      binds.push(pattern, pattern, pattern);
    }
  }

  let baseOrderBy = `position ASC, updated_at DESC`;
  if (opts.sort === "title_asc") baseOrderBy = `title COLLATE NOCASE ASC, position ASC`;
  else if (opts.sort === "title_desc") baseOrderBy = `title COLLATE NOCASE DESC, position ASC`;
  else if (opts.sort === "updated_desc") baseOrderBy = `updated_at DESC, position ASC`;

  let orderBy = baseOrderBy;
  const rankBinds = [];
  let matchSelect = "";
  if (qTrim) {
    const exact = qTrim;
    const prefix = `${qTrim}%`;
    const contains = `%${qTrim}%`;
    orderBy = `CASE WHEN LOWER(title) = LOWER(?) THEN 0 WHEN LOWER(title) LIKE LOWER(?) THEN 1 WHEN LOWER(title) LIKE LOWER(?) THEN 2 WHEN LOWER(properties_json) LIKE LOWER(?) THEN 3 ELSE 4 END ASC, ${baseOrderBy}`;
    rankBinds.push(exact, prefix, contains, contains);
    matchSelect = `, CASE WHEN LOWER(title) LIKE LOWER(?) THEN 'title' WHEN LOWER(properties_json) LIKE LOWER(?) THEN 'property' ELSE 'body' END as __match_source`;
  }

  return { where, binds, qTrim, orderBy, rankBinds, matchSelect };
}

async function queryDatabaseRowsDomain(env, requestUrl, databaseId, opts = {}) {
  const limit = Math.min(500, Math.max(1, parseInt(opts.limit ?? 100, 10) || 100));
  const offset = Math.max(0, parseInt(opts.offset ?? 0, 10) || 0);
  const includeBody = opts.include_body === true || opts.include_body === "true";
  const optReady = await ensureD1Optimized(env);

  const { where, binds, qTrim, orderBy, rankBinds, matchSelect } = buildRowsFilterSql(databaseId, opts);

  const baseSelectCols = includeBody
    ? `*`
    : `id, database_id, parent_row_id, title, icon, properties_json, '[]' as blocks_json, '' as doc_html, approval_status, created_by, position, created_at, updated_at`;

  const selectBinds = qTrim ? [`%${qTrim}%`, `%${qTrim}%`] : [];
  const isUnfilteredTopLevel =
    !qTrim &&
    !opts.approval_status &&
    !opts.status &&
    !opts.filter_col &&
    !opts.filter_col2 &&
    !(opts.include_subpages === true || opts.include_subpages === "true");

  let total = 0;
  let rawResults = [];

  if (isUnfilteredTopLevel && optReady) {
    // Ultra-low-read fast path: reads 1 row from databases.row_count + ONLY `limit` rows via covering index!
    const [dbCountRes, rowsRes] = await Promise.all([
      env.DB.prepare(`SELECT row_count as cnt FROM databases WHERE id = ?`).bind(databaseId).first(),
      env.DB.prepare(
        `SELECT ${baseSelectCols} FROM rows WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
      ).bind(...binds, limit, offset).all(),
    ]);
    rawResults = rowsRes.results || [];
    total = Number(dbCountRes?.cnt ?? rawResults.length);
  } else {
    // Single-pass query using COUNT(*) OVER () so filtered/search queries scan matching rows ONCE instead of TWICE!
    const rowsRes = await env.DB.prepare(
      `SELECT ${baseSelectCols}${matchSelect}, COUNT(*) OVER () as __total_cnt
       FROM rows WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`
    ).bind(...selectBinds, ...binds, ...rankBinds, limit, offset).all();
    rawResults = rowsRes.results || [];
    if (rawResults.length > 0) {
      total = Number(rawResults[0].__total_cnt || rawResults.length);
    } else if (offset > 0) {
      const countRes = await env.DB.prepare(`SELECT COUNT(*) as cnt FROM rows WHERE ${where}`).bind(...binds).first();
      total = Number(countRes?.cnt || 0);
    } else {
      total = 0;
    }
  }

  const rows =
    opts.include_attachments === false || opts.include_attachments === "false"
      ? rawResults.map((r) => serializeRow(r, [], 0))
      : await enrichRows(env, requestUrl, rawResults, databaseId);
  const hasMore = offset + rows.length < total;
  return {
    rows,
    total,
    limit,
    offset,
    has_more: hasMore,
    next_offset: hasMore ? offset + rows.length : null,
  };
}

async function groupDatabaseRowsDomain(env, requestUrl, databaseId, groupByCol, opts = {}) {
  const col = String(groupByCol || "").trim();
  if (!/^[a-zA-Z0-9_-]+$/.test(col)) {
    throw { status: 400, message: "Invalid group_by column identifier" };
  }
  await ensureD1Optimized(env);
  const requestedPerGroup = Math.min(100, Math.max(1, parseInt(opts.per_group_limit ?? 25, 10) || 25));
  const { where, binds, qTrim, orderBy, rankBinds, matchSelect } = buildRowsFilterSql(databaseId, opts);

  const grpExpr = `COALESCE(CAST(json_extract(properties_json, '$."${col}"') AS TEXT), '')`;
  const baseSelectCols = `id, database_id, parent_row_id, title, icon, properties_json, '[]' as blocks_json, '' as doc_html, approval_status, created_by, position, created_at, updated_at`;
  const selectBinds = qTrim ? [`%${qTrim}%`, `%${qTrim}%`] : [];

  // Single-pass SQLite window query computes BOTH per-group totals AND top N rows per group in ONE table scan (50% fewer D1 reads!)
  const rankedRes = await env.DB.prepare(
    `WITH ranked AS (
       SELECT ${baseSelectCols}${matchSelect},
              ${grpExpr} as __grp,
              COUNT(*) OVER (PARTITION BY ${grpExpr}) as __grp_total,
              ROW_NUMBER() OVER (PARTITION BY ${grpExpr} ORDER BY ${orderBy}) as __rn
       FROM rows
       WHERE ${where}
     )
     SELECT * FROM ranked WHERE __rn <= ? ORDER BY __grp, __rn`
  ).bind(...selectBinds, ...rankBinds, ...binds, requestedPerGroup).all();

  const rawRows = rankedRes.results || [];
  const hydrated = await enrichRows(env, requestUrl, rawRows, databaseId);

  const groups = {};
  let grandTotal = 0;
  for (let i = 0; i < rawRows.length; i++) {
    const grpKey = String(rawRows[i].__grp ?? "");
    const grpTotal = Number(rawRows[i].__grp_total || 0);
    if (!groups[grpKey]) {
      groups[grpKey] = { total: grpTotal, rows: [], has_more: false, next_offset: null };
      grandTotal += grpTotal;
    }
    groups[grpKey].rows.push(hydrated[i]);
  }
  for (const grpKey of Object.keys(groups)) {
    const g = groups[grpKey];
    g.has_more = g.rows.length < g.total;
    g.next_offset = g.has_more ? g.rows.length : null;
  }

  return {
    group_by: col,
    total: grandTotal,
    per_group_limit: requestedPerGroup,
    groups,
  };
}

async function createRowsBatchDomain(env, requestUrl, databaseId, actor, items, returnFullRows = false) {
  const db = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(databaseId).first();
  if (!db) throw { status: 404, message: "Table not found" };
  if (!Array.isArray(items) || items.length === 0) {
    throw { status: 400, message: "rows must be a non-empty array of row objects" };
  }
  if (items.length > 100) {
    throw { status: 400, message: "Maximum 100 rows per batch call. Split larger imports into chunks of 50-100 rows." };
  }

  const maxPosRes = await env.DB.prepare(
    `SELECT COALESCE(MAX(position), -1) as p FROM rows WHERE database_id = ?`
  ).bind(databaseId).first();
  let nextPos = Number(maxPosRes?.p ?? -1) + 1;

  const stmts = [];
  const summary = [];
  let anyColumnsChanged = false;

  for (const body of items) {
    if (!body || typeof body !== "object") continue;
    const id = makeId("row");
    const title = (String(body.title || "Untitled")).trim() || "Untitled";
    const icon = body.icon || "file-text";
    const parentRowId = body.parent_row_id || null;
    const rawProps = { ...(body.properties || {}) };
    if (!rawProps.owner) rawProps.owner = actor.name;

    let approvalStatus = body.approval_status || "none";
    if (body.submit_for_approval) {
      approvalStatus = "needs_approval";
      rawProps.status = "Needs Approval";
    } else if (rawProps.status === "Needs Approval") {
      approvalStatus = "needs_approval";
    } else if (rawProps.status === "Approved") {
      approvalStatus = "approved";
    }

    const normRes = await validateAndNormalizeProperties(env, db, rawProps, { persistOptions: false });
    const props = normRes.props;
    if (normRes.columnsChanged) {
      anyColumnsChanged = true;
      db.columns_json = JSON.stringify(normRes.columns);
    }

    let blocks = Array.isArray(body.blocks) ? body.blocks : [];
    let docHtml = "";
    if (typeof body.doc_html === "string" && body.doc_html.trim()) {
      docHtml = normalizeDocHtmlForStorage(body.doc_html);
      blocks = htmlToBlocks(docHtml);
    } else if (typeof body.html === "string" && body.html.trim()) {
      docHtml = normalizeDocHtmlForStorage(body.html);
      blocks = htmlToBlocks(docHtml);
    } else {
      if (!blocks.length && typeof body.markdown === "string") {
        blocks = markdownToBlocks(body.markdown);
      }
      if (!blocks.length && typeof body.script === "string") {
        blocks = markdownToBlocks(body.script);
      }
      docHtml = normalizeDocHtmlForStorage(blocksToHtml(blocks));
    }

    const pos = nextPos++;
    stmts.push(
      env.DB.prepare(
        `INSERT INTO rows (id, database_id, parent_row_id, title, icon, properties_json, blocks_json, doc_html, approval_status, created_by, position)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        databaseId,
        parentRowId,
        title,
        icon,
        JSON.stringify(props),
        JSON.stringify(blocks),
        docHtml,
        approvalStatus,
        actor.name,
        pos
      )
    );

    if (body.media_url) {
      const attId = makeId("att");
      const filename = body.media_filename || body.media_url.split("/").pop()?.split("?")[0] || "Attached Media";
      const mediaType = body.media_type || inferMediaType("", filename);
      stmts.push(
        env.DB.prepare(
          `INSERT INTO attachments (id, row_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
           VALUES (?, ?, ?, ?, ?, 0, 'external', '', ?, ?)`
        ).bind(attId, id, filename, "application/octet-stream", mediaType, body.media_url, actor.name)
      );
    }

    if (body.submit_for_approval || body.note) {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(
          makeId("cmt"),
          id,
          actor.name,
          actor.kind === "agent" ? "agent" : "human",
          body.submit_for_approval ? "submitted" : "comment",
          body.note || `${actor.name} created this page and submitted it for approval.`
        )
      );
    }

    summary.push({ id, title, position: pos, approval_status: approvalStatus });

    const linkPairs = collectLinkedDocPairs(props);
    if (linkPairs.length > 0 && d1OptStatus === "ready") {
      for (const p of linkPairs) {
        if (p.targetId === id) continue;
        stmts.push(
          env.DB.prepare(
            `INSERT OR IGNORE INTO row_links (source_row_id, target_row_id, column_id) VALUES (?, ?, ?)`
          ).bind(id, p.targetId, p.columnId)
        );
      }
    }
  }

  if (anyColumnsChanged) {
    stmts.push(
      env.DB.prepare(`UPDATE databases SET columns_json = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(db.columns_json, databaseId)
    );
  }

  if (stmts.length > 0) {
    await env.DB.batch(stmts);
  }
  bumpCacheEpoch();

  const rowIds = summary.map((s) => s.id);
  if (returnFullRows && rowIds.length > 0) {
    const fullRows = [];
    for (const batch of chunkArray(rowIds, D1_IN_CHUNK)) {
      const placeholders = batch.map(() => "?").join(",");
      const res = await env.DB.prepare(`SELECT * FROM rows WHERE id IN (${placeholders})`).bind(...batch).all();
      fullRows.push(...(await enrichRows(env, requestUrl, res.results || [])));
    }
    return { database_id: databaseId, inserted_count: summary.length, row_ids: rowIds, rows: fullRows };
  }

  return { database_id: databaseId, inserted_count: summary.length, row_ids: rowIds, rows: summary };
}

// ─── Streamable HTTP MCP Server (/api/mcp) ───────────────────────────────────

const MCP_TOOLS = [
  {
    name: "list_tables",
    description: "List all Notion-style databases/tables in the Slate workspace along with their folder, column definitions, views, row counts, and IDs.",
    inputSchema: {
      type: "object",
      properties: {
        folder: { type: "string", description: "Optional folder name filter (case-insensitive)" },
      },
    },
  },
  {
    name: "create_table",
    description: "Create a new custom Notion-style table/database with custom columns, folder grouping, select/status stages, relations, and views. Supported column types: text, number, select, multi_select, person, url, date, checkbox, media, doc, relation.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Table title" },
        description: { type: "string", description: "Optional subtitle" },
        folder: { type: "string", description: "Optional sidebar folder/group name (e.g. 'D2C Brand Breakdowns', 'SaaS Brand Breakdowns')" },
        icon: { type: "string", description: "Icon name (table, film, file-text, lightbulb, bot, video, sparkles, folder)" },
        columns: {
          type: "array",
          description: "Custom column definitions. Each item needs name and type (id is auto-generated if omitted). Select/multi_select options can be strings or { label, color } objects. Relation columns accept relation_database_id.",
          items: {
            type: "object",
            properties: {
              id: { type: "string", description: "Machine-safe slug (e.g. 'platform', 'severity')" },
              name: { type: "string", description: "Display header name" },
              type: { type: "string", description: "text | number | select | multi_select | person | url | date | checkbox | media | doc | relation" },
              relation_database_id: { type: "string", description: "Optional target database_id for relation columns" },
              options: {
                type: "array",
                description: "For select / multi_select columns: array of strings or { label, color } objects (colors: gray, blue, green, amber, purple, red)",
              },
            },
            required: ["name", "type"],
          },
        },
        views: {
          type: "array",
          description: "Optional custom saved views (table, board, list, gallery).",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              name: { type: "string" },
              type: { type: "string", description: "table | board | list | gallery" },
              groupBy: { type: "string", description: "Column ID to group by for board views" },
            },
          },
        },
      },
      required: ["title"],
    },
  },
  {
    name: "update_table",
    description: "Update an existing table's title, description, folder, icon, columns, or saved views.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID" },
        title: { type: "string" },
        description: { type: "string" },
        folder: { type: "string", description: "Folder/group name (empty string removes from folder)" },
        icon: { type: "string" },
        columns: { type: "array", description: "Replacement column definitions array" },
        views: { type: "array", description: "Replacement views array" },
      },
      required: ["database_id"],
    },
  },
  {
    name: "delete_table",
    description: "Permanently delete a table/database along with all its rows and attached media.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Table ID to delete" },
      },
      required: ["database_id"],
    },
  },
  {
    name: "query_rows",
    description: "Paginated query/search over rows in a table. Returns { rows, total, limit, offset, has_more, next_offset }. Use limit (up to 200) and offset to page through large tables.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID from list_tables" },
        limit: { type: "integer", description: "Max rows per page (default 50, max 200)" },
        offset: { type: "integer", description: "Pagination offset (default 0)" },
        status: { type: "string", description: "Optional status column filter" },
        filter_col: { type: "string", description: "Optional property column ID to filter by (e.g. 'platform', 'severity')" },
        filter_val: { type: "string", description: "Exact value to match for filter_col (case-insensitive)" },
        approval_status: { type: "string", description: "Optional approval filter: needs_approval | approved | changes_requested" },
        q: { type: "string", description: "Optional keyword search across title, properties, and page body" },
        sort: { type: "string", description: "position | title_asc | title_desc | updated_desc" },
        include_subpages: { type: "boolean", description: "Include nested sub-pages (default false)" },
        include_body: { type: "boolean", description: "Include full blocks & doc_html in results (default false for fast scanning; use get_row_page for full page content)" },
        include_attachments: { type: "boolean", description: "Include attachments & comment counts (default true; set false for ultra-fast ID/property scans)" },
      },
      required: ["database_id"],
    },
  },
  {
    name: "get_row_page",
    description: "Read a row as a full page including properties, script/content blocks, doc_html, attached media URLs, sub-pages, and human review comments.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID" },
      },
      required: ["row_id"],
    },
  },
  {
    name: "create_row_page",
    description: "Create a single new row/page inside a table with properties, markdown script/notes, optional media link, and optional submit_for_approval flag. For importing many rows, prefer create_rows_batch.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID" },
        title: { type: "string", description: "Page/row title" },
        properties: { type: "object", description: "Key-value column properties (e.g. { status, format, link, owner })" },
        markdown: { type: "string", description: "Script or page content in Markdown (# headings, - bullets, - [ ] todos, > callouts)" },
        doc_html: { type: "string", description: "Optional HTML content instead of Markdown" },
        parent_row_id: { type: "string", description: "Optional parent row ID to attach this as a nested sub-page" },
        media_url: { type: "string", description: "Optional external video/audio/image URL to attach" },
        media_filename: { type: "string", description: "Optional display filename for attached media" },
        submit_for_approval: { type: "boolean", description: "If true, places the item in the human Approvals queue" },
        note: { type: "string", description: "Optional agent note shown in the activity feed" },
      },
      required: ["database_id", "title"],
    },
  },
  {
    name: "create_rows_batch",
    description: "Bulk-insert up to 100 rows into a table in a single atomic D1 batch call. Use this for fast imports of large datasets (e.g. 50-100 rows per call).",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID" },
        rows: {
          type: "array",
          description: "Array of 1 to 100 row objects to insert",
          items: {
            type: "object",
            properties: {
              title: { type: "string", description: "Page/row title" },
              icon: { type: "string" },
              properties: { type: "object", description: "Key-value column properties" },
              markdown: { type: "string", description: "Optional Markdown body" },
              doc_html: { type: "string", description: "Optional HTML body" },
              parent_row_id: { type: "string" },
              media_url: { type: "string" },
              media_filename: { type: "string" },
              submit_for_approval: { type: "boolean" },
              note: { type: "string" },
            },
            required: ["title"],
          },
        },
        return_full_rows: { type: "boolean", description: "If true, returns full serialized rows instead of compact { id, title, position } summaries (default false)" },
      },
      required: ["database_id", "rows"],
    },
  },
  {
    name: "update_row_page",
    description: "Update a single existing row's title, properties, status, or page markdown/script blocks. For updating multiple rows, prefer update_rows_batch.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID to update" },
        title: { type: "string" },
        properties: { type: "object" },
        markdown: { type: "string", description: "Replaces the page body blocks from Markdown" },
        doc_html: { type: "string", description: "Replaces the page body HTML" },
        submit_for_approval: { type: "boolean" },
        note: { type: "string" },
      },
      required: ["row_id"],
    },
  },
  {
    name: "update_rows_batch",
    description: "Bulk-update up to 100 existing rows in a single atomic D1 batch call (title, properties, status, markdown, doc_html, approval_status). Only writes changed fields — up to 300x fewer D1 queries than calling update_row_page in a loop.",
    inputSchema: {
      type: "object",
      properties: {
        updates: {
          type: "array",
          description: "Array of 1 to 100 update objects, each requiring row_id",
          items: {
            type: "object",
            properties: {
              row_id: { type: "string", description: "Row ID to update" },
              title: { type: "string" },
              icon: { type: "string" },
              properties: { type: "object" },
              markdown: { type: "string" },
              doc_html: { type: "string" },
              approval_status: { type: "string" },
              submit_for_approval: { type: "boolean" },
              note: { type: "string" },
            },
            required: ["row_id"],
          },
        },
      },
      required: ["updates"],
    },
  },
  {
    name: "delete_row",
    description: "Permanently delete a single row/page and its attached media.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID to delete" },
      },
      required: ["row_id"],
    },
  },
  {
    name: "delete_rows_batch",
    description: "Permanently delete up to 100 rows by ID in a single call.",
    inputSchema: {
      type: "object",
      properties: {
        row_ids: {
          type: "array",
          description: "Array of 1 to 100 row IDs to delete",
          items: { type: "string" },
        },
      },
      required: ["row_ids"],
    },
  },
  {
    name: "attach_media_url",
    description: "Attach a video, audio, image, or link URL to a row page. For uploading local binary files, use POST /api/agent/rows/:row_id/upload with your Bearer key (supports multipart/form-data, raw binary, or JSON base64).",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Target row ID" },
        url: { type: "string", description: "Public URL to video, audio, image, or document" },
        filename: { type: "string", description: "Display filename (e.g. ep04_cut.mp4)" },
        media_type: { type: "string", description: "Optional: video | audio | image | file" },
      },
      required: ["row_id", "url"],
    },
  },
  {
    name: "submit_for_approval",
    description: "Submit a row to the team Approvals inbox with a concise summary note.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID" },
        note: { type: "string", description: "Summary of what the team should review" },
      },
      required: ["row_id"],
    },
  },
  {
    name: "check_approvals",
    description: "Check items awaiting approval, recently approved items, and items with requested changes & human feedback.",
    inputSchema: {
      type: "object",
      properties: {
        filter: { type: "string", description: "all | needs_approval | approved | changes_requested (default: all)" },
      },
    },
  },
  {
    name: "add_comment",
    description: "Add an agent comment or progress update to a row page.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID" },
        body: { type: "string", description: "Comment text" },
      },
      required: ["row_id", "body"],
    },
  },
];

async function executeMcpTool(env, requestUrl, actor, toolName, args = {}) {
  const perms = actor.agent?.permissions || "read_write_media";
  const writeTools = new Set([
    "create_table",
    "update_table",
    "delete_table",
    "create_row_page",
    "create_rows_batch",
    "update_row_page",
    "update_rows_batch",
    "delete_row",
    "delete_rows_batch",
    "attach_media_url",
    "submit_for_approval",
    "add_comment",
  ]);
  if (actor.kind === "agent" && writeTools.has(toolName) && perms === "read_only") {
    throw new Error("Permission denied: this API key is read-only.");
  }

  switch (toolName) {
    case "list_tables": {
      const optReady = await ensureD1Optimized(env);
      const cached = await edgeCacheGet("/mcp/list_tables");
      let tables = cached;
      if (!tables) {
        const res = await env.DB.prepare(
          optReady
            ? `SELECT d.* FROM databases d ORDER BY d.position ASC, d.created_at ASC`
            : `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id AND r.parent_row_id IS NULL) as row_count
               FROM databases d ORDER BY d.position ASC, d.created_at ASC`
        ).all();
        tables = (res.results || []).map(serializeDatabase);
        await edgeCachePut("/mcp/list_tables", tables, 30);
      }
      if (args.folder !== undefined && args.folder !== null && String(args.folder).trim() !== "") {
        const f = String(args.folder).trim().toLowerCase();
        tables = tables.filter((t) => (t.folder || "").toLowerCase() === f);
      }
      return tables;
    }
    case "create_table": {
      return await createTableDomain(env, args);
    }
    case "update_table": {
      return await updateTableDomain(env, args.database_id, args);
    }
    case "delete_table": {
      return await deleteTableDomain(env, args.database_id);
    }
    case "query_rows": {
      const limit = Math.min(200, Math.max(1, parseInt(args.limit ?? 50, 10) || 50));
      return await queryDatabaseRowsDomain(env, requestUrl, args.database_id, {
        limit,
        offset: args.offset ?? 0,
        status: args.status,
        filter_col: args.filter_col,
        filter_val: args.filter_val,
        approval_status: args.approval_status,
        q: args.q,
        sort: args.sort,
        include_subpages: args.include_subpages ?? false,
        include_body: args.include_body ?? false,
        include_attachments: args.include_attachments !== false,
      });
    }
    case "get_row_page": {
      const row = await getFullRow(env, requestUrl, args.row_id);
      if (!row) throw new Error("Row not found");
      return row;
    }
    case "create_row_page": {
      return await createRowDomain(env, requestUrl, args.database_id, actor, args);
    }
    case "create_rows_batch": {
      return await createRowsBatchDomain(
        env,
        requestUrl,
        args.database_id,
        actor,
        args.rows,
        Boolean(args.return_full_rows)
      );
    }
    case "update_row_page": {
      return await updateRowDomain(env, requestUrl, args.row_id, actor, args, {
        includeBacklinks: Boolean(args.include_backlinks),
      });
    }
    case "update_rows_batch": {
      return await updateRowsBatchDomain(env, actor, args.updates);
    }
    case "delete_row": {
      return await deleteRowDomain(env, args.row_id);
    }
    case "delete_rows_batch": {
      return await deleteRowsBatchDomain(env, args.row_ids);
    }
    case "attach_media_url": {
      const row = await env.DB.prepare(`SELECT id FROM rows WHERE id = ?`).bind(args.row_id).first();
      if (!row) throw new Error("Row not found");
      const filename = args.filename || args.url.split("/").pop()?.split("?")[0] || "Attached Media";
      const mediaType = args.media_type || inferMediaType("", filename);
      const attId = makeId("att");
      const createdAt = new Date().toISOString();
      await env.DB.batch([
        env.DB.prepare(
          `INSERT INTO attachments (id, row_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
           VALUES (?, ?, ?, 'application/octet-stream', ?, 0, 'external', '', ?, ?)`
        ).bind(attId, args.row_id, filename, mediaType, args.url, actor.name),
        env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
           VALUES (?, ?, ?, 'agent', 'uploaded', ?)`
        ).bind(makeId("cmt"), args.row_id, actor.name, `Attached ${filename}`),
      ]);
      bumpCacheEpoch();
      return await serializeAttachment(env, requestUrl, {
        id: attId,
        row_id: args.row_id,
        column_id: "",
        filename,
        mime_type: "application/octet-stream",
        media_type: mediaType,
        size_bytes: 0,
        storage_backend: "external",
        external_url: args.url,
        uploaded_by: actor.name,
        created_at: createdAt,
      });
    }
    case "submit_for_approval": {
      return await reviewRowDomain(env, requestUrl, args.row_id, actor, "needs_approval", args.note || "");
    }
    case "check_approvals": {
      await ensureD1Optimized(env);
      const f = args.filter || "all";
      let sql = `SELECT r.*, d.title as database_title FROM rows r JOIN databases d ON d.id = r.database_id WHERE `;
      const binds = [];
      if (f === "all") {
        sql += `r.approval_status != 'none'`;
      } else {
        sql += `r.approval_status = ?`;
        binds.push(f);
      }
      sql += ` ORDER BY r.updated_at DESC LIMIT 50`;
      const res = await env.DB.prepare(sql).bind(...binds).all();
      const rows = await enrichRows(env, requestUrl, res.results || []);
      // Single batched comments query instead of N+1 per-row queries
      const rowIds = rows.map((r) => r.id);
      const cmtByRow = new Map();
      for (const batch of chunkArray(rowIds, D1_IN_CHUNK)) {
        const placeholders = batch.map(() => "?").join(",");
        const cmts = await env.DB.prepare(
          `SELECT * FROM comments WHERE row_id IN (${placeholders}) ORDER BY created_at DESC`
        ).bind(...batch).all();
        for (const c of cmts.results || []) {
          const list = cmtByRow.get(c.row_id) || [];
          if (list.length < 5) {
            list.push(c);
            cmtByRow.set(c.row_id, list);
          }
        }
      }
      for (const r of rows) {
        r.recent_comments = cmtByRow.get(r.id) || [];
      }
      return rows;
    }
    case "add_comment": {
      const cmtId = makeId("cmt");
      await env.DB.prepare(
        `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
         VALUES (?, ?, ?, 'agent', 'comment', ?)`
      ).bind(cmtId, args.row_id, actor.name, args.body).run();
      return { id: cmtId, row_id: args.row_id, author_name: actor.name, body: args.body };
    }
    default:
      throw new Error(`Unknown tool: ${toolName}`);
  }
}

async function handleMcpRequest(request, env) {
  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: corsHeaders(request) });
  }
  const actor = await getAgentFromRequest(request, env);
  if (!actor) {
    return errorResponse(request, "Unauthorized: provide Authorization: Bearer sk_slate_...", 401);
  }
  const wrappedActor = { kind: "agent", id: actor.id, name: actor.name, role: "agent", agent: actor };

  if (request.method === "GET") {
    return jsonResponse(request, {
      name: "slate-workspace-mcp",
      version: "1.0.0",
      transport: "streamable-http",
      agent: actor.name,
      tools: MCP_TOOLS.map((t) => t.name),
    });
  }
  if (request.method !== "POST") {
    return errorResponse(request, "Method not allowed", 405);
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse(request, {
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700, message: "Parse error" },
    }, 400);
  }

  const { id = null, method, params = {} } = body;

  if (method === "initialize") {
    return jsonResponse(request, {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: params.protocolVersion || "2025-03-26",
        capabilities: { tools: {} },
        serverInfo: { name: "slate-workspace-mcp", version: "1.0.0" },
      },
    });
  }

  if (method === "notifications/initialized" || method === "notifications/cancelled") {
    return new Response(null, { status: 202, headers: corsHeaders(request) });
  }

  if (method === "ping") {
    return jsonResponse(request, { jsonrpc: "2.0", id, result: {} });
  }

  if (method === "tools/list") {
    return jsonResponse(request, {
      jsonrpc: "2.0",
      id,
      result: { tools: MCP_TOOLS },
    });
  }

  if (method === "tools/call") {
    if (!checkAgentRateLimit(actor.id)) {
      return jsonResponse(request, {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: `Rate limit exceeded (${AGENT_RPM_LIMIT} calls/min). Slow down and batch writes using create_rows_batch.` }],
        },
      }, 429);
    }
    try {
      const output = await executeMcpTool(env, request.url, wrappedActor, params.name, params.arguments || {});
      return jsonResponse(request, {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: JSON.stringify(output, null, 2) }],
        },
      });
    } catch (err) {
      if (isD1QuotaError(err)) {
        return jsonResponse(request, {
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: `Cloudflare D1 free daily limit reached. Pause all retries until ${D1_QUOTA_RESET_LABEL}.` }],
          },
        }, 429, degradedHeaders());
      }
      return jsonResponse(request, {
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err?.message || String(err) }],
        },
      });
    }
  }

  return jsonResponse(request, {
    jsonrpc: "2.0",
    id,
    error: { code: -32601, message: `Method not found: ${method}` },
  });
}

// ─── Main Router ─────────────────────────────────────────────────────────────

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const method = request.method;

    try {
      // Health
      if (path === "/api/health" && method === "GET") {
        return jsonResponse(request, {
          ok: true,
          service: "slate-api",
          storage: env.MEDIA_R2 ? "r2" : "kv",
          d1_optimized: d1OptStatus,
          d1_fts_ready: d1FtsReady,
          timestamp: new Date().toISOString(),
        });
      }

      // Internal D1 Optimization trigger (guarded by APP_SECRET header or admin session)
      if (path === "/api/internal/optimize" && method === "POST") {
        const secret = request.headers.get("X-Bootstrap-Secret") || "";
        const secretOk = Boolean(env.APP_SECRET && constantTimeEqual(secret, env.APP_SECRET));
        const sessionUser = secretOk ? null : await getSessionUser(request, env);
        if (!secretOk && sessionUser?.role !== "admin") {
          return errorResponse(request, "Forbidden", 403);
        }
        const ok = await ensureD1Optimized(env, true);
        return jsonResponse(request, { ok, d1_optimized: d1OptStatus, d1_fts_ready: d1FtsReady });
      }

      // Internal KV-only Auth Seed (guarded by APP_SECRET header — 0 D1 calls, unblocks login even during D1 lockout)
      if (path === "/api/internal/seed-kv-auth" && method === "POST") {
        const secret = request.headers.get("X-Bootstrap-Secret") || "";
        if (!env.APP_SECRET || !constantTimeEqual(secret, env.APP_SECRET)) {
          return errorResponse(request, "Forbidden", 403);
        }
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        const name = String(body.name || "Arup").trim();
        const role = body.role === "member" ? "member" : "admin";
        if (!email || !password) return errorResponse(request, "email and password required", 400);
        const existingKv = env.MEDIA_KV ? await env.MEDIA_KV.get(`auth:user:${email}`, "json") : null;
        const pwHash = await hashPassword(password);
        const userObj = {
          id: existingKv?.id || body.id || makeId("usr"),
          email,
          name,
          role,
          password_hash: pwHash,
          created_at: existingKv?.created_at || new Date().toISOString(),
        };
        await saveUserToKv(env, userObj);
        return jsonResponse(request, { ok: true, email, role });
      }

      // Streamable HTTP MCP endpoint
      if (path === "/api/mcp" || path === "/mcp") {
        return await handleMcpRequest(request, env);
      }

      // Media file streaming (supports signed URLs or session/agent auth, GET & HEAD)
      const mediaFileMatch = path.match(/^\/api\/media\/file\/([^/]+)$/);
      if (mediaFileMatch && (method === "GET" || method === "HEAD")) {
        return await handleServeMedia(request, env, mediaFileMatch[1]);
      }

      // ── Bootstrap / Seed endpoint (guarded by APP_SECRET header) ──
      if (path === "/api/internal/seed" && method === "POST") {
        const secret = request.headers.get("X-Bootstrap-Secret") || "";
        if (!env.APP_SECRET || !constantTimeEqual(secret, env.APP_SECRET)) {
          return errorResponse(request, "Forbidden", 403);
        }
        const body = await request.json();
        const email = String(body.admin_email || "").trim().toLowerCase();
        const password = String(body.admin_password || "");
        const name = String(body.admin_name || "Arup").trim();
        if (!email || !password) return errorResponse(request, "admin_email and admin_password required", 400);

        // Upsert admin user
        let admin = await env.DB.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first();
        const pwHash = await hashPassword(password);
        if (!admin) {
          const adminId = makeId("usr");
          await env.DB.prepare(
            `INSERT INTO users (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, 'admin')`
          ).bind(adminId, email, name, pwHash).run();
          admin = { id: adminId, email, name, role: "admin", password_hash: pwHash };
        } else if (body.reset_password) {
          await env.DB.prepare(`UPDATE users SET password_hash = ?, role = 'admin' WHERE id = ?`).bind(pwHash, admin.id).run();
          admin.password_hash = pwHash;
        }
        await saveUserToKv(env, admin);

        // Create default Orca Agent key if none exists
        let createdAgentKey = null;
        const existingAgent = await env.DB.prepare(`SELECT id FROM agent_keys LIMIT 1`).first();
        if (!existingAgent) {
          const rawKey = `sk_slate_${randomHex(20)}`;
          const keyHash = await sha256Hex(rawKey);
          const keyPrefix = `${rawKey.slice(0, 14)}••••${rawKey.slice(-4)}`;
          await env.DB.prepare(
            `INSERT INTO agent_keys (id, name, key_prefix, key_hash, permissions, created_by)
             VALUES (?, 'Orca Agent', ?, ?, 'read_write_media', ?)`
          ).bind(makeId("agk"), keyPrefix, keyHash, admin.id).run();
          createdAgentKey = rawKey;
        }

        // Seed starter databases if empty
        const dbCount = await env.DB.prepare(`SELECT COUNT(*) as c FROM databases`).first();
        if (Number(dbCount?.c || 0) === 0) {
          const dbPipelineId = "db_content_pipeline";
          const dbScriptsId = "db_video_scripts";
          const dbIdeasId = "db_idea_dump";
          const dbTasksId = "db_agent_tasks";

          await env.DB.prepare(
            `INSERT INTO databases (id, title, icon, description, columns_json, views_json, position) VALUES
             (?, 'Content Pipeline', 'film', 'Track videos, scripts, ideas, and AI agent approvals', ?, ?, 0),
             (?, 'Video Scripts', 'file-text', 'Drafts, hooks, talking points, and voiceover scripts', ?, ?, 1),
             (?, 'Idea Dump', 'lightbulb', 'Fast capture board for raw content angles and references', ?, ?, 2),
             (?, 'Agent Tasks', 'bot', 'Assignments, research jobs, and deliverables for Orca & AI agents', ?, ?, 3)`
          ).bind(
            dbPipelineId, JSON.stringify(defaultColumnsForTemplate("content")), JSON.stringify(defaultViews()),
            dbScriptsId, JSON.stringify(defaultColumnsForTemplate("content")), JSON.stringify(defaultViews()),
            dbIdeasId, JSON.stringify(defaultColumnsForTemplate("ideas")), JSON.stringify(defaultViews()),
            dbTasksId, JSON.stringify(defaultColumnsForTemplate("tasks")), JSON.stringify(defaultViews())
          ).run();

          // Seed realistic starter rows in Content Pipeline
          const r1 = "row_ep04_agents";
          const r2 = "row_orca_demo";
          const r3 = "row_hook_ideas";
          const r4 = "row_podcast_12";
          const r5 = "row_idea_1";
          const r6 = "row_task_1";

          await env.DB.prepare(
            `INSERT INTO rows (id, database_id, title, icon, properties_json, blocks_json, approval_status, created_by, position) VALUES
             (?, ?, 'AI Agents Breakdown — Ep 04', 'video', ?, ?, 'needs_approval', 'Orca Agent', 0),
             (?, ?, 'Orca Workflow Demo Reel', 'clapperboard', ?, ?, 'needs_approval', 'Orca Agent', 1),
             (?, ?, 'Product Launch Hook Ideas', 'sparkles', ?, ?, 'none', 'Arup', 2),
             (?, ?, 'Weekly Podcast Clip #12', 'mic', ?, ?, 'approved', 'Orca Agent', 3),
             (?, ?, 'Behind-the-scenes: Connecting 5 AI Agents', 'lightbulb', ?, ?, 'none', 'Arup', 0),
             (?, ?, 'Research top 10 viral short-form hooks this week', 'bot', ?, ?, 'needs_approval', 'Orca Agent', 0)`
          ).bind(
            r1, dbPipelineId,
            JSON.stringify({ status: "Needs Approval", owner: "Orca Agent", format: "YouTube Short (9:16)", link: "https://youtube.com" }),
            JSON.stringify([
              { id: "b1", type: "heading2", text: "Hook (0:00 – 0:05)" },
              { id: "b2", type: "paragraph", text: "Most people think AI agents are just chatbots with longer prompts. Here is how an autonomous workflow actually plans, builds, and asks for your approval." },
              { id: "b3", type: "heading2", text: "Main Talking Points" },
              { id: "b4", type: "bullet", text: "Planning loop: breaking a content brief into script, voiceover, and rough cut." },
              { id: "b5", type: "bullet", text: "Shared workspace: every asset lands in Slate for 1-click team review." },
              { id: "b6", type: "bullet", text: "Human-in-the-loop: approve or request changes directly from the page." },
              { id: "b7", type: "callout", text: "CTA: Comment 'AGENTS' to get the full workflow template." },
            ]),
            r2, dbPipelineId,
            JSON.stringify({ status: "Needs Approval", owner: "Orca Agent", format: "Long-Form Video", link: "https://slate.app" }),
            JSON.stringify([
              { id: "b8", type: "heading2", text: "Shot List & Demo Flow" },
              { id: "b9", type: "todo", checked: true, text: "Record Orca pushing a new script into Slate via MCP" },
              { id: "b10", type: "todo", checked: true, text: "Attach rough-cut MP4 and voiceover MP3" },
              { id: "b11", type: "todo", checked: false, text: "Capture 1-click Approve notification" },
            ]),
            r3, dbPipelineId,
            JSON.stringify({ status: "Idea", owner: "Arup", format: "Script", link: "" }),
            JSON.stringify([
              { id: "b12", type: "paragraph", text: "Brainstorm 5 contrarian opening hooks for the upcoming launch reel." },
            ]),
            r4, dbPipelineId,
            JSON.stringify({ status: "Approved", owner: "Orca Agent", format: "YouTube Short (9:16)", link: "https://youtube.com" }),
            JSON.stringify([
              { id: "b13", type: "paragraph", text: "Trimmed 48-second clip from episode 12 with captions locked and approved for publishing." },
            ]),
            r5, dbIdeasId,
            JSON.stringify({ status: "Raw Idea", owner: "Arup", platform: "YouTube", link: "" }),
            JSON.stringify([
              { id: "b14", type: "paragraph", text: "Show the live dashboard of Orca and other agents dumping scripts, thumbnails, and video edits into one simple Notion-like board." },
            ]),
            r6, dbTasksId,
            JSON.stringify({ status: "Needs Approval", owner: "Orca Agent", priority: "High", due_date: "2026-12-20", link: "" }),
            JSON.stringify([
              { id: "b15", type: "heading2", text: "Research Findings" },
              { id: "b16", type: "bullet", text: "Pattern 1: Visual proof in the first 1.5 seconds boosts retention by 34%." },
              { id: "b17", type: "bullet", text: "Pattern 2: Show the before/after workflow live on screen instead of slides." },
            ])
          ).run();

          await env.DB.prepare(
            `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES
             (?, ?, 'Orca Agent', 'agent', 'submitted', 'Drafted the full script and talking points for Ep 04 — ready for your approval.'),
             (?, ?, 'Orca Agent', 'agent', 'submitted', 'Uploaded demo shot list and marked ready for team review.'),
             (?, ?, 'Arup', 'human', 'approved', 'Looks clean! Approved for publishing.')`
          ).bind(makeId("cmt"), r1, makeId("cmt"), r2, makeId("cmt"), r4).run();
        }

        return jsonResponse(request, { ok: true, admin_email: email, orca_api_key: createdAgentKey });
      }

      // ── Auth Routes (KV-first + Stateless HMAC v2 Sessions — survives D1 quota exhaustion!) ──
      if (path === "/api/auth/login" && method === "POST") {
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        if (!email || !password) return errorResponse(request, "Email and password are required", 400);

        let user = null;
        let verified = false;
        let d1Degraded = false;

        // 1. Check KV auth mirror first (0 D1 reads, works even when D1 is exhausted!)
        if (env.MEDIA_KV) {
          try {
            const kvUser = await env.MEDIA_KV.get(`auth:user:${email}`, "json");
            if (kvUser && (await verifyPassword(password, kvUser.password_hash))) {
              user = kvUser;
              verified = true;
            }
          } catch {}
        }

        // 2. Fall back to D1 if KV missed or password didn't match cached hash
        if (!verified) {
          try {
            const dbUser = await env.DB.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first();
            if (dbUser && (await verifyPassword(password, dbUser.password_hash))) {
              user = dbUser;
              verified = true;
              await saveUserToKv(env, dbUser);
            }
          } catch (err) {
            if (isD1QuotaError(err)) {
              d1Degraded = true;
            } else {
              throw err;
            }
          }
        }

        if (!verified || !user) {
          if (d1Degraded) {
            return jsonResponse(
              request,
              {
                error: `Invalid credentials or account not yet cached for D1-free login. If you're a new member, try again after ${D1_QUOTA_RESET_LABEL}.`,
                degraded: true,
                degraded_reason: "d1_quota",
              },
              401,
              degradedHeaders()
            );
          }
          return errorResponse(request, "Invalid email or password", 401);
        }

        // Issue stateless HMAC-signed v2 session token (0 D1 writes, 0 D1 reads on every future request!)
        const rawToken = await issueSessionToken(env.APP_SECRET, user);
        const cookie = `slate_session=${rawToken}; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=${SESSION_TTL_SECONDS}`;
        return jsonResponse(
          request,
          {
            user: { id: user.id, email: user.email, name: user.name, role: user.role },
            sessionToken: rawToken,
          },
          200,
          { "Set-Cookie": cookie }
        );
      }

      if (path === "/api/auth/logout" && method === "POST") {
        const cookies = parseCookies(request.headers.get("Cookie"));
        const token = cookies.slate_session || request.headers.get("X-Slate-Session");
        if (token) {
          const tokenHash = await sha256Hex(token);
          revokedTokenHashes.add(tokenHash);
          if (!token.startsWith("v2.")) {
            if (env.MEDIA_KV) {
              try {
                await env.MEDIA_KV.delete(`auth:session:${tokenHash}`);
              } catch {}
            }
            try {
              await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
            } catch {}
          }
        }
        return jsonResponse(
          request,
          { ok: true },
          200,
          { "Set-Cookie": "slate_session=; Path=/; HttpOnly; SameSite=Lax; Secure; Max-Age=0" }
        );
      }

      if (path === "/api/auth/me" && method === "GET") {
        const user = await getSessionUser(request, env);
        if (!user) return errorResponse(request, "Unauthorized", 401);
        return jsonResponse(request, {
          user,
          workerUrl: env.PUBLIC_WORKER_URL || url.origin,
          storageBackend: env.MEDIA_R2 ? "r2" : "kv",
          d1Optimized: d1OptStatus === "ready",
        });
      }

      // ── Agent REST API (/api/agent/*) ──
      if (path === "/api/agent" || path.startsWith("/api/agent/")) {
        const agent = await getAgentFromRequest(request, env);
        if (!agent) return errorResponse(request, "Unauthorized agent key", 401);
        const actor = { kind: "agent", id: agent.id, name: agent.name, role: "agent", agent };
        const perms = agent.permissions || "read_write_media";

        if (method !== "GET" && perms === "read_only") {
          return errorResponse(request, "Permission denied: this agent key is read-only", 403);
        }

        if (path === "/api/agent/me" && method === "GET") {
          const dbs = await env.DB.prepare(`SELECT id, title, icon, description FROM databases ORDER BY position ASC`).all();
          return jsonResponse(request, { agent, tables: dbs.results || [] });
        }

        if (path === "/api/agent/tables" && method === "GET") {
          const optReady = await ensureD1Optimized(env);
          const res = await env.DB.prepare(
            optReady
              ? `SELECT d.* FROM databases d ORDER BY d.position ASC`
              : `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id) as row_count
                 FROM databases d ORDER BY d.position ASC`
          ).all();
          return jsonResponse(request, { tables: (res.results || []).map(serializeDatabase) });
        }

        if (path === "/api/agent/tables" && method === "POST") {
          const body = await request.json();
          const table = await createTableDomain(env, body);
          return jsonResponse(request, { table }, 201);
        }

        const agentTableId = path.match(/^\/api\/agent\/tables\/([^/]+)$/);
        if (agentTableId && method === "PATCH") {
          const body = await request.json();
          const table = await updateTableDomain(env, agentTableId[1], body);
          return jsonResponse(request, { table });
        }
        if (agentTableId && method === "DELETE") {
          const out = await deleteTableDomain(env, agentTableId[1]);
          return jsonResponse(request, out);
        }

        const agentTableRowsBatch = path.match(/^\/api\/agent\/tables\/([^/]+)\/rows\/batch$/);
        if (agentTableRowsBatch && method === "POST") {
          const body = await request.json();
          const result = await createRowsBatchDomain(
            env,
            request.url,
            agentTableRowsBatch[1],
            actor,
            body.rows,
            Boolean(body.return_full_rows)
          );
          return jsonResponse(request, result, 201);
        }

        const agentTableRows = path.match(/^\/api\/agent\/tables\/([^/]+)\/rows$/);
        if (agentTableRows && method === "GET") {
          const groupBy = url.searchParams.get("group_by");
          const queryOpts = {
            limit: url.searchParams.get("limit") || 100,
            offset: url.searchParams.get("offset") || 0,
            per_group_limit: url.searchParams.get("per_group_limit") || 25,
            status: url.searchParams.get("status") || undefined,
            filter_col: url.searchParams.get("filter_col") || undefined,
            filter_val: url.searchParams.get("filter_val") || undefined,
            filter_col2: url.searchParams.get("filter_col2") || undefined,
            filter_val2: url.searchParams.get("filter_val2") || undefined,
            approval_status: url.searchParams.get("approval_status") || undefined,
            q: url.searchParams.get("q") || undefined,
            sort: url.searchParams.get("sort") || undefined,
            include_subpages: url.searchParams.get("include_subpages") === "true",
            include_body: url.searchParams.get("include_body") === "true",
          };
          const result = groupBy
            ? await groupDatabaseRowsDomain(env, request.url, agentTableRows[1], groupBy, queryOpts)
            : await queryDatabaseRowsDomain(env, request.url, agentTableRows[1], queryOpts);
          return jsonResponse(request, result);
        }
        if (agentTableRows && method === "POST") {
          const body = await request.json();
          const row = await createRowDomain(env, request.url, agentTableRows[1], actor, body);
          return jsonResponse(request, { row }, 201);
        }

        if (path === "/api/agent/rows/batch-update" && method === "POST") {
          const body = await request.json();
          const result = await updateRowsBatchDomain(env, actor, body.updates);
          return jsonResponse(request, result);
        }

        if (path === "/api/agent/rows/delete-batch" && method === "POST") {
          const body = await request.json();
          const result = await deleteRowsBatchDomain(env, body.row_ids);
          return jsonResponse(request, result);
        }

        const agentRowMatch = path.match(/^\/api\/agent\/rows\/([^/]+)$/);
        if (agentRowMatch && method === "GET") {
          const row = await getFullRow(env, request.url, agentRowMatch[1]);
          if (!row) return errorResponse(request, "Row not found", 404);
          return jsonResponse(request, { row });
        }
        if (agentRowMatch && method === "PATCH") {
          const body = await request.json();
          const row = await updateRowDomain(env, request.url, agentRowMatch[1], actor, body);
          return jsonResponse(request, { row });
        }
        if (agentRowMatch && method === "DELETE") {
          const out = await deleteRowDomain(env, agentRowMatch[1]);
          return jsonResponse(request, out);
        }

        const agentCommentMatch = path.match(/^\/api\/agent\/rows\/([^/]+)\/comments$/);
        if (agentCommentMatch && method === "POST") {
          const body = await request.json();
          if (!body.body?.trim()) return errorResponse(request, "Comment body required", 400);
          const cmtId = makeId("cmt");
          await env.DB.prepare(
            `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES (?, ?, ?, 'agent', 'comment', ?)`
          ).bind(cmtId, agentCommentMatch[1], actor.name, body.body.trim()).run();
          return jsonResponse(request, { id: cmtId, ok: true }, 201);
        }

        const agentUploadMatch = path.match(/^\/api\/agent\/rows\/([^/]+)\/upload$/);
        if (agentUploadMatch && method === "POST") {
          if (perms !== "read_write_media") {
            return errorResponse(request, "Permission denied: key lacks media upload permission", 403);
          }
          const rowId = agentUploadMatch[1];
          const row = await env.DB.prepare(`SELECT id FROM rows WHERE id = ?`).bind(rowId).first();
          if (!row) return errorResponse(request, "Row not found", 404);
          const contentType = (request.headers.get("Content-Type") || "").toLowerCase();
          let columnId = String(request.headers.get("X-Column-Id") || url.searchParams.get("column_id") || "");
          let filename = "";
          let mimeType = "";
          let bytes = null;

          if (contentType.includes("application/json")) {
            const body = await request.json();
            if (body.column_id) columnId = String(body.column_id);
            if (body.url && !body.base64) {
              const att = await executeMcpTool(env, request.url, actor, "attach_media_url", {
                row_id: rowId,
                url: body.url,
                filename: body.filename,
                media_type: body.media_type,
              });
              if (columnId) {
                await env.DB.prepare(`UPDATE attachments SET column_id = ? WHERE id = ?`).bind(columnId, att.id).run();
                att.column_id = columnId;
              }
              return jsonResponse(request, { attachment: att }, 201);
            }
            if (body.base64) {
              const b64 = String(body.base64).replace(/^data:[^;]+;base64,/, "");
              const binStr = atob(b64);
              bytes = new Uint8Array(binStr.length);
              for (let i = 0; i < binStr.length; i++) bytes[i] = binStr.charCodeAt(i);
              filename = String(body.filename || `upload_${Date.now()}`);
              mimeType = inferMimeType(body.mime_type || "", filename);
            } else {
              return errorResponse(request, "Provide url, base64, multipart/form-data file, or raw binary body with X-Filename header", 400);
            }
          } else if (contentType.includes("multipart/form-data")) {
            const formData = await request.formData();
            let uploadedFile = null;
            for (const key of ["file", "media", "video", "image", "audio", "attachment"]) {
              const v = formData.get(key);
              if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
                uploadedFile = v;
                break;
              }
            }
            if (!uploadedFile) {
              for (const [, v] of formData.entries()) {
                if (v && typeof v === "object" && typeof v.arrayBuffer === "function") {
                  uploadedFile = v;
                  break;
                }
              }
            }
            if (!uploadedFile) {
              return errorResponse(request, "No file field found in multipart/form-data upload", 400);
            }
            const formFilename = formData.get("filename");
            const formCol = formData.get("column_id");
            if (typeof formCol === "string" && formCol.trim()) columnId = formCol.trim();
            filename = decodeURIComponent(
              request.headers.get("X-Filename") ||
              (typeof formFilename === "string" && formFilename.trim() ? formFilename.trim() : "") ||
              uploadedFile.name ||
              `upload_${Date.now()}`
            );
            mimeType = inferMimeType(request.headers.get("X-Mime-Type") || uploadedFile.type || "", filename);
            bytes = new Uint8Array(await uploadedFile.arrayBuffer());
          } else {
            // Raw binary upload (auto-chunked into 4 MiB chunks)
            const rawBytes = new Uint8Array(await request.arrayBuffer());
            const unwrapped = stripMultipartEnvelopeIfPresent(rawBytes);
            bytes = unwrapped.bytes;
            filename = decodeURIComponent(
              request.headers.get("X-Filename") || unwrapped.filename || `upload_${Date.now()}`
            );
            mimeType = inferMimeType(
              request.headers.get("X-Mime-Type") || unwrapped.mimeType || contentType,
              filename
            );
          }

          const attId = makeId("att");
          const storageKey = `media/${attId}`;
          const backend = env.MEDIA_R2 ? "r2" : "kv";
          const chunkCount = Math.max(1, Math.ceil(bytes.length / CHUNK_SIZE));
          for (let i = 0; i < chunkCount; i++) {
            await putChunk(env, storageKey, i, bytes.subarray(i * CHUNK_SIZE, (i + 1) * CHUNK_SIZE));
          }
          const mediaType = inferMediaType(mimeType, filename);
          await env.DB.prepare(
            `INSERT INTO attachments (id, row_id, column_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, chunk_count, chunk_size, uploaded_by)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).bind(attId, rowId, columnId, filename, mimeType, mediaType, bytes.length, backend, storageKey, chunkCount, CHUNK_SIZE, actor.name).run();
          await env.DB.prepare(
            `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES (?, ?, ?, 'agent', 'uploaded', ?)`
          ).bind(makeId("cmt"), rowId, actor.name, `Uploaded ${filename}`).run();
          const created = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attId).first();
          return jsonResponse(request, { attachment: await serializeAttachment(env, request.url, created) }, 201);
        }

        if (path === "/api/agent/approvals" && method === "GET") {
          const rows = await executeMcpTool(env, request.url, actor, "check_approvals", {
            filter: url.searchParams.get("filter") || "all",
          });
          return jsonResponse(request, { items: rows });
        }

        return errorResponse(request, "Unknown agent endpoint", 404);
      }

      // ── Authenticated App Routes (User Session or Agent Key for media init/chunk/complete) ──
      const actor = await getActor(request, env);
      if (!actor) return errorResponse(request, "Unauthorized", 401);

      // Media chunked upload routes (both humans & agents)
      if (path === "/api/media/init" && method === "POST") {
        const body = await request.json();
        const { row_id, filename, mime_type, size_bytes, column_id } = body;
        if (!row_id || !filename) return errorResponse(request, "row_id and filename required", 400);
        const row = await env.DB.prepare(`SELECT id FROM rows WHERE id = ?`).bind(row_id).first();
        if (!row) return errorResponse(request, "Row not found", 404);
        const attId = makeId("att");
        const storageKey = `media/${attId}`;
        const backend = env.MEDIA_R2 ? "r2" : "kv";
        const size = Number(size_bytes || 0);
        const chunkCount = Math.max(1, Math.ceil(size / CHUNK_SIZE));
        const mediaType = inferMediaType(mime_type, filename);
        await env.DB.prepare(
          `INSERT INTO attachments (id, row_id, column_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, chunk_count, chunk_size, uploaded_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).bind(attId, row_id, String(column_id || ""), filename, mime_type || "application/octet-stream", mediaType, size, backend, storageKey, chunkCount, CHUNK_SIZE, actor.name).run();
        const workerOrigin = env.PUBLIC_WORKER_URL || url.origin;
        return jsonResponse(request, {
          attachmentId: attId,
          chunkSize: CHUNK_SIZE,
          chunkCount,
          uploadBaseUrl: `${workerOrigin}/api/media/chunk/${attId}`,
        }, 201);
      }

      const chunkMatch = path.match(/^\/api\/media\/chunk\/([^/]+)\/(\d+)$/);
      if (chunkMatch && method === "PUT") {
        const [, attId, idxStr] = chunkMatch;
        const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attId).first();
        if (!att) return errorResponse(request, "Upload session not found", 404);
        const bytes = new Uint8Array(await request.arrayBuffer());
        await putChunk(env, att.storage_key, parseInt(idxStr, 10), bytes);
        return jsonResponse(request, { ok: true, index: parseInt(idxStr, 10), bytes: bytes.length });
      }

      const completeMatch = path.match(/^\/api\/media\/complete\/([^/]+)$/);
      if (completeMatch && method === "POST") {
        const attId = completeMatch[1];
        const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attId).first();
        if (!att) return errorResponse(request, "Attachment not found", 404);
        await env.DB.prepare(
          `UPDATE rows SET updated_at = datetime('now') WHERE id = ?`
        ).bind(att.row_id).run();
        await env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES (?, ?, ?, ?, 'uploaded', ?)`
        ).bind(makeId("cmt"), att.row_id, actor.name, actor.kind === "agent" ? "agent" : "human", `Uploaded ${att.filename}`).run();
        return jsonResponse(request, { attachment: await serializeAttachment(env, request.url, att) });
      }

      // From here on, require human session user
      if (actor.kind !== "user") return errorResponse(request, "User session required", 403);
      const user = actor.user;

      // ── Team Management ──
      if (path === "/api/team" && method === "GET") {
        try {
          const res = await env.DB.prepare(
            `SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC`
          ).all();
          const payload = { members: res.results || [] };
          await saveSnapshotThrottled(env, "team", payload);
          return jsonResponse(request, payload);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, "team");
            return jsonResponse(
              request,
              {
                ...(snap?.data || { members: [user] }),
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: snap?.saved_at || null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders(snap?.saved_at)
            );
          }
          throw err;
        }
      }

      if (path === "/api/team" && method === "POST") {
        if (user.role !== "admin") return errorResponse(request, "Admin access required", 403);
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        const role = body.role === "admin" ? "admin" : "member";
        const name = String(body.name || email.split("@")[0] || "Team Member").trim();
        if (!email || !email.includes("@")) return errorResponse(request, "Valid email is required", 400);
        if (password.length < 4) return errorResponse(request, "Password must be at least 4 characters", 400);

        const existing = await env.DB.prepare(`SELECT id FROM users WHERE email = ?`).bind(email).first();
        if (existing) return errorResponse(request, "A user with this email already exists", 409);

        const id = makeId("usr");
        const pwHash = await hashPassword(password);
        const createdAt = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO users (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?)`
        ).bind(id, email, name, pwHash, role).run();
        await saveUserToKv(env, { id, email, name, role, password_hash: pwHash, created_at: createdAt });
        return jsonResponse(request, { member: { id, email, name, role, created_at: createdAt } }, 201);
      }

      const teamIdMatch = path.match(/^\/api\/team\/([^/]+)$/);
      if (teamIdMatch && method === "PATCH") {
        if (user.role !== "admin") return errorResponse(request, "Admin access required", 403);
        const targetId = teamIdMatch[1];
        const body = await request.json();
        const existing = await env.DB.prepare(`SELECT * FROM users WHERE id = ?`).bind(targetId).first();
        if (!existing) return errorResponse(request, "Member not found", 404);
        const nextName = body.name ? String(body.name).trim() : existing.name;
        const nextRole = body.role === "admin" || body.role === "member" ? body.role : existing.role;
        const nextHash = body.password && String(body.password).length >= 4
          ? await hashPassword(String(body.password))
          : existing.password_hash;
        await env.DB.prepare(
          `UPDATE users SET name = ?, role = ?, password_hash = ? WHERE id = ?`
        ).bind(nextName, nextRole, nextHash, targetId).run();
        await saveUserToKv(env, {
          id: targetId,
          email: existing.email,
          name: nextName,
          role: nextRole,
          password_hash: nextHash,
          created_at: existing.created_at,
        });
        return jsonResponse(request, { ok: true, member: { id: targetId, email: existing.email, name: nextName, role: nextRole } });
      }

      if (teamIdMatch && method === "DELETE") {
        if (user.role !== "admin") return errorResponse(request, "Admin access required", 403);
        const targetId = teamIdMatch[1];
        if (targetId === user.id) return errorResponse(request, "You cannot remove your own admin account", 400);
        const existing = await env.DB.prepare(`SELECT email FROM users WHERE id = ?`).bind(targetId).first();
        await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetId).run();
        if (existing?.email) await deleteUserFromKv(env, existing.email);
        return jsonResponse(request, { ok: true });
      }

      // ── Agent Keys ──
      if (path === "/api/agents" && method === "GET") {
        try {
          const res = await env.DB.prepare(
            `SELECT id, name, key_prefix, permissions, last_seen_at, created_at FROM agent_keys ORDER BY created_at DESC`
          ).all();
          const payload = { agents: res.results || [], mcp_tools: MCP_TOOLS };
          await saveSnapshotThrottled(env, "agents", { agents: res.results || [] });
          return jsonResponse(request, payload);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, "agents");
            return jsonResponse(
              request,
              {
                agents: snap?.data?.agents || [],
                mcp_tools: MCP_TOOLS,
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: snap?.saved_at || null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders(snap?.saved_at)
            );
          }
          throw err;
        }
      }

      if (path === "/api/agents" && method === "POST") {
        const body = await request.json();
        const name = String(body.name || "AI Agent").trim();
        const permissions = String(body.permissions || "read_write_media");
        const rawKey = `sk_slate_${randomHex(20)}`;
        const keyHash = await sha256Hex(rawKey);
        const keyPrefix = `${rawKey.slice(0, 14)}••••${rawKey.slice(-4)}`;
        const id = makeId("agk");
        const createdAt = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO agent_keys (id, name, key_prefix, key_hash, permissions, created_by)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(id, name, keyPrefix, keyHash, permissions, user.id).run();
        const agentObj = { id, name, key_prefix: keyPrefix, permissions, last_seen_at: null, created_at: createdAt };
        await saveAgentToKv(env, keyHash, agentObj);
        return jsonResponse(request, { agent: agentObj, raw_key: rawKey }, 201);
      }

      const agentIdMatch = path.match(/^\/api\/agents\/([^/]+)$/);
      if (agentIdMatch && method === "DELETE") {
        const existing = await env.DB.prepare(`SELECT key_hash FROM agent_keys WHERE id = ?`).bind(agentIdMatch[1]).first();
        await env.DB.prepare(`DELETE FROM agent_keys WHERE id = ?`).bind(agentIdMatch[1]).run();
        if (existing?.key_hash) await deleteAgentFromKv(env, existing.key_hash);
        return jsonResponse(request, { ok: true });
      }

      // ── Databases (Tables) ──
      if (path === "/api/databases" && method === "GET") {
        try {
          const cached = await edgeCacheGet("/api/databases");
          if (cached) return jsonResponse(request, cached);
          const optReady = await ensureD1Optimized(env);
          const [dbsRes, pendingRes] = await Promise.all([
            env.DB.prepare(
              optReady
                ? `SELECT d.* FROM databases d WHERE COALESCE(d.kind, 'table') = 'table' ORDER BY d.position ASC, d.created_at ASC`
                : `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id AND r.parent_row_id IS NULL) as row_count
                   FROM databases d WHERE COALESCE(d.kind, 'table') = 'table' ORDER BY d.position ASC, d.created_at ASC`
            ).all(),
            env.DB.prepare(`SELECT COUNT(*) as cnt FROM rows WHERE approval_status = 'needs_approval'`).first(),
          ]);
          const payload = {
            databases: (dbsRes.results || []).map(serializeDatabase),
            pending_approvals: Number(pendingRes?.cnt || 0),
          };
          await edgeCachePut("/api/databases", payload, 60);
          await saveSnapshotThrottled(env, "databases", payload);
          return jsonResponse(request, payload);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, "databases");
            return jsonResponse(
              request,
              {
                ...(snap?.data || { databases: [], pending_approvals: 0 }),
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: snap?.saved_at || null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders(snap?.saved_at)
            );
          }
          throw err;
        }
      }

      // ── Standalone Docs & Notes ──
      if (path === "/api/docs" && method === "GET") {
        try {
          const cached = await edgeCacheGet("/api/docs");
          if (cached) return jsonResponse(request, cached);
          await ensureD1Optimized(env);
          const [docDb, rowsRes] = await Promise.all([
            env.DB.prepare(`SELECT * FROM databases WHERE id = 'db_workspace_docs'`).first(),
            env.DB.prepare(
              `SELECT * FROM rows WHERE database_id = 'db_workspace_docs' AND parent_row_id IS NULL ORDER BY updated_at DESC`
            ).all(),
          ]);
          const docs = await enrichRows(env, request.url, rowsRes.results || []);
          const payload = {
            database: docDb ? serializeDatabase(docDb) : null,
            docs,
          };
          await edgeCachePut("/api/docs", payload, 60);
          await saveSnapshotThrottled(env, "docs", payload);
          return jsonResponse(request, payload);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, "docs");
            return jsonResponse(
              request,
              {
                ...(snap?.data || { database: null, docs: [] }),
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: snap?.saved_at || null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders(snap?.saved_at)
            );
          }
          throw err;
        }
      }

      if (path === "/api/docs" && method === "POST") {
        const body = await request.json();
        const row = await createRowDomain(env, request.url, "db_workspace_docs", actor, body);
        return jsonResponse(request, { doc: row }, 201);
      }

      if (path === "/api/databases" && method === "POST") {
        const body = await request.json();
        const database = await createTableDomain(env, body);
        return jsonResponse(request, { database }, 201);
      }

      const dbIdMatch = path.match(/^\/api\/databases\/([^/]+)$/);
      if (dbIdMatch && method === "PATCH") {
        const body = await request.json();
        const database = await updateTableDomain(env, dbIdMatch[1], body);
        return jsonResponse(request, { database });
      }

      if (dbIdMatch && method === "DELETE") {
        const out = await deleteTableDomain(env, dbIdMatch[1]);
        return jsonResponse(request, out);
      }

      // ── Rows & Pages ──
      const dbRowsMatch = path.match(/^\/api\/databases\/([^/]+)\/rows$/);
      if (dbRowsMatch && method === "GET") {
        const dbId = dbRowsMatch[1];
        const groupBy = url.searchParams.get("group_by");
        const queryOpts = {
          limit: url.searchParams.get("limit") || 100,
          offset: url.searchParams.get("offset") || 0,
          per_group_limit: url.searchParams.get("per_group_limit") || 25,
          q: url.searchParams.get("q") || undefined,
          status: url.searchParams.get("status") || undefined,
          filter_col: url.searchParams.get("filter_col") || undefined,
          filter_val: url.searchParams.get("filter_val") || undefined,
          filter_col2: url.searchParams.get("filter_col2") || undefined,
          filter_val2: url.searchParams.get("filter_val2") || undefined,
          sort: url.searchParams.get("sort") || undefined,
          include_subpages: url.searchParams.get("include_subpages") === "true",
          include_body: url.searchParams.get("include_body") === "true",
        };
        const isDefaultView =
          !queryOpts.q &&
          !queryOpts.status &&
          !queryOpts.filter_col &&
          !queryOpts.filter_col2 &&
          !queryOpts.include_subpages &&
          Number(queryOpts.offset || 0) === 0;
        const cacheKey = `${path}${url.search}`;
        const snapKey = groupBy ? `board:${dbId}:${groupBy}` : `rows:${dbId}`;
        try {
          const cached = await edgeCacheGet(cacheKey);
          if (cached) return jsonResponse(request, cached);
          const result = groupBy
            ? await groupDatabaseRowsDomain(env, request.url, dbId, groupBy, queryOpts)
            : await queryDatabaseRowsDomain(env, request.url, dbId, queryOpts);
          await edgeCachePut(cacheKey, result, groupBy ? 120 : 60);
          if (isDefaultView) {
            await saveSnapshotThrottled(env, snapKey, result);
          }
          return jsonResponse(request, result);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, snapKey);
            if (snap?.data) {
              return jsonResponse(
                request,
                {
                  ...snap.data,
                  degraded: true,
                  degraded_reason: "d1_quota",
                  snapshot_at: snap.saved_at,
                  reset_at: D1_QUOTA_RESET_LABEL,
                },
                200,
                degradedHeaders(snap.saved_at)
              );
            }
            const emptyPayload = groupBy
              ? { group_by: groupBy, total: 0, per_group_limit: 25, groups: {} }
              : { rows: [], total: 0, limit: 60, offset: 0, has_more: false, next_offset: null };
            return jsonResponse(
              request,
              {
                ...emptyPayload,
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders()
            );
          }
          throw err;
        }
      }

      if (dbRowsMatch && method === "POST") {
        const body = await request.json();
        const row = await createRowDomain(env, request.url, dbRowsMatch[1], actor, body);
        return jsonResponse(request, { row }, 201);
      }

      if (path === "/api/approvals" && method === "GET") {
        try {
          const cached = await edgeCacheGet("/api/approvals");
          if (cached) return jsonResponse(request, cached);
          await ensureD1Optimized(env);
          const res = await env.DB.prepare(
            `SELECT r.*, d.title as database_title
             FROM rows r JOIN databases d ON d.id = r.database_id
             WHERE r.approval_status != 'none'
             ORDER BY CASE r.approval_status WHEN 'needs_approval' THEN 0 WHEN 'changes_requested' THEN 1 ELSE 2 END, r.updated_at DESC
             LIMIT 100`
          ).all();
          const rows = await enrichRows(env, request.url, res.results || []);
          const payload = { items: rows };
          await edgeCachePut("/api/approvals", payload, 60);
          await saveSnapshotThrottled(env, "approvals", payload);
          return jsonResponse(request, payload);
        } catch (err) {
          if (isD1QuotaError(err)) {
            const snap = await loadSnapshot(env, "approvals");
            return jsonResponse(
              request,
              {
                ...(snap?.data || { items: [] }),
                degraded: true,
                degraded_reason: "d1_quota",
                snapshot_at: snap?.saved_at || null,
                reset_at: D1_QUOTA_RESET_LABEL,
              },
              200,
              degradedHeaders(snap?.saved_at)
            );
          }
          throw err;
        }
      }

      if (path === "/api/rows/lookup" && method === "GET") {
        const dbId = (url.searchParams.get("database_id") || "").trim();
        const q = (url.searchParams.get("q") || "").trim();
        const limit = Math.min(50, Math.max(1, parseInt(url.searchParams.get("limit") || "30", 10) || 30));
        let sql = `SELECT r.id, r.database_id, r.title, r.icon, r.approval_status, r.updated_at, d.title as database_title
                   FROM rows r JOIN databases d ON d.id = r.database_id
                   WHERE r.parent_row_id IS NULL`;
        const binds = [];
        if (dbId) {
          sql += ` AND r.database_id = ?`;
          binds.push(dbId);
        } else {
          sql += ` AND COALESCE(d.kind, 'table') = 'table'`;
        }
        if (q) {
          sql += ` AND r.title LIKE ?`;
          binds.push(`%${q}%`);
        }
        sql += ` ORDER BY r.updated_at DESC LIMIT ?`;
        binds.push(limit);
        const res = await env.DB.prepare(sql).bind(...binds).all();
        return jsonResponse(request, { rows: res.results || [] });
      }

      if (path === "/api/search" && method === "GET") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q) return jsonResponse(request, { results: [] });
        await ensureD1Optimized(env);
        const ftsQuery = d1FtsReady ? buildFtsQuery(q) : "";
        let res;
        if (ftsQuery) {
          res = await env.DB.prepare(
            `SELECT r.id, r.database_id, r.title, r.icon, r.approval_status, r.updated_at, d.title as database_title
             FROM rows_fts f
             JOIN rows r ON r.id = f.row_id
             JOIN databases d ON d.id = r.database_id
             WHERE rows_fts MATCH ?
             ORDER BY CASE WHEN LOWER(r.title) LIKE LOWER(?) THEN 0 ELSE 1 END, r.updated_at DESC LIMIT 25`
          ).bind(ftsQuery, `%${q}%`).all();
        } else {
          res = await env.DB.prepare(
            `SELECT r.id, r.database_id, r.title, r.icon, r.approval_status, r.updated_at, d.title as database_title
             FROM rows r JOIN databases d ON d.id = r.database_id
             WHERE r.title LIKE ? OR r.properties_json LIKE ? OR (CASE WHEN r.doc_html != '' THEN r.doc_html ELSE r.blocks_json END) LIKE ?
             ORDER BY CASE WHEN LOWER(r.title) LIKE LOWER(?) THEN 0 ELSE 1 END, r.updated_at DESC LIMIT 25`
          ).bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).all();
        }
        return jsonResponse(request, { results: res.results || [] });
      }

      const rowIdMatch = path.match(/^\/api\/rows\/([^/]+)$/);
      if (rowIdMatch && method === "GET") {
        const rowId = rowIdMatch[1];
        try {
          const cached = await edgeCacheGet(`/api/rows/${rowId}`);
          if (cached) return jsonResponse(request, { row: cached });
          const row = await getFullRow(env, request.url, rowId);
          if (!row) return errorResponse(request, "Row not found", 404);
          await edgeCachePut(`/api/rows/${rowId}`, row, 45);
          return jsonResponse(request, { row });
        } catch (err) {
          if (isD1QuotaError(err)) {
            return jsonResponse(
              request,
              {
                error: `Cloudflare D1 free daily limit reached — full page details will resume at ${D1_QUOTA_RESET_LABEL}.`,
                degraded: true,
                degraded_reason: "d1_quota",
              },
              503,
              degradedHeaders()
            );
          }
          throw err;
        }
      }

      if (rowIdMatch && method === "PATCH") {
        const body = await request.json();
        const minimal = url.searchParams.get("minimal") === "1";
        const row = await updateRowDomain(env, request.url, rowIdMatch[1], actor, body, { minimal });
        return jsonResponse(request, { row });
      }

      if (rowIdMatch && method === "DELETE") {
        const id = rowIdMatch[1];
        const atts = await env.DB.prepare(`SELECT * FROM attachments WHERE row_id = ?`).bind(id).all();
        for (const a of atts.results || []) await deleteStoredFile(env, a);
        if (await ensureD1Optimized(env)) {
          await env.DB.prepare(`DELETE FROM row_links WHERE source_row_id = ? OR target_row_id = ?`).bind(id, id).run();
        }
        await env.DB.prepare(`DELETE FROM rows WHERE id = ?`).bind(id).run();
        bumpCacheEpoch();
        return jsonResponse(request, { ok: true });
      }

      const rowReviewMatch = path.match(/^\/api\/rows\/([^/]+)\/review$/);
      if (rowReviewMatch && method === "POST") {
        const body = await request.json();
        const row = await reviewRowDomain(env, request.url, rowReviewMatch[1], actor, body.decision, body.feedback || "");
        return jsonResponse(request, { row });
      }

      const rowCommentMatch = path.match(/^\/api\/rows\/([^/]+)\/comments$/);
      if (rowCommentMatch && method === "POST") {
        const body = await request.json();
        if (!body.body?.trim()) return errorResponse(request, "Comment cannot be empty", 400);
        const id = makeId("cmt");
        const createdAt = new Date().toISOString();
        const trimmed = body.body.trim();
        await env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES (?, ?, ?, 'human', 'comment', ?)`
        ).bind(id, rowCommentMatch[1], user.name, trimmed).run();
        bumpCacheEpoch();
        return jsonResponse(
          request,
          {
            comment: {
              id,
              row_id: rowCommentMatch[1],
              author_name: user.name,
              author_type: "human",
              action: "comment",
              body: trimmed,
              created_at: createdAt,
            },
          },
          201
        );
      }

      const rowLinkAttMatch = path.match(/^\/api\/rows\/([^/]+)\/attachments\/link$/);
      if (rowLinkAttMatch && method === "POST") {
        const rowId = rowLinkAttMatch[1];
        const body = await request.json();
        const externalUrl = String(body.url || "").trim();
        if (!externalUrl) return errorResponse(request, "URL is required", 400);
        const filename = String(body.filename || externalUrl.replace(/^https?:\/\//, "").slice(0, 48)).trim();
        const mediaType = body.media_type || inferMediaType("", externalUrl);
        const columnId = String(body.column_id || "");
        const attId = makeId("att");
        const createdAt = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO attachments (id, row_id, column_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
           VALUES (?, ?, ?, ?, 'application/octet-stream', ?, 0, 'external', '', ?, ?)`
        ).bind(attId, rowId, columnId, filename, mediaType, externalUrl, user.name).run();
        bumpCacheEpoch();
        return jsonResponse(
          request,
          {
            attachment: await serializeAttachment(env, request.url, {
              id: attId,
              row_id: rowId,
              column_id: columnId,
              filename,
              mime_type: "application/octet-stream",
              media_type: mediaType,
              size_bytes: 0,
              storage_backend: "external",
              external_url: externalUrl,
              uploaded_by: user.name,
              created_at: createdAt,
            }),
          },
          201
        );
      }

      const attIdMatch = path.match(/^\/api\/attachments\/([^/]+)$/);
      if (attIdMatch && method === "DELETE") {
        const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attIdMatch[1]).first();
        if (!att) return errorResponse(request, "Attachment not found", 404);
        await deleteStoredFile(env, att);
        await env.DB.prepare(`DELETE FROM attachments WHERE id = ?`).bind(att.id).run();
        bumpCacheEpoch();
        return jsonResponse(request, { ok: true });
      }

      return errorResponse(request, "Not found", 404);
    } catch (err) {
      if (err && typeof err === "object" && "status" in err) {
        return errorResponse(request, err.message, err.status);
      }
      if (isD1QuotaError(err)) {
        return jsonResponse(
          request,
          {
            error: `Cloudflare D1 free daily limit reached — workspace is in read-only mode until ${D1_QUOTA_RESET_LABEL}.`,
            degraded: true,
            degraded_reason: "d1_quota",
            reset_at: D1_QUOTA_RESET_LABEL,
          },
          503,
          degradedHeaders()
        );
      }
      console.error(JSON.stringify({ level: "error", path, method, error: err?.message || String(err) }));
      return errorResponse(request, err?.message || "Internal Server Error", 500);
    }
  },
};
