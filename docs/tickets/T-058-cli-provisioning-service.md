# T-058: CLI provisioning service (backend)

## Goal

Build the backend primitives the bootstrap wizard needs to **provision real cloud
infrastructure via the CLIs** — checking login state and creating per-project
resources in GCP, Firebase, MongoDB Atlas, and GitHub. This is the highest-blast-radius
part of the bootstrap feature (it creates and can delete cloud projects), so it is
isolated in its own ticket to be reviewed hard and tested in isolation.

This ticket delivers **provisioning primitives + auth-status checks only** — no run
state machine, no orchestration, no UI. T-059 sequences these into a resumable run.

Each primitive is a pure-ish function: named arguments, structured return, **never
throws for an expected CLI failure** (returns `{ ok, ... , error }` instead, matching
the `run()` helper pattern in `routes/deploy.ts:65`). Every create operation is
**idempotent** — it checks existence first and treats "already exists" as success,
because T-059 will re-invoke it on resume.

## Work

Create a provisioning module group, one file per CLI, under
`packages/api/src/provisioning/`:

- `cli.ts` — the shared `run({ cmd, args, cwd?, input? })` child-process helper
  (lift the existing one from `routes/deploy.ts` / `routes/secrets.ts` so all three
  share it; secret/key values pass via stdin, never argv — see `runGh` in
  `routes/secrets.ts:52`).
- `auth.ts` — login-status checks (read-only) for each CLI.
- `gcloud.ts`, `firebase.ts`, `atlas.ts`, `github.ts` — provisioning + teardown
  primitives per platform.
- `CLAUDE.md` — module purpose, the idempotency contract, the "never throws on
  expected failure" rule, and which host CLIs must be installed/authed.

Expose a thin set of API routes (`routes/provisioning.ts`, registered in
`packages/api/src/index.ts` next to `registerDeployRoutes`) so the wizard and a
human can call these. Keep routes thin; logic lives in the module.

### 1. Auth status (`auth.ts` + `GET /api/provisioning/auth`)

Return, for each CLI, whether it is installed and authenticated, plus the active
account/identity for display:

| CLI | Installed check | Authed check + identity |
|---|---|---|
| `gcloud` | binary resolves | `gcloud auth list --format=json` → active account |
| `firebase` | binary resolves | `firebase login:list` (or `--json`) → account |
| `gh` | binary resolves | `gh auth status` exit 0 → login |
| `atlas` | binary resolves | `atlas auth whoami` (or config) → user/org |

Shape: `{ gcloud: { installed, authed, account? }, firebase: {...}, gh: {...}, atlas: {...} }`.
Interactive logins (`gcloud auth login`, etc.) happen in the user's terminal, **not**
from the API. This endpoint is how the UI gates the wizard and how the user re-checks
after logging in.

### 2. GCP (`gcloud.ts`)

- `ensureGcpProject({ projectId, name, billingAccountId })` —
  `gcloud projects describe` first; if absent, `gcloud projects create <projectId>
  --name <name>`. Then link billing: `gcloud billing projects link <projectId>
  --billing-account <billingAccountId>`. Then enable required APIs:
  `gcloud services enable run.googleapis.com cloudbuild.googleapis.com
  artifactregistry.googleapis.com firebase.googleapis.com --project <projectId>`.
  GCP project ids are globally unique and immutable — the caller (T-059) owns
  deriving a unique id; this function takes it as given.
- `listBillingAccounts()` — `gcloud billing accounts list --format=json` (open + name),
  so the wizard can present a picker. Read-only.
- `createServiceAccountKey({ projectId, serviceAccountId })` — ensure the SA exists
  (`gcloud iam service-accounts describe` then `create`), grant the roles CI needs to
  deploy (Cloud Run admin, Service Account user, Cloud Build, Artifact Registry,
  Firebase — match what `DEPLOYMENT.md` CI does), then mint a JSON key
  (`gcloud iam service-accounts keys create -`). **Return the JSON key string** so the
  caller writes it to the secrets store as `GCP_SA_KEY`. Do not write files in the repo.
- Teardown counterparts: `deleteGcpProject({ projectId })`
  (`gcloud projects delete`), `deleteServiceAccountKey` / `deleteServiceAccount`.
  Teardown is destructive — it is only ever called by an explicit user action in T-059,
  never automatically.

### 3. Firebase (`firebase.ts`)

- `ensureFirebaseProject({ gcpProjectId })` — add Firebase to the existing GCP project
  (`firebase projects:addfirebase <gcpProjectId>`) idempotently; list first. The
  Firebase project id is the GCP project id, keeping `firebaseProject == gcpProject`.
- `ensureHostingSite({ firebaseProjectId, siteId })` —
  `firebase hosting:sites:create <siteId> --project <firebaseProjectId>`, list-first
  for idempotency. Hosting site ids are globally unique; caller derives a unique id.
- Teardown: `deleteHostingSite(...)`. (Deleting the Firebase project is covered by
  deleting the GCP project — do not duplicate.)

### 4. MongoDB Atlas (`atlas.ts`)

Atlas org/cluster already exist (assumed). The wizard mints a **per-project DB user**
in the existing cluster and assembles the connection string. The Atlas project +
cluster to target are read from global config (a one-time setting added in T-059;
this ticket just accepts them as arguments).

- `ensureAtlasDbUser({ atlasProjectId, clusterName, username, password })` —
  `atlas dbusers describe`/`list` first; if absent, `atlas dbusers create` scoped with
  least privilege to the project's database. Caller generates a strong password.
- `composeMongoUri({ clusterName, username, password, atlasProjectId, dbName })` —
  resolve the cluster's SRV host (`atlas clusters describe --output json`) and return
  the full `mongodb+srv://...` URI. Returned to the caller to store as `MONGO_URI`.
- Teardown: `deleteAtlasDbUser(...)`.
- If the `atlas` CLI is not installed/authed, these return `{ ok: false, error }` with
  a clear message so T-059 can fall back to paste-`MONGO_URI`. **Atlas clusters are
  shared infra — never create or delete clusters here.**

### 5. GitHub (`github.ts`)

- `ensureRepo({ name, directory, visibility })` — `gh repo view` first; if absent,
  `gh repo create <name> --<private|public> --source <directory> --remote origin`
  (repo created from the local dir, remote wired). Idempotent.
- `pushInitialCommit({ directory, ref })` — only if there is no upstream yet; commit
  the scaffolded tree and `git push -u origin <ref>`. (The actual secret push to
  GitHub Actions **reuses the existing** `POST /api/projects/:id/secrets/push-github`
  path — do **not** reimplement `gh secret set` here.)
- Teardown: `deleteRepo({ name })` — `gh repo delete --yes`. Destructive; explicit only.

### Constraints / non-goals

- **No run state, no sequencing, no resume, no UI.** Those are T-059. This ticket's
  endpoints can be exercised individually (curl / tests) to prove each primitive.
- Secret values minted here (`GCP_SA_KEY`, `MONGO_URI`, Atlas password) are **returned
  to the caller**, not written to disk or Mongo by this module. T-059 writes them
  through `secrets-store.ts` (`readSecretsStore`/`writeSecretsStore`). This keeps the
  secrets path single-owner (see `secrets-store.ts` header).
- Never log secret values. Never put them in argv (stdin only).
- Teardown functions exist here but are **only** invoked by an explicit user action in
  T-059 — there is no automatic rollback anywhere in this ticket.
- Follow the `run()`-never-rejects pattern so a failing CLI surfaces *its own* stderr
  to the user, exactly like deploy/secrets do today.

### Testing

Per STANDARDS (real deps, no mock-the-world), the CLI calls can't all hit live cloud
in CI. Test what's deterministic: the auth-status parsing, URI composition
(`composeMongoUri`), id/idempotency decision logic (given a "describe" result, does it
create or skip?), and error pass-through. Structure the primitives so the
decision logic is unit-testable without a live CLI (e.g. inject the `run` result or
split parse-from-act). Document any manual live-CLI verification in `## Changes`.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

At minimum: document the new `provisioning/` subsystem in ENGINEERING.md (what each
CLI primitive does, the idempotency + never-throw contracts, that minted secrets are
returned not stored), and in ENGINEERING_ZOOMED.md the exact CLI commands and the
GCP roles granted to the CI service account.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

N/A — backend primitives with no standalone UI in this ticket. The auth-status
endpoint is exercised by the wizard in T-059, where browser QA flows live. Record
manual CLI verification in `## Changes`.

## Changes

**Built.** A `packages/api/src/provisioning/` module group — one file per CLI plus
shared infra and a module `CLAUDE.md` — and a thin HTTP surface in
`routes/provisioning.ts` (registered in `index.ts` next to `registerDeployRoutes`).

- `cli.ts` — the shared never-throws `run({ cmd, args, cwd?, input? })` (lifted so
  deploy/secrets/provisioning all share one), `cliError`, `isOnPath` (`which`),
  `safeJsonParse`, and the `ProvisionResult` / `RunFn` types.
- `auth.ts` — read-only login-status for `gcloud`/`firebase`/`gh`/`atlas` with pure,
  unit-tested stdout parsers; `GET /api/provisioning/auth` → `{ installed, authed, account? }` per CLI.
- `gcloud.ts` — `ensureGcpProject` (describe→create→link billing→enable run/cloudbuild/
  artifactregistry/firebase APIs), `listBillingAccounts`, `createServiceAccountKey`
  (ensure SA → grant `CI_SERVICE_ACCOUNT_ROLES` → `keys create -` to stdout, **returns**
  the JSON key), + teardown `deleteGcpProject`/`deleteServiceAccount`/`deleteServiceAccountKey`.
- `firebase.ts` — `ensureFirebaseProject` (addfirebase, list-first), `ensureHostingSite`
  (list-first), + teardown `deleteHostingSite`.
- `atlas.ts` — `ensureAtlasDbUser` (password via **stdin**, scoped to the cluster),
  `composeMongoUri` (describe cluster → pure `buildMongoUri`, percent-encoded creds),
  + teardown `deleteAtlasDbUser`. Never creates/deletes clusters.
- `github.ts` — `ensureRepo` (view-first), `pushInitialCommit` (upstream-gated),
  + teardown `deleteRepo`. Secret push reuses the existing `secrets/push-github` path.

**Contracts held:** every primitive is idempotent (existence-check first), never
throws on an expected CLI failure (returns `{ ok, ..., error }` with the CLI's own
stderr), passes secrets via stdin only and never logs them, and **returns** minted
secrets (`GCP_SA_KEY`, `MONGO_URI`, Atlas password) rather than writing them — T-059
stores them through `secrets-store.ts`. Teardown functions exist but are **not**
HTTP-exposed and are invoked only by an explicit user action in T-059 (no auto-rollback).

**Testing.** Added the repo's first test runner: a `test` script on `@dialocus/api`
(`node --import tsx --test "src/**/*.test.ts"`) and `provisioning/provisioning.test.ts`
(Node's built-in `node:test`). 23 tests covering auth parsing, `checkAuthStatus`
installed/authed/not-installed branches, `buildMongoUri` encoding, `parseClusterSrvHost`,
`composeMongoUri` happy-path + error pass-through, idempotency decisions
(`ensureGcpProject`/`ensureHostingSite`/`ensureRepo` skip-vs-create), the password-via-stdin
guarantee, and CLI-error pass-through — all with an injected `run`, no live CLI. `pnpm
--filter @dialocus/api test` → 23/23 pass; `pnpm typecheck` (whole repo) clean.

**Manual live-CLI verification:** none in this ticket — the CLI calls can't hit live
cloud in CI, and there is no orchestration yet to drive them end-to-end. Live runs
against real GCP/Firebase/Atlas/GitHub are deferred to T-059, which sequences these
primitives into a resumable run.

**Doc decisions.**
- `ENGINEERING.md` — **changed.** Added a "Provisioning" Key Subsystems bullet.
- `ENGINEERING_ZOOMED.md` — **changed.** Added a full "Provisioning (CLI primitives)"
  section: every CLI command, the GCP CI roles, the contracts, the route list, and the
  testability seam.
- `PRODUCT.md` / `PRODUCT_ZOOMED.md` — **left unchanged, intentionally.** This ticket is
  backend primitives with no user-visible surface; the bootstrap product flow becomes
  user-facing in T-059/T-060, where the PRODUCT docs will be updated. (Same call as T-057.)
