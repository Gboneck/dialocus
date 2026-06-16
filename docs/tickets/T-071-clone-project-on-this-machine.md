# T-071: Set up project on this machine (clone / pull)

## Goal

Let Dialocus **make a project's code present on whatever machine the backend is running on**, so a second device (laptop, Pixel running native Linux) pointed at the shared Atlas DB can start working without manual git setup. When a project's resolved directory doesn't exist on this host, Dialocus clones it from its GitHub remote; when it does exist, Dialocus can pull the latest.

This is the second multi-device ticket. It **depends on T-070** (per-machine path resolution: `slug` + `resolveProjectDir`). It does **not** touch secrets (separate ticket).

## Background (current state — verified)

- **No repo identity is stored in Mongo.** `ProjectSchema` has deploy config but no GitHub repo/URL. The repo owner/name lives only in each checkout's `.git/config`; bootstrap resolves the owner live from `gh api user` and pins `origin` to HTTPS `https://github.com/<owner>/<repo>.git` (`provisioning/github.ts:18-50`, T-064). So **a machine with no checkout has no way to know what to clone** — fixing that is part of this ticket.
- There is **no clone/pull/fetch code** anywhere in the backend today.
- Pushes/clones authenticate over **HTTPS via the `gh` credential helper** (T-064), so the host must have `gh` authenticated — same precondition the bootstrap wizard already checks (`routes/provisioning.ts` auth gate).
- After T-070, a project's directory is `resolveProjectDir({ project })` and the project carries a `slug`.

## Work

### 1. Persist a portable repo identity on the project

`packages/shared/src/schemas/project.ts`:

- Add `githubRepo: z.string().optional()` to `ProjectSchema` storing the **`owner/repo`** identity (e.g. `nealfwilliams/dialocus`). Storing `owner/repo` (not a bare name) is what makes it portable — the owner must not depend on `gh api user` at clone time on a fresh machine. Add a comment that this is the canonical remote identity used for cloning.

Persist it in two places:

- **Bootstrap** (`bootstrap/steps.ts` createGithubRepo step): after the repo is created and `origin` pinned, record `owner/repo` on the project (the owner is already resolved in `provisioning/github.ts`’s `resolveHttpsRemote()` — return it up so the step can persist it). Store as `<owner>/<repo>`.
- **Backfill** (startup migration, same pattern as T-070's slug backfill): for each project missing `githubRepo` whose directory exists on this host, read `origin` from git (`git -C <dir> remote get-url origin`), parse it to `owner/repo` (handle both `https://github.com/owner/repo(.git)` and `git@github.com:owner/repo(.git)` forms), and store it. If the directory doesn't exist on this host or has no `origin`, log a greppable `WARN` naming the project and leave `githubRepo` unset (it can be filled from the machine that does have the checkout).

### 2. Git operations module

Create `packages/api/src/git-ops.ts` — the only module that runs clone/pull (keep `provisioning/github.ts` focused on repo *creation*). Use the shared never-throws `run` helper pattern (like `provisioning/cli.ts`) so failures return `{ ok, error }` with git's stderr rather than throwing. Export:

- **`cloneProject({ ownerRepo, dir }): Promise<{ ok: boolean; error?: string }>`** — clones `https://github.com/<ownerRepo>.git` into `dir`. The parent of `dir` (the projects root) must exist; create it if missing. Refuse (return `{ ok: false }`) if `dir` already exists and is non-empty. HTTPS only (so the `gh` credential helper authenticates, matching T-064); do not use SSH.
- **`pullProject({ dir }): Promise<{ ok: boolean; error?: string }>`** — runs `git -C <dir> pull --ff-only`. **Non-destructive by contract:** `--ff-only` so a diverged or dirty tree makes the pull *fail and surface the error*, never force, never stash/discard. Return git's stderr on failure so the UI can show "you have local changes / diverged — resolve manually".
- **`getProjectGitStatus({ dir }): Promise<{ exists: boolean; isRepo: boolean; branch?: string; dirty?: boolean; ahead?: number; behind?: number }>`** — cheap status used to drive the UI (does the dir exist, is it a repo, current branch, uncommitted changes, ahead/behind upstream). Each sub-check tolerates absence (missing dir → `{ exists: false }`).

### 3. Routes (`packages/api/src/routes/git.ts`, registered in `index.ts`)

All resolve the dir via T-070's `resolveProjectDir({ project })` and the repo identity via `project.githubRepo`. Guard the expensive clone/pull with a small in-memory busy `Set<projectId>` returning `409` if already in progress (single-user; keep it simple, like the proposals/bootstrap pattern).

- **`GET /api/projects/:id/git-status`** → `getProjectGitStatus` result plus `{ githubRepo, resolvedDirectory }`. Drives the UI's setup panel.
- **`POST /api/projects/:id/clone`**:
  1. `400` if `project.githubRepo` is unset (nothing to clone — tell the user to set it from the machine that has the checkout, or that it’s a non-git project).
  2. `409` if the resolved dir already exists and is non-empty.
  3. Acquire busy lock; call `cloneProject`; on success return the new git status; on failure return `500 { error }` with git's stderr. Release lock in all paths.
- **`POST /api/projects/:id/pull`**:
  1. `400` if the dir isn't a git repo.
  2. Acquire busy lock; call `pullProject` (`--ff-only`); return updated status on success, `409`/`500 { error }` with git's stderr on a non-fast-forward or dirty tree (surface, don't resolve). Release lock.

Precondition note (document, don't build new auth): clone/pull rely on `gh` being authenticated on this host. If a clone fails with an auth error, the surfaced stderr will say so; that's acceptable for v1.

### 4. Frontend — "This machine" setup panel (`packages/app/src/components/project-settings.tsx`)

In the project Settings overview area (near the read-only resolved directory from T-070), add a small **"This machine"** section driven by `GET /git-status` (TanStack Query):

- **Directory missing on this host** → show the resolved path + repo identity and a **Clone** button (outline). On click: disabled+spinner; on success invalidate the git-status query (and the project query) so the rest of Settings becomes usable; on error show git's message (toast or inline). If `githubRepo` is unset, show an explanation instead of a dead Clone button ("No git remote on record — open this project on the machine that has it to record one").
- **Directory present** → show branch + a dirty/ahead/behind summary and a **Pull latest** button (ghost). On success invalidate git-status; on a non-fast-forward/dirty failure, show the surfaced git error verbatim (it's actionable). Never offer a force option.

Follow FRONTEND.md: whitespace over card panels, one primary action at most (Clone/Pull are outline/ghost), every action has loading + result feedback.

### Non-goals

- No secrets changes (next ticket).
- No branch switching, no conflict resolution UI, no force/stash — pull is `--ff-only` and surfaces conflicts for manual handling.
- No new GitHub auth mechanism — relies on the existing `gh` HTTPS credential helper.
- No automatic clone-on-open — clone is an explicit user action.
- No concurrency/ownership guard across machines.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Expected updates: ENGINEERING(_ZOOMED).md — new `git-ops.ts` module + `routes/git.ts`, the `githubRepo` (`owner/repo`) field on `projects` and how it's persisted (bootstrap) and backfilled (from `.git/config`), and the non-destructive `--ff-only` pull contract. PRODUCT.md — note "set up project on this machine (clone/pull)" as part of multi-device support and the `gh`-authenticated precondition. PRODUCT_ZOOMED.md — the clone/pull preconditions and failure surfaces. If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- For a project whose directory already exists, Project Settings "This machine" shows the branch and a Pull latest button; pulling a clean, up-to-date repo reports success.
- For a project whose directory exists but has local uncommitted changes (or is diverged), Pull latest fails gracefully and shows git's message — nothing is discarded.
- (Manual / second-machine, not browser-verifiable here) A project with `githubRepo` set, whose directory does NOT exist on this host, shows a Clone button; cloning creates the directory at the resolved path and the rest of Settings becomes usable. Note for the reviewer — this is the core multi-device behavior and needs a host without the checkout to verify.
- A project with no `githubRepo` on record shows an explanation instead of a Clone button (no dead control).

## Changes

<!-- Required: fill this in before closing the ticket -->
