import { useState, type FormEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  Columns3,
  Kanban,
  LayoutGrid,
  List as ListIcon,
  Plus,
  SlidersHorizontal,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  getPillStyle,
  OPTION_COLORS,
  type ColumnDef,
  type ColumnType,
  type Database,
  type PillColor,
  type SelectOption,
  type ViewDef,
  type ViewType,
} from "../lib/types";
import { ICON_CHOICES, IconGlyph } from "./IconGlyph";

const COLUMN_TYPE_LABELS: Record<ColumnType, string> = {
  select: "Status / Select",
  multi_select: "Multi-Select Tags",
  doc: "Pages & Docs (Script / Blog / Notes)",
  relation: "Relation (Link Rows Across Tables)",
  media: "Files & Media (Video / Audio / Image)",
  text: "Text",
  number: "Number",
  person: "Owner / Agent",
  url: "URL / Link",
  date: "Date",
  checkbox: "Checkbox",
};

const BLUEPRINTS: Record<
  string,
  { label: string; desc: string; columns: ColumnDef[]; views: ViewDef[] }
> = {
  blank: {
    label: "Start Blank",
    desc: "Just Title + a Status column — design every column yourself",
    columns: [
      {
        id: "status",
        name: "Status",
        type: "select",
        options: [
          { label: "To Do", color: "gray" },
          { label: "In Progress", color: "blue" },
          { label: "Done", color: "green" },
        ],
      },
    ],
    views: [
      { id: "v_table", name: "Table", type: "table" },
      { id: "v_board", name: "Board", type: "board", groupBy: "status" },
    ],
  },
  content: {
    label: "Video & Content",
    desc: "Status, Owner/Agent, Format, Tags, and Links",
    columns: [
      {
        id: "status",
        name: "Status",
        type: "select",
        options: [
          { label: "Idea", color: "gray" },
          { label: "Agent Draft", color: "purple" },
          { label: "In Production", color: "blue" },
          { label: "Needs Approval", color: "amber" },
          { label: "Approved", color: "green" },
        ],
      },
      { id: "owner", name: "Agent / Owner", type: "person" },
      {
        id: "format",
        name: "Format",
        type: "select",
        options: [
          { label: "Short (9:16)", color: "amber" },
          { label: "Long-Form", color: "blue" },
          { label: "Script", color: "purple" },
        ],
      },
      {
        id: "tags",
        name: "Tags",
        type: "multi_select",
        options: [
          { label: "YouTube", color: "red" },
          { label: "Reels", color: "purple" },
          { label: "AI Agents", color: "blue" },
        ],
      },
      { id: "script_doc", name: "Script / Doc", type: "doc" },
      { id: "link", name: "Links", type: "url" },
    ],
    views: [
      { id: "v_table", name: "Table", type: "table" },
      { id: "v_board", name: "Board", type: "board", groupBy: "status" },
      { id: "v_list", name: "List", type: "list" },
      { id: "v_gallery", name: "Gallery", type: "gallery" },
    ],
  },
  workflow: {
    label: "Agent Workflow",
    desc: "Stage, Assigned Agent, Priority, Due Date, Deliverable URL",
    columns: [
      {
        id: "status",
        name: "Stage",
        type: "select",
        options: [
          { label: "Queued", color: "gray" },
          { label: "Running", color: "blue" },
          { label: "Needs Approval", color: "amber" },
          { label: "Shipped", color: "green" },
        ],
      },
      { id: "owner", name: "Agent / Owner", type: "person" },
      {
        id: "priority",
        name: "Priority",
        type: "select",
        options: [
          { label: "High", color: "red" },
          { label: "Medium", color: "amber" },
          { label: "Low", color: "gray" },
        ],
      },
      { id: "due_date", name: "Due Date", type: "date" },
      { id: "link", name: "Output Link", type: "url" },
    ],
    views: [
      { id: "v_table", name: "Table", type: "table" },
      { id: "v_board", name: "Kanban", type: "board", groupBy: "status" },
      { id: "v_list", name: "List", type: "list" },
    ],
  },
};

function makeSlug(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "") || `col_${Date.now().toString(36)}`
  );
}

export function TableStudioModal({
  mode,
  initialDatabase,
  defaultFolder,
  allDatabases = [],
  onClose,
  onSaved,
}: {
  mode: "create" | "edit";
  initialDatabase?: Database;
  defaultFolder?: string;
  allDatabases?: Database[];
  onClose: () => void;
  onSaved: (db: Database) => void;
}) {
  const [tab, setTab] = useState<"basics" | "columns" | "views">("basics");
  const [title, setTitle] = useState(initialDatabase?.title || "");
  const [description, setDescription] = useState(initialDatabase?.description || "");
  const [folder, setFolder] = useState(initialDatabase?.folder || defaultFolder || "");
  const [icon, setIcon] = useState(initialDatabase?.icon || "table");
  const existingFolders = Array.from(
    new Set(allDatabases.map((d) => (d.folder || "").trim()).filter(Boolean))
  );
  const [columns, setColumns] = useState<ColumnDef[]>(
    initialDatabase
      ? JSON.parse(JSON.stringify(initialDatabase.columns))
      : JSON.parse(JSON.stringify(BLUEPRINTS.blank.columns))
  );
  const [views, setViews] = useState<ViewDef[]>(
    initialDatabase
      ? JSON.parse(JSON.stringify(initialDatabase.views))
      : JSON.parse(JSON.stringify(BLUEPRINTS.blank.views))
  );
  const [selectedBlueprint, setSelectedBlueprint] = useState<string>("blank");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [newOptText, setNewOptText] = useState<Record<string, string>>({});

  const selectColumns = columns.filter((c) => c.type === "select");

  function applyBlueprint(key: string) {
    const bp = BLUEPRINTS[key];
    if (!bp) return;
    setSelectedBlueprint(key);
    setColumns(JSON.parse(JSON.stringify(bp.columns)));
    setViews(JSON.parse(JSON.stringify(bp.views)));
  }

  function addColumn() {
    const id = `col_${Date.now().toString(36).slice(-4)}`;
    setColumns([...columns, { id, name: "New Column", type: "text" }]);
  }

  function updateColumn(idx: number, patch: Partial<ColumnDef>) {
    setColumns((prev) =>
      prev.map((c, i) => {
        if (i !== idx) return c;
        const next = { ...c, ...patch };
        if (
          (patch.type === "select" || patch.type === "multi_select") &&
          (!next.options || next.options.length === 0)
        ) {
          next.options = [
            { label: "Stage 1", color: "gray" },
            { label: "Stage 2", color: "blue" },
            { label: "Done", color: "green" },
          ];
        }
        return next;
      })
    );
  }

  function moveColumn(idx: number, dir: -1 | 1) {
    const target = idx + dir;
    if (target < 0 || target >= columns.length) return;
    const next = [...columns];
    [next[idx], next[target]] = [next[target], next[idx]];
    setColumns(next);
  }

  function deleteColumn(idx: number) {
    setColumns((prev) => prev.filter((_, i) => i !== idx));
  }

  function addOption(colIdx: number) {
    const col = columns[colIdx];
    const label = (newOptText[col.id] || "").trim();
    if (!label) return;
    const opts = col.options || [];
    if (opts.some((o) => o.label.toLowerCase() === label.toLowerCase())) return;
    const nextColor = OPTION_COLORS[opts.length % OPTION_COLORS.length];
    updateColumn(colIdx, { options: [...opts, { label, color: nextColor }] });
    setNewOptText((prev) => ({ ...prev, [col.id]: "" }));
  }

  function updateOption(colIdx: number, optIdx: number, patch: Partial<SelectOption>) {
    const opts = [...(columns[colIdx].options || [])];
    opts[optIdx] = { ...opts[optIdx], ...patch };
    updateColumn(colIdx, { options: opts });
  }

  function deleteOption(colIdx: number, optIdx: number) {
    const opts = (columns[colIdx].options || []).filter((_, i) => i !== optIdx);
    updateColumn(colIdx, { options: opts });
  }

  function addView(type: ViewType) {
    const labels: Record<ViewType, string> = {
      table: "Table",
      board: "Board",
      list: "List",
      gallery: "Gallery",
    };
    const count = views.filter((v) => v.type === type).length;
    const name = count === 0 ? labels[type] : `${labels[type]} ${count + 1}`;
    const newView: ViewDef = {
      id: `v_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      name,
      type,
      groupBy: type === "board" ? selectColumns[0]?.id || "status" : undefined,
    };
    setViews([...views, newView]);
  }

  function updateView(idx: number, patch: Partial<ViewDef>) {
    setViews((prev) => prev.map((v, i) => (i === idx ? { ...v, ...patch } : v)));
  }

  function deleteView(idx: number) {
    if (views.length <= 1) return;
    setViews((prev) => prev.filter((_, i) => i !== idx));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setTab("basics");
      setError("Please enter a table name.");
      return;
    }
    setError("");
    setSaving(true);
    try {
      // Ensure every column has a clean unique id on create
      const cleanedCols = columns.map((c, idx) => ({
        ...c,
        name: c.name.trim() || `Column ${idx + 1}`,
        id:
          mode === "create"
            ? c.id.startsWith("col_")
              ? `${makeSlug(c.name)}_${idx}`
              : c.id
            : c.id,
      }));
      const cleanedViews =
        views.length > 0 ? views : [{ id: "v_table", name: "Table", type: "table" as ViewType }];

      if (mode === "create") {
        const res = await api.createDatabase({
          title: title.trim(),
          description: description.trim(),
          folder: folder.trim(),
          icon,
          columns: cleanedCols,
          views: cleanedViews,
        });
        onSaved(res.database);
      } else if (initialDatabase) {
        const res = await api.updateDatabase(initialDatabase.id, {
          title: title.trim(),
          description: description.trim(),
          folder: folder.trim(),
          icon,
          columns: cleanedCols,
          views: cleanedViews,
        });
        onSaved(res.database);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save table");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/30 backdrop-blur-[1px] flex items-center justify-center p-4">
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-[740px] max-h-[88vh] bg-white border border-[#E8E8E5] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#EFEFEC] flex items-center justify-between shrink-0">
          <div className="flex items-center gap-2.5">
            <SlidersHorizontal className="w-4 h-4 text-[#55544F]" />
            <div>
              <h2 className="text-[16px] font-semibold text-[#1F1F1D]">
                {mode === "create" ? "Create Custom Table" : `Customize "${initialDatabase?.title}"`}
              </h2>
              <p className="text-[12px] text-[#787774]">
                Full control over columns, workflow stages, tag colors, and views.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#F1F1EE] text-[#787774] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Studio Tabs */}
        <div className="px-6 border-b border-[#EFEFEC] flex items-center gap-1 bg-[#FAFAF9] shrink-0">
          {(
            [
              ["basics", "1. Basics & Icon"],
              ["columns", `2. Columns & Stages (${columns.length})`],
              ["views", `3. Views (${views.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              className={`px-3.5 py-2.5 text-[13px] font-medium border-b-2 -mb-px transition cursor-pointer ${
                tab === id
                  ? "border-[#1F1F1D] text-[#1F1F1D]"
                  : "border-transparent text-[#787774] hover:text-[#1F1F1D]"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {tab === "basics" && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
                    Table Name *
                  </label>
                  <input
                    autoFocus
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. YouTube Shorts, Client Approvals, Script Vault"
                    className="w-full text-[14px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
                    Subtitle / Purpose
                  </label>
                  <input
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    placeholder="e.g. Every short-form video from raw hook to approved cut"
                    className="w-full text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
                  Sidebar Folder / Group (optional)
                </label>
                <input
                  list="slate-folder-suggestions"
                  value={folder}
                  onChange={(e) => setFolder(e.target.value)}
                  placeholder="e.g. D2C Brand Breakdowns, SaaS Brand Breakdowns, Playbooks..."
                  className="w-full text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
                />
                <datalist id="slate-folder-suggestions">
                  {existingFolders.map((f) => (
                    <option key={f} value={f} />
                  ))}
                </datalist>
              </div>

              <div>
                <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">Icon</label>
                <div className="flex flex-wrap gap-1.5">
                  {ICON_CHOICES.map((ic) => (
                    <button
                      type="button"
                      key={ic.id}
                      onClick={() => setIcon(ic.id)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border text-[12px] cursor-pointer transition ${
                        icon === ic.id
                          ? "bg-[#1F1F1D] border-[#1F1F1D] text-white"
                          : "bg-white border-[#E8E8E5] text-[#55544F] hover:bg-[#F7F7F5]"
                      }`}
                    >
                      <IconGlyph name={ic.id} className="w-3.5 h-3.5" />
                      <span>{ic.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {mode === "create" && (
                <div>
                  <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">
                    Starting Structure (fully editable in the next tabs)
                  </label>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    {Object.entries(BLUEPRINTS).map(([key, bp]) => (
                      <button
                        type="button"
                        key={key}
                        onClick={() => applyBlueprint(key)}
                        className={`text-left p-3 rounded-xl border transition cursor-pointer ${
                          selectedBlueprint === key
                            ? "border-[#1F1F1D] bg-[#FAFAF8] ring-1 ring-[#1F1F1D]"
                            : "border-[#E8E8E5] hover:border-[#C2C2BC]"
                        }`}
                      >
                        <div className="text-[13px] font-semibold text-[#1F1F1D]">{bp.label}</div>
                        <div className="text-[11.5px] text-[#787774] mt-0.5 leading-snug">
                          {bp.desc}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="bg-[#FAFAF9] border border-[#EFEFEC] rounded-xl p-3.5 text-[12.5px] text-[#666560] flex items-center justify-between gap-3">
                <span>
                  Every table automatically includes a <strong>Title</strong> (clickable as a full
                  Notion page), <strong>Media Attachments</strong> (video, audio, images, links),
                  and <strong>Nested Sub-Pages</strong>.
                </span>
                <button
                  type="button"
                  onClick={() => setTab("columns")}
                  className="px-3 py-1.5 bg-white border border-[#DCDCD8] hover:border-[#1F1F1D] rounded-lg text-[12px] font-medium text-[#1F1F1D] shrink-0 cursor-pointer"
                >
                  Edit Columns →
                </button>
              </div>
            </>
          )}

          {tab === "columns" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <div className="text-[13px] text-[#787774]">
                  Add any fields you need. <strong>Status / Select</strong> columns also power your
                  Kanban Board stages.
                </div>
                <button
                  type="button"
                  onClick={addColumn}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[12.5px] font-medium rounded-lg cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Column
                </button>
              </div>

              {columns.length === 0 ? (
                <div className="border border-dashed border-[#DCDCD8] rounded-xl p-8 text-center text-[13px] text-[#8E8D89]">
                  No custom columns yet — click <strong>+ Add Column</strong> to define your schema.
                </div>
              ) : (
                <div className="space-y-3">
                  {columns.map((col, idx) => (
                    <div
                      key={col.id}
                      className="border border-[#E8E8E5] rounded-xl p-3.5 bg-[#FAFAF9] space-y-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <Columns3 className="w-4 h-4 text-[#9B9A97] shrink-0" />
                        <input
                          value={col.name}
                          onChange={(e) => updateColumn(idx, { name: e.target.value })}
                          placeholder="Column name"
                          className="flex-1 min-w-[160px] text-[13.5px] font-medium bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
                        />
                        <select
                          value={col.type}
                          onChange={(e) =>
                            updateColumn(idx, { type: e.target.value as ColumnType })
                          }
                          className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5"
                        >
                          {Object.entries(COLUMN_TYPE_LABELS).map(([k, label]) => (
                            <option key={k} value={k}>
                              {label}
                            </option>
                          ))}
                        </select>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => moveColumn(idx, -1)}
                            disabled={idx === 0}
                            className="p-1.5 rounded hover:bg-[#EAEAE6] disabled:opacity-30 text-[#666560] cursor-pointer"
                            title="Move up"
                          >
                            <ArrowUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => moveColumn(idx, 1)}
                            disabled={idx === columns.length - 1}
                            className="p-1.5 rounded hover:bg-[#EAEAE6] disabled:opacity-30 text-[#666560] cursor-pointer"
                            title="Move down"
                          >
                            <ArrowDown className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteColumn(idx)}
                            className="p-1.5 rounded hover:bg-[#FDECEC] text-[#8E8D89] hover:text-[#B42318] cursor-pointer"
                            title="Remove column"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {col.type === "relation" && (
                        <div className="flex flex-wrap items-center gap-2 pl-6 text-[12.5px]">
                          <span className="text-[#787774]">Related table:</span>
                          <select
                            value={col.relation_database_id || ""}
                            onChange={(e) =>
                              updateColumn(idx, {
                                relation_database_id: e.target.value || undefined,
                              })
                            }
                            className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1 text-[#1F1F1D]"
                          >
                            <option value="">Any table in workspace</option>
                            {allDatabases.map((db) => (
                              <option key={db.id} value={db.id}>
                                {db.folder ? `${db.folder} / ` : ""}
                                {db.title}
                              </option>
                            ))}
                          </select>
                        </div>
                      )}

                      {/* Options Editor for Select / Multi-Select */}
                      {(col.type === "select" || col.type === "multi_select") && (
                        <div className="pl-6 space-y-2">
                          <div className="text-[11.5px] font-medium text-[#787774]">
                            Options / Stages (click pill color dot to cycle color):
                          </div>
                          <div className="flex flex-wrap gap-1.5">
                            {(col.options || []).map((opt, optIdx) => (
                              <div
                                key={`${opt.label}-${optIdx}`}
                                className={`inline-flex items-center gap-1.5 pl-2 pr-1 py-0.5 rounded-full border text-[12px] font-medium ${getPillStyle(
                                  opt.color
                                )}`}
                              >
                                <button
                                  type="button"
                                  title="Cycle color"
                                  onClick={() => {
                                    const nextColor =
                                      OPTION_COLORS[
                                        (OPTION_COLORS.indexOf(opt.color) + 1) %
                                          OPTION_COLORS.length
                                      ] as PillColor;
                                    updateOption(idx, optIdx, { color: nextColor });
                                  }}
                                  className="w-2.5 h-2.5 rounded-full bg-current opacity-60 hover:opacity-100 cursor-pointer"
                                />
                                <input
                                  value={opt.label}
                                  onChange={(e) =>
                                    updateOption(idx, optIdx, { label: e.target.value })
                                  }
                                  style={{ width: `${Math.max(5, opt.label.length + 1)}ch` }}
                                  className="bg-transparent focus:outline-none text-current font-medium"
                                />
                                <button
                                  type="button"
                                  onClick={() => deleteOption(idx, optIdx)}
                                  className="p-0.5 rounded-full hover:bg-black/10 cursor-pointer"
                                >
                                  <X className="w-3 h-3" />
                                </button>
                              </div>
                            ))}
                          </div>
                          <div className="flex items-center gap-1.5 max-w-[300px]">
                            <input
                              value={newOptText[col.id] || ""}
                              onChange={(e) =>
                                setNewOptText((prev) => ({ ...prev, [col.id]: e.target.value }))
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  addOption(idx);
                                }
                              }}
                              placeholder="+ Add option / stage..."
                              className="flex-1 text-[12px] bg-white border border-[#DCDCD8] rounded-md px-2.5 py-1 focus:outline-none focus:border-[#1F1F1D]"
                            />
                            <button
                              type="button"
                              onClick={() => addOption(idx)}
                              className="px-2.5 py-1 bg-white border border-[#DCDCD8] hover:border-[#1F1F1D] rounded-md text-[12px] font-medium text-[#1F1F1D] cursor-pointer"
                            >
                              Add
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === "views" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-[13px] text-[#787774]">
                  Choose which views appear in this table's tab bar and how each view is organized.
                </div>
                <div className="flex items-center gap-1.5">
                  {(
                    [
                      ["table", "Table", Table2],
                      ["board", "Board", Kanban],
                      ["list", "List", ListIcon],
                      ["gallery", "Gallery", LayoutGrid],
                    ] as const
                  ).map(([type, label, Icon]) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => addView(type)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#F7F7F5] hover:bg-[#EAEAE6] border border-[#E2E2DE] rounded-lg text-[12px] font-medium text-[#1F1F1D] cursor-pointer"
                    >
                      <Icon className="w-3.5 h-3.5" /> + {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-2.5">
                {views.map((view, idx) => (
                  <div
                    key={view.id}
                    className="border border-[#E8E8E5] rounded-xl p-3.5 bg-[#FAFAF9] flex flex-wrap items-center gap-2.5"
                  >
                    <input
                      value={view.name}
                      onChange={(e) => updateView(idx, { name: e.target.value })}
                      placeholder="View name"
                      className="w-[150px] text-[13.5px] font-medium bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
                    />
                    <select
                      value={view.type}
                      onChange={(e) =>
                        updateView(idx, {
                          type: e.target.value as ViewType,
                          groupBy:
                            e.target.value === "board"
                              ? view.groupBy || selectColumns[0]?.id || "status"
                              : undefined,
                        })
                      }
                      className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5"
                    >
                      <option value="table">Table View</option>
                      <option value="board">Kanban Board</option>
                      <option value="list">List View</option>
                      <option value="gallery">Gallery View</option>
                    </select>

                    {view.type === "board" && selectColumns.length > 0 && (
                      <div className="inline-flex items-center gap-1.5 text-[12px] text-[#666560]">
                        <span>Group by:</span>
                        <select
                          value={view.groupBy || selectColumns[0]?.id}
                          onChange={(e) => updateView(idx, { groupBy: e.target.value })}
                          className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2 py-1 text-[#1F1F1D]"
                        >
                          {selectColumns.map((sc) => (
                            <option key={sc.id} value={sc.id}>
                              {sc.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    {selectColumns[0]?.options && selectColumns[0].options.length > 0 && (
                      <div className="inline-flex items-center gap-1.5 text-[12px] text-[#666560]">
                        <span>Default Filter:</span>
                        <select
                          value={view.filterStatus || ""}
                          onChange={(e) =>
                            updateView(idx, { filterStatus: e.target.value || undefined })
                          }
                          className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2 py-1 text-[#1F1F1D]"
                        >
                          <option value="">All items</option>
                          {selectColumns[0].options.map((o) => (
                            <option key={o.label} value={o.label}>
                              Only "{o.label}"
                            </option>
                          ))}
                        </select>
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={views.length <= 1}
                      onClick={() => deleteView(idx)}
                      className="ml-auto p-1.5 rounded hover:bg-[#FDECEC] disabled:opacity-30 text-[#8E8D89] hover:text-[#B42318] cursor-pointer"
                      title="Delete view"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {error && (
            <div className="text-[13px] text-[#B42318] bg-[#FDECEC] border border-[#F7C6C6] rounded-lg px-3 py-2">
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 border-t border-[#EFEFEC] bg-[#FAFAF9] flex items-center justify-between shrink-0">
          <div className="text-[12px] text-[#8E8D89]">
            {columns.length} custom columns · {views.length} views configured
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-[13px] text-[#55544F] hover:text-[#1F1F1D] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 bg-[#1F1F1D] hover:bg-[#333330] disabled:opacity-60 text-white text-[13px] font-medium rounded-lg cursor-pointer"
            >
              {saving
                ? "Saving..."
                : mode === "create"
                ? "Create Table"
                : "Save Changes"}
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
