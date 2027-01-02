import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  Bot,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  File as FileIcon,
  FilePlus2,
  Link2,
  Maximize2,
  MessageSquare,
  Minimize2,
  Music,
  Send,
  Trash2,
  Upload,
  User as UserIcon,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  formatBytes,
  formatRelativeTime,
  getPillStyle,
  type Attachment,
  type Database,
  type PropertyValue,
  type RowItem,
} from "../lib/types";
import { ICON_CHOICES, IconGlyph } from "./IconGlyph";
import { DOC_TEMPLATES, RichDocEditor } from "./RichDocEditor";
import { DocCellPicker } from "./DocCellPicker";
import { RelationCellPicker } from "./RelationCellPicker";

function extractYoutubeEmbed(url: string): string | null {
  const m = url.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/shorts\/)([a-zA-Z0-9_-]{11})/
  );
  return m ? `https://www.youtube.com/embed/${m[1]}` : null;
}

export function RowPageView({
  rowId,
  database,
  allDatabases = [],
  fullScreen,
  onToggleFullScreen,
  onClose,
  onOpenRow,
  onRowChanged,
  onRowDeleted,
}: {
  rowId: string;
  database?: Database;
  allDatabases?: Database[];
  fullScreen: boolean;
  onToggleFullScreen: () => void;
  onClose: () => void;
  onOpenRow: (id: string, preferFullScreen?: boolean, databaseId?: string) => void;
  onRowChanged: (updatedRow?: RowItem) => void;
  onRowDeleted: () => void;
}) {
  const [row, setRow] = useState<RowItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [title, setTitle] = useState("");
  const [docHtml, setDocHtml] = useState("");
  const [pickingIcon, setPickingIcon] = useState(false);
  const [showProps, setShowProps] = useState(true);
  const [addingSubpageMenu, setAddingSubpageMenu] = useState(false);
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState("");
  const [addingLink, setAddingLink] = useState(false);
  const [linkUrl, setLinkUrl] = useState("");
  const [linkName, setLinkName] = useState("");
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const [feedbackText, setFeedbackText] = useState("");
  const [commentText, setCommentText] = useState("");
  const [lightboxImg, setLightboxImg] = useState<Attachment | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const saveTimerRef = useRef<number | null>(null);
  const latestTitleRef = useRef("");
  const latestHtmlRef = useRef("");

  async function loadRow() {
    setLoading(true);
    try {
      const res = await api.getRow(rowId);
      setRow(res.row);
      setTitle(res.row.title);
      latestTitleRef.current = res.row.title;
      const html = res.row.doc_html || "";
      setDocHtml(html);
      latestHtmlRef.current = html;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadRow();
    return () => {
      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    };
  }, [rowId]);

  function scheduleSave(nextTitle: string, nextHtml: string) {
    latestTitleRef.current = nextTitle;
    latestHtmlRef.current = nextHtml;
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    setSaving(true);
    saveTimerRef.current = window.setTimeout(async () => {
      try {
        const res = await api.updateRow(rowId, {
          title: latestTitleRef.current,
          doc_html: latestHtmlRef.current,
        });
        setRow(res.row);
        onRowChanged(res.row);
      } finally {
        setSaving(false);
      }
    }, 900);
  }

  async function updateIcon(icon: string) {
    setPickingIcon(false);
    const res = await api.updateRow(rowId, { icon });
    setRow(res.row);
    onRowChanged(res.row);
  }

  async function updateProperty(colId: string, value: PropertyValue) {
    if (!row) return;
    setSaving(true);
    try {
      const res = await api.updateRow(rowId, { properties: { [colId]: value } });
      setRow(res.row);
      onRowChanged(res.row);
    } finally {
      setSaving(false);
    }
  }

  async function handleFiles(fileList: FileList | null) {
    if (!fileList || !fileList.length) return;
    setUploadError("");
    for (const file of Array.from(fileList)) {
      try {
        setUploadPct(5);
        await api.uploadMediaChunked(rowId, file, (pct) => setUploadPct(pct));
        await loadRow();
        onRowChanged();
      } catch (err) {
        setUploadError(err instanceof Error ? err.message : "Upload failed");
      } finally {
        setUploadPct(null);
      }
    }
  }

  async function handleAttachLink() {
    if (!linkUrl.trim()) return;
    await api.attachLink(rowId, linkUrl.trim(), linkName.trim() || undefined);
    setLinkUrl("");
    setLinkName("");
    setAddingLink(false);
    await loadRow();
    onRowChanged();
  }

  async function handleDeleteAttachment(attId: string) {
    await api.deleteAttachment(attId);
    await loadRow();
    onRowChanged();
  }

  async function handleReview(decision: "approved" | "changes_requested" | "needs_approval") {
    // Flush any pending doc edits first so reviewers always see latest text
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
      await api.updateRow(rowId, {
        title: latestTitleRef.current,
        doc_html: latestHtmlRef.current,
      });
    }
    const res = await api.reviewRow(rowId, decision, feedbackText.trim());
    setRow(res.row);
    setFeedbackText("");
    setFeedbackOpen(false);
    onRowChanged();
  }

  async function handleAddComment() {
    if (!commentText.trim()) return;
    await api.addComment(rowId, commentText.trim());
    setCommentText("");
    await loadRow();
    onRowChanged();
  }

  async function handleCreateSubpage(preset: "blank" | "script" | "blog" | "brief") {
    if (!row) return;
    setAddingSubpageMenu(false);
    const presets: Record<string, { title: string; icon: string; html: string }> = {
      blank: { title: "Untitled Sub-Page", icon: "file-text", html: "" },
      script: { title: "Video Script Draft", icon: "film", html: DOC_TEMPLATES.script.html },
      blog: { title: "Blog Post Draft", icon: "file-text", html: DOC_TEMPLATES.blog.html },
      brief: { title: "Notes & Creative Brief", icon: "sparkles", html: DOC_TEMPLATES.brief.html },
    };
    const p = presets[preset];
    const res = await api.createRow(row.database_id, {
      title: p.title,
      icon: p.icon,
      parent_row_id: row.id,
      doc_html: p.html,
    });
    await loadRow();
    // Open sub-page in spacious full-page Google-Docs mode
    onOpenRow(res.row.id, true);
  }

  async function handleDeletePage() {
    if (!confirm("Delete this page and all its attached media?")) return;
    await api.deleteRow(rowId);
    onRowDeleted();
  }

  const containerClass = fullScreen
    ? "fixed inset-0 z-40 bg-white flex flex-col"
    : "fixed inset-y-0 right-0 z-40 w-full max-w-[840px] bg-white border-l border-[#E8E8E5] shadow-[-8px_0_32px_rgba(0,0,0,0.08)] flex flex-col";

  const editableColumns = (database?.columns || []).filter((c) => c.type !== "media");

  return (
    <>
      {!fullScreen && (
        <div onClick={onClose} className="fixed inset-0 z-30 bg-black/15 backdrop-blur-[1px]" />
      )}

      <div className={containerClass}>
        {/* Top Bar */}
        <div className="h-12 px-4 border-b border-[#EFEFEC] flex items-center justify-between gap-3 shrink-0 bg-white">
          <div className="flex items-center gap-2 min-w-0 text-[13px] text-[#787774]">
            <button
              onClick={onClose}
              className="p-1 rounded hover:bg-[#F1F1EE] text-[#666560] cursor-pointer"
              title="Close"
            >
              {fullScreen ? <ArrowLeft className="w-4 h-4" /> : <X className="w-4 h-4" />}
            </button>
            <button
              onClick={onToggleFullScreen}
              className="p-1 rounded hover:bg-[#F1F1EE] text-[#666560] cursor-pointer"
              title={fullScreen ? "Side peek" : "Open full-page document"}
            >
              {fullScreen ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </button>
            <span className="truncate">{row?.database_title || database?.title || "Workspace"}</span>
            <ChevronRight className="w-3.5 h-3.5 shrink-0 text-[#C2C2BC]" />
            <span className="text-[#1F1F1D] font-medium truncate">{title || "Untitled"}</span>
            {saving && <span className="text-[11px] text-[#9B9A97] ml-1 shrink-0">Saving...</span>}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(row?.approval_status === "none" || row?.approval_status === "changes_requested") && (
              <button
                onClick={() => handleReview("needs_approval")}
                className="inline-flex items-center gap-1 px-2.5 py-1 text-[12.5px] font-medium text-[#9A6300] bg-[#FEF6E0] hover:bg-[#FDEBC0] border border-[#F6E2AC] rounded-md transition cursor-pointer"
              >
                <Clock className="w-3.5 h-3.5" />
                Submit for Approval
              </button>
            )}
            {row?.approval_status !== "approved" && (
              <button
                onClick={() => setFeedbackOpen((v) => !v)}
                className="px-2.5 py-1 text-[12.5px] font-medium text-[#55544F] bg-white hover:bg-[#F7F7F5] border border-[#E0E0DC] rounded-md transition cursor-pointer"
              >
                Request Changes
              </button>
            )}
            <button
              onClick={() => handleReview("approved")}
              className="inline-flex items-center gap-1.5 px-3 py-1 text-[12.5px] font-medium text-white bg-[#1B6B46] hover:bg-[#155638] rounded-md transition cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              {row?.approval_status === "approved" ? "Approved" : "Approve"}
            </button>
            <button
              onClick={handleDeletePage}
              title="Delete page"
              className="p-1.5 rounded-md text-[#8E8D89] hover:text-[#B42318] hover:bg-[#FDECEC] transition cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Request Changes Drawer */}
        {feedbackOpen && (
          <div className="px-6 py-3 bg-[#FFFBF2] border-b border-[#F6E2AC] flex items-center gap-2.5">
            <input
              autoFocus
              value={feedbackText}
              onChange={(e) => setFeedbackText(e.target.value)}
              placeholder="Write feedback for the team or Orca Agent..."
              className="flex-1 text-[13px] bg-white border border-[#E6D195] rounded-md px-3 py-1.5 focus:outline-none focus:border-[#9A6300]"
            />
            <button
              onClick={() => handleReview("changes_requested")}
              className="px-3 py-1.5 bg-[#9A6300] text-white text-[12.5px] font-medium rounded-md hover:bg-[#7D5000] cursor-pointer"
            >
              Send Feedback
            </button>
            <button
              onClick={() => setFeedbackOpen(false)}
              className="text-[12.5px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
            >
              Cancel
            </button>
          </div>
        )}

        {/* Scrollable Document Body */}
        <div className="flex-1 overflow-y-auto">
          {loading || !row ? (
            <div className="p-12 text-center text-[14px] text-[#9B9A97]">Loading document...</div>
          ) : (
            <div className={`${fullScreen ? "max-w-[840px]" : "max-w-[760px]"} mx-auto px-8 py-8 space-y-6`}>
              {row.parent_row_id && (
                <button
                  onClick={() => onOpenRow(row.parent_row_id!, fullScreen)}
                  className="inline-flex items-center gap-1.5 text-[12.5px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5" /> Back to parent page
                </button>
              )}

              {/* Page Title + Clickable Icon */}
              <div className="flex items-start gap-3 relative">
                <button
                  type="button"
                  onClick={() => setPickingIcon((v) => !v)}
                  title="Change page icon"
                  className="mt-1 p-1.5 rounded-lg hover:bg-[#F3F3F0] text-[#787774] hover:text-[#1F1F1D] cursor-pointer transition"
                >
                  <IconGlyph name={row.icon} className="w-6 h-6" />
                </button>
                {pickingIcon && (
                  <div className="absolute left-0 top-12 z-30 bg-white border border-[#E2E2DE] rounded-xl shadow-lg p-2 flex flex-wrap gap-1 w-[220px]">
                    {ICON_CHOICES.map((ic) => (
                      <button
                        key={ic.id}
                        type="button"
                        onClick={() => updateIcon(ic.id)}
                        className={`p-2 rounded-lg hover:bg-[#F3F3F0] cursor-pointer ${
                          row.icon === ic.id ? "bg-[#EAEAE6] text-[#1F1F1D]" : "text-[#666560]"
                        }`}
                        title={ic.label}
                      >
                        <IconGlyph name={ic.id} className="w-4 h-4" />
                      </button>
                    ))}
                  </div>
                )}
                <input
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    scheduleSave(e.target.value, docHtml);
                  }}
                  placeholder="Untitled Document"
                  className="w-full text-[30px] font-bold tracking-tight text-[#1F1F1D] focus:outline-none bg-transparent"
                />
              </div>

              {/* Collapsible Notion-Style Property Grid */}
              <div className="border-b border-[#EFEFEC] pb-4">
                <button
                  type="button"
                  onClick={() => setShowProps((v) => !v)}
                  className="inline-flex items-center gap-1 text-[12px] font-medium text-[#8E8D89] hover:text-[#1F1F1D] mb-2 cursor-pointer"
                >
                  {showProps ? (
                    <ChevronDown className="w-3.5 h-3.5" />
                  ) : (
                    <ChevronRight className="w-3.5 h-3.5" />
                  )}
                  <span>Properties</span>
                </button>

                {showProps && (
                  <div className="space-y-2 text-[13.5px]">
                    {editableColumns.map((col) => {
                      const val = row.properties?.[col.id];
                      return (
                        <div
                          key={col.id}
                          className="grid grid-cols-[150px_1fr] items-center gap-3 min-h-[30px]"
                        >
                          <div className="text-[#787774] text-[13px] truncate">{col.name}</div>
                          <div>
                            {col.type === "doc" ? (
                              <DocCellPicker
                                row={row}
                                column={col}
                                onOpenDoc={(docId) => onOpenRow(docId, true)}
                                onUpdateProperty={(colId, value) => updateProperty(colId, value)}
                              />
                            ) : col.type === "relation" ? (
                              <RelationCellPicker
                                row={row}
                                column={col}
                                allDatabases={allDatabases}
                                onOpenRow={(targetRowId, targetDbId) =>
                                  onOpenRow(targetRowId, fullScreen, targetDbId)
                                }
                                onUpdateProperty={(colId, value) => updateProperty(colId, value)}
                              />
                            ) : col.type === "select" ? (
                              <select
                                value={typeof val === "string" ? val : ""}
                                onChange={(e) => updateProperty(col.id, e.target.value)}
                                className={`text-[12.5px] font-medium px-2.5 py-0.5 rounded-full border cursor-pointer focus:outline-none whitespace-nowrap ${getPillStyle(
                                  col.options?.find((o) => o.label === val)?.color
                                )}`}
                              >
                                <option value="">Empty</option>
                                {(col.options || []).map((o) => (
                                  <option key={o.label} value={o.label}>
                                    {o.label}
                                  </option>
                                ))}
                              </select>
                            ) : col.type === "multi_select" ? (
                              <div className="flex flex-wrap gap-1.5">
                                {(col.options || []).map((o) => {
                                  const selected = Array.isArray(val) && val.includes(o.label);
                                  return (
                                    <button
                                      key={o.label}
                                      type="button"
                                      onClick={() => {
                                        const cur = Array.isArray(val) ? (val as string[]) : [];
                                        const next = selected
                                          ? cur.filter((x) => x !== o.label)
                                          : [...cur, o.label];
                                        updateProperty(col.id, next);
                                      }}
                                      className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border transition cursor-pointer ${
                                        selected
                                          ? getPillStyle(o.color)
                                          : "bg-white text-[#9B9A97] border-dashed border-[#DCDCD8] hover:border-[#9B9A97]"
                                      }`}
                                    >
                                      {selected ? "✓ " : "+ "}
                                      {o.label}
                                    </button>
                                  );
                                })}
                              </div>
                            ) : col.type === "checkbox" ? (
                              <input
                                type="checkbox"
                                checked={Boolean(val)}
                                onChange={(e) => updateProperty(col.id, e.target.checked)}
                                className="w-4 h-4 accent-[#1F1F1D] cursor-pointer"
                              />
                            ) : col.type === "date" ? (
                              <input
                                type="date"
                                value={typeof val === "string" ? val : ""}
                                onChange={(e) => updateProperty(col.id, e.target.value)}
                                className="text-[13px] text-[#1F1F1D] bg-transparent hover:bg-[#F7F7F5] rounded px-2 py-0.5 focus:outline-none"
                              />
                            ) : col.type === "number" ? (
                              <input
                                type="number"
                                defaultValue={val !== undefined && val !== null ? String(val) : ""}
                                placeholder="Empty"
                                onBlur={(e) =>
                                  updateProperty(
                                    col.id,
                                    e.target.value === "" ? "" : Number(e.target.value)
                                  )
                                }
                                className="w-40 text-[13.5px] font-mono text-[#1F1F1D] placeholder:text-[#C2C2BC] hover:bg-[#F7F7F5] focus:bg-[#F7F7F5] rounded px-2 py-0.5 focus:outline-none"
                              />
                            ) : (
                              <input
                                type={col.type === "url" ? "url" : "text"}
                                defaultValue={typeof val === "string" ? val : ""}
                                placeholder="Empty"
                                onBlur={(e) => {
                                  if (e.target.value !== (typeof val === "string" ? val : "")) {
                                    updateProperty(col.id, e.target.value);
                                  }
                                }}
                                className="w-full text-[13.5px] text-[#1F1F1D] placeholder:text-[#C2C2BC] hover:bg-[#F7F7F5] focus:bg-[#F7F7F5] rounded px-2 py-0.5 focus:outline-none"
                              />
                            )}
                          </div>
                        </div>
                      );
                    })}
                    <div className="grid grid-cols-[150px_1fr] items-center gap-3 min-h-[28px]">
                      <div className="text-[#787774] text-[13px]">Created by</div>
                      <div className="text-[13px] text-[#55544F] px-2">
                        {row.created_by} · Updated {formatRelativeTime(row.updated_at)}
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Google-Docs-Style Rich Document Editor (Scripts, Blogs, Notes, Briefs) */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h2 className="text-[14px] font-semibold text-[#1F1F1D]">
                    Document, Script &amp; Notes
                  </h2>
                  <span className="text-[11.5px] text-[#9B9A97]">
                    Auto-saved · Ready for Approvals
                  </span>
                </div>
                <RichDocEditor
                  docId={row.id}
                  rowId={row.id}
                  initialHtml={docHtml}
                  onChange={(nextHtml) => {
                    setDocHtml(nextHtml);
                    scheduleSave(title, nextHtml);
                  }}
                  onMediaUploaded={() => {
                    loadRow();
                    onRowChanged();
                  }}
                />
              </div>

              {/* Backlinks (Rows from Other Tables Linking Here) */}
              {row.backlinks && row.backlinks.length > 0 && (
                <div className="space-y-2">
                  <h2 className="text-[14px] font-semibold text-[#1F1F1D] flex items-center gap-1.5">
                    <Link2 className="w-4 h-4 text-[#787774]" />
                    Linked From ({row.backlinks.length})
                  </h2>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {row.backlinks.map((bl) => (
                      <button
                        key={`${bl.id}-${bl.column_id}`}
                        type="button"
                        onClick={() => onOpenRow(bl.id, fullScreen, bl.database_id)}
                        className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg border border-[#E6EEF8] bg-[#F7FAFE] hover:bg-[#EDF4FC] text-left cursor-pointer transition"
                      >
                        <span className="flex items-center gap-2 min-w-0">
                          <IconGlyph name={bl.icon} className="w-3.5 h-3.5 text-[#3B6EA5] shrink-0" />
                          <span className="text-[13px] font-medium text-[#1F3A5F] truncate">
                            {bl.title}
                          </span>
                        </span>
                        <span className="text-[11px] text-[#6B7E96] shrink-0 truncate max-w-[140px]">
                          {bl.database_title} · {bl.column_name}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Attached Sub-Pages (with 1-click Script / Blog / Notes / Blank picker) */}
              <div className="relative">
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-[14px] font-semibold text-[#1F1F1D]">
                    Attached Pages &amp; Sub-Docs
                  </h2>
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setAddingSubpageMenu((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-[#1F1F1D] bg-[#F7F7F5] hover:bg-[#EAEAE6] border border-[#E2E2DE] rounded-md cursor-pointer"
                    >
                      <FilePlus2 className="w-3.5 h-3.5" /> Add Sub-Page / Doc
                    </button>

                    {addingSubpageMenu && (
                      <div className="absolute right-0 top-full mt-1.5 z-30 w-[230px] bg-white border border-[#E2E2DE] rounded-xl shadow-xl p-1.5 space-y-0.5">
                        <button
                          type="button"
                          onClick={() => handleCreateSubpage("blank")}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-[12.5px] text-[#1F1F1D] font-medium cursor-pointer"
                        >
                          Blank Document / Notes
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCreateSubpage("script")}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-[12.5px] text-[#1F1F1D] font-medium cursor-pointer"
                        >
                          Video Script (H1/H2 Template)
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCreateSubpage("blog")}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-[12.5px] text-[#1F1F1D] font-medium cursor-pointer"
                        >
                          Blog Post / Article
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCreateSubpage("brief")}
                          className="w-full text-left px-2.5 py-1.5 rounded-lg hover:bg-[#F7F7F5] text-[12.5px] text-[#1F1F1D] font-medium cursor-pointer"
                        >
                          Creative Brief &amp; Specs
                        </button>
                      </div>
                    )}
                  </div>
                </div>
                {row.subpages && row.subpages.length > 0 ? (
                  <div className="space-y-1.5">
                    {row.subpages.map((sp) => (
                      <button
                        key={sp.id}
                        onClick={() => onOpenRow(sp.id, true)}
                        className="w-full flex items-center justify-between px-3 py-2 rounded-lg border border-[#EFEFEC] hover:bg-[#FAFAF8] text-left cursor-pointer"
                      >
                        <span className="flex items-center gap-2 text-[13.5px] font-medium text-[#1F1F1D]">
                          <IconGlyph name={sp.icon} className="w-4 h-4 text-[#787774]" />
                          {sp.title}
                        </span>
                        <span className="text-[11.5px] text-[#9B9A97]">
                          {formatRelativeTime(sp.updated_at)}
                        </span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="text-[12.5px] text-[#9B9A97]">
                    No sub-pages yet. Attach nested scripts, blog drafts, or notes right inside this
                    page.
                  </div>
                )}
              </div>

              {/* Attached Media Section */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOver(true);
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOver(false);
                  handleFiles(e.dataTransfer.files);
                }}
                className={`rounded-xl transition ${
                  dragOver ? "ring-2 ring-[#1F1F1D] bg-[#FAFAF8] p-3" : ""
                }`}
              >
                <div className="flex items-center justify-between mb-3">
                  <h2 className="text-[14px] font-semibold text-[#1F1F1D]">Attached Media</h2>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => setAddingLink((v) => !v)}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-[#55544F] hover:text-[#1F1F1D] bg-[#F7F7F5] hover:bg-[#ECECE8] border border-[#E6E6E2] rounded-md cursor-pointer"
                    >
                      <Link2 className="w-3.5 h-3.5" /> Add Link
                    </button>
                    <button
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-[#1F1F1D] bg-white hover:bg-[#F7F7F5] border border-[#DCDCD8] rounded-md cursor-pointer"
                    >
                      <Upload className="w-3.5 h-3.5" /> Upload Video / Audio / Image
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      multiple
                      accept="video/*,audio/*,image/*,.pdf,.doc,.docx,.txt,.md,.srt"
                      onChange={(e) => {
                        handleFiles(e.target.files);
                        e.target.value = "";
                      }}
                      className="hidden"
                    />
                  </div>
                </div>

                {addingLink && (
                  <div className="mb-3 p-3 bg-[#FAFAF9] border border-[#E8E8E5] rounded-lg flex flex-wrap items-center gap-2">
                    <input
                      autoFocus
                      value={linkUrl}
                      onChange={(e) => setLinkUrl(e.target.value)}
                      placeholder="https://youtube.com/... or direct video/image/file URL"
                      className="flex-1 min-w-[200px] text-[13px] bg-white border border-[#DCDCD8] rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
                    />
                    <input
                      value={linkName}
                      onChange={(e) => setLinkName(e.target.value)}
                      placeholder="Label (optional)"
                      className="w-[140px] text-[13px] bg-white border border-[#DCDCD8] rounded px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
                    />
                    <button
                      onClick={handleAttachLink}
                      className="px-3 py-1.5 bg-[#1F1F1D] text-white text-[12.5px] font-medium rounded hover:bg-[#333330] cursor-pointer"
                    >
                      Attach
                    </button>
                  </div>
                )}

                {uploadPct !== null && (
                  <div className="mb-3 p-3 bg-[#F7F7F5] border border-[#E8E8E5] rounded-lg">
                    <div className="flex justify-between text-[12px] text-[#55544F] mb-1.5">
                      <span>Uploading media to Cloudflare...</span>
                      <span>{uploadPct}%</span>
                    </div>
                    <div className="h-1.5 bg-[#E6E6E2] rounded-full overflow-hidden">
                      <div
                        className="h-full bg-[#1F1F1D] transition-all"
                        style={{ width: `${uploadPct}%` }}
                      />
                    </div>
                  </div>
                )}

                {uploadError && (
                  <div className="mb-3 text-[12.5px] text-[#B42318] bg-[#FDECEC] border border-[#F7C6C6] rounded-lg px-3 py-2">
                    {uploadError}
                  </div>
                )}

                {row.attachments && row.attachments.length > 0 ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {row.attachments.map((att) => {
                      const ytEmbed =
                        att.storage_backend === "external" ? extractYoutubeEmbed(att.url) : null;

                      if (ytEmbed) {
                        return (
                          <div
                            key={att.id}
                            className="sm:col-span-2 border border-[#E8E8E5] rounded-xl overflow-hidden bg-white"
                          >
                            <iframe
                              src={ytEmbed}
                              title={att.filename}
                              className="w-full aspect-video"
                              allowFullScreen
                            />
                            <div className="px-3 py-2 flex items-center justify-between text-[12px] text-[#55544F] bg-[#FAFAF9]">
                              <span className="truncate font-medium">{att.filename}</span>
                              <button
                                onClick={() => handleDeleteAttachment(att.id)}
                                className="text-[#9B9A97] hover:text-[#B42318] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      }

                      if (att.media_type === "video") {
                        return (
                          <div
                            key={att.id}
                            className="sm:col-span-2 border border-[#E8E8E5] rounded-xl overflow-hidden bg-black"
                          >
                            <video
                              src={att.url}
                              controls
                              preload="metadata"
                              className="w-full max-h-[380px] bg-black"
                            />
                            <div className="px-3 py-2 flex items-center justify-between text-[12px] text-[#55544F] bg-[#FAFAF9]">
                              <span className="truncate font-medium">
                                {att.filename}{" "}
                                {att.size_bytes > 0 && (
                                  <span className="text-[#9B9A97] font-normal">
                                    · {formatBytes(att.size_bytes)}
                                  </span>
                                )}
                              </span>
                              <div className="flex items-center gap-2">
                                <a
                                  href={att.url}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="text-[#787774] hover:text-[#1F1F1D]"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                                <button
                                  onClick={() => handleDeleteAttachment(att.id)}
                                  className="text-[#9B9A97] hover:text-[#B42318] cursor-pointer"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      }

                      if (att.media_type === "audio") {
                        return (
                          <div
                            key={att.id}
                            className="sm:col-span-2 border border-[#E8E8E5] rounded-xl p-3 bg-[#FAFAF9] space-y-2"
                          >
                            <div className="flex items-center justify-between text-[12.5px]">
                              <span className="flex items-center gap-2 font-medium text-[#1F1F1D] truncate">
                                <Music className="w-4 h-4 text-[#787774] shrink-0" />
                                <span className="truncate">{att.filename}</span>
                              </span>
                              <button
                                onClick={() => handleDeleteAttachment(att.id)}
                                className="text-[#9B9A97] hover:text-[#B42318] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <audio src={att.url} controls className="w-full h-9" />
                          </div>
                        );
                      }

                      if (att.media_type === "image") {
                        return (
                          <div
                            key={att.id}
                            className="border border-[#E8E8E5] rounded-xl overflow-hidden bg-white group"
                          >
                            <img
                              src={att.url}
                              alt={att.filename}
                              onClick={() => setLightboxImg(att)}
                              className="w-full max-h-[420px] object-contain bg-[#F7F7F5] cursor-zoom-in block"
                            />
                            <div className="px-3 py-2 flex items-center justify-between text-[12px] text-[#55544F] bg-[#FAFAF9]">
                              <span className="truncate">{att.filename}</span>
                              <button
                                onClick={() => handleDeleteAttachment(att.id)}
                                className="text-[#9B9A97] hover:text-[#B42318] cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>
                        );
                      }

                      return (
                        <div
                          key={att.id}
                          className="border border-[#E8E8E5] rounded-xl px-3.5 py-2.5 bg-[#FAFAF9] flex items-center justify-between gap-2"
                        >
                          <a
                            href={att.url}
                            target="_blank"
                            rel="noreferrer"
                            className="flex items-center gap-2 min-w-0 text-[13px] font-medium text-[#1F1F1D] hover:underline"
                          >
                            <FileIcon className="w-4 h-4 text-[#787774] shrink-0" />
                            <span className="truncate">{att.filename}</span>
                            <ExternalLink className="w-3.5 h-3.5 text-[#9B9A97] shrink-0" />
                          </a>
                          <button
                            onClick={() => handleDeleteAttachment(att.id)}
                            className="text-[#9B9A97] hover:text-[#B42318] cursor-pointer shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div
                    onClick={() => fileInputRef.current?.click()}
                    className="border border-dashed border-[#E2E2DE] hover:border-[#B5B5AF] rounded-xl py-4 px-4 text-center text-[13px] text-[#8E8D89] cursor-pointer transition"
                  >
                    Drop video, audio, or image files here — or click to upload
                  </div>
                )}
              </div>

              {/* Activity & Comments Feed */}
              <div className="border-t border-[#EFEFEC] pt-6 space-y-3">
                <h2 className="text-[13.5px] font-semibold text-[#1F1F1D] flex items-center gap-2">
                  <MessageSquare className="w-4 h-4 text-[#787774]" />
                  Activity &amp; Comments
                </h2>

                <div className="space-y-2.5">
                  {(row.comments || []).map((c) => (
                    <div
                      key={c.id}
                      className="flex items-start gap-2.5 text-[13px] bg-[#FAFAF9] border border-[#EFEFEC] rounded-lg px-3 py-2"
                    >
                      <div className="mt-0.5 text-[#787774]">
                        {c.author_type === "agent" ? (
                          <Bot className="w-4 h-4" />
                        ) : c.action === "approved" ? (
                          <CheckCircle2 className="w-4 h-4 text-[#1B6B46]" />
                        ) : (
                          <UserIcon className="w-4 h-4" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-[#1F1F1D]">{c.author_name}</span>
                          <span className="text-[11.5px] text-[#9B9A97]">
                            {formatRelativeTime(c.created_at)}
                          </span>
                        </div>
                        <p className="text-[#4D4C47] mt-0.5 whitespace-pre-wrap">{c.body}</p>
                      </div>
                    </div>
                  ))}
                </div>

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleAddComment();
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    value={commentText}
                    onChange={(e) => setCommentText(e.target.value)}
                    placeholder="Add a comment or instruction for the team / Orca Agent..."
                    className="flex-1 text-[13px] bg-white border border-[#E2E2DE] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
                  />
                  <button
                    type="submit"
                    className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[12.5px] font-medium rounded-lg cursor-pointer"
                  >
                    <Send className="w-3.5 h-3.5" /> Post
                  </button>
                </form>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Image Lightbox */}
      {lightboxImg && (
        <div
          onClick={() => setLightboxImg(null)}
          className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-6 cursor-zoom-out"
        >
          <img
            src={lightboxImg.url}
            alt={lightboxImg.filename}
            className="max-w-full max-h-full rounded-lg shadow-2xl"
          />
        </div>
      )}
    </>
  );
}
