# packages/worker — Firebase Functions

**Purpose:** Background and scheduled work. Deploys via `firebase deploy --only
functions`; the canonical `firebase.json` (in `templates/deploy/`) points its
`functions.source` here.

**Key files:**
- `src/index.ts` — exports the `health` HTTP function (the trivial placeholder).

**Patterns:** Each exported value from `src/index.ts` becomes a deployed function.
`tsc` compiles `src/` → `lib/`; `main` points at `lib/index.js`, which is what the
Functions runtime loads.

**Gotcha:** This package does **not** import `@__PROJECT_NAME__/shared` — it builds
and deploys independently. There is no `dev` script; it is build-only (the root
`pnpm dev` runs `app` + `api`). `lib/` is gitignored build output.

**Status:** stable skeleton.
