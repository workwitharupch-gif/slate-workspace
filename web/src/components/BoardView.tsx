import { useState } from "react";
import { Bot, FileText, Image as ImageIcon, Link2, Music, Plus, User as UserIcon, Video } from "lucide-react";
import {
  getPillStyle,
  OPTION_COLORS,
  type Database,
  type RowItem,
  type ViewDef,
} from "../lib/types";

export function BoardView({
  database,
  view,
  rows,
  onOpenRow,
  onCreateRowInGroup,
  onMoveRowToGroup,
  onAddStageOption,
  onChangeGroupBy,
}: {
  database: Database;
  view: ViewDef;
  rows: RowItem[];
  onOpenRow: (rowId: string) => void;
  onCreateRowInGroup: (groupColId: string, groupValue: string) => void;
  onMoveRowToGroup: (rowId: string, groupColId: string, groupValue: string) => void;
  onAddStageOption: (colId: string, label: string, color: (typeof OPTION_COLORS)[number]) => void;
  onChangeGroupBy: (colId: string) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [addingStage, setAddingStage] = useState(false);
  const [stageName, setStageName] = useState("");

  const selectCols = database.columns.filter((c) => c.type === "select");
  const selectCol =
    selectCols.find((c) => c.id === view.groupBy) ||
    selectCols.find((c) => c.id === "status") ||
    selectCols[0];

  if (!selectCol) {
    return (
      <div className="p-8 border border-[#E8E8E5] rounded-xl text-center text-[14px] text-[#787774]">
        Add a <strong>Status / Select</strong> column in <strong>Customize Table</strong> to group
        items on a Kanban Board.
      </div>
    );
  }

  const groups = selectCol.options || [];
  const validLabels = new Set(groups.map((g) => g.label));
  const uncategorized = rows.filter(
    (r) => !validLabels.has(String(r.properties?.[selectCol.id] || ""))
  );

  function renderCard(row: RowItem) {
    const owner = typeof row.properties?.owner === "string" ? row.properties.owner : "";
    const link = typeof row.properties?.link === "string" ? row.properties.link : "";
    const isBot = /agent|bot|orca|ai/i.test(owner);
    const previewImg = row.attachments?.find((a) => a.media_type === "image");
    const previewVid = row.attachments?.find((a) => a.media_type === "video");
    const hasVideo = row.attachments?.some((a) => a.media_type === "video");
    const hasAudio = row.attachments?.some((a) => a.media_type === "audio");
    const hasImg = row.attachments?.some((a) => a.media_type === "image");
    const hasLinkedDoc = database.columns.some(
      (c) => c.type === "doc" && Array.isArray(row.properties?.[c.id]) && (row.properties[c.id] as string[]).length > 0
    );

    return (
      <div
        key={row.id}
        draggable
        onDragStart={(e) => {
          setDraggingId(row.id);
          e.dataTransfer.setData("text/plain", row.id);
        }}
        onDragEnd={() => {
          setDraggingId(null);
          setDragOverCol(null);
        }}
        onClick={() => onOpenRow(row.id)}
        className="bg-white border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-lg shadow-[0_1px_2px_rgba(0,0,0,0.03)] overflow-hidden cursor-pointer transition group"
      >
        {previewImg && (
          <div className="h-[118px] bg-[#F2F2EF] overflow-hidden border-b border-[#EFEFEC]">
            <img
              src={previewImg.url}
              alt={previewImg.filename}
              className="w-full h-full object-cover"
            />
          </div>
        )}
        {!previewImg && previewVid && (
          <div className="h-[118px] bg-[#181817] relative overflow-hidden border-b border-[#EFEFEC]">
            <video
              src={previewVid.url}
              muted
              preload="metadata"
              className="w-full h-full object-cover opacity-90"
            />
            <span className="absolute bottom-1.5 right-1.5 bg-black/75 text-white text-[10px] font-medium px-1.5 py-0.5 rounded">
              VIDEO
            </span>
          </div>
        )}

        <div className="p-3">
          <div className="text-[13.5px] font-medium text-[#1F1F1D] leading-snug mb-2">
            {row.title}
          </div>

          <div className="flex items-center justify-between gap-2">
            {owner ? (
              <span className="inline-flex items-center gap-1 text-[11.5px] text-[#55544F] bg-[#F7F7F5] border border-[#EAEAE6] rounded px-1.5 py-0.5 truncate max-w-[140px]">
                {isBot ? (
                  <Bot className="w-3 h-3 shrink-0" />
                ) : (
                  <UserIcon className="w-3 h-3 shrink-0" />
                )}
                <span className="truncate">{owner}</span>
              </span>
            ) : (
              <span />
            )}

            <div className="flex items-center gap-1.5 text-[#8E8D89]">
              {hasLinkedDoc && <FileText className="w-3.5 h-3.5" />}
              {hasVideo && <Video className="w-3.5 h-3.5" />}
              {hasAudio && <Music className="w-3.5 h-3.5" />}
              {hasImg && <ImageIcon className="w-3.5 h-3.5" />}
              {link && <Link2 className="w-3.5 h-3.5" />}
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Group-By selector when multiple Select columns exist */}
      {selectCols.length > 1 && (
        <div className="flex items-center gap-2 text-[12.5px] text-[#787774]">
          <span>Grouped by:</span>
          <select
            value={selectCol.id}
            onChange={(e) => onChangeGroupBy(e.target.value)}
            className="text-[12.5px] font-medium text-[#1F1F1D] bg-[#F7F7F5] border border-[#E4E4E0] rounded-md px-2 py-1 cursor-pointer focus:outline-none"
          >
            {selectCols.map((sc) => (
              <option key={sc.id} value={sc.id}>
                {sc.name}
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="flex gap-4 overflow-x-auto pb-6 items-start">
        {groups.map((opt) => {
          const colRows = rows.filter((r) => String(r.properties?.[selectCol.id] || "") === opt.label);
          const isOver = dragOverCol === opt.label;
          return (
            <div
              key={opt.label}
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverCol(opt.label);
              }}
              onDragLeave={() => setDragOverCol((cur) => (cur === opt.label ? null : cur))}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverCol(null);
                const rowId = e.dataTransfer.getData("text/plain") || draggingId;
                if (rowId) onMoveRowToGroup(rowId, selectCol.id, opt.label);
                setDraggingId(null);
              }}
              className={`w-[272px] shrink-0 rounded-xl p-2.5 transition-colors border ${
                isOver ? "bg-[#F0F4FA] border-[#B8D4F4]" : "bg-[#F7F7F5] border-transparent"
              }`}
            >
              {/* Column Header */}
              <div className="flex items-center justify-between px-1 mb-2.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border whitespace-nowrap ${getPillStyle(
                      opt.color
                    )}`}
                  >
                    {opt.label}
                  </span>
                  <span className="text-[12px] text-[#8E8D89] font-medium">{colRows.length}</span>
                </div>
                <button
                  onClick={() => onCreateRowInGroup(selectCol.id, opt.label)}
                  title={`New in ${opt.label}`}
                  className="p-1 rounded hover:bg-[#E8E8E4] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="space-y-2.5">{colRows.map(renderCard)}</div>

              <button
                onClick={() => onCreateRowInGroup(selectCol.id, opt.label)}
                className="mt-2 w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[12.5px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#EAEAE6] transition cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>New</span>
              </button>
            </div>
          );
        })}

        {/* Uncategorized safety column so no item ever disappears */}
        {uncategorized.length > 0 && (
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverCol("__none__");
            }}
            onDragLeave={() => setDragOverCol((cur) => (cur === "__none__" ? null : cur))}
            onDrop={(e) => {
              e.preventDefault();
              setDragOverCol(null);
              const rowId = e.dataTransfer.getData("text/plain") || draggingId;
              if (rowId) onMoveRowToGroup(rowId, selectCol.id, "");
              setDraggingId(null);
            }}
            className="w-[272px] shrink-0 rounded-xl p-2.5 bg-[#FAFAF9] border border-dashed border-[#E2E2DE]"
          >
            <div className="flex items-center gap-2 px-1 mb-2.5">
              <span className="text-[12px] font-medium text-[#787774]">
                No {selectCol.name}
              </span>
              <span className="text-[12px] text-[#9B9A97]">{uncategorized.length}</span>
            </div>
            <div className="space-y-2.5">{uncategorized.map(renderCard)}</div>
          </div>
        )}

        {/* Inline + Add Stage column */}
        <div className="w-[240px] shrink-0">
          {addingStage ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!stageName.trim()) return;
                const nextColor = OPTION_COLORS[groups.length % OPTION_COLORS.length];
                onAddStageOption(selectCol.id, stageName.trim(), nextColor);
                setStageName("");
                setAddingStage(false);
              }}
              className="bg-[#F7F7F5] border border-[#E2E2DE] rounded-xl p-3 space-y-2"
            >
              <input
                autoFocus
                value={stageName}
                onChange={(e) => setStageName(e.target.value)}
                placeholder={`New ${selectCol.name} stage...`}
                className="w-full text-[13px] bg-white border border-[#DCDCD8] rounded-lg px-2.5 py-1.5 focus:outline-none focus:border-[#1F1F1D]"
              />
              <div className="flex items-center gap-1.5">
                <button
                  type="submit"
                  className="px-3 py-1 bg-[#1F1F1D] text-white text-[12px] font-medium rounded-md cursor-pointer"
                >
                  Add Stage
                </button>
                <button
                  type="button"
                  onClick={() => setAddingStage(false)}
                  className="px-2 py-1 text-[12px] text-[#787774] hover:text-[#1F1F1D] cursor-pointer"
                >
                  Cancel
                </button>
              </div>
            </form>
          ) : (
            <button
              onClick={() => setAddingStage(true)}
              className="w-full flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl border border-dashed border-[#DCDCD8] hover:border-[#9B9A97] text-[13px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#FAFAF8] transition cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              <span>Add {selectCol.name} Stage</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
