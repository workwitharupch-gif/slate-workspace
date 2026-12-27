export type ColumnType =
  | "select"
  | "multi_select"
  | "doc"
  | "relation"
  | "media"
  | "text"
  | "number"
  | "person"
  | "url"
  | "date"
  | "checkbox";

export type PillColor = "gray" | "amber" | "blue" | "green" | "purple" | "red";

export const OPTION_COLORS: PillColor[] = ["gray", "amber", "blue", "green", "purple", "red"];

export interface SelectOption {
  label: string;
  color: PillColor;
}

export interface ColumnDef {
  id: string;
  name: string;
  type: ColumnType;
  options?: SelectOption[];
  relation_database_id?: string;
}

export type ViewType = "table" | "board" | "list" | "gallery";

export interface ViewDef {
  id: string;
  name: string;
  type: ViewType;
  groupBy?: string;
  filterStatus?: string;
}

export interface Database {
  id: string;
  title: string;
  icon: string;
  description: string;
  folder?: string;
  kind?: "table" | "docs";
  columns: ColumnDef[];
  views: ViewDef[];
  position: number;
  row_count?: number;
  created_at: string;
  updated_at: string;
}

export type BlockType =
  | "heading1"
  | "heading2"
  | "paragraph"
  | "bullet"
  | "todo"
  | "callout"
  | "code"
  | "divider";

export interface Block {
  id: string;
  type: BlockType;
  text: string;
  checked?: boolean;
}

export interface Attachment {
  id: string;
  row_id: string;
  column_id?: string;
  filename: string;
  mime_type: string;
  media_type: "video" | "audio" | "image" | "file";
  size_bytes: number;
  storage_backend: "kv" | "r2" | "external";
  external_url?: string | null;
  uploaded_by: string;
  created_at: string;
  slate_ref?: string;
  url: string;
}

export interface CommentItem {
  id: string;
  row_id: string;
  author_name: string;
  author_type: "human" | "agent";
  action: "comment" | "approved" | "changes_requested" | "submitted" | "uploaded";
  body: string;
  created_at: string;
}

export interface SubpageRef {
  id: string;
  title: string;
  icon: string;
  approval_status: string;
  updated_at: string;
}

export interface BacklinkRef {
  id: string;
  database_id: string;
  database_title: string;
  title: string;
  icon: string;
  column_id: string;
  column_name: string;
}

export type PropertyValue = string | boolean | number | string[];

export interface RowItem {
  id: string;
  database_id: string;
  parent_row_id?: string | null;
  title: string;
  icon: string;
  properties: Record<string, PropertyValue>;
  blocks: Block[];
  doc_html?: string;
  approval_status: "none" | "needs_approval" | "approved" | "changes_requested";
  created_by: string;
  position: number;
  created_at: string;
  updated_at: string;
  attachments: Attachment[];
  comments_count?: number;
  match_source?: "title" | "property" | "body";
  comments?: CommentItem[];
  subpages?: SubpageRef[];
  linked_docs?: Record<string, SubpageRef & { database_id?: string; database_title?: string }>;
  backlinks?: BacklinkRef[];
  database_title?: string;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: "admin" | "member";
  created_at?: string;
}

export interface AgentKey {
  id: string;
  name: string;
  key_prefix: string;
  permissions: string;
  last_seen_at: string | null;
  created_at: string;
}

export interface McpToolDef {
  name: string;
  description: string;
  inputSchema?: Record<string, unknown>;
}

export const PILL_STYLES: Record<string, string> = {
  gray: "bg-[#F1F1EF] text-[#55544F] border-[#E4E4E0]",
  amber: "bg-[#FEF6E0] text-[#9A6300] border-[#F6E2AC]",
  blue: "bg-[#E8F2FC] text-[#1D5FA7] border-[#C9E1F9]",
  green: "bg-[#E6F6EC] text-[#1D7442] border-[#BCE6CB]",
  purple: "bg-[#F3ECFC] text-[#6B3FA0] border-[#DFCEF7]",
  red: "bg-[#FDECEC] text-[#B42318] border-[#F7C6C6]",
};

export function getPillStyle(color?: string): string {
  return PILL_STYLES[color || "gray"] || PILL_STYLES.gray;
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return "Never";
  const normalized = iso.includes("T") ? iso : iso.replace(" ", "T") + "Z";
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return iso;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "Just now";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDays = Math.floor(diffHr / 24);
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 30) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

export function formatBytes(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function stripHtml(html = ""): string {
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
