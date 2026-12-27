import { useMemo, useState } from "react";
import {
  BookOpen,
  CheckSquare,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  LogOut,
  PanelLeftClose,
  Plug,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import type { Database, User } from "../lib/types";
import { IconGlyph } from "./IconGlyph";

export type NavSection =
  | { type: "database"; id: string }
  | { type: "docs" }
  | { type: "approvals" }
  | { type: "mcp" }
  | { type: "team" };

const COLLAPSED_FOLDERS_KEY = "slate_collapsed_folders";

function loadCollapsedFolders(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_FOLDERS_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

export function Sidebar({
  user,
  databases,
  pendingApprovals,
  active,
  onSelect,
  onOpenSearch,
  onNewTable,
  onCustomizeTable,
  onDeleteTable,
  onCollapse,
  onLogout,
}: {
  user: User;
  databases: Database[];
  pendingApprovals: number;
  active: NavSection;
  onSelect: (nav: NavSection) => void;
  onOpenSearch: () => void;
  onNewTable: (defaultFolder?: string) => void;
  onCustomizeTable: (db: Database) => void;
  onDeleteTable: (db: Database) => void;
  onCollapse: () => void;
  onLogout: () => void;
}) {
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>(
    loadCollapsedFolders
  );

  function toggleFolder(folderName: string) {
    setCollapsedFolders((prev) => {
      const next = { ...prev, [folderName]: !prev[folderName] };
      try {
        localStorage.setItem(COLLAPSED_FOLDERS_KEY, JSON.stringify(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }

  const { folderGroups, ungrouped } = useMemo(() => {
    const map = new Map<string, Database[]>();
    const loose: Database[] = [];
    for (const db of databases) {
      const f = (db.folder || "").trim();
      if (f) {
        if (!map.has(f)) map.set(f, []);
        map.get(f)!.push(db);
      } else {
        loose.push(db);
      }
    }
    return {
      folderGroups: Array.from(map.entries()),
      ungrouped: loose,
    };
  }, [databases]);

  function renderDbItem(db: Database, indented = false) {
    const isActive = active.type === "database" && active.id === db.id;
    return (
      <div
        key={db.id}
        onClick={() => onSelect({ type: "database", id: db.id })}
        className={`group flex items-center justify-between ${
          indented ? "pl-6 pr-2.5" : "px-2.5"
        } py-1.5 rounded-md text-[13.5px] cursor-pointer transition ${
          isActive
            ? "bg-[#EAEAE6] text-[#1F1F1D] font-medium"
            : "text-[#4D4C47] hover:bg-[#ECECE9]"
        }`}
      >
        <span className="flex items-center gap-2.5 min-w-0">
          <IconGlyph name={db.icon} className="w-4 h-4 text-[#787774] shrink-0" />
          <span className="truncate">{db.title}</span>
        </span>
        <span className="flex items-center gap-0.5 shrink-0">
          {db.row_count !== undefined && (
            <span className="text-[11px] text-[#9B9A97] group-hover:hidden">
              {db.row_count}
            </span>
          )}
          <button
            onClick={(e) => {
              e.stopPropagation();
              onCustomizeTable(db);
            }}
            title="Customize columns, folder & views"
            className="hidden group-hover:inline-flex p-0.5 rounded hover:bg-[#DFDFDA] text-[#787774] hover:text-[#1F1F1D]"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
          </button>
          {databases.length > 1 && (
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDeleteTable(db);
              }}
              title="Delete table"
              className="hidden group-hover:inline-flex p-0.5 rounded hover:bg-[#DFDFDA] text-[#8E8D89] hover:text-[#B42318]"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          )}
        </span>
      </div>
    );
  }

  return (
    <aside className="w-[248px] shrink-0 bg-[#F7F7F5] border-r border-[#E8E8E5] flex flex-col h-screen select-none">
      {/* Workspace Brand */}
      <div className="px-3.5 pt-3.5 pb-2 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-md bg-[#1F1F1D] text-white flex items-center justify-center font-bold text-xs shrink-0">
            S
          </div>
          <div className="min-w-0">
            <div className="text-[14px] font-semibold text-[#1F1F1D] truncate leading-tight">
              Slate
            </div>
            <div className="text-[11px] text-[#8E8D89] truncate">Team &amp; Agent Hub</div>
          </div>
        </div>
        <button
          onClick={onCollapse}
          title="Collapse sidebar"
          className="p-1 rounded hover:bg-[#EAEAE6] text-[#8E8D89] hover:text-[#1F1F1D] cursor-pointer"
        >
          <PanelLeftClose className="w-4 h-4" />
        </button>
      </div>

      {/* Primary Quick Nav */}
      <div className="px-2 py-2 space-y-0.5">
        <button
          onClick={onOpenSearch}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13.5px] text-[#55544F] hover:bg-[#ECECE9] transition cursor-pointer"
        >
          <span className="flex items-center gap-2.5">
            <Search className="w-4 h-4 text-[#787774]" />
            <span>Search</span>
          </span>
          <span className="text-[11px] text-[#9B9A97] bg-white/80 border border-[#E4E4E0] rounded px-1.5 py-0.2">
            ⌘K
          </span>
        </button>

        <button
          onClick={() => onSelect({ type: "approvals" })}
          className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-[13.5px] transition cursor-pointer ${
            active.type === "approvals"
              ? "bg-[#EAEAE6] text-[#1F1F1D] font-medium"
              : "text-[#55544F] hover:bg-[#ECECE9]"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <CheckSquare className="w-4 h-4 text-[#787774]" />
            <span>Approvals</span>
          </span>
          {pendingApprovals > 0 && (
            <span className="text-[11px] font-semibold bg-[#FEF0C7] text-[#9A6300] px-1.5 py-0.5 rounded-full min-w-[20px] text-center">
              {pendingApprovals}
            </span>
          )}
        </button>

        <button
          onClick={() => onSelect({ type: "docs" })}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13.5px] transition cursor-pointer ${
            active.type === "docs"
              ? "bg-[#EAEAE6] text-[#1F1F1D] font-medium"
              : "text-[#55544F] hover:bg-[#ECECE9]"
          }`}
        >
          <BookOpen className="w-4 h-4 text-[#787774]" />
          <span>Docs &amp; Notes</span>
        </button>

        <button
          onClick={() => onSelect({ type: "mcp" })}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13.5px] transition cursor-pointer ${
            active.type === "mcp"
              ? "bg-[#EAEAE6] text-[#1F1F1D] font-medium"
              : "text-[#55544F] hover:bg-[#ECECE9]"
          }`}
        >
          <Plug className="w-4 h-4 text-[#787774]" />
          <span>MCP &amp; API Keys</span>
        </button>

        <button
          onClick={() => onSelect({ type: "team" })}
          className={`w-full flex items-center gap-2.5 px-2.5 py-1.5 rounded-md text-[13.5px] transition cursor-pointer ${
            active.type === "team"
              ? "bg-[#EAEAE6] text-[#1F1F1D] font-medium"
              : "text-[#55544F] hover:bg-[#ECECE9]"
          }`}
        >
          <Users className="w-4 h-4 text-[#787774]" />
          <span>Team Access</span>
        </button>
      </div>

      {/* Databases Section */}
      <div className="px-4 pt-4 pb-1.5 flex items-center justify-between">
        <span className="text-[11px] font-semibold tracking-wider text-[#9B9A97] uppercase">
          Tables &amp; Databases
        </span>
        <button
          onClick={() => onNewTable()}
          title="New Custom Table"
          className="p-0.5 rounded hover:bg-[#E8E8E4] text-[#787774] hover:text-[#1F1F1D] transition cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 space-y-0.5">
        {/* Grouped Folder Sections */}
        {folderGroups.map(([folderName, dbs]) => {
          const isCollapsed = Boolean(collapsedFolders[folderName]);
          return (
            <div key={folderName} className="pt-1 pb-0.5">
              <div
                onClick={() => toggleFolder(folderName)}
                className="group/fld flex items-center justify-between px-2 py-1 rounded-md text-[12.5px] font-semibold text-[#55544F] hover:bg-[#ECECE9] cursor-pointer transition"
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  {isCollapsed ? (
                    <ChevronRight className="w-3.5 h-3.5 text-[#8E8D89] shrink-0" />
                  ) : (
                    <ChevronDown className="w-3.5 h-3.5 text-[#8E8D89] shrink-0" />
                  )}
                  {isCollapsed ? (
                    <Folder className="w-3.5 h-3.5 text-[#787774] shrink-0" />
                  ) : (
                    <FolderOpen className="w-3.5 h-3.5 text-[#787774] shrink-0" />
                  )}
                  <span className="truncate">{folderName}</span>
                </span>
                <span className="flex items-center gap-0.5 shrink-0">
                  <span className="text-[11px] font-normal text-[#9B9A97] group-hover/fld:hidden">
                    {dbs.length}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onNewTable(folderName);
                    }}
                    title={`New table in ${folderName}`}
                    className="hidden group-hover/fld:inline-flex p-0.5 rounded hover:bg-[#DFDFDA] text-[#787774] hover:text-[#1F1F1D]"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                </span>
              </div>
              {!isCollapsed && (
                <div className="mt-0.5 space-y-0.5">
                  {dbs.map((db) => renderDbItem(db, true))}
                </div>
              )}
            </div>
          );
        })}

        {/* Ungrouped Tables */}
        {ungrouped.length > 0 && folderGroups.length > 0 && (
          <div className="pt-2 pb-0.5 px-2 text-[10.5px] font-semibold uppercase tracking-wider text-[#A8A7A3]">
            Workspace
          </div>
        )}
        {ungrouped.map((db) => renderDbItem(db, false))}

        <button
          onClick={() => onNewTable()}
          className="w-full flex items-center gap-2.5 px-2.5 py-1.5 mt-1 rounded-md text-[13px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#ECECE9] transition cursor-pointer"
        >
          <Plus className="w-4 h-4" />
          <span>New Custom Table</span>
        </button>
      </div>

      {/* Footer Profile */}
      <div className="p-2.5 border-t border-[#E8E8E5] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <div className="w-7 h-7 rounded-full bg-[#1F1F1D] text-white text-[12px] font-medium flex items-center justify-center shrink-0">
            {(user.name || user.email)[0].toUpperCase()}
          </div>
          <div className="min-w-0">
            <div className="text-[12.5px] font-medium text-[#1F1F1D] truncate leading-tight">
              {user.name}
            </div>
            <div className="text-[11px] text-[#8E8D89] truncate">{user.email}</div>
          </div>
        </div>
        <button
          onClick={onLogout}
          title="Sign out"
          className="p-1.5 rounded-md text-[#787774] hover:text-[#1F1F1D] hover:bg-[#E8E8E4] transition cursor-pointer shrink-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </aside>
  );
}
