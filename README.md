# Pi Web UI

A browser-based chat UI for the [Pi](https://pi.dev) coding agent. Chat with Pi in a
clean dashboard instead of the terminal, see the full context (thinking, tool calls,
tool output, bash execution), and keep persistent conversation memory.

![architecture](https://img.shields.io/badge/stack-React%20%2B%20Node.js%20%2B%20Pi%20SDK-4f7cff)

## Features

- **No terminal** — a modern dark dashboard chat interface.
- **Full context** — renders every message type: text, thinking blocks, tool calls &
  results, bash executions, branch/compaction summaries, and the system prompt
  (collapsed).
- **Session memory** — sessions persist through Pi's own `SessionManager` as JSONL
  files under `~/.pi/agent/sessions/<cwd>/`. The sidebar lists your saved sessions;
  click any to resume it.
- **Long-term memory** — Markdown notes stored as files, viewable/editable/deletable
  from the 🧠 Memory panel. The combined notes are injected into the system prompt of
  **every** conversation, across all sessions and projects.
- **Live streaming** — token-by-token assistant output, tool execution status, and
  working indicators.
- **Context usage** — a live meter showing current context tokens vs. the model's
  window, plus estimated session cost.
- **Model selection** — pick any authenticated model (including **deepseek-flash**),
  with a one-click ⚡ `deepseek-flash` shortcut in the sidebar.
- **Steer / queue** — while the agent is working you can queue a follow-up or steer
  (interrupt) the current turn.
- **Controls** — switch models, change thinking level, compact context, toggle
  auto-compaction / auto-retry, rename sessions, and abort runs.
- **Local-only & keyless frontend** — the backend binds to `127.0.0.1` by default,
  and the browser never receives API credentials (they stay in Pi's `auth.json`).

## Architecture

```
┌─────────────┐   WebSocket    ┌──────────────────────────┐        ┌──────────────┐
│  React UI   │ ◄────────────► │  Node.js server (tsx)    │  SDK   │  Pi agent    │
│  (Vite)     │   /ws + /api   │  server/pi-controller.ts │ ─────► │  SessionManager│
└─────────────┘                └──────────────────────────┘        └──────────────┘
```

- `server/pi-controller.ts` owns one `AgentSession` from
  `@earendil-works/pi-coding-agent` and bridges events to WebSocket clients.
- `server/index.ts` serves the built frontend and hosts the WebSocket + `/api`.
- `src/` is the React frontend (Vite + TypeScript).

The backend uses Pi's **SDK** (`createAgentSession`), so it shares the exact same
credentials, models, tools, extensions, skills, and session store as the `pi` CLI.

## Prerequisites

- **Node.js ≥ 22.19** (required by Pi).
- **Pi installed and logged in.** The web UI reuses your existing Pi credentials:

  ```bash
  pi
  # run /login once and pick a provider + model
  ```

  If no model/API key is configured, prompts will return an error toast.

## Install

```bash
cd pi-web-ui
npm install
```

## Run (development)

```bash
npm run dev
```

This starts the backend on `http://localhost:3001` and the Vite dev server on
`http://localhost:5173` (proxied to the backend). Open **http://localhost:5173**.

## Run (production)

```bash
npm run build
npm start
```

Open **http://localhost:3001**. The backend serves the built frontend.

## Working directory

By default the agent works in the directory where you launch the server. Point it at
another project with the `PI_CWD` environment variable:

```bash
# Windows (PowerShell)
$env:PI_CWD = "C:\path\to\your\project"
npm start

# macOS / Linux
PI_CWD=/path/to/your/project npm start
```

Each working directory has its own set of saved sessions.

## Memory storage

### Session history

Conversations are saved automatically as you chat. The session memory lives in:

```
~/.pi/agent/sessions/<url-encoded-cwd>/<session-id>.jsonl
```

The left sidebar reads this store directly (via `SessionManager.list`), so:

- Starting the server resumes your **most recent** session.
- Clicking a past session reopens it in full.
- **New session** starts a fresh, independently saved conversation.
- Nothing is lost when you close the browser or restart the server.

### Long-term memory (notes)

Long-term memory is stored as Markdown files in:

```
~/.pi/agent/memory/*.md
```

(or set `PI_MEMORY_DIR` to a different folder). Each file is one memory note. From
the 🧠 **Memory** panel you can create, view, edit, and delete notes. On every request
the notes are appended to the system prompt via
`DefaultResourceLoader.appendSystemPromptOverride`, so the agent keeps them in mind in
**every** conversation. Edited memory reloads automatically once the current run settles.

## Troubleshooting

- **"Model not found" / "no API key"** — run `pi` in a terminal and `/login` first.
- **Port already in use** — set `PORT=3002 npm start` (and update `vite.config.ts`
  proxy target in dev).
- **Node version** — `node -v` must be ≥ 22.19.
- **Extensions / MCP** — the web UI uses the same discovery as the CLI. Extension UI
  dialogs that require a TUI are not rendered; tools and skills still work.
