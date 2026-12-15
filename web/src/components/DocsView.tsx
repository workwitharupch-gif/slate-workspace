import { useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Clock,
  FileText,
  Film,
  Plus,
  RotateCcw,
  Sparkles,
  StickyNote,
} from "lucide-react";
import { api } from "../lib/api";
import {
  formatRelativeTime,
  stripHtml,
  type Database,
  type RowItem,
} from "../lib/types";
import { DOC_TEMPLATES } from "./RichDocEditor";
import { IconGlyph } from "./IconGlyph";

export function DocsView({
  onOpenDoc,
  onDocsMeta,
}: {
  onOpenDoc: (rowId: string, docsDb: Database | null) => void;
  onDocsMeta?: (docsDb: Database | null) => void;
}) {
  const [docsDb, setDocsDb] = useState<Database | null>(null);
  const [docs, setDocs] = useState<RowItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterType, setFilterType] = useState<string>("All");
  const [creating, setCreating] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const res = await api.listDocs();
      setDocsDb(res.database);
      setDocs(res.docs);
      onDocsMeta?.(res.database);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function createFromPreset(preset: "blank" | "script" | "blog" | "brief") {
    setCreating(true);
    try {
      const meta: Record<
        string,
        { title: string; icon: string; docType: string; html: string }
      > = {
        blank: {
          title: "Untitled Document",
          icon: "file-text",
          docType: "Notes",
          html: "",
        },
        script: {
          title: "New Video Script",
          icon: "film",
          docType: "Video Script",
          html: DOC_TEMPLATES.script.html,
        },
        blog: {
          title: "New Blog Post",
          icon: "file-text",
          docType: "Blog Post",
          html: DOC_TEMPLATES.blog.html,
        },
        brief: {
          title: "New Creative Brief",
          icon: "sparkles",
          docType: "Creative Brief",
          html: DOC_TEMPLATES.brief.html,
        },
      };
      const p = meta[preset];
      const res = await api.createDoc({
        title: p.title,
        icon: p.icon,
        doc_html: p.html,
        properties: { status: "Draft", doc_type: p.docType },
      });
      await load();
      onOpenDoc(res.doc.id, docsDb);
    } finally {
      setCreating(false);
    }
  }

  const filtered =
    filterType === "All"
      ? docs
      : docs.filter((d) => String(d.properties?.doc_type || "Notes") === filterType);

  return (
    <div className="max-w-[980px] mx-auto px-8 py-8 space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <BookOpen className="w-6 h-6 text-[#55544F]" />
            <h1 className="text-[26px] font-bold tracking-tight text-[#1F1F1D]">
              Docs, Scripts &amp; Notes
            </h1>
          </div>
          <p className="text-[14px] text-[#787774] mt-1">
            Write structured Google Docs–style scripts, blog posts, and notes with nested sub-pages
            and 1-click approval submission.
          </p>
        </div>

        <button
          disabled={creating}
          onClick={() => createFromPreset("blank")}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg cursor-pointer shrink-0"
        >
          <Plus className="w-4 h-4" /> New Blank Doc
        </button>
      </div>

      {/* Quick Starter Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <button
          disabled={creating}
          onClick={() => createFromPreset("script")}
          className="text-left p-4 bg-[#FAFAF9] hover:bg-[#F3F3F0] border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl transition cursor-pointer"
        >
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#1F1F1D]">
            <Film className="w-4 h-4 text-[#6B3FA0]" /> New Video Script
          </div>
          <p className="text-[12px] text-[#787774] mt-1">
            Hook, context, talking points, CTA, and production checklist.
          </p>
        </button>

        <button
          disabled={creating}
          onClick={() => createFromPreset("blog")}
          className="text-left p-4 bg-[#FAFAF9] hover:bg-[#F3F3F0] border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl transition cursor-pointer"
        >
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#1F1F1D]">
            <FileText className="w-4 h-4 text-[#1D5FA7]" /> New Blog Post
          </div>
          <p className="text-[12px] text-[#787774] mt-1">
            Structured H1/H2/H3 long-form article with TL;DR and outline.
          </p>
        </button>

        <button
          disabled={creating}
          onClick={() => createFromPreset("brief")}
          className="text-left p-4 bg-[#FAFAF9] hover:bg-[#F3F3F0] border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl transition cursor-pointer"
        >
          <div className="flex items-center gap-2 text-[14px] font-semibold text-[#1F1F1D]">
            <Sparkles className="w-4 h-4 text-[#9A6300]" /> New Brief / Notes
          </div>
          <p className="text-[12px] text-[#787774] mt-1">
            Objective, deliverables table, media links, and team notes.
          </p>
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 border-b border-[#E8E8E5]">
        {["All", "Video Script", "Blog Post", "Creative Brief", "Notes"].map((t) => (
          <button
            key={t}
            onClick={() => setFilterType(t)}
            className={`px-3 py-2 text-[13px] font-medium border-b-2 -mb-px transition cursor-pointer ${
              filterType === t
                ? "border-[#1F1F1D] text-[#1F1F1D]"
                : "border-transparent text-[#787774] hover:text-[#1F1F1D]"
            }`}
          >
            {t}
          </button>
        ))}
      </div>

      {/* Document List */}
      {loading ? (
        <div className="py-10 text-center text-[13.5px] text-[#9B9A97]">Loading documents...</div>
      ) : filtered.length === 0 ? (
        <div className="border border-dashed border-[#E2E2DE] rounded-xl p-12 text-center bg-[#FAFAF9]">
          <StickyNote className="w-7 h-7 text-[#B0AFA9] mx-auto mb-2" />
          <div className="text-[14.5px] font-medium text-[#1F1F1D]">No documents yet</div>
          <p className="text-[13px] text-[#787774] mt-1">
            Pick a starter template above or create a blank doc to write scripts, blogs, or notes.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
          {filtered.map((doc) => {
            const plain = stripHtml(doc.doc_html || "");
            const words = plain ? plain.split(/\s+/).length : 0;
            const docType = String(doc.properties?.doc_type || "Notes");

            return (
              <div
                key={doc.id}
                onClick={() => onOpenDoc(doc.id, docsDb)}
                className="bg-white border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl p-4 cursor-pointer transition flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium bg-[#F3F3F0] text-[#55544F] border border-[#E4E4E0] rounded-full px-2 py-0.5">
                      {docType}
                    </span>
                    {doc.approval_status === "needs_approval" && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-[#FEF6E0] text-[#9A6300] border border-[#F6E2AC] rounded-full px-2 py-0.5">
                        <Clock className="w-3 h-3" /> Needs Approval
                      </span>
                    )}
                    {doc.approval_status === "approved" && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-[#E6F6EC] text-[#1D7442] border border-[#BCE6CB] rounded-full px-2 py-0.5">
                        <Check className="w-3 h-3" /> Approved
                      </span>
                    )}
                    {doc.approval_status === "changes_requested" && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-medium bg-[#FDECEC] text-[#B42318] border border-[#F7C6C6] rounded-full px-2 py-0.5">
                        <RotateCcw className="w-3 h-3" /> Changes Requested
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <IconGlyph name={doc.icon} className="w-4 h-4 text-[#787774] shrink-0" />
                    <h3 className="text-[15px] font-semibold text-[#1F1F1D] truncate">
                      {doc.title}
                    </h3>
                  </div>

                  <p className="text-[13px] text-[#787774] line-clamp-2 leading-relaxed">
                    {plain || "Empty document — click to start writing..."}
                  </p>
                </div>

                <div className="flex items-center justify-between text-[11.5px] text-[#9B9A97] pt-2 border-t border-[#F3F3F0]">
                  <span>
                    {words} words · {doc.created_by}
                  </span>
                  <span>Updated {formatRelativeTime(doc.updated_at)}</span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
