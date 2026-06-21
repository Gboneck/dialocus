# T-088: Host bootstrap CLI — `npm run bootstrap` for a fresh clone

## Goal

Make a freshly-cloned Dialocus checkout runnable on a new host (the immediate driver:
the Android 16 Linux Terminal / Debian box, but this is the general "second device"
path) with **one terminal command**, run *before* `pnpm dev`.

The gap: every existing multi-device piece — T-076 (capture `.env` → secrets DB),
T-077 (inject secrets at launch), T-086 (`self-secrets.ts`, the app reading its OWN
secrets live from the store) — presumes the host already has the two things needed to
*reach and unlock* the store. On a fresh clone neither exists:

- **`MONGODB_URI`** — `db.ts` reads it from `process.env` (default
  `mongodb://localhost:27017`, which is wrong on a new host). It can't come from the
  secrets store because connecting to the store *requires* it (chicken-and-egg).
- **The encryption key** — `secrets-crypto.ts` reads `DIALOCUS_SECRETS_KEY` or
  `~/.dialocus/secrets-key`; absent → the store is locked, so `self-secrets.ts` can't
  resolve anything.

`packages/api/.env` is gitignored (absent on a clone) and `~/.dialocus/secrets-key`
doesn't exist, so today you hand-write both. This ticket automates that into an
interactive CLI: take the encryption key, get a working `MONGODB_URI` (Atlas CLI picker
with a paste fallback), set the host-specific config, pull the rest of the secrets down
from the store, and verify the host is ready.

This is a **host setup** command. It is distinct from the `bootstrap/` module (which
provisions *managed projects*) — do not extend that module or its wizard; this runs in
the terminal because its whole job is to make the app startable when the app/DB aren't
usable yet.

## Work

### 0. Entry point — root `npm run bootstrap`

- Root `package.json`: add `"bootstrap": "pnpm --filter @dialocus/api bootstrap-host"`.
- `packages/api/package.json`: add `"bootstrap-host": "tsx src/scripts/bootstrap-host.ts"`
  (sibling of the existing `capture-env` script).
- `packages/api/src/scripts/bootstrap-host.ts` (new) — the imperative runner: prompts,
  sequencing, and final summary. Keep it thin; the testable logic lives in the module
  below. Use Node's `readline` for prompts. Run order on a fresh clone is:
  `pnpm install` → `npm run bootstrap` → `pnpm dev` (document this).

The command is **interactive**. Do not add flags/env-var pre-seeding — no caller needs
it yet (STANDARDS: every function needs a caller).

### 1. The sequence (what `bootstrap-host.ts` orchestrates)

1. **Prompt for the projects root.** Where projects live *on this host*. Validate it's
   absolute (expand `~` via the existing `expandHome` in `bootstrap/derive.ts`). This is
   essential: the projects root otherwise comes from the `global_config` row in the DB,
   which holds the *original* host's absolute path (e.g. a macOS `/Users/...` path that
   doesn't exist on Android). T-070 added the `DIALOCUS_PROJECTS_ROOT` env override
   exactly for this — the bootstrap sets it.

2. **Establish a working `MONGODB_URI`**, in this precedence:
   1. **Reuse**: if a `MONGODB_URI` is already resolvable (existing `packages/api/.env`
      or `process.env`) **and** a test connection to it succeeds → keep it, skip Atlas.
   2. **Atlas picker**: else if `atlas` is installed + authed
      (`provisioning/cli.ts` `isOnPath` + an `atlas` auth probe) → interactively pick a
      project (`listAtlasProjects`) then a cluster (`listAtlasClusters`), ensure a
      **per-host** DB user (see §2), and compose the URI (`composeMongoUri`).
   3. **Paste**: else prompt the user to paste a full `MONGODB_URI`.
   In all cases, **test-connect the resulting URI before writing it** (open a client,
   ping, close). On failure, surface the error and re-prompt.

3. **Write the encryption key** to `~/.dialocus/secrets-key` (mode `0600`) — NOT to
   `.env`. Reuse the existing key-file writer (see §3).

4. **Write `packages/api/.env`** (merge, never clobber unrelated keys — see §4) with the
   host-specific values: `MONGODB_URI`, `MONGODB_DB` (default `dialocus`),
   `DIALOCUS_PROJECTS_ROOT`.

5. **Verify the key against the store.** Connect to Mongo, confirm the `dialocus`
   self-project row exists (`projects` collection, `slug` = `DIALOCUS_SELF_SLUG ?? 'dialocus'`,
   the same constant `self-secrets.ts` uses), and read its secrets store with the key.
   - A `SecretsLockedError`/decrypt failure means the key is wrong → tell the user and
     re-prompt the key (back to step 3).
   - Self-project row missing → warn clearly (self-secrets won't resolve) but continue.

6. **Pull the rest down.** From the `dialocus` self-project store, resolve the `local`
   environment (`readSecretsStore({ projectId })` → `resolveEnvironment({ store, env: 'local' })`)
   and merge every key **except the host-specific ones** (`MONGODB_URI`, `MONGODB_DB`,
   `DIALOCUS_PROJECTS_ROOT` — those are owned by this host's prompts and must not be
   overwritten by the source host's values) into `packages/api/.env`. This is the inverse
   of T-076's capture: capture pushed `.env` → store on the source host; this pulls store
   → `.env` on the new host. (Note for the implementer: the running app reads most self
   secrets *live* via `self-secrets.ts` with `process.env` as fallback, so this materialize
   step is belt-and-suspenders — it makes the values present for any code path that reads
   `process.env` directly, and store-wins precedence means no conflict.)

7. **Read-only prerequisite checklist** (check, never install/fix). Print a ✓/✗ summary:
   - Mongo reachable with the new URI (already proven in step 2 — report it).
   - Key decrypts the `dialocus` store (from step 5).
   - `dialocus` self-project row present (from step 5).
   - **Redis** reachable at `REDIS_URL` (default `redis://localhost:6379`) — ping. Redis
     is a hard runtime dependency (it's the per-turn streaming bus between the `claude`
     child process and the browser websocket; no Redis → no streamed responses).
   - **`claude` CLI** on PATH (`isOnPath`) — required; the agent loop spawns it.
   Mongo/key/self-project are gating (fail loudly). Redis + `claude` are reported as
   ✗-but-non-fatal with a one-line "needed before `pnpm dev`" note, since they're the
   user's to install on the host.

8. Print a final "Setup complete — run `pnpm dev`" (or a clear list of what's still
   missing).

### 2. Per-host Atlas DB user (`provisioning/atlas.ts`)

The existing `ensureAtlasDbUser` is create-if-absent and never resets a password — fine
for the project flow, but it can't recover an existing user's password, which the host
needs to compose a URI. Solve it by making the host user **per-host**, so creating *or*
rotating it can never affect another machine:

- `hostDbUsername({ hostname })` (new, **pure**, unit-tested) — derive a stable,
  Atlas-valid username from `os.hostname()` (e.g. `dialocus-host-<sanitized-hostname>`;
  sanitize to the allowed charset, lowercase, bounded length). Stable per host so re-runs
  target the same user.
- `ensureHostAtlasDbUser({ atlasProjectId, clusterName, username, password, run })` (new) —
  create the user if absent, **else update its password** (`atlas dbusers update`, password
  via **stdin** never argv, same scope/role as `ensureAtlasDbUser`:
  `readWriteAnyDatabase`, `--scope <cluster>:CLUSTER`). Updating is safe **only because the
  username is host-unique** — document that invariant in a comment; never call this on a
  shared user. Never-throws (`{ ok, error }`), injectable `run`, same contract as the rest
  of the module.
- The caller generates a strong password (reuse the project flow's generator), calls
  `ensureHostAtlasDbUser`, then `composeMongoUri`.

### 3. Key-file writer (`secrets-key-file.ts`)

Writing `~/.dialocus/secrets-key` (mkdir + `writeFileSync` mode `0600` +
`invalidateKeyFileCache()`) already happens in the T-074 secrets-key set route
(`routes/secrets.ts`). Extract it into `secrets-key-file.ts` as
`writeKeyFile({ key })` and have **both** the route and the bootstrap call it — one
writer, traceable, no duplicated fs logic. Don't reimplement it in the script.

### 4. `.env` merge (testable)

`packages/api/src/host-bootstrap.ts` (new) — the testable logic, kept out of the I/O
script:
- `mergeEnvContent({ existing, updates })` (**pure**) — given the current `.env` text
  (or empty) and a `Record<string,string>` of keys to set, return the new text:
  preserve unrelated lines/keys, update keys that exist, append keys that don't, quote
  values that need it. Reuse the existing `dotenv-parse.ts` for parsing if it fits;
  otherwise keep the parse local and simple. This is the only file-format logic and must
  be unit-tested (preserve-others, update-existing, add-new, value-with-special-chars).
- The host-specific-key exclusion set for the pull-down (§1.6) lives here as a named
  constant so the test can assert it.

Keep `bootstrap-host.ts` (imperative I/O) and `host-bootstrap.ts` (pure logic) split:
the script sequences side effects; the module holds the pieces worth testing.

### Constraints / notes

- **Reuse, don't reimplement:** `expandHome` (`bootstrap/derive.ts`), Atlas primitives +
  `composeMongoUri`/`buildMongoUri` + `isOnPath`/`run`/`cliError` (`provisioning/`),
  `readSecretsStore`/`resolveEnvironment` (`secrets-store.ts`), the self-project slug
  constant + lookup shape (`self-secrets.ts`), `connectDb`/`closeDb`/`getDb` (`db.ts`),
  `connectRedis`/`closeRedis` (`redis.ts`), the password generator from the project flow.
- Named arguments; structured `{ ok, error }` returns from the new Atlas primitive; Zod at
  any boundary that parses external JSON.
- **Never log secret values** — the key, the Atlas password, and pulled secret values are
  names/sources only in any output, matching the `provisioning`/`bootstrap` contract.
- Context discipline (STANDARDS): the CLI prints a concise progress line per step + the
  final checklist, not raw dumps.

### Tests

- `hostDbUsername`: hostname sanitization (uppercase, dots, length bound, invalid chars)
  → valid stable Atlas username.
- `ensureHostAtlasDbUser`: absent → create; present → update password; CLI non-zero →
  `{ ok:false, error }` (injected `run`, no live CLI).
- `mergeEnvContent`: preserves unrelated keys; updates an existing key; appends a new key;
  quotes a value containing special chars; empty existing → just the updates.
- Pull-down selection: host-specific keys excluded; all other `local` keys included.
- Verify-against-store + self-project lookup: against **real Mongo** (STANDARDS: don't
  mock the DB) with a seeded `dialocus` project + encrypted store — right key reads, wrong
  key surfaces the locked/decrypt failure. Atlas `run` and prompts are injected fakes.

---

## Doc Changes

When done, make an intentional decision about each and fill in `## Changes`.

**PRODUCT.md** — Add to the multi-device story: a one-command host bootstrap
(`npm run bootstrap`) that makes a fresh clone runnable — sets the encryption key + Mongo
connection, pulls the rest of the secrets down from the store, and reports remaining
prereqs. It's the missing first step that precedes T-078's in-app "set up this machine."

**PRODUCT_ZOOMED.md** — The bootstrap sequence and its precedence rules (reuse → Atlas →
paste for `MONGODB_URI`), the host-specific-vs-store-owned key split, the per-host Atlas
user model (why it's safe to rotate), and how it composes with T-076/T-077/T-086 for the
end-to-end "point at the DB, run one command, it runs" path.

**ENGINEERING.md** — New host-bootstrap CLI (`scripts/bootstrap-host.ts` +
`host-bootstrap.ts`) as the counterpart to `capture-env`; the new per-host Atlas primitive;
the extracted `writeKeyFile`. Note the chicken-and-egg it resolves (`MONGODB_URI` + key
can't come from the store).

**ENGINEERING_ZOOMED.md** — Sequence internals: URI precedence + test-connect gating,
per-host username derivation + create-or-update-password safety invariant, `.env` merge
semantics, the pull-down exclusion set, the read-only prereq checks, and the
self-secrets store-wins precedence that makes the materialize step non-conflicting.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

N/A — this is a terminal CLI with no browser-verifiable behavior. (Functional behavior is
covered by the unit/real-Mongo tests above; the executing agent should also do a manual
end-to-end run on a fresh clone — write key + `.env`, verify `pnpm dev` connects.)

## Changes

**Built.** `npm run bootstrap` → `pnpm --filter @dialocus/api bootstrap-host` → `scripts/bootstrap-host.ts`,
an interactive terminal command that makes a fresh clone runnable before `pnpm dev`. It prompts for the
host's projects root (sets `DIALOCUS_PROJECTS_ROOT`), establishes a working `MONGODB_URI` in precedence
**reuse → Atlas picker → paste** (every candidate test-connected via a throwaway `MongoClient` + ping before
acceptance), writes the encryption key to `~/.dialocus/secrets-key`, writes the host-specific keys to
`packages/api/.env`, verifies the key decrypts the `dialocus` self-project store (re-prompting on a wrong key),
pulls the rest of the secrets down from the store (every `local` key except the host-owned ones), and prints a
read-only prereq checklist (Mongo / key / self-project gating; Redis + `claude` CLI reported non-fatal).

**Split.** Imperative I/O lives in `scripts/bootstrap-host.ts`; the testable pieces live in
`host-bootstrap.ts`: `mergeEnvContent` (pure `.env` merge — preserve/update-in-place/append + quoting),
`selectPulledDownEnv` + `HOST_SPECIFIC_ENV_KEYS` (pull-down exclusion set), and `verifySelfStoreKey`
(injectable lookup + store read, tested against real Mongo).

**New Atlas primitive.** `provisioning/atlas.ts` gained `hostDbUsername({ hostname })` (pure, host-unique) and
`ensureHostAtlasDbUser` (create-**or-password-reset**, password via stdin) — safe to rotate *only* because the
username is per-host, the documented invariant that distinguishes it from `ensureAtlasDbUser` (never resets).

**Reuse.** `writeKeyFile` (`secrets-key-file.ts`) was already extracted (the T-074 set route uses it); the
bootstrap shares it — one key-file writer, no duplication. `SELF_SLUG` is now exported from `self-secrets.ts`
so the lookup uses the same constant. `expandHome`, the Atlas pickers/`composeMongoUri`/`isOnPath`/`run`,
`readSecretsStore`/`resolveEnvironment`, `connectDb`/`closeDb`, and the `randomBytes(24).base64url` password
generator are all reused, not reimplemented.

**Tests.** `host-bootstrap.test.ts` (pure: merge preserve/update/append/quote/empty, pull-down selection,
exclusion-set assertion), `host-bootstrap-store.test.ts` (real Mongo: right key reads / wrong key fails /
missing self-project unproven), and four cases appended to `provisioning.test.ts` (username sanitization;
create-when-absent / update-when-present with password via stdin not argv; CLI error surfaced). `tsc --noEmit`
clean; suite 121/122 (the lone failure is the pre-existing/environmental `transcribe.test.ts` case).

**Wiring.** Root `package.json` `bootstrap` script; `packages/api/package.json` `bootstrap-host` script.

**Files:** created `packages/api/src/host-bootstrap.ts`, `packages/api/src/scripts/bootstrap-host.ts`,
`packages/api/src/host-bootstrap.test.ts`, `packages/api/src/host-bootstrap-store.test.ts`; modified
`packages/api/src/provisioning/atlas.ts`, `packages/api/src/self-secrets.ts`,
`packages/api/src/provisioning/provisioning.test.ts`, `package.json`, `packages/api/package.json`; docs
`PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`.
