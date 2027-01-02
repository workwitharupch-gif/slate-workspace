import type {
  AgentKey,
  Attachment,
  ColumnDef,
  CommentItem,
  Database,
  McpToolDef,
  PropertyValue,
  RowItem,
  User,
  ViewDef,
} from "./types";
import {
  clearAllLocalCache,
  getFreshMemCache,
  getOfflineFallback,
  invalidateMemCache,
  setLocalCache,
} from "./localCache";

const SESSION_STORAGE_KEY = "slate_session_token";

export interface DegradedStatus {
  active: boolean;
  reason?: string;
  snapshotAt?: string | null;
  resetAt?: string;
}

const degradedListeners = new Set<(status: DegradedStatus) => void>();
let currentDegradedStatus: DegradedStatus = { active: false };

function emitDegradedStatus(next: DegradedStatus) {
  if (
    currentDegradedStatus.active === next.active &&
    currentDegradedStatus.snapshotAt === next.snapshotAt &&
    currentDegradedStatus.resetAt === next.resetAt
  ) {
    return;
  }
  currentDegradedStatus = next;
  for (const fn of degradedListeners) fn(next);
}

export function onDegradedStatusChange(fn: (status: DegradedStatus) => void) {
  degradedListeners.add(fn);
  fn(currentDegradedStatus);
  return () => {
    degradedListeners.delete(fn);
  };
}

export function getStoredSession(): string | null {
  try {
    return localStorage.getItem(SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredSession(token: string | null) {
  try {
    if (token) localStorage.setItem(SESSION_STORAGE_KEY, token);
    else localStorage.removeItem(SESSION_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body && typeof init.body === "string") {
    headers.set("Content-Type", "application/json");
  }
  const token = getStoredSession();
  if (token) headers.set("X-Slate-Session", token);

  const res = await fetch(path, {
    ...init,
    headers,
    credentials: "include",
  });
  const data = await res.json().catch(() => ({}));
  const degradedHeader = res.headers.get("X-Slate-Degraded");
  if (degradedHeader === "d1-quota" || data?.degraded_reason === "d1_quota") {
    emitDegradedStatus({
      active: true,
      reason: "d1_quota",
      snapshotAt: res.headers.get("X-Slate-Snapshot-At") || data?.snapshot_at || null,
      resetAt: data?.reset_at || "00:00 UTC (5:30 AM IST)",
    });
  } else if (
    res.ok &&
    (path === "/api/databases" || path.startsWith("/api/databases/") || path === "/api/docs")
  ) {
    emitDegradedStatus({ active: false });
  }
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  // Auth
  login: async (email: string, password: string) => {
    const res = await request<{ user: User; sessionToken: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
    if (res.sessionToken) setStoredSession(res.sessionToken);
    return res;
  },
  logout: async () => {
    try {
      await request("/api/auth/logout", { method: "POST" });
    } finally {
      setStoredSession(null);
      clearAllLocalCache();
    }
  },
  me: () => request<{ user: User; workerUrl: string; storageBackend: string }>("/api/auth/me"),

  // Databases
  listDatabases: async (opts?: { force?: boolean }) => {
    const cacheKey = "databases";
    if (!opts?.force) {
      const hit = getFreshMemCache<{ databases: Database[]; pending_approvals: number }>(cacheKey);
      if (hit) return hit;
    }
    const res = await request<{
      databases: Database[];
      pending_approvals: number;
      degraded?: boolean;
      snapshot_at?: string | null;
      reset_at?: string;
    }>("/api/databases");
    if (res.degraded && (!res.databases || res.databases.length === 0)) {
      const fallback = getOfflineFallback<{ databases: Database[]; pending_approvals: number }>(cacheKey);
      if (fallback && fallback.data.databases.length > 0) {
        emitDegradedStatus({
          active: true,
          reason: "d1_quota",
          snapshotAt: fallback.savedAt,
          resetAt: res.reset_at || "00:00 UTC (5:30 AM IST)",
        });
        return fallback.data;
      }
    } else if (!res.degraded) {
      setLocalCache(cacheKey, { databases: res.databases, pending_approvals: res.pending_approvals });
    }
    return res;
  },
  createDatabase: async (payload: {
    title: string;
    icon?: string;
    description?: string;
    folder?: string;
    columns?: ColumnDef[];
    views?: ViewDef[];
    template?: string;
  }) => {
    const res = await request<{ database: Database }>("/api/databases", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    invalidateMemCache();
    return res;
  },
  updateDatabase: async (
    id: string,
    payload: Partial<{
      title: string;
      icon: string;
      description: string;
      folder: string;
      columns: ColumnDef[];
      views: ViewDef[];
    }>
  ) => {
    const res = await request<{ database: Database }>(`/api/databases/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    invalidateMemCache();
    return res;
  },
  deleteDatabase: async (id: string) => {
    const res = await request<{ ok: boolean }>(`/api/databases/${id}`, { method: "DELETE" });
    invalidateMemCache();
    return res;
  },

  // Standalone Docs & Notes
  listDocs: async (opts?: { force?: boolean }) => {
    const cacheKey = "docs";
    if (!opts?.force) {
      const hit = getFreshMemCache<{ database: Database | null; docs: RowItem[] }>(cacheKey);
      if (hit) return hit;
    }
    const res = await request<{
      database: Database | null;
      docs: RowItem[];
      degraded?: boolean;
      reset_at?: string;
    }>("/api/docs");
    if (res.degraded && (!res.docs || res.docs.length === 0)) {
      const fallback = getOfflineFallback<{ database: Database | null; docs: RowItem[] }>(cacheKey);
      if (fallback && fallback.data.docs.length > 0) {
        emitDegradedStatus({
          active: true,
          reason: "d1_quota",
          snapshotAt: fallback.savedAt,
          resetAt: res.reset_at || "00:00 UTC (5:30 AM IST)",
        });
        return fallback.data;
      }
    } else if (!res.degraded) {
      setLocalCache(cacheKey, { database: res.database, docs: res.docs });
    }
    return res;
  },
  createDoc: async (payload: {
    title: string;
    icon?: string;
    doc_html?: string;
    properties?: Record<string, PropertyValue>;
    submit_for_approval?: boolean;
  }) => {
    const res = await request<{ doc: RowItem }>("/api/docs", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    invalidateMemCache();
    return res;
  },

  // Rows
  listRows: async (
    databaseId: string,
    opts: {
      limit?: number;
      offset?: number;
      q?: string;
      filter_col?: string;
      filter_val?: string;
      filter_col2?: string;
      filter_val2?: string;
      sort?: "position" | "title_asc" | "title_desc" | "updated_desc";
      force?: boolean;
    } = {}
  ) => {
    const params = new URLSearchParams();
    if (opts.limit !== undefined) params.set("limit", String(opts.limit));
    if (opts.offset !== undefined && opts.offset > 0) params.set("offset", String(opts.offset));
    if (opts.q?.trim()) params.set("q", opts.q.trim());
    if (opts.filter_col && opts.filter_val) {
      params.set("filter_col", opts.filter_col);
      params.set("filter_val", opts.filter_val);
    }
    if (opts.filter_col2 && opts.filter_val2) {
      params.set("filter_col2", opts.filter_col2);
      params.set("filter_val2", opts.filter_val2);
    }
    if (opts.sort && opts.sort !== "position") params.set("sort", opts.sort);
    const qs = params.toString();
    const isDefaultPage =
      !opts.q?.trim() &&
      !opts.filter_val &&
      !opts.filter_val2 &&
      (!opts.offset || opts.offset === 0) &&
      (!opts.sort || opts.sort === "position");
    const cacheKey = isDefaultPage ? `rows:${databaseId}` : `rows:${databaseId}:${qs}`;

    if (!opts.force && (!opts.offset || opts.offset === 0)) {
      const hit = getFreshMemCache<{
        rows: RowItem[];
        total: number;
        limit: number;
        offset: number;
        has_more: boolean;
        next_offset: number | null;
      }>(cacheKey);
      if (hit) return hit;
    }

    const res = await request<{
      rows: RowItem[];
      total: number;
      limit: number;
      offset: number;
      has_more: boolean;
      next_offset: number | null;
      degraded?: boolean;
      reset_at?: string;
    }>(`/api/databases/${databaseId}/rows${qs ? `?${qs}` : ""}`);

    if (res.degraded && (!res.rows || res.rows.length === 0) && isDefaultPage) {
      const fallback = getOfflineFallback<{
        rows: RowItem[];
        total: number;
        limit: number;
        offset: number;
        has_more: boolean;
        next_offset: number | null;
      }>(cacheKey);
      if (fallback && fallback.data.rows.length > 0) {
        emitDegradedStatus({
          active: true,
          reason: "d1_quota",
          snapshotAt: fallback.savedAt,
          resetAt: res.reset_at || "00:00 UTC (5:30 AM IST)",
        });
        return fallback.data;
      }
    } else if (!res.degraded && (!opts.offset || opts.offset === 0)) {
      setLocalCache(cacheKey, res, isDefaultPage);
    }
    return res;
  },
  listGroupedRows: async (
    databaseId: string,
    groupBy: string,
    opts: {
      per_group_limit?: number;
      q?: string;
      filter_col?: string;
      filter_val?: string;
      sort?: "position" | "title_asc" | "title_desc" | "updated_desc";
      force?: boolean;
    } = {}
  ) => {
    const params = new URLSearchParams();
    params.set("group_by", groupBy);
    params.set("per_group_limit", String(opts.per_group_limit ?? 25));
    if (opts.q?.trim()) params.set("q", opts.q.trim());
    if (opts.filter_col && opts.filter_val) {
      params.set("filter_col", opts.filter_col);
      params.set("filter_val", opts.filter_val);
    }
    if (opts.sort && opts.sort !== "position") params.set("sort", opts.sort);

    const isDefaultBoard =
      !opts.q?.trim() && !opts.filter_val && (!opts.sort || opts.sort === "position");
    const cacheKey = isDefaultBoard
      ? `board:${databaseId}:${groupBy}`
      : `board:${databaseId}:${params.toString()}`;

    type BoardRes = {
      group_by: string;
      total: number;
      per_group_limit: number;
      groups: Record<
        string,
        {
          total: number;
          rows: RowItem[];
          has_more: boolean;
          next_offset: number | null;
        }
      >;
      degraded?: boolean;
      reset_at?: string;
    };

    if (!opts.force) {
      const hit = getFreshMemCache<BoardRes>(cacheKey);
      if (hit) return hit;
    }

    const res = await request<BoardRes>(`/api/databases/${databaseId}/rows?${params.toString()}`);
    if (res.degraded && res.total === 0 && isDefaultBoard) {
      const fallback = getOfflineFallback<BoardRes>(cacheKey);
      if (fallback && fallback.data.total > 0) {
        emitDegradedStatus({
          active: true,
          reason: "d1_quota",
          snapshotAt: fallback.savedAt,
          resetAt: res.reset_at || "00:00 UTC (5:30 AM IST)",
        });
        return fallback.data;
      }
    } else if (!res.degraded) {
      setLocalCache(cacheKey, res, isDefaultBoard);
    }
    return res;
  },
  createRow: async (
    databaseId: string,
    payload: Partial<{
      title: string;
      icon: string;
      parent_row_id: string | null;
      properties: Record<string, PropertyValue>;
      blocks: RowItem["blocks"];
      doc_html: string;
      submit_for_approval: boolean;
    }>
  ) => {
    const res = await request<{ row: RowItem }>(`/api/databases/${databaseId}/rows`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    invalidateMemCache();
    return res;
  },
  getRow: async (rowId: string) => {
    const cacheKey = `row:${rowId}`;
    try {
      const res = await request<{ row: RowItem }>(`/api/rows/${rowId}`);
      if (res.row) setLocalCache(cacheKey, res, true);
      return res;
    } catch (err) {
      const fallback = getOfflineFallback<{ row: RowItem }>(cacheKey);
      if (fallback && currentDegradedStatus.active) {
        return fallback.data;
      }
      throw err;
    }
  },
  updateRow: async (
    rowId: string,
    payload: Partial<{
      title: string;
      icon: string;
      properties: Record<string, PropertyValue>;
      blocks: RowItem["blocks"];
      doc_html: string;
      approval_status: RowItem["approval_status"];
      position: number;
    }>,
    opts?: { minimal?: boolean }
  ) => {
    const qs = opts?.minimal ? "?minimal=1" : "";
    const res = await request<{ row: RowItem }>(`/api/rows/${rowId}${qs}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    invalidateMemCache();
    return res;
  },
  deleteRow: async (rowId: string) => {
    const res = await request<{ ok: boolean }>(`/api/rows/${rowId}`, { method: "DELETE" });
    invalidateMemCache();
    return res;
  },
  reviewRow: async (
    rowId: string,
    decision: "approved" | "changes_requested" | "needs_approval",
    feedback?: string
  ) => {
    const res = await request<{ row: RowItem }>(`/api/rows/${rowId}/review`, {
      method: "POST",
      body: JSON.stringify({ decision, feedback }),
    });
    invalidateMemCache();
    return res;
  },
  addComment: async (rowId: string, body: string) => {
    const res = await request<{ comment: CommentItem }>(`/api/rows/${rowId}/comments`, {
      method: "POST",
      body: JSON.stringify({ body }),
    });
    invalidateMemCache(`row:${rowId}`);
    return res;
  },

  // Search & Approvals
  lookupRows: (opts: { database_id?: string; q?: string; limit?: number } = {}) => {
    const p = new URLSearchParams();
    if (opts.database_id) p.set("database_id", opts.database_id);
    if (opts.q) p.set("q", opts.q);
    if (opts.limit) p.set("limit", String(opts.limit));
    const qs = p.toString();
    return request<{
      rows: Array<{
        id: string;
        database_id: string;
        database_title: string;
        title: string;
        icon: string;
        approval_status: string;
        updated_at: string;
      }>;
    }>(`/api/rows/lookup${qs ? `?${qs}` : ""}`);
  },
  listApprovals: () => request<{ items: RowItem[] }>("/api/approvals"),
  search: (q: string) =>
    request<{
      results: Array<{
        id: string;
        database_id: string;
        title: string;
        icon: string;
        approval_status: string;
        updated_at: string;
        database_title: string;
      }>;
    }>(`/api/search?q=${encodeURIComponent(q)}`),

  // Media & Attachments
  attachLink: (
    rowId: string,
    url: string,
    filename?: string,
    media_type?: string,
    column_id?: string
  ) =>
    request<{ attachment: Attachment }>(`/api/rows/${rowId}/attachments/link`, {
      method: "POST",
      body: JSON.stringify({ url, filename, media_type, column_id }),
    }),
  deleteAttachment: (attachmentId: string) =>
    request<{ ok: boolean }>(`/api/attachments/${attachmentId}`, { method: "DELETE" }),

  uploadMediaChunked: async (
    rowId: string,
    file: File,
    onProgress?: (pct: number) => void,
    columnId = ""
  ): Promise<Attachment> => {
    const init = await request<{
      attachmentId: string;
      chunkSize: number;
      chunkCount: number;
      uploadBaseUrl: string;
    }>("/api/media/init", {
      method: "POST",
      body: JSON.stringify({
        row_id: rowId,
        column_id: columnId,
        filename: file.name,
        mime_type: file.type || "application/octet-stream",
        size_bytes: file.size,
      }),
    });

    const token = getStoredSession();
    const totalChunks = Math.max(1, Math.ceil(file.size / init.chunkSize));

    for (let i = 0; i < totalChunks; i++) {
      const start = i * init.chunkSize;
      const end = Math.min(file.size, start + init.chunkSize);
      const slice = file.slice(start, end);

      const headers: Record<string, string> = {
        "Content-Type": "application/octet-stream",
      };
      if (token) headers["X-Slate-Session"] = token;

      const putRes = await fetch(`${init.uploadBaseUrl}/${i}`, {
        method: "PUT",
        headers,
        body: slice,
        credentials: "include",
      });
      if (!putRes.ok) {
        const err = await putRes.json().catch(() => ({}));
        throw new Error(err.error || `Failed uploading chunk ${i + 1}/${totalChunks}`);
      }
      onProgress?.(Math.round(((i + 1) / totalChunks) * 95));
    }

    const done = await request<{ attachment: Attachment }>(
      `/api/media/complete/${init.attachmentId}`,
      { method: "POST" }
    );
    onProgress?.(100);
    return done.attachment;
  },

  // Team
  listTeam: () => request<{ members: User[] }>("/api/team"),
  addTeamMember: (payload: {
    email: string;
    password: string;
    name?: string;
    role?: "admin" | "member";
  }) =>
    request<{ member: User }>("/api/team", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTeamMember: (
    id: string,
    payload: { name?: string; role?: "admin" | "member"; password?: string }
  ) =>
    request<{ ok: boolean; member: User }>(`/api/team/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  removeTeamMember: (id: string) =>
    request<{ ok: boolean }>(`/api/team/${id}`, { method: "DELETE" }),

  // Agent Keys & MCP
  listAgents: () => request<{ agents: AgentKey[]; mcp_tools?: McpToolDef[] }>("/api/agents"),
  createAgent: (name: string, permissions = "read_write_media") =>
    request<{ agent: AgentKey; raw_key: string }>("/api/agents", {
      method: "POST",
      body: JSON.stringify({ name, permissions }),
    }),
  deleteAgent: (id: string) =>
    request<{ ok: boolean }>(`/api/agents/${id}`, { method: "DELETE" }),

  testMcpConnection: async (rawKey: string) => {
    const initRes = await fetch("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey.trim()}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-03-26" },
      }),
    });
    const initData = await initRes.json().catch(() => ({}));
    if (!initRes.ok) throw new Error(initData.error || `HTTP ${initRes.status}`);

    const listRes = await fetch("/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${rawKey.trim()}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    const listData = await listRes.json().catch(() => ({}));
    return {
      serverInfo: initData.result?.serverInfo,
      tools: (listData.result?.tools || []) as McpToolDef[],
    };
  },
};
