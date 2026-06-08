# T-057: Canonical stack skeleton (`templates/skeleton/`)

## Goal

Give dialocus a single source-of-truth, runnable skeleton of the canonical deploy
stack, so the bootstrap wizard (T-059) can lay down a new project that boots before
any coding agent touches it.

Today `templates/deploy/` holds the *deploy* artifacts (`deploy.yml`, `firebase.json`,
`deploy-manifest.json`) but there is **no template for the actual app code**. The
`DEPLOYMENT.md` blueprint describes the layout in prose; this ticket makes it
concrete and copyable. This follows the established "dialocus owns the canonical
file/tree and copies it into the project at runtime" pattern (`run-tickets.sh`,
`templates/deploy/*`).

This ticket is **only the template tree**. No wizard, no API, no provisioning. It
must be independently verifiable: copy the tree somewhere, run `pnpm install`, and
both the API and the app must boot.

## Work

> **Resume note — work is partially complete.** A prior run generated the
> `templates/skeleton/` tree (all four packages with `src/`, plus root
> `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`,
> `CLAUDE.md`) and informally verified it boots, but the run **died before closing
> out** — QA never ran, `## Changes` is unfilled, the docs decision wasn't made, and
> nothing was committed. **Do not blindly regenerate.** Start by reading what's
> already on disk, run the Verification checklist below against it, and only
> change/add what's missing or wrong. Then finalize (Verification recorded in
> `## Changes`, doc decision, commit). If the existing tree fully passes, the job is
> mostly confirmation + closeout, not rebuilding.

Target state — `templates/skeleton/` is a runnable pnpm workspace matching the
canonical layout in `DEPLOYMENT.md`:

| Package | Tech | Minimum runnable content |
|---|---|---|
| `packages/app` | Vite + React + TS (strict) | Vite app that renders a placeholder page and calls `GET /api/health`, rendering the result. TanStack Router + TanStack Query wired per STANDARDS (even if one route). Tailwind configured. |
| `packages/api` | Fastify + TS (strict) | Fastify server with a `GET /api/health` route returning `{ ok: true }`. Reads `MONGO_URI` from env and connects to Mongo on boot using the native driver (no ORM); health route does not require the DB so it boots without Atlas. |
| `packages/worker` | Firebase Functions + TS | A single trivial exported function (e.g. an HTTP `health` function or a no-op scheduled function) that builds and is picked up by `firebase deploy --only functions`. |
| `packages/shared` | Zod + TS | One example schema exported via `z.infer` (e.g. a `HealthSchema`), imported by both `app` and `api` to prove the shared-types wiring. Built, not deployed. |

Workspace-level requirements:

- Root `package.json` defining the pnpm workspace, plus `pnpm-workspace.yaml`.
- Root scripts mirroring dialocus's ergonomics: `pnpm install && pnpm dev` brings up
  app + api (pick two ports; document them in the skeleton's root `CLAUDE.md`). Match
  the dual-port dev pattern dialocus itself uses.
- TypeScript strict mode everywhere; `tsconfig` base + per-package configs.
- A root `.gitignore` that ignores at least `node_modules`, `dist`, `.env`, and
  build output. (The secrets store appends `.env` on write, but the skeleton should
  ship ignoring it already.)
- A root `CLAUDE.md` for the generated project explaining the stack and how to run
  it — this is the *new project's* CLAUDE.md baseline, distinct from the synced
  standards. Note: the bootstrap wizard will **overwrite** `CLAUDE.md` and the
  standards files via the existing sync path (T-002/sync.ts), so keep this minimal;
  it is the pre-sync fallback.
- A `CLAUDE.md` inside `templates/skeleton/` itself (for dialocus maintainers)
  explaining: this is canonical, edit here not in generated projects, and listing
  the `__TOKEN__` placeholders (below).

### Placeholder tokens

Reuse the **same token convention** as `templates/deploy/` so the wizard substitutes
both trees with one mechanism. Where the skeleton needs project-specific values, use
the existing tokens (`__GCP_PROJECT__`, `__REGION__`, `__API_SERVICE__`,
`__FIREBASE_PROJECT__`, `__HOSTING_SITE__`). If the skeleton needs the human project
name (e.g. in `package.json` `"name"`, page title), introduce **one** new token
`__PROJECT_NAME__` and document it in `templates/skeleton/CLAUDE.md` and in
`templates/deploy/CLAUDE.md`'s token table so the mapping stays in one place.

Do not invent tokens the wizard won't substitute. If a value has a sensible default
(ports, etc.), hard-code the default rather than tokenizing.

### Constraints / non-goals

- **Do not** wire this into any API route or the wizard — that's T-059. No code
  outside `templates/skeleton/` (except the token-table line added to
  `templates/deploy/CLAUDE.md`).
- **Do not** add real business logic. The placeholder health flow is the whole point:
  prove the stack boots and the packages reference each other correctly.
- Keep it lean — every file must justify itself (STANDARDS "every file needs a reason
  to exist"). A reviewer should be able to read the whole tree quickly.
- The skeleton's `firebase.json` already exists canonically in `templates/deploy/` and
  is scaffolded separately by the deploy flow — **do not** duplicate it into the
  skeleton. The skeleton is app code; `templates/deploy/` is deploy config. Keep that
  seam clean.

### Verification — this is the gate; do not close the ticket until every item passes

Verify against a **fresh copy of the canonical `templates/skeleton/` tree** — copy it
to a clean temp dir and substitute the `__TOKEN__` placeholders with dummy values
there. Do **not** verify against any leftover temp dir from the prior run (e.g. an old
`/tmp/skeleton-check`); a stale copy can pass while the canonical source is broken.
The source of truth being validated is `templates/skeleton/` in this repo.

Run, in order, and confirm each:

1. `pnpm install` completes with no errors.
2. `pnpm typecheck` (or `tsc -b`) is clean across all four packages — strict mode.
3. `pnpm build` builds every package, including the Vite app build.
4. `pnpm dev` brings up app + api; `GET /api/health` returns `{ "ok": true }` both
   directly and through the app's Vite proxy.
5. The app page loads, renders the health result, and has **no browser console
   errors** — visually verified per STANDARDS (the QA runner / a browser check).
6. `packages/shared` is imported by both `app` and `api` (the shared-types wiring is
   real, not decorative).
7. No stray files or leftover business logic beyond the placeholder health flow; the
   tree reads lean.

**Record the exact commands and their results in `## Changes`.** If any step fails,
fix the canonical tree and re-run from step 1. Only when all seven pass — plus the
doc decision is made and the work committed — is the ticket done.

If a prior run already produced passing evidence, you must still re-run this checklist
yourself against the current `templates/skeleton/` and capture fresh output — inherited
claims don't count.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

At minimum: add `templates/skeleton/` to the engineering docs as a new canonical
asset tree (sibling concept to `templates/deploy/`), and note the `__PROJECT_NAME__`
token if you added it.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

N/A — this ticket adds a template tree with no dialocus UI surface. Verification is
the boot check described under "Verification" (run manually, recorded in `## Changes`),
not a browser flow in dialocus.

## Changes

**Outcome:** The `templates/skeleton/` tree left on disk by the prior run was already
complete and correct. This run confirmed it (no code regenerated), made the doc
decision, and closed out. No source files in the skeleton were changed.

### Verification (run against a fresh copy, not the prior run's temp dir)

Copied canonical `templates/skeleton/` → `/tmp/skeleton-verify`, substituted
`__PROJECT_NAME__` → `skeleton-demo` (all occurrences; `grep -rl __PROJECT_NAME__`
returned nothing after). Toolchain: node v22.18.0, pnpm 10.27.0.

1. **`pnpm install`** — PASS. 5 workspace projects, done in 4.7s, no errors. (pnpm
   ignored esbuild/firebase build scripts; harmless — Vite ships its own esbuild.)
2. **`pnpm typecheck`** (`tsc --noEmit`, strict) — PASS across all four packages
   (shared, worker, api, app), zero errors.
3. **`pnpm build`** — PASS. shared/worker/api via `tsc`; app via `tsc --noEmit &&
   vite build` (176 modules, `dist/` emitted: index.html + css + js).
4. **`pnpm dev`** — PASS. app on 5173, api on 5174. `curl localhost:5174/api/health`
   → `{"ok":true}` (direct) and `curl localhost:5173/api/health` → `{"ok":true}`
   (through the Vite proxy). API logged "MONGO_URI not set — starting without a
   database connection" then served health, confirming boot-without-Atlas.
5. **Browser check** (gstack browse, headless Chromium) — PASS. `http://localhost:5173`
   rendered "skeleton-demo" + "API health: ok" (emerald), Tailwind dark theme applied,
   `console --errors` → "(no console errors)". `<title>` resolved to `skeleton-demo`.
6. **shared imported by both** — PASS. `packages/app/src/app.tsx` and
   `packages/api/src/index.ts` both `import { HealthSchema } from '@skeleton-demo/shared'`;
   the same schema validates the API response and parses the app fetch.
7. **Lean tree, no stray files** — PASS. 31 files, all justified; only the placeholder
   health flow, no leftover business logic.

Temp dir, dev servers, and browse server were torn down after verification.

### Files created (prior run; confirmed this run)

`templates/skeleton/` — root `package.json`, `pnpm-workspace.yaml`, `tsconfig.base.json`,
`.gitignore`, `CLAUDE.md` (maintainer), `CLAUDE.project.md` (generated-project baseline);
`packages/app` (Vite+React+TanStack+Tailwind: `package.json`, `tsconfig.json`,
`vite.config.ts`, `vite-env.d.ts`, `index.html`, `postcss.config.js`,
`tailwind.config.js`, `src/{main.tsx,app.tsx,index.css}`, `CLAUDE.md`); `packages/api`
(Fastify+Mongo: `package.json`, `tsconfig.json`, `src/{index.ts,db.ts}`, `CLAUDE.md`);
`packages/worker` (Firebase Functions: `package.json`, `tsconfig.json`, `src/index.ts`,
`CLAUDE.md`); `packages/shared` (Zod: `package.json`, `tsconfig.json`,
`src/index.ts`, `src/schemas/health.ts`, `CLAUDE.md`).

### Files modified this run

- `templates/deploy/CLAUDE.md` — `__PROJECT_NAME__` added to the token table + a note
  pointing at `templates/skeleton/CLAUDE.md` (prior run; left uncommitted).
- `ENGINEERING.md` — new **Stack Skeleton** key-subsystem bullet (sibling to Deploy
  Blueprint), noting the layout, the `__PROJECT_NAME__` token, and the no-`firebase.json`
  seam.
- `ENGINEERING_ZOOMED.md` — new **Stack Skeleton** section (layout per package, token
  convention, the two CLAUDE.md files, the no-`firebase.json` sharp edge).

### Doc decision

- **PRODUCT.md / PRODUCT_ZOOMED.md — intentionally unchanged.** T-057 adds an internal
  canonical asset tree with no dialocus UI or product surface; nothing user-visible
  changes (no new state machine, business rule, or data shape). The product story —
  "bootstrap lays down a project that already boots" — belongs to the wizard tickets
  (T-059 orchestration, T-060 UI) and will be documented there.
- **ENGINEERING.md / ENGINEERING_ZOOMED.md — updated** as above (the ticket's minimum:
  skeleton recorded as a canonical asset tree sibling to `templates/deploy/`, plus the
  `__PROJECT_NAME__` token).

### New token

`__PROJECT_NAME__` — the project's npm-safe slug. Used for workspace package scopes
(`@__PROJECT_NAME__/{app,api,worker,shared}`), `index.html` `<title>`, the app page
heading, and `CLAUDE.project.md`. Documented in `templates/skeleton/CLAUDE.md` and in
`templates/deploy/CLAUDE.md`'s token table.
