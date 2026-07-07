# T-091: Configurable model for the ticket-execution agent (run-tickets.sh)

## Goal

T-090 made the four **in-app** `claude` spawns configurable (chat / summarize / proposals /
draft-ticket). It deliberately left out the most important and most expensive spawn of all: the
**ticket-execution agent** — the coding agent that `scripts/run-tickets.sh` spawns to actually
implement a ticket. It is hardcoded to `--model claude-opus-4-8` in four places and there is no way
to point it at a different model (e.g. run cheaper tickets on a smaller model, or pin a specific
version).

Make the ticket-execution model configurable via a **fifth global model setting**, `ticketModel`,
consistent with the four added in T-090.

Why this is a separate code path from T-090: `run-tickets.sh` is a **bash script**, not part of the
Node app's `claude-runner.ts`. It is owned by dialocus and copied into each managed project at run
time (the API rewrites the canonical script into `<projectDir>/scripts/run-tickets.sh` right before
launching — see `routes/server.ts` ~line 298), so managed projects never commit it. The model
therefore has to reach the script through the process **environment** the API sets when it spawns
the run, not through a schema the script can't import.

## Work

### 1. Config: fifth model field

Add `ticketModel: z.string().min(1).default(DEFAULT_MODEL)` to `GlobalConfigSchema`
(`packages/shared/src/schemas/global-config.ts`), and `ticketModel: z.string().min(1).optional()`
to `UpdateGlobalConfigSchema`. Reuse the existing `DEFAULT_MODEL` from `packages/shared/src/models.ts`
(added in T-090) so behavior is unchanged until edited. `getConfig`'s schema-parse already backfills
the field on old singletons — no migration.

### 2. API passes the model into the spawned script (env var)

In `packages/api/src/routes/server.ts`, the ticket-run route (the `spawn('bash', args, …)` around
line 325) currently inherits only the API's own env (a deliberate blast-radius choice — see the
comment there; keep that intact, do **not** inject project secrets). Resolve the config and add one
variable:

```typescript
const config = await getConfig()   // imported from './global-config.js'
// ...
const child = spawn('bash', args, {
  cwd: dir,
  stdio: 'ignore',
  detached: true,
  env: { ...process.env, DIALOCUS_TICKET_MODEL: config.ticketModel },
})
```

Name the variable `DIALOCUS_TICKET_MODEL` (matches the existing `DIALOCUS_*` convention, e.g.
`DIALOCUS_PROJECTS_ROOT`, `DIALOCUS_SECRETS_KEY`).

### 3. `scripts/run-tickets.sh` reads the env var, defaults to the current model

Introduce one variable near the top of the script:

```bash
TICKET_MODEL="${DIALOCUS_TICKET_MODEL:-claude-opus-4-8}"
```

Replace the hardcoded `--model claude-opus-4-8` at **all four** `claude` call sites with
`--model "$TICKET_MODEL"`:

- the **coding** agent (~line 557)
- the **coding retry** iteration (~line 658)
- the **QA** check (~line 459)
- the **handoff recovery** call (~line 581)

All four run on the one configured `ticketModel` — the user's mental model is "the run-ticket
agent," and splitting QA/recovery onto a different model is not worth the extra config surface now.
The `:-claude-opus-4-8` fallback means a run started outside the app (script invoked directly) still
works unchanged. Because the API rewrites the canonical script into each managed project before
every run, this change propagates automatically — no per-project commit.

### 4. Frontend: fifth combobox in the Models section

In `components/global-settings.tsx`, add a fifth `ModelCombobox` to the **Models** section from
T-090, labeled **"Ticket execution"**, hydrated from `config.ticketModel` and saved through the same
config-update mutation. Add a one-line helper: "The coding agent that implements queued tickets
(`run-tickets.sh`) — usually the model you most want to get right." Wire `ticketModel` through
`configApi` in `packages/app/src/api.ts` alongside the T-090 fields.

> If T-092 (mobile-friendly combobox) has landed, use whatever `ModelCombobox` looks like then —
> this ticket just adds one more instance of it; it does not care about the combobox internals.

### 5. Tests

- **Schema**: an old config doc missing `ticketModel` parses to `DEFAULT_MODEL`; empty string is
  rejected.
- **Route**: the ticket-run route resolves `config.ticketModel` and includes
  `DIALOCUS_TICKET_MODEL` in the spawned child's env. Prefer asserting on the resolved env object
  (e.g. via a small injectable spawn seam or by asserting the value passed) rather than actually
  launching a run — keep it a unit test, not a live spawn.
- **Script**: a lightweight check that `run-tickets.sh` references `DIALOCUS_TICKET_MODEL` with the
  `claude-opus-4-8` default and uses `"$TICKET_MODEL"` at each `claude` call (a grep-style assertion
  is acceptable given it's bash — no bats harness required).

---

## Doc Changes

**PRODUCT.md** — Extend the model-configuration note from T-090: the ticket-execution agent's model
is now configurable too (a fifth global setting).

**PRODUCT_ZOOMED.md** — Record that `run-tickets.sh` reads `DIALOCUS_TICKET_MODEL` (set by the API
from `GlobalConfig.ticketModel`, default `claude-opus-4-8`) and applies it to all four of its
`claude` calls (coding, retry, QA, handoff-recovery), and that a direct script invocation falls back
to the default.

**ENGINEERING.md** — Note the env-var handoff: the API injects `DIALOCUS_TICKET_MODEL` when spawning
the runner; the runner is a distributed bash script that can't import the config, so env is the seam.

**ENGINEERING_ZOOMED.md** — Document the `ticketModel` field, the `DIALOCUS_TICKET_MODEL` variable,
the four call sites in `run-tickets.sh`, and the deliberate choice to keep the runner's env free of
project secrets while adding only this one variable.

If nothing else needed updating, say why.

## QA Flows

- In Global Settings → Models, set **Ticket execution** to a distinct model, save, reload, confirm
  it persists.
- Start a ticket run from the UI; in the run log, the session-start line (`▶ session started · …`,
  which echoes the agent's model) reflects the configured model rather than always
  `claude-opus-4-8`.
- With no setting ever changed, a ticket run still executes on `claude-opus-4-8` (default unchanged).

## Changes

Added a fifth global model setting, `GlobalConfig.ticketModel` (default `DEFAULT_MODEL`),
that controls the ticket-execution agent `scripts/run-tickets.sh` spawns. Because the
runner is a bash script distributed into each managed project at run time (can't import
the config), the model reaches it through the environment: the ticket-run route resolves
`getConfig()` and spawns the script with a new exported, unit-testable
`resolveTicketRunEnv({ config })` helper (mirroring `resolveLaunchEnv`) that returns
`{ ...process.env, DIALOCUS_TICKET_MODEL: config.ticketModel }` — still no project secrets,
just this one variable. The script reads `TICKET_MODEL="${DIALOCUS_TICKET_MODEL:-claude-opus-4-8}"`
and passes `--model "$TICKET_MODEL"` at all four `claude` call sites (coding, retry, QA,
handoff-recovery); a direct invocation falls back to the prior hardcoded model. The
Global Settings → Models section gained a fifth "Ticket execution" combobox.

**Files changed:**
- `packages/shared/src/schemas/global-config.ts` — `ticketModel` on `GlobalConfigSchema` (default `DEFAULT_MODEL`) + `UpdateGlobalConfigSchema` (optional).
- `packages/api/src/routes/server.ts` — import `getConfig` + `GlobalConfig` type; new `resolveTicketRunEnv` helper; ticket-run route resolves config and passes the env to `spawn`.
- `scripts/run-tickets.sh` — `TICKET_MODEL` var; four `--model "$TICKET_MODEL"` call sites.
- `packages/app/src/components/global-settings.tsx` — fifth `ModelCombobox` ("Ticket execution") with helper text, wired through the config-update mutation.
- Tests: `packages/api/src/routes/global-config.test.ts` (ticketModel backfill + empty-string rejection), `packages/api/src/routes/server.test.ts` (`resolveTicketRunEnv` seam + `run-tickets.sh` grep assertion).
- Docs: PRODUCT.md, PRODUCT_ZOOMED.md (`## Model Selection`), ENGINEERING.md, ENGINEERING_ZOOMED.md.

`packages/app/src/api.ts` needed no change — `configApi.update` takes `UpdateGlobalConfigInput`
generically, so the new field flows through the shared type with no per-field wiring.
