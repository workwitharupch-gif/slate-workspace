import { useEffect, useState, type FormEvent } from "react";
import {
  Bot,
  Check,
  CheckCircle2,
  Copy,
  KeyRound,
  Play,
  Plug,
  Plus,
  Shield,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import { api } from "../lib/api";
import {
  formatRelativeTime,
  type AgentKey,
  type Database,
  type McpToolDef,
} from "../lib/types";

const PERM_LABELS: Record<string, string> = {
  read_write_media: "Full Access (Read, Write & Media)",
  read_write: "Read & Write",
  read_only: "Read Only",
};

export function McpAgentsView({ databases }: { databases: Database[] }) {
  const [agents, setAgents] = useState<AgentKey[]>([]);
  const [mcpTools, setMcpTools] = useState<McpToolDef[]>([]);
  const [newName, setNewName] = useState("");
  const [newPerms, setNewPerms] = useState("read_write_media");
  const [creating, setCreating] = useState(false);
  const [freshKey, setFreshKey] = useState<{ name: string; key: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Setup guide tabs
  const [guideTab, setGuideTab] = useState<"mcp" | "claude" | "rest">("mcp");
  const [selectedDbId, setSelectedDbId] = useState<string>(databases[0]?.id || "");

  // Live MCP connection tester
  const [testKey, setTestKey] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{
    ok: boolean;
    message: string;
    toolCount?: number;
  } | null>(null);

  const origin =
    typeof window !== "undefined" ? window.location.origin : "https://slate-arup-hub.netlify.app";
  const mcpUrl = `${origin}/mcp`;
  const restUrl = `${origin}/api/agent`;

  async function loadAgents() {
    const res = await api.listAgents();
    setAgents(res.agents);
    if (res.mcp_tools) setMcpTools(res.mcp_tools);
  }

  useEffect(() => {
    loadAgents();
  }, []);

  useEffect(() => {
    if (!selectedDbId && databases.length > 0) {
      setSelectedDbId(databases[0].id);
    }
  }, [databases, selectedDbId]);

  function copyText(id: string, text: string) {
    navigator.clipboard.writeText(text);
    setCopiedId(id);
    setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
  }

  async function handleCreateKey(e: FormEvent) {
    e.preventDefault();
    if (!newName.trim()) return;
    setCreating(true);
    try {
      const res = await api.createAgent(newName.trim(), newPerms);
      setFreshKey({ name: res.agent.name, key: res.raw_key });
      setTestKey(res.raw_key);
      setNewName("");
      await loadAgents();
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(agent: AgentKey) {
    if (!confirm(`Revoke API key for "${agent.name}"? Any agent using it will lose access immediately.`))
      return;
    await api.deleteAgent(agent.id);
    await loadAgents();
  }

  async function handleTestMcp(e: FormEvent) {
    e.preventDefault();
    if (!testKey.trim()) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testMcpConnection(testKey.trim());
      setTestResult({
        ok: true,
        message: `Connected to ${res.serverInfo?.name || "slate-workspace-mcp"} v${
          res.serverInfo?.version || "1.0.0"
        }`,
        toolCount: res.tools.length,
      });
      await loadAgents();
    } catch (err) {
      setTestResult({
        ok: false,
        message: err instanceof Error ? err.message : "MCP handshake failed",
      });
    } finally {
      setTesting(false);
    }
  }

  const activeDb = databases.find((d) => d.id === selectedDbId) || databases[0];
  const displayKey = freshKey?.key || "YOUR_SLATE_API_KEY";

  const mcpJsonConfig = JSON.stringify(
    {
      mcpServers: {
        slate: {
          url: mcpUrl,
          headers: {
            Authorization: `Bearer ${displayKey}`,
          },
        },
      },
    },
    null,
    2
  );

  const sampleProps: Record<string, string> = {};
  if (activeDb) {
    for (const col of activeDb.columns.slice(0, 3)) {
      if (col.type === "select" && col.options?.[0]) sampleProps[col.id] = col.options[0].label;
      else if (col.type === "person") sampleProps[col.id] = "Orca Agent";
      else if (col.type === "url") sampleProps[col.id] = "https://example.com";
      else if (col.type === "text") sampleProps[col.id] = "Sample value";
    }
  }

  const restBatchSnippet = `curl -X POST ${restUrl}/tables/${activeDb?.id || "TABLE_ID"}/rows/batch \\
  -H "Authorization: Bearer ${displayKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify({
    rows: [
      { title: "Row 1", properties: sampleProps, markdown: "## Notes\\nItem 1" },
      { title: "Row 2", properties: sampleProps, markdown: "## Notes\\nItem 2" },
    ],
  })}'`;

  const restCreateSnippet = `curl -X POST ${restUrl}/tables/${activeDb?.id || "TABLE_ID"}/rows \\
  -H "Authorization: Bearer ${displayKey}" \\
  -H "Content-Type: application/json" \\
  -d '${JSON.stringify({
    title: "New Draft from Orca",
    properties: sampleProps,
    markdown: "## Hook\\nOpening line...\\n\\n## Script\\nMain content here.",
    submit_for_approval: true,
  })}'`;

  const restUploadSnippet = `curl -X POST ${restUrl}/rows/ROW_ID/upload \\
  -H "Authorization: Bearer ${displayKey}" \\
  -H "X-Filename: rough_cut.mp4" \\
  -H "Content-Type: video/mp4" \\
  --data-binary @rough_cut.mp4`;

  return (
    <div className="max-w-[920px] mx-auto px-8 py-8 space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <Plug className="w-6 h-6 text-[#55544F]" />
          <h1 className="text-[26px] font-bold tracking-tight text-[#1F1F1D]">MCP & API Keys</h1>
        </div>
        <p className="text-[14px] text-[#787774] mt-1">
          Generate scoped API keys, connect Orca or any MCP client, and test your live endpoints.
        </p>
      </div>

      {/* Endpoints Overview Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#787774]">
              MCP Server (Streamable HTTP)
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-[#1D7442] bg-[#E6F6EC] border border-[#BCE6CB] px-2 py-0.5 rounded-full">
              <span className="w-1.5 h-1.5 rounded-full bg-[#22A055]" /> Live
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <code className="text-[12.5px] font-mono text-[#1F1F1D] truncate">{mcpUrl}</code>
            <button
              onClick={() => copyText("mcp-url", mcpUrl)}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#EFEFEC] border border-[#DCDCD8] rounded-md text-[12px] font-medium text-[#1F1F1D] shrink-0 cursor-pointer"
            >
              {copiedId === "mcp-url" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === "mcp-url" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>

        <div className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-4 flex flex-col justify-between gap-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#787774]">
              Agent REST API Base URL
            </span>
            <span className="text-[11px] font-medium text-[#55544F] bg-[#EFEFEC] px-2 py-0.5 rounded-full">
              JSON + Binary Media
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <code className="text-[12.5px] font-mono text-[#1F1F1D] truncate">{restUrl}</code>
            <button
              onClick={() => copyText("rest-url", restUrl)}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#EFEFEC] border border-[#DCDCD8] rounded-md text-[12px] font-medium text-[#1F1F1D] shrink-0 cursor-pointer"
            >
              {copiedId === "rest-url" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedId === "rest-url" ? "Copied" : "Copy"}
            </button>
          </div>
        </div>
      </div>

      {/* Card 1: API Key Creation & Active Keys */}
      <div className="bg-white border border-[#E8E8E5] rounded-xl p-6 space-y-5">
        <div>
          <h2 className="text-[16px] font-semibold text-[#1F1F1D] flex items-center gap-2">
            <KeyRound className="w-4 h-4 text-[#787774]" /> API Keys
          </h2>
          <p className="text-[13px] text-[#787774] mt-0.5">
            Create a dedicated key for each agent (e.g. Orca, Script Bot, Editor Bot) so you can
            track activity and revoke any agent individually.
          </p>
        </div>

        {/* Create New Key Inline Form */}
        <form
          onSubmit={handleCreateKey}
          className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_auto] gap-2.5 bg-[#FAFAF9] border border-[#EFEFEC] rounded-xl p-3.5"
        >
          <input
            required
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder="Agent name (e.g. Orca Production, Video Bot)"
            className="w-full min-w-0 text-[13.5px] bg-white border border-[#DCDCD8] rounded-lg px-3 py-2 focus:outline-none focus:border-[#1F1F1D]"
          />
          <select
            value={newPerms}
            onChange={(e) => setNewPerms(e.target.value)}
            className="w-full min-w-0 text-[13px] bg-white border border-[#DCDCD8] rounded-lg px-3 py-2"
          >
            <option value="read_write_media">Full Access (Read, Write & Media)</option>
            <option value="read_write">Read & Write Only</option>
            <option value="read_only">Read Only</option>
          </select>
          <button
            type="submit"
            disabled={creating}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 bg-[#1F1F1D] hover:bg-[#333330] text-white text-[13px] font-medium rounded-lg whitespace-nowrap cursor-pointer shrink-0"
          >
            <Plus className="w-4 h-4" />
            {creating ? "Creating..." : "Create API Key"}
          </button>
        </form>

        {freshKey && (
          <div className="p-4 bg-[#E6F6EC] border border-[#BCE6CB] rounded-xl space-y-2">
            <div className="text-[13px] font-semibold text-[#1D7442] flex items-center gap-1.5">
              <CheckCircle2 className="w-4 h-4" /> Key generated for {freshKey.name} — copy it now
              (shown once)
            </div>
            <div className="flex items-center gap-2">
              <code className="flex-1 text-[12.5px] bg-white border border-[#BCE6CB] rounded-lg px-3 py-2 font-mono text-[#1F1F1D] overflow-x-auto">
                {freshKey.key}
              </code>
              <button
                onClick={() => copyText("fresh-key", freshKey.key)}
                className="inline-flex items-center gap-1.5 px-3 py-2 bg-[#1B6B46] text-white text-[12.5px] font-medium rounded-lg cursor-pointer shrink-0"
              >
                {copiedId === "fresh-key" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedId === "fresh-key" ? "Copied" : "Copy Key"}
              </button>
            </div>
          </div>
        )}

        {/* Keys Table */}
        <div className="divide-y divide-[#EFEFEC] border-t border-b border-[#EFEFEC]">
          {agents.length === 0 ? (
            <div className="py-6 text-center text-[13px] text-[#9B9A97]">
              No API keys yet. Create your first key above to connect Orca.
            </div>
          ) : (
            agents.map((a) => (
              <div key={a.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 min-w-0">
                  <span className="w-2 h-2 rounded-full bg-[#22A055] shrink-0" />
                  <Bot className="w-4 h-4 text-[#55544F] shrink-0" />
                  <span className="text-[14px] font-medium text-[#1F1F1D]">{a.name}</span>
                  <span className="inline-flex items-center gap-1 text-[11.5px] bg-[#F3F3F0] text-[#55544F] border border-[#E4E4E0] rounded-full px-2.5 py-0.5">
                    <Shield className="w-3 h-3" />
                    {PERM_LABELS[a.permissions] || a.permissions}
                  </span>
                </div>
                <div className="flex items-center gap-3 text-[12.5px] text-[#787774]">
                  <span>Last seen {formatRelativeTime(a.last_seen_at)}</span>
                  <code className="font-mono text-[12px] text-[#55544F] bg-[#F7F7F5] px-2 py-0.5 rounded">
                    {a.key_prefix}
                  </code>
                  <button
                    onClick={() => handleRevoke(a)}
                    className="p-1.5 text-[#9B9A97] hover:text-[#B42318] rounded cursor-pointer"
                    title="Revoke key"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>

        {/* Live MCP Connection Tester */}
        <form onSubmit={handleTestMcp} className="pt-1 space-y-2">
          <div className="text-[12.5px] font-semibold text-[#1F1F1D] flex items-center gap-1.5">
            <Play className="w-3.5 h-3.5 text-[#787774]" /> Test Live MCP Connection
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={testKey}
              onChange={(e) => setTestKey(e.target.value)}
              placeholder="Paste a sk_slate_... key to run a live MCP handshake..."
              className="flex-1 min-w-[240px] text-[13px] font-mono bg-[#FAFAF9] border border-[#E2E2DE] rounded-lg px-3 py-1.5 focus:outline-none focus:bg-white focus:border-[#1F1F1D]"
            />
            <button
              type="submit"
              disabled={testing || !testKey.trim()}
              className="px-3.5 py-1.5 bg-white hover:bg-[#F7F7F5] disabled:opacity-50 border border-[#DCDCD8] text-[#1F1F1D] text-[12.5px] font-medium rounded-lg cursor-pointer"
            >
              {testing ? "Testing..." : "Run MCP Check"}
            </button>
          </div>
          {testResult && (
            <div
              className={`text-[12.5px] rounded-lg px-3 py-2 border ${
                testResult.ok
                  ? "bg-[#E6F6EC] border-[#BCE6CB] text-[#1D7442]"
                  : "bg-[#FDECEC] border-[#F7C6C6] text-[#B42318]"
              }`}
            >
              {testResult.ok
                ? `✓ ${testResult.message} — ${testResult.toolCount} MCP tools verified ready.`
                : `✗ ${testResult.message}`}
            </div>
          )}
        </form>
      </div>

      {/* Card 2: Connect Guide (Always Visible, Tabbed) */}
      <div className="bg-white border border-[#E8E8E5] rounded-xl overflow-hidden">
        <div className="px-6 pt-5 pb-0 border-b border-[#EFEFEC] flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[16px] font-semibold text-[#1F1F1D] flex items-center gap-2">
              <Terminal className="w-4 h-4 text-[#787774]" /> Connect Your Agents
            </h2>
            <p className="text-[13px] text-[#787774] mt-0.5 mb-3">
              Copy-paste configuration tailored to your live workspace and tables.
            </p>
          </div>
          <div className="flex items-center gap-1">
            {(
              [
                ["mcp", "Orca / MCP JSON"],
                ["claude", "Claude / Cursor CLI"],
                ["rest", "REST API & Media"],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => setGuideTab(k)}
                className={`px-3 py-2 text-[13px] font-medium border-b-2 -mb-px cursor-pointer transition ${
                  guideTab === k
                    ? "border-[#1F1F1D] text-[#1F1F1D]"
                    : "border-transparent text-[#787774] hover:text-[#1F1F1D]"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="p-6 space-y-4">
          {guideTab === "mcp" && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-[#55544F]">
                  Streamable HTTP MCP Config (works with Orca, Antigravity, Cursor, Windsurf):
                </span>
                <button
                  onClick={() => copyText("mcp-json", mcpJsonConfig)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#F7F7F5] hover:bg-[#EAEAE6] border border-[#E2E2DE] rounded-md text-[12px] font-medium text-[#1F1F1D] cursor-pointer"
                >
                  {copiedId === "mcp-json" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === "mcp-json" ? "Copied" : "Copy JSON"}
                </button>
              </div>
              <pre className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-4 text-[12.5px] font-mono text-[#1F1F1D] overflow-x-auto">
                {mcpJsonConfig}
              </pre>
            </div>
          )}

          {guideTab === "claude" && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-[12.5px] font-medium text-[#55544F]">
                  One-line Claude Code / CLI registration:
                </span>
                <button
                  onClick={() =>
                    copyText(
                      "claude-cli",
                      `claude mcp add --transport http slate ${mcpUrl} --header "Authorization: Bearer ${displayKey}"`
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#F7F7F5] hover:bg-[#EAEAE6] border border-[#E2E2DE] rounded-md text-[12px] font-medium text-[#1F1F1D] cursor-pointer"
                >
                  {copiedId === "claude-cli" ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  {copiedId === "claude-cli" ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-4 text-[12.5px] font-mono text-[#1F1F1D] overflow-x-auto">
{`claude mcp add --transport http slate ${mcpUrl} \\
  --header "Authorization: Bearer ${displayKey}"`}
              </pre>
            </div>
          )}

          {guideTab === "rest" && (
            <div className="space-y-4">
              {databases.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[13px]">
                  <span className="text-[#787774] font-medium">Generate snippet for table:</span>
                  <select
                    value={activeDb?.id || ""}
                    onChange={(e) => setSelectedDbId(e.target.value)}
                    className="text-[13px] font-medium bg-[#FAFAF9] border border-[#DCDCD8] rounded-lg px-2.5 py-1 text-[#1F1F1D]"
                  >
                    {databases.map((db) => (
                      <option key={db.id} value={db.id}>
                        {db.title} ({db.id})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px] font-medium text-[#55544F]">
                  <span>Create a row/page & submit for approval:</span>
                  <button
                    onClick={() => copyText("rest-create", restCreateSnippet)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#F7F7F5] border border-[#E2E2DE] rounded text-[11.5px] text-[#1F1F1D] cursor-pointer"
                  >
                    {copiedId === "rest-create" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-3.5 text-[12px] font-mono text-[#1F1F1D] overflow-x-auto">
                  {restCreateSnippet}
                </pre>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px] font-medium text-[#55544F]">
                  <span>Bulk-insert up to 100 rows in one call:</span>
                  <button
                    onClick={() => copyText("rest-batch", restBatchSnippet)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#F7F7F5] border border-[#E2E2DE] rounded text-[11.5px] text-[#1F1F1D] cursor-pointer"
                  >
                    {copiedId === "rest-batch" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-3.5 text-[12px] font-mono text-[#1F1F1D] overflow-x-auto">
                  {restBatchSnippet}
                </pre>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[12.5px] font-medium text-[#55544F]">
                  <span>Upload a video, audio, or image file directly to a row (supports multipart/form-data or raw binary):</span>
                  <button
                    onClick={() => copyText("rest-upload", restUploadSnippet)}
                    className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#F7F7F5] border border-[#E2E2DE] rounded text-[11.5px] text-[#1F1F1D] cursor-pointer"
                  >
                    {copiedId === "rest-upload" ? "Copied" : "Copy"}
                  </button>
                </div>
                <pre className="bg-[#FAFAF9] border border-[#E8E8E5] rounded-xl p-3.5 text-[12px] font-mono text-[#1F1F1D] overflow-x-auto">
                  {restUploadSnippet}
                </pre>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Card 3: Live MCP Tool Catalog */}
      {mcpTools.length > 0 && (
        <div className="bg-white border border-[#E8E8E5] rounded-xl p-6 space-y-3">
          <h2 className="text-[15px] font-semibold text-[#1F1F1D] flex items-center gap-2">
            <Wrench className="w-4 h-4 text-[#787774]" /> Available MCP Tools ({mcpTools.length})
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            {mcpTools.map((t) => (
              <div
                key={t.name}
                className="p-3 bg-[#FAFAF9] border border-[#EFEFEC] rounded-lg space-y-1"
              >
                <code className="text-[12.5px] font-mono font-semibold text-[#1F1F1D]">
                  {t.name}
                </code>
                <p className="text-[12px] text-[#666560] leading-snug">{t.description}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
