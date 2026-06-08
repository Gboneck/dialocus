# Dialocus — Engineering Overview

Web UI for Claude Code conversations across projects. Each project points to a codebase directory; threads spawn `claude` CLI as a child process with filesystem access.

## Core Loop
User message → API stores it → spawns `claude` CLI in project dir → streams response via SSE → stores final response

## Architecture
- **API:** Fastify, MongoDB native driver (no ORM), routes in `packages/api/src/routes/`
- **Frontend:** React + TanStack Query + Router, Zustand for global state, Vite dev server
- **Streaming:** SSE written directly to `reply.raw`; frontend manually parses (POST, not GET)
- **Process mgmt:** Active CLI processes tracked in `Set<ChildProcess>`, killed on disconnect/shutdown

## Key Subsystems
- **Chat** — spawns CLI, parses stream events, handles resume + recovery
- **Sync** — writes CLAUDE.md template + standards files (FRONTEND.md, STANDARDS.md, DEPLOYMENT.md, TEST_SETUP_INSTRUCTIONS.md) to project directories
- **Deploy Blueprint** — canonical deploy stack distributed to managed projects. `DEPLOYMENT.md` (repo root) is the standard, synced like the other standards. `templates/deploy/` holds the artifacts T-054 scaffolds into a project: `deploy.yml` (GitHub Actions, 3 jobs + `workflow_dispatch`), `firebase.json`, and `deploy-manifest.json` — the secrets/params contract validated by `DeployManifestSchema` in `@dialocus/shared` and consumed by T-053 (secrets store) and T-054 (deploy dashboard)
- **Stack Skeleton** — canonical *app-code* counterpart to the deploy blueprint. `templates/skeleton/` is a runnable pnpm workspace matching the blueprint layout (`packages/{app,api,worker,shared}`, app on 5173 / api on 5174, a `GET /api/health` flow validated end-to-end by `shared`'s `HealthSchema`). The bootstrap wizard (T-059) copies it into a new project so the project boots *before* any coding agent touches it. It reuses the same `__TOKEN__` substitution mechanism as `templates/deploy/` and adds one token, `__PROJECT_NAME__` (the npm-safe project slug used for package scopes, the page title, and `CLAUDE.project.md`). Deliberately holds **no** `firebase.json` — that stays canonical in `templates/deploy/`; skeleton is app code, `templates/deploy/` is deploy config. See `templates/skeleton/CLAUDE.md`.
- **Deploy** — per-project deploy dashboard (`routes/deploy.ts`). Three capabilities, all gated on the five manifest params being set on the project: **scaffold** (`POST /deploy/scaffold` copies `templates/deploy/{deploy.yml,firebase.json,deploy-manifest.json}` into the project — `deploy.yml`→`.github/workflows/`, manifest→`.dialocus/`, `firebase.json`→root — substituting the `__GCP_PROJECT__`/`__REGION__`/`__API_SERVICE__`/`__FIREBASE_PROJECT__`/`__HOSTING_SITE__` placeholders, same canonical-copy pattern as `run-tickets.sh`), **trigger** (`POST /deploy` resolves the ref's SHA via `git rev-parse`, dispatches `gh workflow run`, recovers the run id by polling `gh run list`, and inserts a `deployments` record), and **status** (`GET /deployments` returns history latest-first and lazily refreshes any non-terminal record from `gh run view` before responding — no background worker). Dialocus only triggers + observes; GitHub Actions does the deploy.
- **Provisioning** — backend primitives the bootstrap wizard uses to provision real cloud infra via the host CLIs (`packages/api/src/provisioning/`, one file per CLI: `gcloud`, `firebase`, `atlas`, `gh`; `auth.ts` for read-only login-status checks; `cli.ts` for the shared never-throws `run`). Each primitive is **idempotent** (checks existence first, treats "already exists" as success so T-059 can re-invoke on resume) and **never throws on an expected CLI failure** (returns `{ ok, ..., error }` with the CLI's own stderr, like deploy/secrets). Minted secrets (`GCP_SA_KEY`, `MONGO_URI`, Atlas password) are **returned to the caller, never stored** — T-059 writes them through the secrets store. Teardown (`delete*`) primitives exist but are explicit-user-action only (no auto-rollback, not HTTP-exposed). Thin routes in `routes/provisioning.ts` (`GET /api/provisioning/auth` gates the wizard; `ensure*`/`create*` exposed, teardown not). Primitives only — no run state/orchestration (T-059) or UI (T-060)
- **Secrets Store** — per-project env/secrets management, environment-aware. Values live in a local out-of-repo file (`~/.dialocus/projects/<projectId>.json`), never in Mongo. A project has multiple environments (`local`, `prod`, plus custom like `staging`); keys are either `shared` (one value everywhere) or `byEnvironment` (different value per env), and `resolveEnvironment(env)` materializes a single env's set. `secrets-store.ts` is the only module that touches that path (and normalizes legacy flat `{ env }` files on read); `routes/secrets.ts` exposes list (keys + scope only), reveal-one (per env), scoped patch, scope-toggle, environment management, write-`.env` (per env, with `.gitignore` safeguard), import-from-`.env` (preview + merge), `gh secret set` push (prod), and a name-level `gh secret list` reconcile (prod, drift buckets). Required/optional secret names come from the project's `deploy-manifest.json`
- **Docs** — filesystem-backed PRODUCT.md / ENGINEERING.md per project
- **Global Config** — singleton: CLAUDE.md template, frontend/backend/deployment standards, tools list
- **Dev Server Logs** — on start, stdout+stderr are captured to `<projectDir>/logs/dev-server.log` (overwritten each restart); `runClaude()` accepts an optional log path injected into the agent prompt when the server is running
- **QA Loop** — after each coding agent run, a gstack browser agent verifies `## QA Flows` from the ticket; retries up to 5 times before failing the ticket; writes structured `<ticketId>-status.json` at each phase transition and per-step log files (`<ticketId>-coding-N.log`, `<ticketId>-testing-N.log`); the UI polls these via `/run-status` and `/run-log/:stepId` endpoints to show real-time progress in a two-panel modal. Each coding step's log is a live feed produced by a Node stream formatter (`logs/format-stream.mjs`, written by `run-tickets.sh` at runtime) that the agent's stream-json is piped through — tool calls, tool results, text, thinking markers, and a 30s idle heartbeat — not the old inline `grep` (which silently missed every event). The full raw stream is still archived to `logs/<ticketId>.log` by `tee`. Before spawning, the API copies the canonical `scripts/run-tickets.sh` from dialocus into the project (managed projects don't commit the script) and creates `logs/.running` so the UI sees `isRunning: true` immediately; the script removes the lock via `trap ... EXIT`. The API also exposes a force-unlock `DELETE` endpoint.
- **File Attachments** — `POST /api/threads/:id/upload` saves files to `<projectDir>/.dialocus/uploads/<threadId>/<uuid>-<filename>`; attachment paths + filenames are passed through `runClaude()` and injected into the prompt so Claude reads them with its `Read` tool; attachments are stored on user messages in MongoDB; upload dir is cleaned up on thread delete

## Data Model
- `projects` — id, name, directory, timestamps
- `threads` — id, projectId, mode, title, claudeSessionId, messages[], timestamps
- `global_config` — singleton with template + standards + tools
- `deployments` — id, projectId, sha, ref, triggeredAt, workflowRunId, runUrl, status, conclusion (one record per deploy trigger)

## Patterns
- Zod schemas in `@dialocus/shared` as source of truth; types via `z.infer`
- DB queries inline in route handlers, no abstraction layer
- Frontend state: TanStack Query (server), Zustand (global UI), React state (streaming)

## How to Run
```bash
pnpm install && pnpm dev  # API :3061, frontend :3060
```
Prereqs: Node >= 22, pnpm, MongoDB localhost:27017, `claude` CLI on PATH

> For full detail, read **ENGINEERING_ZOOMED.md**
