# T-077: Inject project secrets as env vars when launching the dev server

## Goal

Make a project's DB-stored secrets actually reach the running process, with no `.env`
files written to disk. When Dialocus starts a project's dev server it should read that
project's secrets from the encrypted store and pass them into the spawned process's
environment — the "DB gets read, env vars get passed in" model.

This is what makes the captured values (T-076) usable on any host: the second machine
(Pixel/Debian) clones + installs (T-078), and the dev server inherits the project's
secrets from the shared DB at launch — no per-machine `.env` setup.

## Work

In `packages/api/src/routes/server.ts`, the dev-server launcher currently spawns with
the API's own environment:

```ts
const child = spawn('npm', ['run', 'dev'], {
  cwd: dir,
  stdio: ['ignore', fd, fd],
  detached: true,
  env: { ...process.env },          // ← injection point
})
```

Change the `env` to layer the project's resolved secrets on top of `process.env`:

1. Read the project's secrets store (`readSecretsStore({ projectId: id })`) and
   resolve the **`local`** environment (`resolveEnvironment({ store, env: 'local' })`)
   — that's the materialized `shared` + `byEnvironment.local` set, which is where
   T-076 capture lands values.
2. Spawn with `env: { ...process.env, ...resolved }` so project secrets win over the
   API's own env for overlapping keys, but anything the child needs that isn't a
   project secret (PATH, HOME, etc.) still passes through.

### Secrets-locked / no-secrets fallback (must not block launch)

- If secrets are **locked** on this host (no encryption key), `readSecretsStore`
  throws `SecretsLockedError`. Catch it and fall back to plain `{ ...process.env }`
  — starting the server must never depend on the secrets feature being unlocked.
- If the project simply has no secrets doc yet, `readSecretsStore` returns a fresh
  empty store and `resolveEnvironment` yields `{}` — that naturally degrades to
  `{ ...process.env }`. No special-casing needed.
- Log which path was taken (greppable, **names only / counts only — never values**):
  e.g. `INFO: dev-server <projectId> injected N project secrets` or
  `INFO: dev-server <projectId> secrets locked; launched with process env only`.

### Decision: ticket-runner spawn

The ticket runner is also spawned from `server.ts` (`POST /tickets/run` →
`spawn('bash', ['scripts/run-tickets.sh'], …)`). Coding/QA agents generally should NOT
get the product's runtime secrets injected (different blast radius — an agent with the
prod Mongo URI in its env is a bigger risk surface). **Leave the ticket-runner spawn
as-is for this ticket** unless a concrete need surfaces; note the decision in the code
with a one-line comment and in the docs so it's an explicit choice, not an oversight.

### Constraints / notes

- Keep the read-and-resolve in the start handler (or a small named helper like
  `resolveLaunchEnv({ projectId })` returning the merged env) — named, traceable, and
  easy to unit-test. Follow named-arguments + Zod-at-boundary conventions.
- Do not write any `.env` file. The whole point is to avoid per-machine file state.
- `import.meta.env`/Vite note: Vite exposes `VITE_`-prefixed vars present in the dev
  server process's `process.env`, so injected `VITE_*` keys reach the frontend. The QA
  flow below verifies an injected value is actually visible at runtime.

### Tests

- `resolveLaunchEnv` (or equivalent): merges `process.env` with resolved secrets,
  project secrets override on key collision, includes `local` shared + per-env values.
- Locked store → returns `{ ...process.env }` (no throw).
- Empty/absent store → returns `{ ...process.env }`.
- (Use a real Mongo per STANDARDS for the store read.)

---

## Doc Changes

**PRODUCT.md** — Update the dev-server/Secrets description: starting a project injects
its DB secrets as env vars (no `.env` files); locked hosts launch with the plain env.

**PRODUCT_ZOOMED.md** — The launch-injection model, why `local` is the resolved env,
the locked-fallback behavior, and the explicit decision to NOT inject into the ticket
runner.

**ENGINEERING.md** — Update the Dev Server Logs / server subsystem to note env
injection from the secrets store at spawn time.

**ENGINEERING_ZOOMED.md** — `resolveLaunchEnv` shape, merge precedence
(project secrets over process.env), Vite `VITE_*`-from-process.env behavior, and the
ticket-runner exclusion rationale.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- With a project that has at least one secret set (e.g. via the Secrets tab or T-076
  capture), the user starts the dev server from the UI and the server boots using
  those values — e.g. a project configured with its DB connection string from secrets
  comes up and its health endpoint responds, without any `.env` file present in the
  checkout.
- On a host with secrets locked (no key), starting a dev server still launches (does
  not error), using only the inherited process environment.

## Changes

Added `resolveLaunchEnv({ projectId })` to `packages/api/src/routes/server.ts` and
swapped the dev-server `spawn`'s `env: { ...process.env }` for
`env: await resolveLaunchEnv({ projectId: id })`. The helper reads the project's
secrets store, resolves the `local` environment (`resolveEnvironment({ store, env:
'local' })`), and returns `{ ...process.env, ...resolved }` so project secrets win on
key collisions while non-secret keys (PATH/HOME/…) pass through. A `SecretsLockedError`
is caught and degrades to `{ ...process.env }`; an empty/absent store resolves to `{}`
and degrades the same way. Both paths log a greppable, values-redacted `INFO:` line
(`injected N project secrets` / `secrets locked; launched with process env only`). The
store reader is an injectable parameter (`readStore = readSecretsStore`) purely for
unit-testing the locked path on a host that has a real key — mirrors `gh = runGh` in
`routes/secrets.ts`. The ticket-runner spawn was left as-is with a one-line comment
documenting the deliberate exclusion (agents get a bigger blast radius from runtime
secrets). No `.env` file is written.

**Files changed:** `packages/api/src/routes/server.ts` (helper + spawn env + runner
comment), `packages/api/src/routes/server.test.ts` (3 `resolveLaunchEnv` tests — merge
precedence over real Mongo, absent-store degrade, locked-store fallback), PRODUCT.md,
PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md.

`tsc --noEmit` clean; 84/84 api tests pass.
