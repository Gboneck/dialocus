# T-097: Provisioning account selection — backend plumbing

## Goal
When the host is logged into multiple gcloud / firebase / gh accounts (or has
multiple atlas profiles), bootstrap must be able to run every provisioning
command as a *chosen* identity instead of whatever happens to be globally
active. This ticket is the backend: enumerate the available identities, accept
an identity on every provisioning primitive, and persist the chosen identities
on the bootstrap run params and the project record. The wizard UI (T-098),
settings editor (T-099), and post-bootstrap threading (T-100) build on this.

**Non-destructive invariant:** we NEVER change the host's global active login
(`gcloud config set account`, `firebase login:use`, `gh auth switch`). Identity
is passed per-command only.

## Background — how each CLI targets a non-active identity

- **gcloud** — global `--account <email>` flag on any command. All logged-in
  accounts come from `gcloud auth list --format=json` (entries with
  `status: 'ACTIVE'` marking the active one).
- **firebase** — global `--account <email>` flag (firebase-tools multi-account;
  users add accounts with `firebase login:add`). All accounts come from
  `firebase login:list --json` — `parseFirebaseAccount` at
  `packages/api/src/provisioning/auth.ts:48` already handles both output shapes
  but returns only the first email; we need all of them.
- **gh** — has NO per-command account flag. Mechanism: resolve a token with
  `gh auth token --user <login>` and pass it as `GH_TOKEN` in the child's env.
  gh commands and `gh auth git-credential` (git's HTTPS credential helper —
  see T-064) both resolve env tokens ahead of the keyring, so git push follows
  the same identity. All accounts + per-account scopes come from
  `gh auth status`, which prints one block per account including
  `- Active account: true` and `- Token scopes: ...` lines.
- **atlas** — identity is a named *profile*, not an account: global
  `--profile <name>` flag. Profiles come from `atlas config ls`.

## Work

### 1. `run()` gains env support — `packages/api/src/provisioning/cli.ts`
Add `env?: Record<string, string>` to `RunArgs`. When present, spawn with
`{ cwd, env: { ...process.env, ...env } }`; when absent, behavior is unchanged.
Env values may be secrets (`GH_TOKEN`) — never log them; env is process-local,
not visible in the process list, so this respects the existing
secrets-never-in-argv contract.

### 2. Multi-account probes — `packages/api/src/provisioning/auth.ts`
Extend the read-only status checks (pure parsers split out for tests, as the
module already does):

- `CliStatus` gains `accounts: string[]` — every logged-in identity (for atlas:
  every profile name). `account` stays the active identity for display.
- `parseGcloudAccounts(stdout)` → `{ accounts: string[]; active?: string }`
  from the same `gcloud auth list --format=json` output.
- `parseFirebaseAccounts(stdout)` → `string[]` — all emails from either
  firebase-tools output shape (array `result`, or object with `allAccounts`).
- `parseGhAccounts(output)` → `GhAccount[]` where
  `GhAccount = { login: string; active: boolean; scopes: string[]; hasWorkflowScope: boolean }`.
  Parse `gh auth status` per-account blocks: each starts with a
  `Logged in to github.com account <login>` line; `- Active account: true` and
  `- Token scopes: '...'` lines belong to the block above them. `GhStatus`
  gains `accountDetails: GhAccount[]` (its `accounts: string[]` is the logins);
  keep top-level `scopes`/`hasWorkflowScope` reflecting the ACTIVE account for
  backward compatibility.
- `checkAtlas` additionally runs `atlas config ls` and parses profile names
  into `accounts`. **Verify the real output format of `atlas config ls` on this
  host before writing the parser** (expected: a header line then one profile
  name per line — but confirm). Parser is pure, fed canned output in tests.

### 3. Identity params on every provisioning primitive
All optional; absent = today's implicit-active behavior (backward compatible).

- `gcloud.ts` — every function (`ensureGcpProject`, `listBillingAccounts`,
  `createServiceAccountKey`, `deleteGcpProject`, `deleteServiceAccount`,
  `deleteServiceAccountKey`) takes `account?: string` and appends
  `'--account', account` to every gcloud invocation when set.
- `firebase.ts` — every function (`ensureFirebaseProject`, `ensureHostingSite`,
  `deleteHostingSite`) takes `account?: string`, appends `'--account', account`
  to every firebase invocation when set.
- `atlas.ts` — every function that shells to atlas takes `profile?: string`,
  appends `'--profile', profile` when set.
- `github.ts` — every function takes `account?: string` (the gh login). Add a
  helper `resolveGhEnv({ account, run })`: no account → `{ ok: true, env: {} }`;
  otherwise run `gh auth token --user <account>` and return
  `{ ok: true, env: { GH_TOKEN: <token> } }`, or `{ ok: false, error }` if the
  token can't be resolved (e.g. that login is no longer authed) — surfaced like
  any other primitive failure, never thrown. Thread the env into every `gh`
  call AND the git network call (`git push` in `pushInitialCommit`); local git
  commands (`rev-parse`, `add`, `commit`, `remote set-url`) don't need it but
  passing it is harmless. The token is a secret: stdin/env only, never argv,
  never logged, never stored.
- `routes/secrets.ts` `pushSecretsToGithub({ projectId, dir })` — extend the
  signature with `githubAccount?: string` and thread it into its `gh secret
  set` calls the same way (resolve `GH_TOKEN` once per invocation). This is
  needed now because the bootstrap `pushSecrets` step reuses this function;
  its *route* callers are updated in T-100.

### 4. Schemas
- `packages/shared/src/schemas/bootstrap-run.ts` `BootstrapParamsSchema` gains
  optional `gcloudAccount`, `firebaseAccount`, `githubAccount`, `atlasProfile`
  (all `z.string().optional()`). Because the run record persists `params`,
  resume and teardown automatically replay under the same identities.
- `packages/shared/src/schemas/project.ts` — `ProjectSchema` and
  `UpdateProjectSchema` gain the same four fields (Update variants
  `.optional().nullable()` like the other deploy params, so T-099 can clear
  them). Comment them as the per-project provisioning identities: which host
  login each CLI runs as for this project; absent = host's active login.

### 5. Bootstrap orchestration threading — `packages/api/src/bootstrap/`
- `steps.ts` — handlers pass the identity from `run.params` into the
  primitives: `provisionGcp` → `account: params.gcloudAccount` (both
  `ensureGcpProject` and `createServiceAccountKey`); `provisionFirebase` →
  `account: params.firebaseAccount`; `provisionMongo` →
  `profile: params.atlasProfile`; `createGithubRepo` + the initial push →
  `account: params.githubAccount`; `pushSecrets` →
  `githubAccount: params.githubAccount`.
- `createProjectRecord` — persist the four identity fields from params onto
  the inserted project doc so post-bootstrap consumers (T-099/T-100) can read
  them.
- `teardown.ts` — the `delete*` dispatch passes the matching identity from the
  run's `params` (gcloud deletes → `gcloudAccount`, hosting site →
  `firebaseAccount`, atlas db user → `atlasProfile`, repo → `githubAccount`).
- `effects.ts` — no interface change needed beyond what the primitives'
  signatures pull in (`typeof` types pick the new params up automatically).

### 6. Routes — `packages/api/src/routes/provisioning.ts`
- `GET /api/provisioning/gcp/billing-accounts?account=` — optional query param
  → `listBillingAccounts({ account })`. The wizard needs billing accounts *for
  the chosen gcloud account*, which differ per account.
- `GET /api/provisioning/atlas/projects?profile=` and
  `GET /api/provisioning/atlas/clusters?projectId=&profile=` — optional
  `profile` threaded through.
- The per-primitive POST bodies gain the matching optional identity field.
- `GET /api/provisioning/auth` needs no route change (new fields ride along).

### 7. Tests — extend `provisioning.test.ts` / `bootstrap.test.ts`
- Pure parser tests with canned CLI output: gcloud multi-account list,
  firebase both shapes with multiple accounts, `gh auth status` with two
  accounts (distinct scopes, one active), `atlas config ls`.
- Primitive tests with injected `run` asserting: `--account` / `--profile`
  present when the param is set and absent when not; `resolveGhEnv` resolves
  the token and gh/git-push invocations receive `GH_TOKEN` in env; token
  resolution failure surfaces `{ ok: false }`.
- A bootstrap runner test with faked effects asserting the identities flow
  from `run.params` into the primitive calls and onto the project doc, and
  that teardown replays them.

### 8. CLAUDE.md
Update `packages/api/src/provisioning/CLAUDE.md` and
`packages/api/src/bootstrap/CLAUDE.md`: identity params, the gh
`GH_TOKEN`-via-env mechanism (and why gh differs from the flag-based CLIs),
the never-switch-global-login invariant.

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

Backend-only ticket; the UI arrives in T-098/T-099. Verifiable via API:
- `GET /api/provisioning/auth` returns `accounts` arrays per CLI (and
  `accountDetails` with per-account scopes for gh) matching what
  `gcloud auth list` / `firebase login:list` / `gh auth status` /
  `atlas config ls` show on the host.
- `GET /api/provisioning/gcp/billing-accounts?account=<non-active email>`
  returns that account's billing accounts (differs from the active account's
  list when the host has two gcloud logins).

## Changes

**PRODUCT.md / PRODUCT_ZOOMED.md** — unchanged. This ticket is backend plumbing
with no user-visible behavior yet: every identity param is optional and absent
means exactly today's behavior. The product-level story (picking accounts in the
wizard / settings) lands with T-098/T-099, which should update these.

**ENGINEERING.md** — Provisioning bullet: identity params on every primitive,
the per-command-flag vs gh-`GH_TOKEN`-env mechanism, the never-switch-global-
login invariant, identities persisting on run params + project record, and
`/api/provisioning/auth` now listing every logged-in identity. `projects`
collection entry: the four per-project identity fields.

**ENGINEERING_ZOOMED.md** — Provisioning section: `auth.ts` paragraph rewritten
for `accounts`/`accountDetails` (with the per-account `gh auth status` block
parsing and the `atlas config ls` dual-format gotcha — a profile's own
`output = 'json'` config changes the default format, so we pass `--output json`
and the parser accepts both shapes); new **Identity selection (T-097)**
paragraph (mechanism per CLI, invariant, `resolveGhEnv`, per-login billing
accounts); routes paragraph: the `account=`/`profile=` query params and
identity body fields. Bootstrap section: run-model `params` now carry the four
identities threaded by the step handlers and copied onto the project doc;
teardown replays them (a resource created as one account may be invisible to
the active login).

Also updated `provisioning/CLAUDE.md` (Identity selection section, `run` env
support, auth accounts fields, stale Status line) and `bootstrap/CLAUDE.md`
(contract #6: identities ride the params).
