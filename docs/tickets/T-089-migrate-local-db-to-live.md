# T-089: Migrate the local MongoDB into the live (Atlas) database — and run it

## Goal

Move all of Dialocus's own data out of the developer's **local MongoDB**
(`mongodb://localhost:27017`, db `dialocus_v2`) into the **live Atlas cluster the other
projects already use** (`cluster0.cjknogm.mongodb.net`), database `dialocus_v2`. This is
the data move the multi-device line of work (T-072 onward) assumed had happened but never
did — the Mac still runs entirely off localhost.

**This ticket RUNS the migration** (live `--apply`), it does not just build a tool. The
target database is empty today, so the migration is purely additive and low-risk.

## Re-run status (attempt 1 failed — read first)

Attempt 1 died on an **infrastructure error** (`API Error: Connection closed mid-response`),
not a spec or logic problem. It got partway through. Current on-disk state (uncommitted):

- ✅ `packages/api/src/db-migrate.ts` exists with `MIGRATION_COLLECTIONS`, `migrateDatabase`,
  `assertSafeDestination`, `assertDistinctTargets`, `connectionTarget`.
- ✅ `packages/api/src/db-migrate.test.ts` exists.
- ❌ `packages/api/src/scripts/migrate-db.ts` — **not created** (CLI runner + destination
  resolver still missing).
- ❌ `package.json` — `migrate-db` script **not wired**.
- ❌ Tests **never run**; migration **never run** (no `--apply` reached, so the live
  `dialocus_v2` is still empty).

**How to resume:** treat the two existing files as a starting point, not gospel — read them
against this spec, fix/complete anything missing or wrong, then do the unfinished work
(sections 3, 5, and wiring). Do NOT regenerate from scratch if they already match. The whole
operation is idempotent: the migration runs in `skip` mode (additive), and re-running it —
or re-running this ticket — is safe. Before `--apply`, connect to the live `dialocus_v2` and
confirm its state (expected: empty); proceed regardless since `skip` won't clobber.

## Decisions (settled with Neal — do not re-litigate)

- **Destination:** database `dialocus_v2` on `cluster0.cjknogm.mongodb.net`.
- **Credentials:** reuse the **`lexome-kids` project's prod `MONGO_URI`** — its Atlas db user
  is `readWriteAnyDatabase` scoped to the whole cluster (`provisioning/atlas.ts:128`), so it
  can write a fresh `dialocus_v2`. **Resolve it at runtime; never write the credential into
  any committed file** (ticket, code, log, test).
- **Apply for real.** The target is empty — run the migration end-to-end, not dry-run only.
- **Out of scope:** flipping `packages/api/.env`'s `MONGODB_URI` to Atlas. That is a
  host-owned key (T-088) and a deliberate manual step — documented in the runbook below, not
  automated here.

## Background (verified)

- The app connects via `process.env.MONGODB_URI ?? 'mongodb://localhost:27017'`, db
  `process.env.MONGODB_DB ?? 'dialocus'` (`packages/api/src/db.ts`). This host's `.env`:
  `MONGODB_URI=mongodb://localhost:27017`, `MONGODB_DB=dialocus_v2`.
- Collections to migrate, with their **app-level natural key** (NOT Mongo `_id`):
  - `projects` — key `id` (uuid)
  - `threads` — key `id` (uuid)
  - `project_secrets` — key `projectId`; **values are AES-256-GCM ciphertext** (T-072)
  - `global_config` — singleton, key `_key` (always `'singleton'`)
  - `bootstrap_runs` — key `id`
  - `deployments` — key `id`
  All app queries filter by these natural keys; `_id` is stripped from responses. Matching
  across databases must use the natural key, never `_id`.
- The `lexome-kids` project (slug `lexome-kids`, id `8116fbaf-222b-484f-8812-16833ee23c64`)
  holds a prod `MONGO_URI` in its secrets store pointing at `cluster0.cjknogm.mongodb.net`.
  Resolve it with the existing `readSecretsStore({ projectId })` + `resolveEnvironment({
  store, env: 'prod' })` — this requires the secrets key to be available on the host (key
  file `~/.dialocus/secrets-key` or `DIALOCUS_SECRETS_KEY`). If secrets are LOCKED, the
  migration cannot resolve the destination — fail with a clear, structured error.
- Existing one-shot script pattern to mirror: `src/scripts/capture-env.ts` (thin runner:
  `connectDb()` → call module → `closeDb()`), wired as a `package.json` script run with
  `pnpm --filter @dialocus/api <name>`.
- `project_secrets` ciphertext is copied **verbatim** — never decrypted/re-encrypted. The
  live host reads it later with the same `DIALOCUS_SECRETS_KEY`.

## Work

### 1. Migration core — `packages/api/src/db-migrate.ts`

Testable logic only (no CLI parsing, no `process.exit`, no network resolution).

- Named constant — the single source of truth for what migrates (a comment must say a new
  collection elsewhere needs a line here or it won't migrate):
  ```
  export const MIGRATION_COLLECTIONS = [
    { name: 'projects',        key: 'id' },
    { name: 'threads',         key: 'id' },
    { name: 'project_secrets', key: 'projectId' },
    { name: 'global_config',   key: '_key' },
    { name: 'bootstrap_runs',  key: 'id' },
    { name: 'deployments',     key: 'id' },
  ] as const
  ```
- `migrateDatabase({ source, dest, collections, mode, dryRun })` — `source`/`dest` are
  connected `Db` handles, `mode: 'skip' | 'overwrite'`, `dryRun: boolean`. For each
  collection, keyed on its natural key:
  - **insert** when the dest has no doc with that key,
  - on key collision: **skip** (default) or **overwrite** (`$set` source doc minus `_id`),
  - never delete a dest doc absent from source — purely additive/overwriting, **idempotent**.
  - Do not carry the source `_id` into the dest; match only on the natural key.
- Returns a per-collection report: `{ collection, sourceCount, inserted, overwritten,
  skippedConflicts }`. `dryRun` produces the same report without writing.
- `assertSafeDestination({ destDbName, sourceDbName })` — throws unless `destDbName ===
  sourceDbName` (i.e. `dialocus_v2`). This is the guardrail that makes it impossible to
  accidentally write Dialocus's collections into the `lexome-kids` (or any other) database
  even though we borrow that project's cluster credentials. Name the rejected case in the
  error.
- `assertDistinctTargets({ source, dest })` — throws if source and dest resolve to the same
  `{host, db}` (migrating a DB onto itself).

### 2. Destination resolver — in the script (imperative I/O), kept out of the core module

A function that builds the live destination connection **without ever logging or persisting
the credential**:
- Read the `lexome-kids` project (by slug `lexome-kids`) from the local DB, then
  `readSecretsStore` + `resolveEnvironment({ env: 'prod' })` to get its `MONGO_URI`.
- Parse that URI and **rebuild it with the database path forced to `dialocus_v2`** (the
  borrowed URI's own db is `lexome-kids` — overriding the path is what keeps us off the
  customer DB; combined with `assertSafeDestination` as the belt-and-braces check).
- If the project row is missing, the prod `MONGO_URI` is absent, or secrets are locked →
  throw a clear error (no silent fallback to localhost).

### 3. CLI runner — `packages/api/src/scripts/migrate-db.ts`

Thin wrapper (mirror `capture-env.ts`). Source from the API's own env
(`MONGODB_URI`/`MONGODB_DB`, localhost). Destination from the resolver in #2.
- Flags: `--apply` (without it, **dry-run**), `--overwrite` (without it, **skip** on
  conflict). For THIS run the agent uses `--apply` with default skip mode.
- Connect source via `connectDb()`; connect dest with a second `MongoClient`; **ping the
  dest before writing** (prove connectivity, like `bootstrap-host.ts`'s
  `testMongoConnection`); close both in `finally`. Non-zero exit on failure.
- Print a grep-friendly per-collection summary (counts + any skipped-conflict keys) and a
  final `MIGRATION: <dry-run|applied> source=<db>@<host> dest=dialocus_v2@cluster0 …` line.
  **Never print the URI, credentials, secret values, or full documents.**
- Wire `"migrate-db": "tsx src/scripts/migrate-db.ts"` into `packages/api/package.json`.

### 4. Tests — `packages/api/src/db-migrate.test.ts`

Real Mongo, two distinct databases — **do not mock the DB** (STANDARDS). The destination
resolver (network/secrets) is NOT unit-tested; only the pure core is. Cover:
- Empty dest → all docs inserted; report counts correct.
- Idempotency: second run inserts nothing (`inserted: 0`).
- Conflict default `skip` → existing dest doc unchanged, listed in `skippedConflicts`.
- Conflict `overwrite` → dest doc fields replaced.
- Natural-key correctness for the non-`id` collections (`global_config` on `_key`,
  `project_secrets` on `projectId`).
- `dryRun: true` writes nothing, returns the report it would have applied.
- `assertSafeDestination` throws when `destDbName !== sourceDbName`; `assertDistinctTargets`
  throws on identical source/dest.

### 5. Run the migration (this is part of the ticket)

After tests pass, on this host (which has the secrets key and Atlas egress):
1. `pnpm --filter @dialocus/api migrate-db` (dry-run) → review the report; confirm the dest
   resolves to `dialocus_v2@cluster0` and source counts look right.
2. `pnpm --filter @dialocus/api migrate-db --apply` → perform the live copy.
3. **Verify:** connect to the live `dialocus_v2` and assert each collection's document count
   is ≥ the local source count; print a per-collection source-vs-dest comparison. Record the
   numbers in `## Changes`.

If the secrets store is locked, the `lexome-kids` row/URI is missing, or Atlas is
unreachable, STOP and report it in `## Changes` rather than working around it — the move
then needs Neal.

## Doc Changes

**PRODUCT.md / PRODUCT_ZOOMED.md** — likely N/A (no user-facing behavior change). Confirm.

**ENGINEERING.md** — add a one-line pointer to the migration tool + runbook.

**ENGINEERING_ZOOMED.md** — REQUIRED: a `## Database migration` subsection covering the tool,
`MIGRATION_COLLECTIONS` as the source of truth, the natural-key (not `_id`) matching, the
non-destructive/idempotent guarantee, the `assertSafeDestination` guardrail, and the
**manual `.env` cutover** that completes the move: set `MONGODB_URI` to the live cluster and
keep `MONGODB_DB=dialocus_v2`, noting it's a host-owned key and that the host must carry the
same `DIALOCUS_SECRETS_KEY`. Record that data now lives on `cluster0`. Note the recommended
long-term path is a **dialocus-owned** Atlas user via `npm run bootstrap` rather than
permanently borrowing the `lexome-kids` credential.

## QA Flows

N/A — CLI maintenance tool. Verification is the test suite plus the live count comparison in
step 5. No browser-verifiable behavior.

## Changes

**Built:** migration core `packages/api/src/db-migrate.ts` (`MIGRATION_COLLECTIONS`,
`migrateDatabase`, `assertSafeDestination`, `assertDistinctTargets`) with REAL-Mongo
tests `db-migrate.test.ts` (10 tests, all pass); CLI runner
`packages/api/src/scripts/migrate-db.ts` (destination resolver that borrows the
`lexome-kids` prod `MONGO_URI` and forces the db path to the source db name, never
logging the credential; dest ping; `--apply`/`--overwrite` flags; grep-friendly
report); wired `"migrate-db"` into `packages/api/package.json`. Docs: ENGINEERING.md
pointer + ENGINEERING_ZOOMED.md `## Database migration` subsection (tool, source of
truth, natural-key matching, idempotence, guardrail, manual `.env` cutover).
PRODUCT.md / PRODUCT_ZOOMED.md: N/A (no user-facing behavior change).

**Ran the migration live** (`--apply`, default skip mode) on this host:
`source=dialocus_v2@localhost:27017 → dest=dialocus_v2@cluster0.cjknogm.mongodb.net`.
The dest was empty beforehand (dry-run confirmed dest=0 for all). Per-collection
source-vs-dest counts after apply:

| collection      | source | dest | inserted |
|-----------------|--------|------|----------|
| projects        | 9      | 9    | 9        |
| threads         | 173    | 173  | 173      |
| project_secrets | 8      | 8    | 8        |
| global_config   | 1      | 1    | 1        |
| bootstrap_runs  | 2      | 2    | 2        |
| deployments     | 0      | 0    | 0        |

Every dest count matches source. A second `--apply` inserted 0 and skipped every row,
confirming idempotency. `tsc --noEmit` clean; api suite 131/132 (lone failure is the
pre-existing/environmental `transcribe.test.ts` "locked when OPENAI_API_KEY is unset"
— this shell has the key set).

The `.env` cutover to point the running app at Atlas is the deliberate manual,
host-owned step documented in the runbook — not done here.
