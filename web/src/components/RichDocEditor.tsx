import { useEffect, useMemo, useRef, useState } from "react";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Underline from "@tiptap/extension-underline";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import TaskList from "@tiptap/extension-task-list";
import TaskItem from "@tiptap/extension-task-item";
import Highlight from "@tiptap/extension-highlight";
import TextAlign from "@tiptap/extension-text-align";
import { Table } from "@tiptap/extension-table";
import TableRow from "@tiptap/extension-table-row";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  ChevronRightSquare,
  Code,
  Columns2,
  FileCode2,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Italic,
  Lightbulb,
  Link2,
  List,
  ListChecks,
  ListOrdered,
  ListTree,
  Loader2,
  Minus,
  Quote,
  Redo2,
  Sparkles,
  Strikethrough,
  Table as TableIcon,
  Underline as UnderlineIcon,
  Undo2,
  Upload,
  Video,
} from "lucide-react";
import { api } from "../lib/api";
import {
  SlateCallout,
  SlateColumn,
  SlateColumns,
  SlateImage,
  SlateToggle,
  SlateVideo,
} from "./SlateDocExtensions";

export const DOC_TEMPLATES: Record<
  string,
  { label: string; description: string; html: string }
> = {
  script: {
    label: "Video Script",
    description: "Hook, intro, beats, visual cues, and CTA",
    html: `<h1>Video Script Title</h1>
<p><strong>Target Length:</strong> 60s · <strong>Format:</strong> 9:16 Vertical / YouTube</p>
<h2>1. Hook (0:00 – 0:05)</h2>
<p>Open with a bold claim or immediate visual proof that stops the scroll.</p>
<h2>2. Setup &amp; Context (0:05 – 0:15)</h2>
<p>Explain the problem in one crisp sentence and why viewers should care right now.</p>
<h2>3. Core Talking Points</h2>
<ul>
  <li><p><strong>Beat 1:</strong> First key insight + <em>[B-roll / screen recording cue]</em></p></li>
  <li><p><strong>Beat 2:</strong> Live walkthrough or real example</p></li>
  <li><p><strong>Beat 3:</strong> Concrete result or takeaway</p></li>
</ul>
<h2>4. Call to Action</h2>
<blockquote><p>Drop a clear next step or comment keyword here.</p></blockquote>
<h2>Production Checklist</h2>
<ul data-type="taskList">
  <li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Record A-roll / voiceover</p></div></li>
  <li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Attach rough cut video &amp; thumbnail</p></div></li>
  <li data-type="taskItem" data-checked="false"><label><input type="checkbox"><span></span></label><div><p>Submit for team approval</p></div></li>
</ul>`,
  },
  blog: {
    label: "Blog Post / Article",
    description: "Structured H1/H2/H3 long-form article with summary",
    html: `<h1>Blog Post Headline</h1>
<blockquote><p><strong>TL;DR:</strong> One-paragraph executive summary of what the reader will learn from this article.</p></blockquote>
<h2>Introduction</h2>
<p>Set the scene with a relatable observation or surprising data point.</p>
<h2>Key Section 1</h2>
<p>Break down your first major argument clearly with examples.</p>
<h3>Supporting Detail</h3>
<ul>
  <li><p>Point A with evidence</p></li>
  <li><p>Point B with real workflow example</p></li>
</ul>
<h2>Key Section 2</h2>
<p>Walk through the practical steps so the reader can apply this immediately.</p>
<ol>
  <li><p>Step one</p></li>
  <li><p>Step two</p></li>
  <li><p>Step three</p></li>
</ol>
<h2>Conclusion &amp; Next Steps</h2>
<p>Wrap up with a memorable closing line and CTA.</p>`,
  },
  brief: {
    label: "Creative Brief & Notes",
    description: "Objective, audience, deliverables, and review notes",
    html: `<h1>Creative Brief</h1>
<h2>Objective</h2>
<p>What are we producing and what outcome should it drive?</p>
<h2>Target Audience &amp; Angle</h2>
<ul>
  <li><p><strong>Audience:</strong> Who is this for?</p></li>
  <li><p><strong>Core Message:</strong> What single idea should stick?</p></li>
</ul>
<h2>Deliverables &amp; Specs</h2>
<table>
  <tbody>
    <tr><th>Asset</th><th>Format</th><th>Owner / Agent</th></tr>
    <tr><td>Primary Script</td><td>Formatted Doc</td><td>Orca Agent</td></tr>
    <tr><td>Rough Cut</td><td>MP4 (1080p)</td><td>Editor</td></tr>
  </tbody>
</table>
<h2>Open Notes</h2>
<p>Jot down references, links, or feedback here.</p>`,
  },
};

export function RichDocEditor({
  docId,
  rowId,
  initialHtml,
  onChange,
  onMediaUploaded,
  placeholder = "Start writing a script, blog post, notes, or brief... (supports images, videos, callouts, toggles, 2 columns, headings, lists, and tables)",
}: {
  docId: string;
  rowId?: string;
  initialHtml: string;
  onChange: (html: string) => void;
  onMediaUploaded?: () => void;
  placeholder?: string;
}) {
  const [showTemplates, setShowTemplates] = useState(false);
  const [showOutline, setShowOutline] = useState(false);
  const [mediaModal, setMediaModal] = useState<"image" | "video" | null>(null);
  const [mediaUrlInput, setMediaUrlInput] = useState("");
  const [posterUrlInput, setPosterUrlInput] = useState("");
  const [captionInput, setCaptionInput] = useState("");
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [mediaError, setMediaError] = useState("");
  const imgFileRef = useRef<HTMLInputElement | null>(null);
  const vidFileRef = useRef<HTMLInputElement | null>(null);
  const [stats, setStats] = useState({ words: 0, chars: 0 });
  const [headings, setHeadings] = useState<Array<{ level: number; text: string; pos: number }>>([]);

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline,
      Highlight,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: { rel: "noopener noreferrer", target: "_blank" },
      }),
      TextAlign.configure({
        types: ["heading", "paragraph"],
      }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      SlateImage,
      SlateVideo,
      SlateCallout,
      SlateToggle,
      SlateColumn,
      SlateColumns,
      Placeholder.configure({ placeholder }),
    ],
    content: initialHtml || "",
    onUpdate: ({ editor: ed }) => {
      const html = ed.getHTML();
      onChange(html);
      refreshMeta(ed);
    },
    onCreate: ({ editor: ed }) => {
      refreshMeta(ed);
    },
  });

  function refreshMeta(ed: NonNullable<typeof editor>) {
    const text = ed.getText().trim();
    const words = text ? text.split(/\s+/).length : 0;
    setStats({ words, chars: text.length });
    const found: Array<{ level: number; text: string; pos: number }> = [];
    ed.state.doc.descendants((node, pos) => {
      if (node.type.name === "heading" && node.textContent.trim()) {
        found.push({ level: node.attrs.level, text: node.textContent.trim(), pos });
      }
    });
    setHeadings(found);
  }

  // Sync when switching to a different page / subpage
  useEffect(() => {
    if (!editor) return;
    if (editor.getHTML() !== (initialHtml || "")) {
      editor.commands.setContent(initialHtml || "", { emitUpdate: false });
      refreshMeta(editor);
    }
  }, [docId, editor]);

  const activeHeadingStyle = useMemo(() => {
    if (!editor) return "p";
    if (editor.isActive("heading", { level: 1 })) return "h1";
    if (editor.isActive("heading", { level: 2 })) return "h2";
    if (editor.isActive("heading", { level: 3 })) return "h3";
    return "p";
  }, [editor, editor?.state.selection]);

  function applyHeading(val: string) {
    if (!editor) return;
    if (val === "h1") editor.chain().focus().setHeading({ level: 1 }).run();
    else if (val === "h2") editor.chain().focus().setHeading({ level: 2 }).run();
    else if (val === "h3") editor.chain().focus().setHeading({ level: 3 }).run();
    else editor.chain().focus().setParagraph().run();
  }

  function handleSetLink() {
    if (!editor) return;
    const prev = editor.getAttributes("link").href || "";
    const url = prompt("Enter URL:", prev);
    if (url === null) return;
    if (!url.trim()) {
      editor.chain().focus().extendMarkRange("link").unsetLink().run();
      return;
    }
    const href = /^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`;
    editor.chain().focus().extendMarkRange("link").setLink({ href }).run();
  }

  function insertTemplate(key: string) {
    if (!editor) return;
    const tpl = DOC_TEMPLATES[key];
    if (!tpl) return;
    const hasContent = editor.getText().trim().length > 0;
    if (hasContent && !confirm("Insert this template at the end of your document?")) {
      setShowTemplates(false);
      return;
    }
    if (hasContent) {
      editor.chain().focus().insertContent(`<hr>${tpl.html}`).run();
    } else {
      editor.chain().focus().setContent(tpl.html).run();
    }
    onChange(editor.getHTML());
    refreshMeta(editor);
    setShowTemplates(false);
  }

  function insertImageBlock(src: string, caption = "", attachmentId = "") {
    if (!editor || !src.trim()) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "slateImage",
        attrs: {
          src: src.trim(),
          alt: caption.trim(),
          caption: caption.trim(),
          attachmentId,
        },
      })
      .run();
    onChange(editor.getHTML());
    setMediaModal(null);
    setMediaUrlInput("");
    setCaptionInput("");
    setMediaError("");
  }

  function insertVideoBlock(src: string, poster = "", caption = "", attachmentId = "") {
    if (!editor || !src.trim()) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "slateVideo",
        attrs: {
          src: src.trim(),
          poster: poster.trim(),
          caption: caption.trim(),
          attachmentId,
          posterAttachmentId: "",
        },
      })
      .run();
    onChange(editor.getHTML());
    setMediaModal(null);
    setMediaUrlInput("");
    setPosterUrlInput("");
    setCaptionInput("");
    setMediaError("");
  }

  async function handleInlineMediaUpload(file: File | undefined, kind: "image" | "video") {
    if (!file || !rowId) return;
    setUploadingMedia(true);
    setMediaError("");
    try {
      const att = await api.uploadMediaChunked(rowId, file);
      if (kind === "image") {
        insertImageBlock(att.url, captionInput.trim() || file.name, att.id);
      } else {
        insertVideoBlock(att.url, posterUrlInput.trim(), captionInput.trim() || file.name, att.id);
      }
      onMediaUploaded?.();
    } catch (err) {
      setMediaError(err instanceof Error ? err.message : "Upload failed");
    } finally {
      setUploadingMedia(false);
    }
  }

  function insertCallout() {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "slateCallout",
        attrs: { tone: "info" },
        content: [{ type: "paragraph", content: [{ type: "text", text: "Key insight or callout note..." }] }],
      })
      .run();
  }

  function insertToggle() {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "slateToggle",
        attrs: { summary: "Toggle section", open: true },
        content: [{ type: "paragraph", content: [{ type: "text", text: "Add collapsible details here..." }] }],
      })
      .run();
  }

  function insertTwoColumns() {
    if (!editor) return;
    editor
      .chain()
      .focus()
      .insertContent({
        type: "slateColumns",
        content: [
          {
            type: "slateColumn",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Left column (drop or insert image/video here)" }] }],
          },
          {
            type: "slateColumn",
            content: [{ type: "paragraph", content: [{ type: "text", text: "Right column (breakdown notes)" }] }],
          },
        ],
      })
      .run();
  }

  if (!editor) return null;

  const readMins = Math.max(1, Math.ceil(stats.words / 220));
  const speakSec = Math.round((stats.words / 145) * 60);
  const speakLabel =
    speakSec < 60
      ? `${speakSec}s speak`
      : `${Math.floor(speakSec / 60)}m ${speakSec % 60}s speak`;

  const tbBtn = (active: boolean) =>
    `p-1.5 rounded-md transition cursor-pointer ${
      active
        ? "bg-[#1F1F1D] text-white"
        : "text-[#55544F] hover:bg-[#ECECE8] hover:text-[#1F1F1D]"
    }`;

  return (
    <div className="border border-[#E8E8E5] rounded-xl bg-white overflow-visible">
      {/* Google-Docs-Style Sticky Formatting Toolbar */}
      <div className="sticky top-0 z-10 bg-[#FAFAF9] border-b border-[#E8E8E5] rounded-t-xl px-2.5 py-1.5 flex flex-wrap items-center gap-0.5">
        {/* Heading / Style Selector */}
        <select
          value={activeHeadingStyle}
          onChange={(e) => applyHeading(e.target.value)}
          title="Text style"
          className="text-[12.5px] font-medium text-[#1F1F1D] bg-white border border-[#E2E2DE] rounded-md px-2 py-1 mr-1 cursor-pointer focus:outline-none focus:border-[#1F1F1D]"
        >
          <option value="p">Normal text</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
        </select>

        <span className="w-px h-5 bg-[#E4E4E0] mx-1" />

        {/* Inline Formatting */}
        <button type="button" onClick={() => editor.chain().focus().toggleBold().run()} title="Bold (⌘B)" className={tbBtn(editor.isActive("bold"))}>
          <Bold className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleItalic().run()} title="Italic (⌘I)" className={tbBtn(editor.isActive("italic"))}>
          <Italic className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleUnderline().run()} title="Underline (⌘U)" className={tbBtn(editor.isActive("underline"))}>
          <UnderlineIcon className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleStrike().run()} title="Strikethrough" className={tbBtn(editor.isActive("strike"))}>
          <Strikethrough className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleHighlight().run()} title="Highlight" className={tbBtn(editor.isActive("highlight"))}>
          <Highlighter className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleCode().run()} title="Inline code" className={tbBtn(editor.isActive("code"))}>
          <Code className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={handleSetLink} title="Insert link" className={tbBtn(editor.isActive("link"))}>
          <Link2 className="w-3.5 h-3.5" />
        </button>

        <span className="w-px h-5 bg-[#E4E4E0] mx-1" />

        {/* Lists & Blocks */}
        <button type="button" onClick={() => editor.chain().focus().toggleBulletList().run()} title="Bullet list" className={tbBtn(editor.isActive("bulletList"))}>
          <List className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleOrderedList().run()} title="Numbered list" className={tbBtn(editor.isActive("orderedList"))}>
          <ListOrdered className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleTaskList().run()} title="Checklist" className={tbBtn(editor.isActive("taskList"))}>
          <ListChecks className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleBlockquote().run()} title="Quote" className={tbBtn(editor.isActive("blockquote"))}>
          <Quote className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={insertCallout} title="Callout / Highlight box" className={tbBtn(editor.isActive("slateCallout"))}>
          <Lightbulb className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={insertToggle} title="Collapsible Toggle" className={tbBtn(editor.isActive("slateToggle"))}>
          <ChevronRightSquare className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={insertTwoColumns} title="Two-Column Layout (e.g. image left, notes right)" className={tbBtn(editor.isActive("slateColumns"))}>
          <Columns2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setMediaError("");
            setMediaModal(mediaModal === "image" ? null : "image");
          }}
          title="Insert inline image with caption"
          className={tbBtn(mediaModal === "image")}
        >
          <ImageIcon className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => {
            setMediaError("");
            setMediaModal(mediaModal === "video" ? null : "video");
          }}
          title="Insert inline video with poster frame"
          className={tbBtn(mediaModal === "video")}
        >
          <Video className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().toggleCodeBlock().run()} title="Code / Prompt block" className={tbBtn(editor.isActive("codeBlock"))}>
          <FileCode2 className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() =>
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()
          }
          title="Insert table"
          className={tbBtn(editor.isActive("table"))}
        >
          <TableIcon className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().setHorizontalRule().run()} title="Horizontal divider" className={tbBtn(false)}>
          <Minus className="w-3.5 h-3.5" />
        </button>

        <span className="w-px h-5 bg-[#E4E4E0] mx-1" />

        {/* Alignment */}
        <button type="button" onClick={() => editor.chain().focus().setTextAlign("left").run()} title="Align left" className={tbBtn(editor.isActive({ textAlign: "left" }))}>
          <AlignLeft className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().setTextAlign("center").run()} title="Align center" className={tbBtn(editor.isActive({ textAlign: "center" }))}>
          <AlignCenter className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().setTextAlign("right").run()} title="Align right" className={tbBtn(editor.isActive({ textAlign: "right" }))}>
          <AlignRight className="w-3.5 h-3.5" />
        </button>

        <span className="w-px h-5 bg-[#E4E4E0] mx-1" />

        {/* Undo / Redo */}
        <button type="button" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} title="Undo" className="p-1.5 rounded-md text-[#55544F] hover:bg-[#ECECE8] disabled:opacity-30 cursor-pointer">
          <Undo2 className="w-3.5 h-3.5" />
        </button>
        <button type="button" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} title="Redo" className="p-1.5 rounded-md text-[#55544F] hover:bg-[#ECECE8] disabled:opacity-30 cursor-pointer">
          <Redo2 className="w-3.5 h-3.5" />
        </button>

        {/* Right Side: Outline & Templates */}
        <div className="ml-auto flex items-center gap-1 relative">
          <button
            type="button"
            onClick={() => setShowOutline((v) => !v)}
            className={`inline-flex items-center gap-1 px-2 py-1 rounded-md text-[12px] font-medium cursor-pointer transition ${
              showOutline
                ? "bg-[#1F1F1D] text-white"
                : "text-[#55544F] hover:bg-[#ECECE8]"
            }`}
            title="Document outline"
          >
            <ListTree className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Outline</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTemplates((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[12px] font-medium bg-white border border-[#DCDCD8] hover:border-[#1F1F1D] text-[#1F1F1D] cursor-pointer transition"
          >
            <Sparkles className="w-3.5 h-3.5 text-[#787774]" />
            <span>Templates</span>
          </button>

          {showTemplates && (
            <div className="absolute right-0 top-full mt-1.5 z-30 w-[260px] bg-white border border-[#E2E2DE] rounded-xl shadow-xl p-1.5 space-y-1">
              <div className="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-[#9B9A97]">
                Insert Document Structure
              </div>
              {Object.entries(DOC_TEMPLATES).map(([key, tpl]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => insertTemplate(key)}
                  className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-[#F7F7F5] transition cursor-pointer"
                >
                  <div className="text-[13px] font-medium text-[#1F1F1D] flex items-center gap-1.5">
                    <FileText className="w-3.5 h-3.5 text-[#787774]" />
                    {tpl.label}
                  </div>
                  <div className="text-[11.5px] text-[#787774] mt-0.5">{tpl.description}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Inline Media Insert Drawer (Image / Video with Poster & Caption) */}
      {mediaModal && (
        <div className="px-4 py-3 bg-[#FAFAF9] border-b border-[#E8E8E5] space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12.5px] font-semibold text-[#1F1F1D] flex items-center gap-1.5">
              {mediaModal === "image" ? (
                <>
                  <ImageIcon className="w-3.5 h-3.5 text-[#787774]" /> Insert Inline Image
                </>
              ) : (
                <>
                  <Video className="w-3.5 h-3.5 text-[#787774]" /> Insert Inline Video
                </>
              )}
            </span>
            <button
              type="button"
              onClick={() => setMediaModal(null)}
              className="text-[12px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
            >
              Close
            </button>
          </div>

          <input
            ref={imgFileRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => {
              handleInlineMediaUpload(e.target.files?.[0], "image");
              e.target.value = "";
            }}
          />
          <input
            ref={vidFileRef}
            type="file"
            accept="video/*"
            className="hidden"
            onChange={(e) => {
              handleInlineMediaUpload(e.target.files?.[0], "video");
              e.target.value = "";
            }}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={mediaUrlInput}
              onChange={(e) => setMediaUrlInput(e.target.value)}
              placeholder={
                mediaModal === "image"
                  ? "Paste image URL (or upload below)..."
                  : "Paste video MP4/WebM URL (or upload below)..."
              }
              className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
            />
            <input
              value={captionInput}
              onChange={(e) => setCaptionInput(e.target.value)}
              placeholder="Caption (optional)..."
              className="text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
            />
          </div>

          {mediaModal === "video" && (
            <input
              value={posterUrlInput}
              onChange={(e) => setPosterUrlInput(e.target.value)}
              placeholder="Poster thumbnail image URL (optional)..."
              className="w-full text-[12.5px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
            />
          )}

          {mediaError && <div className="text-[12px] text-[#B42318]">{mediaError}</div>}

          <div className="flex flex-wrap items-center gap-2">
            {rowId && (
              <button
                type="button"
                disabled={uploadingMedia}
                onClick={() =>
                  mediaModal === "image"
                    ? imgFileRef.current?.click()
                    : vidFileRef.current?.click()
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white hover:bg-[#EFEFEC] border border-[#DCDCD8] rounded-lg text-[12.5px] font-medium text-[#1F1F1D] cursor-pointer disabled:opacity-60"
              >
                {uploadingMedia ? (
                  <>
                    <Loader2 className="w-3.5 h-3.5 animate-spin" /> Uploading...
                  </>
                ) : (
                  <>
                    <Upload className="w-3.5 h-3.5" /> Upload{" "}
                    {mediaModal === "image" ? "Image File" : "Video File"}
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              disabled={!mediaUrlInput.trim() || uploadingMedia}
              onClick={() =>
                mediaModal === "image"
                  ? insertImageBlock(mediaUrlInput, captionInput)
                  : insertVideoBlock(mediaUrlInput, posterUrlInput, captionInput)
              }
              className="px-3 py-1.5 bg-[#1F1F1D] hover:bg-[#333330] disabled:opacity-40 text-white text-[12.5px] font-medium rounded-lg cursor-pointer"
            >
              Insert from URL
            </button>
          </div>
        </div>
      )}

      {/* Collapsible Document Outline */}
      {showOutline && (
        <div className="px-4 py-2.5 bg-[#FAFAF9] border-b border-[#EFEFEC] space-y-1">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#9B9A97]">
            Document Outline
          </div>
          {headings.length === 0 ? (
            <div className="text-[12px] text-[#9B9A97]">
              Add H1, H2, or H3 headings to automatically build a clickable outline.
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {headings.map((h, i) => (
                <button
                  key={`${h.pos}-${i}`}
                  type="button"
                  onClick={() => {
                    editor.chain().focus().setTextSelection(h.pos + 1).run();
                  }}
                  className={`text-[12px] px-2 py-0.5 rounded-md bg-white border border-[#E8E8E5] hover:border-[#1F1F1D] text-[#3B3A37] cursor-pointer ${
                    h.level === 1 ? "font-semibold" : h.level === 2 ? "font-medium" : "text-[#666560]"
                  }`}
                >
                  <span className="text-[10px] text-[#9B9A97] mr-1">H{h.level}</span>
                  {h.text}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Document Canvas */}
      <div className="slate-doc-editor px-6 py-5">
        <EditorContent editor={editor} />
      </div>

      {/* Footer Word Count & Reading/Speaking Time */}
      <div className="px-4 py-2 border-t border-[#EFEFEC] bg-[#FAFAF9] rounded-b-xl flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[#8E8D89]">
        <span>
          Type <code className="bg-white border border-[#E4E4E0] px-1 rounded">#</code>,{" "}
          <code className="bg-white border border-[#E4E4E0] px-1 rounded">##</code>,{" "}
          <code className="bg-white border border-[#E4E4E0] px-1 rounded">-</code>, or paste from
          Google Docs
        </span>
        <div className="flex items-center gap-3 font-medium text-[#666560]">
          <span>{stats.words} words</span>
          <span>·</span>
          <span>~{readMins} min read</span>
          <span>·</span>
          <span>~{speakLabel}</span>
        </div>
      </div>
    </div>
  );
}
