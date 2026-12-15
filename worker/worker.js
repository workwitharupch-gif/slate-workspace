// Slate Workspace API — Cloudflare Worker (D1 + KV/R2 Media + REST + Streamable HTTP MCP)

const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MiB chunks (fits safely under KV 25 MiB limit & enables streaming Range reads)
const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
const MEDIA_SIG_TTL_SECONDS = 60 * 60 * 12; // 12 hours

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
    "Access-Control-Expose-Headers": "Content-Range, Accept-Ranges, Content-Length",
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

function inlineMdToHtml(text = "") {
  return escapeHtml(text)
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
      else if (t === "callout") parts.push(`<blockquote><p>${txt}</p></blockquote>`);
      else if (t === "code") parts.push(`<pre><code>${escapeHtml(b.text || "")}</code></pre>`);
      else if (t === "divider") parts.push("<hr>");
      else parts.push(`<p>${txt}</p>`);
    }
  }
  closeLists();
  return parts.join("");
}

function markdownToBlocks(md) {
  if (!md || typeof md !== "string") return [];
  const lines = md.split(/\r?\n/);
  const blocks = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (line.startsWith("# ")) {
      blocks.push({ id: makeId("blk"), type: "heading1", text: line.slice(2).trim() });
    } else if (line.startsWith("## ") || line.startsWith("### ")) {
      blocks.push({ id: makeId("blk"), type: "heading2", text: line.replace(/^#{2,3}\s+/, "").trim() });
    } else if (/^[-*]\s+\[[ xX]\]\s+/.test(line)) {
      const checked = /^[-*]\s+\[[xX]\]/.test(line);
      blocks.push({
        id: makeId("blk"),
        type: "todo",
        checked,
        text: line.replace(/^[-*]\s+\[[ xX]\]\s+/, "").trim(),
      });
    } else if (/^[-*]\s+/.test(line)) {
      blocks.push({ id: makeId("blk"), type: "bullet", text: line.replace(/^[-*]\s+/, "").trim() });
    } else if (line.startsWith("> ")) {
      blocks.push({ id: makeId("blk"), type: "callout", text: line.slice(2).trim() });
    } else if (line === "---") {
      blocks.push({ id: makeId("blk"), type: "divider", text: "" });
    } else {
      blocks.push({ id: makeId("blk"), type: "paragraph", text: line });
    }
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
  const tokenHash = await sha256Hex(token);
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
  return { id: row.id, email: row.email, name: row.name, role: row.role, created_at: row.created_at };
}

async function getAgentFromRequest(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(sk_slate_.+)$/i);
  if (!match) return null;
  const rawKey = match[1].trim();
  const keyHash = await sha256Hex(rawKey);
  const agent = await env.DB.prepare(
    `SELECT id, name, key_prefix, permissions, last_seen_at, created_at
     FROM agent_keys WHERE key_hash = ?`
  ).bind(keyHash).first();
  if (!agent) return null;
  await env.DB.prepare(
    `UPDATE agent_keys SET last_seen_at = datetime('now') WHERE id = ?`
  ).bind(agent.id).run();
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
  };
}

function collectLinkedDocIds(props = {}) {
  const ids = [];
  if (!props || typeof props !== "object") return ids;
  for (const val of Object.values(props)) {
    if (Array.isArray(val)) {
      for (const item of val) {
        if (typeof item === "string" && item.startsWith("row_")) ids.push(item);
      }
    }
  }
  return ids;
}

async function resolveLinkedDocsMap(env, docIds) {
  const unique = Array.from(new Set(docIds));
  if (!unique.length) return {};
  const placeholders = unique.map(() => "?").join(",");
  const res = await env.DB.prepare(
    `SELECT id, database_id, title, icon, approval_status, updated_at FROM rows WHERE id IN (${placeholders})`
  ).bind(...unique).all();
  const map = {};
  for (const r of res.results || []) map[r.id] = r;
  return map;
}

async function enrichRows(env, requestUrl, rows) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => "?").join(",");
  const attRes = await env.DB.prepare(
    `SELECT * FROM attachments WHERE row_id IN (${placeholders}) ORDER BY created_at ASC`
  ).bind(...ids).all();
  const cmtRes = await env.DB.prepare(
    `SELECT row_id, COUNT(*) as cnt FROM comments WHERE row_id IN (${placeholders}) GROUP BY row_id`
  ).bind(...ids).all();

  const allLinkedIds = [];
  for (const r of rows) {
    allLinkedIds.push(...collectLinkedDocIds(safeJsonParse(r.properties_json, {})));
  }
  const linkedMap = await resolveLinkedDocsMap(env, allLinkedIds);

  const attMap = new Map();
  for (const att of attRes.results || []) {
    const serialized = await serializeAttachment(env, requestUrl, att);
    if (!attMap.has(att.row_id)) attMap.set(att.row_id, []);
    attMap.get(att.row_id).push(serialized);
  }
  const cmtMap = new Map();
  for (const c of cmtRes.results || []) {
    cmtMap.set(c.row_id, Number(c.cnt));
  }
  return rows.map((r) => ({
    ...serializeRow(r, attMap.get(r.id) || [], cmtMap.get(r.id) || 0),
    linked_docs: linkedMap,
  }));
}

async function getFullRow(env, requestUrl, rowId) {
  const row = await env.DB.prepare(
    `SELECT r.*, d.title as database_title
     FROM rows r JOIN databases d ON d.id = r.database_id
     WHERE r.id = ?`
  ).bind(rowId).first();
  if (!row) return null;

  const [attRes, cmtRes, subRes] = await Promise.all([
    env.DB.prepare(`SELECT * FROM attachments WHERE row_id = ? ORDER BY created_at ASC`).bind(rowId).all(),
    env.DB.prepare(`SELECT * FROM comments WHERE row_id = ? ORDER BY created_at ASC`).bind(rowId).all(),
    env.DB.prepare(`SELECT id, title, icon, approval_status, updated_at FROM rows WHERE parent_row_id = ? ORDER BY position ASC, created_at ASC`).bind(rowId).all(),
  ]);

  const attachments = await Promise.all(
    (attRes.results || []).map((a) => serializeAttachment(env, requestUrl, a))
  );
  const linkedMap = await resolveLinkedDocsMap(
    env,
    collectLinkedDocIds(safeJsonParse(row.properties_json, {}))
  );
  return {
    ...serializeRow(row, attachments, (cmtRes.results || []).length),
    comments: cmtRes.results || [],
    subpages: subRes.results || [],
    linked_docs: linkedMap,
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

  const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attachmentId).first();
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

async function createRowDomain(env, requestUrl, databaseId, actor, body) {
  const db = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(databaseId).first();
  if (!db) throw { status: 404, message: "Table not found" };

  const id = makeId("row");
  const title = (body.title || "Untitled").trim() || "Untitled";
  const icon = body.icon || "file-text";
  const parentRowId = body.parent_row_id || null;
  const props = { ...(body.properties || {}) };
  if (!props.owner) props.owner = actor.name;

  let approvalStatus = body.approval_status || "none";
  if (body.submit_for_approval) {
    approvalStatus = "needs_approval";
    props.status = "Needs Approval";
  } else if (props.status === "Needs Approval") {
    approvalStatus = "needs_approval";
  } else if (props.status === "Approved") {
    approvalStatus = "approved";
  }

  let blocks = Array.isArray(body.blocks) ? body.blocks : [];
  if (!blocks.length && typeof body.markdown === "string") {
    blocks = markdownToBlocks(body.markdown);
  }
  if (!blocks.length && typeof body.script === "string") {
    blocks = markdownToBlocks(body.script);
  }
  const docHtml =
    typeof body.doc_html === "string" && body.doc_html.trim()
      ? body.doc_html
      : typeof body.html === "string" && body.html.trim()
      ? body.html
      : blocksToHtml(blocks);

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

  return await getFullRow(env, requestUrl, id);
}

async function updateRowDomain(env, requestUrl, rowId, actor, body) {
  const existing = await env.DB.prepare(`SELECT * FROM rows WHERE id = ?`).bind(rowId).first();
  if (!existing) throw { status: 404, message: "Row not found" };

  const currentProps = safeJsonParse(existing.properties_json, {});
  const nextProps = body.properties ? { ...currentProps, ...body.properties } : currentProps;

  let nextApproval = body.approval_status ?? existing.approval_status;
  if (body.submit_for_approval) {
    nextApproval = "needs_approval";
    nextProps.status = "Needs Approval";
  } else if (body.properties?.status === "Needs Approval") {
    nextApproval = "needs_approval";
  } else if (body.properties?.status === "Approved") {
    nextApproval = "approved";
  } else if (body.properties?.status === "Changes Requested") {
    nextApproval = "changes_requested";
  }

  let nextBlocks = safeJsonParse(existing.blocks_json, []);
  let nextDocHtml = existing.doc_html || "";
  if (typeof body.doc_html === "string") {
    nextDocHtml = body.doc_html;
  } else if (typeof body.html === "string") {
    nextDocHtml = body.html;
  } else if (Array.isArray(body.blocks)) {
    nextBlocks = body.blocks;
    nextDocHtml = blocksToHtml(nextBlocks);
  } else if (typeof body.markdown === "string") {
    nextBlocks = markdownToBlocks(body.markdown);
    nextDocHtml = blocksToHtml(nextBlocks);
  } else if (typeof body.script === "string") {
    nextBlocks = markdownToBlocks(body.script);
    nextDocHtml = blocksToHtml(nextBlocks);
  }

  const nextTitle = body.title !== undefined ? String(body.title) : existing.title;
  const nextIcon = body.icon !== undefined ? String(body.icon) : existing.icon;
  const nextPos = body.position !== undefined ? Number(body.position) : existing.position;

  await env.DB.prepare(
    `UPDATE rows
     SET title = ?, icon = ?, properties_json = ?, blocks_json = ?, doc_html = ?, approval_status = ?, position = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).bind(
    nextTitle,
    nextIcon,
    JSON.stringify(nextProps),
    JSON.stringify(nextBlocks),
    nextDocHtml,
    nextApproval,
    nextPos,
    rowId
  ).run();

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
  }

  return await getFullRow(env, requestUrl, rowId);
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

  return await getFullRow(env, requestUrl, rowId);
}

// ─── Streamable HTTP MCP Server (/api/mcp) ───────────────────────────────────

const MCP_TOOLS = [
  {
    name: "list_tables",
    description: "List all Notion-style databases/tables in the Slate workspace along with their column definitions, views, and IDs.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_table",
    description: "Create a new custom Notion-style table/database with custom columns, select/status stages, and views.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", description: "Table title" },
        description: { type: "string", description: "Optional subtitle" },
        icon: { type: "string", description: "Icon name (table, film, file-text, lightbulb, bot, video, sparkles, folder)" },
        columns: { type: "array", description: "Optional custom ColumnDef array [{ id, name, type, options? }]" },
        views: { type: "array", description: "Optional custom ViewDef array [{ id, name, type, groupBy? }]" },
      },
      required: ["title"],
    },
  },
  {
    name: "query_rows",
    description: "List or search rows in a table. Filter optionally by status, approval_status ('needs_approval', 'approved', 'changes_requested'), or keyword q.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID from list_tables" },
        status: { type: "string", description: "Optional status filter (e.g. 'Idea', 'In Production', 'Needs Approval')" },
        approval_status: { type: "string", description: "Optional approval filter: needs_approval | approved | changes_requested" },
        q: { type: "string", description: "Optional keyword search on title" },
      },
      required: ["database_id"],
    },
  },
  {
    name: "get_row_page",
    description: "Read a row as a full page including properties, script/content blocks, attached media URLs, sub-pages, and human review comments.",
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
    description: "Create a new row/page inside a table with properties, markdown script/notes, optional media link, and optional submit_for_approval flag.",
    inputSchema: {
      type: "object",
      properties: {
        database_id: { type: "string", description: "Target table ID" },
        title: { type: "string", description: "Page/row title" },
        properties: { type: "object", description: "Key-value column properties (e.g. { status, format, link, owner })" },
        markdown: { type: "string", description: "Script or page content in Markdown (# headings, - bullets, - [ ] todos, > callouts)" },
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
    name: "update_row_page",
    description: "Update an existing row's title, properties, status, or page markdown/script blocks.",
    inputSchema: {
      type: "object",
      properties: {
        row_id: { type: "string", description: "Row ID to update" },
        title: { type: "string" },
        properties: { type: "object" },
        markdown: { type: "string", description: "Replaces the page body blocks from Markdown" },
        submit_for_approval: { type: "boolean" },
        note: { type: "string" },
      },
      required: ["row_id"],
    },
  },
  {
    name: "attach_media_url",
    description: "Attach a video, audio, image, or link URL to a row page. For uploading local binary files, use POST /api/agent/rows/:row_id/upload with your Bearer key.",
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
    "create_row_page",
    "update_row_page",
    "attach_media_url",
    "submit_for_approval",
    "add_comment",
  ]);
  if (actor.kind === "agent" && writeTools.has(toolName) && perms === "read_only") {
    throw new Error("Permission denied: this API key is read-only.");
  }
  if (actor.kind === "agent" && toolName === "attach_media_url" && perms === "read_write") {
    // Allow link attachment, only restrict binary upload to read_write_media
  }

  switch (toolName) {
    case "list_tables": {
      const res = await env.DB.prepare(
        `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id) as row_count
         FROM databases d ORDER BY d.position ASC, d.created_at ASC`
      ).all();
      return (res.results || []).map(serializeDatabase);
    }
    case "create_table": {
      const id = makeId("db");
      const cols = Array.isArray(args.columns) && args.columns.length > 0
        ? args.columns
        : defaultColumnsForTemplate("content");
      const views = Array.isArray(args.views) && args.views.length > 0
        ? args.views
        : defaultViews();
      const maxPos = await env.DB.prepare(`SELECT COALESCE(MAX(position), -1) as p FROM databases`).first();
      await env.DB.prepare(
        `INSERT INTO databases (id, title, icon, description, columns_json, views_json, position)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id,
        String(args.title || "Untitled Table").trim(),
        args.icon || "table",
        String(args.description || ""),
        JSON.stringify(cols),
        JSON.stringify(views),
        Number(maxPos?.p ?? -1) + 1
      ).run();
      const created = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
      return serializeDatabase(created);
    }
    case "query_rows": {
      let sql = `SELECT * FROM rows WHERE database_id = ?`;
      const binds = [args.database_id];
      if (args.approval_status) {
        sql += ` AND approval_status = ?`;
        binds.push(args.approval_status);
      }
      if (args.q) {
        sql += ` AND title LIKE ?`;
        binds.push(`%${args.q}%`);
      }
      sql += ` ORDER BY position ASC, updated_at DESC LIMIT 100`;
      const res = await env.DB.prepare(sql).bind(...binds).all();
      let rows = await enrichRows(env, requestUrl, res.results || []);
      if (args.status) {
        rows = rows.filter((r) => (r.properties?.status || "").toLowerCase() === String(args.status).toLowerCase());
      }
      return rows;
    }
    case "get_row_page": {
      const row = await getFullRow(env, requestUrl, args.row_id);
      if (!row) throw new Error("Row not found");
      return row;
    }
    case "create_row_page": {
      return await createRowDomain(env, requestUrl, args.database_id, actor, args);
    }
    case "update_row_page": {
      return await updateRowDomain(env, requestUrl, args.row_id, actor, args);
    }
    case "attach_media_url": {
      const row = await env.DB.prepare(`SELECT id FROM rows WHERE id = ?`).bind(args.row_id).first();
      if (!row) throw new Error("Row not found");
      const filename = args.filename || args.url.split("/").pop()?.split("?")[0] || "Attached Media";
      const mediaType = args.media_type || inferMediaType("", filename);
      const attId = makeId("att");
      await env.DB.prepare(
        `INSERT INTO attachments (id, row_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
         VALUES (?, ?, ?, 'application/octet-stream', ?, 0, 'external', '', ?, ?)`
      ).bind(attId, args.row_id, filename, mediaType, args.url, actor.name).run();
      await env.DB.prepare(
        `INSERT INTO comments (id, row_id, author_name, author_type, action, body)
         VALUES (?, ?, ?, 'agent', 'uploaded', ?)`
      ).bind(makeId("cmt"), args.row_id, actor.name, `Attached ${filename}`).run();
      const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attId).first();
      return await serializeAttachment(env, requestUrl, att);
    }
    case "submit_for_approval": {
      return await reviewRowDomain(env, requestUrl, args.row_id, actor, "needs_approval", args.note || "");
    }
    case "check_approvals": {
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
      // Include latest comments for feedback visibility
      for (const r of rows) {
        const cmts = await env.DB.prepare(
          `SELECT * FROM comments WHERE row_id = ? ORDER BY created_at DESC LIMIT 5`
        ).bind(r.id).all();
        r.recent_comments = cmts.results || [];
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
          timestamp: new Date().toISOString(),
        });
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
          admin = { id: adminId, email, name, role: "admin" };
        } else if (body.reset_password) {
          await env.DB.prepare(`UPDATE users SET password_hash = ?, role = 'admin' WHERE id = ?`).bind(pwHash, admin.id).run();
        }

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

      // ── Auth Routes ──
      if (path === "/api/auth/login" && method === "POST") {
        const body = await request.json();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        if (!email || !password) return errorResponse(request, "Email and password are required", 400);

        const user = await env.DB.prepare(`SELECT * FROM users WHERE email = ?`).bind(email).first();
        if (!user || !(await verifyPassword(password, user.password_hash))) {
          return errorResponse(request, "Invalid email or password", 401);
        }

        const rawToken = randomHex(32);
        const tokenHash = await sha256Hex(rawToken);
        const expiresAt = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
        await env.DB.prepare(
          `INSERT INTO sessions (id, user_id, token_hash, expires_at) VALUES (?, ?, ?, ?)`
        ).bind(makeId("ses"), user.id, tokenHash, expiresAt).run();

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
          await env.DB.prepare(`DELETE FROM sessions WHERE token_hash = ?`).bind(tokenHash).run();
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
          const res = await env.DB.prepare(
            `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id) as row_count
             FROM databases d ORDER BY d.position ASC`
          ).all();
          return jsonResponse(request, { tables: (res.results || []).map(serializeDatabase) });
        }

        if (path === "/api/agent/tables" && method === "POST") {
          const body = await request.json();
          const id = makeId("db");
          const cols = Array.isArray(body.columns) ? body.columns : defaultColumnsForTemplate(body.template || "content");
          const views = Array.isArray(body.views) ? body.views : defaultViews();
          const maxPos = await env.DB.prepare(`SELECT COALESCE(MAX(position), -1) as p FROM databases`).first();
          await env.DB.prepare(
            `INSERT INTO databases (id, title, icon, description, columns_json, views_json, position)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).bind(id, body.title || "Untitled Table", body.icon || "table", body.description || "", JSON.stringify(cols), JSON.stringify(views), Number(maxPos?.p ?? -1) + 1).run();
          const created = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
          return jsonResponse(request, { table: serializeDatabase(created) }, 201);
        }

        const agentTableRows = path.match(/^\/api\/agent\/tables\/([^/]+)\/rows$/);
        if (agentTableRows && method === "GET") {
          const rows = await executeMcpTool(env, request.url, actor, "query_rows", {
            database_id: agentTableRows[1],
            status: url.searchParams.get("status") || undefined,
            approval_status: url.searchParams.get("approval_status") || undefined,
            q: url.searchParams.get("q") || undefined,
          });
          return jsonResponse(request, { rows });
        }
        if (agentTableRows && method === "POST") {
          const body = await request.json();
          const row = await createRowDomain(env, request.url, agentTableRows[1], actor, body);
          return jsonResponse(request, { row }, 201);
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
        const res = await env.DB.prepare(
          `SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC`
        ).all();
        return jsonResponse(request, { members: res.results || [] });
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
        await env.DB.prepare(
          `INSERT INTO users (id, email, name, password_hash, role) VALUES (?, ?, ?, ?, ?)`
        ).bind(id, email, name, pwHash, role).run();
        return jsonResponse(request, { member: { id, email, name, role, created_at: new Date().toISOString() } }, 201);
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
        return jsonResponse(request, { ok: true, member: { id: targetId, email: existing.email, name: nextName, role: nextRole } });
      }

      if (teamIdMatch && method === "DELETE") {
        if (user.role !== "admin") return errorResponse(request, "Admin access required", 403);
        const targetId = teamIdMatch[1];
        if (targetId === user.id) return errorResponse(request, "You cannot remove your own admin account", 400);
        await env.DB.prepare(`DELETE FROM users WHERE id = ?`).bind(targetId).run();
        return jsonResponse(request, { ok: true });
      }

      // ── Agent Keys ──
      if (path === "/api/agents" && method === "GET") {
        const res = await env.DB.prepare(
          `SELECT id, name, key_prefix, permissions, last_seen_at, created_at FROM agent_keys ORDER BY created_at DESC`
        ).all();
        return jsonResponse(request, { agents: res.results || [], mcp_tools: MCP_TOOLS });
      }

      if (path === "/api/agents" && method === "POST") {
        const body = await request.json();
        const name = String(body.name || "AI Agent").trim();
        const permissions = String(body.permissions || "read_write_media");
        const rawKey = `sk_slate_${randomHex(20)}`;
        const keyHash = await sha256Hex(rawKey);
        const keyPrefix = `${rawKey.slice(0, 14)}••••${rawKey.slice(-4)}`;
        const id = makeId("agk");
        await env.DB.prepare(
          `INSERT INTO agent_keys (id, name, key_prefix, key_hash, permissions, created_by)
           VALUES (?, ?, ?, ?, ?, ?)`
        ).bind(id, name, keyPrefix, keyHash, permissions, user.id).run();
        return jsonResponse(request, {
          agent: { id, name, key_prefix: keyPrefix, permissions, last_seen_at: null, created_at: new Date().toISOString() },
          raw_key: rawKey,
        }, 201);
      }

      const agentIdMatch = path.match(/^\/api\/agents\/([^/]+)$/);
      if (agentIdMatch && method === "DELETE") {
        await env.DB.prepare(`DELETE FROM agent_keys WHERE id = ?`).bind(agentIdMatch[1]).run();
        return jsonResponse(request, { ok: true });
      }

      // ── Databases (Tables) ──
      if (path === "/api/databases" && method === "GET") {
        const [dbsRes, pendingRes] = await Promise.all([
          env.DB.prepare(
            `SELECT d.*, (SELECT COUNT(*) FROM rows r WHERE r.database_id = d.id AND r.parent_row_id IS NULL) as row_count
             FROM databases d WHERE COALESCE(d.kind, 'table') = 'table' ORDER BY d.position ASC, d.created_at ASC`
          ).all(),
          env.DB.prepare(`SELECT COUNT(*) as cnt FROM rows WHERE approval_status = 'needs_approval'`).first(),
        ]);
        return jsonResponse(request, {
          databases: (dbsRes.results || []).map(serializeDatabase),
          pending_approvals: Number(pendingRes?.cnt || 0),
        });
      }

      // ── Standalone Docs & Notes ──
      if (path === "/api/docs" && method === "GET") {
        const [docDb, rowsRes] = await Promise.all([
          env.DB.prepare(`SELECT * FROM databases WHERE id = 'db_workspace_docs'`).first(),
          env.DB.prepare(
            `SELECT * FROM rows WHERE database_id = 'db_workspace_docs' AND parent_row_id IS NULL ORDER BY updated_at DESC`
          ).all(),
        ]);
        const docs = await enrichRows(env, request.url, rowsRes.results || []);
        return jsonResponse(request, {
          database: docDb ? serializeDatabase(docDb) : null,
          docs,
        });
      }

      if (path === "/api/docs" && method === "POST") {
        const body = await request.json();
        const row = await createRowDomain(env, request.url, "db_workspace_docs", actor, body);
        return jsonResponse(request, { doc: row }, 201);
      }

      if (path === "/api/databases" && method === "POST") {
        const body = await request.json();
        const id = makeId("db");
        const cols = Array.isArray(body.columns) ? body.columns : defaultColumnsForTemplate(body.template || "content");
        const views = Array.isArray(body.views) ? body.views : defaultViews();
        const maxPos = await env.DB.prepare(`SELECT COALESCE(MAX(position), -1) as p FROM databases`).first();
        await env.DB.prepare(
          `INSERT INTO databases (id, title, icon, description, columns_json, views_json, position)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).bind(
          id,
          String(body.title || "Untitled Table").trim(),
          body.icon || "table",
          String(body.description || ""),
          JSON.stringify(cols),
          JSON.stringify(views),
          Number(maxPos?.p ?? -1) + 1
        ).run();
        const created = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
        return jsonResponse(request, { database: serializeDatabase(created) }, 201);
      }

      const dbIdMatch = path.match(/^\/api\/databases\/([^/]+)$/);
      if (dbIdMatch && method === "PATCH") {
        const id = dbIdMatch[1];
        const existing = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
        if (!existing) return errorResponse(request, "Database not found", 404);
        const body = await request.json();
        await env.DB.prepare(
          `UPDATE databases SET title = ?, icon = ?, description = ?, columns_json = ?, views_json = ?, updated_at = datetime('now') WHERE id = ?`
        ).bind(
          body.title !== undefined ? String(body.title) : existing.title,
          body.icon !== undefined ? String(body.icon) : existing.icon,
          body.description !== undefined ? String(body.description) : existing.description,
          body.columns !== undefined ? JSON.stringify(body.columns) : existing.columns_json,
          body.views !== undefined ? JSON.stringify(body.views) : existing.views_json,
          id
        ).run();
        const updated = await env.DB.prepare(`SELECT * FROM databases WHERE id = ?`).bind(id).first();
        return jsonResponse(request, { database: serializeDatabase(updated) });
      }

      if (dbIdMatch && method === "DELETE") {
        const id = dbIdMatch[1];
        const atts = await env.DB.prepare(
          `SELECT a.* FROM attachments a JOIN rows r ON r.id = a.row_id WHERE r.database_id = ?`
        ).bind(id).all();
        for (const a of atts.results || []) await deleteStoredFile(env, a);
        await env.DB.prepare(`DELETE FROM databases WHERE id = ?`).bind(id).run();
        return jsonResponse(request, { ok: true });
      }

      // ── Rows & Pages ──
      const dbRowsMatch = path.match(/^\/api\/databases\/([^/]+)\/rows$/);
      if (dbRowsMatch && method === "GET") {
        const dbId = dbRowsMatch[1];
        const includeSub = url.searchParams.get("include_subpages") === "true";
        const sql = includeSub
          ? `SELECT * FROM rows WHERE database_id = ? ORDER BY position ASC, updated_at DESC`
          : `SELECT * FROM rows WHERE database_id = ? AND parent_row_id IS NULL ORDER BY position ASC, updated_at DESC`;
        const res = await env.DB.prepare(sql).bind(dbId).all();
        const rows = await enrichRows(env, request.url, res.results || []);
        return jsonResponse(request, { rows });
      }

      if (dbRowsMatch && method === "POST") {
        const body = await request.json();
        const row = await createRowDomain(env, request.url, dbRowsMatch[1], actor, body);
        return jsonResponse(request, { row }, 201);
      }

      if (path === "/api/approvals" && method === "GET") {
        const res = await env.DB.prepare(
          `SELECT r.*, d.title as database_title
           FROM rows r JOIN databases d ON d.id = r.database_id
           WHERE r.approval_status != 'none'
           ORDER BY CASE r.approval_status WHEN 'needs_approval' THEN 0 WHEN 'changes_requested' THEN 1 ELSE 2 END, r.updated_at DESC
           LIMIT 100`
        ).all();
        const rows = await enrichRows(env, request.url, res.results || []);
        return jsonResponse(request, { items: rows });
      }

      if (path === "/api/search" && method === "GET") {
        const q = (url.searchParams.get("q") || "").trim();
        if (!q) return jsonResponse(request, { results: [] });
        const res = await env.DB.prepare(
          `SELECT r.id, r.database_id, r.title, r.icon, r.approval_status, r.updated_at, d.title as database_title
           FROM rows r JOIN databases d ON d.id = r.database_id
           WHERE r.title LIKE ? OR r.blocks_json LIKE ? OR r.doc_html LIKE ? OR r.properties_json LIKE ?
           ORDER BY r.updated_at DESC LIMIT 25`
        ).bind(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`).all();
        return jsonResponse(request, { results: res.results || [] });
      }

      const rowIdMatch = path.match(/^\/api\/rows\/([^/]+)$/);
      if (rowIdMatch && method === "GET") {
        const row = await getFullRow(env, request.url, rowIdMatch[1]);
        if (!row) return errorResponse(request, "Row not found", 404);
        return jsonResponse(request, { row });
      }

      if (rowIdMatch && method === "PATCH") {
        const body = await request.json();
        const row = await updateRowDomain(env, request.url, rowIdMatch[1], actor, body);
        return jsonResponse(request, { row });
      }

      if (rowIdMatch && method === "DELETE") {
        const id = rowIdMatch[1];
        const atts = await env.DB.prepare(`SELECT * FROM attachments WHERE row_id = ?`).bind(id).all();
        for (const a of atts.results || []) await deleteStoredFile(env, a);
        await env.DB.prepare(`DELETE FROM rows WHERE id = ?`).bind(id).run();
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
        await env.DB.prepare(
          `INSERT INTO comments (id, row_id, author_name, author_type, action, body) VALUES (?, ?, ?, 'human', 'comment', ?)`
        ).bind(id, rowCommentMatch[1], user.name, body.body.trim()).run();
        const cmt = await env.DB.prepare(`SELECT * FROM comments WHERE id = ?`).bind(id).first();
        return jsonResponse(request, { comment: cmt }, 201);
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
        await env.DB.prepare(
          `INSERT INTO attachments (id, row_id, column_id, filename, mime_type, media_type, size_bytes, storage_backend, storage_key, external_url, uploaded_by)
           VALUES (?, ?, ?, ?, 'application/octet-stream', ?, 0, 'external', '', ?, ?)`
        ).bind(attId, rowId, columnId, filename, mediaType, externalUrl, user.name).run();
        const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attId).first();
        return jsonResponse(request, { attachment: await serializeAttachment(env, request.url, att) }, 201);
      }

      const attIdMatch = path.match(/^\/api\/attachments\/([^/]+)$/);
      if (attIdMatch && method === "DELETE") {
        const att = await env.DB.prepare(`SELECT * FROM attachments WHERE id = ?`).bind(attIdMatch[1]).first();
        if (!att) return errorResponse(request, "Attachment not found", 404);
        await deleteStoredFile(env, att);
        await env.DB.prepare(`DELETE FROM attachments WHERE id = ?`).bind(att.id).run();
        return jsonResponse(request, { ok: true });
      }

      return errorResponse(request, "Not found", 404);
    } catch (err) {
      if (err && typeof err === "object" && "status" in err) {
        return errorResponse(request, err.message, err.status);
      }
      console.error(JSON.stringify({ level: "error", path, method, error: err?.message || String(err) }));
      return errorResponse(request, err?.message || "Internal Server Error", 500);
    }
  },
};
