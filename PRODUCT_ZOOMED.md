# Dialocus — Product Document

## Core Insight

A conversational IDE for Claude Code. Projects map to filesystem directories; threads are Claude CLI sessions with enforced permission boundaries. The app doesn't call any AI API — it spawns `claude` CLI processes and manages their lifecycle.

Single-user (Neal), no auth — the tailnet is the perimeter. The dev server runs on a host machine and is used from other devices (primarily the phone) over Tailscale HTTPS (`https://<host>.<tailnet>.ts.net`, exposed automatically by `pnpm dev` — T-094); `localhost` still works on the host itself.

---

## Thread Modes (Immutable After Creation)

Each thread locks into a mode at creation. Mode determines what Claude can do:

| | Engineer | Product Design |
|---|---|---|
| **Permission** | `bypassPermissions` | default |
| **Tools** | Read, Edit, Write, Bash, Glob, Grep | Read, Glob, Grep, Bash |
| **Intent** | Full code read/write/execute | Read-only analysis, specs, decisions |

Mode cannot be changed after thread creation. This is intentional — it's a safety boundary.

**Clarifying questions are plain chat, never an interactive prompt (T-083).** Every chat turn runs headless, so the agent has no channel to ask a mid-turn interactive question — the built-in `AskUserQuestion` tool is disabled on every spawn precisely because a call to it would stall the turn with no way to answer. The dialogue-first workflow still works as intended: when the agent needs a decision (especially before writing a ticket), it asks in its normal streamed reply, and the user's next message is the answer. A deliberately underspecified request gets clarifying questions back as a normal message, not a hung turn.

---

## Model Selection (T-090)

The model each `claude` spawn runs under is configurable, not hardcoded. There are
**five global defaults**, one per spawn task — interactive **chat**, thread
**summarize**, next-steps **proposal** generation, **ticket drafting**, and
**ticket execution** — each a field on `GlobalConfig`, edited in Global Settings →
Models.

The fifth, **ticket execution** (`GlobalConfig.ticketModel`, T-091), is the coding
agent `scripts/run-tickets.sh` spawns to implement a queued ticket. That runner is a
bash script distributed into each managed project at run time (never committed
there), so it can't import the config — the API passes the model to it through the
`DIALOCUS_TICKET_MODEL` environment variable when it spawns the run. The script
applies the resolved model to **all four** of its `claude` calls (coding,
coding-retry, QA, and handoff-recovery) — the user's mental model is "the
run-ticket agent," so QA/recovery are not split onto a separate model. A **direct**
script invocation (run by hand, outside the app) falls back to
`claude-opus-4-8` — the prior hardcoded value — so it works unchanged.

Since **T-107** this global model is only the *last* of three layers: a per-project
override and a per-ticket marker sit above it, exactly mirroring ticket effort (see
below). The two knobs are now shaped identically.

A thread additionally carries an optional **chat model override** (`Thread.model`).
The resolution rule for a chat turn is:

```
effective chat model = thread.model ?? GlobalConfig.chatModel
```

Unlike `mode`, the override is **editable after creation** (chosen at thread
creation, changed inline from the thread header) — downshifting a thread to a
cheaper model mid-conversation is the point of per-thread control. Changing it does
**not** reset `claudeSessionId`: the next `--resume` turn simply runs under the new
model.

The model picker (rewritten in T-093) is an **always-editable text field** — the
free-text value is the source of truth, and any string the user types or **pastes**
is passed straight to `--model`. `--model` accepts an alias (`opus`/`sonnet`/`haiku`,
resolving to the latest of that tier) or a full id (`claude-opus-4-8`, pinning a
version). Next to the field a dropdown (chevron) opens a **dialog** listing models;
picking a row fills the field. The list is **fetched only when the dialog opens** —
`GET /api/models` asks Claude for the current models on demand, and since **T-105**
**caches** that answer in server memory for the life of the process (there is still no
background refresh; the dialog re-asks the *endpoint* on every open, which is a cache
hit after the first). So the first open of a session waits on the probe and the rest
are instant. A **Refresh** action in the dialog (`?refresh=1`) re-probes, bypassing the
cache — the escape hatch for a model that ships mid-session; it shows a busy state and
updates the list in place. The endpoint returns
`{ models: string[], source: 'probe' | 'cache' | 'fallback' }`: `'probe'` is a live
answer, `'cache'` is the remembered one, and `'fallback'` means the probe failed
(model taken down, offline, malformed output) **with nothing cached**, so the static
`MODEL_SUGGESTIONS` list was returned instead — the dialog shows a muted
"showing defaults" note but remains fully selectable. A failed probe never discards a
cached list: a **Refresh** that fails keeps the last known list (`source: 'cache'`, with
its own muted "Couldn't refresh" note), and because failure also never *writes* the
cache, a transient outage doesn't persist until restart — the next open re-probes. A
dev-server restart clears the cache, which is fine: the model list changes rarely.
`DEFAULT_MODEL =
claude-opus-4-8` equals the previously-hardcoded value, so behavior is unchanged
until a setting is edited. An empty string is invalid (`--model ''` would break the
spawn). Provider switching (a different vendor entirely) is out of scope — this is
model selection within Claude.

---

## Chat Effort (T-101)

The **reasoning effort** of chat turns is configurable the same way the chat model
is. Effort maps to the CLI's `--effort` flag — a fixed five-value enum
(`low`/`medium`/`high`/`xhigh`/`max`) controlling reasoning depth and token spend —
so unlike the model there is **no probe and no free text**: the pickers are plain
selects over `EFFORT_LEVELS`.

`GlobalConfig.chatEffort` (Global Settings → Models, "Chat effort") is the default;
`Thread.effort` is an optional per-thread override:

```
effective chat effort = thread.effort ?? GlobalConfig.chatEffort
```

Design decision (Neal): dialocus **always** stores a default effort and **always**
passes `--effort` on chat spawns — silently inheriting the CLI's own default would
be a leaky abstraction. `DEFAULT_EFFORT = 'xhigh'` equals Claude Code's current CLI
default, so pre-existing threads and config docs behave identically.

The thread header shows the effective effort next to the model control; picking a
level saves immediately (no separate Save button) and — like the model override —
does **not** reset `claudeSessionId`. New threads start with a null override (no
creation-form input), and compressing a thread carries the override onto the
rebuilt thread. **Scope: chat turns only** — summarize, proposals, and draft-ticket
pass no `--effort` and stay on the CLI default; the ticket runner has its own
effort setting (next section).

---

## Ticket Effort (T-102)

The ticket runner's reasoning effort is configurable in **three layers**, resolved
most-specific-first:

```
effective ticket effort = ticket marker ?? Project.ticketEffort ?? GlobalConfig.ticketEffort
```

- **Global default** — "Ticket effort (default)" in Global Settings → Models, next
  to the "Ticket execution" model field. Defaults to `xhigh`, so nothing changes
  until edited.
- **Per-project override** — a compact select on the Tickets tab next to Run Next /
  Run All. Its "default" option is labeled with the live global value (e.g.
  `default (xhigh)`); picking a level saves immediately, picking "default" clears
  back to follow-global.
- **Per-ticket marker** — a line in the ticket file exactly matching
  `Effort: <level>` at column 0 (conventionally directly under the title; the
  ticket TEMPLATE documents it). Set either by editing the ticket file or, since
  T-109, straight from the row's effort control on the Tickets tab.

Same always-pass principle as chat effort (Neal): the runner **always** passes
`--effort` to all **four** of its `claude` spawns — coding, handoff recovery, QA,
and retry coding — one knob per ticket run, exactly like the ticket model. The
project/global value reaches the script via the `DIALOCUS_TICKET_EFFORT` env var,
fixed when a run spawns (a settings change applies from the **next** run), while
the marker is read by the script per ticket — so a `Run All` batch gives each
ticket its own effort.

### Ticket-runner model: the same three layers (T-107)

T-102 left the ticket **model** global-only. **T-107 reversed that decision**: the
model now resolves through the identical chain, with the identical delivery split.

```
effective ticket model = ticket marker ?? Project.ticketModel ?? GlobalConfig.ticketModel
```

- **Global default** — "Ticket execution" in Global Settings → Models (T-091).
- **Per-project override** — a free-text model field on the Tickets tab, next to the
  effort select. Empty means follow-global, and its placeholder names the value it
  would follow (e.g. `default (claude-opus-4-8)`); typing commits on blur/Enter,
  picking from the model dialog commits immediately, clearing it saves null.
- **Per-ticket marker** — a line in the ticket file exactly matching `Model: <id>` at
  column 0 (conventionally under the title, like the `Effort:` marker; the ticket
  TEMPLATE documents both). Set by editing the ticket file, or since T-109 from the
  row's model chip on the Tickets tab.

Unlike effort's five fixed levels, a model is **free text** at every layer: ids can't
be enumerated, so any single whitespace-free token is accepted and passed straight to
`--model`. A well-formed but nonexistent id fails when the run spawns — the same
failure as typing it into the global setting. A marker-shaped line that isn't the full
shape (spaces in the value, say) is ignored *with a warning on the runner's stderr*,
never silently.

### Setting both markers from the ticket table (T-109)

Both markers are editable **inline on the row**, which is where you actually triage:
you scan the pending list and pin a bigger model on the architecture ticket, a
smaller one on the rote ticket, in a couple of taps. Each **pending queue row** and
each **backlog row** carries two low-emphasis controls where the read-only badges
used to be:

- **Model chip** — reads the marker value, or a muted `model: default` when unset.
  Tapping it opens the same model picker dialog the project/global fields use (the
  probed live list), extended for row use with a free-text field for an arbitrary id
  and, *only when a marker is currently set*, a **Use project default** action that
  deletes the marker line.
- **Effort control** — a compact ghost select: `default` plus the five levels.
  Picking a level writes the marker; picking `default` removes it. Five enum values
  don't warrant a dialog, and a native select is the mobile-friendly control.

Completed ✅ / failed ❌ rows keep the **read-only badges** — run history isn't
editable, the same asymmetry that governs move (T-104) and delete (T-108).

Two consequences worth internalizing:

- The ticket file stays the **single source of truth**. The row controls only rewrite
  a marker line; the runner, the three-layer resolution chain, and the env handoff are
  all untouched. Setting a marker from a row and typing the same line into the editor
  are the same act.
- Marker edits are **not blocked during a run**, unlike Backlog/Promote/Delete. A
  marker edit changes ticket *content*, not a list file, so it can't race the runner's
  own `queue.txt` rewrite. The runner reads a ticket's markers once, when it starts
  that ticket — so an edit mid-run either lands before that read or governs the next
  run. Nothing in between.

All four spawns run on the one resolved model, the project/global value is fixed at
spawn while the marker is read per ticket — so a `Run All` batch gives each ticket its
own model as well as its own effort.

## Session Lifecycle

```
[First message in thread]
    → Spawn claude CLI with mode flags + project cwd
    → Extract session_id from stream events
    → Store on thread document

[Subsequent messages]
    → Spawn with --resume <sessionId>
    → Success: same session continues
    → Failure (session not found/expired):
        → Fetch full message history
        → Build recovery prompt (plain text replay)
        → Spawn fresh session (loses tool-use context)
        → Only one recovery attempt per message
```

**Invariant:** Resume failure detection relies on string matching ("session" + "not found"/"expired") in stderr. If Claude CLI changes these error strings, recovery silently stops working.

**Invariant:** Recovery replays conversation as plain text — tool calls and their results from the original session are lost.

**Invariant:** Client disconnect sends SIGTERM to the Claude process. Server shutdown kills all active processes.

---

## Thread Compression

Threads grow stale as conversations get long and Claude's context window fills up. Compression lets the user restart with a clean context while preserving continuity.

**How it works:**
1. User clicks the compress button (available when thread has >5 messages and not streaming)
2. Messages split: everything except the last 5 goes to summarization, the last 5 are kept verbatim
3. A one-shot Claude call (`summarizeMessages`) generates a context summary of the older messages
4. A new thread is created with the same title, containing the summary as the first assistant message followed by the 5 kept messages
5. The original thread is renamed to `{title} - archive` and left untouched
6. The user is navigated to the new thread

**Archive naming:** Compressing an already-archived thread produces `{title} - archive - archive` — no special handling.

**New thread structure:** `[summary message (assistant), ...last 5 messages]`. The `claudeSessionId` is null — first message to the compressed thread starts a fresh Claude session.

**Context injection:** When the first message arrives to a compressed thread, `sessionId` is null but there are stored messages. The prior messages are prepended to the prompt as `User:/Assistant:` text blocks so Claude has context. This only fires once — after the first turn, the thread gets a `claudeSessionId` and resumes normally.

---

## Data Model Relationships

```
Project (1) ──→ (many) Thread ──→ (embedded) Message[]
                                        ↑ append-only, no edit/delete

GlobalConfig (singleton) ──→ template + standards used during sync
```

**Project → filesystem (per-machine, T-070):** A project stores a machine-independent `slug`, not a host-specific path. The `cwd` for Claude CLI spawns is **resolved per-machine** as `<projectsRoot>/<slug>` via `resolveProjectDir` (`projectsRoot` = `DIALOCUS_PROJECTS_ROOT` env override, else `global_config.projectsRoot` with `~` expanded). The old `directory` field is legacy/vestigial — no code reads it for cwd; read endpoints expose a computed `resolvedDirectory` instead. This makes a project a portable identity: the same Atlas record resolves to a different local checkout on each device.

**Project → GitHub remote (set up on this machine, T-071):** The project record stores `githubRepo` as the canonical **`owner/repo`** so a fresh host can clone without resolving the owner from its own `gh` login. It's persisted at bootstrap (resolved once from `gh api user` when the repo is created) and backfilled at startup from each existing checkout's `origin` (parsing both `https://github.com/o/r` and `git@github.com:o/r` forms); a record with no checkout on this host is left unset until opened on the machine that has one. The Project Settings **"This machine"** panel drives the actual setup:
- **No checkout here** → **Clone** `https://github.com/<owner>/<repo>.git` into the resolved directory (HTTPS so the `gh` credential helper authenticates; refuses a non-empty target). If `githubRepo` is unset, an explanation replaces the Clone button.
- **Checkout present** → branch + dirty/ahead/behind summary and **Pull latest** (`git pull --ff-only`). The pull is **non-destructive**: a diverged or dirty tree fails and surfaces git's stderr verbatim — never force, stash, or discard. There is no force option, no conflict-resolution UI, and no branch switching (all out of scope).

Preconditions: `gh` must be authenticated on this host (an auth failure surfaces as git's own error). Concurrent clone/pull on the same project is rejected (409). Clone is always an explicit user action — never automatic on open.

**Git tab — everyday git (T-087):** A dedicated Project Settings **Git** tab is the home for day-to-day git on an existing checkout, separate from the one-time This-machine setup. It offers: a status line; **"View changes"** — the uncommitted working-tree diff (staged + unstaged tracked changes shown as a colored unified diff; **untracked files listed by name only — their content is not shown**, a documented MVP limitation); a one-action **"Commit & push"** (stage-all `git add -A` → commit → push, creating the branch's upstream if missing — no selective/hunk staging); and **Pull latest**. The diff scope is *uncommitted changes*, not "what's about to push" (branch-vs-origin). **Partial outcomes are real and surfaced verbatim:** a commit with **no git identity configured** shows git's "tell me who you are" message (identity is **not** auto-configured — the user fixes their git config), and a commit that succeeds but whose push is rejected (remote moved ahead) reports git's stderr so the user can pull and retry. Commit & push is disabled when the message is empty or there are no uncommitted changes, and shares the clone/pull busy guard (409 on contention). For a project with no checkout here the tab directs the user to Overview → This machine instead of git controls.

**Project → docs:** PRODUCT.md and ENGINEERING.md live on the **filesystem**, not in MongoDB. Routes read/write files directly. DB stores zero doc content.

**Messages embedded in thread document:** Entire conversation is one MongoDB document. No pagination. Full history loads every fetch. Acceptable for single-user; would need extraction at scale.

**Cascade delete:** Deleting a project deletes all its threads. No archive, no undo.

**IDs:** All entities use app-level UUIDs (`id` field), not MongoDB ObjectIds. `_id` is stripped from API responses.

**Timestamps:** Stored as ISO datetime strings (not BSON dates). Lexicographic sort works but date-range queries would need conversion.

---

## Sync System

Manually triggered (not automatic). Assembles documentation from template + project files and writes to the project directory.

**Template placeholders** in `claudeMdTemplate`:
- `{{product.md}}` → project's PRODUCT.md from filesystem
- `{{engineering.md}}` → project's ENGINEERING.md from filesystem
- `{{frontend.md}}` → global frontendMd from DB
- `{{backend.md}}` → global backendMd from DB
- `{{tools}}` → formatted tool list or "No tools configured."

**Writes to** (each standard only if non-empty, as siblings of CLAUDE.md):
- `<projectDir>/CLAUDE.md` — assembled from template
- `<projectDir>/FRONTEND.md` — global frontendMd
- `<projectDir>/STANDARDS.md` — global backendMd
- `<projectDir>/DEPLOYMENT.md` — global deploymentMd (deployment blueprint standard)
- `<projectDir>/TEST_SETUP_INSTRUCTIONS.md` — global testSetupInstructionsMd

---

## Integration Boundaries

### Claude CLI (only AI integration)
- Spawned via `spawn('claude', args, { cwd: projectDir })`
- Flags: `--output-format stream-json`, `--verbose`, `--resume <sessionId>`, mode-specific tool/permission flags, `--append-system-prompt`
- Stream events: `system` (session ID), `content_block_delta` (text), `assistant` (fallback full text), `error`, `result` (final session ID)
- **Coupling is high** — entirely dependent on CLI's streaming JSON format and error message strings

### MongoDB
- Database: `dialocus_v2`
- Collections: `projects`, `threads`, `global_config`
- Native driver, no ORM, queries inline in route handlers
- No explicit indexes created

### SSE Streaming
- Backend writes SSE format strings directly to `reply.raw` (bypasses Fastify response handling)
- Client manually parses SSE (can't use EventSource API because chat is POST, not GET)
- Handles partial lines and incomplete JSON in buffer

---

## What's Built

- Project and thread CRUD with cascade delete
- Real-time chat via Claude CLI with SSE streaming
- Two thread modes with enforced tool boundaries
- Session resume with automatic recovery
- Per-project doc editing (filesystem-backed)
- Global config: CLAUDE.md template, standards, tools
- Filesystem sync (manual trigger)
- Thread compression (summarize + fork)
- Dark theme Slack-like UI, sidebar navigation — responsive: at `md`+ the sidebar is a static column; below `md` it collapses to an off-canvas drawer toggled by a hamburger in a mobile top bar, so the chat loop (pick thread → read → reply) works at phone-portrait width. Project Settings (all seven tabs) is mobile-usable as of T-095: tab bars scroll horizontally, the dev-logs / run-progress / ticket-editor modals become full-screen sheets below `md` (the run modal's step sidebar becomes a horizontal chip strip above the log panel), touch targets are ≥40px. The primary mobile flow is the Tickets tab — checking run status, kicking off runs, and reading run logs from a phone. The bootstrap wizard and Global Settings stay desktop-shaped (follow-up tickets).
- Standardized deployment blueprint — `DEPLOYMENT.md` standard (synced like other standards) + canonical `templates/deploy/` artifacts (`deploy.yml`, `firebase.json`, `deploy-manifest.json`) defining the shared stack: Vite→Firebase Hosting, Fastify→Cloud Run, Firebase Functions worker, MongoDB Atlas. Deploys run in GitHub Actions (auth via `GCP_SA_KEY`), triggered on `push: main` or `workflow_dispatch`; dialocus never deploys directly. The `deploy-manifest.json` secrets/params contract is the seam T-053 (secrets store) and T-054 (deploy dashboard) build on.
- Per-project secrets store (Secrets tab) — source of truth for env/secrets, stored encrypted at rest in the shared DB so they're portable across machines (unlocked per host by `DIALOCUS_SECRETS_KEY` **or** a UI-settable `~/.dialocus/secrets-key` file, env winning), environment-aware (shared vs per-environment values), with per-env `.env` write, import-back-from-`.env`, GitHub Actions push, and name-level reconcile against GitHub (push/reconcile pinned to prod; see Secrets Store below)
- Per-project deploy dashboard (Deploy tab) — scaffold the canonical deploy files, trigger a deploy via `workflow_dispatch`, and track deploy state/history (see Deploy Dashboard below)

## run-tickets.sh Distribution Model

`scripts/run-tickets.sh` is the canonical ticket runner. **Dialocus owns it** — managed projects (peerwise, quickcam, etc.) do not commit it. Instead, before each run, the API reads the canonical copy from dialocus's own `scripts/run-tickets.sh` and writes it to `<projectDir>/scripts/run-tickets.sh`. Managed projects have `scripts/run-tickets.sh` in their `.gitignore`.

**Two distribution systems, two separate triggers:**
- **Sync button** (manual) — writes `CLAUDE.md`, `FRONTEND.md`, `STANDARDS.md`, `DEPLOYMENT.md`, `TEST_SETUP_INSTRUCTIONS.md` to each project directory
- **Run tickets** (on every `POST /tickets/run`) — writes `scripts/run-tickets.sh` to the project directory before spawning

---

## Secrets Store

Each project's secrets get one durable home so agents stop setting values into GitHub and forgetting them.

**Values live in the shared DB, encrypted at rest** (collection `project_secrets`, one doc per project) so they're portable across machines (T-072). Hard rules:
- **Encrypted, not plaintext, in Mongo.** Every secret **value** is AES-256-GCM ciphertext; key **names** and the environment/scope structure are plaintext. The encryption key is a passphrase that is the *same* secret on every machine (it decrypts the shared ciphertext). A DB compromise alone never exposes plaintext.
- **The key has two sources, env winning (T-074).** It comes from `DIALOCUS_SECRETS_KEY` if set, otherwise from a per-host `~/.dialocus/secrets-key` file (raw key, mode `0600`, outside the git tree). The file is **settable from the UI** (Global Settings → Secrets Encryption) — *generate* a strong key server-side for first-time setup, or *paste* machine #1's key to unlock machine #2. Contract: **set refuses when a key is already active** (env set, or the file exists) — `409`, no overwrite; **rotation is out of scope** (it would orphan all existing ciphertext — change the key by deleting the file yourself). The active key can be **revealed** through the UI to copy it to another machine. **Setting it runs the local→DB migration immediately**, so legacy local secrets land in the encrypted DB with no restart. Acknowledged tradeoff: the master key sits in cleartext on disk and is set/revealed through a no-auth endpoint — acceptable for this single-user app whose only exposure is the tailnet perimeter (no public origin, no other users), matching the existing `.env` posture.
- **Locked without the key.** A host with neither source can't read/write secrets: the Secrets tab shows a "locked" message (pointing to Global Settings → Secrets Encryption) and the rest of the app works normally. Set the key there (or via the env var) to unlock.
- **Local files are a migration source + backup, not the source of truth.** The legacy per-machine `~/.dialocus/projects/<projectId>.json` files are migrated into the encrypted DB once at startup and **retained as backup**; they're no longer read for live values.
- **Never committed.** Writing a project's `.env` also appends `.env` to its `.gitignore` if missing.
- **GitHub is write-only for values.** `gh secret set` pushes values up, but `gh secret list` returns secret **names + updated timestamps only — never values**. So GitHub can never be the source of truth; the encrypted DB is.

**Environments (local/prod + custom).** A project has a `local` and a `prod` environment by default and can add more (e.g. `staging`); `local` and `prod` are permanent. Most keys hold the **same value everywhere** (shared — e.g. `ANTHROPIC_API_KEY`); some **differ per environment** (per-env — e.g. `MONGO_URI`: localhost vs Atlas). The Secrets tab has an active-environment selector that governs which value per-env rows show, the **Write .env** target, and the **Import** target. A "varies per environment" toggle on each row moves a key between the two layers: turning it on seeds every environment from the shared value; turning it off collapses back to a single value (the active environment's), **discarding the other environments' values** for that key (the UI warns first).

**Write either environment without losing the other.** The store keeps every environment's values at once; a `.env` file only ever holds one environment's materialized set. So you can Write `.env` for `local`, switch to `prod` and Write `.env` again, and switch back — `local`'s stored values are untouched. Each Write materializes that environment's resolved set (shared overlaid with that env's per-env values).

**Import from .env** is the reverse direction — values flow back *into* the UI. It reads the project's `.env`, shows a preview diff (new / changed / unchanged), and merges on confirm. New keys are added as **per-environment under the active environment** (a `.env` is one environment's truth); a key that already exists keeps its current scope — an existing shared key updates the shared value (the preview flags this as "affects all environments"), an existing per-env key updates just the active environment. The preview never echoes values for tracked keys (it would leak a secret) — it shows key + scope only.

**Capture local `.env` files (T-076).** Import-from-`.env` is a per-project, single-file, UI action; **capture** is the bulk, all-projects, host-setup counterpart — a one-shot maintenance script (`pnpm --filter @dialocus/api capture-env`) run on the machine that *has* the checkouts and the secrets key. For every project with a checkout here it discovers **all untracked `.env*` files** (whatever a fresh clone wouldn't get — at any depth: repo root, `packages/api/.env`, `packages/app/.env.development`, …), flattens them into one map, and folds that into the project's **shared** layer so a second machine has the values to run. It's idempotent and additive — it only ever adds/overwrites the keys it reads from real files, never deletes a tracked store key it didn't see. **Dedup rule:** when the same key appears in more than one file with different values, the **non-localhost** value wins (loopback addresses point at nothing on another machine); identical values aren't a conflict, and an unbreakable tie (all-localhost or all-non-localhost) keeps the first file read. **Known consequence of that rule:** a frontend key like `VITE_API_BASE_URL` that is `localhost` in `.env.development` and a prod URL in `.env.production` is captured as the **prod** value — so on the new machine the frontend talks to the *deployed* API, not a local one. This is the agreed behavior; override it per-key in the Secrets tab afterward. The legacy `~/.dialocus/projects/<id>.json` secrets are a **separate, already-handled path** (the startup file→DB migration below); capture is strictly about the `.env` files, which nothing else picks up.

**Inject secrets at dev-server launch (T-077).** Capture (above) is the *values-in* step; injection is the *values-out* step that makes them usable with **no `.env` files on disk**. When a project's dev server is started from the UI, the launcher reads the project's secrets and resolves the **`local`** environment (the `shared` + `byEnvironment.local` set, where capture lands values), then spawns the process with those values layered on top of the API's own environment — **project secrets win on any key collision**, but everything else the child needs (`PATH`, `HOME`, …) still passes through. This is why a second machine can clone, install, and run a project with zero per-machine env setup: the dev server inherits the project's secrets straight from the shared DB at launch. `VITE_*` keys injected this way reach the frontend, because Vite exposes `VITE_`-prefixed vars from the dev process's environment. **Locked-host fallback:** starting a server is never gated on the secrets feature being unlocked — a host with no key (or a project with no secrets yet) just launches with the plain inherited environment. **Deliberate exclusion:** the ticket runner (coding/QA agents) is *not* given the project's runtime secrets — an agent with, e.g., the prod database URI in its env is a bigger risk surface than a dev server, so that spawn keeps only the API's own environment.

**Set up this machine (T-078).** Cloning made the code present (T-071) and injection made the values present (T-077); the missing piece for a runnable host was **installing dependencies**, which T-078 adds plus the one-button orchestration. The setup flow is **clone-if-absent → install**: an absent checkout is cloned from `githubRepo`, an already-present one skips the clone (the result reports `cloned: false` = "already present") and just (re)installs. Install isn't a single `npm install` — it's **root install + out-of-workspace subpackages**: the repo-root install with the lockfile-detected package manager covers every workspace package (pnpm/npm workspaces), but a nested `package.json` the workspace globs don't match (verified: lexome's `todo/manager/{server,client}`) would stay empty, so each such dir gets its own install with its own detected manager. **Partial-failure semantics:** a failed install of one subpackage doesn't fail the whole thing opaquely — the result lists every install location with its own ok/error (the package manager's stderr), so the UI shows "root ok, one subpackage failed." Three surfaces: a **per-project** "Set up on this machine" / re-runnable "Install dependencies" in the This-machine panel; a **global** "Set up this machine" in Global Settings that confirms then fans out across every project with a recorded remote, one project at a time, with per-project progress — a single repo failing to install never aborts the rest; and **Pull latest** promoted to the project dashboard header. This composes with T-076 (capture, values-in) + T-077 (inject, values-out) into the end-to-end "clone the DB, press a button, it runs" path. **Caveat:** lexome has no root `dev` script — it clones and installs fine but won't start from the existing dev-server button (out of scope; documented). Setup/install share the clone/pull busy guard, so two checkout-mutating ops can't race the same dir.

**Host bootstrap — the first step before in-app setup (T-088).** Everything above (T-071/T-076/T-077/T-078/T-086) presumes the host already has the two things needed to *reach and unlock* the shared store: a working `MONGODB_URI` and the encryption key. On a **fresh clone** neither exists — `packages/api/.env` is gitignored (absent) and `~/.dialocus/secrets-key` doesn't exist — and they can't come *from* the store, because connecting to and decrypting the store requires them (chicken-and-egg). `npm run bootstrap` is the interactive terminal command that closes that gap, run **after `pnpm install`, before `pnpm dev`**. It is *host* setup, deliberately separate from the `bootstrap/` project-provisioning module — it runs in the terminal precisely because the app and DB aren't usable yet. **Sequence:** (1) prompt the host's projects root (absolute; sets `DIALOCUS_PROJECTS_ROOT`, since the DB's `global_config` holds the *original* host's path — e.g. a macOS path on an Android box); (2) establish `MONGODB_URI` in precedence **reuse → Atlas → paste** — reuse an existing URI *only if a live test-connection succeeds*, else drive the `atlas` project/cluster pickers, else paste; **every** candidate is ping-tested before it's accepted, and the paste branch re-prompts until one connects; (3) write the encryption key to `~/.dialocus/secrets-key`; (4) write the host-specific keys to `.env`; (5) verify the key actually decrypts the `dialocus` self-project's store, re-prompting on a wrong key (a missing self-project row is a clear warning, not a hard stop — self-secrets just won't resolve); (6) **pull the rest down** — the inverse of T-076 capture: read the self-project store's `local` set and materialize every key *except* the host-owned ones (`MONGODB_URI`/`MONGODB_DB`/`DIALOCUS_PROJECTS_ROOT`, which this host's prompts own) into `.env`; (7) a **read-only** prereq checklist (✓/✗, never installs/fixes): Mongo reachable, key decrypts, self-project present (the gating trio), plus **Redis** (the per-turn streaming bus — no Redis, no streamed responses) and the **`claude` CLI** (the agent loop spawns it) reported non-fatal with a "needed before `pnpm dev`" note. The pull-down is **belt-and-suspenders**: the running app reads most of its own secrets *live* via `self-secrets.ts` (store wins, `process.env` fallback), so materializing them into `.env` only helps code paths that read `process.env` directly, and store-wins precedence means no conflict. The **per-host Atlas DB user** is the subtle bit: `ensureHostAtlasDbUser` derives a host-unique username from `os.hostname()` and **creates-or-resets** its password (the existing `ensureAtlasDbUser` never resets, so it can't recover an existing user's password for the host to compose a URI) — resetting is safe *only* because the username is per-host, so it can never disturb another machine's user.

Because GitHub never returns values, **reconcile is a name-level diff**, not a value comparison. **Push and reconcile both operate on the prod environment's resolved set** (required-but-missing is likewise a prod/deploy concept). Reconcile produces three drift buckets:
- **In GitHub but not tracked** — secrets present in GitHub Actions with no local record. The forgotten ones; surfaced most prominently in the UI.
- **Tracked but not pushed** — secrets in prod's resolved set whose names don't yet exist in GitHub.
- **Required but missing** — secrets the deploy manifest marks `required` that aren't in prod's resolved set yet (so a fresh project sees exactly what it still needs).

The required/optional names come from the project's `deploy-manifest.json` (falling back to dialocus's canonical template), keeping the secrets surface aligned with the deploy blueprint.

## Deploy Dashboard

**Dialocus does not deploy — GitHub Actions does.** The Deploy tab is a trigger + observability layer; the actual build/push happens in the project's GitHub Actions workflow. This is the same rule the deploy blueprint already encodes: deploys run in CI, never directly from a developer's machine or from dialocus.

The division of labor is **trigger vs. observe**:
- **Trigger** — dialocus dispatches the workflow (`gh workflow run <workflow> --ref <ref>`) and records what was deployed (the resolved SHA of the ref). That's the extent of dialocus's authority over a deploy.
- **Observe** — once GitHub owns the run, dialocus only reads its state back. There is no control (no cancel/retry from dialocus); GitHub manages concurrency, so triggering while a deploy is in flight is allowed (the UI just notes it).

**Deploy state machine** (one record per trigger): `queued` → `in_progress` → `success` | `failed` | `cancelled`. The first two are non-terminal (GitHub's in-flight `status`); the last three are terminal (mapped from GitHub's `conclusion`). State is refreshed **lazily on read** — there is no background worker, so a record's status trails GitHub by one read of the Deploy tab.

Before a project can scaffold or deploy, the five manifest params (`gcpProject`, `region`, `apiServiceName`, `firebaseProject`, `hostingSite`) must be set; the UI blocks both actions and names what's missing. Scaffolding writes the canonical `deploy.yml`, `firebase.json`, and `deploy-manifest.json` into the project with those params substituted into the template placeholders.

**Linked Accounts (T-099).** Below the deploy config, the Deploy tab edits the project's four CLI identities (`gcloudAccount`/`firebaseAccount`/`githubAccount`/`atlasProfile` — T-097): which host login each CLI runs as for this project's provisioning, deploys, and git operations. Business rules: **absent = the host's active login** (the explicit "Host default (active login)" option saves the field as cleared, so legacy pre-wizard projects are valid without ever touching the section); every login on this host is offered (from the same auth probe that gates the wizard); and a **stored identity that isn't logged in on this host is still listed and selectable, flagged "not logged in on this host"** — the project may have been provisioned from another machine, so it must force an informed decision, never be silently dropped. The bootstrap wizard (T-098) seeds these for new projects; this section is how legacy projects get them and how any project changes them later. Consumers: teardown/resume replay all four; and the GitHub identity governs every post-bootstrap GitHub operation (T-100) — deploy dispatch and status refresh, pushing secrets to Actions, reconcile, and git clone/pull/commit-push all run as the linked login. Business rule: **no silent fallback** — a linked login that isn't authed on this host fails the operation with a message naming the login (fix is `gh auth login` as that account, or re-linking in this section); an absent link keeps today's active-login behavior, so legacy projects are unaffected until they opt in.

## Ticket Run State Machine

Ticket runs have two levels of state:

**Per-ticket state** (from `<ticketId>-status.json`): `coding` → `testing` → `done` | `failed`. These are the phases shown as badges in the ticket table and as steps in the progress modal.

**Run history is machine-local, not shared (T-111).** Everything under `logs/` — transcripts, `<ticketId>-status.json`, the `.running` lockfile — is gitignored and read from disk, never from a commit. Transcripts are raw agent output and had been committing real credentials, so they had to leave git. The product consequence: a **fresh clone, or the same project on a second machine, shows no run history** for tickets it did not itself run — the phase badge and log viewer come up empty, because the status JSON simply isn't there. A ticket's `✅`/`❌` line in `queue.txt` *is* committed, so the list still shows what ran and whether it passed; only the badge and the readable transcript behind it are local. This is why a missing status file renders as "no run" rather than an error, and why `hasRun` falls back to `ticket.completed`. A run log is an artifact of the machine that did the work, not a durable record of the project.

**Global run state** (lockfile `logs/.running`): present while `run-tickets.sh` is executing. The API reads this on every `GET /tickets/queue` response and returns `isRunning: boolean`. The UI uses this to:
- Disable "Run Next" and "Run All" buttons and show "Running..." label while a run is active
- Show a "⚠ Run in progress / Force Unlock" row below the buttons

The lockfile is created by the **API** before spawning the script (not by the script itself). This eliminates the race condition where the script hadn't yet created the lock when the first UI refetch arrived. The script keeps a defensive `if [ -f "$LOCK_FILE" ]` check (guards against direct invocation) and removes the lock via `trap 'rm -f "$LOCK_FILE"' EXIT` — covers normal exit, signals, and uncaught errors. The lockfile does **not** survive `kill -9` or machine reboot — for those cases, the Force Unlock button calls `DELETE /api/projects/:id/tickets/run-lock` to delete the stale file.

---

## Ticket Queue vs Backlog (T-104)

A project has **two** ticket lists, both plain text, one ticket filename per line, `#` comments allowed. The `.md` files themselves all live in `docs/tickets/` regardless of which list names them.

- **`docs/tickets/queue.txt`** — the work the runner will do. Run Next takes the first plain line; Run All walks them in order.
- **`docs/tickets/backlog.txt`** — tickets deliberately parked: risky work, someday-maybes, anything awaiting a decision. Written down, specced, and **never executed**.

The safety property is structural, not a flag: `next_ticket()` in `run-tickets.sh` reads `queue.txt` and nothing else, so a backlog ticket is *unreachable* by Run Next / Run All. Nothing teaches the runner about `backlog.txt`. A ticket becomes runnable only by being **promoted**.

**Promote** moves a line from `backlog.txt` to the **end** of `queue.txt` (so it runs after everything already pending). **Demote** ("Backlog" on a queue row) moves it the other way. Both are the same `POST /api/projects/:id/tickets/move` with `to: 'queue' | 'backlog'`.

### A ticket number means "scheduled to run" (T-110)

`T-NNN` is **not** a ticket's identity. It is a queue-membership fact: *this ticket is scheduled, at this position in the sequence.* Only queued tickets have one.

Consequently **move is not a pure line rewrite** — it renames the ticket's `.md` file, and rewrites the file's `# ` heading to match:

| | filename | H1 |
|---|---|---|
| demote | `T-104-backlog-ticket-queue.md` → `backlog-ticket-queue.md` | `# T-104: Backlog ticket queue` → `# Backlog ticket queue` |
| promote | `backlog-ticket-queue.md` → `T-NNN-backlog-ticket-queue.md` | `# Backlog ticket queue` → `# T-NNN: Backlog ticket queue` |

The heading is rewritten because the runner **embeds the ticket file in the coding agent's prompt**: a heading that disagrees with its own filename actively misleads the agent. The new title is read from the *existing H1*, not re-derived from the filename slug — the slug has thrown away the human title's capitalization and punctuation, so a round trip through the backlog would otherwise degrade it. A ticket file with no `# ` heading is left alone rather than given an invented one.

**Numbers are never reused.** The next number is one past the highest `T-NNN` found anywhere: every line of `queue.txt` **including `✅`/`❌` history**, every line of `backlog.txt`, and every `docs/tickets/*.md` filename. Never the lowest free one — gaps stay gaps. Reuse would collide with the previous holder's `logs/T-104.log` and `logs/T-104-status.json`, which are keyed by ticket number; scanning all three sources means a number stays spent even after its ticket is deleted, as long as a history line or the file survives.

The rule this solves: a demoted ticket used to carry its number into the backlog and keep it forever, reserving a number for work that might never run, and — if promoted a month later — running *out of order* under a stale number.

Three consequences worth knowing:

- **Backlog rows have no ID.** The table renders `—`. (The ID column shows the number, never the `ticketIdFromFilename` fallback, which for an unnumbered ticket is the filename slug — a usable log key, but not a ticket number.)
- **Already-numbered backlog tickets from before this change are not migrated.** Promoting one *replaces* its stale number with a fresh one — the rename is strip-then-add, the same code path as an unnumbered ticket. Its row shows the old number until then.
- **The tech-lead agent no longer numbers backlog tickets.** A ticket written straight to `backlog.txt` is born as `<slug>.md` with a plain `# Title`; only a ticket it lists in `queue.txt` gets `T-NNN-<slug>.md`. Promotion is what assigns the number, so picking one for a parked ticket could only ever be wrong later. (`draftTicketFromProposal` always appends to `queue.txt`, so it still numbers.)

`✅`/`❌` lines remain immutable and unmovable — nothing here touches them, and a completed ticket keeps its number forever.

Two guards: the move refuses with **409** if the computed new filename already exists on disk (rather than clobbering an unrelated ticket), and the ticket file is **written under its new name before the old one is unlinked**, so a crash between the two leaves both files — the stale one unreferenced by any list — rather than neither. A move whose `.md` file is missing entirely renames nothing and still moves the line, since a list line without a file already renders as a row.

**Only plain, unmarked lines move.** A line prefixed `✅` (done) or `❌` (failed) is run history written by the runner; it stays in `queue.txt` forever and a move of it is refused (404). This is why a queue row has three states, and why `pending` is *not* `!completed`:

| line | `completed` | `pending` | runner runs it? | movable? |
|---|---|---|---|---|
| `T-042-foo.md` | false | **true** | yes | yes |
| `✅ T-042-foo.md` | true | false | no | no |
| `❌ T-042-foo.md` | **false** | **false** | no | no |

A ❌ line is neither completed nor pending. Treating it as pending (the natural `!completed` reading) would both light up Run Next on a queue the runner considers exhausted and offer a Backlog button the server rejects.

Moves **and deletes** are refused with **409** while a run holds `logs/.running`: the runner rewrites `queue.txt` itself in `mark_complete`/`mark_failed`, and a concurrent move would race it and could clobber a `✅` — a concurrent delete could do the same, and could additionally unlink the very ticket file the runner is executing (T-108). The UI mirrors this by disabling the row actions, and the editor modal's Delete button, while `isRunning`.

Renaming or deleting a ticket updates whichever list holds it (both are rewritten), so a backlog ticket renamed in the editor modal stays in the Backlog under its new name. The tech-lead agent knows the convention: a ticket it judges risky or not-ready is written to `backlog.txt` instead of `queue.txt`.

**Where a ticket can be deleted from is deliberately asymmetric (T-108).** A *pending queue row* and a *backlog row* each carry a row-level Delete, so parked and not-yet-run tickets are removable in place. A *completed* `✅`/`❌` row carries none: deleting one erases its run-history line along with the file (`removeTicket`'s deliberate semantics — the file is gone, so its history is meaningless), and that destruction should not be one accidental tap away on a history row. Completed tickets are still deletable, but only by opening the ticket in the editor modal and using the Delete button there. Both paths confirm with a `window.confirm` naming the filename.

### Tickets tab layout (T-106)

The two lists are **not** stacked. A segmented toggle — `Queue (N) | Backlog (M)` — sits directly below the Run controls and shows exactly one list at a time. The Run controls stay above the toggle, visible in both views, and their enablement is still derived from queue `pending` alone (a full backlog never lights them up).

**N counts pending queue rows, not queue rows.** It is the number that means "work scheduled": total row count would mostly count ✅ history. M is every backlog row (a backlog line is always plain). Together the two counts are the feedback for a move — demoting a ticket ticks Queue down and Backlog up even though the row leaves the list you are looking at.

Inside the Queue view, `✅` rows collapse behind a `▸ N completed` expander (a queue accumulates a hundred-plus immutable history rows and would otherwise bury the pending work below a long scroll). **Only `✅` collapses.** `❌` failed rows stay visible alongside pending and running ones — they are the "something needs attention" signal, and hiding them in a fold labeled *completed* would be a lie. Expanding renders the completed rows in their original order, above the rest, with their run-log buttons intact. A queue holding only completed rows shows the expander plus a "No pending tickets" line rather than a lone expander.

When the runner marks a running ticket `✅`, the next poll simply folds it into the collapsed group and the expander count ticks up. Which segment is selected, and whether the fold is open, are ephemeral view state — a reload lands back on Queue, collapsed.

---

## Project Bootstrap State Machine

A bootstrap run (`bootstrap_runs`, one per project being created) is the backbone for turning a project name into a deploy-ready project. The **New project wizard** (T-060) is its UI — a four-step modal (Login → Review → Secrets → Build) opened from the sidebar. The wizard draft auto-persists (so a premature close doesn't lose progress), and because the run itself is persisted server-side, reopening the wizard for a project mid-run jumps straight to the live progress view. The required CLI login gate (`gcloud`/`firebase`/`gh`) blocks **Next** until authed; `atlas` not-authed is allowed with a warning. When a CLI holds more than one host login (or atlas more than one profile), its row shows an **account dropdown** choosing which identity the project provisions as (T-098, on the T-097 backend): gcloud defaults to the active account, firebase follows the gcloud pick while untouched (same Google identity is the common case — a hand-picked firebase account never follows), gh defaults to the active login, atlas to the default profile; with one login per CLI the wizard looks exactly as before. The picks ride the run's params, so resume/teardown replay under the same identities, and the Review step lists them read-only ("Created as") for confirmation. `gh` must additionally hold the `repo` + `workflow` token scopes (the run pushes a GitHub Actions workflow file) — evaluated against the **selected** gh login, not the active one; a selected login missing a scope keeps **Next** blocked and shows the exact fix (`gh auth refresh -h github.com -s workflow`, prefixed with `gh auth switch --user <login> && ` when the selected login isn't the active one, because refresh only acts on the active login), then Re-check. Once started, the Build step polls the run (fast while a step is `running`, idle otherwise) and exposes **Abort** (running only), **Resume** (paused/aborted/failed), per-step **Tear down** (only steps that recorded a `createdResource`, behind a destructive confirm), and **Open project** on completion. Secret values are never persisted in the draft and never echoed back.

**Run status:** `running` → `completed` on success; `failed` if a step fails (the run halts there); `aborted` if the user stops it. (`paused` is reserved.) A run never auto-rolls-back — a failure leaves everything created so far in place for the user to resume or tear down.

**The twelve steps, in order** (each idempotent — safe to re-run on resume):
1. `createProjectRecord` · 2. `createDirectory` · 3. `gitInit` · 4. `copySkeleton` · 5. `syncDocs` · 6. `scaffoldDeploy` (local, filesystem/git only) · 7. `provisionGcp` · 8. `provisionFirebase` · 9. `provisionMongo` · 10. `collectManualSecrets` · 11. `createGithubRepo` · 12. `pushSecrets` (cloud, require the relevant CLI authed).

**Step status:** `pending` → `running` → `succeeded` | `failed` | `skipped`. Only `provisionMongo` uses `skipped` — when no Atlas cluster is configured (or its CLI is unusable), it skips with a message telling the user to paste `MONGO_URI` into the Secrets tab, and the run still completes.

**Idempotency contract (load-bearing for resume):** resume re-enters at the first step that is not `succeeded`/`skipped` and never redoes finished work. Local steps guard on filesystem/git state (a directory or repo that already exists is success); cloud steps lean on the provisioning primitives' check-then-create ("already exists" = success).

**Abort semantics:** abort flips the run to `aborted` and stops before the next step, killing any in-flight CLI child. It tears **nothing** down — the interrupted step is left re-runnable (`pending`) so a later resume picks up cleanly.

**Teardown semantics:** the only destructive path, and never automatic. The user selects which created resources to destroy (a directory, a GCP project, a Firebase hosting site, an Atlas db user, a GitHub repo); each is destroyed via its CLI and its owning step flips back to `pending` so resume can recreate it.

**Derived params:** the wizard collects a project name (+ CLI logins); the rest are derived (`slug`-based, with a uniqueness suffix on the globally-unique GCP/Firebase/hosting ids) and shown as editable defaults. The projects root is a one-time global-config setting; the Atlas project + cluster are chosen in the wizard from dropdowns populated live from the `atlas` CLI (the global-config Atlas fields are an optional default that pre-selects them, not a prerequisite). Leaving Atlas unselected skips the database step (paste `MONGO_URI` later). The Review step's billing-account and Atlas lists belong to the **chosen identities** — changing the gcloud pick (or atlas profile) refetches them, and a previously selected billing account or Atlas project that doesn't exist under the new identity is cleared so the user re-picks (never silently provisioning against a foreign id).

**Secrets:** minted/collected secret values are written to the per-project secrets store (`MONGO_URI`/`GCP_SA_KEY` → prod, app API keys → shared), never into the run record or logs.

---

## Next Steps Proposal Engine

An opt-in, per-project engine (`nextStepsEnabled` on the project) that turns a project into a stream of next-step suggestions feeding the existing dialogue→ticket workflow.

**Storage:** one markdown file per proposal in `docs/proposals/` (sibling to `docs/tickets/`). The folder *is* the list — there is no queue file. The canonical id is the frontmatter `id`; the API addresses proposals by id, never by filename.

**Proposal lifecycle (state machine):**
- `proposed` — generated, not yet acted on. Actions: **promote** or **dismiss**.
- `promoted` — a tech-lead discussion thread exists (`threadId` set on both the proposal and the thread). Actions: **draft ticket** (from inside the thread) or **dismiss**.
- `drafted` — terminal, and represented by *absence*: drafting writes a real ticket to the queue and **deletes** the proposal. The discussion thread survives, with its `proposalId` cleared.
- `dismissed` — terminal by deletion. Dismiss removes the proposal file (and clears `proposalId` on its thread if it was promoted), leaving the thread intact.

**Cap-of-3 accounting:** the pool is capped at 3 proposals of *any* status — **promoted proposals still count against the cap**. Generation is a refill: it computes `deficit = 3 - count` and generates exactly that many, so it only ever tops the pool back up to 3 and never exceeds it. This is why **dismiss is load-bearing**: without it, three unwanted proposals would deadlock refill forever. Drafting and dismissing both free a slot.

**Auto-refill on consumption:** the two terminal-by-removal transitions — `drafted(removed)` and `dismissed` — each trigger an **automatic refill** back toward 3, so the pool is self-healing without the user ever clicking "Generate proposals." The auto-refill is **client-orchestrated**, not a backend hook: the consumption mutation's `onSuccess` calls a shared `useGenerateNextSteps` hook, which re-runs the same idempotent refill endpoint. Orchestrating from the client is a *constraint*, not a convenience — the notification (below) is foreground-only, so only live page JS can both initiate generation and raise the alert when it finishes; the server has no foreground-notification channel. A *timed* scheduler is still out of scope.

**Notify on generation:** any generation path (auto-refill after draft/dismiss, or the manual button) that actually produces ≥1 new step fires **one notification per generation** (not per proposal). It is foreground-only — gated on `document.hidden` and `Notification.permission === 'granted'` (so a focused user sees the list update instead), reusing the exact turn-complete mechanism. It is tagged `proposals-<projectId>` so repeated generations for a project replace rather than stack. Body: when exactly one new step landed (unambiguous id diff against the pre-refill pool) it names it — `New next step for "<project>": <title>`; otherwise the count form — `<n> new next steps for "<project>"`. A `generated === 0` refill (pool already full) notifies nothing. Permission is still only requested on the first chat send (T-082) — Next Steps adds no second prompt, so generation won't notify until the user has sent at least one message.

**Enable/disable is preserve-and-hide:** disabling sets `nextStepsEnabled: false` and collapses the UI to just the toggle — it does **not** delete the `docs/proposals/` files. Re-enabling shows the previously generated proposals again. The list endpoint does not require the feature enabled (so preserved proposals remain readable); only refill is gated on it.

**Promotion seeds, doesn't run:** promote creates a `tech-lead` thread titled from the proposal with a single seed **user** message (title + rationale + scope + the instruction to refine it into a ticket). The agent is *not* spawned on promote — the user drives the conversation.

**Draft verify-then-remove:** drafting formats the thread's messages as discussion, runs the drafting agent, and only deletes the proposal **after** verifying the ticket file now exists on disk. If the agent failed to write it, the proposal is preserved and an error is returned. The Draft action lives only in the discussion thread (a slim banner) — the Next Steps subtab links into the thread but does not duplicate it.

---

## Composer Enter Key (T-103)

What Enter does in the chat composer depends on viewport width, because what submits the message depends on viewport width:

- **Below `md` (< 768px):** Enter inserts a newline. The Send button — which only exists below `md` — is the sole way to submit. Shift+Enter also inserts a newline.
- **At `md` and above (>= 768px):** Enter sends, Shift+Enter inserts a newline.

**The governing invariant:** Enter-to-send is disabled at exactly the widths where a visible Send button is the submit affordance. That is why the breakpoint is 768px and not a "phone-sized" guess — it must be the same boundary the composer's layout switches on, or some width would have either two submit affordances or none. Behavior follows the *viewport*, not the device: a resized desktop window narrower than 768px behaves like a phone, and a rotated tablet re-evaluates live rather than keeping whatever was true when the thread opened.

Independently of width, Enter never submits while an IME composition is in progress — on a CJK or autocomplete keyboard, Enter confirms the candidate word, and sending there would truncate what the user was typing mid-word.

---

## Voice Input (Composer Dictation)

A mic button in the composer dictates a message instead of typing it. The behavior contract:

- **Manual start/stop:** tap to start recording, tap again to stop and transcribe. No silence/VAD auto-stop (a possible later enhancement).
- **Append, never replace:** the transcript is appended to whatever is already in the textarea (space-joined if non-empty); the textarea keeps focus for editing.
- **Never auto-sends:** dictation only populates the textarea — the user still presses Enter/Send. Because of this it's allowed even while a Claude response is streaming (unlike the attach button).
- **Audio is never persisted:** the clip streams browser → `/api/transcribe` → OpenAI and is never written to disk or Mongo. No threadId is involved — transcription is stateless.
- **Self-locks without the key:** when `OPENAI_API_KEY` is unset the route returns a 400 "Transcription not configured" and the button surfaces it as an inline error; the rest of the app is unaffected.
- **Secure-context limitation:** `getUserMedia` only works in a secure context. Both supported origins qualify — `localhost` on the host and the Tailscale HTTPS origin (`https://<host>.ts.net`, T-094) — so mic input works from the phone. On any other, non-secure origin the browser leaves `navigator.mediaDevices` undefined — the hook detects this and shows "Microphone needs HTTPS or localhost" rather than crashing.

---

## Turn-Complete Notifications

When a turn finishes while the tab/PWA is backgrounded, an OS notification fires so the user can send a message and walk away (the phone-on-the-desk workflow). The behavior contract:

- **Backgrounded-only:** the notification fires only when `document.hidden` is true. With the tab focused the on-screen status dot already shows completion, so a notification would be redundant noise.
- **Permission requested once, on a user gesture:** `Notification.requestPermission()` is called from the send handler (a genuine gesture — mount-time requests are unreliable/blocked) and **only** when permission is still `default`. A `granted` or `denied` user is never re-prompted (the browser remembers a denial; nagging is a bug).
- **`tag = threadId` dedupe:** the notification is tagged with the threadId, so a second completed turn in the same thread replaces the earlier notification rather than stacking.
- **Click focuses the app:** clicking the notification calls `window.focus()` and closes it.
- **Feature-detected:** if the browser lacks the Notification API (older/embedded webviews) every path is a safe no-op.
- **Explicit non-goal — no closed-app delivery:** this is a foreground `new Notification()` from the running page, **not** the Push API. It does not require VAPID keys, a service-worker push handler, or any backend change, and does **not** notify when the app is fully closed (the dev server is required to do anything anyway).

---

## What's Not Built

- Context library (attachments, search, per-message context)
- Screenshot watcher
- Agent spawning (agents launching agents)
- Provider switching (everything goes through Claude CLI)
- Message editing/deletion, thread renaming
- File/image attachments in composer
- Cross-thread search
- Thread archiving
