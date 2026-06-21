# T-087: Git tab — commit & push, pull, diff viewer

## Goal
Give the project dashboard day-to-day git tooling so the user can review and ship
local changes without dropping to a terminal: see what's changed (diff), commit &
push, and pull. Today the dashboard can only *get code onto a machine* (clone /
setup / install) and pull (`--ff-only`). It cannot commit, push, or show a diff —
the everyday "I edited a doc / a ticket landed, now ship it" loop is missing.

This adds a dedicated **Git** tab to Project Settings that becomes the home for
everyday git: status, diff of uncommitted changes, commit & push, and pull.

## Context (where this plugs in)

**Backend git layer** — `packages/api/src/git-ops.ts` already has the never-throws
convention to mirror: every op runs through the shared `run` helper from
`packages/api/src/provisioning/cli.ts`, returns `{ ok, error }` carrying git's own
stderr via `cliError(result)`, and tolerates absence. `getProjectGitStatus`,
`cloneProject`, `pullProject` are the models to copy. Push/clone/pull auth works
today via the global `gh auth git-credential` helper — commit & push needs no new
auth wiring.

**Backend routes** — `packages/api/src/routes/git.ts` registers the project-scoped
git endpoints. It resolves the on-disk dir per-machine via `resolveProjectDir({ project })`
and guards every checkout-mutating op with the in-memory `gitBusy: Set<string>`
(409 if busy). New mutating ops MUST share that same set so commit/push can't race
a pull/clone/install on the same dir.

**Frontend API client** — `packages/app/src/api.ts`, the `gitApi` object
(`status`/`clone`/`pull`/`setup`/`install`) and the `GitStatus` type.

**Frontend tab host** — `packages/app/src/components/project-settings.tsx`. Tabs
are a `SettingsTab` union (line 13) + a button row (lines 273–334) + conditional
render blocks. Follow the existing per-tab sub-component pattern
(`SecretsSettings`, `DeploySettings`, `NextStepsSettings`).

**Diff/log render precedent** — the dev-server logs modal (project-settings.tsx
~456) and ticket run-log panel render command output as a monospace `<pre>` with
lazy `enabled`-gated queries. The diff viewer follows the same shape.

## Work

### Backend — `packages/api/src/git-ops.ts`
Add two functions, mirroring the existing never-throws style (run through the
injected `run`, return git's stderr verbatim on failure):

1. **`getProjectDiff({ dir, run })`** → returns the uncommitted working-tree diff.
   - Tracked changes (staged + unstaged) vs the last commit: `git -C <dir> diff HEAD`.
     If there is no HEAD yet (fresh repo, no commits) the command exits non-zero —
     treat that as an empty diff, don't error.
   - Untracked files: `git -C <dir> ls-files --others --exclude-standard` → array of
     paths. (We surface untracked files as a *list*, not their content — keeps this
     read-only with no index mutation. Note this limitation in the return shape's
     comment.)
   - Return `{ diff: string, untracked: string[] }`.
   - This is a read — it does NOT mutate the index/working tree and does NOT need
     the busy guard.

2. **`commitAndPush({ dir, message, run })`** → stage-all, commit, push the current
   branch. Returns `{ ok, committed, pushed, error? }` so the UI can report partial
   outcomes (commit succeeded but push failed is a real, actionable state — e.g.
   remote moved ahead).
   - `git -C <dir> add -A`
   - `git -C <dir> commit -m <message>` → on failure set `committed: false` and
     return git's stderr in `error` (don't push). Note: a missing git identity
     surfaces here as "Please tell me who you are" — that's surfaced verbatim, NOT
     auto-configured (decision: surface the error, let the user fix git config).
   - Determine upstream: `git -C <dir> rev-parse --abbrev-ref --symbolic-full-name @{u}`.
     - Has upstream → `git -C <dir> push`.
     - No upstream (non-zero) → `git -C <dir> push -u origin HEAD`.
   - On push failure: `committed: true, pushed: false, error: <git stderr>`.
   - On full success: `{ ok: true, committed: true, pushed: true }`.

### Backend — `packages/api/src/routes/git.ts`
Add two endpoints, reusing the existing `gitBusy` set and `resolveProjectDir`:

1. **`GET /api/projects/:id/git/diff`** — resolve project + dir, return 404 if no
   project. Get status; if `!isRepo` return 400 `{ error: 'No git repository on this machine — clone it first.' }`
   (mirror the pull route's guard). Otherwise return
   `{ ...getProjectDiff(), branch, dirty }` (branch/dirty from `getProjectGitStatus`
   so the panel can show context). Read-only — no busy guard.

2. **`POST /api/projects/:id/git/commit-push`** — body validated with Zod
   `z.object({ message: z.string().min(1) })` (parse early, let it throw on empty —
   matches STANDARDS). 404 if no project; 400 if `!isRepo`. Acquire `gitBusy`
   (409 if busy), run `commitAndPush`, release in `finally`. On `ok: false` return
   the result with HTTP 409 (expected, actionable git conflict — same status code
   pull uses for a failed `--ff-only`), body `{ committed, pushed, error }`. On
   success return the refreshed `getProjectGitStatus` merged with
   `{ githubRepo, resolvedDirectory, committed: true, pushed: true }` so the client
   updates status (ahead/behind/dirty) from the response, consistent with the other
   routes.

### Frontend — `packages/app/src/api.ts`
Extend `gitApi`:
- `diff(id)` → `GET /projects/:id/git/diff`, typed `GitDiff = { diff: string; untracked: string[]; branch?: string; dirty?: boolean }`.
- `commitPush(id, message)` → `POST /projects/:id/git/commit-push` with
  `{ message }` body, typed `CommitPushResult = GitStatus & { committed: boolean; pushed: boolean; error?: string }`.

Note `fetchJSON` throws on non-2xx using the response's `error`/message — the
409 commit-push body carries `error`, so a partial-failure surfaces as a thrown
Error with git's stderr, same as the existing pull mutation. (If reporting the
"committed but not pushed" distinction in the UI requires the body fields on the
error, the executing agent may read the response body in the catch — keep it
simple; surfacing the stderr string is the must-have.)

### Frontend — new component `packages/app/src/components/git-tools.tsx`
A `GitTools({ projectId })` component, following the `ThisMachineSettings` /
`SecretsSettings` patterns (react-query for the server state, named query keys,
verbatim error surfacing). Sections:

1. **Status line** — reuse the `['gitStatus', projectId]` query (`gitApi.status`).
   Show branch + dirty/ahead/behind/up-to-date, same phrasing as
   `ThisMachineSettings` lines 91–97.
   - If `!status.exists` or `!status.isRepo`: render a short message pointing the
     user to the Overview tab's "This machine" setup ("No checkout on this machine —
     set it up under Overview → This machine.") and render nothing else. Don't
     duplicate the clone/setup flow here.

2. **Diff viewer** — a "View changes" toggle that lazy-loads `gitApi.diff` (query
   `enabled` only when expanded, like the logs modal). Render the unified diff in a
   scrollable monospace `<pre>` (max-height, `overflow-y-auto`) with per-line
   coloring: lines starting `+` green, `-` red, `@@` blue/cyan, others gray. Above
   the diff, if `untracked.length`, list untracked filenames under an "Untracked
   files" label. Empty diff + no untracked → "No uncommitted changes." A "Refresh"
   affordance to refetch (mirror the logs modal's Refresh).

3. **Commit & push** — a message `<textarea>` + a single **"Commit & push"** button
   (one action, per decision). Button disabled when message is empty, when
   `!status.dirty`, or while the mutation is pending. Pending label "Committing &
   pushing…". On success: show "Committed and pushed", clear the message, and
   invalidate `['gitStatus', projectId]` and the diff query so status + diff refresh
   (also invalidate `['project', projectId]` to match `ThisMachineSettings`'
   `onLocalChange`, since other tabs read the now-changed tree). On error: surface
   the thrown message verbatim in red `whitespace-pre-wrap` (this is where a missing
   identity or a rejected push shows up).

4. **Pull** — a "Pull latest" button reusing `gitApi.pull` (the existing endpoint),
   for coherence so the Git tab is the one place for everyday git. Same
   pending/success/error treatment as `ThisMachineSettings`. Do NOT remove the
   existing pull surfaces (header `PullLatestButton`, This-machine panel) — out of
   scope.

Follow FRONTEND.md: no gray grouping panels (use whitespace + headings/labels;
the `<pre>` diff block is display output like the logs `<pre>`, which is fine);
shadcn for any non-div interactive control if the surrounding code already uses it,
otherwise match the existing Tailwind button styling used throughout
project-settings (`px-3 py-1.5 text-sm border border-gray-600 …`). One primary
(filled) button at most — "Commit & push" is the primary action of this tab; Pull
and View changes are outline/ghost.

### Frontend — `packages/app/src/components/project-settings.tsx`
- Add `'git'` to the `SettingsTab` union (line 13).
- Add a "Git" tab button to the row (lines 273–334), matching the existing button
  markup. Suggested position: after "Overview".
- Import `GitTools` and render `{settingsTab === 'git' && <GitTools projectId={params.projectId} />}`
  in the content area (alongside the other `settingsTab === …` blocks).

## Edge cases / decisions (settled in dialogue)
- **Diff scope** = uncommitted working-tree changes (staged + unstaged tracked,
  plus an untracked file list). NOT branch-vs-origin "about to push".
- **Commit & push** = one combined action with stage-all (`git add -A`). No
  selective staging, no hunk staging.
- **Git identity** = surfaced verbatim if unset; not auto-configured.
- **Partial failure** (commit ok, push rejected) is a real state — report git's
  stderr; the user resolves (e.g. pull, then commit & push again with no changes →
  but note: a second commit&push with nothing to commit will fail at the commit
  step; acceptable for MVP, surfaced verbatim).
- **Untracked file content** is not shown in the diff (only filenames) — known MVP
  limitation, documented in the code.
- **Concurrency**: commit-push shares `gitBusy` with clone/pull/setup/install →
  409 on contention.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Likely updates:
- **PRODUCT.md** — the dashboard now supports everyday git (commit & push, diff,
  pull) via a Git tab, not just machine setup. Add to the project-dashboard
  capability list.
- **ENGINEERING.md / ENGINEERING_ZOOMED.md** — `git-ops.ts` now also commits/pushes
  (its header comment currently says repo *creation* stays in provisioning and it
  "only moves code onto the host"; that boundary has shifted — everyday commit/push
  now lives here). Document the new endpoints, the diff-excludes-untracked-content
  limitation, and that commit-push shares the `gitBusy` guard.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- User opens a project's Settings and sees a new "Git" tab; clicking it shows the
  current branch and status.
- With uncommitted local changes, the user clicks "View changes" and sees a colored
  unified diff of what changed; untracked files are listed by name.
- User types a commit message and clicks "Commit & push"; on success they see a
  confirmation, the message field clears, and the status line updates (dirty clears,
  ahead resets after push).
- The "Commit & push" button is disabled when the message is empty or there are no
  uncommitted changes.
- User clicks "Pull latest" and sees a success or a verbatim git error.
- For a project with no checkout on this machine, the Git tab shows a message
  directing the user to Overview → This machine instead of git controls.
- A commit attempt with no git identity configured surfaces git's "tell me who you
  are" message verbatim.

## Changes

**Backend (`git-ops.ts`).** Added `getProjectDiff({ dir, run })` → `{ diff, untracked }`
(tracked diff via `git diff HEAD` — no-HEAD on a fresh repo treated as an empty diff, not an
error; untracked **paths only** via `ls-files --others --exclude-standard`, content not
surfaced; read-only) and `commitAndPush({ dir, message, run })` → `{ ok, committed, pushed,
error? }` (`add -A` → `commit -m` → push, `push -u origin HEAD` when no upstream; split flags
so "committed but push rejected" and a missing-identity commit failure are distinguishable —
identity is surfaced verbatim, never auto-configured). Updated the module header: the boundary
shifted, `git-ops.ts` now moves code both onto and *off* the host; creation still stays in
`provisioning/github.ts`.

**Backend (`routes/git.ts`).** Added `GET /api/projects/:id/git/diff` (read-only, no busy
guard; 400 if `!isRepo`; returns the diff + `branch`/`dirty`) and `POST
/api/projects/:id/git/commit-push` (Zod `{ message: min(1) }`; **shares the existing `gitBusy`
Set** → 409 on contention; a failed commit/push returns 409 with git's stderr + committed/pushed
flags; success returns the refreshed status merged with `{ githubRepo, resolvedDirectory,
committed, pushed }`).

**Frontend.** `api.ts`: extended `gitApi` with `diff(id)` / `commitPush(id, message)` and added
`GitDiff` / `CommitPushResult` types. New `components/git-tools.tsx` (`GitTools`) — status line,
lazy "View changes" colored unified-diff viewer + untracked list + Refresh, commit-message
textarea + single primary "Commit & push" (disabled when empty / `!dirty` / pending), and Pull
latest; routes a no-checkout project to Overview → This machine. Wired into
`project-settings.tsx`: `'git'` added to `SettingsTab`, a "Git" tab button after Overview, and a
render block.

**Docs.** PRODUCT.md (Git tab capability), PRODUCT_ZOOMED.md (everyday-git section: diff scope,
untracked-content limitation, partial-outcome/identity behavior, busy guard), ENGINEERING.md
(new git-ops functions + endpoints + Git tab frontend), ENGINEERING_ZOOMED.md (new "Git tab —
diff / commit & push (T-087)" subsection with internals and the no-busy-guard-on-diff /
shared-`gitBusy`-on-commit detail).

**Decisions/notes.** No tests written (QA agent verifies the `## QA Flows`). `tsc --noEmit`
clean across all packages. API suite 106/107 — the one failure (`transcribe.test.ts` "locked
when OPENAI_API_KEY is unset") is **pre-existing and environmental** (reproduces with these
changes stashed; this shell has `OPENAI_API_KEY` set, which the self-secrets fallback resolves),
unrelated to T-087.
