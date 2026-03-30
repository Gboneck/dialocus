# Dialocus — Product Document

## What It Is

Dialocus is a single-user local web application that provides a Slack-like interface for managing AI conversations organized by project. It runs on the user's machine (Neal's Mac) and is reachable from mobile over Tailscale. The app spawns Claude CLI processes as the AI backend — there is no direct API integration with Anthropic or OpenAI SDKs. Every conversation runs through the `claude` CLI.

## Who It's For

Neal (CEO of Dialocus). Single-user, no auth, no multi-tenancy.

## Why It Exists

To give Neal a persistent, project-organized interface for AI-assisted work across both product design (specs, decisions, analysis) and engineering (code reading and writing). Each project maps to a local directory, and the app manages Claude Code sessions, context documents, and conversation history per-thread.

---

## Core Concepts

### Projects

Top-level container for organizing work. Each project maps to a local filesystem directory.

**Fields:**
| Field | Type | Description |
|---|---|---|
| `id` | UUID | Auto-generated on creation |
| `name` | string (min 1) | Display name |
| `directory` | string (min 1) | Absolute path to project directory on disk |
| `productMd` | string | Per-project product documentation (markdown, editable in UI) |
| `engineeringMd` | string | Per-project engineering documentation (markdown, editable in UI) |
| `createdAt` | ISO datetime | Creation timestamp |
| `updatedAt` | ISO datetime | Last update timestamp |

**Behavior:**
- Projects are listed in the sidebar sorted by `createdAt` ascending (oldest first).
- Deleting a project cascades — all threads under that project are also deleted.
- The `directory` field is used as the working directory (`cwd`) when spawning Claude CLI processes.
- The code also checks for a `workingDirectory` field (fallback) — `project.workingDirectory ?? project.directory` — though the schema only defines `directory`.

### Threads

Lightweight conversations within a project. Each thread has a mode and maintains its own Claude session.

**Fields:**
| Field | Type | Description |
|---|---|---|
| `id` | UUID | Auto-generated on creation |
| `projectId` | UUID | Foreign key to parent project |
| `mode` | `"engineer"` or `"product-design"` | Determines Claude's tool access |
| `title` | string (min 1) | User-provided name |
| `claudeSessionId` | string or null | Claude CLI session ID for resume support |
| `messages` | Message[] | Array of conversation messages (embedded in thread document) |
| `createdAt` | ISO datetime | Creation timestamp |
| `updatedAt` | ISO datetime | Last update timestamp |

**Behavior:**
- Threads are listed under their project in the sidebar, sorted by `createdAt` descending (newest first).
- Deleting a thread is permanent — no archive, no undo.
- Each thread tracks a `claudeSessionId` so that subsequent messages resume the same Claude session rather than starting fresh.
- If session resume fails (session not found or expired), the system automatically recovers by starting a new session and replaying conversation history as a recovery prompt.

### Messages

Messages are embedded within the thread document (not a separate collection).

**Fields:**
| Field | Type | Description |
|---|---|---|
| `role` | `"user"` or `"assistant"` | Who sent the message |
| `content` | string | Message text |
| `timestamp` | ISO datetime | When the message was created |

**Behavior:**
- User messages are stored immediately when sent.
- Assistant messages are stored after the Claude CLI process completes and the full response is assembled.
- The feed displays only user and assistant messages — no system events.
- Assistant messages are rendered as Markdown (via `react-markdown`).
- User messages are rendered as plain text with preserved whitespace.

### Modes

Each thread operates in one of two modes, set at creation time:

**Engineer mode (`engineer`):**
- Claude gets full tool access: `Read`, `Edit`, `Write`, `Bash`, `Glob`, `Grep`
- Permission mode: `bypassPermissions` (no approval gates)
- System prompt: "You are in Engineer mode. You have full access to read, write, and execute code."
- Claude runs with `cwd` set to the project's directory

**Product Design mode (`product-design`):**
- Claude gets read-only tools: `Read`, `Glob`, `Grep`, `Bash`
- No special permission mode
- System prompt: "You are in Product Design mode. You have read-only access to the codebase. Produce specs, decisions, and analysis — do not write code."
- Claude runs with `cwd` set to the project's directory

### Global Configuration

A singleton configuration object that controls how CLAUDE.md files are assembled and synced to project directories.

**Fields:**
| Field | Type | Description |
|---|---|---|
| `claudeMdTemplate` | string | Template with placeholders for assembling CLAUDE.md |
| `frontendMd` | string | Shared frontend/UX standards markdown |
| `backendMd` | string | Shared backend standards markdown |
| `tools` | Tool[] | Tools list rendered into CLAUDE.md |
| `updatedAt` | ISO datetime | Last update timestamp |

**Tool definition:**
| Field | Type | Description |
|---|---|---|
| `name` | string | Tool display name |
| `description` | string | What the tool does |
| `path` | string | Filesystem path to the tool script |

**Template placeholders:**
- `{{product.md}}` — replaced with the project's `productMd`
- `{{engineering.md}}` — replaced with the project's `engineeringMd`
- `{{frontend.md}}` — replaced with global `frontendMd`
- `{{backend.md}}` — replaced with global `backendMd`
- `{{tools}}` — replaced with formatted tools list, or "No tools configured."

### Sync

The sync system writes assembled documentation files from the database to the project's filesystem directory:

**Per-project sync writes:**
1. `CLAUDE.md` — assembled from the global template + project-specific docs
2. `docs/standards/frontend.md` — global frontend standards (if non-empty)
3. `docs/standards/backend.md` — global backend standards (if non-empty)
4. `product.md` — project's productMd (if non-empty)
5. `engineering.md` — project's engineeringMd (if non-empty)

**Sync can be triggered:**
- Per-project: from the project settings page ("Sync CLAUDE.md" button)
- All projects: from the global settings page ("Sync All" button)

---

## Features and Capabilities

### Project Management
- Create projects with a name and directory path
- Edit project name, directory, productMd, and engineeringMd
- Delete projects (with cascade delete of all threads)
- View all projects in the sidebar

### Thread Management
- Create threads within a project with a title and mode selection
- View threads nested under their project in the sidebar
- Delete threads with confirmation
- Mode badge displayed in sidebar (`eng` / `pd`) and thread view (`Engineer` / `Product Design`)

### Chat / AI Conversations
- Send messages to Claude via the CLI
- Real-time streaming responses via Server-Sent Events (SSE)
- Optimistic UI updates for user messages
- Streaming content displayed with typing indicator (animated cursor)
- "Thinking..." state shown before any content arrives
- Error display for failed messages
- Markdown rendering for assistant responses
- Auto-scroll to bottom on new messages
- Session continuity — subsequent messages resume the Claude session
- Automatic session recovery if resume fails (replays history into new session)
- Client disconnect kills the Claude process (SIGTERM)

### Documentation Management
- Per-project product.md and engineering.md editors with tabbed interface
- Word count indicator with color coding (green < 2000, yellow 2000-3000, red 3000+)
- Global CLAUDE.md template editor with placeholder syntax
- Global frontend.md and backend.md standards editors
- Global tools management (add/remove/edit tools)
- Sync assembled docs to project filesystem directories

### Navigation
- Sidebar shows all projects with nested threads
- Clicking a project name goes to project settings
- Clicking a thread goes to the message panel
- "+" button on project to create new thread
- "x" button on project/thread to delete (with confirmation)
- Global settings accessible from header
- Root route auto-redirects to first project if any exist

---

## User Flows

### Creating a Project
1. Click "+ New project" at bottom of sidebar
2. Enter project name and directory path
3. Click "Create"
4. Redirected to the new project's view

### Creating a Thread
1. Click "+" next to a project name in sidebar, or "+ New thread" under the project's thread list
2. Enter thread name
3. Select mode: Engineer or Product Design
4. Click "Create Thread"
5. Redirected to the new thread's message panel

### Chatting
1. Navigate to a thread
2. Type a message in the composer textarea
3. Press Enter (or Shift+Enter for newline)
4. User message appears immediately (optimistic)
5. "Thinking..." indicator shows while waiting
6. Streaming response appears in real-time with cursor animation
7. On completion, thread data refreshes from server

### Editing Project Docs
1. Click a project name in sidebar → project settings page
2. Toggle between "product.md" and "engineering.md" tabs
3. Edit content in the textarea
4. Optionally edit project name and directory
5. Click "Save" to persist to database
6. Click "Sync CLAUDE.md" to write assembled files to disk

### Managing Global Config
1. Click "Settings" in the header
2. Edit the CLAUDE.md template, frontend.md, backend.md, or tools
3. Each section has its own "Save" button
4. Click "Sync All" to write to all project directories

---

## UI Structure

### Layout
- **Full-height flex layout**: sidebar (left, fixed 256px / `w-64`) + main content (right, flex-1)
- **Dark theme**: gray-900 background, gray-100 text, gray-800 sidebar

### Sidebar (`ProjectSidebar`)
- Header: "Dialocus" brand link (left) + "Settings" link (right)
- Project list: each project shows name, hover reveals "+" (new thread) and "x" (delete)
- Thread list: nested under each project with indentation and border-left, mode badges
- Create project form: inline in sidebar

### Pages / Routes

| Route | Component | Description |
|---|---|---|
| `/` | (index) | Auto-redirects to first project; shows "Create a project to get started" if none |
| `/projects/$projectId` | (inline) | Shows "Select a thread or create one to get started" |
| `/projects/$projectId/threads/new` | `ThreadSetupForm` | Thread creation form with title + mode selection |
| `/projects/$projectId/threads/$threadId` | `MessagePanel` | Chat interface with message feed + composer |
| `/projects/$projectId/settings` | `ProjectSettings` | Project name, directory, and doc editors with sync |
| `/settings` | `GlobalSettings` | CLAUDE.md template, standards docs, tools, sync all |

### Message Panel (`MessagePanel`)
- Mode indicator badge in top-right corner
- Empty state: centered composer only
- With messages: message feed (scrollable) + composer at bottom
- Max width: `max-w-3xl` centered

### Message Feed (`MessageFeed`)
- User messages: blue bubble, right-aligned, "U" avatar
- Assistant messages: gray bubble, left-aligned, "AI" avatar (purple)
- Streaming content: purple "AI" avatar with animated cursor
- Thinking state: "Thinking..." in gray
- Error state: red "!" avatar with error message in red border

### Composer (`Composer`)
- Textarea, 3 rows, resizable: none
- Enter to send, Shift+Enter for newline
- Disabled during streaming

### Thread Setup Form (`ThreadSetupForm`)
- Centered card layout, max-w-lg
- Title input with autofocus
- Two mode buttons side-by-side (Engineer green, Product Design purple)
- Create button, full width, disabled until title entered
- Error display if creation fails

### Project Settings (`ProjectSettings`)
- Tabbed document editor (product.md / engineering.md)
- Word count with color indicator
- Project name and directory inputs
- Save, Sync, Cancel buttons
- Success feedback messages

### Global Settings (`GlobalSettings`)
- Sections: CLAUDE.md Template, frontend.md, backend.md, Tools, Sync All
- Each section is independently saveable
- Tools section: add/remove tool entries with name, description, path fields
- Sync All: button to sync all project directories at once

---

## External Integrations

### Claude CLI
- The only AI integration. No direct Anthropic API calls.
- Spawned as a child process via `spawn('claude', args, { cwd })`
- Uses `--output-format stream-json` for structured streaming
- Uses `--verbose` flag
- Uses `--resume <sessionId>` for session continuity
- Mode-specific flags:
  - Engineer: `--permission-mode bypassPermissions --allowedTools Read,Edit,Write,Bash,Glob,Grep`
  - Product Design: `--allowedTools Read,Glob,Grep,Bash`
- Uses `--append-system-prompt` for mode-specific instructions

### MongoDB
- Database: `dialocus_v2` (configurable via `MONGODB_DB` env var)
- Collections: `projects`, `threads`, `global_config`
- Native MongoDB driver (no ORM)

---

## Auth Model

None. Single-user, no authentication, no authorization. The app trusts all requests.

---

## Deployment

- Local only. Runs on Neal's machine.
- API server: Node.js/Fastify on port 3061 (configurable via `PORT` env var), binds to `0.0.0.0`
- Frontend dev server: Vite on port 3060, proxies `/api` and `/events` to API server
- Reachable from mobile via Tailscale
- No Docker, no CI/CD, no cloud deployment
- Requires `claude` CLI installed and available on PATH
- Requires MongoDB running locally

---

## Current State

### Built and Working
- Project CRUD with sidebar navigation
- Thread CRUD with mode selection (engineer/product-design)
- Real-time chat via Claude CLI with SSE streaming
- Session resume and automatic recovery
- Per-project document editing (productMd, engineeringMd)
- Global config management (CLAUDE.md template, frontend/backend standards, tools)
- Filesystem sync (CLAUDE.md assembly + standards files)
- Dark theme UI with Slack-like layout
- Markdown rendering for assistant messages

### Not Built (from original v1 spec)
- Context library (plain text documents, search, attachment) — no schemas, no routes, no UI
- Screenshot watcher (desktop folder watcher for attachments)
- Agent spawning (agent spawning other agents)
- Provider switching (Anthropic vs OpenAI selection) — all chat goes through Claude CLI only
- Thread memory compression
- Per-message context attachment
- Thread archiving

### Known Limitations
- No authentication — anyone on the network can access it
- Messages are embedded in the thread document — no pagination, entire history loaded at once
- No message editing or deletion
- No thread renaming after creation
- Mode cannot be changed after thread creation
- No file/image attachments in the composer
- No search across threads or messages
- The `directory` field is required for project creation but the original product doc mentions "idea space" projects without a directory — this is not supported
- No offline support or local caching beyond TanStack Query's in-memory cache
- Word count in project settings is informational only — no enforcement
