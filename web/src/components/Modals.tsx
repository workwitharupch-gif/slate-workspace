import { useEffect, useState, type FormEvent } from "react";
import { Search, X } from "lucide-react";
import { api } from "../lib/api";
import { formatRelativeTime } from "../lib/types";
import { ICON_CHOICES, IconGlyph } from "./IconGlyph";

export function NewTableModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: (dbId: string) => void;
}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [icon, setIcon] = useState("table");
  const [template, setTemplate] = useState("content");
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setLoading(true);
    try {
      const res = await api.createDatabase({
        title: title.trim(),
        description: description.trim(),
        icon,
        template,
      });
      onCreated(res.database.id);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="w-full max-w-[460px] bg-white border border-[#E8E8E5] rounded-2xl shadow-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h2 className="text-[17px] font-semibold text-[#1F1F1D]">Create New Table</h2>
          <button onClick={onClose} className="p-1 rounded hover:bg-[#F1F1EE] text-[#787774] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1">Table Name</label>
            <input
              autoFocus
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. YouTube Shorts, Sponsor Deals, Brand Assets"
              className="w-full text-[14px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1">
              Subtitle (optional)
            </label>
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="What do you track in this table?"
              className="w-full text-[13.5px] border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
            />
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">Starter Columns</label>
            <div className="grid grid-cols-3 gap-2">
              {[
                { id: "content", label: "Content & Media" },
                { id: "ideas", label: "Idea Dump" },
                { id: "tasks", label: "Agent Tasks" },
              ].map((t) => (
                <button
                  type="button"
                  key={t.id}
                  onClick={() => setTemplate(t.id)}
                  className={`py-2 px-2.5 text-[12.5px] font-medium rounded-lg border transition cursor-pointer ${
                    template === t.id
                      ? "bg-[#1F1F1D] text-white border-[#1F1F1D]"
                      : "bg-[#FAFAF9] text-[#55544F] border-[#E4E4E0] hover:border-[#C2C2BC]"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block text-[12px] font-medium text-[#55544F] mb-1.5">Icon</label>
            <div className="flex flex-wrap gap-1.5">
              {ICON_CHOICES.map((ic) => (
                <button
                  type="button"
                  key={ic.id}
                  onClick={() => setIcon(ic.id)}
                  className={`p-2 rounded-lg border cursor-pointer ${
                    icon === ic.id
                      ? "bg-[#EAEAE6] border-[#1F1F1D] text-[#1F1F1D]"
                      : "bg-white border-[#E8E8E5] text-[#787774] hover:bg-[#F7F7F5]"
                  }`}
                >
                  <IconGlyph name={ic.id} className="w-4 h-4" />
                </button>
              ))}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 text-[13px] text-[#55544F] hover:text-[#1F1F1D] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg cursor-pointer"
            >
              {loading ? "Creating..." : "Create Table"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function SearchModal({
  onClose,
  onSelectResult,
}: {
  onClose: () => void;
  onSelectResult: (rowId: string, databaseId: string) => void;
}) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<
    Array<{
      id: string;
      database_id: string;
      title: string;
      icon: string;
      database_title: string;
      updated_at: string;
    }>
  >([]);

  useEffect(() => {
    const t = window.setTimeout(async () => {
      const trimmed = q.trim();
      if (trimmed.length < 2) {
        setResults([]);
        return;
      }
      const res = await api.search(trimmed);
      setResults(res.results);
    }, 350);
    return () => window.clearTimeout(t);
  }, [q]);

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/25 backdrop-blur-[1px] flex items-start justify-center pt-[12vh] p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-[540px] bg-white border border-[#E8E8E5] rounded-2xl shadow-xl overflow-hidden"
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-[#EFEFEC]">
          <Search className="w-4 h-4 text-[#8E8D89]" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search scripts, videos, ideas, and pages..."
            className="flex-1 text-[14.5px] focus:outline-none text-[#1F1F1D] placeholder:text-[#9B9A97]"
          />
          <button onClick={onClose} className="text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="max-h-[340px] overflow-y-auto divide-y divide-[#F3F3F0]">
          {results.map((r) => (
            <button
              key={r.id}
              onClick={() => {
                onSelectResult(r.id, r.database_id);
                onClose();
              }}
              className="w-full flex items-center justify-between px-4 py-2.5 hover:bg-[#FAFAF8] text-left cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <IconGlyph name={r.icon} className="w-4 h-4 text-[#787774] shrink-0" />
                <div className="min-w-0">
                  <div className="text-[13.5px] font-medium text-[#1F1F1D] truncate">{r.title}</div>
                  <div className="text-[11.5px] text-[#8E8D89]">{r.database_title}</div>
                </div>
              </div>
              <span className="text-[11.5px] text-[#9B9A97] shrink-0">
                {formatRelativeTime(r.updated_at)}
              </span>
            </button>
          ))}
          {q.trim() && results.length === 0 && (
            <div className="py-8 text-center text-[13px] text-[#9B9A97]">No matching pages found.</div>
          )}
          {!q.trim() && (
            <div className="py-8 text-center text-[13px] text-[#9B9A97]">
              Type to search across all tables, scripts, and pages.
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
