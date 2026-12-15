import { useEffect, useMemo, useState } from "react";
import {
  ArrowUpDown,
  Filter,
  Kanban,
  LayoutGrid,
  List as ListIcon,
  PanelLeftOpen,
  Plus,
  Search,
  SlidersHorizontal,
  Table2,
  X,
} from "lucide-react";
import { api } from "./lib/api";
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

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [databases, setDatabases] = useState<Database[]>([]);
  const [docsDb, setDocsDb] = useState<Database | null>(null);
  const [docsRefreshTick, setDocsRefreshTick] = useState(0);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const [activeNav, setActiveNav] = useState<NavSection>({ type: "database", id: "" });
  const [rows, setRows] = useState<RowItem[]>([]);
  const [activeViewId, setActiveViewId] = useState<string>("");
  const [searchFilter, setSearchFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [sortAsc, setSortAsc] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);

  const [openRowId, setOpenRowId] = useState<string | null>(null);
  const [openRowDbOverride, setOpenRowDbOverride] = useState<Database | undefined>(undefined);
  const [fullPageMode, setFullPageMode] = useState(false);
  const [studioModal, setStudioModal] = useState<
    { mode: "create" } | { mode: "edit"; db: Database } | null
  >(null);
  const [showSearchModal, setShowSearchModal] = useState(false);

  // Quick "+ Add View" inline popover state
  const [addingView, setAddingView] = useState(false);
  const [newViewName, setNewViewName] = useState("");
  const [newViewType, setNewViewType] = useState<ViewType>("board");

  async function refreshDatabases(selectId?: string) {
    const res = await api.listDatabases();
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

  async function refreshRows(dbId: string) {
    if (!dbId) return;
    const res = await api.listRows(dbId);
    setRows(res.rows);
  }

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

  const currentDb = useMemo(
    () =>
      activeNav.type === "database"
        ? databases.find((d) => d.id === activeNav.id)
        : databases[0],
    [databases, activeNav]
  );

  useEffect(() => {
    if (user && activeNav.type === "database" && activeNav.id) {
      refreshRows(activeNav.id);
      setStatusFilter("");
      setSearchFilter("");
      setAddingView(false);
    }
  }, [user, activeNav]);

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

  const displayedRows = useMemo(() => {
    let list = [...rows];
    if (searchFilter.trim()) {
      const q = searchFilter.toLowerCase();
      list = list.filter(
        (r) =>
          r.title.toLowerCase().includes(q) ||
          JSON.stringify(r.properties).toLowerCase().includes(q)
      );
    }
    const effectiveFilter = statusFilter || activeView.filterStatus || "";
    if (effectiveFilter && primarySelectCol) {
      list = list.filter(
        (r) => String(r.properties?.[primarySelectCol.id] || "") === effectiveFilter
      );
    }
    if (sortAsc) {
      list.sort((a, b) => a.title.localeCompare(b.title));
    }
    return list;
  }, [rows, searchFilter, statusFilter, activeView.filterStatus, primarySelectCol, sortAsc]);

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
    await Promise.all([refreshRows(currentDb.id), refreshDatabases()]);
    if (title === "Untitled") {
      openPage(res.row.id, false, currentDb);
    }
  }

  async function handleUpdateRow(
    rowId: string,
    patch: { title?: string; properties?: Record<string, PropertyValue> }
  ) {
    await api.updateRow(rowId, patch);
    if (currentDb) await Promise.all([refreshRows(currentDb.id), refreshDatabases()]);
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
            setActiveNav(nav);
            setOpenRowId(null);
          }}
          onOpenSearch={() => setShowSearchModal(true)}
          onNewTable={() => setStudioModal({ mode: "create" })}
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
            <div className="px-8 py-7 max-w-[1380px]">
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
                      className="text-[28px] font-bold tracking-tight text-[#1F1F1D] bg-transparent hover:bg-[#FAFAF8] focus:bg-[#FAFAF8] rounded px-1 -mx-1 focus:outline-none w-full max-w-[600px]"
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
                    className="text-[14px] text-[#787774] placeholder:text-[#C2C2BC] mt-0.5 bg-transparent hover:bg-[#FAFAF8] focus:bg-[#FAFAF8] rounded px-1 -mx-1 focus:outline-none w-full max-w-[680px]"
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

                <div className="flex items-center gap-2 pb-1.5">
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
                      className="w-[140px] focus:w-[190px] transition-all pl-7 pr-2.5 py-1 text-[12.5px] bg-[#FAFAF9] border border-[#E8E8E5] rounded-lg focus:outline-none focus:bg-white focus:border-[#1F1F1D]"
                    />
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

              {/* Active View Renderer */}
              {activeView.type === "table" && (
                <TableView
                  database={currentDb}
                  rows={displayedRows}
                  onOpenRow={(id) => openPage(id, false, currentDb)}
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
              {activeView.type === "board" && (
                <BoardView
                  database={currentDb}
                  view={activeView}
                  rows={displayedRows}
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
              )}
              {activeView.type === "list" && (
                <ListView
                  database={currentDb}
                  rows={displayedRows}
                  onOpenRow={(id) => openPage(id, false, currentDb)}
                  onCreateRow={() => handleCreateRow("Untitled")}
                />
              )}
              {activeView.type === "gallery" && (
                <GalleryView
                  database={currentDb}
                  rows={displayedRows}
                  onOpenRow={(id) => openPage(id, false, currentDb)}
                  onCreateRow={() => handleCreateRow("Untitled")}
                />
              )}
            </div>
          ) : null}
        </div>
      </main>

      {/* Row-as-a-Page / Full-Page Google Docs View */}
      {openRowId && (
        <RowPageView
          rowId={openRowId}
          database={openRowDbOverride || currentDb}
          fullScreen={fullPageMode}
          onToggleFullScreen={() => setFullPageMode((v) => !v)}
          onClose={() => {
            setOpenRowId(null);
            setFullPageMode(false);
          }}
          onOpenRow={(id, preferFull) =>
            openPage(id, preferFull ?? fullPageMode, openRowDbOverride || currentDb)
          }
          onRowChanged={() => {
            if (activeNav.type === "database" && currentDb) refreshRows(currentDb.id);
            if (activeNav.type === "docs") setDocsRefreshTick((t) => t + 1);
            refreshDatabases();
          }}
          onRowDeleted={() => {
            setOpenRowId(null);
            if (activeNav.type === "database" && currentDb) refreshRows(currentDb.id);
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
