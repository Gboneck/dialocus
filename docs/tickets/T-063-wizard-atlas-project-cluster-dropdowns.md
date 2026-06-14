# T-063: Choose Atlas project + cluster inline in the bootstrap wizard

## Goal

Today the wizard only auto-mints `MONGO_URI` if the Atlas **project id** and **cluster
name** were set ahead of time in Global Settings (`atlasProjectId` /
`atlasClusterName`); otherwise the review step shows "Not configured — the database
step is skipped and you'll paste a MONGO_URI." Being logged into the `atlas` CLI isn't
enough — the wizard doesn't know *which* project/cluster to use.

Let the user pick the Atlas **project** and **cluster** from **dropdowns inside the
wizard's review step**, populated live from the `atlas` CLI — exactly like the GCP
billing-account select already works. This removes the separate Global-Settings
prerequisite for auto-minting `MONGO_URI`.

## Work

This mirrors the existing billing-account pattern end to end: `listBillingAccounts`
(`provisioning/gcloud.ts`) → `GET /api/provisioning/gcp/billing-accounts`
(`routes/provisioning.ts`) → `provisioningApi.billingAccounts` (`api.ts`) → a `<select>`
in `review-step.tsx`. Build the Atlas equivalents the same way.

### Backend — list primitives + endpoints

In `packages/api/src/provisioning/atlas.ts`, add two read-only primitives. Follow the
module's existing contracts (CLAUDE.md): **never throw on CLI failure** (return
`{ ok: false, error }`), and split the JSON parse into a **pure function** for unit
tests (as `parseClusterSrvHost` / `dbUserExists` already do).

- `listAtlasProjects()` — runs `atlas projects list --output json`. Real shape
  (verified): `{ results: [{ id, name, orgId, clusterCount }] }`. Return
  `{ ok: true, projects: [{ id, name }] }` (id is the Atlas project id, name is the
  display label) or `{ ok: false, error }`.
- `listAtlasClusters({ projectId })` — runs
  `atlas clusters list --projectId <projectId> --output json`. Real shape (verified):
  `{ results: [{ name, id, connectionStrings: { standardSrv }, ... }] }`. Return
  `{ ok: true, clusters: [{ name }] }` or `{ ok: false, error }`. The cluster **name**
  is what `clusterName` needs.

Expose them in `packages/api/src/routes/provisioning.ts` next to the billing-accounts
route:
- `GET /api/provisioning/atlas/projects` → `listAtlasProjects()`
- `GET /api/provisioning/atlas/clusters?projectId=<id>` → parse `projectId` with Zod,
  `listAtlasClusters({ projectId })`.

Keep the `{ ok, ... } | { ok: false, error }` envelope so the UI can distinguish "atlas
not authed / call failed" from "authed but zero projects" — the review step already
branches on `billingQuery.data.ok` and should branch the same way here.

### Frontend — dependent dropdowns in the review step

In `packages/app/src/api.ts`, add `provisioningApi.atlasProjects()` and
`provisioningApi.atlasClusters(projectId)` (mirror `billingAccounts`).

In `packages/app/src/components/bootstrap/review-step.tsx`, replace the **read-only
Atlas block** (`review-step.tsx:101-127`) with two dependent selects:

- **Atlas project** `<select>` — options from `useQuery(['atlas-projects'], …)`. Value =
  project id, label = `name (id)`. On change, set `params.atlasProjectId` in the wizard
  draft store and **clear** `params.clusterName` (the old cluster belongs to the old
  project).
- **Atlas cluster** `<select>` — options from a **dependent** query
  `useQuery(['atlas-clusters', atlasProjectId], …, { enabled: !!atlasProjectId })`.
  Value/label = cluster `name`. On change, set `params.clusterName`.
- **Pre-selection:** if derive returned `atlasProjectId` / `clusterName` from global
  config, pre-select them so the existing one-time-config flow still works as a default.
- **Optional, not required:** leaving Atlas unselected is allowed — `provisionMongo`
  skips and the user pastes `MONGO_URI` later (current behavior). Show that same
  "database step skipped — you'll paste a MONGO_URI" hint when nothing is selected.
- **Fallbacks:** if `atlasProjects` returns `{ ok: false }` (atlas not authed / errored),
  don't render dropdowns — show the existing not-configured message with the message
  from the API. Loading and error states per FRONTEND.md ("every action has feedback").

The bootstrap run already accepts `atlasProjectId` / `clusterName` in
`BootstrapParamsSchema` (T-059) and `provisionMongo` already consumes them, so **no
orchestration change is needed** — the values simply now come from the dropdowns
instead of only global config.

### Global Settings

Leave the Global-Settings Atlas fields in place as an **optional default** (they
pre-select the dropdowns). Update the helper copy there to note that project/cluster
can now also be chosen per-project in the wizard, so it's no longer a required
prerequisite. (Don't remove the fields — they're still a convenient default.)

### Testing

- Pure parsers for `listAtlasProjects` / `listAtlasClusters`: feed the real captured
  JSON (`{ results: [{ id, name }] }` and the clusters `{ results: [{ name, … }] }`),
  assert the mapped `{ id, name }` / `{ name }`; empty `results` → `[]`; CLI failure
  (non-zero) → `{ ok: false, error }`; malformed JSON → `{ ok: false }`. No live CLI
  (inject `run`), consistent with the other atlas tests.
- Frontend: the cluster select is disabled until a project is chosen; selecting a
  project then a cluster sets both params; switching projects clears the cluster.

Run `pnpm --filter @dialocus/api test`. Per STANDARDS, visually verify the review step
(both selects, loading, not-authed fallback) at mobile + desktop.

### Non-goals

- Don't change `provisionMongo`, `ensureAtlasDbUser`, or `composeMongoUri` — only add
  the two list primitives + the UI. (Note for later: the clusters list already returns
  `connectionStrings.standardSrv`, which could let `composeMongoUri` skip its separate
  `atlas clusters describe` call — out of scope here.)
- Don't make Atlas required; the paste-`MONGO_URI` fallback stays.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

At minimum: note that the wizard can now select the Atlas project + cluster inline
(populated from the `atlas` CLI), so pre-setting them in Global Settings is an optional
default rather than a prerequisite for auto-minting `MONGO_URI`. Document the two new
`provisioning/atlas` list primitives + endpoints in ENGINEERING_ZOOMED.md alongside the
billing-accounts one.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- On the review step, when the `atlas` CLI is authenticated, an Atlas **project**
  dropdown lists the user's projects; choosing one enables a **cluster** dropdown listing
  that project's clusters.
- Selecting a project and cluster makes the wizard use them (no "you'll paste a
  MONGO_URI" message); leaving them unselected keeps the skip-and-paste fallback.
- Switching the selected project resets the cluster choice.
- When the `atlas` CLI is not authenticated, the review step shows the not-configured /
  paste-MONGO_URI message instead of empty dropdowns.

## Changes

**Built.** The bootstrap wizard's Review step now selects the Atlas project + cluster
from two dependent dropdowns populated live from the `atlas` CLI, mirroring the
billing-account pattern end to end. This removes the Global-Settings prerequisite for
auto-minting `MONGO_URI` — those fields stay as an optional default that pre-selects the
dropdowns.

- `packages/api/src/provisioning/atlas.ts` — added read-only `listAtlasProjects()` /
  `listAtlasClusters({ projectId })` + their pure parsers `parseAtlasProjects` /
  `parseAtlasClusters` (`{ results: [...] }` → `{ id, name }` / `{ name }`). Never throw;
  `{ ok, ... } | { ok: false, error }` envelope.
- `packages/api/src/routes/provisioning.ts` — `GET /api/provisioning/atlas/projects` and
  `GET /api/provisioning/atlas/clusters?projectId=<id>` (Zod-parsed).
- `packages/app/src/api.ts` — `provisioningApi.atlasProjects()` /
  `atlasClusters(projectId)` + `AtlasProject`/`AtlasCluster` types.
- `packages/app/src/components/bootstrap/review-step.tsx` — replaced the read-only Atlas
  block with dependent project/cluster `<select>`s (cluster disabled until a project is
  chosen; switching project clears the cluster; pre-selects from derive; not-authed →
  skip-and-paste message; optional hint when unselected).
- `packages/app/src/components/global-settings.tsx` — updated the Bootstrap helper copy
  to note Atlas can be picked per-project in the wizard.
- `packages/api/src/provisioning/provisioning.test.ts` — pure parser + injected-`run`
  tests for both list primitives (real captured JSON, empty results, CLI failure,
  malformed). `pnpm --filter @dialocus/api test` → 43/43.
- Docs: PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING_ZOOMED.md, and the two module
  CLAUDE.md files updated; no orchestration change (T-059 `provisionMongo` already
  consumes `atlasProjectId`/`clusterName`).

**No-change decisions.** ENGINEERING.md (overview unchanged — provisioning module and
endpoint surface already described at the right altitude; the new read-only pickers are a
zoomed detail). Did not touch `provisionMongo` / `ensureAtlasDbUser` / `composeMongoUri`
(non-goal).
