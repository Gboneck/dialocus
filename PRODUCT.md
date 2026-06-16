# Dialocus — Product Overview

Conversational IDE for Claude Code. Projects = filesystem directories; threads = Claude CLI sessions with permission boundaries. Spawns `claude` CLI processes — no direct AI API calls.

Single-user (Neal), local-only, no auth. Reachable via Tailscale.

## Thread Modes (immutable after creation)
- **Engineer** — `bypassPermissions`, full read/write/execute (Read, Edit, Write, Bash, Glob, Grep)
- **Product Design** — default permissions, read-only tools (Read, Glob, Grep, Bash)

## Session Lifecycle
- First message spawns CLI with mode flags + project cwd, extracts session_id
- Subsequent messages use `--resume <sessionId>`
- Resume failure triggers one recovery attempt (replays history as plain text)

## Data Model
- **Project** → many Threads → embedded Messages (append-only)
- **GlobalConfig** (singleton) → CLAUDE.md template + standards
- Docs (PRODUCT.md, ENGINEERING.md) live on filesystem, not in DB
- All entities use app-level UUIDs, not MongoDB ObjectIds

## Sync System
Manually triggered. Writes `claudeMdTemplate` directly to `<projectDir>/CLAUDE.md`, plus global standards (FRONTEND.md, STANDARDS.md, DEPLOYMENT.md, TEST_SETUP_INSTRUCTIONS.md) as siblings.

## What's Built
Project/thread CRUD, real-time chat via CLI + SSE, two thread modes, session resume + recovery, per-project doc editing, global config, filesystem sync, thread compression, file attachments (images + PDFs), dark Slack-like UI (the core chat loop — pick a thread, read, reply — is usable on a phone: below `md` the sidebar becomes a hamburger-toggled drawer; the heavy config screens remain desktop-shaped). A standardized deployment blueprint (`DEPLOYMENT.md` standard + canonical `templates/deploy/` artifacts + machine-readable `deploy-manifest.json`) defines the shared deploy stack (Vite/Firebase Hosting, Fastify/Cloud Run, Firebase Functions worker, MongoDB Atlas) so new projects adopt it with no re-wiring; deploys run in GitHub Actions, never directly from dialocus. Ticket runs are protected against concurrent execution via a lockfile; a Force Unlock button in the UI handles stale locks. `scripts/run-tickets.sh` is owned by dialocus and distributed into managed projects at runtime — managed projects do not commit it. Each project has a Secrets tab: a single source of truth for its env/secrets kept in a local out-of-repo file (never committed, never in Mongo) that supports multiple environments (`local`/`prod` by default plus custom ones like `staging`) — keys are either shared across environments or vary per environment — and can write any environment's `.env`, import values back from a project's `.env` (preview + merge), push values to GitHub Actions secrets (prod), and reconcile against GitHub to surface drift (forgotten secrets, un-pushed secrets, required-but-missing secrets). Each project also has a Deploy tab: edit the deploy config (the manifest params plus the workflow file, ref, and production URL), scaffold the canonical deploy files into the project, and trigger a deploy that dispatches the project's GitHub Actions workflow. Deploy status and history (with links to each GitHub Actions run, the deployed SHA, and the production URL) are tracked in the dashboard, refreshed from GitHub as runs progress. A **bootstrap run** turns a project name into a fully-wired, deploy-ready project: a single resumable, persisted state machine that scaffolds the directory + canonical stack skeleton, syncs docs, scaffolds deploy files, provisions real cloud infra (GCP project + CI key, Firebase + hosting site, MongoDB Atlas user), stores secrets, creates the GitHub repo with an initial commit, and pushes secrets to Actions — in order, each step idempotent. A run can be **aborted** (halts at the next step boundary, kills any in-flight CLI, tears nothing down), **resumed** (re-enters at the first unfinished step, never redoing completed work), and **torn down** per-resource (explicit, user-driven; the only destructive path — no automatic rollback). The **New project wizard** (a modal opened from the sidebar) is now the new-project path: enter a name, confirm the required CLI logins (`gcloud`/`firebase`/`gh`; `atlas` optional), review the editable derived settings + pick a billing account, pick the Atlas project + cluster from dropdowns (populated live from the `atlas` CLI), supply the un-mintable secrets, then watch the run with live per-step status and abort/resume/teardown controls. It supersedes the old name+directory form (the bare `POST /api/projects` still exists for programmatic use). Global Settings still holds `projectsRoot` (where new directories go) and the shared Atlas `atlasProjectId`/`atlasClusterName` — the Atlas fields are now just an optional default that pre-selects the wizard's dropdowns (no longer a prerequisite for auto-minting `MONGO_URI`); leaving Atlas unselected in the wizard skips the database step and `MONGO_URI` is pasted manually. Each project also has an opt-in **Next Steps** engine (a Settings subtab): when enabled, an agent studies the project and proposes up to 3 concrete improvements, stored as markdown files in `docs/proposals/`. The user **promotes** a proposal to open a tech-lead discussion thread, discusses it, then **drafts a ticket** from the thread (which writes a real ticket into the queue and removes the proposal). Generation only ever tops the pool back up to 3 (promoted proposals still count); dismissing a proposal frees a slot. Generation is exposed as one idempotent refill endpoint, so a future scheduler can call it unchanged — scheduling itself is not yet built.

## What's Not Built
Context library, screenshot watcher, agent spawning, provider switching, message editing, cross-thread search, archiving

> For full detail, read **PRODUCT_ZOOMED.md**
