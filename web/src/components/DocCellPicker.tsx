import { useEffect, useState } from "react";
import { FilePlus2, FileText, Film, Link2, Plus, Sparkles, X } from "lucide-react";
import { api } from "../lib/api";
import type { ColumnDef, PropertyValue, RowItem } from "../lib/types";
import { DOC_TEMPLATES } from "./RichDocEditor";
import { IconGlyph } from "./IconGlyph";

export function DocCellPicker({
  row,
  column,
  onOpenDoc,
  onUpdateProperty,
  alignRight = false,
}: {
  row: RowItem;
  column: ColumnDef;
  onOpenDoc: (docId: string) => void;
  onUpdateProperty: (colId: string, value: PropertyValue) => Promise<void> | void;
  alignRight?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [existingDocs, setExistingDocs] = useState<RowItem[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(false);
  const [query, setQuery] = useState("");

  const rawVal = row.properties?.[column.id];
  const docIds = Array.isArray(rawVal)
    ? (rawVal as string[]).filter((x) => typeof x === "string")
    : [];

  useEffect(() => {
    if (!open) return;
    setLoadingDocs(true);
    api
      .listDocs()
      .then((res) => setExistingDocs(res.docs))
      .catch(() => setExistingDocs([]))
      .finally(() => setLoadingDocs(false));
  }, [open]);

  async function handleCreateInColumn(preset: "script" | "blog" | "brief" | "blank") {
    setCreating(true);
    try {
      const presets: Record<string, { suffix: string; icon: string; html: string }> = {
        script: { suffix: column.name || "Script", icon: "film", html: DOC_TEMPLATES.script.html },
        blog: { suffix: column.name || "Blog", icon: "file-text", html: DOC_TEMPLATES.blog.html },
        brief: { suffix: column.name || "Brief", icon: "sparkles", html: DOC_TEMPLATES.brief.html },
        blank: { suffix: column.name || "Notes", icon: "file-text", html: "" },
      };
      const p = presets[preset];
      const baseTitle = row.title && row.title !== "Untitled" ? `${row.title} — ${p.suffix}` : p.suffix;

      const res = await api.createRow(row.database_id, {
        title: baseTitle,
        icon: p.icon,
        parent_row_id: row.id,
        doc_html: p.html,
      });

      const nextIds = Array.from(new Set([...docIds, res.row.id]));
      await onUpdateProperty(column.id, nextIds);
      setOpen(false);
      onOpenDoc(res.row.id);
    } finally {
      setCreating(false);
    }
  }

  async function handleLinkExisting(docId: string) {
    const nextIds = Array.from(new Set([...docIds, docId]));
    await onUpdateProperty(column.id, nextIds);
    setOpen(false);
  }

  async function handleUnlink(docId: string) {
    const nextIds = docIds.filter((id) => id !== docId);
    await onUpdateProperty(column.id, nextIds);
  }

  const filteredExisting = existingDocs.filter(
    (d) =>
      !docIds.includes(d.id) &&
      (!query.trim() || d.title.toLowerCase().includes(query.toLowerCase()))
  );

  return (
    <div className="relative flex flex-wrap items-center gap-1 min-h-[24px]">
      {docIds.map((docId) => {
        const meta = row.linked_docs?.[docId];
        const label = meta?.title || "Document";
        const statusDot =
          meta?.approval_status === "approved"
            ? "bg-[#22A055]"
            : meta?.approval_status === "needs_approval"
            ? "bg-[#D97706]"
            : meta?.approval_status === "changes_requested"
            ? "bg-[#DC2626]"
            : "";

        return (
          <span
            key={docId}
            className="group/chip inline-flex items-center gap-1 text-[11.5px] font-medium text-[#2C2C29] bg-[#F7F7F5] hover:bg-[#ECECE8] border border-[#E4E4E0] rounded-md px-1.5 py-0.5 max-w-[165px]"
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenDoc(docId);
              }}
              className="inline-flex items-center gap-1 min-w-0 cursor-pointer"
              title={`Open "${label}"`}
            >
              <IconGlyph name={meta?.icon || "file-text"} className="w-3 h-3 text-[#666560] shrink-0" />
              <span className="truncate">{label}</span>
              {statusDot && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot}`} />}
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleUnlink(docId);
              }}
              title="Unlink doc from column"
              className="opacity-0 group-hover/chip:opacity-100 text-[#9B9A97] hover:text-[#B42318] cursor-pointer shrink-0"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        );
      })}

      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
          setQuery("");
        }}
        title={`Create or attach a doc in "${column.name}"`}
        className={`inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border transition cursor-pointer whitespace-nowrap ${
          docIds.length === 0
            ? "text-[#787774] border-dashed border-[#DCDCD8] hover:border-[#1F1F1D] hover:text-[#1F1F1D]"
            : "opacity-0 group-hover:opacity-100 text-[#666560] bg-white border-[#E2E2DE] hover:border-[#1F1F1D]"
        }`}
      >
        <Plus className="w-3 h-3 shrink-0" />
        {docIds.length === 0 ? "Add doc" : ""}
      </button>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className={`absolute ${
            alignRight ? "right-0" : "left-0"
          } top-full mt-1.5 z-40 w-[278px] bg-white border border-[#E2E2DE] rounded-xl shadow-xl p-3 space-y-2.5`}
        >
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[#1F1F1D] flex items-center gap-1.5">
              <FilePlus2 className="w-3.5 h-3.5 text-[#787774]" />
              {column.name} — Add Doc
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="space-y-1">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#9B9A97]">
              Create New Doc Here
            </div>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateInColumn("script")}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-left text-[12.5px] font-medium text-[#1F1F1D] cursor-pointer"
            >
              <Film className="w-3.5 h-3.5 text-[#6B3FA0]" /> Video Script (H1/H2 Template)
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateInColumn("blog")}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-left text-[12.5px] font-medium text-[#1F1F1D] cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#1D5FA7]" /> Blog Post / Article
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateInColumn("brief")}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-left text-[12.5px] font-medium text-[#1F1F1D] cursor-pointer"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#9A6300]" /> Creative Brief
            </button>
            <button
              type="button"
              disabled={creating}
              onClick={() => handleCreateInColumn("blank")}
              className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-left text-[12.5px] font-medium text-[#1F1F1D] cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#787774]" /> Blank Doc / Notes
            </button>
          </div>

          <div className="border-t border-[#EFEFEC] pt-2 space-y-1.5">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#9B9A97] flex items-center gap-1">
              <Link2 className="w-3 h-3" /> Or Attach Existing Doc
            </div>
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Docs & Notes..."
              className="w-full text-[12px] border border-[#E2E2DE] rounded-md px-2.5 py-1 focus:outline-none focus:border-[#1F1F1D]"
            />
            <div className="max-h-[120px] overflow-y-auto space-y-0.5">
              {loadingDocs ? (
                <div className="text-[11.5px] text-[#9B9A97] py-1.5 text-center">Loading...</div>
              ) : filteredExisting.length === 0 ? (
                <div className="text-[11.5px] text-[#9B9A97] py-1.5 text-center">
                  No unlinked docs in Docs &amp; Notes
                </div>
              ) : (
                filteredExisting.slice(0, 8).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    onClick={() => handleLinkExisting(d.id)}
                    className="w-full flex items-center gap-1.5 px-2 py-1 rounded hover:bg-[#F7F7F5] text-left text-[12px] text-[#3B3A37] cursor-pointer"
                  >
                    <IconGlyph name={d.icon} className="w-3.5 h-3.5 text-[#787774] shrink-0" />
                    <span className="truncate">{d.title}</span>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
