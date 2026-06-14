# T-062: Fix bootstrap 500 on unset projectsRoot (config defaults + tilde)

## Goal

Spinning up a new project returns **500 Internal Server Error** from
`POST /api/provisioning/derive`:

```
ERR_INVALID_ARG_TYPE: The "path" argument must be of type string. Received undefined
```

Root cause: `getConfig()` returns the raw stored `global_config` document without
applying the Zod schema defaults, so a config doc created before T-059 added
`projectsRoot` returns `projectsRoot: undefined`. `deriveBootstrapParams` then calls
`join(undefined, base)`, which throws. Make the system robust to this — and fix the
related tilde-expansion gap it exposed — so the wizard works regardless of when the
config doc was first written.

## Work

Three related fixes:

### 1. Apply schema defaults on read in `getConfig()`

`packages/api/src/routes/global-config.ts` — `getConfig()` (`global-config.ts:10-28`)
strips `_id`/`_key` and returns `config as unknown as GlobalConfig` with **no
validation**. So a singleton doc persisted before a field existed (e.g. the
T-059-added `projectsRoot` / `atlasProjectId` / `atlasClusterName`) comes back missing
that field — the `.default(...)` in `GlobalConfigSchema` only fires on `.parse()`,
which never runs.

Parse the stored doc through `GlobalConfigSchema` before returning, so defaults
backfill any absent field. This is the real root fix: it prevents the entire class of
"old config doc is missing a newer field → undefined reaches downstream code." Keep
the no-doc branch (the literal default object) consistent with the schema defaults —
ideally derive both from the schema so they can't drift.

### 2. Guard `derive` against an unusable `projectsRoot`

With (1), `projectsRoot` defaults to a non-empty string, so the crash goes away. But
derive should still fail **gracefully**, not 500, if `projectsRoot` is empty/whitespace
(a user could clear the field). In `routes/bootstrap.ts` `POST /api/provisioning/derive`
(or in `deriveBootstrapParams`), validate that `projectsRoot` is a non-empty absolute
path and return a **400 with a clear message** ("Set a Projects Root in Global Settings
before creating a project") otherwise. No `path.join` on an unvalidated value.

### 3. Expand a leading `~` in `projectsRoot`

Nothing in `packages/api/src/bootstrap/` expands `~` to the home directory (verified —
no `homedir`/tilde handling), yet the schema default is `~/workspace` and the Global
Settings field invites a `~` path. As-is, `directory = join('~/workspace', base)`
yields a **literal** `~/workspace/...`, so the later `createDirectory` step would create
a real `~` folder.

Expand a leading `~`/`~/` in `projectsRoot` to `os.homedir()` at the point it becomes a
filesystem path — do it once, in a named helper (e.g. `expandHome(path)`), used by
derive so the returned `directory` is absolute. (Pick the single best chokepoint;
derive is where `directory` is first computed, so it's the natural home. If
`createDirectory` also needs it for a user-overridden directory, expand there too —
just don't scatter ad-hoc `replace('~', …)` calls; one helper.)

### Tests

- `getConfig()`: a stored doc **missing** `projectsRoot` (simulating a pre-T-059
  singleton — insert one directly into a real Mongo per STANDARDS) → `getConfig()`
  returns `projectsRoot === '~/workspace'` (the default), not undefined.
- `deriveBootstrapParams`/derive: empty `projectsRoot` → 400 (or thrown validation the
  route maps to 400), not a `path` crash.
- `expandHome`: `~/workspace` → `<homedir>/workspace`; `~` alone → `<homedir>`; an
  already-absolute `/Users/neal/workspace` is unchanged; a relative path with no `~` is
  left as-is (and rejected by the absolute-path guard in (2)).
- Keep `deriveBootstrapParams` pure — pass the expanded root in / expand inside it from
  injected inputs, consistent with how it already takes `suffix` as a param.

Run `pnpm --filter @dialocus/api test`.

### Verification

`POST /api/provisioning/derive {"name":"test-proj"}` returns 200 with an **absolute**
`directory` (no literal `~`). In the wizard, "New project" → name → review step shows
the derived settings instead of an internal server error. Record before/after in
`## Changes`.

### Non-goals

- Don't redesign global config or the wizard. This is a focused robustness fix to
  config-read defaults + path handling.
- Don't change the other derived params or the provisioning steps.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

This is a localized robustness fix. If ENGINEERING_ZOOMED.md documents `getConfig` or
the bootstrap derive/path handling, note that config reads now apply schema defaults and
that `projectsRoot` is tilde-expanded + must be absolute. Otherwise say why no change.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- With a Projects Root configured, clicking "New project" and entering a name advances
  to the review step showing derived settings (an absolute project directory), with no
  internal server error.
- With Projects Root cleared/empty, the wizard surfaces a clear message to set it in
  Global Settings rather than an internal server error.

## Changes

Three robustness fixes to the bootstrap derive path:

1. **`getConfig()` applies schema defaults on read** (`routes/global-config.ts`).
   Now parses the stored singleton through `GlobalConfigSchema` (after stripping
   `_id`/`_key`), spread over `{ updatedAt: now }`. A doc persisted before a field
   existed (e.g. pre-T-059, no `projectsRoot`) backfills the `.default(...)` instead
   of returning `undefined`. The no-doc and has-doc branches are now one line — both
   derive from the schema, so they can't drift.

2. **`derive` guards an unusable `projectsRoot`** (`routes/bootstrap.ts`). After
   expansion, requires `path.isAbsolute(projectsRoot)`; an empty/relative root
   returns **400** ("Set a Projects Root (absolute path) in Global Settings before
   creating a project") instead of crashing on `path.join(undefined/'')`.

3. **Tilde expansion** via `expandHome()` (`bootstrap/derive.ts`): `~`/`~/…` →
   `os.homedir()` at the route, before the pure `deriveBootstrapParams` runs, so the
   returned `directory` is a real absolute path — no literal `~/workspace/...` folder
   gets created later. `deriveBootstrapParams` stays pure (receives the expanded root).

**Before:** `POST /api/provisioning/derive {"name":"test-proj"}` against an old config
doc → **500** `ERR_INVALID_ARG_TYPE: The "path" argument must be of type string.
Received undefined` (config's `projectsRoot` was `undefined`). **After:** with the
default `~/workspace`, returns **200** with `directory: "<homedir>/workspace/test-proj"`
(absolute, no literal `~`); with an empty/relative root, returns **400** with the
clear message. The wizard's review step shows the derived settings instead of an
internal server error.

**Files changed:** `packages/api/src/routes/global-config.ts`,
`packages/api/src/routes/bootstrap.ts`, `packages/api/src/bootstrap/derive.ts`,
`packages/api/src/bootstrap/bootstrap.test.ts` (expandHome test),
`packages/api/src/routes/global-config.test.ts` (new — getConfig defaults backfill),
`ENGINEERING_ZOOMED.md` (derive path-handling note).

**Tests:** `pnpm --filter @dialocus/api test` → 38/38 pass; `tsc --noEmit` clean.

**Doc decisions:** ENGINEERING_ZOOMED.md updated (derive section now notes config
reads apply schema defaults + `projectsRoot` is tilde-expanded and must be absolute).
PRODUCT.md / PRODUCT_ZOOMED.md / ENGINEERING.md unchanged — this is an internal
robustness fix with no product-surface or architecture change; the existing
`projectsRoot` description still holds.
