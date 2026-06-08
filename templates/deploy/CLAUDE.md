# templates/deploy — Canonical Deploy Assets

**Purpose:** Source-of-truth deploy files copied into every managed project. The
canonical deployment blueprint is documented in the repo-root `DEPLOYMENT.md`;
these are the concrete artifacts that blueprint scaffolds.

**Status:** stable (source artifacts). Consumed by T-053 (secrets store) and
T-054 (deploy dashboard).

## Key files

- `deploy.yml` — GitHub Actions workflow with three jobs (API → Cloud Run,
  frontend → Firebase Hosting, worker → Firebase Functions). Triggers on
  `push: main` and `workflow_dispatch` (the dispatch trigger is what T-054's
  Deploy button fires).
- `firebase.json` — Firebase Hosting (serves `packages/app/dist`, rewrites
  `/api/**` to Cloud Run) + Functions (points at `packages/worker`).
- `deploy-manifest.json` — the machine-readable contract: required/optional
  secrets and per-project params. Validated by `DeployManifestSchema` in
  `@dialocus/shared`.

## Placeholder tokens

`deploy.yml` and `firebase.json` use `__TOKEN__` placeholders. T-054 substitutes
them from a project's params (`deploy-manifest.json` `params`):

| Token | Manifest param |
|---|---|
| `__GCP_PROJECT__` | `gcpProject` |
| `__REGION__` | `region` |
| `__API_SERVICE__` | `apiServiceName` |
| `__FIREBASE_PROJECT__` | `firebaseProject` |
| `__HOSTING_SITE__` | `hostingSite` |

The skeleton tree (`templates/skeleton/`) reuses this same `__TOKEN__` mechanism
and adds one token of its own — `__PROJECT_NAME__`, the project's npm-safe slug
used for package names and the page title. It is **not** a deploy param; see
`templates/skeleton/CLAUDE.md` for its full usage.

## Gotcha

**Do not edit per-project copies.** These are canonical. Edit here; downstream
projects pick up changes when T-054 re-scaffolds. This mirrors how `run-tickets.sh`
and the standards files (`FRONTEND.md`/`STANDARDS.md`/`DEPLOYMENT.md`) are
distributed rather than hand-maintained per repo.
