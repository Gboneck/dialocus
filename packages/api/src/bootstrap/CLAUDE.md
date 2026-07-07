# bootstrap/

**Purpose:** The resumable bootstrap **run** — a persisted, ordered state machine
that takes a project from nothing-on-disk to fully-wired-and-deploy-ready. It
sequences the local scaffolding steps and the T-058 provisioning primitives into
one run that can be aborted, resumed, and torn down per-resource. This is the
orchestration layer; the wizard UI is T-060.

## Key files

- `derive.ts` — **pure** param derivation: `slug(name)` + `deriveBootstrapParams`
  (one name → directory, GCP/Firebase/hosting ids, `-api` service, repo, db). The
  random uniqueness suffix is passed in, so everything here is unit-testable.
- `steps.ts` — the ordered `STEP_DEFS` and their handlers. Each handler is
  idempotent and returns a `StepResult` (`succeeded` | `skipped` | `failed`); it
  does its one thing and never touches run state or persistence.
- `runner.ts` — the sequencer (`executeRun`) + lifecycle (`start`/`resume`/`abort`/
  `teardown`). Persists after every transition, starts at the first non-succeeded
  step, halts on first failure or abort. Owns the in-memory `activeRuns` (one
  AbortController per project) and `pendingManualSecrets` maps.
- `effects.ts` — `BootstrapEffects`, the injectable set of leaf side effects
  (fs/git, the reused route functions, secrets store, Mongo, the T-058
  primitives). `buildBootstrapEffects({ signal })` wires the reals and threads the
  run's abort signal into every CLI; tests inject fakes.
- `teardown.ts` — maps a step's `createdResource.kind` to the matching T-058
  `delete*` primitive. The only destructive path; never automatic.

The HTTP surface is `routes/bootstrap.ts` (registered in `index.ts`):
`POST /api/provisioning/derive`, `POST /api/bootstrap`, `GET|abort|resume|teardown
/api/bootstrap/:projectId`.

## Contracts

1. **Idempotent steps.** Resume re-enters at the first non-`succeeded`/`skipped`
   step; `succeeded`/`skipped` steps are not re-run. Local steps guard on
   filesystem/git state; cloud steps lean on T-058's check-then-create.
2. **Persist every transition.** Mirrors the QA runner's status-file discipline —
   the `bootstrap_runs` doc is updated on every step status change so a poller sees
   a faithful picture and a crash is resumable.
3. **No secret leakage.** Minted/collected secret VALUES go to `secrets-store.ts`
   (`MONGO_URI`/`GCP_SA_KEY` → prod env; app API keys → shared). They are NEVER in
   the run record, a `detail`/`error`, or logs. Manual secrets live only in the
   in-memory `pendingManualSecrets` map for the run's lifetime.
4. **Reuse, don't reimplement.** `syncDocs` → `syncProject` (routes/sync), 
   `scaffoldDeploy` → `scaffoldDeployFiles` (routes/deploy), `pushSecrets` →
   `pushSecretsToGithub` (routes/secrets), provisioning → T-058. New code is only
   the run model, the sequencer, derive, and abort/resume/teardown.
5. **Teardown is explicit + per-resource.** No auto-rollback. A torn-down step
   flips back to `pending` so a later resume recreates it.
6. **Identities ride the params (T-097).** `params` optionally carries
   `gcloudAccount`/`firebaseAccount`/`githubAccount`/`atlasProfile` — which host
   login each CLI provisions as. Step handlers thread them into every primitive
   (`account:`/`profile:`; `pushSecrets` → `githubAccount`), `createProjectRecord`
   copies them onto the project doc (conditionally spread — never as `undefined`,
   see the Mongo-null gotcha), and teardown replays them from the run's persisted
   params (a resource created as one account may be invisible to the active
   login). gh identity works via a `GH_TOKEN` env resolved per invocation, not a
   flag (see `../provisioning/CLAUDE.md`); the host's global active login is
   never switched.

## Testability

`executeRun` is the seam: tests create a run against **real Mongo** (STANDARDS:
don't mock the DB) and drive `executeRun` with a fully **faked** `BootstrapEffects`
(no live CLI / filesystem). `derive.ts` is pure. See `bootstrap.test.ts`. Run with
`pnpm --filter @dialocus/api test`.

## Gotchas

- Abort is cooperative at the **step boundary**: the route flips the run to
  `aborted` in Mongo and aborts the run's signal (SIGTERM to any in-flight child via
  the signal-aware `run` in `cli.ts`); `executeRun` checks the persisted status
  before and after each step and stops, leaving the interrupted step `pending`.
- Clearing an optional step field uses `delete` (not `= undefined`): Mongo stores
  `undefined` as `null`, which would fail the optional-field schema on a strict read.
- `provisionMongo` is the only step that **skips** (never fails) when its infra is
  unusable — no Atlas config or an Atlas CLI error → `skipped` with a detail telling
  the user to paste `MONGO_URI` (prod) in the Secrets tab. The run still completes.

## Status

Stable backend orchestration; API-driven (no UI until T-060).
