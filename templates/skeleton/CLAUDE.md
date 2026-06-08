# templates/skeleton — Canonical Stack Skeleton

**Purpose:** Source-of-truth, runnable skeleton of the canonical app stack. The
bootstrap wizard (T-059) copies this tree into a new project so it boots *before*
any coding agent touches it. Sibling to `templates/deploy/`: that holds deploy
config (`deploy.yml`, `firebase.json`, `deploy-manifest.json`); this holds the
**app code** those artifacts deploy. The blueprint prose lives in repo-root
`DEPLOYMENT.md`; this makes it concrete and copyable.

**Status:** stable (canonical source). Consumed by T-059 (bootstrap wizard).

## What's here

A pnpm workspace matching the canonical layout: `packages/{app,api,worker,shared}`,
a root `package.json` + `pnpm-workspace.yaml`, `tsconfig.base.json`, and a
`.gitignore`. App on port 5173, API on 5174. The placeholder flow — app fetches
`GET /api/health`, validated by `shared`'s `HealthSchema` — proves the packages
boot and reference each other. Each package has its own CLAUDE.md.

## Gotcha — edit here, not in generated projects

This is canonical. Edit the skeleton here; generated projects pick up changes when
T-059 re-scaffolds. This mirrors `templates/deploy/*`, `run-tickets.sh`, and the
standards files — dialocus owns the tree and copies it at runtime.

**`firebase.json` is intentionally absent** — it lives canonically in
`templates/deploy/` and is scaffolded by the deploy flow. The skeleton is app
code; `templates/deploy/` is deploy config. Keep that seam clean.

## The two CLAUDE.md files

- **`CLAUDE.md`** (this file) — for dialocus maintainers. **Not** copied into
  generated projects.
- **`CLAUDE.project.md`** — the generated project's baseline root CLAUDE.md. T-059
  lays it down as `<project>/CLAUDE.md`, then the sync path (T-002) overwrites it
  with the synced standards. It is the minimal pre-sync fallback — keep it small.

## Placeholder tokens

The skeleton reuses the **same `__TOKEN__` convention** as `templates/deploy/` so
the wizard substitutes both trees with one mechanism. Existing deploy tokens
(`__GCP_PROJECT__`, `__REGION__`, `__API_SERVICE__`, `__FIREBASE_PROJECT__`,
`__HOSTING_SITE__`) are **not** used here — those belong to deploy config.

The skeleton introduces **one** new token:

| Token | Meaning | Where it appears |
|---|---|---|
| `__PROJECT_NAME__` | The project's npm-safe slug (lowercase, hyphens, no spaces) | root + per-package `package.json` `name` (`@__PROJECT_NAME__/*`), workspace import specifiers, `index.html` `<title>`, the app page heading, `CLAUDE.project.md` |

`__PROJECT_NAME__` must be a valid npm package-name segment because it forms the
workspace scope (`@__PROJECT_NAME__/shared`). It also shows in the page title —
acceptable for a placeholder; real branding replaces it later.

This token is also recorded in `templates/deploy/CLAUDE.md`'s token table so the
full token → meaning mapping stays discoverable in one place.

## Verifying it boots

```sh
cp -R templates/skeleton /tmp/skeleton-check && cd /tmp/skeleton-check
grep -rl '__PROJECT_NAME__' . | xargs sed -i '' 's/__PROJECT_NAME__/skeleton-demo/g'
pnpm install
pnpm dev   # app → http://localhost:5173, api → http://localhost:5174
curl http://localhost:5174/api/health   # {"ok":true}
```
