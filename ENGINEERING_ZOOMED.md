# Dialocus — Engineering Reference

**What this is:** A web UI for managing Claude Code conversations across multiple projects. You define projects (each pointing to a codebase directory), create threads within them, and chat with Claude — which runs as a real CLI subprocess with access to that project's filesystem.

---

## How It Works

The core loop: **User sends a message → API stores it → spawns `claude` CLI as a child process in the project's directory → streams Claude's response back via SSE → stores the final response.**

### The Chat Flow (end to end)

1. **Frontend:** User types a message in a thread. The `MessagePanel` component optimistically adds the user message to TanStack Query's cache, then POSTs to `/api/threads/:id/messages` with `{ content }`.

2. **API receives the message.** Stores the user message immediately in the thread's `messages` array (MongoDB `$push`). Sets up SSE response headers on the raw HTTP response (bypasses Fastify's response handling).

3. **API spawns `claude` CLI** as a child process:
   - `cwd` is set to the project's filesystem directory — Claude operates on real files
   - `--output-format stream-json` gives us newline-delimited JSON events
   - `--resume <sessionId>` continues an existing Claude session (if the thread has one)
   - Mode determines tool access (see Modes below)
   - `--append-system-prompt` injects a mode-specific instruction
   - `--disallowedTools AskUserQuestion` is always set (see Non-Interactive Constraint below)

4. **Stream parsing.** Claude CLI emits JSON events on stdout. The API parses them line by line:
   - `content_block_delta` → extract `delta.text`, forward as `assistant-chunk` SSE event (this is the primary streaming source)
   - `system` or `result` → extract `session_id` for future resume
   - `assistant` (non-partial) → fallback full text if no deltas were received
   - `error` → forward to client, check for session resume failure

5. **On process exit:** The collected assistant text is stored in the thread's `messages` array. The `claudeSessionId` is updated. SSE events `assistant-message` and `done` are sent, then the response ends.

6. **Frontend receives chunks.** `MessagePanel` reads the response body as a stream, manually parsing SSE lines. Each `assistant-chunk` appends to `streamingContent` state. On `done`, it invalidates the thread query to fetch the canonical stored messages.

### Session Resume & Recovery

Threads track `claudeSessionId`. When a thread already has a session, subsequent messages pass `--resume <id>` so Claude has full context without replaying history.

If resume fails (session expired or not found — detected via stderr or error events containing "session" + "not found"/"expired"):
1. Fetch the thread's full message history from MongoDB
2. Build a recovery prompt: all messages formatted as `"User: ... / Assistant: ..."` with "Please continue from where we left off"
3. Spawn a fresh Claude process without `--resume`
4. This only happens once per message (recovery attempts don't retry recovery)

### Modes

Thread mode is set at creation time and determines Claude's capabilities:

| Mode | Permission | Allowed Tools | System Prompt |
|---|---|---|---|
| `engineer` | `bypassPermissions` | Read, Edit, Write, Bash, Glob, Grep | "You have full access to read, write, and execute code." |
| `product-design` | (default) | Read, Glob, Grep, Bash | "You have read-only access. Produce specs and analysis — do not write code." |

Engineer mode gives Claude full write access. Product-design mode restricts to read-only tools — useful for spec writing and analysis without risk of code changes.

### Non-Interactive Constraint (T-083)

Every `claude` process the system spawns runs headless (`-p`/`--print`, single prompt, no streaming-input channel), so the built-in `AskUserQuestion` tool is **unanswerable** — if an agent calls it, the turn stalls or resolves to nothing instead of producing usable output. `--allowedTools` does NOT prevent this: it is a permission allowlist (what runs without prompting), not the tool roster, and `bypassPermissions` makes built-in tools runnable. The only reliable fix is to explicitly disallow the tool.

So **every** spawn passes `--disallowedTools AskUserQuestion` — the four arg builders in `claude-runner.ts` (`buildClaudeArgs`, `summarizeMessages`, `generateProposals`, `draftTicketFromProposal`) and all four `claude` invocations in `run-tickets.sh` (coding, coding retry, QA, handoff recovery). This is purely additive — the `--allowedTools` lists are untouched.

The chat agent (and only the chat agent) additionally gets `NON_INTERACTIVE_NOTE` appended to `fullPrompt` (alongside `DEV_FLOW_REMINDER`, so it applies in both tech-lead and product-design modes): it tells the agent this turn is non-interactive, that it must not call a tool that asks the user a question, but that asking clarifying questions **as plain text** is welcome (the user's next chat message is the answer; the session continues via `--resume`). The one-shot utilities (`summarizeMessages`, `generateProposals`, `draftTicketFromProposal`) and the ticket-runner agents get no such note — they have no human in the loop, so disabling the tool is the whole fix.

---

## Key Subsystems

### Project & Doc Management

A **project** is a machine-independent identity (`name` + `slug`) that **resolves** to a filesystem directory on whatever host the backend runs on. Projects store metadata in MongoDB but their docs (PRODUCT.md, ENGINEERING.md) live on the filesystem as source of truth.

The docs API (`GET/PUT /api/projects/:id/docs/:docType`) reads from and writes to `<projectDir>/PRODUCT.md` or `<projectDir>/ENGINEERING.md` directly, where `<projectDir>` is resolved per-machine (see Per-Machine Path Resolution). The database doesn't store doc content — it's always the filesystem.

### Per-Machine Path Resolution (T-070)

The keystone for multi-device use. A project record no longer stores a host-specific absolute path; it stores a **machine-independent `slug`** (the folder name under the host's projects root). Where that folder actually lives is computed at read time, so the **same MongoDB Atlas record resolves to `/Users/neal/workspace/<slug>` on the original Mac and to whatever a laptop/Linux host points at** — without editing shared config.

`packages/api/src/project-paths.ts` is the single source of truth:
- **`resolveProjectsRoot()`** — `DIALOCUS_PROJECTS_ROOT` env var (machine-local override) if set, else `expandHome(global_config.projectsRoot)`. Throws if the result isn't absolute (same invariant `routes/bootstrap.ts` enforces at derive time). The `global_config` read is a cheap singleton lookup — no caching layer.
- **`resolveProjectDir({ project })`** — `join(await resolveProjectsRoot(), project.slug)`. **Async** because it reads the singleton; it is the single replacement for the old `project.workingDirectory ?? project.directory` expression at ~20 call sites (chat, threads ×3, sync, secrets, deploy, server ×11, projects, proposals). The param is a loose `Record<string, unknown>` so the untyped Mongo docs these routes hold pass without a cast; the slug is validated (throws if missing/non-string).

`slug` and `expandHome` stay defined in `bootstrap/derive.ts` (pure, dependency-free, unit-tested there) and are **re-exported** from `project-paths.ts` so there is exactly one implementation and `derive.ts` keeps zero DB dependencies.

**Schema (`@dialocus/shared`):** `ProjectSchema` gains required `slug`; `directory` becomes optional and **legacy/vestigial** (kept so pre-T-070 records validate; nothing reads it for cwd). `resolvedDirectory` is an optional response-only field the read endpoints attach (`GET /api/projects`, `GET /api/projects/:id`, plus create/update responses) — never stored in Mongo. `CreateProjectSchema` takes `{ name, slug? }` (route derives `slug(name)` when omitted; the bare POST records identity only and does **not** create the directory). `UpdateProjectSchema` no longer accepts `directory` (and never `slug`) — renaming the slug would mean moving the on-disk folder, which is a deliberate out-of-scope follow-up.

**Bootstrap:** `createProjectRecord` persists `slug(params.name)` and stops writing `directory`. The run's own filesystem steps still operate on `params.directory` (derived in `derive.ts` for the run) so the directory is still created at `<projectsRoot>/<slug>` on the bootstrapping host.

**Migration:** `backfillProjectSlugs()` runs once at startup (`index.ts`, after `connectDb`) — chosen over the on-read backfill precedent (`global-config.ts`) because every cwd read now depends on `slug` existing, so backfilling up front means no read site copes with a missing slug and the reconciliation warning is logged once per host, not per request. For each record missing `slug` it sets `slug = basename(directory)` and, if the stored `directory` diverges from the newly-resolved path (a legacy custom-path checkout), logs a greppable `WARN: project <id> (<name>) directory <stored> does not match resolved <resolved>; reconcile by moving the directory or setting DIALOCUS_PROJECTS_ROOT` — it never silently rebinds the path.

**Frontend:** Project Settings shows the directory as a **read-only resolved path** (`project.resolvedDirectory`) with a hint that it's derived per-machine from projects root + slug; the directory-edit input and its save path are gone. Global Settings' projectsRoot hint notes the `DIALOCUS_PROJECTS_ROOT` override.

**Non-goals (this ticket):** no git clone/pull (delivered next in T-071), no secrets changes, no slug renaming/dir moving, no two-backends-on-one-Atlas concurrency guard.

### Git Setup — "This machine" clone / pull (T-071)

The second multi-device piece: given the per-machine path from T-070, actually **make the code present on this host**. A second device pointed at the shared Atlas DB has the project record but no checkout — so it clones from a stored remote; an existing checkout can pull.

**Portable repo identity.** Cloning on a fresh machine can't depend on `gh api user` (it resolves *this* host's login, not the repo's owner), so the project record stores `githubRepo` as the canonical **`owner/repo`** (e.g. `nealfwilliams/dialocus`). It's persisted two ways:
- **Bootstrap.** `provisioning/github.ts`'s `resolveHttpsRemote` now returns `{ url, ownerRepo }` (was just the URL); `ensureRepo`/`pinOriginToHttps` thread `ownerRepo` up through both the create and exists branches. The `createGithubRepo` step calls a new effect `setProjectGithubRepo({ projectId, githubRepo })` after the repo is ensured.
- **Backfill.** `backfillProjectGithubRepos()` runs at startup in `index.ts` **after** `backfillProjectSlugs()` (it relies on slug-based `resolveProjectDir`). For each record missing `githubRepo` it reads `origin` from the host's checkout (`readOriginOwnerRepo` → `git -C <dir> remote get-url origin`, parsed by `parseOwnerRepo` which accepts both `https://github.com/o/r(.git)` and `git@github.com:o/r(.git)`). A record with no checkout here, or whose origin isn't a GitHub remote, is left unset and logged (`WARN: project <id> (<name>) has no githubRepo and no GitHub origin at <dir>; record it from the machine that has the checkout`) — it can be filled from the machine that does have it.

**`packages/api/src/git-ops.ts`** is the only module that runs clone/pull (creation stays in `provisioning/github.ts`). Same never-throws `run` helper as the provisioning primitives, returning `{ ok, error }` with git's stderr:
- **`cloneProject({ ownerRepo, dir })`** — `git clone https://github.com/<ownerRepo>.git <dir>`. HTTPS only (the `gh` credential helper authenticates, matching T-064; never SSH). Creates the projects root (`dirname(dir)`) if missing; refuses (returns `{ ok: false }`) if `dir` is non-empty (`isDirNonEmpty`).
- **`pullProject({ dir })`** — `git -C <dir> pull --ff-only`. **Non-destructive by contract:** a diverged or dirty tree makes the pull *fail*, returning git's stderr; never force, never stash/discard.
- **`getProjectGitStatus({ dir })`** — `{ exists, isRepo, branch?, dirty?, ahead?, behind? }`. Each sub-check tolerates absence (missing dir → `{ exists: false, isRepo: false }`; not a work tree → `isRepo: false`; no upstream → ahead/behind left undefined). Ahead/behind come from `git rev-list --left-right --count @{upstream}...HEAD` (left = behind, right = ahead).

**`routes/git.ts`** (registered in `index.ts`): `GET /api/projects/:id/git-status` (status + `{ githubRepo, resolvedDirectory }`), `POST /clone` (400 if `githubRepo` unset, 409 if dir non-empty, 500 with git's stderr on clone failure), `POST /pull` (400 if not a repo here, 409 with git's stderr on a non-ff/dirty tree). Clone/pull are guarded by an in-memory busy `Set<projectId>` (single-user, same pattern as proposals/bootstrap) returning 409 if an op is already running; the lock is released in a `finally`.

**Frontend.** `this-machine-settings.tsx` renders in the Project Settings overview tab beside the read-only resolved directory, driven by `gitApi.status` (TanStack Query, key `['gitStatus', projectId]`). Absent checkout → Clone (outline; explanation instead of a dead button when `githubRepo` is null); present → branch + dirty/ahead/behind summary and a ghost Pull latest. A successful clone/pull invalidates both `['gitStatus', …]` and `['project', …]` so the rest of Settings becomes usable. Git's error is shown verbatim (it's the actionable message).

**Precondition (documented, not enforced):** clone/pull rely on `gh` being authenticated on this host (same as bootstrap's push path). An auth failure surfaces as git's stderr — acceptable for v1.

**Non-goals:** no branch switching / conflict resolution / force / stash (pull is `--ff-only`, surfaces conflicts for manual handling), no automatic clone-on-open (explicit action), no new GitHub auth mechanism, no cross-machine concurrency/ownership guard, no secrets changes.

### Git tab — diff / commit & push (T-087)

The everyday-git counterpart to "this machine" setup: once the code is present, *ship local changes* — review the diff, commit & push, pull — without dropping to a terminal. Two new `git-ops.ts` functions (same never-throws `run`, returning git's stderr verbatim), so `git-ops.ts` now moves code both onto and *off* the host (creation still stays in `provisioning/github.ts`):
- **`getProjectDiff({ dir })`** → `{ diff, untracked }`. Tracked changes (staged + unstaged) from `git -C <dir> diff HEAD`; on a **fresh repo with no commits** that exits non-zero (no HEAD to diff against) → treated as an **empty diff, not an error**. Untracked files from `git -C <dir> ls-files --others --exclude-standard`, surfaced as a **path list only** — untracked file *content* is deliberately not shown (a pure read, no index mutation). Read-only → **no busy guard**.
- **`commitAndPush({ dir, message })`** → `{ ok, committed, pushed, error? }`. `add -A` → `commit -m <message>` → push. Upstream is probed with `rev-parse --abbrev-ref --symbolic-full-name @{u}`: has upstream → `git push`; none → `git push -u origin HEAD`. The split flags make partial outcomes distinguishable: a failed commit (nothing to commit, or **no git identity** → "Please tell me who you are", surfaced **verbatim and never auto-configured**) returns `committed: false` and does **not** push; a rejected push (remote moved ahead) returns `committed: true, pushed: false`.

**`routes/git.ts`:** `GET /api/projects/:id/git/diff` (404 no project, 400 if `!isRepo`, else `{ ...getProjectDiff(), branch, dirty }`; **read-only, no busy guard**) and `POST /api/projects/:id/git/commit-push` (Zod `z.object({ message: z.string().min(1) }).parse` — throws early on empty; 404/400 guards; **acquires the same `gitBusy` `Set` as clone/pull/setup/install** → 409 on contention, released in `finally`). On `commitAndPush` failure it returns **409** (an expected, actionable git conflict — same status pull uses) with `{ error, committed, pushed }`; on success it returns the refreshed `getProjectGitStatus` merged with `{ githubRepo, resolvedDirectory, committed: true, pushed: true }`.

**Frontend.** `git-tools.tsx` (`GitTools({ projectId })`) is a new Project Settings tab (`SettingsTab` gains `'git'`, button after Overview). It reuses the `['gitStatus', projectId]` query; **no checkout here → it points the user to Overview → This machine and renders nothing else** (doesn't duplicate the clone/setup flow). Sections: status line (same phrasing as This-machine); a **"View changes"** toggle that lazy-loads `gitApi.diff` (query key `['gitDiff', projectId]`, `enabled` only when expanded, like the dev-server logs modal) into a scrollable monospace `<pre>` with per-line coloring (`+` green, `-` red, `@@` cyan, else gray) above an untracked-files list, plus a Refresh; a commit-message `<textarea>` + single **"Commit & push"** primary button (disabled when message empty / `!dirty` / pending) that on success clears the message and invalidates `['gitStatus']`, `['gitDiff']`, and `['project']`; and a **Pull latest** reusing `gitApi.pull`. `fetchJSON` throws on the 409, so a partial failure (missing identity, rejected push) surfaces as the thrown Error's message shown verbatim in red. The existing pull surfaces (header `pull-latest-button.tsx`, This-machine panel) are left in place.

### Sync System (CLAUDE.md Assembly)

The sync system assembles a CLAUDE.md file for each project from a global template + project-specific docs. This is how you propagate standards to Claude across all projects.

**How it works:**
1. Global config stores a `claudeMdTemplate` — a template string with placeholders: `{{product.md}}`, `{{engineering.md}}`, `{{frontend.md}}`, `{{backend.md}}`, `{{tools}}`
2. On sync, the API reads PRODUCT.md and ENGINEERING.md from the project's filesystem
3. Replaces placeholders with actual content (frontend/backend standards come from global config, tools get formatted as a bullet list)
4. Writes the assembled result to `<projectDir>/CLAUDE.md`
5. Also writes `docs/standards/frontend.md` and `docs/standards/backend.md` if global standards are non-empty

Sync is triggered manually — either per-project (`POST /api/projects/:id/sync`) or all at once (`POST /api/config/sync-all`).

### Global Config

A singleton document in MongoDB (`_key: 'singleton'`, upserted on write). Stores:
- `claudeMdTemplate` — the CLAUDE.md template with `{{placeholder}}` syntax
- `frontendMd` / `backendMd` / `deploymentMd` — shared standards propagated to all projects on sync (written as `FRONTEND.md` / `STANDARDS.md` / `DEPLOYMENT.md` siblings of CLAUDE.md)
- `tools` — array of `{ name, description, path }` objects, formatted into the template

### Process Lifecycle

Active Claude CLI child processes are tracked in a `Set<ChildProcess>`. This matters for:
- **Client disconnect:** If the browser closes the connection, the spawned Claude process is killed via SIGTERM
- **Server shutdown:** `SIGINT`/`SIGTERM` handlers kill all active processes, close the Fastify server, and disconnect from MongoDB

---

## Data Model

### Project
```
projects collection
├── id: UUID (app-level primary key, all queries use this)
├── name: string
├── slug: string (machine-independent identity; folder name under projectsRoot)
├── githubRepo?: string (portable owner/repo remote identity for cloning — T-071)
├── directory?: string (LEGACY/vestigial — no longer read for cwd; kept for old records)
├── ticketEffort?: 'low'|'medium'|'high'|'xhigh'|'max' | null (per-project ticket-runner effort override, T-102; absent/null → GlobalConfig.ticketEffort)
├── createdAt / updatedAt: ISO datetime strings
```
Read endpoints additionally attach `resolvedDirectory` (the per-machine absolute path = projectsRoot + slug) — computed, never stored. See Per-Machine Path Resolution.

A project is a thin pointer. Its real content (docs) lives on the filesystem. Deleting a project cascades to delete all its threads.

### Thread
```
threads collection
├── id: UUID
├── projectId: UUID → projects.id
├── mode: 'engineer' | 'product-design' (set at creation, never changes)
├── title: string
├── claudeSessionId: string | null (tracks Claude CLI session for resume)
├── model: string | null (per-thread chat model override, T-090; null → GlobalConfig.chatModel)
├── effort: 'low'|'medium'|'high'|'xhigh'|'max' | null (per-thread chat effort override, T-101; null → GlobalConfig.chatEffort)
├── messages: Message[] (embedded array, grows with each exchange)
├── createdAt / updatedAt: ISO datetime strings
```

**Model override (T-090):** `model` is editable after creation (unlike `mode`) via
`PUT /api/threads/:id/model` (Zod `UpdateThreadModelSchema` — non-empty string).
Setting it does **not** reset `claudeSessionId`. A chat turn resolves the effective
model as `thread.model ?? GlobalConfig.chatModel` (`resolveChatModel` in
`routes/chat.ts`).

**Effort override (T-101):** `effort` mirrors `model` exactly — edited via
`PUT /api/threads/:id/effort` (Zod `UpdateThreadEffortSchema` — must be one of
`EFFORT_LEVELS`), no session reset, resolved as `thread.effort ??
GlobalConfig.chatEffort` (`resolveChatEffort` in `routes/chat.ts`) and passed as
`--effort` on every chat spawn (including the session-recovery re-spawn). New
threads always start at `null` (no creation-form input, unlike `model`); compress
carries both overrides onto the rebuilt thread. Chat spawns only — the other
`claude-runner.ts` spawns pass no `--effort`; the ticket runner has its own
three-layer effort setting (T-102, see "Ticket-runner effort" under Global Config).

Messages are embedded in the thread document — the entire conversation is a single MongoDB document. There's no pagination; the full history loads on every fetch. This is fine for the current scale but won't work for very long conversations.

**Message shape:** `{ role: 'user' | 'assistant', content: string, timestamp: ISO datetime }`

Messages are append-only. User messages are stored before Claude responds. Assistant messages are stored after the full response is collected.

### Global Config
```
global_config collection (single document)
├── _key: 'singleton'
├── claudeMdTemplate: string
├── frontendMd / backendMd: string
├── tools: Array<{ name, description, path }>
├── chatModel / summarizeModel / proposalModel / draftTicketModel: string (T-090; per-spawn-task model defaults, each ≥1 char, default DEFAULT_MODEL)
├── ticketModel: string (T-091; ticket-execution agent model, ≥1 char, default DEFAULT_MODEL; Project.ticketModel and a per-ticket marker override it — T-107)
├── chatEffort: 'low'|'medium'|'high'|'xhigh'|'max' (T-101; chat-spawn effort default, default DEFAULT_EFFORT = 'xhigh')
├── ticketEffort: 'low'|'medium'|'high'|'xhigh'|'max' (T-102; ticket-runner effort default, default DEFAULT_EFFORT = 'xhigh')
├── updatedAt: ISO datetime
```

**Model defaults (T-090):** the four `*Model` fields are the per-spawn-task
defaults. `getConfig` backfills them to `DEFAULT_MODEL` (`claude-opus-4-8`) for docs
persisted before T-090, so old singletons keep the prior behavior. The shared source
of truth — `DEFAULT_MODEL` and the fallback `MODEL_SUGGESTIONS` — lives in
`packages/shared/src/models.ts`. The UI picker's field is free text (aliases or full
ids), so any string is accepted.

**Chat effort default (T-101):** `chatEffort` is the reasoning-depth level chat
spawns pass as `--effort`; it backfills to `DEFAULT_EFFORT` (`'xhigh'`, Claude
Code's current CLI default) the same way, so pre-T-101 singletons behave
identically. Unlike the model fields it is a **fixed enum** (`EFFORT_LEVELS` in
`packages/shared/src/models.ts`) — the UI is a plain select, no probe, no free
text, and an invalid value is rejected at the schema.

**Live model picker (T-093):** the picker's dropdown dialog asks Claude for the
current models on open rather than reading a static list. `probeAvailableModels({ cwd })`
in `claude-runner.ts` spawns `claude --model haiku -p '<prompt>' --output-format
stream-json --verbose --permission-mode bypassPermissions --disallowedTools
AskUserQuestion` with **no** file tools — the prompt is verbatim `what models do you
have access to? return text as json list of string. your response should only be
valid json`. It reuses `collectAssistantText` (now with an optional `timeoutMs`,
here ~30s). Parsing is factored into the exported, subprocess-free
`parseProbedModels(text)`: extract first `[`…last `]` (same tolerance as
`generateProposals`), `JSON.parse`, validate with `z.array(z.string().min(1)).min(1)`,
dedupe preserving order; it **throws** on a missing/malformed/empty/non-string array.
`GET /api/models` (`routes/models.ts`, registered in `index.ts`) owns the fallback so
the UI never errors. The route takes an injectable `probe` seam (defaulting to the real
function) so every path is unit-testable without a live spawn, and resolves `cwd` from
the same `dialocusRoot()` that `routes/server.ts` uses (now exported).

**Model-probe cache (T-105) — this reverses T-093's explicit no-cache decision.** The
old design made every dialog-open pay a seconds-long probe; the route now remembers the
**last successful probe** for the life of the process. Still no catalog collection, no
TTL, no singleton — just a `let cachedModels: string[] | null` held in the
`registerModelRoutes` **closure**, not at module scope, so test instances (and the
injected `probe` seam) stay isolated from each other. A dev-server restart clears it,
which is fine: the list changes rarely. The querystring is Zod-parsed
(`{ refresh?: string }`); `refresh` present bypasses the cache. Semantics, exactly:

- cache hit and no `refresh` → return it as `source: 'cache'`, no spawn.
- miss, or `?refresh=1` → probe. Success **writes the cache** → `source: 'probe'`.
- probe throw → log, and **never write or clear** the cache. Cached list present (only
  reachable via `refresh`, since a non-refresh hit returned early) → serve it as
  `source: 'cache'`. Otherwise → `{ models: [...MODEL_SUGGESTIONS], source: 'fallback' }`.

Two consequences worth holding onto: `source` is a **three-value enum** (`'probe'` means
a live answer *this request*, and is the only thing that populates the cache), and a
**transient failure never sticks until restart** — because failure leaves the cache empty,
the next non-refresh request re-probes rather than serving `fallback` forever.
`probeAvailableModels` itself is unchanged and stays cache-free; the cache lives entirely
in the route.

The frontend `ModelCombobox` fetches with react-query `useQuery({ queryKey: ['models'],
queryFn: () => modelsApi.list(), enabled: open, staleTime: 0, refetchOnMount: 'always' })`,
so no request fires until the chevron opens the dialog. `staleTime: 0` is now kept for a
*different* reason than T-093's: the per-open re-ask is a cheap cache hit on the server,
and it keeps a long-lived tab converged with one that just hit Refresh. That **Refresh**
button is a `useMutation(() => modelsApi.list({ refresh: true }))` whose `onSuccess` does
`setQueryData(['models'], result)` — `['models']` stays the single source, so the list
updates in place with no refetch. It's a ghost button (the rows are the main affordance),
disabled with a spinner while re-probing. If a refresh returns `source: 'cache'` the probe
failed and the server kept the last known list, which looks like nothing happened — so the
dialog shows a muted "Couldn't refresh — showing the last fetched list." note, reset when
the dialog closes so a stale note doesn't greet the next open. The separate
`source === 'fallback'` note is unchanged. Picking a row calls `onChange` and closes; the
field stays the free-text source of truth for custom/pasted ids.

**Ticket-execution model (T-091, three-layered by T-107):** the fifth field,
`ticketModel`, is the coding agent that `scripts/run-tickets.sh` spawns to implement a
queued ticket. Because that runner is a bash script distributed into each managed
project at run time (it can't import `GlobalConfig`), the value reaches it through the
process **environment**, not a config read. The ticket-run route in
`packages/api/src/routes/server.ts` resolves `getConfig()` and spawns the script with
`resolveTicketRunEnv({ config, project })`, a pure, exported (thus unit-testable)
helper that returns the process env plus `DIALOCUS_TICKET_MODEL` and
`DIALOCUS_TICKET_EFFORT` (T-102, below). This deliberately keeps the runner's env free
of project secrets (the T-077 blast-radius choice) while adding exactly these two
variables — mirroring `resolveLaunchEnv` for the dev server.

Since **T-107** the model resolves in the same **three layers** as effort, split the
same way between API and script:

```
effective ticket model = ticket marker ?? Project.ticketModel ?? GlobalConfig.ticketModel
```

`resolveTicketRunEnv` collapses `project.ticketModel ?? config.ticketModel` into
`DIALOCUS_TICKET_MODEL` at spawn time; the script reads
`TICKET_MODEL="${DIALOCUS_TICKET_MODEL:-claude-opus-4-8}"` near the top, then
`ticket_model()` resolves the **per-ticket marker** over it into the script-level
`CURRENT_TICKET_MODEL` (which `run_qa_agent` also reads, like `CURRENT_TICKET_EFFORT`).
All **four** `claude` call sites — the **coding** agent, the **coding-retry**
iteration, the **QA** check, and the **handoff-recovery** call — pass
`--model "$CURRENT_TICKET_MODEL"`. All four share the one resolved model (QA/recovery
are not split onto a separate setting), and the `:-claude-opus-4-8` fallback means a
script invoked directly (outside the app) still runs on the prior hardcoded model.
`$TICKET_MODEL` survives *only* as that env-fed fallback inside `ticket_model()`.

Unlike effort, the model is **free text at every layer** — model ids can't be
enumerated the way effort levels can, so `Project.ticketModel` is `z.string().min(1)`
and the marker accepts any whitespace-free token. A well-formed but nonexistent id
fails at spawn, exactly as it would if typed into the global setting; validating
against a probed list would make a freshly-shipped model unusable. `ticket_model()`
must never exit non-zero (`set -e`) and warns on stderr for a marker-shaped line that
isn't the full shape (e.g. spaces in the value), so a malformed marker leaves a trace
instead of silently running on the fallback. Its pattern is a **mirror contract** with
`parseTicketModel()` in `server.ts` (which the queue endpoint uses to report each row's
`model` — null when absent or unreadable, never a failed row) and, since T-109, with
`setTicketMarker()` in the same file, which **writes** that line. `getConfig` backfills
`ticketModel` to `DEFAULT_MODEL` for pre-T-091 singletons — no migration;
`Project.ticketModel` is simply absent on old records, and `??` treats absent and
stored-null alike.

**Ticket-runner effort (T-102):** the same four `claude` call sites also always pass
`--effort`, resolved in three layers: per-ticket marker → `Project.ticketEffort` →
`GlobalConfig.ticketEffort` (backfills to `DEFAULT_EFFORT = 'xhigh'` like
`chatEffort`; fixed enum, no free text). Delivery splits by layer: the API collapses
project → global into `DIALOCUS_TICKET_EFFORT` at spawn time (`resolveTicketRunEnv`;
`Project.ticketEffort` is nullable-cleared by `PUT /api/projects/:id`, read with
`??`), while the **per-ticket marker** — a line exactly matching `Effort: <level>`
at column 0 of the ticket file — is resolved by the script itself, per ticket
(`ticket_effort()`, into the script-level `CURRENT_TICKET_EFFORT` that
`run_qa_agent` also reads). So in `--all` mode each ticket gets its own effort,
while a project/global change only applies from the next run (env is fixed at
spawn). `ticket_effort()` must never exit non-zero (`set -e`, same caveat as
`ticket_id_from_filename`) and warns on stderr for a marker-shaped line with an
invalid level (a typo must leave a trace). The marker pattern is a **mirror
contract** with `parseTicketEffort()` in `server.ts`, which the queue endpoint uses
to report each ticket's `effort` (null when absent or the file is unreadable —
never a failed row) so the UI can render the row's control. T-102 scoped the ticket
**model** out of the project layer; **T-107 reversed that** — model and effort now
share the same three-layer shape. UI: "Ticket effort (default)" select in Global
Settings → Models; a ghost-text select on the Tickets tab next to Run Next / Run All
whose "default" option is labeled with the live global value (picking it saves
`ticketEffort: null`); per-ticket markers are set from the row itself (T-109, below).

**Per-ticket markers, written from the row (T-109).** The marker mirror-contract now
has **three** parties, not two, and `MARKER_PATTERNS` in `server.ts` is the one place
the TS side spells them:

1. `ticket_effort()` / `ticket_model()` in `run-tickets.sh` — the **reader that
   decides a run's flags**. It is the authority; the other two exist to agree with it.
2. `parseTicketEffort()` / `parseTicketModel()` — the reader the queue rows display.
3. `setTicketMarker({ content, marker, value })` — the **writer** the row controls
   save through.

A pattern that drifts fails silently and asymmetrically: the UI shows a marker the
runner ignores, or writes one it can't see. `setTicketMarker` removes the first line
matching that marker's pattern, then (for a non-null value) re-inserts it directly
under the title — the first `# ` line, or index 0 when the file has none. Consequences
worth knowing: setting a marker **moves** a mid-file marker up under the title; setting
the same value twice is idempotent; and setting one marker never touches the other's
line. Column-0 anchoring is what lets a ticket file discuss its own markers inline-coded
or indented (this ticket, T-102, and T-107 all do) without setting them.

Persistence is `PUT /api/projects/:id/tickets/:filename/markers`, Zod
`{ model?: string|null, effort?: EffortSchema|null }` — `model` validated as `/^\S+$/`,
the exact token the marker grammar accepts, so the endpoint can't write a line the
runner's grep will never match. Each **present** key sets (or, when null, clears) its
marker; an **absent** key is untouched, which is how one control saves without knowing
the other's value. Body parsed with `safeParse` → explicit 400 (there is no global
Fastify error handler; a bare `.parse()` throw would surface as a 500). 404 when the
ticket file doesn't exist.

**No run-lock guard, deliberately** — the asymmetry to internalize. Move (T-104) and
delete (T-108) rewrite a **list** file and take a 409 while `logs/.running` is held,
because the runner rewrites `queue.txt` itself in `mark_complete`/`mark_failed`. This
route rewrites ticket **content**, the same class of edit as an editor-modal save,
which has always been unguarded. The runner greps a ticket's markers once, at
`run_ticket()` start, so a mid-run edit either lands before that read or governs the
next run — there is no torn state in between. Rule of thumb for a future handler: *does
it rewrite a list file? then it needs the 409.*

Frontend: `ModelPickerDialog` is the dialog half of `ModelCombobox`, extracted into the
same file (`model-combobox.tsx`) so both the field-plus-chevron comboboxes and the
row's field-less model chip drive one picker. It gains two affordances that stay hidden
for the combobox case: a free-text id input (`showCustomIdInput`), and a
`onUseProjectDefault` callback which **doubles as the "a marker is set" signal** — the
row passes it only when there's an override to clear, the combobox never passes it
(an always-editable field clears by being emptied). `ticket-marker-controls.tsx` owns
one mutation for **both** controls per row, so a model save and an effort save can't
overlap on the same file (each rewrites the whole ticket; the loser of a race would
write back pre-winner content). Its `onSuccess` invalidates `['ticketQueue', projectId]`
**and** `['ticketContent', projectId, filename]` — without the second, opening the
editor right after a marker save would load pre-save content and re-save over the
marker. Controls render only on `ticket.pending` rows (queue and backlog alike);
✅/❌ history rows keep the read-only `TicketMarkerBadges`. Row buttons are `px-2 py-1
text-xs` to match the adjacent Backlog/Promote/Delete — the same "match the row, not
the 44px touch target" call T-107/T-108 made — and the control wrapper stops click
propagation so the row still opens the editor modal.

### Relationships
- Project → Thread: one-to-many (cascade delete)
- Thread → Message: one-to-many (embedded, append-only)
- Global Config: standalone singleton, consumed during sync

### ID Strategy
All entities use `uuid.v4()` as the `id` field. MongoDB's `_id` (ObjectId) exists but is stripped from all API responses via destructuring (`const { _id, ...rest } = doc`). All queries filter by the app-level `id`, not `_id`. No explicit indexes are created — this would need attention at scale.

---

## Patterns and Conventions

### Zod as Source of Truth
All entity shapes are defined as Zod schemas in `@dialocus/shared`. Types are derived via `z.infer<typeof Schema>`. Validation happens at API boundaries — routes call `Schema.parse(req.body)` which throws on invalid input (Fastify's default error handler returns 500).

### Database Access
No ORM, no BaseModel. Each route file defines a local `col()` function returning the MongoDB collection, then uses the native driver directly (`insertOne`, `findOne`, `findOneAndUpdate`, `deleteOne`, `updateOne`). Queries are inline in route handlers.

### Route Registration
Routes are organized by resource in `packages/api/src/routes/`. Each file exports a `registerXRoutes({ app })` function that takes the Fastify instance and registers endpoints. The server entry point calls each registration function explicitly — no auto-discovery.

### SSE Streaming
Chat responses bypass Fastify's response handling entirely. The route writes directly to `reply.raw` (Node's `http.ServerResponse`) with `writeHead` + `write` + `end`. This is necessary because Fastify expects to own the response lifecycle, but SSE needs manual control.

### Frontend State
- **Server data:** TanStack Query (staleTime 5s, retry 1). Query keys follow `['entity', id]` or `['entities', parentId]` pattern.
- **Global UI state:** Zustand store (`store.ts`) with `activeProjectId` persisted to localStorage. Also holds the mobile sidebar drawer flag — `isSidebarOpen` + `openSidebar`/`closeSidebar`/`toggleSidebar`, **excluded from `partialize`** so it never persists. Both `App` (hamburger, scrim) and navigation read/write it without prop drilling. URL params still drive most other state.
- **Streaming state:** Local React state in `MessagePanel` (`isStreaming`, `streamingContent`, `streamError`). Not in any store because it's ephemeral and component-scoped.
- **Mutations:** TanStack Query mutations with `onSuccess` invalidation of related queries.

### Frontend-Backend Communication
Thin fetch wrapper in `api.ts`. `fetchJSON<T>()` handles content-type, error extraction, and 204 responses. Chat is special — `chatApi.send()` returns the raw `Response` for manual stream reading. Vite proxies `/api`, `/ws` (with `ws: true`), and `/events` to the API server during dev.

**The turn-stream websocket connects same-origin (T-096).** `turnStreamUrl` in `useThreadChat.ts` builds `ws(s)://<window.location.host>/ws/turns/<turnKey>` — protocol follows the page (`https:` → `wss:`), host is the page's host verbatim, no port ever hardcoded. The client must never target `:3061` directly: locally the Vite `/ws` proxy forwards to the API, and over Tailscale `tailscale serve` exposes only 443, so a direct `:3061` connection has nothing terminating TLS and fails silently (`ws.onerror`/`onclose` swallow it) — messages send but no chunks ever arrive. That was the pre-T-096 bug.

---

## How to Run

```bash
pnpm install
pnpm dev          # scripts/dev.mjs: auto tailscale serve (when available) + API (:3061) + frontend (:3060) in parallel
```

**Prerequisites:** Node.js >= 22, pnpm, MongoDB on localhost:27017, `claude` CLI on PATH.

### Tailscale dev serving (T-094)

`pnpm dev` = `node scripts/dev.mjs`: detect a running Tailscale → spawn `tailscale serve --https=443 http://localhost:3060` as a **foreground child** → spawn the previous `pnpm --parallel -r run dev` with inherited stdio. Sharp edges:

- **macOS app-bundle CLI fallback.** The Mac App Store install does not put `tailscale` on `PATH`; the wrapper falls back to `/Applications/Tailscale.app/Contents/MacOS/Tailscale`. Both candidates are probed with `status --json`; usable only when `BackendState === "Running"` and `Self.DNSName` is present (trailing dot stripped — MagicDNS names come back FQDN-style). The pure parse lives in `scripts/dev-tailscale.mjs` (`evaluateTailscaleStatus`/`tailscaleAppUrl`), covered by `scripts/dev-tailscale.test.mjs` (`node --test`).
- **Foreground serve IS the teardown.** No `--bg`: the HTTPS:443 → :3060 mapping exists only while the child lives, so killing dev (SIGINT/SIGTERM or dev exiting) removes it — verified: no leftover process, `tailscale serve status` shows no config. Never use `tailscale serve reset`; it would clobber unrelated serve config on the machine.
- **Never fatal.** CLI missing / not running / serve dying mid-session → one `WARN:` line and a normal localhost-only session (dev's exit code propagates). Escape hatch: `DIALOCUS_NO_TAILSCALE=1`.
- **One-time tailnet toggle.** On a tailnet where Serve/HTTPS was never enabled, `tailscale serve` prints "Serve is not enabled on your tailnet" + an enable URL **to stdout and waits** (it binds once the toggle is flipped in the admin console). The wrapper watches for this and surfaces it as a `WARN:` — otherwise the printed HTTPS URL would just be dead. Note Tailscale HTTPS certs put the machine name in public CT logs (their flow says so).
- **Vite 6 `allowedHosts` is required.** The DNS-rebind guard 403s the MagicDNS `Host` header; `server.allowedHosts: ['.ts.net']` in `packages/app/vite.config.ts` allows it (leading dot = any subdomain). Verified: ts.net Host header → 200, `/api` and a `/ws/turns/:key` 101 upgrade work through the chain.
- **HMR needs no config** (verified from the injected `/@vite/client` constants): with `server.hmr` unset, `socketProtocol = null || (https ? "wss" : "ws")` and host/port derive from the page origin — so the ts.net page uses `wss://<host>.ts.net` (443, proxied by serve, which passes websockets) while `localhost:3060` keeps plain `ws://localhost:3060`. Do not hardcode `clientPort: 443`; it would break the localhost origin.
- The `/events` vite proxy entry (and the SW denylist entry) is **vestigial** — no `/events` route exists in the API anymore; streaming rides `/api` fetch-streamed responses and `/ws/turns/:turnKey`. T-094's "nothing hits `:3061` from outside" had one exception: `useThreadChat` hardcoded `:3061` into the turn-stream websocket URL, so streaming was dead over Tailscale (send worked via the `/api` proxy, chunks never arrived). Fixed in T-096 — the client now connects same-origin via `turnStreamUrl` (see Frontend-Backend Communication).

**Environment** (`packages/api/.env`):
```
MONGODB_URI=mongodb://localhost:27017
MONGODB_DB=dialocus_v2
DIALOCUS_SECRETS_KEY=<passphrase>   # unlocks the encrypted secrets store; SAME value on every machine. Optional: env WINS, else the per-host ~/.dialocus/secrets-key file (UI-settable, T-074). Neither = Secrets tab locked, rest of app runs.
```

No migrations needed — MongoDB creates collections on first write.

---

## Dev Server Log Capture

When `POST /api/projects/:id/server/start` spawns the dev server process:
1. `mkdirSync(<projectDir>/logs, { recursive: true })` ensures the logs directory exists.
2. `openSync(<projectDir>/logs/dev-server.log, 'w')` opens the file for writing, clearing any previous log.
3. The file descriptor is passed as both `stdout` and `stderr` in the `stdio` array: `['ignore', fd, fd]`. This routes all process output directly to the file without buffering in the API process.
4. `closeSync(fd)` is called immediately after `spawn` — the parent closes its copy, the child process holds the file open.
5. The log path is stored in `devServerLogPaths: Map<string, string>` alongside the process entry in `devServerProcesses`. Both maps are cleared on `close`/`error` events.

**`getDevServerLogPath(projectId: string): string | null`** — exported from `server.ts`. Returns the log path if a process is currently tracked for that project, or `null` otherwise. Used by `chat.ts` to conditionally pass the path to `runClaude`.

**`GET /api/projects/:id/server/logs`** — reads `<projectDir>/logs/dev-server.log` and returns `{ content: string }`. Returns `{ content: '' }` if the file doesn't exist (server hasn't been started yet).

**Prompt injection in `buildClaudeArgs`:** If `devServerLogPath` is provided, the following note is inserted between the user prompt and `DEV_FLOW_REMINDER`:
```
App is running. Combined dev server logs (frontend and backend output interleaved) are available at <devServerLogPath>. The file may be large — grep or tail is recommended.
```
This fires on every message while the server is running (not just the first turn), since the log path is looked up fresh from `devServerLogPaths` in the chat route on each request.

### Secrets injection at launch (T-077)

The dev server is spawned with `env: await resolveLaunchEnv({ projectId: id })` (exported from `server.ts`) instead of the bare `{ ...process.env }`. `resolveLaunchEnv` reads the project's secrets store and resolves the **`local`** environment (`resolveEnvironment({ store, env: 'local' })` — shared overlaid with `byEnvironment.local`, the set T-076 capture lands values in), then returns `{ ...process.env, ...resolved }`. **Merge precedence:** project secrets are spread last, so on a key collision the project value wins over the API's own env, while non-secret keys the child needs (`PATH`, `HOME`, …) still pass through. No `.env` file is ever written — the values reach the process purely through its environment.

**Vite `VITE_*` behavior:** Vite exposes `VITE_`-prefixed keys present in the dev server process's `process.env`, so any injected `VITE_*` secret reaches the frontend at runtime — no extra wiring.

**Locked / empty fallback (never blocks launch):** a locked host (no key) makes `readSecretsStore` throw `SecretsLockedError`; `resolveLaunchEnv` catches it and returns `{ ...process.env }`. A project with no secrets doc yields a fresh store → `resolveEnvironment` → `{}`, which naturally degrades to the same merge. Both paths log a greppable, **values-never-logged** `INFO:` line (`injected N project secrets` / `secrets locked; launched with process env only`). `readStore` is an injectable parameter (default `readSecretsStore`) only so the locked path is unit-testable on a host that has a real key — mirrors `gh = runGh` in `routes/secrets.ts`.

**Ticket-runner exclusion (deliberate):** the ticket runner (`POST /tickets/run` → `spawn('bash', ['scripts/run-tickets.sh'], …)`) is intentionally **not** given the project's runtime secrets — a coding/QA agent with, say, the prod `MONGO_URI` in its env is a larger blast radius than a dev server. It inherits only the API's own env; a one-line comment at the spawn marks this as a choice, not an oversight.

### Set up this machine — dependency install + orchestration (T-078)

The runnable-host capstone over T-071 (clone) and T-077 (inject): a freshly-cloned checkout has no `node_modules`, so **`packages/api/src/deps-ops.ts`** installs them, the values-less sibling of `git-ops.ts`. Same never-throws `run` helper; the decision logic is pure so it's unit-tested without running installs (`deps-ops.test.ts`):

- **`detectPackageManager({ lockfiles })`** — `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` or none → npm (npm is the safe default and writes its own lockfile).
- **`parseWorkspaceGlobs({ pnpmWorkspaceYaml?, rootPackageJson? }`)** — the repo's workspace package globs: pnpm's `pnpm-workspace.yaml` `packages:` list (parsed by a tiny hand-rolled block reader — no YAML dep) or the root `package.json` `workspaces` (array or `{ packages: [] }`). `[]` when the repo declares no workspace.
- **`isCoveredByWorkspace({ relDir, globs })`** — glob-matches a nested package dir against the workspace globs (`**` spans `/`, a single `*` doesn't; `!`-prefixed globs exclude, matching pnpm). A covered dir is handled by the root install; an uncovered one (e.g. lexome's `todo/manager/server` under a `packages/*`-only workspace) needs its own.
- **`installDeps({ dir })`** — root install first (covers all workspace packages), then walk for nested `package.json` dirs (excluding `node_modules`/`.git`), install each uncovered one with its own detected manager. Returns `{ ok, locations[] }` where each location is `{ relDir, dir, packageManager, ok, error }` (stderr on failure) — so a partial failure (root ok, subpackage failed) is structured, never a single opaque boolean. A repo with no workspace config has `globs=[]`, so every nested package.json is its own install.

**Routes (`routes/git.ts`).** `POST /api/projects/:id/setup` = clone-if-absent (400 if no `githubRepo` and no checkout, 500 with git's stderr on clone failure) → `installDeps`, returning git status + `{ cloned, install }` (`cloned: false` = was already present). `POST /api/projects/:id/install` installs into an existing checkout (400 if absent). Both reuse the **same** `gitBusy` `Set<projectId>` as clone/pull (renamed in comment to "checkout-mutating op") → 409, so an install can't race a clone on the same dir; released in `finally`. The global button drives the per-project `setup` route (one "set up a project" code path), not a separate orchestrator.

**Frontend.** Three surfaces, all reusing `gitApi.setup`/`install`/`pull`: (1) the This-machine panel (`this-machine-settings.tsx`) — "Set up on this machine" when absent, "Install dependencies" + "Pull latest" when present, each rendering per-location install results; (2) the global "Set up this machine" in Global Settings (`setup-machine-section.tsx`), confirmed via the shared `Dialog`, with logic in the `setup-machine.ts` hook + Zustand store — **the FRONTEND.md split: the project list and each setup's result are React Query server state; the in-flight per-project progress (`queued`/`running`/`done`/`failed`) is Zustand orchestration state.** It fans out one project at a time (gentler on a small host, clearer trail) and a thrown setup is caught per-project so the loop continues; each completion invalidates that project's `['gitStatus', id]` + `['project', id]`. (3) `pull-latest-button.tsx` in the ProjectSettings header (renders only when `isRepo`). **Caveat (documented):** lexome has no root `dev` script — installs fine, won't start from the dev-server button.

### Host bootstrap CLI — `npm run bootstrap` (T-088)

The terminal-side first step that makes a **fresh clone** runnable before `pnpm dev`, resolving the chicken-and-egg the rest of multi-device assumes away: `MONGODB_URI` (`db.ts` reads it from `process.env`; default `mongodb://localhost:27017` is wrong on a new host) and the encryption key (`secrets-crypto.ts` needs `DIALOCUS_SECRETS_KEY` or `~/.dialocus/secrets-key`) **can't** come from the store, because reaching/decrypting the store requires them. Entry: root `npm run bootstrap` → `pnpm --filter @dialocus/api bootstrap-host` → `scripts/bootstrap-host.ts`. The split mirrors `capture-env`: the **script** is imperative I/O (`readline/promises` prompts, sequencing, the checklist); **`host-bootstrap.ts`** holds the testable pieces.

- **`mergeEnvContent({ existing, updates })`** (pure) — the only `.env` file-format logic. Walks the existing text line-by-line: comments/blanks/unrelated keys pass through **verbatim**, a key present in `updates` is rewritten **in place** (no duplicate), and new keys are **appended** in insertion order. Values are quoted only when needed (whitespace/`#`/quote chars), single-quotes by default (literal in dotenv), double-quotes-with-escaped-`"` when the value itself has a single quote. Trailing-newline normalized so appends never land past a blank line.
- **`selectPulledDownEnv({ resolved })`** + **`HOST_SPECIFIC_ENV_KEYS`** — the pull-down (step 6) materializes the self-store's `local` set into `.env` *except* the host-owned keys (`MONGODB_URI`/`MONGODB_DB`/`DIALOCUS_PROJECTS_ROOT`), which this host's prompts own and the source host's values must not clobber. The exclusion set is a named constant so the test asserts it.
- **`verifySelfStoreKey({ findSelfProject, readStore })`** — looks the `dialocus` self-project up (by the **same `SELF_SLUG`** now exported from `self-secrets.ts`) and reads+decrypts its store. Missing row → `selfProjectId: null` (key unproven, warn + continue); decrypt/`SecretsLockedError` → `keyDecrypts: false` (wrong key, re-prompt). Collaborators injected like `resolveSelfSecret`, so the test runs it against **real Mongo** with the real `readSecretsStore` (a seeded encrypted store: right key decrypts, wrong key surfaces the failure).

**Sequence (`main`):** prompt projects root (`expandHome` + `isAbsolute`, set `DIALOCUS_PROJECTS_ROOT`) → `establishMongoUri` (precedence **reuse → Atlas → paste**, each candidate **test-connected** via a throwaway `MongoClient` + `ping` before acceptance; paste re-prompts until one connects; the URI is **never logged** — it carries credentials) → `connectDb` → `establishAndVerifyKey` (prompt → `writeKeyFile` → `verifySelfStoreKey`, loop on a bad key) → pull-down → `checkRedis` (a **bounded** lazy `ioredis` client with `retryStrategy: () => null` so an unreachable host fails fast instead of the module `connectRedis`'s endless reconnect) + `isOnPath({ bin: 'claude' })` → ✓/✗ checklist + summary. `.env` is written via `writeEnvUpdates` (read → `mergeEnvContent` → write, resolved from `import.meta.url` so cwd doesn't matter); the key goes to its **own** file (`writeKeyFile`, reused from the T-074 set route — one writer), never `.env`.

**Per-host Atlas user (`provisioning/atlas.ts`).** `hostDbUsername({ hostname })` (pure) → `dialocus-host-<sanitized os.hostname()>` (lowercase, non-alphanumerics → hyphens, collapsed/trimmed, length-bounded, `unknown` fallback) — stable per host. `ensureHostAtlasDbUser` is create-**or-password-reset** (list → `atlas dbusers update <user>` with the password via **stdin**, same role/scope as `ensureAtlasDbUser`): the existing primitive never resets a password, so it can't recover an existing user's password for the host to compose a URI. Resetting is **safe only because the username is host-unique** (documented invariant) — never call it on a shared user. Same never-throws `{ ok, created, error }` contract.

## File Attachments

**Storage path:** `<projectDir>/.dialocus/uploads/<threadId>/<uuid>-<originalFilename>`

This path sits inside the project directory, so Claude's `Read` tool can access it without path manipulation.

**Allowed MIME types:** `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `application/pdf`

**`POST /api/threads/:id/upload`** — multipart endpoint (registered with `@fastify/multipart`). Validates MIME type, creates the upload directory if needed, saves the file, returns `{ path: string, filename: string }`. Uses `pipeline(data.file, createWriteStream(filePath))` for the write.

**Prompt injection in `buildClaudeArgs`:** If `attachments` are present, the following block is inserted between the user prompt and `DEV_FLOW_REMINDER` (before the dev server note):
```
The user has attached the following file(s). Use the Read tool to read them before responding:
- filename.pdf (path: /absolute/path/filename.pdf)
```

**Thread delete cleanup:** The `DELETE /api/threads/:id` route now fetches the thread and its project before deleting, then calls `rm(uploadsDir, { recursive: true, force: true })`. If the directory doesn't exist, `force: true` makes `rm` a no-op.

**Frontend upload flow:** Composer handles three input methods — paperclip button (file input), drag-and-drop on the outer container, clipboard paste (images only). Each accepted file is immediately uploaded via `chatApi.upload(threadId, file)`. Pending chips are rendered above the textarea while uploading (with a Loader2 spinner). On send, resolved attachments are passed to `onSend` and cleared.

## Voice Input / Transcription

The app's **first direct third-party AI API call** — every other AI interaction spawns the `claude` CLI. `POST /api/transcribe` (`routes/transcribe.ts`) is stateless: no threadId, nothing persisted, no disk; audio streams browser → route → OpenAI and is discarded. (The only DB touch is the per-request self-secret key lookup below — never the audio.)

**Multipart → `FormData`/`Blob` forwarding (Node globals):** the route receives the clip via the same `@fastify/multipart` `req.file()` pattern as the upload route, reads it with `data.toBuffer()`, then re-packages it for OpenAI using the *global* `FormData`/`Blob`/`fetch` (Node 22) — no `openai` SDK, no new dependency. The buffer is wrapped as `new Blob([new Uint8Array(buf)], { type: data.mimetype })` (the `Uint8Array` hop satisfies the `BlobPart` type — a raw Node `Buffer` isn't assignable) with a filename derived from the mime type (`audio.webm`/`audio.mp4`), since OpenAI infers the format from the extension.

**Key resolution — self-dogfooding (T-086):** the key is no longer read straight from `process.env`. The route calls `resolveSelfSecret({ key: 'OPENAI_API_KEY' })` (`self-secrets.ts`), which finds the project whose `slug` is `dialocus` (override via `DIALOCUS_SELF_SLUG`), reads its encrypted store, and `resolveEnvironment('local')`s it — **the project store value wins, `process.env` is the fallback**. So setting `OPENAI_API_KEY` in Dialocus's own Secrets tab "just works" with no `packages/api/.env` and no restart; production still leans on the injected `process.env`. Every miss falls back gracefully (a self-secret lookup must never 500 the caller): project-not-found, secrets locked on this host (`SecretsLockedError`), or an absent/empty resolved value all degrade to `process.env[key]`. A single value-redacted `INFO:` line names which source was used. This is the sibling of `resolveLaunchEnv` (routes/server.ts) — that injects a *child* project's secrets into the dev server it launches; `resolveSelfSecret` resolves the running *app's own* key. **Locked when unset:** the resolved key is checked **before** `req.file()`, so a key missing from both store and env short-circuits to a 400 without touching the body (mirrors the Secrets lock). A non-2xx from OpenAI is logged server-side and returned to the client as a generic `502 { error: 'Transcription failed' }` — the raw OpenAI body never leaks.

**Model constant:** `TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'` lives in one named const at the top of `transcribe.ts` (swap to `gpt-4o-transcribe` for accuracy), next to a `// REVISIT:` note pointing at OpenAI's streaming GPT-Realtime-Whisper as the future live-dictation upgrade path. The 25 MB cap (`MAX_AUDIO_BYTES`) is enforced before forwarding.

**Frontend (`use-voice-recorder` hook):** owns the imperative media lifecycle. The `MediaRecorder`, the `MediaStream`, and the chunk buffer are **refs, not state** — they're imperative browser objects whose identity must survive re-renders and must not trigger one when they change mid-recording (per FRONTEND.md, each ref is commented with why). Only the ephemeral `status` (`idle`/`recording`/`transcribing`) and `error` are React state. `stop()` waits for the recorder's `onstop` to flush the final chunk, stops the stream tracks (so the OS mic indicator turns off), POSTs via `chatApi.transcribe`, and resolves with the text. **Secure-context detection:** before `getUserMedia`, the hook checks `navigator.mediaDevices?.getUserMedia` — undefined outside a secure context (a non-secure origin: plain HTTP that isn't `localhost`) — and sets a clear error instead of throwing. The composer's mic button toggles start/stop, appends the resolved transcript, and refocuses the textarea.

## Summarization Utility

`summarizeMessages(messages, cwd)` is a one-shot, non-streaming Claude call. It formats messages as `User:/Assistant:` text blocks, spawns `claude` CLI with `--model sonnet`, `-p <prompt>`, `--output-format stream-json`, `--verbose`, `--permission-mode bypassPermissions`, `--allowedTools Read`. It collects the full text output using the same event parsing pattern as `handleStreamEvent` (extracting text from `assistant` events with non-partial content blocks). Returns the collected text string. Throws on empty output or spawn error.

This is not a streaming function — it does not publish events, does not involve a thread or turnKey. It's used by the compress route to generate a context summary.

## Context Injection for Compressed Threads

When a message arrives to a thread with `sessionId === null` and existing `messages` (the compressed-thread first-message case), the prior messages are captured before the new user message is pushed and passed to `runClaude` as `priorMessages`. In `buildClaudeArgs`, these are prepended to the prompt as formatted `User:/Assistant:` blocks.

This only fires once per thread lifecycle: after the first turn, the thread gets a `claudeSessionId` and subsequent messages use `--resume` normally. Brand-new threads have no prior messages so they are unaffected.

---

## QA Loop (run-tickets.sh)

After the coding agent completes its work, `run_ticket` checks whether the ticket has a `## QA Flows` section. If present, it runs a verification loop before committing.

**Server check:** Looks up `fePort` from the project record in MongoDB. Post-T-070 the record is keyed by `slug` (= `basename(REPO_ROOT)` for any resolved checkout), with a fallback to the legacy `directory` field for not-yet-backfilled records:
```bash
mongosh --quiet dialocus --eval "db.projects.findOne({\$or: [{slug: '$repo_slug'}, {directory: '$REPO_ROOT'}]})?.fePort"
```
If mongosh is unavailable or returns no port, QA is skipped with a warning. If a port is found but `curl` can't reach it, the script dies with a clear error. The resolved URL (`http://localhost:<fePort>`) is passed into the QA agent prompt.

**`extract_qa_flows`:** Reads the ticket file, extracts content between `## QA Flows` and the next `## ` heading (or EOF), strips whitespace, and returns empty string if the section is absent or contains only "N/A".

**`run_qa_agent <ticket_file> <iteration> <accumulated_failures_file>`:** Builds a prompt containing `TEST_SETUP.md` contents and the extracted QA flows, then invokes Claude with `--print` (non-streaming, single response). Parses the output for a line starting with `RESULT: PASS` or `RESULT: FAIL`. If neither is found, treats it as FAIL with an "unparseable" note. On FAIL, appends the full output to the accumulated failures file under a `## QA Iteration N — FAILED` heading. Returns exit code 0 for PASS, 1 for FAIL. QA output is saved to `$LOG_DIR/<ticket_id>-testing-<N>.log`.

**`assemble_retry_prompt <ticket_file> <accumulated_failures_file>`:** Builds the retry coding agent prompt by: (1) running the original `assemble_prompt` in full, (2) appending the current `git diff`, (3) appending all accumulated QA failures. Instructs the agent to fix all failures without adding test code.

**Loop mechanics:**
- `MAX_ITERATIONS=5` — coding agent runs are counted from 1 (first run) through 5
- Accumulated failures file (`$LOG_DIR/<ticket_id>-test-failures.md`) is created empty before the loop; every failed QA run appends to it
- On each FAIL (if iterations remain), `assemble_retry_prompt` builds a fresh prompt and spawns another coding agent with the same streaming + progress tracking as the initial run
- If QA fails on iteration 5, `mark_failed` prefixes the queue entry with ❌ and `exit 1` — subsequent tickets are not processed
- Commit only happens after QA passes (or when there are no QA flows / no TEST_SETUP.md / server not reachable)

**`mark_failed`:** Mirrors `mark_complete` but writes `❌ <line>` instead of `✅ <line>`. `next_ticket` skips both `✅` and `❌` prefixes.

**Status file and per-step logs:**

`<ticket_id>` is derived from the queue filename as **`^T-[0-9]+` when present, else the basename without `.md`** (e.g. `01-project-docs.md` → `01-project-docs`) — so projects aren't forced onto dialocus's `T-NNN` naming. The runner (`ticket_id_from_filename` in `run-tickets.sh`, which must never exit non-zero or `set -e` aborts ticket selection) and the API (`ticketIdFromFilename` in `server.ts`, used by the queue endpoint and passed to `/run-status` and `/run-log/:stepId`) derive it identically; the two definitions must stay in sync. The same
mirror-contract applies to the per-ticket effort marker (T-102): `ticket_effort()`
in `run-tickets.sh` and `parseTicketEffort()` in `server.ts` grep/match the exact
same `^Effort: (low|medium|high|xhigh|max)$` line — and since T-109 `setTicketMarker()`
(same file, off `MARKER_PATTERNS`) *writes* it, so it's a three-way contract: change
one, change all three. Beware
the meta-hazard: the runner greps the ticket file being run, so any *documentation*
of the marker (TEMPLATE.md, a ticket describing this feature) must keep example
lines indented or inline-coded, never at column 0.

**Queue vs backlog (T-104).** `docs/tickets/backlog.txt` is a second list in the same
format. `next_ticket()` reads `$QUEUE_FILE` only, so backlog tickets are structurally
unreachable by the runner — **the runner was deliberately left unmodified, and that is
the entire safety property.** Do not add a backlog read to `run-tickets.sh`; a future
"just let Run All fall through to the backlog" change silently defeats the feature (and
would force a re-sync of the script into every managed project). All pure line rewriting
for both lists lives in `packages/api/src/routes/ticket-lists.ts` —
`removeMovableTicket` / `appendTicket` (the two halves of a move) and `renameTicket` /
`removeTicket` (applied to *both* lists by `rewriteTicketLists` in `server.ts`, since a
ticket lives in exactly one of them but the editor modal opens rows from either).

Three sharp edges around the row shape returned by `GET /tickets/queue`:

1. **`pending` is not `!completed`.** `completed` means the line starts with `✅`.
   `pending` (`isPlainTicketLine`) means it carries *no* marker — the exact predicate
   `next_ticket()` uses. A `❌` line is **neither**. Deriving "can this run / can this
   move" from `!completed` re-enables Run Next on an exhausted queue and offers a
   Backlog button the server 404s. Use `pending` for both — and for the `Queue (N)`
   count on the tab's segmented toggle (T-106), which advertises *scheduled work*, not
   row count. The same asymmetry drives the completed-row fold: only `completed` (`✅`)
   rows collapse, because `❌` is the row a user needs to see.
2. **Backlog rows are read with `runStatusDir: null`.** A demoted ticket keeps its
   `logs/<id>-status.json`, so reading run status for backlog rows would render a parked
   ticket as "Coding (2)". The same guard forces `completed: false` there.
3. **The move endpoint writes the source first, then the destination.** If the second
   write fails the ticket is listed in neither file (its `.md` survives) — recoverable.
   The other order can leave it in *both*, which for a demote means the runner still
   executes the ticket the user just parked. It also 409s while `logs/.running` exists,
   because `mark_complete`/`mark_failed` rewrite `queue.txt` from under it.
4. **The delete endpoint carries the same run-lock 409 (T-108).** `DELETE
   /tickets/:filename` checks `logs/.running` *before* it unlinks or rewrites anything,
   so a refused delete leaves the file and both lists byte-identical. Without it a delete
   raced the same `queue.txt` rewrite the move guard protects — and could unlink the
   ticket file the runner was mid-execution on. Any future handler that rewrites a list
   file needs this guard; the two are mirror images and should stay that way. The
   converse is equally load-bearing: a handler that rewrites ticket **content** must
   *not* take it — `PUT /tickets/:filename/markers` (T-109) and the editor-modal save
   are both deliberately unguarded, because the runner reads a ticket's markers once at
   `run_ticket()` start and there is no list file to race. (Move is now *both* — it
   rewrites lists **and** ticket content — and it keeps the 409, because the list
   rewrite is the part that races.)

**Ticket numbers are queue membership, not identity (T-110).** `T-NNN` says "scheduled
to run, at this position", so `POST /tickets/move` **renames the ticket file**: promote
assigns `nextTicketNumber`, demote calls `stripTicketNumber`, and both then rewrite the
file's `# ` heading via `setTicketHeading`. The heading is not cosmetic — `run_ticket()`
embeds the ticket file in the coding agent's prompt, so an H1 that disagrees with the
filename actively misleads the agent. The four helpers are pure and unit-tested in
`ticket-lists.ts`. Sharp edges:

- **Never reuse a number.** `nextTicketNumber` is max+1 over *three* sources — every
  line of `queue.txt` (including `✅`/`❌` history), every line of `backlog.txt`, and
  every `docs/tickets/*.md` filename — never lowest-free. `logs/<id>.log` and
  `logs/<id>-status.json` are keyed by ticket number, so recycling `T-104` would show
  the previous T-104's run history on the new one. Scanning the history lines *and* the
  directory means a number stays spent after its ticket is deleted or unlisted.
- **The title comes from the H1, not the filename.** `ticketTitleFromContent` reads the
  existing heading and strips any `T-NNN: `. The slug has already thrown away the
  human title's capitalization and punctuation, so re-deriving from it would degrade the
  title a little on every trip through the backlog. `titleFromTicketFilename` is the
  fallback for a file with no H1 — and a file with no `# ` line is returned **untouched**
  rather than given an invented heading.
- **`ticketIdFromFilename` is not touched.** It is the mirror of
  `ticket_id_from_filename()` in `run-tickets.sh`, and the runner only ever sees queue
  tickets. Its fallback for an unnumbered name is the filename slug — a usable log key,
  but not a ticket number. So the row shape carries a **separate nullable
  `ticketNumber`** for display (`—` when null), and the two must not be conflated: making
  `ticketId` nullable would break run-status lookup for the legacy unnumbered queue
  tickets that T-067 explicitly supports.
- **Write-then-unlink, and 409 on collision.** The new file is written before the old is
  unlinked, so a crash between them leaves both (the stale one referenced by no list —
  recoverable) rather than neither. If the computed name already exists on disk the move
  409s instead of clobbering it. A move whose `.md` file is missing renames nothing and
  still moves the line, because a list line with no file already renders as a row.
- **Old numbered backlog tickets are not migrated.** lexome's `backlog.txt` still lists
  `T-012-…`. Promoting one renumbers it, since the rename is strip-then-add. Relatedly,
  the tech-lead prompt now says: tickets written straight to `backlog.txt` are born
  unnumbered (`<slug>.md`, `# Title`); only queued tickets get `T-NNN`.
  `draftTicketFromProposal` always appends to `queue.txt`, so it still numbers.

At each phase transition, `run_ticket` writes `$LOG_DIR/<ticket_id>-status.json`:
```json
{
  "phase": "testing",
  "iteration": 2,
  "steps": [
    { "id": "coding-1", "label": "Coding 1", "logFile": "T-043-coding-1.log", "status": "done" },
    { "id": "testing-1", "label": "Testing 1", "logFile": "T-043-testing-1.log", "status": "failed" },
    { "id": "coding-2", "label": "Coding 2", "logFile": "T-043-coding-2.log", "status": "done" },
    { "id": "testing-2", "label": "Testing 2", "logFile": "T-043-testing-2.log", "status": "running" }
  ]
}
```

Valid `phase` values: `"coding"`, `"testing"`, `"done"`, `"failed"`. Valid step `status` values: `"pending"`, `"running"`, `"done"`, `"failed"`.

Per-step log file naming: `<ticket_id>-coding-<N>.log` (the formatted live feed, see below) and `<ticket_id>-testing-<N>.log` (QA agent `--print` output). The combined raw stream-json log (`<ticket_id>.log`) is preserved for debugging.

**Coding-step live feed (`format-stream.mjs`):**

The coding agent runs with `--output-format stream-json --verbose`. Its stdout is piped `claude … | tee <ticket_id>.log | node "$FORMATTER" <ticket_id>-coding-<N>.log`, where `$FORMATTER` is `logs/format-stream.mjs`. `run-tickets.sh` **writes `format-stream.mjs` to `logs/` at runtime** from a single-quoted heredoc (`<<'FORMATTER_EOF'`, so bash does no interpolation of the JS body). This is required because the API distributes only `run-tickets.sh` to managed projects — a sibling `.mjs` would not propagate, so the script materializes the formatter itself. Node is already the project runtime, so this adds no dependency.

Interface: `node format-stream.mjs <stepLogPath>`. It reads newline-delimited stream-json on stdin and **appends** a `[HH:MM:SS] …` line per meaningful event to `stepLogPath` (the same per-step log the UI tails). Each line's parse/handle is wrapped in try/catch so a malformed or partial line is skipped silently and never stops the feed.

Event shapes consumed:
- `assistant` → iterate `message.content`: `tool_use` → `🔧 <name> <keyArg>` (keyArg derived from the **parsed** `input` per tool — `file_path` for Read/Write/Edit, truncated `command` for Bash, `pattern`(+`path`) for Grep/Glob, `description` for Task/Agent, else first short string); `text` → `💬 <text>` (≤140 chars, single line); `thinking` → a single `💭 thinking…` marker (content is never dumped — it's large and carries a signature).
- `user` with a `tool_result` → looks up the tool name via the `tool_use_id → name` map populated from `tool_use` blocks, then emits `✓ <name> — <summary>` or `✗ <name> — <error>` (`is_error`), summary ≤140 chars.
- `result` (final) → `✓ Completed (<duration>, <num_turns> turns)`.
- `system`/`init` → `▶ session started · <model>`. `rate_limit_event` and other types are ignored.

**Heartbeat:** an interval timer checks idle time every 10s; if nothing has been written for ≥30s it appends `⏱ still working… (<N>m elapsed, last: <lastTool or "thinking">)` so a long single operation never looks frozen. The timer is `unref`'d and cleared when stdin closes. The heartbeat is why the formatter is Node, not a bash `read` loop — a timer firing during a long gap is trivial in Node.

The formatted per-step log (what the UI reads) is separate from the full raw stream-json archive at `logs/<ticket_id>.log`, which `tee` still produces unchanged. The old inline shell parser (`grep -o '"tool_name":"…"'`) was removed from both the first-run and retry pipe sites: `tool_name` is not a stream-json field (tool calls are `tool_use` blocks with a `name`), so it had silently logged almost nothing. `claude` remains first in each pipeline, so `${PIPESTATUS[0]}` still captures the agent's exit code for failure handling.

**`logs/` is untracked, and history was rewritten to prove it (T-111).** Agent transcripts are raw model output: `logs/T-097.log` had carried Google OAuth access tokens and ID-token JWTs, `logs/T-060.log` and `logs/T-079.log` Google API keys. `run_ticket()` ends in `git add -A && git commit`, so every run had been committing its own transcript, and GitHub's push scanner eventually blocked the branch outright. The fix was both directions: `/logs/` in `.gitignore` plus `git rm -r --cached logs` (gitignore alone never stops an already-tracked file), then `git filter-repo --path logs --invert-paths` to erase the directory from all 174 commits. Five commits were log-only and vanished as empty; every surviving file kept its exact blob hash. **All commit SHAs below the root changed** — any other clone or worktree of this repo is now permanently diverged and must re-clone or `git reset --hard origin/main`, not merge. `filter-repo` also strips the `origin` remote by design; it was re-added afterward.

The gitignore entry is anchored (`/logs/`, not `logs/`) so it only ever matches the repo-root directory — a future `packages/*/src/logs/` source dir would still be tracked. The on-disk `logs/` survived the rewrite untouched because it was *already* untracked when `filter-repo` ran, so the implied `reset --hard` had nothing to remove; the working-tree copy is the only copy, and there is no longer any git backup of a run's transcript.

**Two things this did not fix.** (1) The leaked Google credentials remain valid until a human rotates them — the repo is public, and force-pushing does not retroactively un-expose a secret. (2) **Managed projects still commit their logs.** The API copies `run-tickets.sh` into every managed project, where the same `git add -A` runs, but `ensureGitignored()` (in `routes/secrets.ts`) is only ever called with `.env` — nothing adds `/logs/` to a managed project's `.gitignore`. Each managed project needs the same untrack, and their histories are unscrubbed. That is a live leak vector, not a hypothetical.

**Run progress API endpoints (added to `packages/api/src/routes/server.ts`):**

- `GET /api/projects/:id/tickets/:ticketId/run-status` — reads `<dir>/logs/<ticketId>-status.json`; returns `{ phase: null, iteration: 0, steps: [] }` if the file doesn't exist yet
- `GET /api/projects/:id/tickets/:ticketId/run-log/:stepId` — reads `<dir>/logs/<ticketId>-<stepId>.log`; returns `{ content: '' }` if not found
- `GET /api/projects/:id/tickets/queue` — now includes `runStatus: { phase, iteration } | null` per ticket by reading each ticket's status JSON, plus `isRunning: boolean` (true when `logs/.running` exists)
- `DELETE /api/projects/:id/tickets/run-lock` — removes `logs/.running`; returns 404 if no lock file exists (idempotent-ish). Used by the Force Unlock button in the UI.
- `POST /api/projects/:id/tickets/run` — copies canonical `scripts/run-tickets.sh` from dialocus into the project, creates `logs/.running`, then spawns the script; returns HTTP 409 if the lock already exists; removes the lock if spawn throws.

The UI polls `run-status` every 2 seconds and shows a two-panel modal: left sidebar lists steps with status dots, right panel shows the selected step's log in a `<pre>` block with auto-scroll while running.

**Lockfile (`logs/.running`):** Created by the **API** before spawning (not by the script). This closes the ~1–2 s race window where the API had returned `{ok: true}` but the script hadn't yet touched the lock. The script retains a defensive `if [ -f "$LOCK_FILE" ]; then exit 1` guard (fires if invoked directly outside the API) and removes the lock via `trap 'rm -f "$LOCK_FILE"' EXIT` — covers normal exit, signals, and uncaught bash errors. If the spawn call itself throws, the API deletes the lockfile so the run can be retried. Does not survive `kill -9` or machine reboot.

**Script distribution:** `scripts/run-tickets.sh` is the canonical script, tracked only in dialocus. On every `POST /tickets/run`, the API reads `<dialocus-root>/scripts/run-tickets.sh` (located via `import.meta.url` — four directory levels above `packages/api/src/routes/server.ts`) and writes it to `<projectDir>/scripts/run-tickets.sh` (creating `scripts/` if needed, setting mode 0o755). The copy is skipped if source and destination paths are identical (dialocus running its own tickets). Managed projects have `scripts/run-tickets.sh` in `.gitignore` and do not commit it — the copy on disk is always overwritten before use.

**`hasRun` flag in the UI:** A ticket's row shows the progress icon button when `hasRun` is true. This is: `phase !== null || ticket.completed`. The `ticket.completed` branch handles tickets completed before T-043 (no status JSON exists), ensuring they route to the progress view rather than the editor on badge click. Row click always opens the editor; the progress icon is the only way to open the log viewer.

## Deploy Blueprint

The canonical deploy stack lives in `templates/deploy/` and the repo-root `DEPLOYMENT.md` standard (see `templates/deploy/CLAUDE.md`). This ticket (T-052) produces only the source-of-truth artifacts; T-053 (secrets store) and T-054 (deploy dashboard) consume them.

**Distribution.** `DEPLOYMENT.md` is distributed exactly like `FRONTEND.md`/`STANDARDS.md`: stored on the global config as `deploymentMd`, edited in Global Settings, and written into each project as a sibling of CLAUDE.md by `syncProject()` when non-empty. The `templates/deploy/` artifacts are *not* synced this way — they are scaffolded into a project by T-054 with placeholder substitution.

**The manifest contract (`deploy-manifest.json`).** Validated by `DeployManifestSchema` in `@dialocus/shared`:
```ts
DeployManifestSchema = z.object({
  secrets: z.array(z.object({ name, required: boolean, description })),
  params:  z.array(z.object({ name, description })),
})
```
- `secrets` — what CI needs. `GCP_SA_KEY`, `MONGO_URI`, `ANTHROPIC_API_KEY` are required; `OPENAI_API_KEY`, `RESEND_API_KEY` are optional. **T-053** reads this list to know which secrets a project must provision and push to GitHub.
- `params` — per-project values: `gcpProject`, `region`, `apiServiceName`, `firebaseProject`, `hostingSite`. **T-054** collects these and substitutes them into the templates.

**Placeholder tokens.** `deploy.yml` and `firebase.json` carry `__TOKEN__` placeholders that T-054 substitutes from the params:

| Token | Param |
|---|---|
| `__GCP_PROJECT__` | `gcpProject` |
| `__REGION__` | `region` |
| `__API_SERVICE__` | `apiServiceName` |
| `__FIREBASE_PROJECT__` | `firebaseProject` |
| `__HOSTING_SITE__` | `hostingSite` |

**The workflow.** `deploy.yml` has three jobs — `api` (Cloud Run, `gcloud run deploy --source .`), `app` (Firebase Hosting), `worker` (Firebase Functions) — triggered on `push: main` and `workflow_dispatch`. The dispatch trigger is the hook for T-054's Deploy button. Workspace builds use `pnpm --filter "*shared"` etc. (glob, not a hardcoded scope) so the same template works regardless of a project's npm scope.

## Stack Skeleton

`templates/skeleton/` (T-057) is the canonical **app-code** tree — the sibling of `templates/deploy/` (deploy config). It is a runnable pnpm workspace that proves the canonical stack boots before any coding agent touches it. The bootstrap wizard (T-059) copies it into a new project. T-057 builds only the tree; nothing in dialocus reads it yet.

**Layout.** `packages/{app,api,worker,shared}` matching `DEPLOYMENT.md`:
- `app` — Vite + React 19 + TanStack Router/Query + Tailwind, dev on **5173**, proxies `/api` → `5174`. `src/app.tsx` fetches `GET /api/health` via `useQuery` and renders pending/error/ok states.
  - **Responsive shell (T-068).** `app.tsx` is the breakpoint seam at Tailwind `md` (768px). At `md`+ it's the original static `flex` row with a `w-64` sidebar column. Below `md` the same sidebar div is `fixed inset-y-0 left-0`, off-canvas via `-translate-x-full`, slid in with `translate-x-0` + `transition-transform`; a `fixed inset-0` scrim (`md:hidden`) sits behind it and closes on tap. The drawer state is the Zustand `isSidebarOpen` flag (not persisted). The in-sidebar Dialocus/Settings header is `hidden md:flex`; below `md` a `md:hidden` top bar (~48px, hamburger + Dialocus + Settings) carries it instead. Auto-close is wired once via `useRouterState({ select: s => s.location.pathname })` + an effect calling `closeSidebar()` on pathname change — so every link closes the drawer without per-link handlers. The `<Outlet/>` is wrapped in `flex-1 min-h-0` so route components (which use `h-full`) fill below the top bar without overflowing. Sharp edges: per-row sidebar actions are `flex md:hidden md:group-hover:flex` (always shown on touch, hover-gated on desktop) with `w-9 h-9 md:w-5 md:h-5` tap targets; the textarea uses `min-h-[4.5rem] md:min-h-[9rem]` (since `rows` isn't responsive); message bubbles are `max-w-[85%] sm:max-w-[75%]`; the message feed gets `pt-12 md:py-4` so the absolute mode indicator doesn't overlap a right-aligned first message on the full-width mobile feed. Desktop (`md`+) is visually unchanged.
  - **Mobile composer action row (T-084).** The composer's outer input container is `flex flex-col gap-2 md:flex-row md:items-end`: on mobile the action buttons stack in a full-width row *below* the textarea (`flex flex-row w-full gap-2 md:flex-col md:w-auto`), on `md`+ they revert to the original compact icon-only column on the right. Each button shares `BUTTON_BASE` (`flex-1 md:flex-none h-14 md:w-8 md:h-8`, icon stacked over a `text-[10px] md:hidden` label) so mobile gets tall, equal-width, labeled thumb targets and desktop stays 32px icon-only. Mobile adds a `md:hidden` primary **Send** button (filled blue, leftmost) that calls the same `handleSend` — an explicit equivalent to desktop's Enter-to-send (mobile soft keyboards make Enter unreliable); it's disabled when `!canSend || text.trim() === ''`. T-084 left `handleKeyDown` alone, so Enter still sent at *every* width; **T-103 (below) changed that** — mobile Enter now inserts a newline. Stop still renders only while `isStreaming`, joining the mobile row (icon+label) while keeping its desktop `■` glyph via a `hidden md:block` span.
  - **Mobile Enter inserts a newline (T-103).** Below `md` the composer's Enter key does what a phone keyboard's return key should do — insert a newline — because the `md:hidden` Send button from T-084 is already the submit affordance there. At `md`+ Enter sends and Shift+Enter newlines, exactly as before. **The invariant:** Enter-to-send is disabled at exactly the widths where the Send button is visible. Two things encode that same 768px boundary and must change together — the `md:hidden` class on the Send button, and `DESKTOP_WIDTH_QUERY` (`'(min-width: 768px)'`) in `hooks/use-desktop-width.ts`. The width is read reactively, not once on mount: `useIsDesktopWidth()` is a `useSyncExternalStore` over a `window.matchMedia` `MediaQueryList`, so resize/rotation across the breakpoint flips behavior live. The store is a lazily-created module singleton — `subscribe`/`getSnapshot` must keep stable identities across renders or `useSyncExternalStore` resubscribes on every render, and building it on first *use* rather than at import keeps the module importable without a `window`. The decision itself is a pure exported function, `shouldSubmitOnEnter({ key, shiftKey, isComposing, isDesktopWidth })` in `components/composer-keys.ts`; `handleKeyDown` calls `preventDefault()` only when it returns true, otherwise the keypress falls through to the textarea, which inserts the newline itself. It also returns false while `e.nativeEvent.isComposing` — a CJK/autocomplete IME uses Enter to confirm its in-progress candidate, and submitting there would swallow the confirmation and send a half-typed word (this guard applies at *all* widths, desktop included). **Testing note:** the `app` package runs plain `node --test` + `tsx` with **no jsdom, no vitest, no React Testing Library**, so hooks cannot be rendered in a test. That's why the store factory (`createDesktopWidthStore`, which takes `matchMedia` as a parameter) and the key decision are exported separately from the hook and the component — the same React/DOM-extraction pattern as `hooks/generate-next-steps.ts`. Reach for that shape rather than adding a DOM test stack.
  - **Mobile Project Settings (T-095).** `project-settings.tsx` + sub-tabs work at 375px; desktop is visually unchanged. Patterns and sharp edges: (1) Tab bars (the seven settings tabs — now a mapped `SETTINGS_TABS` array — and the four Context doc tabs) are `overflow-x-auto scrollbar-none` with `shrink-0 whitespace-nowrap` buttons; `.scrollbar-none` is a small utility in `index.css` (`scrollbar-width: none` + hidden webkit scrollbar). (2) The three modals (dev logs, run progress, ticket editor) share one full-screen-sheet pattern: overlay gains `md:p-4`, panel is `w-full h-full flex flex-col` with `md:h-auto md:max-h-[80vh] md:max-w-[700px] md:border md:rounded-lg` — hard pixel widths are gone, so in-between viewports never overflow. (3) The run modal is **one DOM tree reflowed by CSS, not two layouts**: a `md:hidden` header carries ticket id + phase + close on mobile; the step list is a single container that is a horizontal chip strip below `md` (`flex overflow-x-auto scrollbar-none`) and the 48-wide sidebar at `md`+ (`md:flex-col md:w-48 …`). Don't split it into two renders — the log panel's auto-scroll `logPanelRef` must stay on a single node. (4) The ticket editor's `MarkdownEditor` is `h-full md:h-auto md:min-h-[50vh]` inside a `flex-1 min-h-0 overflow-hidden md:overflow-y-auto` wrapper: mobile gives the editor the remaining definite height so CodeMirror scrolls internally and the pinned footer stays reachable; on desktop the panel is content-sized (`md:h-auto`), so `h-full` there would collapse CodeMirror to 0 — the `md:` split is load-bearing. (5) Tap targets extend via padding + negative margin (modal `×`: `p-3 -m-3`; queue log icon: `w-11 h-11 -my-3` with resting `text-gray-400`) so desktop layout doesn't move. (6) Rows that could overflow 375px got `flex-wrap` (dev-server controls, overview actions, deploy status/actions/history, git commit row, this-machine buttons); secrets key/value rows stack via `w-full md:w-1/3` on the key block.
- `api` — Fastify 5 + native Mongo driver, dev on **5174**. `GET /api/health` returns `HealthSchema.parse({ ok: true })`. Mongo connect is best-effort on boot (`db.ts`): missing/unreachable `MONGO_URI` logs and continues so health answers without Atlas.
- `worker` — Firebase Functions, build-only (no `dev` script), one trivial `health` HTTP function so `firebase deploy --only functions` has something to pick up. Does **not** import `shared`.
- `shared` — one Zod `HealthSchema` + `z.infer` type, imported by **both** `app` and `api` (the shared-types wiring proof). `main`/`types` point at raw `src/index.ts` so app (Vite) and api (tsx) consume the source directly in dev — no build step locally; the `build` script exists only for CI.

**Tokens.** Reuses the same `__TOKEN__` mechanism as `templates/deploy/` so the wizard substitutes both trees in one pass. Adds exactly one token, **`__PROJECT_NAME__`** — the npm-safe project slug used for the workspace scope (`@__PROJECT_NAME__/*`), `index.html` `<title>`, the app heading, and `CLAUDE.project.md`. The five deploy tokens are *not* used here. The token is also listed in `templates/deploy/CLAUDE.md`'s table so the full mapping stays in one place.

**Two CLAUDE.md files.** `templates/skeleton/CLAUDE.md` is for dialocus maintainers (not copied). `templates/skeleton/CLAUDE.project.md` is the generated project's pre-sync root `CLAUDE.md` baseline — T-059 lays it down as `<project>/CLAUDE.md`, then the sync path (T-002) overwrites it with the synced standards. Keep it minimal; it is only the fallback.

**Sharp edge — no `firebase.json` in the skeleton.** It lives canonically in `templates/deploy/` and is scaffolded by the deploy flow. Do not duplicate it into the skeleton; the seam is "skeleton = app code, `templates/deploy/` = deploy config." Likewise `.gitignore` already ignores `.env`, so the secrets store's append-on-write is safe in a fresh project.

## Provisioning (CLI primitives)

`packages/api/src/provisioning/` (T-058) is the backend the bootstrap wizard uses to provision real cloud infrastructure by shelling out to the host CLIs. It is the highest-blast-radius part of bootstrap (creates and can delete cloud projects), so it is its own module — **primitives + auth-status checks only**, no run state machine, no orchestration (T-059), no UI (T-060). See `provisioning/CLAUDE.md`.

**Shared contracts (every primitive).**
- **Never throws on an expected CLI failure** → returns `{ ok: false, error }` carrying the CLI's own stderr (`cliError(result)` = `result.stderr.trim() || "command exited with code N"`), same pattern as `routes/deploy.ts`.
- **Idempotent** → `ensure*`/`create*` run a `describe`/`list`/`view` first and treat "already exists" as success, because T-059 re-invokes on resume.
- **Minted secrets are returned, never stored** → `GCP_SA_KEY`, `MONGO_URI`, the Atlas password are returned to the caller; T-059 writes them via `secrets-store.ts`. This module never touches disk or Mongo.
- **Secrets via stdin, never argv** → values pass through `run`'s `input` (stdin); never logged.
- **Testability** → decision logic is split from I/O: pure stdout parsers + pure `buildMongoUri`, and every primitive accepts an injectable `run` (`RunFn`, defaulting to the real `cli.ts` `run`). `provisioning.test.ts` (Node's built-in `node:test`, run via `pnpm --filter @dialocus/api test`) feeds canned `{ code, stdout, stderr }` — no live CLI. The api package now carries a `test` script (`node --import tsx --test "src/**/*.test.ts"`); it's the repo's first test runner.

**`cli.ts`** — the one `run({ cmd, args, cwd?, input? })` (lifted so deploy/secrets/provisioning share it), plus `cliError`, `isOnPath` (`which <bin>`), `safeJsonParse` (returns `undefined` not throw), and the `ProvisionResult = { ok, error? }` / `RunFn` types.

**`auth.ts`** — read-only login-status, `GET /api/provisioning/auth` → `{ gcloud, firebase, gh, atlas }` each `{ installed, authed, account?, accounts }` — `account` is the ACTIVE identity for display; `accounts` (T-097) is **every** logged-in identity (for atlas: every profile name), for the per-project identity pickers. **gh additionally** carries `scopes?: string[]` + `hasWorkflowScope?: boolean` (active account, backward compatible) and `accountDetails: GhAccount[]` — `{ login, active, scopes, hasWorkflowScope }` **per account**, because scope gating is per login (parsed by pure `parseGhAccounts` from `gh auth status`'s per-account blocks: a `Logged in to … account <login>` line starts a block; the `- Active account:` / `- Token scopes:` lines below belong to it). Interactive logins happen in the **user's terminal**, never from the API; this only reads state to gate the wizard. Installed = `which` resolves. Per-CLI authed check + identity (parsed by pure functions):

| CLI | authed check | identity | all identities |
|---|---|---|---|
| `gcloud` | `gcloud auth list --format=json` has an `ACTIVE` entry | that entry's `account` | every entry (`parseGcloudAccounts`) |
| `firebase` | `firebase login:list --json` has a user email | `result[0].user.email` — `result` is an **array** of accounts in installed firebase-tools; legacy object shape (`result.user.email` / `result.allAccounts[0]`) still accepted | every email in either shape (`parseFirebaseAccounts`) |
| `gh` | `gh auth status` exits 0 | active block's login over stdout+stderr | every block (`parseGhAccounts`) |
| `atlas` | `atlas auth whoami` exits 0 | regex `Logged in as (\S+)` | profile names from `atlas config ls --output json` (`parseAtlasProfiles` — accepts the JSON string-array AND the plaintext `PROFILE NAME` table, since a profile's own `output` config changes the default format) |

**gh token scopes (T-065).** The bootstrap must have `gh` holding **both `repo` and `workflow`** scopes: `repo` to create the repo, `workflow` because the initial commit carries `.github/workflows/deploy.yml` and GitHub **refuses to push a workflow file over a gh OAuth token lacking `workflow`** (this only bites once the push goes over the gh OAuth token via HTTPS — T-064; SSH-key pushes aren't subject to the OAuth rule). `gh auth login` grants `repo` but not `workflow`. Detection: pure `parseGhScopes` pulls the quoted scope names off `gh auth status`'s `- Token scopes: 'repo', 'workflow'` line; `checkGh` sets `scopes` + `hasWorkflowScope`. The wizard's CLI gate treats gh as **unsatisfied** (Next disabled) when authed but missing a required scope — since T-098 evaluated against the **selected** gh login's `accountDetails` scopes, not the active account's — showing the exact remediation **`gh auth refresh -h github.com -s workflow`** (prefixed with `gh auth switch --user <login> && ` when the selected login isn't active, because refresh only acts on the active login) + Re-check. Backstop: if the gate is bypassed (API), `steps.ts` `describePushError` rewrites the raw `without `workflow` scope` git reject into the same remediation, leaving the run `failed`/resumable.

**Identity selection (T-097).** Every provisioning primitive takes an optional identity — `account?` on gcloud/firebase/github functions, `profile?` on atlas functions — so a host logged into several accounts can provision each project as a *chosen* login. Absent = today's implicit-active behavior. **Non-destructive invariant: the host's global active login is NEVER switched** (`gcloud config set account`, `firebase login:use`, `gh auth switch`); identity is passed per command only. Mechanism per CLI: gcloud + firebase append a global `--account <email>` flag; atlas appends `--profile <name>` (its identity is a named profile, not an account); **gh has no per-command flag** — `resolveGhEnv({ account, run })` runs `gh auth token --user <login>` and the token rides as `GH_TOKEN` in the child's **env** (`run`'s new `env` option merges over `process.env`; env is process-local, not in the process list, honoring secrets-never-in-argv). gh commands AND `gh auth git-credential` (git's HTTPS credential helper — T-064) resolve env tokens ahead of the keyring, so `git push` follows the same identity. A token-resolution failure (login revoked) surfaces as `{ ok: false, error }` like any primitive failure. `listBillingAccounts({ account? })` matters for the wizard: billing accounts **differ per gcloud login**. The chosen identities persist on `BootstrapParams` (`gcloudAccount`/`firebaseAccount`/`githubAccount`/`atlasProfile`) — so resume and teardown replay under the same identities — and on the project record (same four fields, `ProjectSchema`) for post-bootstrap consumers (T-099/T-100).

**Editing linked identities (T-099, Settings → Deploy "Linked Accounts").** The project record's four identity fields are editable on the Deploy subtab (`deploy-settings.tsx`, below the deploy config — same seed-from-`['project', id]`-query / save-via-`projectsApi.update` / invalidate pattern as the config fields, its own save button + feedback). Four native selects (the app's controls pattern — no shadcn select exists), one per CLI, fed by the same `GET /api/provisioning/auth` probe that gates the wizard (query key `['provisioning-auth']`). The pure rules live in `packages/app/src/components/linked-accounts.ts` (tested in `linked-accounts.test.ts`): `linkedAccountOptions` assembles each select's options as **"Host default (active login)" first, then every host login, then a stored value that isn't a host login — flagged "(not logged in on this host)" but still selectable** (provisioned-from-another-machine records must force a re-decision, never be silently dropped; an amber hint renders under a flagged selection). Sharp edge: `hostAccounts` is `undefined` while the auth probe is in flight (it shells out to all four CLIs, ~2s) and that state renders the stored value **unflagged** — flagging it would flash a false "not logged in" on every page load. `linkedAccountsSavePayload` PUTs all four fields every save, mapping the host-default pick (`''`) to **`null`** — `UpdateProjectSchema` treats absent as "don't touch", so clearing must be explicit — which restores the exact pre-T-097 absent-field behavior. Legacy projects therefore render as four "Host default" selects and are valid without ever saving the section.

**Post-bootstrap GitHub identity (T-100).** The linked `githubAccount` governs every post-bootstrap operation that hits GitHub — gh and git are the only CLIs used outside `provisioning/`+`bootstrap/` (audited T-100), so only the gh identity threads further. Three surfaces, all resolving the login's `GH_TOKEN` and passing it in the child's env, all failing `{ ok: false, error }` / 400 with an error **naming the login** (`gh login <login> not authed on this host (…)`) before any gh/git call is attempted, never falling back silently to the active login: (1) **deploy routes** (`routes/deploy.ts`) resolve via `resolveGhEnv` once per request and thread the env into `gh workflow run`, the `gh run list` id-capture poll, and the `gh run view` refresh — the history read resolves **lazily**, only when a non-terminal record needs refreshing, so a settled history stays readable with the login missing here; the routes now use the shared `provisioning/cli.ts` `run` (injectable on `registerDeployRoutes` for tests — `routes/deploy.test.ts`). (2) **secrets** (`routes/secrets.ts`): `pushSecretsToGithub` and the extracted `reconcileGithubSecrets` share a private `resolveGhTokenEnv` (same resolution through the module's injectable gh-only runner); the push/reconcile routes read the account off the project doc via `getProjectGithubContext`. (3) **git-ops** network ops take `githubAccount?` (see the Git Setup bullet; `commitAndPush` fails *before staging* on a bad login so a retry after re-auth lands one clean commit). `resolveGhEnv` itself now formats the login-naming error (one place — bootstrap/wizard failures name the login too). Local-only git (status, diff, `env-capture.ts`'s `ls-files`) is deliberately unthreaded. The error-message format is asserted across `provisioning.test.ts`, `git-ops.test.ts`, `deploy.test.ts`, `secrets.test.ts`.

**`gcloud.ts`.**
- `ensureGcpProject({ projectId, name, billingAccountId })` → `gcloud projects describe` (skip create if present) → `gcloud projects create <id> --name <name>` → `gcloud billing projects link <id> --billing-account <acct>` → `gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com firebase.googleapis.com --project <id>`. Billing-link + API-enable run **every time** (both idempotent) so a resumed run converges. Project ids are globally unique + immutable → caller owns deriving the id.
- `listBillingAccounts()` → `gcloud billing accounts list --format=json`, id = last segment of `billingAccounts/XXXX-...`. Read-only, for the wizard picker.
- `createServiceAccountKey({ projectId, serviceAccountId })` → ensure SA (`iam service-accounts describe` then `create`), grant **`CI_SERVICE_ACCOUNT_ROLES`** via `projects add-iam-policy-binding --condition=None`, then `iam service-accounts keys create -` (the `-` writes the JSON key to **stdout**). Returns the key string. The roles (match `templates/deploy/deploy.yml`'s needs): `roles/run.admin`, `roles/iam.serviceAccountUser`, `roles/cloudbuild.builds.editor`, `roles/artifactregistry.admin`, `roles/firebase.admin`.
- Teardown (destructive, T-059-explicit-only): `deleteGcpProject`, `deleteServiceAccount`, `deleteServiceAccountKey` — all `--quiet`.

**`firebase.ts`.** `firebaseProject == gcpProject`. `ensureFirebaseProject({ gcpProjectId })` → `firebase projects:list --json` (skip if present) → `firebase projects:addfirebase <id>`. `ensureHostingSite({ firebaseProjectId, siteId })` → `firebase hosting:sites:list --json` (site name is `projects/<p>/sites/<siteId>` — match the last segment) → `firebase hosting:sites:create <siteId> --project <p>`. Teardown: `deleteHostingSite` (`--force`); deleting the Firebase project is covered by deleting the GCP project, not duplicated.

**`atlas.ts`.** Org + cluster pre-exist and are **shared infra — never create/delete clusters**. `ensureAtlasDbUser({ atlasProjectId, clusterName, username, password })` → `atlas dbusers list --output json` (skip if present) → `atlas dbusers create --username <u> --projectId <p> --role readWriteAnyDatabase --scope <cluster>:CLUSTER` with the **password piped via stdin** (no `--password` flag → kept out of argv). `composeMongoUri({ clusterName, username, password, atlasProjectId, dbName })` → `atlas clusters describe --output json`, take `connectionStrings.standardSrv`, strip the `mongodb+srv://` scheme, then **pure** `buildMongoUri` → `mongodb+srv://<enc-user>:<enc-pass>@<host>/<db>?retryWrites=true&w=majority` (credentials percent-encoded). If `atlas` is missing/unauthed these surface `{ ok: false, error }` so T-059 falls back to a pasted `MONGO_URI`. Teardown: `deleteAtlasDbUser` (`--force`). Read-only pickers for the wizard (T-063, mirror `listBillingAccounts`): `listAtlasProjects()` → `atlas projects list --output json` → `{ ok, projects: [{ id, name }] }` (parsed by pure `parseAtlasProjects` from `{ results: [{ id, name }] }`); `listAtlasClusters({ projectId })` → `atlas clusters list --projectId <p> --output json` → `{ ok, clusters: [{ name }] }` (pure `parseAtlasClusters`). Both keep the `{ ok, ... } | { ok: false, error }` envelope so the UI distinguishes "atlas not authed" from "authed, zero results".

**`github.ts`.** `ensureRepo({ name, directory, visibility })` → `gh repo view <name>` (skip create if present) → `gh repo create <name> --<private|public> --source <dir> --remote origin`. **In both branches** it then pins `origin` to the HTTPS URL `https://github.com/<owner>/<repo>.git` (`git remote set-url origin <url>`, falling back to `remote add` if no origin exists) — `<repo>` is the last path segment of `name`, `<owner>` is the explicit owner for `owner/repo` or the gh-authed login (`gh api user --jq .login`) for a bare name. **Why HTTPS (T-064):** `gh repo create` wires `origin` using the host's configured git protocol, which may be SSH — and the host's SSH key can authenticate as a *different* GitHub account than the gh-authed owner that created the repo, so `git push` over SSH fails with a misleading "Repository not found." Pinning to HTTPS makes `git push` authenticate via the global `gh auth git-credential` helper as the repo's owner, independent of the host's SSH identity/protocol. Normalizing in the exists branch too means a resumed run with a stale SSH `origin` still pushes. Scoped to this repo's `origin` — never touches global git/gh config. `pushInitialCommit({ directory, ref })` → no-op if `git rev-parse --abbrev-ref <ref>@{upstream}` succeeds (already pushed); else if no `HEAD`, `git add -A` + `git commit -m "Initial commit"`, then `git push -u origin <ref>` (now over HTTPS via the pinned origin). **Secret push to GitHub Actions is NOT here** — it reuses `POST /api/projects/:id/secrets/push-github` (`gh secret set`). Teardown: `deleteRepo` (`gh repo delete --yes`).

**Routes (`routes/provisioning.ts`, registered next to `registerDeployRoutes`).** Thin — parse body, call primitive, return its `{ ok, ... }`. `GET /api/provisioning/auth`, `GET /api/provisioning/gcp/billing-accounts?account=` (optional — the chosen gcloud login's billing accounts, T-097), the Atlas pickers `GET /api/provisioning/atlas/projects?profile=` and `GET /api/provisioning/atlas/clusters?projectId=<id>&profile=` (T-063; `profile` optional, T-097), and `POST` for each `ensure*`/`create*` (`gcp/project`, `gcp/service-account-key`, `firebase/project`, `firebase/hosting-site`, `atlas/db-user`, `atlas/mongo-uri`, `github/repo`, `github/push`) — each body accepting the matching optional identity field (`account`/`profile`). **Teardown is intentionally not routed** — `delete*` functions exist in the module but are invoked only by an explicit user action in T-059; there is no automatic rollback anywhere in this ticket.

**Manual live-CLI verification.** The CLI calls can't hit live cloud in CI, so the deterministic logic (auth parsing, URI composition, idempotency decisions, error pass-through) is unit-tested with an injected `run`; live-CLI runs against real GCP/Firebase/Atlas/GitHub are deferred to T-059's orchestration.

## Bootstrap Run (resumable orchestration)

`packages/api/src/bootstrap/` (T-059) sequences the local scaffolding steps and the T-058 provisioning primitives into one **persisted, resumable run** — a project goes from a name to fully-wired-and-deploy-ready. It is the orchestration + state model + API; the wizard UI is T-060 (`packages/app/src/components/bootstrap/`, detailed at the end of this section). See `bootstrap/CLAUDE.md`.

**Run model (`bootstrap_runs`, one doc per project; `BootstrapRunSchema` in `@dialocus/shared`).**
- `status`: `running` | `paused` | `aborted` | `failed` | `completed`. `currentStepKey`: the step in flight (or null). `params`: the derived non-secret config (see derivation below) — including the optional per-CLI identities `gcloudAccount`/`firebaseAccount`/`githubAccount`/`atlasProfile` (T-097), which the step handlers thread into every primitive call (and `createProjectRecord` copies onto the project doc); because params persist, resume and teardown automatically replay under the same identities. `steps[]`: each `{ key, label, status, detail?, error?, createdResource? }`.
- Step `status`: `pending` | `running` | `succeeded` | `failed` | `skipped`. `detail` is human progress / last CLI message; `error` is the failing CLI's stderr; **neither ever holds a secret value**. `createdResource` = `{ kind, ref }` where `kind ∈ { directory, gcpProject, serviceAccountKey, firebaseHostingSite, atlasDbUser, githubRepo }` and `ref` is the single id/path teardown needs.
- **Persisted after every transition** (mirrors the QA runner's status-file discipline) so a poller sees a faithful picture and a crash is resumable. `delete`s (not `= undefined`) clear optional fields — Mongo stores `undefined` as `null`, which would fail the optional-field schema.

**Ordered steps (`steps.ts` `STEP_DEFS`).** Each is idempotent and returns a `StepResult` (`succeeded` | `skipped` | `failed`):
1. `createProjectRecord` — insert the `projects` doc with derived deploy params (skip if it exists). 2. `createDirectory` — `mkdir -p` (`createdResource: directory`). 3. `gitInit` — skip if `.git` exists. 4. `copySkeleton` — recursively copy `templates/skeleton/` substituting `__PROJECT_NAME__`, skipping the template's own `CLAUDE.md` and renaming `CLAUDE.project.md` → `CLAUDE.md`. 5. `syncDocs` — reuse `syncProject` (overwrites the baseline `CLAUDE.md` with synced standards). 6. `scaffoldDeploy` — reuse `scaffoldDeployFiles`. 7. `provisionGcp` — `ensureGcpProject` + `createServiceAccountKey`, write `GCP_SA_KEY` (prod); records `gcpProject` (deleting it tears down the SA + key, so the key isn't a separate recorded resource). 8. `provisionFirebase` — `ensureFirebaseProject` + `ensureHostingSite` (`firebaseHostingSite`). 9. `provisionMongo` — `ensureAtlasDbUser` + `composeMongoUri`, write `MONGO_URI` (prod); **the only step that `skips` (never fails)** when Atlas is unconfigured or the CLI errors, with a detail telling the user to paste `MONGO_URI` (`atlasDbUser`). 10. `collectManualSecrets` — write `ANTHROPIC_API_KEY` (+ optional `OPENAI_API_KEY`/`RESEND_API_KEY`) to the **shared** layer. 11. `createGithubRepo` — `ensureRepo` + `pushInitialCommit` (`githubRepo`). 12. `pushSecrets` — reuse `pushSecretsToGithub`.

**Sequencer (`runner.ts` `executeRun`).** Walks `STEP_DEFS`, skipping `succeeded`/`skipped` (so resume never double-creates), persisting before (`running`) and after each step. First `failed` step sets the run `failed` and halts. On completion sets `completed`, `currentStepKey: null`. Exported for tests.

**Abort / resume / teardown.**
- **Abort** (`abortBootstrapRun`): flips the run to `aborted` in Mongo and aborts the run's `AbortController`, which SIGTERMs any in-flight child (the optional `signal` added to `cli.ts` `run`, threaded in by `buildBootstrapEffects`). `executeRun` checks the persisted status before and after each step; on `aborted` it leaves the interrupted step `pending` and returns. Does **not** tear anything down.
- **Resume** (`resumeBootstrapRun`): no-op if already executing (the `activeRuns` map); else flips to `running` and re-launches — `executeRun` re-enters at the first non-`succeeded` step. Manual secrets are re-suppliable in the resume body (they live only in the in-memory `pendingManualSecrets` map, never the record, so a fresh-process resume needs them again unless already stored).
- **Teardown** (`teardownBootstrapResources`): per-resource, explicit, **never automatic**. For each selected step with a `createdResource`, `teardown.ts` maps `kind` → the matching T-058 `delete*` (or `rm -rf` for a directory); on success the step flips back to `pending` so a later resume recreates it. Secondary args (e.g. the Firebase project for a hosting site) come from `run.params` — including the run's chosen identities (T-097), because a resource created as one account may be invisible/forbidden to the host's active login.

**Param derivation (`derive.ts`, pure).** `POST /api/provisioning/derive` (name → editable params): `slug(name)` = lowercase, non-alphanumerics→hyphens, collapsed/trimmed (npm-safe). Globally-unique ids carry a short random suffix — `gcpProject = firebaseProject = hostingSite = slug-XXXX`; `apiServiceName = slug-api`; `githubRepo`/`dbName = slug`; `directory = <projectsRoot>/slug`; `region = us-central1`. Atlas `atlasProjectId`/`clusterName` come from **global config** (`projectsRoot`, `atlasProjectId`, `atlasClusterName` added in T-059) as **defaults that pre-select the wizard's dropdowns** — since T-063 the wizard can also pick project+cluster inline, so global config is no longer a prerequisite; still absent (and unselected) → `provisionMongo` skips. The suffix is an argument (the route generates it), keeping derivation a pure, testable function. **Path handling (T-062):** the route resolves a leading `~`/`~/` in `projectsRoot` via `expandHome()` (in `derive.ts`) to `os.homedir()` *before* calling derive, then requires the result to be `path.isAbsolute` — an empty/relative root returns **400** ("Set a Projects Root…") rather than yielding a literal `~/...` directory or a `path.join(undefined)` crash. `getConfig()` also now parses the stored singleton through `GlobalConfigSchema`, so a config doc written before a field existed (e.g. pre-T-059, missing `projectsRoot`) backfills the schema default on read instead of returning `undefined`. `deriveBootstrapParams` stays pure — it receives the already-expanded absolute root.

**Reuse boundary (`BootstrapEffects` in `effects.ts`).** Every leaf side effect — fs/git, the reused route functions (`syncProject`, `scaffoldDeployFiles`, `pushSecretsToGithub`, all newly exported), the secrets store, Mongo, and the T-058 primitives — is one named method behind this interface. `buildBootstrapEffects({ signal })` wires the reals (and threads the abort signal into every CLI's `run`); tests inject fakes.

**Testing.** `bootstrap.test.ts` drives `executeRun` against **real Mongo** (STANDARDS: don't mock the DB; uses a `dialocus_test_bootstrap` DB) with a fully **faked** `BootstrapEffects` — asserting: full progression → `completed`; a failing step → `failed` + halt + later steps `pending`; resume skips succeeded + re-runs the rest; abort leaves the in-flight step `pending`; teardown destroys + resets the owning step; `provisionMongo` skips without Atlas. `derive.ts` is unit-tested pure.

**Wizard UI (T-060, `packages/app/src/components/bootstrap/`).** A four-step modal — `bootstrap-wizard.tsx` is the shell + step indicator; `cli-gate-step` / `review-step` / `secrets-step` / `progress-step` are the screens; `field.tsx` holds the shared `LabeledInput`/`WizardFooter`; `account-selection.ts` holds the pure identity-pick rules (T-098, below). API client lives in `api.ts` as `provisioningApi` (auth, billingAccounts(account?), atlasProjects(profile?), atlasClusters(projectId, profile?), derive) + `bootstrapApi` (start, get, abort, resume, teardown), with frontend mirrors of the auth/billing/atlas response shapes (those types are API-internal), including T-097's `accounts: string[]` per CLI and gh's `accountDetails: GhAccount[]`. State split follows FRONTEND.md: **server state is React Query** (CLI auth, billing accounts, derive result, the run); the **multi-step form is a Zustand draft** (`store.ts`), `persist`ed to localStorage but **`partialize` drops the secret values** — they live in memory only until POSTed. Sharp edges:
- **`runProjectId` is the mode switch.** Null → the modal collects inputs; set (after `POST /api/bootstrap` returns) → the modal forces the Build view and polls. It's persisted, so reopening mid-run resumes the live view. The Build step polls at 1.5s while `status === 'running'`, off otherwise (terminal/at-rest states change only on a user action), mirroring `deploy-settings.tsx`. Every control mutation writes its returned run back via `setQueryData(['bootstrap', projectId], run)`.
- **Re-derive guard.** Next from the Login step re-derives only when the project name changed (`params.name !== name`), so edits on the Review step survive a Back/Next.
- **Inline Atlas pick (T-063).** The Review step has dependent `<select>`s for the Atlas **project** (`useQuery(['atlas-projects'])`) and **cluster** (`useQuery(['atlas-clusters', projectId], { enabled: !!projectId })`) — choosing a project sets `params.atlasProjectId` and **clears** `params.clusterName` (old cluster belongs to old project); the cluster select is disabled until a project is chosen. Derive still pre-fills both from global config, so they pre-select. Atlas stays **optional** — if `atlasProjects` returns `{ ok: false }` (not authed) the dropdowns are replaced by the skip-and-paste-`MONGO_URI` message, and leaving either select empty shows the same hint (`provisionMongo` skips). Picking project+cluster is **not** part of `canNext`.
- **Identity pickers (T-098, on the T-097 backend).** When a CLI reports more than one login (`accounts.length > 1`), its `CliRow` swaps the static account label for a native `<select>`; single-login rows are unchanged (the sole identity is still treated as the pick — atlas reports profiles without an active one, so the row's label comes from the pick). All selection logic is pure in `account-selection.ts` (tested with canned `AuthStatus` fixtures): `withDefaultAccounts` fills unset/stale picks once the auth probe resolves (gcloud → active; firebase → the gcloud email if it's also a firebase login, else firebase's active/first; gh → active login; atlas → active/first profile) and returns the **same reference** when settled, so the cli-gate effect never loops and a Re-check never clobbers an explicit pick (a persisted pick whose login vanished from the host is treated as unset); `withAccountPick` applies a dropdown choice — a gcloud pick drags the firebase pick along **unless** firebase was hand-picked (`firebaseHandPicked`, part of the persisted draft); `selectedGhAccount` feeds the scope gate (per-login scopes). The store's `accounts` draft is persisted (identities are non-secret) and stamped onto `params` as the T-097 fields (`gcloudAccount`/`firebaseAccount`/`githubAccount`/`atlasProfile`) by `mergeAccountsIntoParams` — on `setParams` (derive) AND on every `setAccounts`, because the re-derive guard means changing a pick after derive won't re-run `setParams`; unset picks serialize away (absent = active-login behavior). The Review step keys the billing query by the gcloud pick (`['billing-accounts', account]` → `?account=`) and the Atlas queries by the profile pick, clears a selected `billingAccountId`/`atlasProjectId` that's missing from the refetched list (a foreign identity's id must force a re-pick, not a run failure), and renders the picks read-only ("Created as").
- **Resume secrets.** The server keeps manual secret values in an in-memory map; the wizard re-sends the draft secrets on resume **only if still in memory** (`ANTHROPIC_API_KEY` non-empty) — after a page reload they're gone and resume relies on the server map.
- **Native controls, not a shadcn input set.** The app uses native `<input>`/`<select>` + Tailwind everywhere; only `Dialog` is a Radix component. The wizard matches that. `DialogContent` gained a `sizeClassName` prop (default `max-w-md`) so the wizard widens to `max-w-2xl max-h-[85vh] overflow-y-auto` without the two `max-w-*` classes fighting; the teardown-confirm is a nested `Dialog` at the default width.
- **Manual cloud verification only.** The full provisioning round-trip needs authed CLIs + real cloud, so the UI states/gating are browser-verifiable by driving the run state the API reports; live bootstrap is manual.

## Secrets Store

Per-project env/secrets, kept **encrypted at rest in the shared Mongo collection `project_secrets`** (one doc per project), portable across machines (T-072). `secrets-store.ts` owns the collection + the encrypt/decrypt translation; `secrets-crypto.ts` owns the crypto; `routes/secrets.ts` owns the HTTP surface and the `gh` mechanics.

**Encryption (`secrets-crypto.ts`).** Key material is a passphrase — the **same secret on every machine** (it decrypts ciphertext in the shared DB) — from one of two sources, env winning (T-074): `process.env.DIALOCUS_SECRETS_KEY` if set, else `readKeyFile()` (the per-host file). `passphrase()` encodes that precedence; `secretsKeySource()` returns `'env' | 'file' | null` for the status endpoint and the set/reveal guards; `isSecretsKeyConfigured()` is `secretsKeySource() !== null`. A 32-byte key is derived once via `scryptSync(passphrase, KDF_SALT, 32)` and cached per passphrase (`KDF_SALT = 'dialocus-secrets-v1'` is a fixed, non-secret domain-separation constant); because the cache keys on the passphrase **string**, a key newly set through the UI simply misses the cache once and re-derives — no extra cache work. `encryptValue(plaintext)` → AES-256-GCM with a **random 12-byte IV per call**, returning the self-describing string `iv:authTag:ciphertext` (three base64 segments). `decryptValue(packed)` is the inverse and **throws** on a wrong key or tampering (GCM auth-tag mismatch). `assertSecretsAvailable()` gates the store; `SecretsLockedError` is thrown when neither key source is present. **Never log the passphrase, the derived key, or any plaintext value.** No rotation tooling — rotating the key would orphan all existing ciphertext (set explicitly refuses overwrite; change it by deleting the file + re-encrypting, a follow-up).

**Key file (`secrets-key-file.ts`, T-074).** The ONLY module that touches `~/.dialocus/secrets-key` (raw key string, no JSON, mode `0600`, alongside `~/.dialocus/projects/`). `readKeyFile()` is a **sync read** (it's called per request via `locked()`) whose result is **cached in-process** — including a cached `null` for the absent-file case, so an unconfigured host doesn't stat the disk every call. `writeKeyFile({ key })` does `mkdir -p ~/.dialocus`, writes mode `0600`, then `invalidateKeyFileCache()`; the set endpoint relies on that invalidation so a just-written key is read back without a restart. The three endpoints in `routes/secrets.ts` are host-level (not project-scoped) and the `locked()` guard does NOT apply: `GET /api/secrets/key-status` → `{ configured, source }` (never the value); `POST /api/secrets/key` → `409` if env-managed (`DIALOCUS_SECRETS_KEY` set) or the file already exists (no rotation), else `generate` mints `randomBytes(32).toString('base64')` or `key` is adopted after a `< 16` chars `400`, then `writeKeyFile` + `await migrateLocalSecretsToDb()` + return `{ source: 'file', key }`; `GET /api/secrets/key` reveals the active key (env or file) so it can be copied to a second machine. Acknowledged tradeoff: cleartext key on disk, set/revealed through a no-auth endpoint — matches the existing single-user, local, on-device `.env` posture.

**Document shape.** `project_secrets` doc `{ projectId, environments, shared, byEnvironment, meta }`. **Value strings are ciphertext; key names, `environments`, and `meta` are plaintext.** `readSecretsStore` loads the doc and decrypts values into the plaintext in-memory `SecretsStore` the rest of the code already uses; `writeSecretsStore` encrypts before an `updateOne(..., { upsert: true })`. The in-memory shape (what `resolveEnvironment`/`keyScope`/`describeStoreKeys` operate on) is unchanged:
```jsonc
{
  "environments": ["local", "prod"],         // ordered; local + prod always present, both permanent
  "shared": { "ANTHROPIC_API_KEY": "sk-..." }, // keys with ONE value across every environment (plaintext in memory, ciphertext in Mongo)
  "byEnvironment": {                           // keys whose value DIFFERS per environment
    "local": { "MONGO_URI": "mongodb://localhost/app" },
    "prod":  { "MONGO_URI": "mongodb+srv://atlas/app" }
  },
  "meta": { "lastPushedAt": "2026-06-06T...", "lastReconciledAt": "2026-06-06T..." }
}
```
**Locked feature.** With neither key source present, `readSecretsStore`/`writeSecretsStore` call `assertSecretsAvailable()` → throw `SecretsLockedError`; `routes/secrets.ts` guards every project-scoped handler with `locked(reply)` → `400 { error: 'Secrets locked: no encryption key set on this machine' }`, and the frontend Secrets tab shows an inline "locked" panel pointing to **Global Settings → Secrets Encryption** instead of a generic failure. The rest of the app is unaffected. During a **bootstrap run** the same lock surfaces as a normal step failure (`provisionGcp`/`provisionMongo`/`collectManualSecrets` write through the store, so `readSecretsStore` throws) — the run halts with the actionable message and is resumable once the key is set.
**The layer invariant:** a key lives in `shared` OR in `byEnvironment` (under one or more environments) — **never both**. The "varies per environment" toggle (`POST /secrets/scope`) moves a key between the layers. `PUT /secrets` defends the invariant (400 if a `set` would land a key in both).

**`resolveEnvironment({ store, env })`** = `{ ...shared, ...(byEnvironment[env] ?? {}) }` — the materialized key/value set for one environment. This is what `write-env`, `push-github`, and `reconcile` operate on. The store holds *all* environments at once; a `.env` file holds *one* env's resolved set — that's the "write either env without losing the other" guarantee.

**Empty state.** A project with no `project_secrets` doc reads as a fresh `{ environments: ['local','prod'], shared: {}, byEnvironment: { local: {}, prod: {} }, meta: {} }`. A corrupt doc throws via the document schema's `parse` rather than silently dropping secrets. Module helpers `resolveEnvironment`, `keyScope`, and `describeStoreKeys` keep the route handlers thin and the invariant in one place.

**One-time file → DB migration (`secrets-migrate.ts`).** `migrateLocalSecretsToDb()` runs once at startup (after the slug/githubRepo backfills, in `index.ts`). For each `~/.dialocus/projects/*.json` on this host with **no** existing `project_secrets` doc: it reads + normalizes the file (including the pre-T-056 flat `{ env, meta }` shape → `shared`), then `writeSecretsStore` encrypts it into Mongo and logs `INFO: migrated secrets for project <id> to encrypted DB (local file retained as backup)`. It is **idempotent** (an existing doc is never overwritten from a stale file), **non-destructive** (the local file is left as a backup), and **skips with a WARN** when `DIALOCUS_SECRETS_KEY` is unset (can't encrypt) — never failing startup. A single corrupt file is logged and skipped so it can't block boot.

**Local `.env` capture (`env-capture.ts` + `scripts/capture-env.ts`, T-076).** A maintenance script — **not** a startup hook or an HTTP route — that pulls a host's scattered `.env` values into the store so they're portable. `captureAllEnvFiles()` iterates every `projects` record, resolves each via `resolveProjectDir`, and runs `captureProjectEnv` over those with a checkout. The shared `.env` parser (`parseDotEnv`) was extracted to `dotenv-parse.ts` so the route and the script can't drift.

- **git-as-truth for "won't ship with a clone."** Discovery (`discoverUntrackedEnvFiles`) is the **union** of two `git ls-files -z` listings, both run through the never-throws `run`: `--others --ignored --exclude-standard` (untracked *and* gitignored — where `.env` usually sits) and `--others --exclude-standard` (untracked but *not* ignored — an un-gitignored `.env.development`). Committed `.env*` are *tracked*, so they never appear (a fresh clone already has them). Pathspecs `':(glob)**/.env*'` + `':(glob).env*'` match at **varying depths** (the `:(glob)` magic makes `**/` span directories; the bare root pathspec is listed separately because `**/.env*` reads as "in a subdirectory"). `.env.example` and any path under `node_modules` are filtered out; results are absolute and **sorted** so the flatten's "first encountered" is deterministic.
- **Flatten/dedup (`flattenEnvFiles`, pure).** Collect every value seen per key across the sorted files. One distinct value → no conflict. Differing values → prefer the first **non-localhost** value (`localhost`/`127.0.0.1`) over any localhost one; an all-localhost or all-non-localhost set keeps the first. Collisions are returned (`{ key, keptNonLocalhost }`) and logged value-redacted: `INFO: <slug> <KEY>: kept non-localhost value over localhost` or `… kept first of multiple differing values`. **Never prints a value.**
- **Invariant handling (`mergeCapturedIntoShared`, pure).** Folds the flattened map into `shared`. A captured key already tracked `perEnv` is **skipped** (`WARN: <slug> <KEY> already tracked per-environment; left as-is`) so it can't violate the shared-XOR-perEnv invariant; every other key is written to `shared`, **overwriting** any existing shared value (the local `.env` is the source of truth for this one-time capture).
- **Idempotency + guards.** Re-reads the files and re-writes the same `shared` set each run. A project with no checkout logs `INFO: <slug> no checkout on this machine; skipped`; one with no untracked env files logs `INFO: <slug> no untracked .env files found`; a checkout that isn't a git repo WARNs and is skipped. **Locked guard:** if no encryption key is configured it warns and exits before any write (mirrors `migrateLocalSecretsToDb`) — never plaintext. **Known consequence** (documented, not solved): a `VITE_*`/base-URL key that is localhost in `.env.development` and a prod URL in `.env.production` captures as the **prod** value, so the new machine's frontend talks to the deployed API; the final summary line flags this for per-key override in the Secrets tab.

**Routes** (`/api/projects/:id/secrets`):
- `GET /secrets` → `{ environments, keys: [{ name, scope: 'shared'|'perEnv', setIn? }], meta, required, optional, missingRequired }` — **keys + scope only, never values**. `setIn` (perEnv only) = envs holding a non-empty value. `required`/`optional` come from the deploy manifest; `missingRequired` = required names not in `resolve('prod')` (required is a deploy/prod concept).
- `GET /secrets/:key?env=<env>` → `{ key, value }` — the reveal flow. Shared keys ignore `env`; perEnv keys return `byEnvironment[env]?.[key] ?? ''`. `env` defaults to `local`. 404 if the key is in neither layer. Values are fetched one at a time behind an explicit "Reveal" action, never returned in the list. (Fastify routes the static `/secrets/reconcile` ahead of the param `/secrets/:key`, so there's no collision.)
- `PUT /secrets` → patch body `{ shared?: { set?, remove? }, byEnvironment?: Record<env, { set?, remove? }> }`. Patches values **within their current scope** (does not change scope). Removes apply after sets. A patch, **not** a full-map replace: the masked editor only knows the values the user revealed or typed, so a full-map PUT would clobber untouched secrets. Returns the resulting `keys` structure.
- `POST /secrets/scope` → `{ key, scope, fromEnv? }`. Moves a key between layers **server-side** (so the client never reveals a value to fork it). → `perEnv`: copies `shared[key]` into every environment, deletes `shared[key]` (400 if not currently shared). → `shared`: sets `shared[key] = byEnvironment[fromEnv][key]` (`fromEnv` required = the active env), deletes the key from every env map (400 if not currently perEnv) — **discards the other envs' values** (intended; UI warns).
- `POST /secrets/environments` → `{ add?, remove? }`. Env names validated against `^[a-z][a-z0-9-]*$`. `local`/`prod` are permanent (400 on remove). Removing an env deletes its `byEnvironment[env]` map (shared keys unaffected); adding creates an empty map. Returns the updated `environments`.
- `POST /secrets/write-env` → `{ env }` (default `local`). Writes `<projectDir>/.env` (`KEY=value\n`) from `resolveEnvironment(env)`, then `ensureGitignored()` appends `.env` to the project `.gitignore` if it isn't already ignored. Returns `{ env, wrote }`.
- `POST /secrets/import-env` → `{ env, apply? }` — reads `<projectDir>/.env` back into the store (the values-into-the-UI direction). 400 if no `.env`. Parses `KEY=value` (blank/`#` lines skipped, split on first `=`), diffs each key against `resolve(env)`: `new` (in neither layer), `changed` (differs; shared keys flagged `affectsAllEnvironments`), `unchanged`. **Preview entries carry key + scope only — never values** (a changed shared value would leak a tracked secret). `apply` falsy → preview, no writes. `apply` true → **import target rule:** existing shared key → update `shared[key]` (all envs); existing perEnv key → set `byEnvironment[env][key]`; **new** key → set `byEnvironment[env][key]` (a `.env` is one environment's materialized truth, so novel keys belong to that env — user can later toggle to shared).
- `POST /secrets/push-github` → optional `{ keys }` subset, pushes `resolveEnvironment('prod')`. For each key runs `gh secret set <KEY>` with the value piped via **stdin** (`gh secret set` reads the value from stdin when `--body` is absent — there is no `--body-file` flag; T-066), not argv, so it never lands in the process list, `cwd` = project dir (gh resolves the repo from the git remote). Updates `meta.lastPushedAt`. On non-zero exit, returns `{ error: <gh stderr verbatim>, pushed }`.
- `GET /secrets/reconcile` → runs `gh secret list --json name,updatedAt`, diffs names against `resolveEnvironment('prod')` keys and the manifest. Returns `{ inGitHubNotTracked: [{name,updatedAt}], trackedNotPushed: [name], missingRequired: [name] }`. Updates `meta.lastReconciledAt`.

**Push/reconcile are prod-pinned.** Both serve the deploy, which always runs against `prod`, so they resolve the `prod` environment (`DEPLOY_ENV` constant) regardless of the UI's active environment.

**Manifest resolution.** `readDeployManifest()` tries `<projectDir>/.dialocus/deploy-manifest.json` first, then falls back to dialocus's `templates/deploy/deploy-manifest.json`, validating with `DeployManifestSchema`.

**Why name-level reconcile.** `gh secret list` returns names + timestamps only — GitHub never exposes values. So reconcile can only diff names; the encrypted `project_secrets` doc is the sole source of truth for values (`gh` is assumed installed + authenticated on the host, same prerequisite as the `claude` CLI).

## Deploy Dashboard

Per-project deploy trigger + observability. `routes/deploy.ts` owns the HTTP surface and the `git`/`gh` mechanics. **Dialocus only triggers and observes — GitHub Actions does the deploy.**

**Routes** (`/api/projects/:id`):
- `POST /deploy/scaffold` → copies the three `templates/deploy/` files into the project, substituting the project's params into the `__TOKEN__` placeholders (`deploy.yml` → `.github/workflows/deploy.yml`, `firebase.json` → repo root, `deploy-manifest.json` → `.dialocus/deploy-manifest.json` verbatim, since it has no placeholders). 400 if any required param is unset. Same canonical-copy pattern as `run-tickets.sh` (root located via `import.meta.url`, four levels above `routes/`).
- `POST /deploy` → triggers a deploy (cwd = project dir). 400 if config incomplete. Resolves the SHA, dispatches the workflow, captures the run id, inserts a `deployments` record with `status: 'queued'`, and returns it.
- `GET /deployments` → history, latest first, with lazy refresh (below).

**SHA capture.** Before dispatching, `git rev-parse <ref>` resolves the local SHA of the deploy ref so the record says *what* was deployed. If the captured run reports a `headSha`, that wins (it's the SHA GitHub actually built). `git rev-parse` failing (not a repo / bad ref) is a 400 — it also pre-validates that the dispatch can work.

**Run-id capture quirk.** `gh workflow run` does **not** return the dispatched run's id — a known gh limitation. We recover it by polling `gh run list --workflow <wf> --branch <ref> --event workflow_dispatch --limit 5 --json databaseId,headSha,createdAt,url,status` right after dispatch, and selecting the newest run whose `createdAt` is at/after the trigger moment (with a 10s buffer for host↔GitHub clock skew). Up to 6 short-spaced attempts, because the run takes a moment to appear. If capture fails, the record is still inserted with `workflowRunId: null` / `runUrl: null` — it just can't be refreshed later.

**Lazy refresh on read (why no worker).** A deploy can take minutes; a background poller would be a whole subsystem (scheduling, lifecycle, failure handling) for a single-user local tool. Instead, `GET /deployments` refreshes any non-terminal record (`queued`/`in_progress`) inline before responding: `gh run view <id> --json status,conclusion,url`, mapped onto the state machine and written back to Mongo if changed. Consequence: a record's status trails GitHub by one read — it only advances when someone opens the Deploy tab (which the UI polls on a `refetchInterval`, fast while a deploy is active, slow otherwise).

**State mapping.** GitHub's in-flight `status` (`queued`/`in_progress`) passes through unchanged; a `completed` run resolves by `conclusion` — `success` → `success`, `cancelled` → `cancelled`, everything else (failure, timed_out, …) → `failed`. The non-terminal set is `['queued', 'in_progress']`.

**Mongo record shape** (`deployments` collection, validated by `DeploymentSchema` in `@dialocus/shared` on insert):
```jsonc
{
  "id": "uuid",
  "projectId": "uuid",
  "sha": "abc1234...",
  "ref": "main",
  "triggeredAt": "2026-06-06T...",      // ISO string
  "workflowRunId": 1234567890,          // null if capture failed
  "runUrl": "https://github.com/.../actions/runs/...", // null if capture failed
  "status": "queued",                   // queued|in_progress|success|failed|cancelled
  "conclusion": null                    // gh conclusion verbatim once terminal
}
```

`gh`/`git` are assumed installed + authenticated with a git remote on the host (same prerequisite as the secrets store). All `gh`/`git` failures surface their stderr verbatim as structured errors, never swallowed.

## Next Steps Proposal Engine

**File format + store (`packages/api/src/proposals.ts`).** Each proposal is a markdown file in `docs/proposals/`: a single-line frontmatter block (`id`, `title`, `status`, `threadId`, `createdAt`) then a body (`## Rationale` / `## Suggested scope`). The parser is hand-rolled on purpose (**no YAML dependency**): frontmatter values are everything after the first `: ` on a line (so titles may contain `:`); a bare `key:` (empty `threadId`) parses to `''`. The **canonical id is the frontmatter `id`**, never the filename — the API addresses proposals by id. Filenames are a title slug with `-2`/`-3`/… appended on collision (cosmetic only). This module is the only thing that touches `docs/proposals/`; it owns `listProposals`/`readProposal`/`createProposals`/`setProposalStatus`/`deleteProposal` and exports `MAX_PROPOSALS = 3` as the single source of the cap. The dir is created lazily on first write; a missing dir reads as an empty list.

**id/timestamps are API-assigned, not agent-assigned.** `generateProposals` returns only `{title, rationale, scope}` (validated with a Zod array schema after extracting first `[` … last `]` from the agent's output). `createProposals` assigns `id`/`createdAt`/`status: proposed` and writes the files — so ids and timestamps are always reliable regardless of agent behavior.

**Two one-shot agents (`claude-runner.ts`).** Both reuse a private `collectAssistantText` helper (same spawn/stream-json/collect-final-assistant-text shape as `summarizeMessages`). `generateProposals` is read-only (`--allowedTools Read,Glob,Grep,Bash`, `bypassPermissions`) and is prompted to emit a bare JSON array. `draftTicketFromProposal` has full tools (`Read,Edit,Write,Bash,Glob,Grep`) and is told to read `STANDARDS.md` (+`FRONTEND.md` if UI), base the ticket on `docs/tickets/TEMPLATE.md`, write `docs/tickets/<filename>`, and append the filename to `queue.txt`. Its return value is ignored — the route verifies the file on disk instead of trusting the agent.

**Routes (`routes/proposals.ts`).** Project dir resolved as `project.workingDirectory ?? project.directory`, then `join(dir, 'docs', 'proposals')` (same convention as `server.ts`). An in-memory `proposalsBusy: Set<projectId>` guards refill + draft-ticket (returns 409 if already busy; released in a `finally`). Sharp edges:
- **refill** is the idempotent unit a future scheduler will call: it returns 400 if `nextStepsEnabled !== true`, computes `deficit = MAX_PROPOSALS - count` (count includes promoted), no-ops with `{generated: 0}` when `deficit <= 0`, else generates+writes and returns the fresh list. Safe to invoke repeatedly.
- **promote** is idempotent-ish: if already `promoted` with a live thread it returns that thread (200) instead of creating a second. Otherwise it inserts a `tech-lead` thread (with `proposalId` set + one seed **user** message) and flips the proposal to `promoted` — it does **not** spawn the chat agent.
- **draft-ticket** computes the next `T-NNN` by scanning `docs/tickets/*.md` for the max number, builds `T-NNN-<slug>.md`, runs the agent, then `readdir`s the tickets dir to confirm the file exists. Only on success does it `deleteProposal` and clear the thread's `proposalId`; otherwise 500 and the proposal survives.
- **dismiss** (`DELETE`) removes the file and, if the proposal was promoted, clears `proposalId` on its thread (the thread itself is left intact). Returns 204. This is what keeps the cap-of-3 from deadlocking on unwanted proposals.

**Thread `proposalId` link.** `ThreadSchema` gained `proposalId: z.string().uuid().nullable().optional()` — the explicit, traceable back-link from a discussion thread to its proposal (no magic strings). Set on promote, cleared on draft/dismiss. `GET /api/threads/:id` returns it, which is how `message-panel.tsx` knows to show the Draft-ticket banner.

**Client-orchestrated auto-refill + notify (`use-generate-next-steps.ts`).** There is **no backend change** for self-healing/notify — the whole feature is client orchestration over the *unchanged* idempotent `refill`. `useGenerateNextSteps(projectId)` returns `{ generate, isGenerating, error }` and wraps a TanStack mutation over `proposalsApi.refill`. The mutation's `mutationFn` captures the pre-refill proposal ids from the `['proposals', projectId]` cache *before* awaiting refill, so `onSuccess` can diff the response's `proposals` to name a single new step. `onSuccess` always invalidates `['proposals', projectId]`, then — only when `generated >= 1` — builds and fires one notification via `useTurnNotification().notifyIfBackgrounded` (`generated === 0` notifies nothing). `projectName` comes from the `['project', projectId]` cache (fallback `'this project'`). Three call sites share the hook: the manual button (`next-steps-settings.tsx`, drives `generate`/`isGenerating`/`error` directly), `dismissMutation.onSuccess`, and `draftTicketMutation.onSuccess` (`message-panel.tsx`) — the latter two call `generate()` as a **follow-on** after their own invalidations so the consume action's success state shows immediately and the replacement lands a few seconds later. **Why client-side:** the notification is foreground-only (T-082's `new Notification()` gated on `document.hidden`), so only live page JS can both initiate generation and know when it finished to raise the alert; there is no server→client channel besides the per-thread chat WS.

**Benign-vs-real refill errors.** `fetchJSON` now attaches the HTTP `status` to the thrown `Error` (`error.status = res.status`) so callers key off the code, not the message. The pure helper `isBenignRefillError` (in `hooks/generate-next-steps.ts`) treats **409** (a refill already in flight behind `proposalsBusy` — the in-flight call still tops the pool up) and **400** (Next Steps disabled after a promote) as benign: the hook swallows them (`console.debug` only), surfaces no `error`, and fires no notification. Any other status (e.g. 500 generation failure) surfaces via `error` for the manual button. Auto-refill side-effects are fire-and-forget — a genuine failure just leaves the pool below 3 until the next action heals it. The notify/benign decisions are extracted into pure functions (`buildProposalNotification`, `isBenignRefillError`) precisely so they're unit-testable without React/DOM — see `generate-next-steps.test.ts` (run via `node --import tsx --test`, the same runner as the api package; the browser tsconfig **excludes** `*.test.ts` since those import `node:test`).

## Database migration

The localhost → Atlas move (T-089). Dialocus historically ran entirely off the
developer's **local MongoDB** (`mongodb://localhost:27017`, db `dialocus_v2`); the
multi-device line of work (T-072 onward) assumed its data already lived on the shared
Atlas cluster. `db-migrate.ts` (pure core) + `scripts/migrate-db.ts` (imperative
runner, wired as `pnpm --filter @dialocus/api migrate-db`) close that gap.

- **`MIGRATION_COLLECTIONS` is the single source of truth** for what migrates and the
  app-level **natural key** each collection matches on — `projects`/`threads`/
  `bootstrap_runs`/`deployments` on `id`, `project_secrets` on `projectId`,
  `global_config` on `_key` (the `'singleton'` row). Adding a new Dialocus collection
  means adding a line here, or the migration silently won't carry it.
- **Natural-key matching, never Mongo `_id`.** All app queries filter on the natural
  key and strip `_id` from responses; the migration matches the same way and lets the
  destination mint its own `_id`. `project_secrets` values are AES-256-GCM ciphertext
  (T-072) and are copied **verbatim** — never decrypted/re-encrypted; the live host
  reads them later with the same `DIALOCUS_SECRETS_KEY`.
- **Non-destructive + idempotent.** For each doc: insert when the dest lacks that key;
  on collision, **skip** (default) or **overwrite** (`--overwrite`); never delete a
  dest doc absent from source. Re-running inserts nothing new (verified: a second
  `--apply` skipped all rows). `--apply` performs the copy; without it the run is a
  dry-run.
- **`assertSafeDestination` guardrail.** The destination credentials are **borrowed**
  from the `lexome-kids` project's prod `MONGO_URI` (a cluster-wide
  `readWriteAnyDatabase` Atlas user), resolved at runtime via `readSecretsStore` +
  `resolveEnvironment({ env: 'prod' })` — **never** written into any committed file. The
  borrowed URI's own database path is forced to the source db name, and
  `assertSafeDestination` throws unless dest db name === source db name (`dialocus_v2`),
  so even with that URI the migration can only ever land on `dialocus_v2`, never the
  `lexome-kids` database. `assertDistinctTargets` blocks migrating a db onto itself. If
  secrets are locked or the donor row/URI is missing, the resolver fails loudly — no
  silent localhost fallback.

**Manual `.env` cutover (completes the move — NOT automated).** The migration only
copies data; it does **not** flip the app's connection. To run the app off Atlas, edit
`packages/api/.env`: set `MONGODB_URI` to the live cluster connection string and keep
`MONGODB_DB=dialocus_v2`. `MONGODB_URI` is a **host-owned key** (T-088) and a deliberate
manual step; the host must carry the same `DIALOCUS_SECRETS_KEY` to decrypt the
migrated `project_secrets`. Data now lives on `cluster0` (`dialocus_v2`). The
recommended long-term path is a **dialocus-owned** Atlas DB user provisioned via
`npm run bootstrap`, rather than permanently borrowing the `lexome-kids` credential.

## Known Complexity

**`workingDirectory` vs `directory`:** The chat and sync routes use `project.workingDirectory ?? project.directory` as the cwd. The schema only defines `directory`. The `workingDirectory` field appears to be a remnant or undocumented override — code defensively falls back to `directory`.

**SSE parsing is manual on both sides.** The backend manually writes SSE format strings. The frontend manually parses them with a `ReadableStream` reader and line-by-line buffer splitting (not using the `EventSource` API, because this is a POST request, not GET). Buffer handling edge cases (partial lines, incomplete JSON) are handled but worth understanding if you're debugging streaming issues.

**Session resume is fragile.** Detection of resume failure relies on string matching ("session" + "not found"/"expired") in both stderr output and error events. If Claude CLI changes its error messages, recovery won't trigger. The recovery prompt replays the full conversation as text, which loses tool-use context.

**Messages embedded in thread documents.** The entire conversation is one MongoDB document. No pagination, no message-level queries. Acceptable now, will need extraction to a separate collection for long conversations.

**No auth, no rate limiting.** This is a single-user local tool. All routes are open. CORS is `origin: true`. If this ever becomes multi-user, the entire auth layer needs to be built from scratch.

**Timestamps are ISO strings, not BSON dates.** Stored as strings in MongoDB, which means date-range queries would need string comparison or conversion. Works fine for the current sort-by-createdAt usage.

**Context injection fires only once.** The `priorMessages` injection in `buildClaudeArgs` only activates when `sessionId === null` and there are prior messages. After the first Claude turn, the thread acquires a `claudeSessionId` and resumes normally. If the session is later lost (e.g., expiry), the standard recovery mechanism handles it — context injection doesn't re-fire.
