# T-079: Onboard lexome-seed-core into dialocus as "Lexome Faith"

## Goal

Bring the existing `/Users/neal/workspace/lexome-seed-core` checkout into dialocus as a
fully managed project named **Lexome Faith**. It already exists with live infrastructure
(Supabase + Firebase Hosting, repo `Lexome/lexome-faith`) and was previously managed by an
older "openclaw" system — this ticket adopts it into dialocus **without re-provisioning or
touching any of that infrastructure**.

This is an operational/onboarding ticket. It does **not** modify dialocus source code. It
renames a sibling directory, inserts a project record, captures env into the secrets store,
authors the standard context docs, and installs the dialocus standards via sync.

## Constraints / Do NOT do

- **Do NOT run the bootstrap wizard or any provisioning** (T-058/T-059). Lexome Faith already
  has GCP/Firebase/Supabase/repo — provisioning would create duplicate or conflicting cloud
  resources. This ticket only records identity and installs docs/standards.
- **Do NOT touch the project's Supabase or Firebase config, deploy workflow, or remote.** Its
  deploy path is its own (Firebase Hosting + Supabase), not the dialocus GitHub-Actions deploy
  blueprint. Leave the dialocus project record's deploy fields (`gcpProject`, `firebaseProject`,
  `deployWorkflow`, etc.) **unset**.
- **Do NOT delete or rewrite the project's git history.** The rename is a directory move; git
  state, branches (including the in-flight `migration/fastify-mongo` branch), and the working
  tree must be preserved exactly.
- **Preserve the knowledge in the existing `CLAUDE.md` before sync overwrites it** (see ordering
  below). The current `CLAUDE.md` (~23KB, openclaw-era) holds project-specific guidance; the
  dialocus sync replaces it with a generic template that defers to `PRODUCT.md`/`ENGINEERING.md`,
  so that knowledge must land in the new docs first.

## Work — execute in this exact order

### 1. Rename the directory

Move `/Users/neal/workspace/lexome-seed-core` → `/Users/neal/workspace/lexome-faith`.

- dialocus resolves a project's working dir as `<projectsRoot>/<slug>`, `projectsRoot` is
  `~/workspace`, and the chosen slug is `lexome-faith` — so the folder name MUST be `lexome-faith`.
- Before moving: confirm no dev server / process is running out of the old path, and that there
  is no existing `/Users/neal/workspace/lexome-faith` (there isn't today). Use `git -C` afterward
  to confirm the repo, branches, and working tree survived the move intact.
- Search the **project's own files** for the literal string `lexome-seed-core` and update any
  internal references to the old path that would break (config files, scripts, docs). Report what
  was found/changed. (The git remote, `.firebaserc`, Supabase config, etc. live inside the folder
  and move with it — only absolute-path references need fixing.)
- Note: external references outside the checkout (e.g. openclaw memory under
  `~/.openclaw/workspace/`) are out of scope — do not chase them.

### 2. Create the dialocus project record

Insert a single document into the `projects` Mongo collection (the dialocus DB). The bare
`POST /api/projects` route cannot set `githubRepo`, and `UpdateProjectSchema` excludes it too, so
write the record **directly** (a one-off `tsx` script using the api's `getDb()`, or `mongosh`).

The record must be:

```
{
  id:         <new uuid v4>,
  name:       "Lexome Faith",
  slug:       "lexome-faith",
  githubRepo: "Lexome/lexome-faith",
  createdAt:  <now ISO8601>,
  updatedAt:  <now ISO8601>,
}
```

- Make it **idempotent**: if a project with slug `lexome-faith` (or name "Lexome Faith") already
  exists, update it to match rather than inserting a duplicate.
- Leave all deploy/port/`nextStepsEnabled` fields unset (see Constraints).
- Validate the resulting record against `ProjectSchema` (`packages/shared/src/schemas/project.ts`).
- After insert, confirm `resolveProjectDir` for this record yields
  `/Users/neal/workspace/lexome-faith`.

### 3. Author the four standard context docs (BEFORE sync)

Read the Lexome Faith codebase thoroughly, then write/refresh the dialocus-standard docs **in the
project directory** (`/Users/neal/workspace/lexome-faith/`). This mirrors what T-039 did for the
other lexome project, but Lexome Faith is a **different stack** — read carefully and document the
*actual current `main`-branch reality*:

- Stack is **Supabase (PostgreSQL, Auth, ~42 Edge Functions) + React/Vite/TanStack Router +
  Firebase Hosting** — NOT the Fastify/Mongo stack of `/Users/neal/workspace/lexome`. Do not copy
  that project's docs.
- There is an in-flight `migration/fastify-mongo` branch (nearly complete per `STATUS.md`).
  Document `main` as the live reality and note the migration as in-progress; do not describe the
  migration target as if it has shipped.
- **Mine the existing `CLAUDE.md`, `PRODUCT.md`, `STATUS.md`, `LODESTAR.md`, `todo/`, and
  `SUPABASE_AUDIT.md` for project-specific knowledge** and fold the durable parts into these docs —
  this is the step that preserves the openclaw `CLAUDE.md` content before sync overwrites it.

Files to produce (match the depth/format of the corresponding files in
`/Users/neal/workspace/dialocus/`):

- **`PRODUCT.md`** — refresh the existing one (it's already "Lexome Faith"–branded and decent):
  product overview, roles (Facilitators, Students, Organizations), core features (Bible Reader,
  Group Study, Facilitator Sessions, Devotionals, Worship Plans, Orgs, Quizzes), stack, current
  state, known tech debt.
- **`PRODUCT_ZOOMED.md`** — create: full product detail, the non-obvious business rules and edge
  cases, data model relationships, the awkward spots (e.g. personal-enhancement pattern if it
  applies here), what's stub vs functional (knowledge-graph UI unwired, verse art disabled, etc.).
- **`ENGINEERING.md`** — create: architecture overview, Supabase Edge Functions layout, frontend
  structure, key subsystems (AI paraphrasing/discussion/session-prep/TTS, auth, bible data), how
  to run.
- **`ENGINEERING_ZOOMED.md`** — create: subsystem internals, the Edge Function catalog and how the
  frontend calls them, auth implementation (email codes + JWT, Google OAuth), bible data import
  scripts, known stale code / dead-code-cleanup status, the Supabase→Fastify/Mongo migration state,
  and sharp edges a future agent would trip on.

### 4. Capture local env into the encrypted secrets store

Run the dialocus env-capture so the project's untracked `.env*` files fold into its shared,
encrypted secrets (single source of truth, portable across machines):

```
pnpm --filter @dialocus/api capture-env
```

- Precondition: this must run on a host whose api env has `MONGO_URI` + `DIALOCUS_SECRETS_KEY`
  (the secrets encryption key). If the key isn't configured, stop and report — do not write
  plaintext secrets anywhere.
- This captures the untracked `.env` (and `.env.production` if untracked) at
  `/Users/neal/workspace/lexome-faith/` into the `lexome-faith` project's secrets. Where a key
  appears in multiple files with different values, capture keeps the non-localhost value (existing
  T-076 behavior). Report which key names (not values) were captured.

### 5. Install dialocus standards + CLAUDE.md via sync (LAST)

Now that the project-specific knowledge is preserved in the docs, run the dialocus sync for this
project (`POST /api/projects/<id>/sync`, or call `syncProject`). This writes the dialocus
`CLAUDE.md` template plus `FRONTEND.md` / `STANDARDS.md` / `DEPLOYMENT.md` /
`TEST_SETUP_INSTRUCTIONS.md` as siblings — **overwriting** the old `CLAUDE.md`. This is intended.

### 6. Verify ticket-run readiness

Confirm the project is ready to run dialocus tickets:
- `run-tickets.sh` is owned by dialocus and distributed into managed projects at runtime — do not
  commit it into the project.
- Ensure a `docs/tickets/` scaffold exists in the project so future ticket runs have a home: a
  `queue.txt` and a copy of dialocus's `docs/tickets/TEMPLATE.md`. If the project already has a
  ticket queue elsewhere (it has a top-level `tickets/` dir), note that and do not duplicate work —
  just report the state; do not migrate old tickets.

## Acceptance

- `/Users/neal/workspace/lexome-faith` exists (renamed from `lexome-seed-core`), git intact, no
  process broke from the move.
- A `projects` record exists with `name: "Lexome Faith"`, `slug: "lexome-faith"`,
  `githubRepo: "Lexome/lexome-faith"`, resolving to `/Users/neal/workspace/lexome-faith`.
- "Lexome Faith" appears in the dialocus sidebar; its Docs tabs render the new PRODUCT/ENGINEERING
  docs; its Secrets tab shows the captured key names.
- The four context docs exist and accurately describe the **Supabase** stack (not Fastify/Mongo).
- `CLAUDE.md` + the four standards files are present from sync.
- No new cloud infrastructure was created; Supabase/Firebase/remote untouched.

---

## Doc Changes

This ticket's *work product* is the Lexome Faith context docs (PRODUCT.md, PRODUCT_ZOOMED.md,
ENGINEERING.md, ENGINEERING_ZOOMED.md in `/Users/neal/workspace/lexome-faith/`) — written in
step 3.

The **dialocus** docs (`/Users/neal/workspace/dialocus/PRODUCT.md`, `PRODUCT_ZOOMED.md`,
`ENGINEERING.md`, `ENGINEERING_ZOOMED.md`) do **not** need updating: onboarding a managed project
is data, not a change to how dialocus itself works, and dialocus does not document its roster of
managed projects. If during the work you discover the onboarding required a code change to dialocus
(it should not), update the dialocus docs accordingly and call it out.

## QA Flows

- In dialocus, "Lexome Faith" appears in the project sidebar and can be opened.
- Its Docs tabs (PRODUCT / ENGINEERING) render the newly written content.
- Its Secrets tab lists the captured key names (values shown as managed/encrypted).
- Project Settings shows the resolved "This machine" directory as `/Users/neal/workspace/lexome-faith`
  with the GitHub repo `Lexome/lexome-faith`.

## Changes

Operational onboarding only — **no dialocus source code changed** (`pnpm -r run typecheck` clean
across shared/api/app). All Mongo writes were done via throwaway `tsx` scripts inside
`packages/api/` (using the api's own `connectDb()`/`getConfig()`/`syncProject()`), created and
deleted per run so the repo keeps zero footprint.

**1. Directory rename.** `mv /Users/neal/workspace/lexome-seed-core` → `/Users/neal/workspace/lexome-faith`.
Git intact (pre/post identical: HEAD `3e1b150`, branch `main`, 13 dirty lines, 1 stash, 7 local
branches, remote `git@github.com:Lexome/lexome-faith.git`). Updated 3 stale `lexome-seed-core` path
references inside the project: `tickets/07-infrastructure-cleanup.md` (×2 `cd` commands),
`docs/BIBLE_WALKTHROUGH.md` (×1 file-tree label).

**2. Project record** (db `dialocus_v2`, `projects` collection): inserted
`{ id: 3ccce8f0-9818-4581-aab8-f1de5197960e, name: "Lexome Faith", slug: "lexome-faith",
githubRepo: "Lexome/lexome-faith", createdAt/updatedAt: 2026-06-20T18:33:29Z }`. Idempotent upsert
by slug/name; deploy/port/`nextStepsEnabled` left unset. Validated vs `ProjectSchema`;
`resolveProjectDir` → `/Users/neal/workspace/lexome-faith`; no duplicate.

**3. Four context docs** written in the project dir from a deep 3-agent codebase read (backend,
frontend, prior-docs mining): refreshed `PRODUCT.md`; created `PRODUCT_ZOOMED.md`, `ENGINEERING.md`,
`ENGINEERING_ZOOMED.md`. They document the **actual current `main` reality** (see the correction
below), preserving the durable knowledge from the openclaw-era `CLAUDE.md`/`LODESTAR`/`STATUS`/
`SUPABASE_AUDIT` before sync overwrote `CLAUDE.md`.

**4. Env capture** (`pnpm --filter @dialocus/api capture-env`): 10 keys from the untracked
`server/.env` folded into the `lexome-faith` project's encrypted `shared` secrets — `CORS_ORIGIN`,
`FIREBASE_SERVICE_ACCOUNT`, `HOST`, `JWT_EXPIRES_IN`, `JWT_SECRET`, `MONGODB_DB_NAME`, `MONGODB_URI`,
`NODE_ENV`, `PORT`, `RESEND_API_KEY` (values encrypted at rest; never printed). Root
`.env`/`.env.production` are git-tracked, so capture intentionally skipped them.

**5. Sync** (`syncProject`, run last): overwrote the 23 KB openclaw `CLAUDE.md` with the 1 KB
dialocus template and wrote `FRONTEND.md` + `STANDARDS.md`. `DEPLOYMENT.md`/
`TEST_SETUP_INSTRUCTIONS.md` were not written because those global-config fields are empty —
consistent with every other managed project (lexome/peerwise/quickcam also lack them).

**6. Ticket-run readiness:** added `docs/tickets/TEMPLATE.md` (copied from dialocus); `queue.txt`
already existed. The project's pre-existing top-level `tickets/` dir (openclaw tickets 01–08 +
active/backlog/concepts/done/in-progress) was left as-is — not migrated, per ticket. A pre-existing
**git-tracked** `scripts/run-tickets.sh` (openclaw-era, stale vs dialocus's) was left untouched
(out of scope to remove; dialocus distributes its own at runtime).

**⚠️ Correction to the ticket's stack premise (called out per "Doc Changes").** The ticket frames
`main` as the Supabase stack ("~42 Edge Functions, NOT Fastify/Mongo", "TanStack Router"). Verified
reality on `main`: the Supabase→Fastify/Mongo migration has **largely landed**. The frontend (React
18 + Vite + **React Router v6**, not TanStack) talks **only** to a **Fastify + MongoDB** API on
Cloud Run (`src/lib/api.ts`, JWT; prod `VITE_API_URL` → `lexome-faith-api-…run.app`); just 2 README
files still mention Supabase. The 40 Edge Functions + 80 PG migrations remain in `supabase/` as
**dormant legacy** holding the AI/audio/KG/quiz layer, which the app can no longer reach (no
Supabase URL/key, no Fastify AI routes) — AI features are effectively disconnected on `main`. The
authored docs describe this true hybrid (Fastify-primary, Supabase-dormant) and flag the AI re-home
as the real remaining work; the `migration/fastify-mongo` branch is the cleanup tail. No dialocus
code change was required, so no dialocus docs were updated. No cloud infra created; Supabase/
Firebase/remote untouched.
