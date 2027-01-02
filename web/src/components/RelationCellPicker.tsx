import { useEffect, useRef, useState } from "react";
import { Link2, Plus, Search, X } from "lucide-react";
import { api } from "../lib/api";
import type { ColumnDef, Database, RowItem } from "../lib/types";
import { IconGlyph } from "./IconGlyph";

interface LookupRow {
  id: string;
  database_id: string;
  database_title: string;
  title: string;
  icon: string;
}

export function RelationCellPicker({
  row,
  column,
  allDatabases,
  onOpenRow,
  onUpdateProperty,
}: {
  row: RowItem;
  column: ColumnDef;
  allDatabases: Database[];
  onOpenRow: (rowId: string, databaseId?: string) => void;
  onUpdateProperty: (colId: string, nextIds: string[]) => Promise<void> | void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [targetDbId, setTargetDbId] = useState(column.relation_database_id || "");
  const [results, setResults] = useState<LookupRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [localMeta, setLocalMeta] = useState<
    Record<string, { title: string; icon: string; database_id: string; database_title?: string }>
  >({});
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const rawVal = row.properties?.[column.id];
  const linkedIds: string[] = Array.isArray(rawVal)
    ? (rawVal as string[]).filter((x) => typeof x === "string" && x.trim())
    : typeof rawVal === "string" && rawVal.trim()
    ? [rawVal.trim()]
    : [];

  useEffect(() => {
    setTargetDbId(column.relation_database_id || "");
  }, [column.relation_database_id]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      api
        .lookupRows({ database_id: targetDbId || undefined, q: query.trim() || undefined, limit: 30 })
        .then((res) => {
          if (!active) return;
          setResults((res.rows || []).filter((r) => r.id !== row.id));
        })
        .catch(() => {
          if (active) setResults([]);
        })
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 300);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [open, targetDbId, query, row.id]);

  async function toggleLink(target: LookupRow) {
    const exists = linkedIds.includes(target.id);
    const next = exists ? linkedIds.filter((id) => id !== target.id) : [...linkedIds, target.id];
    if (!exists) {
      setLocalMeta((prev) => ({
        ...prev,
        [target.id]: {
          title: target.title,
          icon: target.icon,
          database_id: target.database_id,
          database_title: target.database_title,
        },
      }));
    }
    await onUpdateProperty(column.id, next);
  }

  async function unlinkId(id: string) {
    await onUpdateProperty(
      column.id,
      linkedIds.filter((x) => x !== id)
    );
  }

  return (
    <div ref={wrapRef} className="relative">
      <div className="flex flex-wrap items-center gap-1 min-h-[24px]">
        {linkedIds.map((id) => {
          const meta = row.linked_docs?.[id] || localMeta[id];
          return (
            <span
              key={id}
              className="group/rel inline-flex items-center gap-1 text-[11.5px] font-medium text-[#1F3A5F] bg-[#EEF4FB] hover:bg-[#E1ECF9] border border-[#CFE0F5] rounded-md px-1.5 py-0.5 max-w-[195px]"
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenRow(id, meta?.database_id);
                }}
                title={
                  meta?.database_title
                    ? `${meta.title} (${meta.database_title})`
                    : meta?.title || id
                }
                className="inline-flex items-center gap-1 min-w-0 cursor-pointer"
              >
                <IconGlyph name={meta?.icon || "link"} className="w-3 h-3 text-[#3B6EA5] shrink-0" />
                <span className="truncate">{meta?.title || id}</span>
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  unlinkId(id);
                }}
                title="Remove relation"
                className="opacity-0 group-hover/rel:opacity-100 text-[#7A94B2] hover:text-[#B42318] cursor-pointer shrink-0"
              >
                <X className="w-2.5 h-2.5" />
              </button>
            </span>
          );
        })}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setOpen((v) => !v);
          }}
          className="inline-flex items-center gap-1 text-[11.5px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#EFEFEC] border border-dashed border-[#DCDCD8] rounded-md px-1.5 py-0.5 cursor-pointer transition whitespace-nowrap shrink-0"
        >
          <Plus className="w-3 h-3 shrink-0" />
          <span>{linkedIds.length > 0 ? "Link" : "Link row"}</span>
        </button>
      </div>

      {open && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute left-0 top-full mt-1.5 z-40 w-[300px] bg-white border border-[#E2E2DE] rounded-xl shadow-xl p-2.5 space-y-2"
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-[#9B9A97] flex items-center gap-1">
              <Link2 className="w-3 h-3" /> Link row from table
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>

          <select
            value={targetDbId}
            onChange={(e) => setTargetDbId(e.target.value)}
            className="w-full text-[12px] bg-[#FAFAF9] border border-[#E2E2DE] rounded-md px-2 py-1 text-[#1F1F1D] focus:outline-none focus:border-[#1F1F1D]"
          >
            <option value="">All tables</option>
            {allDatabases.map((db) => (
              <option key={db.id} value={db.id}>
                {db.folder ? `${db.folder} / ` : ""}
                {db.title}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="w-3 h-3 text-[#9B9A97] absolute left-2 top-1/2 -translate-y-1/2" />
            <input
              autoFocus
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search rows to link..."
              className="w-full text-[12px] bg-[#FAFAF9] border border-[#E2E2DE] rounded-md pl-6 pr-2 py-1 focus:outline-none focus:bg-white focus:border-[#1F1F1D]"
            />
          </div>

          <div className="max-h-[190px] overflow-y-auto space-y-0.5">
            {loading ? (
              <div className="text-[11.5px] text-[#9B9A97] py-3 text-center">Searching...</div>
            ) : results.length === 0 ? (
              <div className="text-[11.5px] text-[#9B9A97] py-3 text-center">
                No matching rows found
              </div>
            ) : (
              results.map((r) => {
                const isLinked = linkedIds.includes(r.id);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggleLink(r)}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-left cursor-pointer transition ${
                      isLinked ? "bg-[#EEF4FB] text-[#1F3A5F]" : "hover:bg-[#F7F7F5] text-[#1F1F1D]"
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[12px] font-medium truncate flex items-center gap-1.5">
                        <IconGlyph name={r.icon} className="w-3 h-3 text-[#787774] shrink-0" />
                        <span className="truncate">{r.title}</span>
                      </div>
                      <div className="text-[10.5px] text-[#9B9A97] truncate pl-4.5">
                        {r.database_title}
                      </div>
                    </div>
                    {isLinked && <span className="text-[11px] font-bold shrink-0">✓</span>}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
