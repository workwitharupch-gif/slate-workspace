import { useRef, useState } from "react";
import {
  Bot,
  ExternalLink,
  File as FileIcon,
  Image as ImageIcon,
  Link2,
  Music,
  Plus,
  SlidersHorizontal,
  Upload,
  User as UserIcon,
  Video,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import {
  formatRelativeTime,
  getPillStyle,
  type Attachment,
  type ColumnDef,
  type ColumnType,
  type Database,
  type PropertyValue,
  type RowItem,
} from "../lib/types";
import { IconGlyph } from "./IconGlyph";
import { DocCellPicker } from "./DocCellPicker";

export function TableView({
  database,
  rows,
  onOpenRow,
  onOpenDoc,
  onCreateRow,
  onUpdateRow,
  onAddColumn,
  onCustomizeTable,
  onMediaChanged,
}: {
  database: Database;
  rows: RowItem[];
  onOpenRow: (rowId: string) => void;
  onOpenDoc: (docId: string) => void;
  onCreateRow: (title?: string) => void;
  onUpdateRow: (
    rowId: string,
    patch: { title?: string; properties?: Record<string, PropertyValue> }
  ) => void;
  onAddColumn: (col: ColumnDef) => void;
  onCustomizeTable: () => void;
  onMediaChanged: () => void;
}) {
  const [addingCol, setAddingCol] = useState(false);
  const [newColName, setNewColName] = useState("");
  const [newColType, setNewColType] = useState<ColumnType>("text");
  const [editingCell, setEditingCell] = useState<{ rowId: string; colId: string } | null>(null);
  const [quickTitle, setQuickTitle] = useState("");

  // Inline table cell media upload / link state
  const [mediaPopover, setMediaPopover] = useState<{ rowId: string; colId: string } | null>(null);
  const [mediaLinkUrl, setMediaLinkUrl] = useState("");
  const [mediaLinkLabel, setMediaLinkLabel] = useState("");
  const [uploadingCell, setUploadingCell] = useState<{
    rowId: string;
    colId: string;
    pct: number;
  } | null>(null);
  const cellFileRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<{ rowId: string; colId: string } | null>(null);

  const hasCustomMediaCols = database.columns.some((c) => c.type === "media");

  function handleCreateColumn() {
    const name = newColName.trim();
    if (!name) return;
    const id =
      name.toLowerCase().replace(/[^a-z0-9]+/g, "_") + "_" + Date.now().toString(36).slice(-3);
    const col: ColumnDef = { id, name, type: newColType };
    if (newColType === "select" || newColType === "multi_select") {
      col.options = [
        { label: "Option 1", color: "gray" },
        { label: "Option 2", color: "blue" },
        { label: "Done", color: "green" },
      ];
    }
    onAddColumn(col);
    setNewColName("");
    setNewColType("text");
    setAddingCol(false);
  }

  function toggleMultiSelect(row: RowItem, colId: string, label: string) {
    const current = Array.isArray(row.properties?.[colId])
      ? (row.properties[colId] as string[])
      : [];
    const next = current.includes(label)
      ? current.filter((x) => x !== label)
      : [...current, label];
    onUpdateRow(row.id, { properties: { [colId]: next } });
  }

  function triggerFilePicker(rowId: string, colId: string) {
    uploadTargetRef.current = { rowId, colId };
    cellFileRef.current?.click();
  }

  async function handleCellFileSelected(files: FileList | null) {
    const target = uploadTargetRef.current;
    if (!files || !files.length || !target) return;
    setMediaPopover(null);
    for (const file of Array.from(files)) {
      try {
        setUploadingCell({ rowId: target.rowId, colId: target.colId, pct: 8 });
        await api.uploadMediaChunked(
          target.rowId,
          file,
          (pct) => setUploadingCell({ rowId: target.rowId, colId: target.colId, pct }),
          target.colId === "__default_media__" ? "" : target.colId
        );
        onMediaChanged();
      } finally {
        setUploadingCell(null);
      }
    }
  }

  async function handleCellAttachLink(rowId: string, colId: string) {
    if (!mediaLinkUrl.trim()) return;
    await api.attachLink(
      rowId,
      mediaLinkUrl.trim(),
      mediaLinkLabel.trim() || undefined,
      undefined,
      colId === "__default_media__" ? "" : colId
    );
    setMediaLinkUrl("");
    setMediaLinkLabel("");
    setMediaPopover(null);
    onMediaChanged();
  }

  function renderMediaCell(row: RowItem, colId: string, items: Attachment[]) {
    const isPopoverOpen =
      mediaPopover?.rowId === row.id && mediaPopover?.colId === colId;
    const isUploading =
      uploadingCell?.rowId === row.id && uploadingCell?.colId === colId;

    return (
      <td key={colId} className="py-2 px-3 border-r border-[#EFEFEC] relative">
        <div className="flex flex-wrap items-center gap-1 min-h-[24px]">
          {items.slice(0, 2).map((att) => (
            <button
              key={att.id}
              type="button"
              onClick={() => onOpenRow(row.id)}
              title={`Open ${att.filename}`}
              className="inline-flex items-center gap-1 text-[11.5px] text-[#4D4C47] bg-[#F7F7F5] hover:bg-[#ECECE8] border border-[#E6E6E2] rounded px-1.5 py-0.5 max-w-[130px] cursor-pointer"
            >
              {att.media_type === "video" && <Video className="w-3 h-3 shrink-0 text-[#666560]" />}
              {att.media_type === "audio" && <Music className="w-3 h-3 shrink-0 text-[#666560]" />}
              {att.media_type === "image" && (
                <ImageIcon className="w-3 h-3 shrink-0 text-[#666560]" />
              )}
              {att.media_type === "file" && (
                <FileIcon className="w-3 h-3 shrink-0 text-[#666560]" />
              )}
              <span className="truncate">{att.filename}</span>
            </button>
          ))}
          {items.length > 2 && (
            <button
              type="button"
              onClick={() => onOpenRow(row.id)}
              className="text-[11px] text-[#8E8D89] hover:text-[#1F1F1D] cursor-pointer"
            >
              +{items.length - 2}
            </button>
          )}

          {isUploading ? (
            <span className="text-[11px] font-medium text-[#1D5FA7] bg-[#E8F2FC] px-2 py-0.5 rounded-full">
              Uploading {uploadingCell.pct}%
            </span>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMediaPopover(isPopoverOpen ? null : { rowId: row.id, colId });
                setMediaLinkUrl("");
                setMediaLinkLabel("");
              }}
              title="Upload video/audio/image or attach link"
              className={`inline-flex items-center gap-1 text-[11px] font-medium px-1.5 py-0.5 rounded border transition cursor-pointer whitespace-nowrap ${
                items.length === 0
                  ? "text-[#787774] border-dashed border-[#DCDCD8] hover:border-[#1F1F1D] hover:text-[#1F1F1D]"
                  : "opacity-0 group-hover:opacity-100 text-[#666560] bg-white border-[#E2E2DE] hover:border-[#1F1F1D]"
              }`}
            >
              <Plus className="w-3 h-3 shrink-0" />
              {items.length === 0 ? "Add media" : ""}
            </button>
          )}
        </div>

        {/* Inline Upload / Link Popover */}
        {isPopoverOpen && (
          <div
            onClick={(e) => e.stopPropagation()}
            className="absolute right-2 top-full mt-1 z-40 w-[280px] bg-white border border-[#E2E2DE] rounded-xl shadow-xl p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12px] font-semibold text-[#1F1F1D]">Attach Media</span>
              <button
                type="button"
                onClick={() => setMediaPopover(null)}
                className="text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <button
              type="button"
              onClick={() => triggerFilePicker(row.id, colId)}
              className="w-full flex items-center justify-center gap-1.5 py-2 px-3 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[12.5px] font-medium rounded-lg cursor-pointer"
            >
              <Upload className="w-3.5 h-3.5" /> Upload Video / Audio / Image
            </button>

            <div className="border-t border-[#EFEFEC] pt-2.5 space-y-1.5">
              <div className="text-[11px] font-medium text-[#787774] flex items-center gap-1">
                <Link2 className="w-3 h-3" /> Or paste a media URL / link:
              </div>
              <input
                value={mediaLinkUrl}
                onChange={(e) => setMediaLinkUrl(e.target.value)}
                placeholder="https://youtube.com/... or file URL"
                className="w-full text-[12px] border border-[#DCDCD8] rounded-md px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
              />
              <div className="flex items-center gap-1.5">
                <input
                  value={mediaLinkLabel}
                  onChange={(e) => setMediaLinkLabel(e.target.value)}
                  placeholder="Label (optional)"
                  className="flex-1 min-w-0 text-[12px] border border-[#DCDCD8] rounded-md px-2 py-1 focus:outline-none focus:border-[#1F1F1D]"
                />
                <button
                  type="button"
                  onClick={() => handleCellAttachLink(row.id, colId)}
                  className="px-2.5 py-1 bg-[#F3F3F0] hover:bg-[#E8E8E4] border border-[#DCDCD8] rounded-md text-[12px] font-medium text-[#1F1F1D] cursor-pointer"
                >
                  Attach
                </button>
              </div>
            </div>
          </div>
        )}
      </td>
    );
  }

  return (
    <div className="w-full overflow-x-auto pb-28">
      {/* Shared hidden file picker for inline cell uploads */}
      <input
        ref={cellFileRef}
        type="file"
        multiple
        accept="video/*,audio/*,image/*,.pdf,.doc,.docx,.txt,.md,.srt"
        onChange={(e) => {
          handleCellFileSelected(e.target.files);
          e.target.value = "";
        }}
        className="hidden"
      />

      <div className="w-max min-w-full border border-[#E8E8E5] rounded-xl bg-white">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="bg-[#FAFAF9] border-b border-[#E8E8E5] text-[12px] font-medium text-[#787774]">
              <th className="py-2.5 px-3.5 border-r border-[#EFEFEC] w-[26%] rounded-tl-xl">
                Title
              </th>
              {database.columns.map((col) => (
                <th
                  key={col.id}
                  onClick={onCustomizeTable}
                  title="Click to customize columns"
                  className="py-2.5 px-3 border-r border-[#EFEFEC] whitespace-nowrap hover:bg-[#F2F2EE] cursor-pointer transition"
                >
                  {col.name}
                </th>
              ))}
              {!hasCustomMediaCols && (
                <th className="py-2.5 px-3 border-r border-[#EFEFEC] whitespace-nowrap">Media</th>
              )}
              <th className="py-2.5 px-3 border-r border-[#EFEFEC] whitespace-nowrap">Updated</th>
              <th className="py-2 px-2 w-10 text-center relative rounded-tr-xl">
                <button
                  onClick={() => setAddingCol((v) => !v)}
                  title="Quick add column"
                  className="p-1 rounded hover:bg-[#ECECE8] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#EFEFEC] text-[13.5px]">
            {rows.map((row) => (
              <tr
                key={row.id}
                className="group hover:bg-[#FAFAF8] transition-colors align-middle"
              >
                {/* Title Cell with Notion Hover OPEN button */}
                <td className="py-2.5 px-3.5 border-r border-[#EFEFEC]">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      onClick={() => onOpenRow(row.id)}
                      className="flex items-center gap-2 min-w-0 text-left font-medium text-[#1F1F1D] hover:underline decoration-[#CFCFCA] cursor-pointer"
                    >
                      <IconGlyph name={row.icon} className="w-4 h-4 text-[#787774] shrink-0" />
                      <span className="truncate">{row.title}</span>
                    </button>
                    <button
                      onClick={() => onOpenRow(row.id)}
                      className="opacity-0 group-hover:opacity-100 shrink-0 text-[10.5px] font-semibold tracking-wider text-[#666560] bg-white hover:bg-[#F1F1EE] border border-[#E0E0DC] rounded px-1.5 py-0.5 transition cursor-pointer"
                    >
                      OPEN
                    </button>
                  </div>
                </td>

                {/* Dynamic Columns */}
                {database.columns.map((col) => {
                  if (col.type === "doc") {
                    return (
                      <td key={col.id} className="py-2 px-3 border-r border-[#EFEFEC]">
                        <DocCellPicker
                          row={row}
                          column={col}
                          onOpenDoc={onOpenDoc}
                          onUpdateProperty={(colId, val) =>
                            onUpdateRow(row.id, { properties: { [colId]: val } })
                          }
                        />
                      </td>
                    );
                  }

                  if (col.type === "media") {
                    const colAttachments = (row.attachments || []).filter(
                      (a) => a.column_id === col.id || (!a.column_id && col.id === database.columns.find((c) => c.type === "media")?.id)
                    );
                    return renderMediaCell(row, col.id, colAttachments);
                  }

                  const val = row.properties?.[col.id];
                  const isEditing =
                    editingCell?.rowId === row.id && editingCell?.colId === col.id;

                  if (col.type === "select") {
                    const strVal = typeof val === "string" ? val : "";
                    const opt = col.options?.find((o) => o.label === strVal);
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC]"
                        onClick={() => {
                          if (!isEditing) setEditingCell({ rowId: row.id, colId: col.id });
                        }}
                      >
                        {isEditing ? (
                          <select
                            autoFocus
                            value={strVal}
                            onBlur={() => setEditingCell(null)}
                            onChange={(e) => {
                              setEditingCell(null);
                              onUpdateRow(row.id, { properties: { [col.id]: e.target.value } });
                            }}
                            className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border cursor-pointer focus:outline-none whitespace-nowrap ${getPillStyle(
                              opt?.color
                            )}`}
                          >
                            <option value="">—</option>
                            {(col.options || []).map((o) => (
                              <option key={o.label} value={o.label}>
                                {o.label}
                              </option>
                            ))}
                          </select>
                        ) : strVal ? (
                          <span
                            className={`inline-block text-[12px] font-medium px-2.5 py-0.5 rounded-full border cursor-pointer whitespace-nowrap hover:brightness-95 transition ${getPillStyle(
                              opt?.color
                            )}`}
                          >
                            {strVal}
                          </span>
                        ) : (
                          <span className="text-[#C2C2BC] text-[12px] cursor-pointer">—</span>
                        )}
                      </td>
                    );
                  }

                  if (col.type === "multi_select") {
                    const selected = Array.isArray(val) ? (val as string[]) : [];
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC] relative"
                        onClick={() =>
                          setEditingCell(
                            isEditing ? null : { rowId: row.id, colId: col.id }
                          )
                        }
                      >
                        <div className="flex flex-wrap gap-1 cursor-pointer min-h-[22px] items-center">
                          {selected.length > 0 ? (
                            selected.map((label) => {
                              const opt = col.options?.find((o) => o.label === label);
                              return (
                                <span
                                  key={label}
                                  className={`text-[11.5px] font-medium px-2 py-0.5 rounded-full border whitespace-nowrap ${getPillStyle(
                                    opt?.color
                                  )}`}
                                >
                                  {label}
                                </span>
                              );
                            })
                          ) : (
                            <span className="text-[#C2C2BC] text-[12px]">—</span>
                          )}
                        </div>
                        {isEditing && (
                          <div
                            onClick={(e) => e.stopPropagation()}
                            className="absolute left-2 top-full mt-1 z-30 bg-white border border-[#E2E2DE] rounded-xl shadow-lg p-2 min-w-[180px] space-y-1"
                          >
                            {(col.options || []).map((o) => {
                              const active = selected.includes(o.label);
                              return (
                                <button
                                  key={o.label}
                                  type="button"
                                  onClick={() => toggleMultiSelect(row, col.id, o.label)}
                                  className={`w-full flex items-center justify-between px-2 py-1 rounded-md text-[12px] cursor-pointer ${
                                    active ? "bg-[#F3F3F0]" : "hover:bg-[#FAFAF8]"
                                  }`}
                                >
                                  <span
                                    className={`px-2 py-0.5 rounded-full border font-medium ${getPillStyle(
                                      o.color
                                    )}`}
                                  >
                                    {o.label}
                                  </span>
                                  {active && <span className="text-[11px] font-bold">✓</span>}
                                </button>
                              );
                            })}
                            <button
                              type="button"
                              onClick={() => setEditingCell(null)}
                              className="w-full text-center text-[11px] text-[#787774] hover:text-[#1F1F1D] pt-1 border-t border-[#EFEFEC] cursor-pointer"
                            >
                              Done
                            </button>
                          </div>
                        )}
                      </td>
                    );
                  }

                  if (col.type === "person") {
                    const strVal = typeof val === "string" ? val : "";
                    const isBot = /agent|bot|orca|ai/i.test(strVal);
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC]"
                        onClick={() => setEditingCell({ rowId: row.id, colId: col.id })}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            defaultValue={strVal}
                            onBlur={(e) => {
                              setEditingCell(null);
                              if (e.target.value !== strVal) {
                                onUpdateRow(row.id, { properties: { [col.id]: e.target.value } });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            }}
                            className="w-full text-[12.5px] bg-white border border-[#1F1F1D] rounded px-2 py-0.5 focus:outline-none"
                          />
                        ) : strVal ? (
                          <span className="inline-flex items-center gap-1.5 text-[12px] text-[#3B3A37] bg-[#F7F7F5] border border-[#E6E6E2] rounded-md px-2 py-0.5 cursor-text whitespace-nowrap">
                            {isBot ? (
                              <Bot className="w-3.5 h-3.5 text-[#55544F]" />
                            ) : (
                              <UserIcon className="w-3.5 h-3.5 text-[#787774]" />
                            )}
                            <span className="truncate max-w-[120px]">{strVal}</span>
                          </span>
                        ) : (
                          <span className="text-[#C2C2BC] text-[12px] cursor-text">—</span>
                        )}
                      </td>
                    );
                  }

                  if (col.type === "url") {
                    const strVal = typeof val === "string" ? val : "";
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC]"
                        onClick={() => {
                          if (!strVal) setEditingCell({ rowId: row.id, colId: col.id });
                        }}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            defaultValue={strVal}
                            placeholder="https://..."
                            onBlur={(e) => {
                              setEditingCell(null);
                              if (e.target.value !== strVal) {
                                onUpdateRow(row.id, { properties: { [col.id]: e.target.value } });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            }}
                            className="w-full text-[12.5px] bg-white border border-[#1F1F1D] rounded px-2 py-0.5 focus:outline-none"
                          />
                        ) : strVal ? (
                          <div className="flex items-center gap-1.5">
                            <a
                              href={strVal.startsWith("http") ? strVal : `https://${strVal}`}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[12.5px] text-[#4A4945] underline decoration-[#C9C9C4] hover:text-[#1F1F1D] truncate max-w-[140px] inline-flex items-center gap-1"
                            >
                              <span className="truncate">
                                {strVal.replace(/^https?:\/\/(www\.)?/, "")}
                              </span>
                              <ExternalLink className="w-3 h-3 shrink-0 text-[#9B9A97]" />
                            </a>
                            <button
                              onClick={() => setEditingCell({ rowId: row.id, colId: col.id })}
                              className="opacity-0 group-hover:opacity-100 text-[10px] text-[#9B9A97] hover:text-[#1F1F1D] cursor-pointer"
                            >
                              edit
                            </button>
                          </div>
                        ) : (
                          <span className="text-[#C2C2BC] text-[12px] cursor-text">—</span>
                        )}
                      </td>
                    );
                  }

                  if (col.type === "checkbox") {
                    const checked = Boolean(val);
                    return (
                      <td key={col.id} className="py-2 px-3 border-r border-[#EFEFEC]">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) =>
                            onUpdateRow(row.id, { properties: { [col.id]: e.target.checked } })
                          }
                          className="w-4 h-4 accent-[#1F1F1D] rounded cursor-pointer"
                        />
                      </td>
                    );
                  }

                  if (col.type === "date") {
                    const strVal = typeof val === "string" ? val : "";
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC]"
                        onClick={() => {
                          if (!isEditing) setEditingCell({ rowId: row.id, colId: col.id });
                        }}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            type="date"
                            value={strVal}
                            onBlur={() => setEditingCell(null)}
                            onChange={(e) => {
                              setEditingCell(null);
                              onUpdateRow(row.id, { properties: { [col.id]: e.target.value } });
                            }}
                            className="text-[12.5px] text-[#4A4945] bg-white border border-[#1F1F1D] rounded px-1.5 py-0.5 focus:outline-none cursor-pointer"
                          />
                        ) : (
                          <span className="text-[12.5px] text-[#4A4945] whitespace-nowrap cursor-pointer">
                            {strVal || <span className="text-[#C2C2BC]">—</span>}
                          </span>
                        )}
                      </td>
                    );
                  }

                  if (col.type === "number") {
                    const numStr = val !== undefined && val !== null ? String(val) : "";
                    return (
                      <td
                        key={col.id}
                        className="py-2 px-3 border-r border-[#EFEFEC]"
                        onClick={() => setEditingCell({ rowId: row.id, colId: col.id })}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            type="number"
                            defaultValue={numStr}
                            onBlur={(e) => {
                              setEditingCell(null);
                              if (e.target.value !== numStr) {
                                onUpdateRow(row.id, {
                                  properties: {
                                    [col.id]: e.target.value === "" ? "" : Number(e.target.value),
                                  },
                                });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                            }}
                            className="w-24 text-[13px] bg-white border border-[#1F1F1D] rounded px-2 py-0.5 focus:outline-none"
                          />
                        ) : (
                          <span className="text-[13px] font-mono text-[#3B3A37] cursor-text">
                            {numStr || <span className="text-[#C2C2BC] font-sans">—</span>}
                          </span>
                        )}
                      </td>
                    );
                  }

                  // Default text
                  const strVal = typeof val === "string" ? val : "";
                  return (
                    <td
                      key={col.id}
                      className="py-2 px-3 border-r border-[#EFEFEC]"
                      onClick={() => setEditingCell({ rowId: row.id, colId: col.id })}
                    >
                      {isEditing ? (
                        <input
                          autoFocus
                          defaultValue={strVal}
                          onBlur={(e) => {
                            setEditingCell(null);
                            if (e.target.value !== strVal) {
                              onUpdateRow(row.id, { properties: { [col.id]: e.target.value } });
                            }
                          }}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                          }}
                          className="w-full text-[13px] bg-white border border-[#1F1F1D] rounded px-2 py-0.5 focus:outline-none"
                        />
                      ) : (
                        <span className="text-[13px] text-[#3B3A37] truncate block max-w-[160px] cursor-text">
                          {strVal || <span className="text-[#C2C2BC]">—</span>}
                        </span>
                      )}
                    </td>
                  );
                })}

                {/* Built-in Media Column (shown automatically unless table defines its own media column(s)) */}
                {!hasCustomMediaCols &&
                  renderMediaCell(row, "__default_media__", row.attachments || [])}

                {/* Updated Timestamp */}
                <td className="py-2 px-3 border-r border-[#EFEFEC] text-[12.5px] text-[#787774] whitespace-nowrap">
                  {formatRelativeTime(row.updated_at)}
                </td>
                <td />
              </tr>
            ))}

            {/* Quick Inline Add Row */}
            <tr>
              <td colSpan={database.columns.length + (hasCustomMediaCols ? 3 : 4)} className="p-0">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    onCreateRow(quickTitle.trim() || "Untitled");
                    setQuickTitle("");
                  }}
                  className="flex items-center gap-2 px-3.5 py-2 text-[#787774] hover:bg-[#FAFAF8] rounded-b-xl"
                >
                  <Plus className="w-3.5 h-3.5 shrink-0" />
                  <input
                    type="text"
                    value={quickTitle}
                    onChange={(e) => setQuickTitle(e.target.value)}
                    placeholder="New item... (type title and press Enter)"
                    className="flex-1 text-[13px] bg-transparent focus:outline-none text-[#1F1F1D] placeholder:text-[#9B9A97]"
                  />
                </form>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Add Column Popover */}
      {addingCol && (
        <div className="mt-3 p-3.5 bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl flex flex-wrap items-center gap-2.5 max-w-[700px]">
          <span className="text-[12.5px] font-medium text-[#55544F]">Quick Add Column:</span>
          <input
            autoFocus
            value={newColName}
            onChange={(e) => setNewColName(e.target.value)}
            placeholder="e.g. Raw Footage, Thumbnail, Platform..."
            className="flex-1 min-w-[160px] text-[13px] bg-white border border-[#DCDCD8] rounded-md px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
          />
          <select
            value={newColType}
            onChange={(e) => setNewColType(e.target.value as ColumnType)}
            className="text-[13px] bg-white border border-[#DCDCD8] rounded-md px-2.5 py-1.5"
          >
            <option value="doc">Pages &amp; Docs (Script / Blog / Notes)</option>
            <option value="media">Files &amp; Media (Video / Audio / Image)</option>
            <option value="text">Text</option>
            <option value="select">Status / Select</option>
            <option value="multi_select">Multi-Select Tags</option>
            <option value="number">Number</option>
            <option value="person">Owner / Agent</option>
            <option value="url">URL / Link</option>
            <option value="date">Date</option>
            <option value="checkbox">Checkbox</option>
          </select>
          <button
            onClick={handleCreateColumn}
            className="px-3 py-1.5 bg-[#1F1F1D] text-white text-[12.5px] font-medium rounded-md hover:bg-[#333330] cursor-pointer"
          >
            Add
          </button>
          <button
            onClick={() => {
              setAddingCol(false);
              onCustomizeTable();
            }}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[12px] text-[#55544F] hover:text-[#1F1F1D] border border-[#E2E2DE] bg-white rounded-md cursor-pointer"
          >
            <SlidersHorizontal className="w-3 h-3" /> Full Studio
          </button>
          <button
            onClick={() => setAddingCol(false)}
            className="px-2 py-1.5 text-[12.5px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
