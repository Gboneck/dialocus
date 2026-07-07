# provisioning/

**Purpose:** Backend primitives the bootstrap wizard uses to provision real
cloud infrastructure via the host CLIs — checking login state and creating
per-project resources in GCP, Firebase, MongoDB Atlas, and GitHub. This is the
highest-blast-radius part of bootstrap (it creates and can delete cloud
projects), so it lives in its own module, reviewed and tested in isolation.

This module is **primitives only** — no run state machine, no orchestration, no
UI. T-059 sequences these into a resumable run; T-060 is the wizard.

## Key files

- `cli.ts` — the shared `run({ cmd, args, cwd?, input?, env? })` child-process
  helper (the same one deploy/secrets use), plus `cliError`, `isOnPath`,
  `safeJsonParse`, and the `ProvisionResult`/`RunFn` types. `env` merges over
  `process.env` for the child; values may be secrets (`GH_TOKEN`) — env is
  process-local, not in the process list, and never logged.
- `auth.ts` — read-only login-status checks for all four CLIs → `AuthStatus`.
  Pure stdout parsers (`parseGcloudAccount`, …) split out for unit tests. Each
  `CliStatus` carries `account` (the ACTIVE identity, display) and `accounts`
  (EVERY logged-in identity — for atlas, every profile name — for the T-097
  identity pickers); gh additionally carries per-account scopes in
  `accountDetails` because scope gating is per login.
- `gcloud.ts` — GCP project + billing + APIs + CI service-account key.
- `firebase.ts` — add Firebase to the GCP project + hosting site.
- `atlas.ts` — per-project DB user + `MONGO_URI` assembly (`buildMongoUri` pure),
  plus read-only `listAtlasProjects`/`listAtlasClusters` for the wizard's pickers.
- `github.ts` — repo creation + initial commit/push. `ensureRepo` pins the
  project's `origin` to the HTTPS URL (`https://github.com/<owner>/<repo>.git`) in
  both the create and exists branches, so `git push` authenticates via the global
  `gh auth git-credential` helper as the gh-authed owner — not whatever SSH identity
  the host has (T-064). Scoped to this repo's `origin`; never touches global config.
  It also returns the resolved `ownerRepo` (`owner/repo`) so the bootstrap step can
  persist it on the project as the portable clone identity (T-071). **Clone/pull of
  an existing repo lives in `../git-ops.ts`, not here** — this module is creation
  only.

The HTTP surface is `routes/provisioning.ts` (registered in `index.ts`). Routes
are thin — parse body, call a primitive, return its result.

## Identity selection (T-097)

Every primitive takes an optional identity — `account?` (gcloud/firebase/github)
or `profile?` (atlas) — so a host logged into several accounts provisions each
project as a *chosen* login. Absent = the implicit-active behavior.

- **Never switch the global login.** No `gcloud config set account`,
  `firebase login:use`, or `gh auth switch` — identity is per-command only, so
  nothing else running on the host is disturbed.
- **gcloud / firebase**: global `--account <email>` flag. **atlas**: global
  `--profile <name>` flag (atlas identity is a named profile, not an account).
- **gh differs**: it has NO per-command account flag. `resolveGhEnv({ account,
  run })` resolves the login's token via `gh auth token --user <login>` and
  returns `{ env: { GH_TOKEN } }`, threaded into every gh call AND `git push`
  — both gh and `gh auth git-credential` (git's HTTPS credential helper, T-064)
  resolve env tokens ahead of the keyring, so the push follows the same
  identity. Token resolution failure → `{ ok: false, error }`, never a throw;
  the error names the missing login (`gh login <login> not authed on this
  host (…)`) — deploy/secrets/git surface it verbatim. `resolveGhEnv` is also
  the resolver for post-bootstrap consumers (T-100): `routes/deploy.ts` and
  `../git-ops.ts` thread the resulting env into their gh/git network calls.
  The token is a secret: env only, never argv, never logged, never stored.
- `listBillingAccounts({ account? })` matters because billing accounts differ
  per gcloud login; the wizard queries with the chosen account.

## Contracts (every primitive obeys these)

1. **Never throws on an expected CLI failure.** A failing CLI comes back as
   `{ ok: false, error }` carrying the CLI's own stderr — same pattern as the
   `run()` helper in `routes/deploy.ts`. Callers surface that to the user.
2. **Idempotent.** Every `ensure*`/`create*` checks existence first
   (`describe`/`list`/`view`) and treats "already exists" as success, because
   T-059 re-invokes them on resume.
3. **Minted secrets are returned, never stored.** `GCP_SA_KEY`,
   `MONGO_URI`, and the Atlas password are returned to the caller; T-059 writes
   them through `secrets-store.ts`. This module never writes to disk or Mongo.
4. **Secrets via stdin, never argv.** Key/password values pass through `run`'s
   `input` (stdin) so they never land in the process list. Never logged.
5. **Teardown is destructive and explicit-only.** `delete*` functions exist but
   are invoked **only** by an explicit user action in T-059 — never as automatic
   rollback, and **not** exposed as HTTP routes here.

## Testability

The decision logic is split from the I/O so it's unit-testable without a live
CLI: pure parsers (`auth.ts`, `parseClusterSrvHost`, `*Exists`) take stdout;
`buildMongoUri` is pure; and every primitive accepts an injectable `run` (`RunFn`,
defaulting to the real one) so a test feeds canned `{ code, stdout, stderr }`.
See `provisioning.test.ts`. Run with `pnpm --filter @dialocus/api test`.

## Host prerequisites

The host must have these CLIs installed AND interactively authenticated (logins
happen in the user's terminal, not from the API): `gcloud`, `firebase`, `gh`,
`atlas`. `GET /api/provisioning/auth` reports installed/authed per CLI so the
wizard can gate. Atlas is optional — if absent, its primitives return
`{ ok: false, error }` and T-059 falls back to a pasted `MONGO_URI`.

**gh needs `repo` + `workflow` scopes (T-065).** Beyond being authed, the `gh`
token must carry both `repo` (to create the repo) and `workflow` — the initial
commit includes `.github/workflows/deploy.yml`, and GitHub refuses to push a
workflow file over a gh OAuth token lacking the `workflow` scope (this surfaces
because the push goes over the gh OAuth token via HTTPS — T-064). `gh auth login`
grants `repo` but not `workflow`. `auth.ts` parses the scopes from `gh auth
status` (pure `parseGhScopes`) and the `gh` status exposes `scopes` +
`hasWorkflowScope`; the wizard gates on them. Remediation the user runs in their
terminal: `gh auth refresh -h github.com -s workflow`.

## Status

Stable primitives; consumed by the bootstrap run (T-059) and wizard (T-060).
