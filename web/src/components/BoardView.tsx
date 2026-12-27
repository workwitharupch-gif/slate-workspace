import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Bot,
  FileText,
  Image as ImageIcon,
  Link2,
  Loader2,
  Music,
  Plus,
  RefreshCw,
  User as UserIcon,
  Video,
} from "lucide-react";
import { api } from "../lib/api";
import {
  getPillStyle,
  OPTION_COLORS,
  type Database,
  type RowItem,
  type ViewDef,
} from "../lib/types";

interface GroupBucket {
  total: number;
  rows: RowItem[];
  has_more: boolean;
  next_offset: number | null;
}

function ColumnLazySentinel({
  hasMore,
  loading,
  loadedCount,
  totalCount,
  onLoadMore,
}: {
  hasMore: boolean;
  loading: boolean;
  loadedCount: number;
  totalCount: number;
  onLoadMore: () => void;
}) {
  const ref = useRef<HTMLDivElement | null>(null);
  const onLoadMoreRef = useRef(onLoadMore);
  onLoadMoreRef.current = onLoadMore;

  useEffect(() => {
    if (!hasMore || loading) return;
    const el = ref.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          onLoadMoreRef.current();
        }
      },
      { rootMargin: "120px" }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadedCount]);

  if (!hasMore) return null;

  return (
    <div ref={ref} className="pt-2 pb-1 flex justify-center">
      <button
        type="button"
        disabled={loading}
        onClick={onLoadMore}
        className="w-full flex items-center justify-center gap-1.5 py-1.5 px-2 text-[11.5px] font-medium text-[#787774] hover:text-[#1F1F1D] hover:bg-[#EAEAE6] rounded-md transition cursor-pointer disabled:opacity-60"
      >
        {loading ? (
          <>
            <Loader2 className="w-3 h-3 animate-spin" />
            <span>Loading more...</span>
          </>
        ) : (
          <span>
            Load more ({loadedCount.toLocaleString()} of {totalCount.toLocaleString()})
          </span>
        )}
      </button>
    </div>
  );
}

export function BoardView({
  database,
  view,
  searchQuery,
  filterCol,
  filterVal,
  sort,
  refreshTick,
  onTotalChange,
  onOpenRow,
  onCreateRowInGroup,
  onMoveRowToGroup,
  onAddStageOption,
  onChangeGroupBy,
}: {
  database: Database;
  view: ViewDef;
  searchQuery: string;
  filterCol?: string;
  filterVal?: string;
  sort: "position" | "title_asc";
  refreshTick: number;
  onTotalChange?: (total: number) => void;
  onOpenRow: (rowId: string) => void;
  onCreateRowInGroup: (groupColId: string, groupValue: string) => void;
  onMoveRowToGroup: (rowId: string, groupColId: string, groupValue: string) => Promise<void> | void;
  onAddStageOption: (colId: string, label: string, color: (typeof OPTION_COLORS)[number]) => void;
  onChangeGroupBy: (colId: string) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [draggingFromGroup, setDraggingFromGroup] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<string | null>(null);
  const [addingStage, setAddingStage] = useState(false);
  const [stageName, setStageName] = useState("");

  const [groupsMap, setGroupsMap] = useState<Record<string, GroupBucket>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadingCols, setLoadingCols] = useState<Record<string, boolean>>({});
  const fetchSeqRef = useRef(0);
  const loadingColsRef = useRef<Record<string, boolean>>({});

  const selectCols = useMemo(
    () => database.columns.filter((c) => c.type === "select"),
    [database.columns]
  );
  const selectCol =
    selectCols.find((c) => c.id === view.groupBy) ||
    selectCols.find((c) => c.id === "status") ||
    selectCols[0];

  const loadGroupedBoard = useCallback(async () => {
    if (!selectCol) return;
    const seq = ++fetchSeqRef.current;
    setLoading(true);
    setError(null);
    setGroupsMap({});
    try {
      const res = await api.listGroupedRows(database.id, selectCol.id, {
        per_group_limit: 25,
        q: searchQuery,
        filter_col: filterVal ? filterCol : undefined,
        filter_val: filterVal || undefined,
        sort,
      });
      if (seq !== fetchSeqRef.current) return;
      setGroupsMap(res.groups || {});
      onTotalChange?.(res.total || 0);
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      setError(err instanceof Error ? err.message : "Failed to load board");
      setGroupsMap({});
      onTotalChange?.(0);
    } finally {
      if (seq === fetchSeqRef.current) setLoading(false);
    }
  }, [database.id, selectCol?.id, searchQuery, filterCol, filterVal, sort, onTotalChange]);

  useEffect(() => {
    loadGroupedBoard();
  }, [loadGroupedBoard, refreshTick]);

  const loadMoreInColumn = useCallback(
    async (colKey: string) => {
      if (!selectCol) return;
      if (loadingColsRef.current[colKey]) return;
      const bucket = groupsMap[colKey];
      if (!bucket || !bucket.has_more) return;

      const seq = fetchSeqRef.current;
      loadingColsRef.current[colKey] = true;
      setLoadingCols((prev) => ({ ...prev, [colKey]: true }));

      try {
        const res = await api.listRows(database.id, {
          limit: 25,
          offset: bucket.rows.length,
          q: searchQuery,
          filter_col: selectCol.id,
          filter_val: colKey === "" ? "__EMPTY__" : colKey,
          filter_col2: filterVal && filterCol !== selectCol.id ? filterCol : undefined,
          filter_val2: filterVal && filterCol !== selectCol.id ? filterVal : undefined,
          sort,
        });
        if (seq !== fetchSeqRef.current) return;
        setGroupsMap((prev) => {
          const cur = prev[colKey];
          if (!cur) return prev;
          const seen = new Set(cur.rows.map((r) => r.id));
          const appended = [...cur.rows];
          for (const r of res.rows || []) {
            if (!seen.has(r.id)) {
              seen.add(r.id);
              appended.push(r);
            }
          }
          const nextTotal = typeof res.total === "number" ? res.total : cur.total;
          const hasMore = appended.length < nextTotal && (res.rows || []).length > 0;
          return {
            ...prev,
            [colKey]: {
              total: nextTotal,
              rows: appended,
              has_more: hasMore,
              next_offset: hasMore ? appended.length : null,
            },
          };
        });
      } catch {
        // leave current cards intact; user can click Load more to retry
      } finally {
        loadingColsRef.current[colKey] = false;
        setLoadingCols((prev) => ({ ...prev, [colKey]: false }));
      }
    },
    [database.id, selectCol, groupsMap, searchQuery, filterCol, filterVal, sort]
  );

  if (!selectCol) {
    return (
      <div className="p-8 border border-[#E8E8E5] rounded-xl text-center text-[14px] text-[#787774]">
        Add a <strong>Status / Select</strong> column in <strong>Customize Table</strong> to group
        items on a Kanban Board.
      </div>
    );
  }

  const definedOptions = selectCol.options || [];
  const definedLabels = new Set(definedOptions.map((g) => g.label));

  // Any extra values present in DB outside selectCol.options (e.g. uncategorized "" or ad-hoc labels)
  const extraKeys = Object.keys(groupsMap).filter(
    (k) => !definedLabels.has(k) && (groupsMap[k]?.total || 0) > 0
  );

  async function handleDropIntoGroup(rowId: string, targetGroup: string) {
    if (!selectCol) return;
    const sourceGroup = draggingFromGroup;
    if (sourceGroup === targetGroup) return;

    // Optimistically move card between columns for instant feedback
    setGroupsMap((prev) => {
      let movedRow: RowItem | null = null;
      const next: Record<string, GroupBucket> = {};
      for (const [k, b] of Object.entries(prev)) {
        const found = b.rows.find((r) => r.id === rowId);
        if (found) {
          movedRow = {
            ...found,
            properties: { ...found.properties, [selectCol.id]: targetGroup },
          };
          next[k] = {
            ...b,
            total: Math.max(0, b.total - 1),
            rows: b.rows.filter((r) => r.id !== rowId),
          };
        } else {
          next[k] = b;
        }
      }
      if (movedRow) {
        const tgt = next[targetGroup] || { total: 0, rows: [], has_more: false, next_offset: null };
        next[targetGroup] = {
          ...tgt,
          total: tgt.total + 1,
          rows: [movedRow, ...tgt.rows],
        };
      }
      return next;
    });

    await onMoveRowToGroup(rowId, selectCol.id, targetGroup);
  }

  function renderCard(row: RowItem, colKey: string) {
    const owner = typeof row.properties?.owner === "string" ? row.properties.owner : "";
    const link = typeof row.properties?.link === "string" ? row.properties.link : "";
    const isBot = /agent|bot|orca|ai/i.test(owner);
    const previewImg = row.attachments?.find((a) => a.media_type === "image");
    const previewVid = row.attachments?.find((a) => a.media_type === "video");
    const hasVideo = row.attachments?.some((a) => a.media_type === "video");
    const hasAudio = row.attachments?.some((a) => a.media_type === "audio");
    const hasImg = row.attachments?.some((a) => a.media_type === "image");
    const hasLinkedDoc = database.columns.some(
      (c) =>
        c.type === "doc" &&
        Array.isArray(row.properties?.[c.id]) &&
        (row.properties[c.id] as string[]).length > 0
    );

    return (
      <div
        key={row.id}
        draggable
        onDragStart={(e) => {
          setDraggingId(row.id);
          setDraggingFromGroup(colKey);
          e.dataTransfer.setData("text/plain", row.id);
        }}
        onDragEnd={() => {
          setDraggingId(null);
          setDraggingFromGroup(null);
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
              loading="lazy"
              className="w-full h-full object-cover object-top"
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

          {row.match_source === "body" && (
            <div className="mb-1.5">
              <span className="text-[10.5px] text-[#787774] bg-[#F3F3F0] border border-[#E6E6E2] rounded px-1.5 py-0.5">
                Matched in body
              </span>
            </div>
          )}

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

      {error && (
        <div className="p-4 bg-[#FDECEC] border border-[#F7C6C6] rounded-xl flex items-center justify-between gap-3 text-[13px] text-[#B42318]">
          <div className="flex items-center gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span className="font-medium">Failed to load board:</span>
            <span className="truncate">{error}</span>
          </div>
          <button
            onClick={loadGroupedBoard}
            className="inline-flex items-center gap-1.5 px-3 py-1 bg-white hover:bg-[#FFF5F5] border border-[#F2B8B5] rounded-lg text-[12.5px] font-medium text-[#B42318] cursor-pointer shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="py-16 flex items-center justify-center gap-2 text-[13.5px] text-[#787774] border border-[#E8E8E5] rounded-xl bg-[#FAFAF9]">
          <Loader2 className="w-4 h-4 animate-spin" />
          <span>Loading {selectCol.name} board...</span>
        </div>
      ) : !error ? (
        <div className="flex gap-4 overflow-x-auto pb-6 items-start">
          {definedOptions.map((opt) => {
            const bucket = groupsMap[opt.label] || {
              total: 0,
              rows: [],
              has_more: false,
              next_offset: null,
            };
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
                  if (rowId) handleDropIntoGroup(rowId, opt.label);
                  setDraggingId(null);
                  setDraggingFromGroup(null);
                }}
                className={`w-[296px] shrink-0 rounded-xl p-2.5 transition-colors border flex flex-col ${
                  isOver ? "bg-[#F0F4FA] border-[#B8D4F4]" : "bg-[#F7F7F5] border-transparent"
                }`}
              >
                {/* Column Header with True Server Total */}
                <div className="flex items-center justify-between px-1 mb-2.5 shrink-0">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className={`text-[12px] font-medium px-2.5 py-0.5 rounded-full border truncate max-w-[204px] ${getPillStyle(
                        opt.color
                      )}`}
                      title={opt.label}
                    >
                      {opt.label}
                    </span>
                    <span className="text-[12px] text-[#8E8D89] font-medium tabular-nums shrink-0">
                      {bucket.total.toLocaleString()}
                    </span>
                  </div>
                  <button
                    onClick={() => onCreateRowInGroup(selectCol.id, opt.label)}
                    title={`New in ${opt.label}`}
                    className="p-1 rounded hover:bg-[#E8E8E4] text-[#787774] hover:text-[#1F1F1D] cursor-pointer shrink-0"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>

                {/* Independently Scrollable Per-Column Card List */}
                <div className="space-y-2.5 max-h-[calc(100vh-270px)] overflow-y-auto pr-0.5">
                  {bucket.rows.map((r) => renderCard(r, opt.label))}
                  <ColumnLazySentinel
                    hasMore={bucket.has_more}
                    loading={Boolean(loadingCols[opt.label])}
                    loadedCount={bucket.rows.length}
                    totalCount={bucket.total}
                    onLoadMore={() => loadMoreInColumn(opt.label)}
                  />
                </div>

                <button
                  onClick={() => onCreateRowInGroup(selectCol.id, opt.label)}
                  className="mt-2 w-full flex items-center gap-1.5 px-2 py-1.5 rounded-md text-[12.5px] text-[#787774] hover:text-[#1F1F1D] hover:bg-[#EAEAE6] transition cursor-pointer shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>New</span>
                </button>
              </div>
            );
          })}

          {/* Uncategorized / Ad-hoc Values Columns */}
          {extraKeys.map((key) => {
            const bucket = groupsMap[key];
            if (!bucket || bucket.total === 0) return null;
            const displayLabel = key === "" ? `No ${selectCol.name}` : key;
            const dropId = key === "" ? "__none__" : key;
            const isOver = dragOverCol === dropId;
            return (
              <div
                key={key || "__empty__"}
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragOverCol(dropId);
                }}
                onDragLeave={() => setDragOverCol((cur) => (cur === dropId ? null : cur))}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragOverCol(null);
                  const rowId = e.dataTransfer.getData("text/plain") || draggingId;
                  if (rowId) handleDropIntoGroup(rowId, key);
                  setDraggingId(null);
                  setDraggingFromGroup(null);
                }}
                className={`w-[296px] shrink-0 rounded-xl p-2.5 border flex flex-col ${
                  isOver
                    ? "bg-[#F0F4FA] border-[#B8D4F4]"
                    : "bg-[#FAFAF9] border-dashed border-[#E2E2DE]"
                }`}
              >
                <div className="flex items-center gap-2 px-1 mb-2.5 shrink-0">
                  <span className="text-[12px] font-medium text-[#787774] truncate">
                    {displayLabel}
                  </span>
                  <span className="text-[12px] text-[#9B9A97] tabular-nums">
                    {bucket.total.toLocaleString()}
                  </span>
                </div>
                <div className="space-y-2.5 max-h-[calc(100vh-270px)] overflow-y-auto pr-0.5">
                  {bucket.rows.map((r) => renderCard(r, key))}
                  <ColumnLazySentinel
                    hasMore={bucket.has_more}
                    loading={Boolean(loadingCols[key])}
                    loadedCount={bucket.rows.length}
                    totalCount={bucket.total}
                    onLoadMore={() => loadMoreInColumn(key)}
                  />
                </div>
              </div>
            );
          })}

          {/* Inline + Add Stage column */}
          <div className="w-[240px] shrink-0">
            {addingStage ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!stageName.trim()) return;
                  const nextColor = OPTION_COLORS[definedOptions.length % OPTION_COLORS.length];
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
      ) : null}
    </div>
  );
}
