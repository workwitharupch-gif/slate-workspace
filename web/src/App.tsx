import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  ArrowUpDown,
  Filter,
  Kanban,
  LayoutGrid,
  List as ListIcon,
  Loader2,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { api, onDegradedStatusChange, type DegradedStatus } from "./lib/api";
import type {
  ColumnDef,
  Database,
  PillColor,
  PropertyValue,
  RowItem,
  User,
  ViewDef,
  ViewType,
} from "./lib/types";
import { LoginScreen } from "./components/LoginScreen";
import { Sidebar, type NavSection } from "./components/Sidebar";
import { TableView } from "./components/TableView";
import { BoardView } from "./components/BoardView";
import { GalleryView, ListView } from "./components/ListGalleryViews";
import { RowPageView } from "./components/RowPageView";
import { ApprovalsView } from "./components/ApprovalsView";
import { DocsView } from "./components/DocsView";
import { McpAgentsView } from "./components/McpAgentsView";
import { TeamView } from "./components/TeamView";
import { TableStudioModal } from "./components/TableStudioModal";
import { SearchModal } from "./components/Modals";
import { IconGlyph } from "./components/IconGlyph";

function viewIcon(type: ViewType) {
  switch (type) {
    case "board":
      return Kanban;
    case "list":
      return ListIcon;
    case "gallery":
      return LayoutGrid;
    default:
      return Table2;
  }
}

const LAZY_BATCH_SIZE = 60;

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [databases, setDatabases] = useState<Database[]>([]);
  const [docsDb, setDocsDb] = useState<Database | null>(null);
  const [docsRefreshTick, setDocsRefreshTick] = useState(0);
  const [boardRefreshTick, setBoardRefreshTick] = useState(0);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [activeNav, setActiveNav] = useState<NavSection>({ type: "database", id: "" });
  const [rows, setRows] = useState<RowItem[]>([]);
  const [rowsTotal, setRowsTotal] = useState(0);
  const [boardTotal, setBoardTotal] = useState<number | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [rowsError, setRowsError] = useState<string | null>(null);
  const fetchSeqRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const rowsLengthRef = useRef(0);
  rowsLengthRef.current = rows.length;
  const [activeViewId, setActiveViewId] = useState<string>("");
  const [searchFilter, setSearchFilter] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sortAsc, setSortAsc] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const [openRowDbOverride, setOpenRowDbOverride] = useState<Database | undefined>(undefined);
  const [fullPageMode, setFullPageMode] = useState(false);
  const [studioModal, setStudioModal] = useState<
    { mode: "create"; defaultFolder?: string } | { mode: "edit"; db: Database } | null
  >(null);
  const [showSearchModal, setShowSearchModal] = useState(false);
  const [degradedStatus, setDegradedStatus] = useState<DegradedStatus>({ active: false });

  // Quick "+ Add View" inline popover state
  const [addingView, setAddingView] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [newViewType, setNewViewType] = useState<ViewType>("board");

  async function refreshDatabases(selectId?: string, force = false) {
    const res = await api.listDatabases({ force });
    setDatabases(res.databases);
    setPendingApprovals(res.pending_approvals);
    if (selectId) {
      setActiveNav({ type: "database", id: selectId });
    } else if (
      activeNav.type === "database" &&
      (!activeNav.id || !res.databases.some((d) => d.id === activeNav.id)) &&
      res.databases.length > 0
    ) {
      setActiveNav({ type: "database", id: res.databases[0].id });
    }
  }

  const currentDb = useMemo(
    () =>
      activeNav.type === "database"
        ? databases.find((d) => d.id === activeNav.id)
        : databases[0],
    [databases, activeNav]
  );

  const currentViews: ViewDef[] = useMemo(() => {
    if (currentDb?.views && currentDb.views.length > 0) return currentDb.views;
    return [{ id: "v_table", name: "Table", type: "table" }];
  }, [currentDb]);

  const activeView: ViewDef = useMemo(
    () => currentViews.find((v) => v.id === activeViewId) || currentViews[0],
    [currentViews, activeViewId]
  );

  const primarySelectCol = useMemo(
    () =>
      currentDb?.columns.find((c) => c.id === "status" && c.type === "select") ||
      currentDb?.columns.find((c) => c.type === "select"),
    [currentDb]
  );

  const effectiveStatusFilter = statusFilter || activeView.filterStatus || "";

  const refreshRows = useCallback(
    async (
      dbId: string,
      opts?: {
        clearFirst?: boolean;
        force?: boolean;
        q?: string;
        filterCol?: string;
        filterVal?: string;
        sort?: "position" | "title_asc";
      }
    ) => {
      if (!dbId) return;
      const seq = ++fetchSeqRef.current;
      loadingMoreRef.current = false;
      setLoadingMore(false);
      if (opts?.clearFirst) {
        setRows([]);
        setRowsTotal(0);
        setHasMore(false);
      }
      setRowsLoading(true);
      setRowsError(null);
      try {
        const res = await api.listRows(dbId, {
          limit: LAZY_BATCH_SIZE,
          offset: 0,
          q: opts?.q !== undefined ? opts.q : debouncedSearch,
          filter_col: opts?.filterCol ?? primarySelectCol?.id,
          filter_val: opts?.filterVal !== undefined ? opts.filterVal : effectiveStatusFilter,
          sort: opts?.sort ?? (sortAsc ? "title_asc" : "position"),
          force: opts?.force,
        });
        if (seq !== fetchSeqRef.current) return;
        const nextRows = res.rows || [];
        const total = typeof res.total === "number" ? res.total : nextRows.length;
        setRows(nextRows);
        setRowsTotal(total);
        setHasMore(Boolean(res.has_more && nextRows.length < total));
        setRowsError(null);
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        setRows([]);
        setRowsTotal(0);
        setHasMore(false);
        setRowsError(err instanceof Error ? err.message : "Failed to load table rows");
      } finally {
        if (seq === fetchSeqRef.current) setRowsLoading(false);
      }
    },
    [debouncedSearch, primarySelectCol?.id, effectiveStatusFilter, sortAsc]
  );

  const activeDbId = activeNav.type === "database" ? activeNav.id : "";

  const loadMoreRows = useCallback(async () => {
    if (!activeDbId || !hasMore || loadingMoreRef.current) return;
    const seq = fetchSeqRef.current;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const res = await api.listRows(activeDbId, {
        limit: LAZY_BATCH_SIZE,
        offset: rowsLengthRef.current,
        q: debouncedSearch,
        filter_col: primarySelectCol?.id,
        filter_val: effectiveStatusFilter,
        sort: sortAsc ? "title_asc" : "position",
      });
      if (seq !== fetchSeqRef.current) return;
      const incoming = res.rows || [];
      setRows((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        const merged = [...prev];
        for (const r of incoming) {
          if (!seen.has(r.id)) {
            seen.add(r.id);
            merged.push(r);
          }
        }
        const total = typeof res.total === "number" ? res.total : merged.length;
        setRowsTotal(total);
        setHasMore(Boolean(res.has_more && incoming.length > 0 && merged.length < total));
        return merged;
      });
    } catch {
      // keep already loaded rows; user can scroll/click to retry
    } finally {
      if (seq === fetchSeqRef.current) {
        loadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, [activeDbId, hasMore, debouncedSearch, primarySelectCol?.id, effectiveStatusFilter, sortAsc]);

  useEffect(() => {
    return onDegradedStatusChange(setDegradedStatus);
  }, []);

  useEffect(() => {
    api
      .me()
      .then((res) => setUser(res.user))
      .catch(() => setUser(null))
      .finally(() => setAuthChecked(true));
  }, []);

  useEffect(() => {
    if (user) refreshDatabases();
  }, [user]);

  // Debounce search filter for server-side query across large tables
  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchFilter);
    }, 350);
    return () => clearTimeout(t);
  }, [searchFilter]);

  // Reset per-table state immediately when switching tables (prevents stale rows!)
  useEffect(() => {
    if (!activeDbId) return;
    setRows([]);
    setRowsTotal(0);
    setBoardTotal(null);
    setHasMore(false);
    setRowsError(null);
    setStatusFilter("");
    setSearchFilter("");
    setDebouncedSearch("");
    setAddingView(false);
  }, [activeDbId]);

  useEffect(() => {
    if (user && activeDbId && activeView.type !== "board") {
      refreshRows(activeDbId, { clearFirst: true });
    }
  }, [user, activeDbId, activeView.type, refreshRows]);

  useEffect(() => {
    if (!currentDb) return;
    const views = currentDb.views || [];
    if (!views.some((v) => v.id === activeViewId)) {
      setActiveViewId(views[0]?.id || "");
    }
  }, [currentDb, activeViewId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShowSearchModal((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const displayedRows = rows;

  function openPage(id: string, preferFullScreen = false, dbOverride?: Database) {
    setOpenRowDbOverride(dbOverride);
    setOpenRowId(id);
    setFullPageMode(preferFullScreen);
  }

  async function handleCreateRow(
    title = "Untitled",
    extraProps: Record<string, PropertyValue> = {}
  ) {
    if (!currentDb) return;
    const res = await api.createRow(currentDb.id, { title, properties: extraProps });
    if (activeView.type === "board") {
      setBoardRefreshTick((t) => t + 1);
      await refreshDatabases();
    } else {
      await Promise.all([refreshRows(currentDb.id), refreshDatabases()]);
    }
    if (title === "Untitled") {
      openPage(res.row.id, false, currentDb);
    }
  }

  async function handleUpdateRow(
    rowId: string,
    patch: { title?: string; properties?: Record<string, PropertyValue> }
  ) {
    const res = await api.updateRow(rowId, patch, { minimal: true });
    const touchedApproval =
      patch.properties?.status === "Needs Approval" ||
      patch.properties?.status === "Approved" ||
      patch.properties?.status === "Changes Requested";
    if (activeView.type === "board") {
      if (touchedApproval) await refreshDatabases(undefined, true);
    } else if (res.row) {
      setRows((prev) =>
        prev.map((r) =>
          r.id === rowId
            ? {
                ...r,
                ...res.row,
                attachments: res.row.attachments ?? r.attachments,
                comments_count: res.row.comments_count ?? r.comments_count,
                linked_docs: { ...(r.linked_docs || {}), ...(res.row.linked_docs || {}) },
              }
            : r
        )
      );
      if (touchedApproval) await refreshDatabases(undefined, true);
    } else if (currentDb) {
      await refreshRows(currentDb.id, { force: true });
    }
  }

  async function handleAddColumn(col: ColumnDef) {
    if (!currentDb) return;
    await api.updateDatabase(currentDb.id, { columns: [...currentDb.columns, col] });
    await refreshDatabases();
  }

  async function handleAddStageOption(colId: string, label: string, color: PillColor) {
    if (!currentDb) return;
    const nextCols = currentDb.columns.map((c) => {
      if (c.id !== colId) return c;
      const existing = c.options || [];
      if (existing.some((o) => o.label.toLowerCase() === label.toLowerCase())) return c;
      return { ...c, options: [...existing, { label, color }] };
    });
    await api.updateDatabase(currentDb.id, { columns: nextCols });
    await refreshDatabases();
  }

  async function handleChangeBoardGroupBy(colId: string) {
    if (!currentDb) return;
    const nextViews = currentViews.map((v) =>
      v.id === activeView.id ? { ...v, groupBy: colId } : v
    );
    await api.updateDatabase(currentDb.id, { views: nextViews });
    await refreshDatabases();
  }

  async function handleQuickAddView() {
    if (!currentDb) return;
    const labels: Record<ViewType, string> = {
      table: "Table",
      board: "Board",
      list: "List",
      gallery: "Gallery",
    };
    const newView: ViewDef = {
      id: `v_${Date.now().toString(36)}`,
      name: newViewName.trim() || labels[newViewType],
      type: newViewType,
      groupBy: newViewType === "board" ? primarySelectCol?.id : undefined,
    };
    await api.updateDatabase(currentDb.id, { views: [...currentViews, newView] });
    await refreshDatabases();
    setActiveViewId(newView.id);
    setNewViewName("");
    setAddingView(false);
  }

  async function handleDeleteView(viewId: string) {
    if (!currentDb || currentViews.length <= 1) return;
    const nextViews = currentViews.filter((v) => v.id !== viewId);
    await api.updateDatabase(currentDb.id, { views: nextViews });
    await refreshDatabases();
    if (activeViewId === viewId) setActiveViewId(nextViews[0].id);
  }

  async function handleInlineDbMeta(patch: { title?: string; description?: string }) {
    if (!currentDb) return;
    await api.updateDatabase(currentDb.id, patch);
    await refreshDatabases();
  }

  async function handleDeleteTable(db: Database) {
    if (!confirm(`Delete "${db.title}" and all its rows?`)) return;
    await api.deleteDatabase(db.id);
    await refreshDatabases();
  }

  if (!authChecked) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F7F7F5] text-[14px] text-[#787774]">
        Loading Slate...
      </div>
    );
  }

  if (!user) {
    return <LoginScreen onSuccess={(u) => setUser(u)} />;
  }

  const statusOptions = primarySelectCol?.options || [];

  return (
    <div className="flex h-screen overflow-hidden bg-white">
      {sidebarOpen && (
        <Sidebar
          user={user}
          databases={databases}
          pendingApprovals={pendingApprovals}
          active={activeNav}
          onSelect={(nav) => {
            if (nav.type === "database" && (activeNav.type !== "database" || nav.id !== activeNav.id)) {
              setRows([]);
              setRowsTotal(0);
              setBoardTotal(null);
              setHasMore(false);
              setRowsError(null);
              setStatusFilter("");
              setSearchFilter("");
              setDebouncedSearch("");
            }
            setActiveNav(nav);
            setOpenRowId(null);
          }}
          onOpenSearch={() => setShowSearchModal(true)}
          onNewTable={(defaultFolder) => setStudioModal({ mode: "create", defaultFolder })}
          onCustomizeTable={(db) => setStudioModal({ mode: "edit", db })}
          onDeleteTable={handleDeleteTable}
          onCollapse={() => setSidebarOpen(false)}
          onLogout={async () => {
            await api.logout();
            setUser(null);
          }}
        />
      )}

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-hidden bg-white">
        {/* Top Breadcrumb Bar */}
        <header className="h-11 px-5 border-b border-[#EFEFEC] flex items-center justify-between text-[13px] text-[#787774] shrink-0">
          <div className="flex items-center gap-2 truncate">
            {!sidebarOpen && (
              <button
                onClick={() => setSidebarOpen(true)}
                title="Open sidebar"
                className="p-1 rounded hover:bg-[#F1F1EE] text-[#55544F] cursor-pointer"
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
            )}
            <span>Slate</span>
            <span>/</span>
            <span className="text-[#1F1F1D] font-medium truncate">
              {activeNav.type === "approvals"
                ? "Approvals"
                : activeNav.type === "docs"
                ? "Docs & Notes"
                : activeNav.type === "mcp"
                ? "MCP & API Keys"
                : activeNav.type === "team"
                ? "Team Access"
                : currentDb?.title || "Workspace"}
            </span>
          </div>
          <div className="text-[12px] text-[#9B9A97] hidden sm:block">
            {user.role === "admin" ? "Admin" : "Member"} · {user.email}
          </div>
        </header>

        {/* Degraded Read-Only Banner when Cloudflare D1 Free Daily Limit is Reached */}
        {degradedStatus.active && (
          <div className="px-5 py-2.5 bg-[#FFF8E6] border-b border-[#F3DFA2] flex flex-wrap items-center justify-between gap-3 text-[12.5px] text-[#7A5200] shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 shrink-0 text-[#B7791F]" />
              <span>
                <strong>Read-only mode:</strong> Cloudflare D1&apos;s free daily read limit was
                reached. You&apos;re still signed in with cached workspace data
                {degradedStatus.snapshotAt
                  ? ` (snapshot from ${new Date(degradedStatus.snapshotAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })})`
                  : ""}
                . Live editing resumes automatically at{" "}
                <strong>{degradedStatus.resetAt || "00:00 UTC (5:30 AM IST)"}</strong>.
              </span>
            </div>
            <button
              onClick={() => {
                refreshDatabases(undefined, true);
                if (currentDb) {
                  if (activeView.type === "board") setBoardRefreshTick((t) => t + 1);
                  else refreshRows(currentDb.id, { clearFirst: true, force: true });
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-white hover:bg-[#FFFDF5] border border-[#E7CA77] rounded-md text-[12px] font-medium text-[#7A5200] cursor-pointer shrink-0"
            >
              <RefreshCw className="w-3 h-3" /> Retry live
            </button>
          </div>
        )}

        {/* Scrollable Workspace View */}
        <div className="flex-1 overflow-y-auto">
          {activeNav.type === "approvals" ? (
            <ApprovalsView
              onOpenRow={(rId, dbId) => {
                if (dbId === "db_workspace_docs") {
                  setActiveNav({ type: "docs" });
                  openPage(rId, true, docsDb || undefined);
                } else {
                  setActiveNav({ type: "database", id: dbId });
                  openPage(rId, false, databases.find((d) => d.id === dbId));
                }
              }}
              onChanged={() => refreshDatabases()}
            />
          ) : activeNav.type === "docs" ? (
            <DocsView
              key={docsRefreshTick}
              onDocsMeta={(db) => setDocsDb(db)}
              onOpenDoc={(rId, db) => openPage(rId, true, db || docsDb || undefined)}
            />
          ) : activeNav.type === "mcp" ? (
            <McpAgentsView databases={databases} />
          ) : activeNav.type === "team" ? (
            <TeamView currentUser={user} />
          ) : currentDb ? (
            <div className="w-full px-8 py-6">
              {/* Editable Database Header */}
              <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2.5">
                    <button
                      onClick={() => setStudioModal({ mode: "edit", db: currentDb })}
                      title="Change icon & table settings"
                      className="p-1 -ml-1 rounded-lg hover:bg-[#F3F3F0] text-[#55544F] cursor-pointer"
                    >
                      <IconGlyph name={currentDb.icon} className="w-7 h-7" />
                    </button>
                    <input
                      key={`title-${currentDb.id}`}
                      defaultValue={currentDb.title}
                      onBlur={(e) => {
                        const v = e.target.value.trim();
                        if (v && v !== currentDb.title) handleInlineDbMeta({ title: v });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                      }}
                      className="text-[28px] font-bold tracking-tight text-[#1F1F1D] bg-transparent hover:bg-[#FAFAF8] focus:bg-[#FAFAF8] rounded px-1 -mx-1 focus:outline-none w-full"
                    />
                  </div>
                  <input
                    key={`desc-${currentDb.id}`}
                    defaultValue={currentDb.description}
                    placeholder="Add a subtitle or description for this table..."
                    onBlur={(e) => {
                      if (e.target.value !== currentDb.description) {
                        handleInlineDbMeta({ description: e.target.value });
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    }}
                    className="text-[14px] text-[#787774] placeholder:text-[#C2C2BC] mt-0.5 bg-transparent hover:bg-[#FAFAF8] focus:bg-[#FAFAF8] rounded px-1 -mx-1 focus:outline-none w-full"
                  />
                </div>

                <button
                  onClick={() => setStudioModal({ mode: "edit", db: currentDb })}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-[#55544F] hover:text-[#1F1F1D] bg-[#FAFAF9] hover:bg-[#F1F1EE] border border-[#E4E4E0] rounded-lg transition cursor-pointer shrink-0"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  Customize Table
                </button>
              </div>

              {/* Saved Views Bar + Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E8E8E5] mb-5">
                <div className="flex items-center gap-1 flex-wrap">
                  {currentViews.map((v) => {
                    const Icon = viewIcon(v.type);
                    const isActive = activeView.id === v.id;
                    return (
                      <div key={v.id} className="group flex items-center">
                        <button
                          onClick={() => setActiveViewId(v.id)}
                          className={`inline-flex items-center gap-1.5 px-3 py-2 text-[13.5px] font-medium border-b-2 -mb-px transition cursor-pointer ${
                            isActive
                              ? "border-[#1F1F1D] text-[#1F1F1D]"
                              : "border-transparent text-[#787774] hover:text-[#1F1F1D]"
                          }`}
                        >
                          <Icon className="w-4 h-4" />
                          <span>{v.name}</span>
                          {currentViews.length > 1 && (
                            <span
                              onClick={(e) => {
                                e.stopPropagation();
                                handleDeleteView(v.id);
                              }}
                              title="Remove view"
                              className="opacity-0 group-hover:opacity-100 ml-0.5 p-0.5 rounded hover:bg-[#EAEAE6] text-[#9B9A97] hover:text-[#B42318]"
                            >
                              <X className="w-3 h-3" />
                            </span>
                          )}
                        </button>
                      </div>
                    );
                  })}

                  <button
                    onClick={() => setAddingView((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-2 text-[13px] text-[#8E8D89] hover:text-[#1F1F1D] cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> Add view
                  </button>
                </div>

                <div className="flex items-center gap-2 pb-1.5 flex-wrap">
                  {/* Persistent Row Count Pill (always visible, including <=100 results) */}
                  {(() => {
                    const count =
                      activeView.type === "board"
                        ? boardTotal ?? currentDb.row_count ?? 0
                        : rowsLoading && rows.length === 0
                        ? currentDb.row_count ?? 0
                        : rowsTotal;
                    const isFiltered = Boolean(debouncedSearch.trim() || effectiveStatusFilter);
                    return (
                      <span
                        data-testid="row-count-badge"
                        className="inline-flex items-center gap-1.5 text-[12px] text-[#666560] bg-[#FAFAF9] border border-[#E8E8E5] rounded-lg px-2.5 py-1 tabular-nums whitespace-nowrap"
                      >
                        {rowsLoading && activeView.type !== "board" && (
                          <Loader2 className="w-3 h-3 animate-spin text-[#8E8D89]" />
                        )}
                        <strong className="font-semibold text-[#1F1F1D]">
                          {count.toLocaleString()}
                        </strong>{" "}
                        {isFiltered
                          ? `matching ${count === 1 ? "row" : "rows"}`
                          : count === 1
                          ? "row"
                          : "rows"}
                      </span>
                    );
                  })()}

                  {statusOptions.length > 0 && (
                    <div className="inline-flex items-center gap-1 text-[12.5px] text-[#666560] bg-[#FAFAF9] border border-[#E8E8E5] rounded-lg px-2 py-1">
                      <Filter className="w-3.5 h-3.5 text-[#8E8D89]" />
                      <select
                        value={statusFilter}
                        onChange={(e) => setStatusFilter(e.target.value)}
                        className="bg-transparent focus:outline-none cursor-pointer"
                      >
                        <option value="">
                          {activeView.filterStatus
                            ? `View: ${activeView.filterStatus}`
                            : `All ${primarySelectCol?.name || "Status"}`}
                        </option>
                        {statusOptions.map((o) => (
                          <option key={o.label} value={o.label}>
                            {o.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <button
                    onClick={() => setSortAsc((v) => !v)}
                    className={`inline-flex items-center gap-1 text-[12.5px] px-2.5 py-1 rounded-lg border cursor-pointer transition ${
                      sortAsc
                        ? "bg-[#EAEAE6] border-[#CFCFCA] text-[#1F1F1D]"
                        : "bg-white border-[#E8E8E5] text-[#666560] hover:bg-[#FAFAF9]"
                    }`}
                  >
                    <ArrowUpDown className="w-3.5 h-3.5" /> Sort
                  </button>

                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-[#9B9A97] absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      value={searchFilter}
                      onChange={(e) => setSearchFilter(e.target.value)}
                      placeholder="Filter..."
                      className="w-[140px] focus:w-[190px] transition-all pl-7 pr-6 py-1 text-[12.5px] bg-[#FAFAF9] border border-[#E8E8E5] rounded-lg focus:outline-none focus:bg-white focus:border-[#1F1F1D]"
                    />
                    {searchFilter && (
                      <button
                        type="button"
                        onClick={() => setSearchFilter("")}
                        title="Clear filter"
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <button
                    onClick={() => handleCreateRow("Untitled")}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg transition cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" /> New
                  </button>
                </div>
              </div>

              {/* Inline Add View Bar */}
              {addingView && (
                <div className="mb-4 p-3 bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl flex flex-wrap items-center gap-2.5 max-w-[560px]">
                  <input
                    autoFocus
                    value={newViewName}
                    onChange={(e) => setNewViewName(e.target.value)}
                    placeholder="View name (e.g. Editing Board, Quick List)"
                    className="flex-1 min-w-[180px] text-[13px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
                  />
                  <select
                    value={newViewType}
                    onChange={(e) => setNewViewType(e.target.value as ViewType)}
                    className="text-[13px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5"
                  >
                    <option value="table">Table View</option>
                    <option value="board">Kanban Board</option>
                    <option value="list">List View</option>
                    <option value="gallery">Gallery View</option>
                  </select>
                  <button
                    onClick={handleQuickAddView}
                    className="px-3 py-1.5 bg-[#1F1F1D] text-white text-[12.5px] font-medium rounded-lg cursor-pointer"
                  >
                    Add View
                  </button>
                  <button
                    onClick={() => setAddingView(false)}
                    className="px-2 py-1.5 text-[12.5px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              )}

              {/* Error / Loading State Banner (Table / List / Gallery) */}
              {activeView.type !== "board" && rowsError && (
                <div className="mb-4 p-4 bg-[#FDECEC] border border-[#F7C6C6] rounded-xl flex flex-wrap items-center justify-between gap-3 text-[13px] text-[#B42318]">
                  <div className="flex items-center gap-2 min-w-0">
                    <AlertCircle className="w-4 h-4 shrink-0" />
                    <span className="font-medium">Failed to load rows:</span>
                    <span className="truncate">{rowsError}</span>
                  </div>
                  <button
                    onClick={() => currentDb && refreshRows(currentDb.id, { clearFirst: true })}
                    className="inline-flex items-center gap-1.5 px-3 py-1 bg-white hover:bg-[#FFF5F5] border border-[#F2B8B5] rounded-lg text-[12.5px] font-medium text-[#B42318] cursor-pointer shrink-0"
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Retry
                  </button>
                </div>
              )}

              {activeView.type === "board" ? (
                <BoardView
                  database={currentDb}
                  view={activeView}
                  searchQuery={debouncedSearch}
                  filterCol={primarySelectCol?.id}
                  filterVal={effectiveStatusFilter}
                  sort={sortAsc ? "title_asc" : "position"}
                  refreshTick={boardRefreshTick}
                  onTotalChange={setBoardTotal}
                  onOpenRow={(id) => openPage(id, false, currentDb)}
                  onCreateRowInGroup={(colId, val) =>
                    handleCreateRow("Untitled", { [colId]: val })
                  }
                  onMoveRowToGroup={(rowId, colId, val) =>
                    handleUpdateRow(rowId, { properties: { [colId]: val } })
                  }
                  onAddStageOption={handleAddStageOption}
                  onChangeGroupBy={handleChangeBoardGroupBy}
                />
              ) : rowsLoading && rows.length === 0 && !rowsError ? (
                <div className="py-16 flex items-center justify-center gap-2 text-[13.5px] text-[#787774] border border-[#E8E8E5] rounded-xl bg-[#FAFAF9]">
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading {currentDb.title}...</span>
                </div>
              ) : !rowsError ? (
                <>
                  {activeView.type === "table" && (
                    <TableView
                      database={currentDb}
                      allDatabases={databases}
                      rows={displayedRows}
                      totalRows={rowsTotal}
                      hasMore={hasMore}
                      loadingMore={loadingMore}
                      onLoadMore={loadMoreRows}
                      onOpenRow={(id, targetDbId) =>
                        openPage(
                          id,
                          false,
                          targetDbId ? databases.find((d) => d.id === targetDbId) || currentDb : currentDb
                        )
                      }
                      onOpenDoc={(docId) => openPage(docId, true, currentDb)}
                      onCreateRow={(t) => handleCreateRow(t || "Untitled")}
                      onUpdateRow={handleUpdateRow}
                      onAddColumn={handleAddColumn}
                      onCustomizeTable={() => setStudioModal({ mode: "edit", db: currentDb })}
                      onMediaChanged={() => {
                        refreshRows(currentDb.id);
                        refreshDatabases();
                      }}
                    />
                  )}
                  {activeView.type === "list" && (
                    <ListView
                      database={currentDb}
                      rows={displayedRows}
                      totalRows={rowsTotal}
                      hasMore={hasMore}
                      loadingMore={loadingMore}
                      onLoadMore={loadMoreRows}
                      onOpenRow={(id) => openPage(id, false, currentDb)}
                      onCreateRow={() => handleCreateRow("Untitled")}
                    />
                  )}
                  {activeView.type === "gallery" && (
                    <GalleryView
                      database={currentDb}
                      rows={displayedRows}
                      totalRows={rowsTotal}
                      hasMore={hasMore}
                      loadingMore={loadingMore}
                      onLoadMore={loadMoreRows}
                      onOpenRow={(id) => openPage(id, false, currentDb)}
                      onCreateRow={() => handleCreateRow("Untitled")}
                    />
                  )}
                </>
              ) : null}
            </div>
          ) : degradedStatus.active ? (
            <div className="max-w-[560px] mx-auto my-16 p-6 bg-[#FAFAF9] border border-[#E8E8E5] rounded-2xl text-center space-y-3">
              <div className="w-10 h-10 rounded-full bg-[#FFF8E6] border border-[#F3DFA2] text-[#B7791F] flex items-center justify-center mx-auto">
                <AlertCircle className="w-5 h-5" />
              </div>
              <h2 className="text-[17px] font-semibold text-[#1F1F1D]">
                Signed in — waiting for Cloudflare D1 daily reset
              </h2>
              <p className="text-[13.5px] text-[#666560] leading-relaxed">
                Your session is active, and D1&apos;s free 5M daily row-read quota resets
                automatically at <strong>{degradedStatus.resetAt || "00:00 UTC (5:30 AM IST)"}</strong>.
                Once live data loads after the reset, Slate caches table snapshots automatically so
                future read-only viewing stays populated.
              </p>
              <button
                onClick={() => refreshDatabases(undefined, true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Check if D1 has reset
              </button>
            </div>
          ) : null}
        </div>
      </main>

      {/* Row-as-a-Page / Full-Page Google Docs View */}
      {openRowId && (
        <RowPageView
          rowId={openRowId}
          database={openRowDbOverride || currentDb}
          allDatabases={databases}
          fullScreen={fullPageMode}
          onToggleFullScreen={() => setFullPageMode((v) => !v)}
          onClose={() => {
            setOpenRowId(null);
            setFullPageMode(false);
          }}
          onOpenRow={(id, preferFull, targetDbId) =>
            openPage(
              id,
              preferFull ?? fullPageMode,
              targetDbId
                ? databases.find((d) => d.id === targetDbId) || openRowDbOverride || currentDb
                : openRowDbOverride || currentDb
            )
          }
          onRowChanged={(updatedRow) => {
            if (activeNav.type === "database" && currentDb) {
              if (updatedRow && activeView.type !== "board") {
                setRows((prev) =>
                  prev.map((r) => (r.id === updatedRow.id ? { ...r, ...updatedRow } : r))
                );
                return;
              }
              if (activeView.type === "board") setBoardRefreshTick((t) => t + 1);
              else refreshRows(currentDb.id);
            }
            if (activeNav.type === "docs") setDocsRefreshTick((t) => t + 1);
            if (!updatedRow) refreshDatabases();
          }}
          onRowDeleted={() => {
            setOpenRowId(null);
            if (activeNav.type === "database" && currentDb) {
              if (activeView.type === "board") setBoardRefreshTick((t) => t + 1);
              else refreshRows(currentDb.id);
            }
            if (activeNav.type === "docs") setDocsRefreshTick((t) => t + 1);
            refreshDatabases();
          }}
        />
      )}

      {/* Full Table Builder & Customize Table Studio */}
      {studioModal && (
        <TableStudioModal
          mode={studioModal.mode}
          initialDatabase={studioModal.mode === "edit" ? studioModal.db : undefined}
          defaultFolder={studioModal.mode === "create" ? studioModal.defaultFolder : undefined}
          allDatabases={databases}
          onClose={() => setStudioModal(null)}
          onSaved={(db) => {
            setStudioModal(null);
            refreshDatabases(db.id);
          }}
        />
      )}

      {showSearchModal && (
        <SearchModal
          onClose={() => setShowSearchModal(false)}
          onSelectResult={(rId, dbId) => {
            if (dbId === "db_workspace_docs") {
              setActiveNav({ type: "docs" });
              openPage(rId, true, docsDb || undefined);
            } else {
              setActiveNav({ type: "database", id: dbId });
              openPage(rId, false, databases.find((d) => d.id === dbId));
            }
          }}
        />
      )}
    </div>
  );
}
export default App;
