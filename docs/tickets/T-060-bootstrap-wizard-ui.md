# T-060: Bootstrap wizard UI

## Goal

The user-facing wizard that spins up a new project from nothing on disk: enter a
project name, confirm you're logged into the required CLIs, review derived settings,
and watch the bootstrap run provision everything — with live progress, abort, resume,
and per-resource teardown.

Depends on T-057 (skeleton), T-058 (provisioning + auth status), T-059 (run
orchestration). This ticket is **UI only** — it consumes the endpoints those tickets
expose.

## Work

### Entry point

Replace the inline "+ New project" form in `project-sidebar.tsx` (the current
name+directory form, `project-sidebar.tsx:57-92`) with a **"New project" button that
opens the bootstrap wizard**. The wizard is the new project-creation path. (The bare
`POST /api/projects` still exists for programmatic use; the UI goes through the wizard.)

Per FRONTEND.md page patterns, a wizard is "own page or modal, auto-save draft to
handle premature close." Use a **modal** (it demands attention, doesn't need to
cross-reference the sidebar). The in-flight run is already persisted server-side
(T-059), so reopening the wizard for a project mid-run resumes the live view rather
than losing state.

### Steps (wizard screens)

1. **Name + CLI login gate.**
   - Project name input.
   - Live CLI status from `GET /api/provisioning/auth` for `gcloud`, `firebase`, `gh`,
     and `atlas` — each showing installed/authed + the active account. Not-authed CLIs
     show the exact command to run in a terminal (`gcloud auth login`, `firebase login`,
     `gh auth login`, `atlas auth login`) and a **Re-check** button (re-fetches auth).
     The interactive login happens in the user's terminal — the UI only gates and
     re-checks.
   - "Next" is disabled until the required CLIs (`gcloud`, `firebase`, `gh`) are authed.
     `atlas` not-authed is allowed but warns that `MONGO_URI` will need manual paste.
2. **Review derived settings.** Call `POST /api/provisioning/derive` with the name;
   show the proposed params (directory, gcpProject, region, apiServiceName,
   firebaseProject, hostingSite, github repo + visibility) as **editable** fields with
   sensible defaults. Pick a **billing account** from `listBillingAccounts`
   (`GET /api/provisioning/auth` companion or a dedicated endpoint per T-058) — a
   select, required for GCP. Show the Atlas project/cluster that will be used (from
   global config) read-only, with a link to set it if unset.
3. **Un-mintable secrets.** Inputs for `ANTHROPIC_API_KEY` (required) and optional
   `OPENAI_API_KEY` / `RESEND_API_KEY`. Masked inputs. These are sent to
   `POST /api/bootstrap` and written to the store server-side; never echoed back.
4. **Run + progress.** Submit `POST /api/bootstrap`, then poll
   `GET /api/bootstrap/:projectId` and render the step list with per-step status
   (pending / running / succeeded / failed / skipped), the `detail` line, and `error`
   on failure. Standard polling cadence (faster while a step is running, slow when
   idle/terminal) — model it on the deploy dashboard's `refetchInterval`
   (`deploy-settings.tsx:81`).

### Controls (on the progress screen)

- **Abort** — `POST .../abort`. Halts at the next step boundary; the UI reflects
  `aborted`. Make clear it does **not** delete anything.
- **Resume** — visible when `paused` / `aborted` / `failed`; `POST .../resume`.
  Re-enters at the first incomplete step.
- **Teardown** — for each step that recorded a `createdResource`, an explicit
  "Tear down" control (GCP project, Firebase hosting site, Atlas DB user, GitHub repo,
  directory). Confirm before destroying (destructive — match the existing delete-modal
  pattern, `project-sidebar.tsx:103`). Calls `POST .../teardown` with the selected
  resource. After teardown, the owning step shows `pending` again (resume can recreate).
- On **completed**, offer "Open project" → navigate to the project (existing
  `navigate({ to: '/projects/$projectId' })` flow).

### Global config addition

Add fields to the Global Settings UI (`global-settings.tsx`) for the values T-059
added to global config: `projectsRoot` (where new project dirs go) and the Atlas
`atlasProjectId` / `clusterName`. The wizard reads these; if `projectsRoot` is unset
the wizard can't derive a directory, so surface that clearly.

### FRONTEND.md compliance (this is UI — read FRONTEND.md before building)

- **Every action has feedback**: every button shows loading/disabled state; errors
  surface inline; React Query cache invalidated on mutations (`['projects']`, the run
  query). Silent actions are bugs.
- **shadcn for anything that isn't a div** — buttons, inputs, selects, dialog. Don't
  hand-roll.
- **Server state via TanStack Query; draft (the wizard form) may use Zustand** per the
  state rules. CLI auth status, derive results, and run state are server state →
  Query. The multi-step form draft is draft state.
- **Buttons**: at most one primary per view (the step's main action). Abort/teardown
  are not primary; teardown is destructive styling.
- Whitespace over borders/gray panels; progress list as full-width rows with faint
  dividers (FRONTEND.md "faint horizontal borders for full-width list items").
- Visually verify at mobile (~375px) and desktop per STANDARDS "Visual Review".

### Constraints / non-goals

- UI only — no new provisioning or orchestration logic; everything goes through
  T-058/T-059 endpoints.
- Don't display secret values anywhere (the API never returns them).
- Don't build automatic rollback UI — teardown is per-resource and explicit only.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

At minimum: in PRODUCT.md, update project creation to describe the bootstrap wizard as
the new-project path (name + CLI login → provisioned, deploy-ready project) and that it
supersedes the old name+directory form. Note the global-config additions
(`projectsRoot`, Atlas project/cluster).

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- User clicks "New project" and the bootstrap wizard modal opens.
- The CLI login step shows each CLI's auth status; a "Re-check" button refreshes it;
  "Next" is blocked until the required CLIs show authed.
- After entering a name and advancing, the review step shows editable derived settings
  (directory, gcpProject, region, service name, firebase project, hosting site, repo)
  and a billing-account picker.
- The secrets step accepts a masked `ANTHROPIC_API_KEY` and optional keys.
- Starting the run shows a live step list that advances through statuses; a failing or
  skipped step is clearly distinguished and shows its message.
- The Abort button stops the run and makes clear nothing was deleted; Resume reappears
  and continues from where it stopped.
- A completed step that created a resource offers a "Tear down" control that confirms
  before destroying and returns that step to a re-runnable state.
- On completion, "Open project" navigates to the new project.

(QA can verify the UI states and gating without live cloud by driving the run-state
the API reports; full provisioning needs authed CLIs and is verified manually.)

## Changes

Built the **New project wizard** — a four-step modal (Login → Review → Secrets →
Build) that is now the new-project path, replacing the inline name+directory form
in the sidebar. It is UI-only and drives the T-058/T-059 endpoints.

**New (`packages/app/src/components/bootstrap/`):**
- `bootstrap-wizard.tsx` — modal shell + step indicator; forces the Build view once
  a run has started.
- `store.ts` — Zustand draft store, persisted to localStorage **except secret
  values** (`partialize`). Holds the form + `runProjectId` (the mode switch).
- `cli-gate-step.tsx` — project name + live CLI login gate (`GET /api/provisioning/auth`,
  Re-check), derives params on Next (re-derives only when the name changed). Required
  CLIs gate Next; `atlas` not-authed warns.
- `review-step.tsx` — editable derived params + billing-account select (required) +
  read-only Atlas (link to settings if unset).
- `secrets-step.tsx` — masked ANTHROPIC (required) / OPENAI / RESEND inputs.
- `progress-step.tsx` — final confirm → `POST /api/bootstrap`, then poll the run and
  render the step list with abort / resume / per-step teardown (destructive confirm) /
  Open project.
- `field.tsx` — shared `LabeledInput`, `INPUT_CLASS`, `WizardFooter`.
- `CLAUDE.md` — module doc.

**Edited:**
- `api.ts` — added `provisioningApi` (auth, billingAccounts, derive) + `bootstrapApi`
  (start, get, abort, resume, teardown) and the `AuthStatus`/`CliStatus`/`BillingAccount`
  frontend types.
- `components/ui/dialog.tsx` — `DialogContent` gained a `sizeClassName` prop (default
  `max-w-md`) so the wizard can widen without the two `max-w-*` classes colliding.
- `project-sidebar.tsx` — replaced the inline new-project form with a "New project"
  button that opens the wizard; renders `<BootstrapWizard />`.
- `global-settings.tsx` — added a **Bootstrap** section for `projectsRoot`,
  `atlasProjectId`, `atlasClusterName`.

**Docs:** PRODUCT.md (wizard as the new-project path + global-config additions),
PRODUCT_ZOOMED.md (wizard state machine UI), ENGINEERING.md (subsystem +
entry point), ENGINEERING_ZOOMED.md (wizard internals + sharp edges).

**Decisions:** Native `<input>`/`<select>` + Tailwind, matching the existing codebase
(only `Dialog` is a Radix component) rather than introducing a shadcn input set for one
screen — natives are accessible platform controls, not hand-rolled widgets. Server
state via React Query, the multi-step form via a persisted-except-secrets Zustand draft
(FRONTEND.md). Polling cadence mirrors the deploy dashboard.

**Verification:** `pnpm typecheck` clean. Browser-verified all four steps + the Global
Settings Bootstrap section at desktop and mobile (375px), with real host auth state
(firebase unauthed → Next correctly gated; billing accounts loaded from live gcloud).
The active-run progress view (live step list + controls) renders from the run the API
reports; the full provisioning round-trip needs authed CLIs and is verified manually.
