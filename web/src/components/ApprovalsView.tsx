import { useEffect, useState } from "react";
import { Bot, Check, CheckCircle2, Clock, MessageSquare, RotateCcw, Video } from "lucide-react";
import { api } from "../lib/api";
import { formatRelativeTime, type RowItem } from "../lib/types";

export function ApprovalsView({
  onOpenRow,
  onChanged,
}: {
  onOpenRow: (rowId: string, databaseId: string) => void;
  onChanged: () => void;
}) {
  const [items, setItems] = useState<RowItem[]>([]);
  const [filter, setFilter] = useState<"needs_approval" | "all" | "approved" | "changes_requested">(
    "needs_approval"
  );
  const [loading, setLoading] = useState(true);

  async function load() {
    setLoading(true);
    try {
      const res = await api.listApprovals();
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function quickApprove(rowId: string) {
    await api.reviewRow(rowId, "approved", "Approved from Approvals queue.");
    await load();
    onChanged();
  }

  const filtered =
    filter === "all" ? items : items.filter((i) => i.approval_status === filter);

  return (
    <div className="max-w-[920px] mx-auto px-8 py-8">
      <div className="mb-6">
        <h1 className="text-[26px] font-bold tracking-tight text-[#1F1F1D]">Approvals</h1>
        <p className="text-[14px] text-[#787774] mt-1">
          Review scripts, videos, and tasks submitted by Orca and your AI agents.
        </p>
      </div>

      {/* Filter Tabs */}
      <div className="flex items-center gap-1 border-b border-[#E8E8E5] mb-6">
        {(
          [
            ["needs_approval", "Needs Approval"],
            ["changes_requested", "Changes Requested"],
            ["approved", "Approved"],
            ["all", "All Activity"],
          ] as const
        ).map(([key, label]) => {
          const count =
            key === "all"
              ? items.length
              : items.filter((i) => i.approval_status === key).length;
          const active = filter === key;
          return (
            <button
              key={key}
              onClick={() => setFilter(key)}
              className={`px-3.5 py-2 text-[13.5px] font-medium border-b-2 -mb-px transition cursor-pointer flex items-center gap-2 ${
                active
                  ? "border-[#1F1F1D] text-[#1F1F1D]"
                  : "border-transparent text-[#787774] hover:text-[#1F1F1D]"
              }`}
            >
              <span>{label}</span>
              <span className="text-[11.5px] text-[#8E8D89] bg-[#F3F3F0] px-1.5 py-0.2 rounded-full">
                {count}
              </span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-12 text-center text-[14px] text-[#9B9A97]">Loading approvals...</div>
      ) : filtered.length === 0 ? (
        <div className="border border-[#E8E8E5] rounded-xl p-12 text-center bg-[#FAFAF9]">
          <CheckCircle2 className="w-8 h-8 text-[#9B9A97] mx-auto mb-2" />
          <div className="text-[15px] font-medium text-[#1F1F1D]">All caught up</div>
          <p className="text-[13px] text-[#787774] mt-1">
            Items submitted by Orca or marked "Needs Approval" will show up right here.
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((item) => (
            <div
              key={item.id}
              onClick={() => onOpenRow(item.id, item.database_id)}
              className="bg-white border border-[#E8E8E5] hover:border-[#CFCFCA] rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 cursor-pointer transition"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex items-center gap-2 text-[12px] text-[#787774]">
                  <span className="font-medium text-[#55544F]">{item.database_title}</span>
                  <span>·</span>
                  <span className="inline-flex items-center gap-1">
                    <Bot className="w-3.5 h-3.5" />
                    {String(item.properties?.owner || item.created_by)}
                  </span>
                  <span>·</span>
                  <span>{formatRelativeTime(item.updated_at)}</span>
                </div>

                <div className="text-[15px] font-semibold text-[#1F1F1D]">{item.title}</div>

                <div className="flex items-center gap-3 text-[12px] text-[#787774]">
                  {item.approval_status === "needs_approval" && (
                    <span className="inline-flex items-center gap-1 bg-[#FEF6E0] text-[#9A6300] border border-[#F6E2AC] rounded-full px-2 py-0.5 font-medium">
                      <Clock className="w-3 h-3" /> Needs Approval
                    </span>
                  )}
                  {item.approval_status === "approved" && (
                    <span className="inline-flex items-center gap-1 bg-[#E6F6EC] text-[#1D7442] border border-[#BCE6CB] rounded-full px-2 py-0.5 font-medium">
                      <Check className="w-3 h-3" /> Approved
                    </span>
                  )}
                  {item.approval_status === "changes_requested" && (
                    <span className="inline-flex items-center gap-1 bg-[#FDECEC] text-[#B42318] border border-[#F7C6C6] rounded-full px-2 py-0.5 font-medium">
                      <RotateCcw className="w-3 h-3" /> Changes Requested
                    </span>
                  )}
                  {item.attachments?.length > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <Video className="w-3.5 h-3.5" /> {item.attachments.length} media
                    </span>
                  )}
                  {(item.comments_count || 0) > 0 && (
                    <span className="inline-flex items-center gap-1">
                      <MessageSquare className="w-3.5 h-3.5" /> {item.comments_count} notes
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenRow(item.id, item.database_id);
                  }}
                  className="px-3 py-1.5 text-[12.5px] font-medium text-[#55544F] bg-[#F7F7F5] hover:bg-[#ECECE8] border border-[#E4E4E0] rounded-lg cursor-pointer"
                >
                  Review Page
                </button>
                {item.approval_status !== "approved" && (
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      quickApprove(item.id);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12.5px] font-medium text-white bg-[#1B6B46] hover:bg-[#155638] rounded-lg cursor-pointer"
                  >
                    <Check className="w-3.5 h-3.5" /> Approve
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
