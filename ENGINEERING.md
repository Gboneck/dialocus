# Dialocus — Engineering Reference

## Directory Structure

```
dialocus/
├── CLAUDE.md                          # Engineering standards (shared brain for agents)
├── PRODUCT.md                         # Exhaustive product document
├── ENGINEERING.md                     # This file
├── README.md                          # Brief repo overview
├── package.json                       # Root workspace config (scripts: dev, build, typecheck)
├── pnpm-workspace.yaml                # pnpm workspace: packages/*
├── pnpm-lock.yaml                     # Lockfile
├── tsconfig.base.json                 # Shared TypeScript config (ES2022, ESNext, strict)
├── docs/
│   ├── HANDOFF.md                     # Handoff notes
│   └── contexts/
│       ├── frontend-standards.md      # Frontend standards context doc
│       └── frontend.md                # Frontend context doc
├── packages/
│   ├── api/                           # Backend — Fastify API server
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── .env                       # Environment variables (OPENAI_API_KEY, MONGODB_URI, MONGODB_DB)
│   │   └── src/
│   │       ├── index.ts               # Server entrypoint — Fastify setup, route registration, shutdown
│   │       ├── db.ts                   # MongoDB connection (connectDb, getDb, closeDb)
│   │       └── routes/
│   │           ├── projects.ts        # Project CRUD routes
│   │           ├── threads.ts         # Thread CRUD routes
│   │           ├── chat.ts            # Chat route — spawns Claude CLI, SSE streaming
│   │           ├── global-config.ts   # Global config GET/PUT routes
│   │           └── sync.ts            # Filesystem sync routes (per-project and sync-all)
│   ├── app/                           # Frontend — React SPA
│   │   ├── package.json
│   │   ├── tsconfig.json
│   │   ├── vite.config.ts             # Vite config: port 3060, proxy /api → 3061
│   │   ├── tailwind.config.js         # Tailwind: content from index.html + src/**/*.{ts,tsx}
│   │   ├── postcss.config.js          # PostCSS: tailwindcss + autoprefixer
│   │   ├── index.html                 # HTML shell
│   │   ├── vite-env.d.ts              # Vite client types
│   │   └── src/
│   │       ├── main.tsx               # App entrypoint — router setup, QueryClient, route tree
│   │       ├── app.tsx                # Root layout — sidebar + outlet
│   │       ├── api.ts                 # API client functions (projectsApi, threadsApi, chatApi, configApi)
│   │       ├── store.ts              # Zustand store (activeProjectId)
│   │       ├── index.css              # Tailwind imports + dark theme + scrollbar styling
│   │       └── components/
│   │           ├── project-sidebar.tsx # Sidebar: project list, thread list, create project form
│   │           ├── message-panel.tsx   # Chat view: message feed + composer + streaming state
│   │           ├── message-feed.tsx    # Message display: bubbles, streaming content, errors
│   │           ├── composer.tsx        # Text input: textarea with Enter-to-send
│   │           ├── thread-setup-form.tsx  # Thread creation: title + mode selection
│   │           ├── project-settings.tsx   # Project settings: docs editor, name, directory, sync
│   │           └── global-settings.tsx    # Global settings: template, standards, tools, sync all
│   └── shared/                        # Shared package — Zod schemas and types
│       ├── package.json
│       ├── tsconfig.json
│       └── src/
│           ├── index.ts               # Re-exports all schemas
│           └── schemas/
│               ├── project.ts         # ProjectSchema, CreateProjectSchema, UpdateProjectSchema
│               ├── thread.ts          # ThreadSchema, ModeSchema, MessageSchema, CreateThreadSchema, SendMessageSchema
│               └── global-config.ts   # GlobalConfigSchema, UpdateGlobalConfigSchema, ToolSchema
└── tickets/                           # Planning tickets (not code)
    ├── agents/                        # AG-001: agent spawn plumbing
    ├── backend/                       # BE-001 through BE-005
    ├── contexts/                      # CX-001, CX-002
    ├── data-model/                    # DM-001 through DM-004
    ├── engineer-mode/                 # EM-001 through EM-003
    ├── frontend/                      # FE-001 through FE-009
    ├── memory/                        # MM-001: thread memory compression
    ├── providers/                     # PR-001 through PR-003
    └── screenshot-watcher/            # SW-001
```

---

## Dependencies

### Root (`package.json`)
- No dependencies. Workspace scripts only.
- Engine: Node.js >= 22.0.0

### API (`packages/api/package.json`)
| Dependency | Version | Purpose |
|---|---|---|
| `@dialocus/shared` | workspace:* | Shared Zod schemas and types |
| `@fastify/cors` | ^11.0.0 | CORS middleware (origin: true) |
| `dotenv` | ^17.3.1 | Load .env file |
| `fastify` | ^5.2.0 | HTTP framework |
| `mongodb` | ^6.12.0 | MongoDB native driver |
| `uuid` | ^11.1.0 | UUID v4 generation |
| `zod` | ^3.23.0 | Schema validation |

**Dev dependencies:** `@types/node` ^22.0.0, `@types/uuid` ^10.0.0, `tsx` ^4.19.0, `typescript` ^5.7.0

### App (`packages/app/package.json`)
| Dependency | Version | Purpose |
|---|---|---|
| `@dialocus/shared` | workspace:* | Shared Zod schemas and types |
| `react` | ^19.0.0 | UI framework |
| `react-dom` | ^19.0.0 | React DOM renderer |
| `@tanstack/react-router` | ^1.95.0 | File-based routing |
| `@tanstack/react-query` | ^5.65.0 | Server state management |
| `zustand` | ^5.0.0 | Client state management |
| `react-markdown` | ^9.0.0 | Markdown rendering |

**Dev dependencies:** `@types/react` ^19.0.0, `@types/react-dom` ^19.0.0, `@vitejs/plugin-react` ^4.3.0, `autoprefixer` ^10.4.0, `postcss` ^8.4.0, `tailwindcss` ^3.4.0, `typescript` ^5.7.0, `vite` ^6.0.0

### Shared (`packages/shared/package.json`)
| Dependency | Version | Purpose |
|---|---|---|
| `zod` | ^3.23.0 | Schema validation |
| `uuid` | ^11.1.0 | UUID types |

**Dev dependencies:** `@types/uuid` ^10.0.0, `typescript` ^5.7.0

---

## How to Run Locally

### Prerequisites
- Node.js >= 22.0.0
- pnpm (workspace manager)
- MongoDB running locally on port 27017
- `claude` CLI installed and available on PATH

### Setup
```bash
pnpm install
```

### Environment Variables
Copy or edit `packages/api/.env`:
```
OPENAI_API_KEY=          # Currently unused (no OpenAI integration built)
MONGODB_URI=mongodb://localhost:27017
MONGODB_DB=dialocus_v2
```

### Start Development
```bash
# Start both API and frontend in parallel
pnpm dev

# Or individually:
cd packages/api && pnpm dev    # API on port 3061 (tsx watch)
cd packages/app && pnpm dev    # Frontend on port 3060 (Vite)
```

### Ports
| Service | Port | Host |
|---|---|---|
| Frontend (Vite dev server) | 3060 | localhost |
| API (Fastify) | 3061 (configurable via `PORT` env) | 0.0.0.0 |

The Vite dev server proxies `/api` and `/events` requests to the API server at `http://localhost:3061`.

### Build
```bash
pnpm build       # Build all packages
pnpm typecheck   # Type-check all packages
```

---

## Database

### Engine
MongoDB (native driver, no ORM)

### Connection
- URI: `MONGODB_URI` env var (default: `mongodb://localhost:27017`)
- Database name: `MONGODB_DB` env var (default: `dialocus`)
- Actual .env sets `MONGODB_DB=dialocus_v2`

### Collections

#### `projects`
```typescript
{
  _id: ObjectId,           // MongoDB internal
  id: string,              // UUID v4 (app-level primary key)
  name: string,
  directory: string,       // Absolute filesystem path
  productMd: string,       // Default: ''
  engineeringMd: string,   // Default: ''
  createdAt: string,       // ISO datetime
  updatedAt: string,       // ISO datetime
}
```

#### `threads`
```typescript
{
  _id: ObjectId,
  id: string,                // UUID v4
  projectId: string,         // FK to projects.id
  mode: 'engineer' | 'product-design',
  title: string,
  claudeSessionId: string | null,  // Claude CLI session ID for resume
  messages: Array<{
    role: 'user' | 'assistant',
    content: string,
    timestamp: string,       // ISO datetime
  }>,
  createdAt: string,
  updatedAt: string,
}
```

#### `global_config`
```typescript
{
  _id: ObjectId,
  _key: 'singleton',         // Always 'singleton' — only one document
  claudeMdTemplate: string,
  frontendMd: string,
  backendMd: string,
  tools: Array<{
    name: string,
    description: string,
    path: string,
  }>,
  updatedAt: string,
}
```

### Indexes
No explicit indexes are created in code. MongoDB auto-creates `_id` index. Queries filter by `id` (app-level UUID) and `projectId` — these would benefit from indexes at scale but are not created.

### Setup
No migrations needed. MongoDB creates collections on first write. Just ensure MongoDB is running.

---

## API Routes

All routes are prefixed with `/api`.

### Health

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Returns `{ status: 'ok' }` |

### Projects (`routes/projects.ts`)

| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| POST | `/api/projects` | `{ name: string, directory: string }` | `201` Project object | Create a project |
| GET | `/api/projects` | — | Project[] (sorted by createdAt asc) | List all projects |
| GET | `/api/projects/:id` | — | Project or `404` | Get single project |
| PUT | `/api/projects/:id` | `{ name?, directory?, productMd?, engineeringMd? }` | Updated Project or `404` | Update project fields |
| DELETE | `/api/projects/:id` | — | `204` or `404` | Delete project + cascade delete threads |

### Threads (`routes/threads.ts`)

| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| POST | `/api/projects/:projectId/threads` | `{ mode: 'engineer'\|'product-design', title: string }` | `201` Thread object | Create thread (validates project exists) |
| GET | `/api/projects/:projectId/threads` | — | Thread[] (sorted by createdAt desc) | List threads for project |
| GET | `/api/threads/:id` | — | Thread or `404` | Get single thread (with messages) |
| DELETE | `/api/threads/:id` | — | `204` or `404` | Delete thread |

### Chat (`routes/chat.ts`)

| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| POST | `/api/threads/:id/messages` | `{ content: string }` | SSE stream | Send message, stream Claude response |

**SSE Events:**
| Event | Data | Description |
|---|---|---|
| `user-message` | `{ role, content, timestamp }` | Echoes back the stored user message |
| `assistant-chunk` | `{ content: string }` | Partial text delta from Claude |
| `assistant-message` | `{ role, content, timestamp }` | Final stored assistant message |
| `error` | `{ error: string }` | Error message |
| `done` | `{}` | Stream complete |

**Claude CLI spawn details:**
- Binary: `claude`
- Output format: `stream-json`
- Flags: `--verbose`, `--output-format stream-json`, `-p <message>`
- Resume: `--resume <sessionId>` if thread has existing session
- Engineer mode: `--permission-mode bypassPermissions --allowedTools Read,Edit,Write,Bash,Glob,Grep`
- Product Design mode: `--allowedTools Read,Glob,Grep,Bash`
- System prompt appended via `--append-system-prompt`

**Stream JSON event handling:**
- `type: 'system'` → extracts `session_id`
- `type: 'content_block_delta'` → extracts `delta.text` for streaming
- `type: 'assistant'` (non-partial) → extracts full message text (fallback if no deltas received)
- `type: 'error'` → forwards error, detects session resume failures
- `type: 'result'` → extracts `session_id`

**Session recovery:**
If `--resume` fails (detected via stderr or error events mentioning "session" + "not found"/"expired"), the system automatically:
1. Fetches the thread's full message history
2. Builds a recovery prompt with the conversation so far
3. Spawns a new Claude process without `--resume`

### Global Config (`routes/global-config.ts`)

| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| GET | `/api/config` | — | GlobalConfig object | Get global config (returns defaults if not set) |
| PUT | `/api/config` | `{ claudeMdTemplate?, frontendMd?, backendMd?, tools? }` | Updated GlobalConfig | Update config (upsert) |

**Default config (if no document exists):**
```typescript
{
  claudeMdTemplate: '',
  frontendMd: '',
  backendMd: '',
  tools: [],
  updatedAt: <now>,
}
```

### Sync (`routes/sync.ts`)

| Method | Path | Request Body | Response | Description |
|---|---|---|---|---|
| POST | `/api/projects/:id/sync` | — | `{ ok: true }` or `404` | Sync single project to filesystem |
| POST | `/api/config/sync-all` | — | `{ synced: number, projects: string[] }` | Sync all projects to filesystem |

**Files written per project sync:**
1. `<dir>/CLAUDE.md` — assembled from template + project docs
2. `<dir>/docs/standards/frontend.md` — global frontendMd (if non-empty)
3. `<dir>/docs/standards/backend.md` — global backendMd (if non-empty)
4. `<dir>/product.md` — project productMd (if non-empty)
5. `<dir>/engineering.md` — project engineeringMd (if non-empty)

---

## Frontend Routes

| Path | Component | Query Keys Used |
|---|---|---|
| `/` | Index (auto-redirect) | fetches `/api/projects` directly |
| `/projects/$projectId` | Inline placeholder | — |
| `/projects/$projectId/threads/new` | `ThreadSetupForm` | `['threads', projectId]` |
| `/projects/$projectId/threads/$threadId` | `MessagePanel` | `['thread', threadId]` |
| `/projects/$projectId/settings` | `ProjectSettings` | `['project', projectId]`, `['projects']` |
| `/settings` | `GlobalSettings` | `['config']` |

---

## State Management

### Zustand Store (`store.ts`)

```typescript
interface AppState {
  activeProjectId: string | null
  setActiveProject: (id: string | null) => void
}
```

- Persisted to localStorage under key `dialocus-store`
- Only `activeProjectId` is persisted (via `partialize`)
- **Note:** This store is defined but not actively used by any component — the URL params drive project/thread selection instead.

### TanStack Query Keys

| Key | Fetcher | Used By |
|---|---|---|
| `['projects']` | `projectsApi.list()` | `ProjectSidebar` |
| `['project', projectId]` | `projectsApi.get(id)` | `ProjectSettings` |
| `['threads', projectId]` | `threadsApi.list(projectId)` | `ProjectItem` (within sidebar) |
| `['thread', threadId]` | `threadsApi.get(id)` | `MessagePanel` |
| `['config']` | `configApi.get()` | `GlobalSettings` (multiple sections) |

**Query client config:**
- `staleTime`: 5000ms
- `retry`: 1

---

## Component Inventory

| File | Component(s) | Purpose |
|---|---|---|
| `app.tsx` | `App` | Root layout — sidebar (w-64, gray-800) + Outlet |
| `main.tsx` | — | Entrypoint — router setup, QueryClient, ReactDOM render |
| `components/project-sidebar.tsx` | `ProjectSidebar`, `ProjectItem` | Left sidebar: project list, thread list, create/delete |
| `components/message-panel.tsx` | `MessagePanel` | Chat view: orchestrates MessageFeed + Composer, handles SSE streaming |
| `components/message-feed.tsx` | `MessageFeed`, `MessageBubble` | Renders message list: user/assistant bubbles, streaming, errors |
| `components/composer.tsx` | `Composer` | Text input: textarea, Enter-to-send, disabled during streaming |
| `components/thread-setup-form.tsx` | `ThreadSetupForm` | Thread creation: title input, mode toggle (engineer/product-design) |
| `components/project-settings.tsx` | `ProjectSettings` | Project settings: tabbed doc editor, name/dir fields, save/sync |
| `components/global-settings.tsx` | `GlobalSettings`, `ClaudeMdTemplateSection`, `StandardsSection`, `ToolsSection`, `SyncAllSection` | Global config: template, standards, tools, sync all |

---

## API Client (`api.ts`)

Thin wrapper over `fetch`. All functions use `fetchJSON<T>` helper that:
- Sets `Content-Type: application/json`
- Throws on non-ok responses with error message from response body
- Returns `undefined` for 204 responses

```typescript
projectsApi.list()                              // GET /api/projects
projectsApi.get(id)                             // GET /api/projects/:id
projectsApi.create({ name, directory })         // POST /api/projects
projectsApi.update(id, { name?, directory?, productMd?, engineeringMd? })  // PUT /api/projects/:id
projectsApi.delete(id)                          // DELETE /api/projects/:id
projectsApi.sync(id)                            // POST /api/projects/:id/sync

threadsApi.list(projectId)                      // GET /api/projects/:projectId/threads
threadsApi.get(id)                              // GET /api/threads/:id
threadsApi.create(projectId, { mode, title })   // POST /api/projects/:projectId/threads
threadsApi.delete(id)                           // DELETE /api/threads/:id

chatApi.send(threadId, { content })             // POST /api/threads/:id/messages (returns raw Response for SSE)

configApi.get()                                 // GET /api/config
configApi.update({ claudeMdTemplate?, frontendMd?, backendMd?, tools? })  // PUT /api/config
configApi.syncAll()                             // POST /api/config/sync-all
```

---

## Build, Test, Deploy Commands

### Build
```bash
pnpm build          # Runs tsc in api + shared, tsc + vite build in app
pnpm typecheck      # Type-check all packages (tsc --noEmit)
```

### Development
```bash
pnpm dev             # Parallel: tsx watch (api) + vite dev (app)
```

### Per-package
```bash
cd packages/api && pnpm dev          # tsx watch src/index.ts
cd packages/api && pnpm build        # tsc
cd packages/api && pnpm typecheck    # tsc --noEmit

cd packages/app && pnpm dev          # vite
cd packages/app && pnpm build        # tsc -b && vite build
cd packages/app && pnpm typecheck    # tsc --noEmit

cd packages/shared && pnpm typecheck # tsc --noEmit
```

### Tests
No test framework is configured. No test files exist. No test scripts in any package.json.

### Deploy
No deployment configuration. No Dockerfile. No CI/CD. Local development only.

---

## Environment Variables

| Variable | Location | Required | Default | Description |
|---|---|---|---|---|
| `MONGODB_URI` | `packages/api/.env` | No | `mongodb://localhost:27017` | MongoDB connection URI |
| `MONGODB_DB` | `packages/api/.env` | No | `dialocus` (code default), `dialocus_v2` (.env) | Database name |
| `OPENAI_API_KEY` | `packages/api/.env` | No | — | Currently unused (no OpenAI integration) |
| `PORT` | process env | No | `3061` | API server port |

---

## Key Code Patterns

### Zod as Source of Truth
All data shapes defined as Zod schemas in `@dialocus/shared`. Types derived via `z.infer<typeof Schema>`. Validation happens at API boundaries via `.parse(req.body)`.

### UUID Primary Keys
All entities use `uuid.v4()` as `id` field. MongoDB's `_id` is stripped from responses (`const { _id, ...rest } = doc`).

### Singleton Config
Global config uses a single document with `_key: 'singleton'` and upsert on update.

### SSE Streaming
Chat responses use raw `reply.raw.writeHead()` / `reply.raw.write()` to bypass Fastify's response handling and stream SSE events directly.

### Optimistic Updates
The frontend adds user messages to the query cache immediately before the API call completes, then invalidates after streaming finishes.

### Process Lifecycle
Active Claude CLI child processes are tracked in a `Set<ChildProcess>`. On server shutdown (`SIGINT`/`SIGTERM`), all active processes are killed via `SIGTERM`.

### Session Resume + Recovery
Threads store `claudeSessionId`. Subsequent messages pass `--resume <id>`. If resume fails, the system builds a recovery prompt from the thread's message history and starts a fresh session.

---

## Known Technical Debt

1. **No tests.** No test framework configured, no test files anywhere.
2. **No indexes on MongoDB.** Queries on `id` and `projectId` fields would benefit from indexes.
3. **Messages embedded in thread document.** No pagination — entire message history loaded at once. Will not scale to very long conversations.
4. **Zustand store unused.** `useAppStore` is defined with `activeProjectId` but no component reads from it — URL params drive all state.
5. **`OPENAI_API_KEY` in .env but unused.** No OpenAI integration exists.
6. **`workingDirectory` field fallback.** Chat route checks `project.workingDirectory ?? project.directory` but the schema only defines `directory`. This suggests a migration happened or a field was removed.
7. **No input sanitization beyond Zod.** Directory paths from users are passed directly to `spawn()` as `cwd` and to `writeFile()` / `mkdir()`.
8. **No rate limiting or request validation.** Single-user app, but no protection against concurrent conflicting writes.
9. **Tickets directory references features not built.** Many tickets (contexts, screenshot watcher, providers, memory compression, agent spawning) represent planned but unimplemented work.
10. **CORS wide open.** `origin: true` allows all origins.

---

## File Naming Conventions

- All TypeScript source files: `kebab-case.ts` / `kebab-case.tsx`
- React components: one primary export per file, PascalCase function name
- Schema files: named after the entity (`project.ts`, `thread.ts`, `global-config.ts`)
- Route files: named after the resource (`projects.ts`, `threads.ts`, `chat.ts`)
- Package names: `@dialocus/api`, `@dialocus/app`, `@dialocus/shared`
