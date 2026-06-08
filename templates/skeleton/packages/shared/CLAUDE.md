# packages/shared — Source-of-truth types

**Purpose:** Zod schemas shared across `app`, `api`, and `worker`. A schema here
is the single definition of a data shape; `z.infer` derives the TypeScript type
so validation and types never drift.

**Key files:**
- `src/schemas/health.ts` — `HealthSchema` / `Health`, the example proving the
  shared-types wiring (imported by both `app` and `api`).
- `src/index.ts` — re-exports every schema; this is the package's only entry.

**Patterns:** Schema is the source of truth — define with `z.object(...)`, export
the `z.infer` type alongside it. Add new schemas under `src/schemas/` and re-export
from `index.ts`.

**Gotcha:** `main`/`types` point at `src/index.ts` (raw TS) so `app` (Vite) and
`api` (tsx) consume the source directly in dev — no build step needed locally. The
`build` script (`tsc` → `dist/`) exists only because the canonical `deploy.yml`
runs `pnpm --filter "*shared" build` in CI.

**Status:** stable skeleton.
