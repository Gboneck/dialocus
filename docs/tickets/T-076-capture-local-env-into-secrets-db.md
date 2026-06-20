# T-076: Capture local .env values into the secrets DB

## Goal

Make every managed project's **local runtime values portable** by pulling them out of
the scattered `.env` files on this machine and into the encrypted shared secrets DB.

Today the products read their config from `.env` files on disk (verified: lexome /
lexome-kids / dialocus / pactful / peerwise all use `dotenv` / `process.env` /
Vite's `import.meta.env`; none read Dialocus's DB). Those `.env` files only exist on
this machine. For a second host (the Pixel/Debian box) to run the same projects, the
values have to live somewhere both hosts can read — the `project_secrets` collection,
which is already encrypted-at-rest and portable across machines (T-072).

This ticket does the **one-time capture**: read the `.env` files here, flatten them
into each project's secrets store. Once captured, T-077 injects them at launch and
T-078 sets up a new machine — neither of which has anything to inject until this runs.

The legacy `~/.dialocus/projects/<id>.json` files are **already handled** by the
startup migration (`secrets-migrate.ts` → `migrateLocalSecretsToDb`); do NOT
re-implement that. This ticket is strictly about the `.env` files, which nothing
captures yet.

## Work

Add a one-shot, idempotent capture script (runnable on this machine — the one that
has the checkouts and the secrets key). Suggested home: `packages/api/src/scripts/`
with an `npm`/`pnpm` script entry, run with the API's env (so it has Mongo + the
secrets key). It is a maintenance/setup tool, not an HTTP route.

Put the reusable logic (find files, parse, flatten/dedup) in a testable module
(e.g. `packages/api/src/env-capture.ts`) and keep the script a thin runner over it,
so the flatten/dedup rules can be unit-tested without the filesystem/DB.

For each project that has a resolved checkout on this host (`resolveProjectDir`,
T-070) and a `project_secrets`-eligible secrets key configured:

1. **Discover env files.** Find every `.env*` file in the checkout that git is NOT
   tracking — these are the ones a fresh clone won't have and therefore the ones we
   must capture. Use git itself as the source of truth for "ignored/untracked"
   (e.g. `git -C <dir> status --porcelain --ignored` / `git check-ignore`, or
   `git ls-files` to know what IS tracked) rather than a hardcoded name list.
   - **Exclude** `.env.example` and any committed `.env*` (they ship with the clone).
   - **Exclude** anything under `node_modules`.
   - Search the whole checkout (these live at varying depths:
     `packages/shared/.env`, `packages/api/.env`, `packages/app/.env.development`,
     repo-root `.env`, etc.), not just the root.

2. **Parse** each file with the existing `.env` parser semantics (`KEY=value`,
   split on first `=`, skip blanks and `#` comments). Reuse the `parseDotEnv`
   logic from `routes/secrets.ts` — extract it to a shared spot rather than
   duplicating it (it currently lives inline in `routes/secrets.ts`).

3. **Flatten + dedup into ONE map per project.** Merge all of the project's parsed
   files into a single `Record<string,string>`. When the **same key** appears in
   more than one file with **different values**:
   - Prefer the value that does NOT contain `localhost` or `127.0.0.1`.
   - If multiple candidates are all non-localhost (or all localhost), keep an
     arbitrary one (deterministic: first encountered wins). Identical values are not
     a conflict.
   - Log every collision and which value won (greppable, value-redacted —
     `INFO: <project> <KEY>: kept non-localhost value over localhost` — never print
     secret values).

4. **Write to the secrets store** via `writeSecretsStore`, merging the flattened map
   into the project's `shared` layer (one value everywhere — matches the flat shape
   we're injecting in T-077). Respect the store invariant: if a captured key already
   exists as a `perEnv` key in that project's store, do NOT also add it to `shared`
   (that would violate the shared-XOR-perEnv invariant `keyScope` enforces) — skip it
   and log `WARN: <project> <KEY> already tracked per-environment; left as-is`. For
   keys already in `shared`, capture overwrites with the freshly-read value (the local
   `.env` is the source of truth for this one-time capture).

5. **Idempotent + safe to re-run.** Re-running re-reads the files and re-writes the
   same flattened `shared` set; it must never throw on a project that has no env files
   (log `INFO: <project> no untracked .env files found`) and must skip projects with
   no checkout on this host (`INFO: <project> no checkout on this machine; skipped`).

6. **Secrets-locked guard.** If no encryption key is configured on this host, the
   store can't encrypt — print a clear `WARN` and exit without partial work (mirror
   `migrateLocalSecretsToDb`'s behavior). Do not write plaintext anywhere.

### Constraints / notes

- **Never print secret values** to stdout or logs — names and decisions only
  (STANDARDS: grep-friendly `LEVEL: reason` lines, summaries not dumps).
- This script writes to the **shared production DB** (`dialocus_v2` in Neal's env via
  `MONGODB_DB`). It only ever ADDS/overwrites keys captured from real files; it must
  never delete existing store keys it didn't see.
- Known consequence to document (not solve): a frontend key like `VITE_API_BASE_URL`
  that is `localhost` in `.env.development` and a prod URL in `.env.production` will,
  under the prefer-non-localhost rule, be captured as the **prod** value. On the new
  machine the frontend will talk to the deployed API, not the local one. This is the
  agreed rule; the user can override per-key in the Secrets tab afterward. Call this
  out in the ENGINEERING docs and in the script's summary output.
- Scope: the script should operate over all projects in the DB that have a checkout
  here (not a hardcoded five). The five that matter today — lexome, lexome-kids,
  dialocus, pactful, peerwise — are just the ones that happen to have checkouts.

### Tests

- `parseDotEnv` extraction: round-trips the existing cases (first-`=` split, comments,
  blanks) — guard against regressing the shared helper.
- Flatten/dedup: same key across files → non-localhost wins; all-localhost → first
  wins; all-non-localhost → first wins; identical values → no "conflict" log;
  single-file key → passes through.
- Invariant: a key already `perEnv` in the store is skipped (not duplicated into
  `shared`); a key already in `shared` is overwritten.
- Locked: no key configured → no writes, warns.
- (DB tests against real Mongo per STANDARDS — no mocking the driver.)

---

## Doc Changes

**PRODUCT.md** — Update the Secrets paragraph to note that a host can capture its
local `.env` files into the encrypted store (the values-in → portable step that makes
multi-device runnable), and the prefer-non-localhost dedup rule.

**PRODUCT_ZOOMED.md** — Document the capture flow, the dedup rule + its
`VITE_*`/localhost consequence, and that legacy `~/.dialocus` JSON is a separate,
already-handled path.

**ENGINEERING.md** — Add the capture module/script to the Secrets Store subsystem
description (discovers untracked `.env*`, flattens to `shared`, dedup rule).

**ENGINEERING_ZOOMED.md** — Internals: git-as-truth for untracked detection, file
discovery at varying depths, flatten/dedup algorithm, invariant handling, idempotency,
locked-guard.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

N/A — this is a one-shot backend/CLI script with no browser-verifiable behavior. (Its
effect — secrets present on a new machine — is verified through T-077/T-078 flows.)

## Changes

Added a one-shot, idempotent host script that captures every project's untracked
`.env*` files into the encrypted shared secrets DB.

- **`packages/api/src/dotenv-parse.ts`** (new) — extracted `parseDotEnv` out of
  `routes/secrets.ts` into a shared module so the import route and the capture
  module use one parser. `routes/secrets.ts` now imports it (inline copy deleted).
- **`packages/api/src/env-capture.ts`** (new) — the reusable logic:
  - `discoverUntrackedEnvFiles({ dir, run })` — git-as-truth: unions
    `git ls-files --others --ignored` and `git ls-files --others` (both
    `--exclude-standard`), pathspecs `:(glob)**/.env*` + `:(glob).env*` to match at
    any depth, filters out `node_modules` + `.env.example`, returns sorted absolute
    paths (deterministic flatten order).
  - `flattenEnvFiles({ files })` (pure) — merges a project's files into one map;
    differing values → prefer non-localhost, else first-encountered wins; identical
    values aren't a conflict. Returns `{ merged, collisions }`.
  - `mergeCapturedIntoShared({ store, captured })` (pure) — folds the map into
    `shared`, overwriting existing shared keys, **skipping** keys already tracked
    `perEnv` (preserves the shared-XOR-perEnv invariant).
  - `captureProjectEnv` / `captureAllEnvFiles` — orchestration + greppable
    value-redacted `INFO:`/`WARN:` logging, locked-guard (no key → warn + exit, no
    plaintext), no-checkout / no-files skips, and a final VITE_*/localhost-consequence
    summary line.
- **`packages/api/src/scripts/capture-env.ts`** (new) — thin runner: `dotenv/config`
  → `connectDb` → `captureAllEnvFiles()` → `closeDb`. Wired as
  `pnpm --filter @dialocus/api capture-env` (new `capture-env` script in
  `packages/api/package.json`).
- **`packages/api/src/env-capture.test.ts`** (new) — 15 tests over `parseDotEnv`,
  `flattenEnvFiles` (all dedup branches), `mergeCapturedIntoShared` (invariant), and
  `discoverUntrackedEnvFiles` (union/filter/sort/failure via injected `run`).
- Docs: PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md updated
  per the Doc Changes section.

`tsc --noEmit` clean; `pnpm --filter @dialocus/api test` → 81/81 pass. The script was
NOT run against the production DB (it mutates shared secrets) — left for the operator
to run on the machine with the checkouts + key.
