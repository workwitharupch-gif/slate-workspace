import { Node, mergeAttributes } from "@tiptap/core";
import { NodeViewContent, NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Image as ImageIcon,
  Info,
  Lightbulb,
  Sparkles,
  Trash2,
} from "lucide-react";

// ─── 1. Inline Image Block with Caption & Permanent Attachment ID ────────────

function SlateImageView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { src, alt, caption, attachmentId } = node.attrs as {
    src: string;
    alt: string;
    caption: string;
    attachmentId: string;
  };

  return (
    <NodeViewWrapper
      as="figure"
      data-type="slate-image"
      data-attachment-id={attachmentId || ""}
      className={`my-4 rounded-xl border bg-[#FAFAF9] overflow-hidden transition group ${
        selected ? "border-[#1F1F1D] ring-2 ring-[#1F1F1D]/15" : "border-[#E8E8E5]"
      }`}
    >
      <div className="relative bg-[#F7F7F5] flex items-center justify-center">
        {src ? (
          <img
            src={src}
            alt={alt || caption || "Embedded image"}
            className="w-full max-h-[640px] object-contain block"
          />
        ) : (
          <div className="py-10 text-[13px] text-[#9B9A97] flex items-center gap-2">
            <ImageIcon className="w-4 h-4" /> Missing image source
          </div>
        )}
        <div
          contentEditable={false}
          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 flex items-center gap-1 transition"
        >
          {src && (
            <a
              href={src}
              target="_blank"
              rel="noreferrer"
              title="Open full image"
              className="p-1.5 rounded-lg bg-white/90 hover:bg-white text-[#55544F] hover:text-[#1F1F1D] shadow-sm border border-[#E4E4E0]"
            >
              <ExternalLink className="w-3.5 h-3.5" />
            </a>
          )}
          <button
            type="button"
            onClick={deleteNode}
            title="Remove image"
            className="p-1.5 rounded-lg bg-white/90 hover:bg-[#FDECEC] text-[#55544F] hover:text-[#B42318] shadow-sm border border-[#E4E4E0] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <figcaption contentEditable={false} className="px-3 py-1.5 bg-white border-t border-[#EFEFEC]">
        <input
          type="text"
          value={caption || ""}
          onChange={(e) => updateAttributes({ caption: e.target.value })}
          placeholder="Add an image caption..."
          className="w-full text-[12.5px] text-[#666560] placeholder:text-[#C2C2BC] bg-transparent focus:outline-none text-center"
        />
      </figcaption>
    </NodeViewWrapper>
  );
}

export const SlateImage = Node.create({
  name: "slateImage",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      alt: { default: "" },
      caption: { default: "" },
      attachmentId: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'figure[data-type="slate-image"]',
        getAttrs: (el) => {
          const elem = el as HTMLElement;
          const img = elem.querySelector("img");
          const cap = elem.querySelector("figcaption");
          return {
            src: img?.getAttribute("src") || elem.getAttribute("data-src") || "",
            alt: img?.getAttribute("alt") || elem.getAttribute("data-alt") || "",
            caption: cap?.textContent?.trim() || elem.getAttribute("data-caption") || "",
            attachmentId:
              elem.getAttribute("data-attachment-id") ||
              img?.getAttribute("data-attachment-id") ||
              "",
          };
        },
      },
      {
        tag: "figure",
        getAttrs: (el) => {
          const elem = el as HTMLElement;
          const img = elem.querySelector("img");
          if (!img) return false;
          const cap = elem.querySelector("figcaption");
          return {
            src: img.getAttribute("src") || "",
            alt: img.getAttribute("alt") || "",
            caption: cap?.textContent?.trim() || "",
            attachmentId:
              elem.getAttribute("data-attachment-id") ||
              img.getAttribute("data-attachment-id") ||
              "",
          };
        },
      },
      {
        tag: "img[src]",
        getAttrs: (el) => {
          const img = el as HTMLElement;
          return {
            src: img.getAttribute("src") || "",
            alt: img.getAttribute("alt") || "",
            caption: img.getAttribute("data-caption") || "",
            attachmentId: img.getAttribute("data-attachment-id") || "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const src = HTMLAttributes.src || "";
    const alt = HTMLAttributes.alt || "";
    const caption = HTMLAttributes.caption || "";
    const attId = HTMLAttributes.attachmentId || "";
    const figAttrs = mergeAttributes({
      "data-type": "slate-image",
      "data-src": src,
      "data-alt": alt,
      "data-caption": caption,
      "data-attachment-id": attId,
    });
    const children: unknown[] = [
      ["img", { src, alt, ...(attId ? { "data-attachment-id": attId } : {}) }],
    ];
    if (caption) children.push(["figcaption", {}, caption]);
    return ["figure", figAttrs, ...children] as [string, Record<string, unknown>, ...unknown[]];
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlateImageView);
  },
});

// ─── 2. Inline Video Block with Poster Frame & Caption ───────────────────────

function SlateVideoView({ node, updateAttributes, deleteNode, selected }: NodeViewProps) {
  const { src, poster, caption, attachmentId, posterAttachmentId } = node.attrs as {
    src: string;
    poster: string;
    caption: string;
    attachmentId: string;
    posterAttachmentId: string;
  };

  function handleSetPoster() {
    const next = prompt("Enter poster image URL (or leave blank to clear):", poster || "");
    if (next === null) return;
    updateAttributes({ poster: next.trim(), posterAttachmentId: "" });
  }

  return (
    <NodeViewWrapper
      as="figure"
      data-type="slate-video"
      data-attachment-id={attachmentId || ""}
      data-poster-attachment-id={posterAttachmentId || ""}
      className={`my-4 rounded-xl border bg-black overflow-hidden transition group ${
        selected ? "border-[#1F1F1D] ring-2 ring-[#1F1F1D]/20" : "border-[#E8E8E5]"
      }`}
    >
      <div className="relative bg-black">
        <video
          src={src}
          poster={poster || undefined}
          controls
          playsInline
          preload="metadata"
          className="w-full max-h-[480px] bg-black block"
        />
        <div
          contentEditable={false}
          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 flex items-center gap-1 transition"
        >
          <button
            type="button"
            onClick={handleSetPoster}
            title="Set poster frame URL"
            className="px-2 py-1 rounded-lg bg-white/90 hover:bg-white text-[11px] font-medium text-[#1F1F1D] shadow-sm border border-[#E4E4E0] cursor-pointer"
          >
            {poster ? "Change Poster" : "+ Poster"}
          </button>
          <button
            type="button"
            onClick={deleteNode}
            title="Remove video"
            className="p-1.5 rounded-lg bg-white/90 hover:bg-[#FDECEC] text-[#55544F] hover:text-[#B42318] shadow-sm border border-[#E4E4E0] cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      <figcaption contentEditable={false} className="px-3 py-1.5 bg-white border-t border-[#EFEFEC]">
        <input
          type="text"
          value={caption || ""}
          onChange={(e) => updateAttributes({ caption: e.target.value })}
          placeholder="Add a video caption..."
          className="w-full text-[12.5px] text-[#666560] placeholder:text-[#C2C2BC] bg-transparent focus:outline-none text-center"
        />
      </figcaption>
    </NodeViewWrapper>
  );
}

export const SlateVideo = Node.create({
  name: "slateVideo",
  group: "block",
  atom: true,
  draggable: true,

  addAttributes() {
    return {
      src: { default: "" },
      poster: { default: "" },
      caption: { default: "" },
      attachmentId: { default: "" },
      posterAttachmentId: { default: "" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'figure[data-type="slate-video"]',
        getAttrs: (el) => {
          const elem = el as HTMLElement;
          const vid = elem.querySelector("video");
          const cap = elem.querySelector("figcaption");
          return {
            src: vid?.getAttribute("src") || elem.getAttribute("data-src") || "",
            poster: vid?.getAttribute("poster") || elem.getAttribute("data-poster") || "",
            caption: cap?.textContent?.trim() || elem.getAttribute("data-caption") || "",
            attachmentId:
              elem.getAttribute("data-attachment-id") ||
              vid?.getAttribute("data-attachment-id") ||
              "",
            posterAttachmentId:
              elem.getAttribute("data-poster-attachment-id") ||
              vid?.getAttribute("data-poster-attachment-id") ||
              "",
          };
        },
      },
      {
        tag: "figure",
        getAttrs: (el) => {
          const elem = el as HTMLElement;
          const vid = elem.querySelector("video");
          if (!vid) return false;
          const source = vid.querySelector("source");
          const cap = elem.querySelector("figcaption");
          return {
            src: vid.getAttribute("src") || source?.getAttribute("src") || "",
            poster: vid.getAttribute("poster") || "",
            caption: cap?.textContent?.trim() || "",
            attachmentId:
              elem.getAttribute("data-attachment-id") ||
              vid.getAttribute("data-attachment-id") ||
              "",
            posterAttachmentId:
              elem.getAttribute("data-poster-attachment-id") ||
              vid.getAttribute("data-poster-attachment-id") ||
              "",
          };
        },
      },
      {
        tag: "video",
        getAttrs: (el) => {
          const vid = el as HTMLElement;
          const source = vid.querySelector("source");
          return {
            src: vid.getAttribute("src") || source?.getAttribute("src") || "",
            poster: vid.getAttribute("poster") || "",
            caption: vid.getAttribute("data-caption") || "",
            attachmentId: vid.getAttribute("data-attachment-id") || "",
            posterAttachmentId: vid.getAttribute("data-poster-attachment-id") || "",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const src = HTMLAttributes.src || "";
    const poster = HTMLAttributes.poster || "";
    const caption = HTMLAttributes.caption || "";
    const attId = HTMLAttributes.attachmentId || "";
    const posterAttId = HTMLAttributes.posterAttachmentId || "";
    const figAttrs = mergeAttributes({
      "data-type": "slate-video",
      "data-src": src,
      "data-poster": poster,
      "data-caption": caption,
      "data-attachment-id": attId,
      "data-poster-attachment-id": posterAttId,
    });
    const videoAttrs: Record<string, string> = {
      src,
      controls: "true",
      playsinline: "true",
      preload: "metadata",
    };
    if (poster) videoAttrs.poster = poster;
    if (attId) videoAttrs["data-attachment-id"] = attId;
    if (posterAttId) videoAttrs["data-poster-attachment-id"] = posterAttId;
    const children: unknown[] = [["video", videoAttrs]];
    if (caption) children.push(["figcaption", {}, caption]);
    return ["figure", figAttrs, ...children] as [string, Record<string, unknown>, ...unknown[]];
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlateVideoView);
  },
});

// ─── 3. Notion-Style Callout / Highlight Box ─────────────────────────────────

const CALLOUT_STYLES: Record<string, { bg: string; border: string; iconColor: string; label: string }> = {
  note: { bg: "bg-[#F7F7F5]", border: "border-[#E4E4E0]", iconColor: "text-[#55544F]", label: "Note" },
  info: { bg: "bg-[#EFF6FF]", border: "border-[#BFDBFE]", iconColor: "text-[#1D5FA7]", label: "Insight" },
  tip: { bg: "bg-[#ECFDF3]", border: "border-[#BCE6CB]", iconColor: "text-[#1B6B46]", label: "Tip" },
  warning: { bg: "bg-[#FEF6E0]", border: "border-[#F6E2AC]", iconColor: "text-[#9A6300]", label: "Warning" },
};

function SlateCalloutView({ node, updateAttributes, deleteNode }: NodeViewProps) {
  const tone = (node.attrs.tone as string) || "note";
  const style = CALLOUT_STYLES[tone] || CALLOUT_STYLES.note;
  const tones = ["note", "info", "tip", "warning"];
  const nextTone = tones[(tones.indexOf(tone) + 1) % tones.length];

  const Icon =
    tone === "info"
      ? Info
      : tone === "tip"
      ? Lightbulb
      : tone === "warning"
      ? AlertTriangle
      : Sparkles;

  return (
    <NodeViewWrapper
      data-type="callout"
      data-tone={tone}
      className={`my-3 rounded-xl border px-3.5 py-2.5 flex items-start gap-2.5 group ${style.bg} ${style.border}`}
    >
      <button
        type="button"
        contentEditable={false}
        onClick={() => updateAttributes({ tone: nextTone })}
        title={`Callout: ${style.label} (click to switch style)`}
        className={`mt-1 p-1 rounded hover:bg-black/5 cursor-pointer shrink-0 ${style.iconColor}`}
      >
        <Icon className="w-4 h-4" />
      </button>
      <div className="flex-1 min-w-0 slate-callout-body">
        <NodeViewContent />
      </div>
      <button
        type="button"
        contentEditable={false}
        onClick={deleteNode}
        title="Remove callout"
        className="opacity-0 group-hover:opacity-100 mt-1 p-1 rounded text-[#9B9A97] hover:text-[#B42318] cursor-pointer shrink-0 transition"
      >
        <Trash2 className="w-3.5 h-3.5" />
      </button>
    </NodeViewWrapper>
  );
}

export const SlateCallout = Node.create({
  name: "slateCallout",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      tone: { default: "note" },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'div[data-type="callout"]',
        getAttrs: (el) => ({ tone: (el as HTMLElement).getAttribute("data-tone") || "note" }),
      },
      {
        tag: "aside",
        getAttrs: (el) => ({ tone: (el as HTMLElement).getAttribute("data-tone") || "info" }),
      },
      {
        tag: 'div[class*="callout"]',
        getAttrs: (el) => ({ tone: (el as HTMLElement).getAttribute("data-tone") || "note" }),
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes({ "data-type": "callout", "data-tone": HTMLAttributes.tone || "note" }),
      0,
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlateCalloutView);
  },
});

// ─── 4. Collapsible Toggle Block (<details>/<summary>) ───────────────────────

function SlateToggleView({ node, updateAttributes, deleteNode }: NodeViewProps) {
  const summary = (node.attrs.summary as string) || "";
  const isOpen = node.attrs.open !== false;

  return (
    <NodeViewWrapper
      data-type="toggle"
      className="my-3 rounded-xl border border-[#E8E8E5] bg-[#FAFAF9] overflow-hidden group"
    >
      <div
        contentEditable={false}
        className="flex items-center gap-1.5 px-3 py-2 bg-[#F7F7F5] border-b border-[#EFEFEC]"
      >
        <button
          type="button"
          onClick={() => updateAttributes({ open: !isOpen })}
          className="p-0.5 rounded hover:bg-[#E8E8E4] text-[#55544F] cursor-pointer shrink-0"
          title={isOpen ? "Collapse" : "Expand"}
        >
          {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
        </button>
        <input
          type="text"
          value={summary}
          onChange={(e) => updateAttributes({ summary: e.target.value })}
          placeholder="Toggle heading..."
          className="flex-1 text-[14px] font-semibold text-[#1F1F1D] placeholder:text-[#9B9A97] bg-transparent focus:outline-none"
        />
        <button
          type="button"
          onClick={deleteNode}
          title="Remove toggle"
          className="opacity-0 group-hover:opacity-100 p-1 rounded text-[#9B9A97] hover:text-[#B42318] cursor-pointer shrink-0 transition"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      <div className={isOpen ? "px-4 py-2.5 bg-white" : "hidden"}>
        <NodeViewContent />
      </div>
    </NodeViewWrapper>
  );
}

export const SlateToggle = Node.create({
  name: "slateToggle",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      summary: { default: "Toggle section" },
      open: { default: true },
    };
  },

  parseHTML() {
    return [
      {
        tag: "details",
        contentElement: (el) => {
          const elem = el as HTMLElement;
          const existingBody = elem.querySelector('[data-type="toggle-content"]');
          if (existingBody) return existingBody as HTMLElement;
          const clone = elem.cloneNode(true) as HTMLElement;
          clone.querySelector("summary")?.remove();
          return clone;
        },
        getAttrs: (el) => {
          const elem = el as HTMLElement;
          const sum = elem.querySelector("summary");
          return {
            summary: sum?.textContent?.trim() || elem.getAttribute("data-summary") || "Toggle section",
            open: elem.hasAttribute("open") || elem.getAttribute("data-open") !== "false",
          };
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const attrs: Record<string, string> = {
      "data-type": "toggle",
      "data-summary": HTMLAttributes.summary || "Toggle section",
    };
    if (HTMLAttributes.open !== false) attrs.open = "true";
    return [
      "details",
      mergeAttributes(attrs),
      ["summary", {}, HTMLAttributes.summary || "Toggle section"],
      ["div", { "data-type": "toggle-content" }, 0],
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(SlateToggleView);
  },
});

// ─── 5. Two-Column Layout Block (Image Left, Breakdown Right, etc.) ──────────

export const SlateColumn = Node.create({
  name: "slateColumn",
  content: "block+",
  isolating: true,

  parseHTML() {
    return [
      { tag: 'div[data-type="column"]' },
      { tag: 'div[class*="slate-col"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "column" }), 0];
  },
});

export const SlateColumns = Node.create({
  name: "slateColumns",
  group: "block",
  content: "slateColumn{2,3}",
  isolating: true,

  parseHTML() {
    return [
      { tag: 'div[data-type="columns"]' },
      { tag: 'div[class*="columns"]' },
      { tag: 'div[class*="two-col"]' },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-type": "columns" }), 0];
  },
});
