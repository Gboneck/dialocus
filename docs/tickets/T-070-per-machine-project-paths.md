# T-070: Per-machine project path resolution

## Goal

Make a project record resolve to a **local directory on whatever machine the backend runs on**, instead of storing one hard-coded absolute path. This is the keystone for multi-device use: with this in place, a second machine (laptop, Pixel running native Linux) pointed at the same MongoDB Atlas resolves every project to its own local checkout, rather than to `/Users/neal/...` paths that only exist on the original host.

Today a project's directory is the absolute string `project.directory` (frozen at creation as `<expandedProjectsRoot>/<slug>`), read via the duplicated `project.workingDirectory ?? project.directory` expression in **~20 call sites**. The convention `<projectsRoot>/<slug>` already exists (documented in the global-config schema and used by `bootstrap/derive.ts`), but the **slug is never persisted** — only the resolved absolute path is. This ticket persists the slug, introduces a single resolver, and replaces every call site.

This ticket is **path resolution only**. It does not clone/pull code (that's the next ticket) and does not touch secrets.

## Background (current state — verified)

- `slug(name)` and `expandHome(path)` already live in `packages/api/src/bootstrap/derive.ts`. `expandHome` turns `~`/`~/x` into an absolute path.
- `bootstrap/derive.ts:59` derives `directory: join(projectsRoot, base)` where `base = slug(name)` — so new projects already follow `<projectsRoot>/<slug>`, but store the absolute result, not the slug.
- `global_config` singleton holds `projectsRoot` (default `~/workspace`), shared across machines via Atlas.
- The `cwd` for a project is computed as `project.workingDirectory ?? project.directory` in: `routes/chat.ts:21`, `routes/threads.ts:65,85,118`, `routes/sync.ts:13-15`, `routes/secrets.ts:28`, `routes/deploy.ts:35-36` (a local `projectDir()` helper), `routes/server.ts` (×11: 32,145,162,206,223,241,290,308,348,378,394), `routes/projects.ts:74,103` (uses `project.directory`).
- `ProjectSchema` (`packages/shared/src/schemas/project.ts`) has `directory` (required), no `slug`. `CreateProjectSchema` requires `name` + absolute `directory`. `UpdateProjectSchema` allows editing `directory`.

## Work

### 1. New module: `packages/api/src/project-paths.ts`

The single source of truth for "where does this project live on *this* machine." Export:

- **`resolveProjectsRoot(): Promise<string>`** — the absolute projects root for the current host. Precedence:
  1. `process.env.DIALOCUS_PROJECTS_ROOT` if set (the machine-local override — lets the Pixel/Linux host use a different base without touching shared Atlas config).
  2. else `expandHome(globalConfig.projectsRoot)` read from the `global_config` singleton.
  Must return an absolute path; throw a clear error if the result isn't absolute (same invariant `bootstrap.ts:31-33` already enforces).
- **`resolveProjectDir({ project }): Promise<string>`** — returns `join(await resolveProjectsRoot(), project.slug)`. This replaces every `project.workingDirectory ?? project.directory` read.

Move `expandHome` and `slug` into this module (or re-export them here) so both bootstrap and path resolution share one implementation — do not duplicate. Update `bootstrap/derive.ts` and its importers accordingly. Keep `derive.ts`'s pure unit-testability intact (it can import `slug`/`expandHome` from here; they stay pure).

> Note: `resolveProjectDir` is async because it reads the singleton config. All current call sites are inside async handlers, so this is a mechanical `await`. The `global_config` read is a cheap singleton lookup; do not add a caching layer in this ticket.

### 2. Schema: persist the slug (`packages/shared/src/schemas/project.ts`)

- Add `slug: z.string().min(1)` to `ProjectSchema` (machine-independent identity; the folder name under `projectsRoot`).
- `CreateProjectSchema`: replace the required absolute `directory` with `{ name: string, slug?: string }`. The route derives `slug = input.slug ?? slug(input.name)`. The bare `POST /api/projects` (the programmatic escape hatch) records the project with a slug; it does **not** create the directory on disk (directory creation belongs to bootstrap / the next ticket's clone flow).
- `UpdateProjectSchema`: **remove** `directory` from the editable fields. Renaming the slug (which would mean moving the on-disk folder) is out of scope — note it as a follow-up.
- `directory` on `ProjectSchema`: make it optional and treat it as **legacy/vestigial** — no code reads it after this ticket. (Keep the field so old records validate; do not write it for new projects.)

### 3. Replace all call sites

Replace every `project.workingDirectory ?? project.directory` (and the bare `project.directory` reads in `routes/projects.ts:74,103`) with `await resolveProjectDir({ project })`. Specifically update: `routes/chat.ts`, `routes/threads.ts`, `routes/sync.ts`, `routes/secrets.ts`, `routes/deploy.ts` (make its `projectDir()` helper delegate to the resolver — keep the helper name if convenient, but it becomes `async`), `routes/server.ts` (all 11), `routes/projects.ts`. After this, grep for `workingDirectory` and `.directory` should return **no remaining cwd-resolution reads** (only the schema field + migration code).

### 4. Bootstrap writes the slug (`packages/api/src/bootstrap/steps.ts`)

The `createProjectRecord` step (and anywhere a project doc is inserted) must persist `slug` (it already has it via `slug(params.name)` / `base`). It may stop writing `directory` to the record. Bootstrap's own filesystem steps (createDirectory, gitInit, copySkeleton, etc.) still need an absolute path to operate on — they should use `params.directory` (still derived in `derive.ts` for the run's own use) OR the resolver; keep them working. The key requirement: the **persisted project record carries `slug`**, and the run still creates the directory at `<projectsRoot>/<slug>` on the host running the bootstrap.

### 5. Project read endpoints expose the resolved path

Because the absolute directory is now per-machine and computed (not stored), the frontend can't read it off the record. The project GET-one and list endpoints (`routes/projects.ts`) must attach a computed, read-only **`resolvedDirectory`** field (= `await resolveProjectDir({ project })`) to each project in the response. This is a response-only field, not stored in Mongo.

### 6. Migration (backfill slug for existing projects)

Add a one-time backfill (follow the existing on-read backfill precedent in `routes/global-config.ts`, or a startup migration — pick the simpler, and explain the choice in a comment):

- For every project missing `slug`: set `slug = basename(directory)`.
- **Reconciliation check:** for each backfilled project, compare its existing stored `directory` against the newly-resolved `join(expandHome(projectsRoot), slug)`. If they differ (a project whose checkout was at a custom path outside `projectsRoot`, e.g. set by the legacy T-025 directory feature), **do not silently break it** — log a clear, greppable warning per divergent project (`WARN: project <id> (<name>) directory <stored> does not match resolved <resolved>; reconcile by moving the directory or setting DIALOCUS_PROJECTS_ROOT`). On the original host, projects created under `~/workspace` will match exactly, so resolution is unchanged for them.

### 7. Frontend (`packages/app/src/components/project-settings.tsx`)

- The directory field currently does `setDirectory(project.directory ?? '')` and lets the user edit it. Change it to **display `project.resolvedDirectory` read-only** (the per-machine resolved path), with a short hint that it's derived from `projectsRoot` + the project slug and varies per machine. Remove the directory-edit input and its save path (the `UpdateProjectSchema` no longer accepts `directory`).
- `global-settings.tsx` (projectsRoot editor) is unchanged, but update its helper text if needed to reflect that `projectsRoot` can be overridden per machine via `DIALOCUS_PROJECTS_ROOT`.

### Non-goals

- No git clone/pull (next ticket). A project whose directory doesn't yet exist on this machine will simply fail its filesystem operations as it does today — making it "set up on this machine" is the next ticket.
- No secrets changes.
- No slug renaming / directory moving.
- No concurrency/ownership guard for two backends on one Atlas.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Expected updates: ENGINEERING(_ZOOMED).md must document the new path-resolution model (slug is the stored identity; the working directory is resolved per-machine via `resolveProjectDir` = `resolveProjectsRoot()` + slug; `DIALOCUS_PROJECTS_ROOT` env override > `global_config.projectsRoot` with `~` expansion; `directory` field is now legacy/vestigial; project read endpoints expose `resolvedDirectory`). Update the `projects` Data Model line (gains `slug`, `directory` deprecated). PRODUCT.md may note that projects are now machine-portable identities (groundwork for multi-device). If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- Existing projects still open and operate normally: open a project, open a thread, send a message and get a streamed response (proving the resolved cwd matches the real checkout on this machine).
- The dev-server / tickets / sync / deploy / secrets actions for an existing project still operate against the correct directory (no "directory not found" regressions).
- In Project Settings, the directory is shown as a read-only resolved path and can no longer be edited.
- (Backend/unit-level, not browser) A project record with a slug resolves its directory from `DIALOCUS_PROJECTS_ROOT` when that env var is set, and from `global_config.projectsRoot` (with `~` expanded) when it isn't.

## Changes

**What shipped:** A project's working directory is now resolved per-machine from a persisted `slug` instead of a stored absolute path, the keystone for multi-device use.

- **New module `packages/api/src/project-paths.ts`** — `resolveProjectsRoot()` (env `DIALOCUS_PROJECTS_ROOT` > `global_config.projectsRoot` with `~` expansion; throws if non-absolute), `resolveProjectDir({ project })` = root + slug (async; param is a loose `Record<string, unknown>` so untyped Mongo docs pass without a cast, slug validated at runtime), and `backfillProjectSlugs()` startup migration. Re-exports the pure `slug`/`expandHome` from `bootstrap/derive.ts` (kept there to stay dependency-free; one implementation).
- **Schema (`packages/shared/src/schemas/project.ts`)** — `ProjectSchema` gains required `slug`; `directory` now optional + legacy/vestigial; added response-only `resolvedDirectory`. `CreateProjectSchema` → `{ name, slug? }`. `UpdateProjectSchema` no longer accepts `directory`.
- **All ~20 cwd call sites** replaced with `await resolveProjectDir({ project })`: `routes/chat.ts`, `routes/threads.ts` (×3), `routes/sync.ts`, `routes/secrets.ts`, `routes/deploy.ts` (helper now async), `routes/server.ts` (×11), `routes/projects.ts`, `routes/proposals.ts` (helpers now async). Grep for `workingDirectory`/`.directory` cwd reads now returns none (only the legacy schema field + the migration's intentional `basename` read).
- **`routes/projects.ts`** — POST derives `slug`, records identity only (no on-disk dir); list/get/create/update responses attach `resolvedDirectory`; doc endpoints resolve via the resolver.
- **`bootstrap/steps.ts`** — `createProjectRecord` persists `slug`, stops writing `directory` (run's own fs steps still use `params.directory`).
- **`index.ts`** — calls `backfillProjectSlugs()` after `connectDb` (startup migration; chosen over on-read because every cwd read now needs slug, so backfill once + log reconciliation `WARN` once per host).
- **`scripts/run-tickets.sh`** — `check_server_running` now matches the project by `slug` (= `basename(REPO_ROOT)`) with a legacy `directory` fallback, so new (directory-less) records still resolve `fePort` for QA.
- **Frontend** — `project-settings.tsx`: directory is read-only (`resolvedDirectory`) with a per-machine hint, edit input + save path removed. `global-settings.tsx`: projectsRoot hint notes the `DIALOCUS_PROJECTS_ROOT` override.

**Docs:** **ENGINEERING.md** — Data Model `projects` line updated (slug; directory deprecated; resolvedDirectory) + new **Project Paths** subsystem bullet. **ENGINEERING_ZOOMED.md** — new **Per-Machine Path Resolution** section, updated Project data shape, updated QA-loop `fePort` lookup. **PRODUCT.md** + **PRODUCT_ZOOMED.md** — projects are now machine-portable identities; directory shown read-only; `DIALOCUS_PROJECTS_ROOT` override noted. `FRONTEND.md`/`STANDARDS.md` unchanged (no design-system or new-standard impact).

**Decisions/notes:** Migration is startup (not on-read). `resolveProjectDir` param is intentionally loose because Mongo's `Document` index signature does not structurally satisfy a named-property target. `tsc --noEmit` clean for all three packages; all 54 api tests pass. Not browser-verified (QA flows go to the separate gstack QA agent).
