# T-098: Bootstrap wizard account pickers

## Goal
When the host is logged into multiple gcloud / firebase / gh accounts (or has
multiple atlas profiles), the bootstrap wizard lets the user choose which
identity each CLI runs as for the new project. Builds on T-097 (backend
identity plumbing + `accounts` in the auth probe). With a single account per
CLI, the wizard looks and behaves exactly as today.

## Work

### 1. Wizard store — `packages/app/src/components/bootstrap/store.ts`
Add an identity draft to `BootstrapWizardState`:
`accounts: { gcloud?: string; firebase?: string; github?: string; atlasProfile?: string }`
plus a `setAccount` action. Include `accounts` in `partialize` (identities are
non-secret). When `derive` returns and `setParams` runs, merge the picks into
`params` as `gcloudAccount` / `firebaseAccount` / `githubAccount` /
`atlasProfile` (the T-097 `BootstrapParams` fields) — the run-start POST then
carries them with no route change. `reset` clears them.

### 2. API client — `packages/app/src/api.ts`
- Extend the `AuthStatus` types with T-097's `accounts: string[]` (and gh's
  `accountDetails: { login, active, scopes, hasWorkflowScope }[]`).
- `provisioningApi.billingAccounts(account?)` →
  `GET /api/provisioning/gcp/billing-accounts?account=`.
- `provisioningApi.atlasProjects(profile?)` / `atlasClusters(projectId, profile?)`
  → thread `profile`.

### 3. CLI gate step — `packages/app/src/components/bootstrap/cli-gate-step.tsx`
Per `CliRow`: when the CLI reports more than one identity, replace the static
account label with a shadcn Select bound to the store's `accounts` draft. With
exactly one identity, keep the static label (and treat it as the selection).
Defaults, applied once when the auth query resolves (don't clobber an explicit
user pick on refetch):
- **gcloud** → the ACTIVE account.
- **firebase** → the chosen gcloud email if it appears in firebase's account
  list, else firebase's active/first account. If the user changes the gcloud
  pick and the firebase pick was never touched by hand, follow it (same
  Google identity is the common case); a hand-picked firebase account is never
  overridden.
- **gh** → the active login. The existing `workflow`-scope gate must evaluate
  the *selected* account's `hasWorkflowScope` (from `accountDetails`), not the
  active account's. When the selected account lacks the scope, the remediation
  hint must reflect that refresh applies to the active account:
  `gh auth switch --user <login> && gh auth refresh -h github.com -s workflow`.
- **atlas** → the active/default profile.

Selection changes are instant local state (Zustand) — no spinner needed — but
downstream queries keyed on them will refetch (below), and their loading states
provide the feedback.

### 4. Review step — `packages/app/src/components/bootstrap/review-step.tsx`
- Billing accounts query becomes keyed and parameterized by the chosen gcloud
  account: `queryKey: ['billing-accounts', gcloudAccount]`,
  `provisioningApi.billingAccounts(gcloudAccount)`. A previously selected
  `billingAccountId` that no longer exists in the refetched list must be
  cleared (the picker is required, so the user re-picks).
- Atlas project/cluster queries likewise keyed and parameterized by
  `atlasProfile`.
- Show the chosen identities read-only in the review list (label per CLI) so
  the user confirms who the project will be created as.

### 5. Visual verification
Per STANDARDS.md: verify in the browser at mobile (~375px) and desktop widths —
single-account (no dropdowns, unchanged layout) and multi-account (dropdowns
render inside the CLI rows without breaking the row layout).

Note: exercising the multi-account UI requires the host to actually have a
second login (`gcloud auth login`, `firebase login:add`, `gh auth login`,
`atlas config init`). Do NOT add or remove host logins yourself; if only one
account exists, verify the single-account rendering and cover the
multi-account branch with component/hook tests fed a canned `AuthStatus`.

### 6. Tests
Logic lives in hooks per STANDARDS: test the defaulting rules (gcloud→active;
firebase follows gcloud until hand-picked; selected-account scope gating) with
canned `AuthStatus` fixtures, and that derive→setParams merges the picks into
`params`.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- User opens the New Project wizard; each CLI row shows the logged-in account.
  If the host has multiple accounts for a CLI, the row shows a dropdown
  defaulting to the active account; picking a different gcloud account updates
  the firebase dropdown to match (when that email is also a firebase login).
- With a gcloud account picked, the Review step's billing-account dropdown
  lists that account's billing accounts and re-fetches when the account pick
  changes.
- The Review step displays which accounts the project will be created under.
- With a single account per CLI, the wizard looks and flows exactly as before.

## Changes

**Code**
- `packages/app/src/components/bootstrap/account-selection.ts` (new) — pure
  identity-pick logic: `AccountSelections` (the four picks +
  `firebaseHandPicked`), `withDefaultAccounts` (fills unset/stale picks:
  gcloud → active, firebase follows gcloud, gh → active login, atlas →
  active/first profile; same-reference no-op when settled), `withAccountPick`
  (gcloud pick drags an untouched firebase pick along; a firebase pick marks
  itself hand-picked), `firebaseAccountFor`, `selectedGhAccount` (per-login
  scope lookup), `mergeAccountsIntoParams` (stamps picks onto `params` as the
  T-097 identity fields; unset picks serialize away).
- `packages/app/src/components/bootstrap/store.ts` — `accounts` draft +
  `setAccounts` (also re-stamps `params`, since the re-derive guard means a
  post-derive pick change never re-runs `setParams`); `setParams` merges picks;
  `accounts` persisted (non-secret); `reset` clears.
- `packages/app/src/components/bootstrap/cli-gate-step.tsx` — per-row account
  `<select>` when a CLI reports >1 login (native select per the module's
  controls pattern — the app has no shadcn select; only Dialog is Radix);
  single-login rows keep the static label, now rendered from the pick so atlas
  (profiles carry no active marker) shows its profile. Defaults applied via
  effect when the auth probe resolves. The gh scope gate + `requiredReady`
  evaluate the SELECTED login's scopes from `accountDetails`; remediation hint
  prepends `gh auth switch --user <login> && ` when the selected login isn't
  active.
- `packages/app/src/components/bootstrap/review-step.tsx` — billing query keyed
  `['billing-accounts', gcloudAccount]` and parameterized; Atlas project/cluster
  queries keyed by `atlasProfile`; effects clear a selected
  `billingAccountId` / `atlasProjectId` (+cluster) missing from a refetched
  list; read-only "Created as" identity summary.
- `packages/app/src/api.ts` — `CliStatus.accounts`, `GhAccount` +
  `GhStatus.accountDetails` mirrors; `billingAccounts(account?)`,
  `atlasProjects(profile?)`, `atlasClusters(projectId, profile?)`.

**Tests** — `account-selection.test.ts` (11 node:test cases, canned
`AuthStatus` fixtures): every defaulting rule, refetch-never-clobbers +
same-reference no-op, stale-pick replacement, firebase follow/hand-pick rules,
selected-login scope gating, merge-into-params, absent-stays-absent (JSON
round-trip).

**Docs** — PRODUCT.md (wizard sentence: identity dropdowns, billing per chosen
account), PRODUCT_ZOOMED.md (login-gate paragraph: full picker/defaulting/scope
rules; derived-params paragraph: identity-keyed lists + stale-pick clearing),
ENGINEERING.md (wizard bullet: account-selection module), ENGINEERING_ZOOMED.md
(auth.ts gh-gate sentence; Wizard UI file list + a T-098 sharp-edge bullet),
`components/bootstrap/CLAUDE.md` (key files, patterns, gotchas).

**Verified** — `pnpm -r exec tsc --noEmit` clean; app tests 21/21; browser at
1280px and 375px on this host (3 gcloud / 2 firebase logins live): dropdowns
render in-row without breaking layout, firebase follows the gcloud pick until
hand-picked, billing list refetches per pick (`?account=` observed, including a
real per-account gcloud error for an expired login), "Created as" renders, no
console errors. Single-login rows (gh, atlas) keep the static-label layout.
