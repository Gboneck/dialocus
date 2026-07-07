# components/bootstrap/

**Purpose:** The New-project wizard (T-060) — the UI that turns a project name
into a fully provisioned, deploy-ready project. A modal with four steps that
consumes the T-058 provisioning endpoints and the T-059 run orchestration. UI
only: no provisioning/orchestration logic lives here.

## Key files

- `bootstrap-wizard.tsx` — the modal shell + step indicator. Renders the active
  step; once a run has started (`runProjectId` set) it forces the progress view.
- `store.ts` — Zustand draft store. Holds the pre-run form (name, params,
  accounts, secrets) and `runProjectId`. Persisted to localStorage **except
  secret values**.
- `account-selection.ts` — pure identity-pick logic (T-098): which host login
  each CLI provisions as. Defaulting rules, the firebase-follows-gcloud rule,
  per-login gh scope lookup, and the merge of picks into `params` as the T-097
  identity fields. Tested in `account-selection.test.ts` with canned
  `AuthStatus` fixtures.
- `cli-gate-step.tsx` — step 0: project name + CLI login gate
  (`GET /api/provisioning/auth`, Re-check), derives params on Next. A CLI with
  more than one host login gets an account dropdown in its row.
- `review-step.tsx` — step 1: editable derived params + billing-account select +
  dependent Atlas project/cluster selects (live from the `atlas` CLI; optional —
  leaving them empty skips the DB step and pastes `MONGO_URI`). Billing/Atlas
  queries are keyed by the chosen gcloud account / atlas profile; a read-only
  "Created as" list confirms the identities.
- `secrets-step.tsx` — step 2: masked ANTHROPIC/OPENAI/RESEND inputs.
- `progress-step.tsx` — step 3: final confirm → start the run, then poll
  `GET /api/bootstrap/:projectId` and render steps with abort/resume/teardown.
- `field.tsx` — shared `LabeledInput`, `INPUT_CLASS`, `WizardFooter`.

## Patterns

- **Server state via React Query; draft via Zustand** (FRONTEND.md). CLI auth,
  billing accounts, derive result, and the run are queries; the multi-step form
  is the only Zustand state.
- **The run is the source of truth once started.** `progress-step` polls and
  drives abort/resume/teardown; mutations write the returned run back into the
  query cache (`setQueryData(['bootstrap', projectId], run)`).
- **Polling cadence** mirrors the deploy dashboard: 1.5s while `status` is
  `running`, off otherwise (paused/aborted/failed/completed only change on a
  user action).
- **Native controls, not a shadcn input set.** The app uses native
  `<input>`/`<select>` + Tailwind throughout; only `Dialog` is a Radix component.
  We match that — natives are accessible platform controls, not hand-rolled.

## Gotchas

- **Secrets never persist.** The store's `partialize` drops `secrets`. After a
  page reload mid-run, resume relies on the server's in-memory secret map; we
  re-send draft secrets only if they're still in memory.
- **Re-derive guard:** Next from step 0 re-derives only when the name changed, so
  edits on the review step survive a Back/Next. Because of this, `setAccounts`
  re-stamps the identity fields onto existing `params` itself — a pick changed
  after derive would otherwise never reach the run-start POST.
- **Identity defaults never clobber a pick:** `withDefaultAccounts` only fills
  unset (or host-vanished) picks and returns the same reference when settled —
  the cli-gate effect relies on that to not loop. The gh `workflow`-scope gate
  reads the SELECTED login's scopes from `accountDetails` (scopes are per
  login); the remediation hint prepends `gh auth switch --user <login> && ` when
  the selected login isn't the active one, since refresh only acts on the
  active login.
- `DialogContent` takes `sizeClassName` (default `max-w-md`) — the wizard widens
  it to `max-w-2xl max-h-[85vh] overflow-y-auto`. The teardown-confirm is a
  nested `Dialog` at the default width.
- Provisioning needs authed CLIs + real cloud access — the full round-trip is
  verified manually; the UI states/gating are verifiable by driving run state.

## Status

Stable. Entry point is `project-sidebar.tsx` ("New project" button → `openWizard`).
