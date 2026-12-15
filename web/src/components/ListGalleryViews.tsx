import { Bot, Image as ImageIcon, Music, Plus, User as UserIcon, Video } from "lucide-react";
import { formatRelativeTime, getPillStyle, type Database, type RowItem } from "../lib/types";
import { IconGlyph } from "./IconGlyph";

export function ListView({
  database,
  rows,
  onOpenRow,
  onCreateRow,
}: {
  database: Database;
  rows: RowItem[];
  onOpenRow: (rowId: string) => void;
  onCreateRow: () => void;
}) {
  const statusCol = database.columns.find((c) => c.id === "status" && c.type === "select");

  return (
    <div className="border border-[#E8E8E5] rounded-xl overflow-hidden bg-white divide-y divide-[#EFEFEC]">
      {rows.map((row) => {
        const statusVal = typeof row.properties?.status === "string" ? row.properties.status : "";
        const opt = statusCol?.options?.find((o) => o.label === statusVal);
        const owner = typeof row.properties?.owner === "string" ? row.properties.owner : "";
        const isBot = /agent|bot|orca|ai/i.test(owner);
        const attCount = row.attachments?.length || 0;

        return (
          <div
            key={row.id}
            onClick={() => onOpenRow(row.id)}
            className="flex items-center justify-between gap-4 px-4 py-2.5 hover:bg-[#FAFAF8] cursor-pointer transition"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <IconGlyph name={row.icon} className="w-4 h-4 text-[#787774] shrink-0" />
              <span className="text-[14px] font-medium text-[#1F1F1D] truncate">{row.title}</span>
              {attCount > 0 && (
                <span className="text-[11px] text-[#787774] bg-[#F5F5F2] border border-[#E8E8E4] rounded px-1.5 py-0.2 shrink-0">
                  {attCount} media
                </span>
              )}
            </div>

            <div className="flex items-center gap-3 shrink-0">
              {owner && (
                <span className="hidden sm:inline-flex items-center gap-1 text-[12px] text-[#666560]">
                  {isBot ? <Bot className="w-3.5 h-3.5" /> : <UserIcon className="w-3.5 h-3.5" />}
                  {owner}
                </span>
              )}
              {statusVal && (
                <span
                  className={`text-[11.5px] font-medium px-2.5 py-0.5 rounded-full border ${getPillStyle(
                    opt?.color
                  )}`}
                >
                  {statusVal}
                </span>
              )}
              <span className="text-[12px] text-[#9B9A97] w-[72px] text-right">
                {formatRelativeTime(row.updated_at)}
              </span>
            </div>
          </div>
        );
      })}
      <button
        onClick={onCreateRow}
        className="w-full flex items-center gap-2 px-4 py-2.5 text-[13px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#FAFAF8] cursor-pointer"
      >
        <Plus className="w-4 h-4" />
        <span>New page</span>
      </button>
    </div>
  );
}

export function GalleryView({
  database,
  rows,
  onOpenRow,
  onCreateRow,
}: {
  database: Database;
  rows: RowItem[];
  onOpenRow: (rowId: string) => void;
  onCreateRow: () => void;
}) {
  const statusCol = database.columns.find((c) => c.id === "status" && c.type === "select");

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
      {rows.map((row) => {
        const statusVal = typeof row.properties?.status === "string" ? row.properties.status : "";
        const opt = statusCol?.options?.find((o) => o.label === statusVal);
        const img = row.attachments?.find((a) => a.media_type === "image");
        const vid = row.attachments?.find((a) => a.media_type === "video");
        const aud = row.attachments?.find((a) => a.media_type === "audio");
        const snippet = row.blocks?.find((b) => b.text)?.text || "";

        return (
          <div
            key={row.id}
            onClick={() => onOpenRow(row.id)}
            className="bg-white border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl overflow-hidden cursor-pointer transition flex flex-col"
          >
            <div className="h-[156px] bg-[#F7F7F5] border-b border-[#EFEFEC] flex items-center justify-center overflow-hidden relative">
              {img ? (
                <img src={img.url} alt={img.filename} className="w-full h-full object-cover" />
              ) : vid ? (
                <>
                  <video
                    src={vid.url}
                    muted
                    preload="metadata"
                    className="w-full h-full object-cover"
                  />
                  <span className="absolute bottom-2 right-2 bg-black/75 text-white text-[10.5px] font-medium px-2 py-0.5 rounded flex items-center gap-1">
                    <Video className="w-3 h-3" /> Video
                  </span>
                </>
              ) : aud ? (
                <div className="flex flex-col items-center gap-1.5 text-[#787774]">
                  <Music className="w-7 h-7" />
                  <span className="text-[12px] max-w-[200px] truncate">{aud.filename}</span>
                </div>
              ) : (
                <div className="px-5 text-[12.5px] text-[#787774] line-clamp-4 leading-relaxed">
                  {snippet || (
                    <span className="flex flex-col items-center gap-1 text-[#B0AFA9]">
                      <ImageIcon className="w-6 h-6" />
                      No media yet
                    </span>
                  )}
                </div>
              )}
            </div>

            <div className="p-3.5 flex-1 flex flex-col justify-between gap-2.5">
              <div className="text-[14px] font-medium text-[#1F1F1D] leading-snug line-clamp-2">
                {row.title}
              </div>
              <div className="flex items-center justify-between gap-2">
                {statusVal ? (
                  <span
                    className={`text-[11px] font-medium px-2 py-0.5 rounded-full border ${getPillStyle(
                      opt?.color
                    )}`}
                  >
                    {statusVal}
                  </span>
                ) : (
                  <span />
                )}
                <span className="text-[11.5px] text-[#9B9A97]">
                  {formatRelativeTime(row.updated_at)}
                </span>
              </div>
            </div>
          </div>
        );
      })}

      <button
        onClick={onCreateRow}
        className="h-[234px] border border-dashed border-[#DCDCD8] hover:border-[#9B9A97] rounded-xl flex flex-col items-center justify-center gap-1.5 text-[#787774] hover:text-[#1F1F1D] hover:bg-[#FAFAF8] transition cursor-pointer"
      >
        <Plus className="w-5 h-5" />
        <span className="text-[13px] font-medium">New Page</span>
      </button>
    </div>
  );
}
