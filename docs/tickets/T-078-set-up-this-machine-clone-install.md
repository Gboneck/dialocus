# T-078: "Set up this machine" — one-button clone + install, plus dashboard pull

## Goal

Let a fresh host (the Pixel/Debian box, reached from the phone over Tailscale) become
runnable in one action: pull every project's repo and install its dependencies. Combined
with T-076 (values in the DB) and T-077 (values injected at launch), this delivers the
"point at the DB, press a button, everything syncs so it can run" goal.

Cloning already exists per-project (T-071, `git-ops.ts` + `routes/git.ts`). This ticket
adds the missing **dependency install**, a **per-project "set up on this machine"**
action (clone-if-absent → install), a **global one-button** orchestrator across all
projects with per-project progress, and a **git-pull button in the project dashboard**.

## Work

### 1. Install primitive (backend)

Add an install capability alongside the git ops (e.g. `packages/api/src/deps-ops.ts`,
sibling to `git-ops.ts`; reuse the never-throws `run` helper from
`provisioning/cli.ts` so failures come back as `{ ok, error }` with the tool's stderr,
matching the clone/pull pattern).

`installDeps({ dir })`:

1. **Detect the package manager** from the repo root lockfile:
   `pnpm-lock.yaml` → pnpm, `yarn.lock` → yarn, `package-lock.json` (or none) → npm.
2. **Install at the repo root** with the detected manager (`pnpm install` /
   `yarn install` / `npm install`). For workspace repos this covers every workspace
   package — verified true for all five targets (pnpm workspaces for lexome /
   lexome-kids / dialocus / peerwise; npm `workspaces: ["packages/*"]` for pactful).
3. **Install out-of-workspace subpackages.** Some apps have `package.json` dirs that
   are NOT covered by the workspace globs (verified: lexome's `todo/manager/server`
   and `todo/manager/client`). After the root install, discover any `package.json`
   (excluding `node_modules`) that is **not** matched by the repo's workspace config
   (`pnpm-workspace.yaml` `packages:` globs, or root `package.json` `workspaces`), and
   run install in each — each with its own detected package manager. A repo with no
   workspace config means every nested `package.json` dir is "out of workspace" and
   gets its own install.
4. Return a structured result listing each install location + ok/error, so the UI can
   show partial success (root installed, one subpackage failed) rather than a single
   opaque boolean. Never throw on an install failure — surface stderr.

Notes:
- Installs can be slow. Run them detached/awaited appropriately; the route below owns
  the busy-guard so two installs can't race the same dir.
- Do not assume a `dev` script exists — install only. (Caveat: lexome has no root
  `dev` script, so it clones+installs fine but won't start from the existing server
  button. Out of scope here; document it.)

### 2. Per-project "Set up on this machine" (backend route + UI)

Backend: a route that runs **clone-if-absent → install** for one project, resolving the
dir via `resolveProjectDir` and the remote via `project.githubRepo`, guarded by the
same in-memory busy `Set<projectId>` pattern as `routes/git.ts` (→ 409 if busy). If the
checkout already exists, skip clone and just install. Reuse `cloneProject` and the new
`installDeps`. Return the resulting git status + install result.

UI: extend `ThisMachineSettings` (`packages/app/src/components/this-machine-settings.tsx`):
- When absent: the existing Clone button becomes/【adds】"Set up on this machine" =
  clone then install, with progress (Cloning… → Installing…) and per-location install
  results surfaced on completion/failure.
- When present: add an "Install dependencies" action (re-runnable) next to Pull.
- Follow FRONTEND.md: every action shows immediate feedback (disabled + spinner →
  success/error), surface the tool's stderr verbatim on failure (like the existing
  clone/pull error display), outline/ghost buttons (no new primary), invalidate the
  `gitStatus` + `project` queries on success.

### 3. Global "Set up this machine" one button (UI + orchestration)

A single action that fans out the per-project setup across **all** projects that have a
`githubRepo` on record, with **per-project progress** (queued / cloning / installing /
done / failed). Closest to the "press one button" ask.

- Server state via React Query; the global progress/draft via Zustand per FRONTEND.md
  (server data is React Query, UI orchestration state is Zustand).
- Drive it off the existing per-project route (loop/fan-out) so there's one code path
  for "set up a project," not two. A project that's already set up (checkout present +
  installed) should no-op-clone and just re-install (or be skippable) — make the
  per-project result clearly report "already present."
- Failures are per-project and non-blocking: one project failing to install must not
  abort the rest. Show which succeeded and which failed with the error.
- Placement: this is a cross-entity dashboard-level action (FRONTEND.md: the dashboard
  is the one view allowed to cross entities). Put it where the project list / overview
  lives (`project-sidebar.tsx` is the entry point for the New-project wizard — locate
  the analogous top-level surface for a global maintenance action). Confirm before
  running, since it clones + installs many repos.

### 4. Git-pull button in the project dashboard

Surface a **Pull latest** button on the project's main dashboard view (not only buried
in Settings → This machine). Reuse the existing `gitApi.pull` / `POST /pull`
(`--ff-only`, non-destructive; a diverged/dirty tree fails with git's message). Same
feedback rules: spinner → success/error, surface git's stderr, invalidate
`gitStatus` + `project`. Find the project dashboard/overview component
(`project-settings.tsx` holds the This-machine panel today; the main per-project view
is the target — locate it) and add the button with clear feedback.

### Constraints / notes

- Reuse, don't reimplement: `cloneProject`/`pullProject`/`getProjectGitStatus`
  (`git-ops.ts`), the `run` helper (`provisioning/cli.ts`), the busy-Set pattern
  (`routes/git.ts`). The per-project setup is the composition unit; the global button
  fans out over it.
- Keep `installDeps` testable: the PM-detection and workspace-glob "is this dir covered"
  logic should be pure functions over inputs (lockfile presence, workspace config,
  discovered package.json paths) so they can be unit-tested without running installs.
- Named arguments, Zod at the route boundary, structured `{ ok, error }` returns.

### Tests

- PM detection: pnpm-lock → pnpm; yarn.lock → yarn; package-lock/none → npm.
- Workspace-coverage: a dir matched by `packages/*` glob is "covered" (root install
  suffices); a dir outside the globs (`todo/manager/server`) is "not covered" (gets its
  own install); no workspace config → every nested package.json is its own install.
- Install result aggregation: root ok + subpackage fail → partial-failure shape, no
  throw.
- Route: busy-guard returns 409; clone-if-absent skips clone when checkout present.
- Frontend hooks per FRONTEND.md (logic in hooks; don't unit-test layout). E2E covers
  the flows in QA.

---

## Doc Changes

**PRODUCT.md** — Add to the multi-device story: a per-project "Set up on this machine"
(clone + install) and a global one-button "Set up this machine" across all projects,
plus a pull button on the project dashboard.

**PRODUCT_ZOOMED.md** — The set-up flow (clone-if-absent → install), partial-failure
semantics, the lexome "no root dev script" caveat, and how this composes with
T-076 (capture) + T-077 (inject) for the end-to-end "runs on a new machine" path.

**ENGINEERING.md** — New deps-ops install primitive (PM detection + out-of-workspace
subpackage installs) as the counterpart to git-ops; the per-project setup route and
global orchestrator; the dashboard pull button.

**ENGINEERING_ZOOMED.md** — Install internals (PM detection, workspace-glob coverage
detection, per-location result aggregation, busy-guard), the fan-out orchestration
(per-project path reused, non-blocking failures), and the UI state split
(React Query server state vs Zustand orchestration state).

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- For a project with no checkout on this machine, the user opens Settings → This
  machine and clicks "Set up on this machine"; it clones then installs dependencies,
  showing progress, and ends in a present/up-to-date state.
- For a project already checked out, the user can re-run "Install dependencies" and
  sees a success result.
- The user triggers the global "Set up this machine" action, confirms, and sees
  per-project progress (cloning/installing/done), with any failed project shown
  individually without blocking the others.
- From a project's dashboard, the user clicks "Pull latest" and sees the pull succeed
  (or sees git's error message verbatim on a dirty/diverged tree), with visible
  feedback throughout.

## Changes

**Backend**
- `packages/api/src/deps-ops.ts` (new) — `installDeps({ dir })` install primitive (sibling of `git-ops.ts`, reuses the `run` helper). Pure, unit-tested helpers: `detectPackageManager` (lockfile → pnpm/yarn/npm), `parseWorkspaceGlobs` (pnpm-workspace.yaml + root `package.json workspaces`), `isCoveredByWorkspace` (glob match). Root install + out-of-workspace subpackage installs; structured `{ ok, locations[] }` (per-location ok/error, never throws).
- `packages/api/src/deps-ops.test.ts` (new) — 16 tests: PM detection, workspace-glob parsing/coverage, install aggregation (root ok + subpackage fail → partial-failure; covered subpackage not re-installed) against a temp-dir fixture with injected `run`.
- `packages/api/src/routes/git.ts` — `POST /:id/setup` (clone-if-absent → install) and `POST /:id/install` (existing checkout), sharing the clone/pull `gitBusy` Set so installs can't race a clone.

**Frontend**
- `packages/app/src/api.ts` — `gitApi.setup`/`gitApi.install` + `SetupResult`/`InstallDepsResult`/`InstallLocationResult` types.
- `packages/app/src/components/this-machine-settings.tsx` — "Set up on this machine" (clone+install) when absent; "Pull latest" + "Install dependencies" when present; per-location install-result display.
- `packages/app/src/components/setup-machine.ts` (new) — Zustand store + `useSetUpThisMachine` hook fanning out `gitApi.setup` over all projects with a remote (server data via React Query, per-project progress via Zustand, non-blocking per-project failures).
- `packages/app/src/components/setup-machine-section.tsx` (new) — global "Set up this machine" button in Global Settings (confirm dialog + per-project progress list).
- `packages/app/src/components/pull-latest-button.tsx` (new) — dashboard-header "Pull latest" (renders only when a repo is present).
- `packages/app/src/components/global-settings.tsx` — mounts `SetUpThisMachineSection`.
- `packages/app/src/components/project-settings.tsx` — `PullLatestButton` in the header.

**Docs** — PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md.

`tsc --noEmit` clean across shared/api/app; api tests 100/100 (was 84, +16).
