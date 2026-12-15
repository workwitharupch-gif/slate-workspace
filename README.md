# Slate — Content & AI Agent Workspace

A minimalist, Notion-style workspace built for content pipelines, scripts, rich documents, inline media (video, audio, images), team approvals, and AI agent integration (Orca, Claude, Cursor, etc.) via **Streamable HTTP MCP** and a **REST API**.

## Architecture

- **Frontend (`web/`):** React 19 + TypeScript + Vite + Tailwind CSS v4 + TipTap rich document editor, deployed on **Netlify** (with `/api/*` and `/mcp` proxied to the Cloudflare Worker via `web/netlify.toml`).
- **Backend (`worker/`):** Single-file **Cloudflare Worker** backed by **Cloudflare D1** (SQLite database) and **Cloudflare KV** (4 MiB chunked media storage with HTTP `206 Partial Content` streaming; automatically uses **Cloudflare R2** if a `MEDIA_R2` binding is attached).

## Features

- **Custom Notion-Style Tables & Views:** Create tables with custom columns across 10 types (`Pages & Docs`, `Files & Media`, `Single Select`, `Multi-Select`, `Text`, `Number`, `Person / Agent`, `URL / Link`, `Date`, `Checkbox`) and switch between **Table**, **Kanban Board**, **List**, and **Gallery** views.
- **Google Docs–Style Rich Editor & Standalone Docs Hub:** Side-peek or full-page document editing with headings (`H1`/`H2`/`H3`), formatting toolbar, tables, checklists, document outline, starter templates (Video Script, Blog Post, Creative Brief), and nested sub-pages.
- **Inline Media & Streaming:** Upload video, audio, and image files into table columns or row pages with inline `<video>`/`<audio>` playback, image lightbox, and HTTP `206` range streaming.
- **Human-in-the-Loop Approvals:** Built-in `Submit for Approval`, `Approve`, and `Request Changes` workflow with an Approvals inbox and comments visible to connected agents.
- **MCP & Agent REST API:** Scoped API keys (`read_write_media`, `read_write`, `read_only`), Streamable HTTP MCP endpoint (`/mcp`), and REST endpoints (`/api/agent/*`) supporting `multipart/form-data`, raw binary, base64, and external URL media uploads.
- **Simple Team Access:** Admin-managed Email + Password logins with PBKDF2 hashing and HTTP-only session cookies.

## Project Structure

```text
slate-workspace/
├── web/                  # React + Vite + Tailwind + TipTap frontend (Netlify)
│   ├── netlify.toml      # Build settings and /api/* + /mcp proxy redirects
│   └── src/
└── worker/               # Cloudflare Worker API + MCP server (D1 + KV/R2)
    ├── worker.js
    └── wrangler.jsonc
```

## Local Development

### Frontend
```bash
cd web
npm install
npm run dev
```

### Build Frontend
```bash
cd web
npm run build
```

### Deploy Backend (Cloudflare Workers)
```bash
cd worker
npx wrangler deploy
```

> Configure `APP_SECRET` as a Cloudflare Worker secret (`wrangler secret put APP_SECRET`) and `PUBLIC_WORKER_URL` as a Worker variable pointing to your deployed Worker URL.
