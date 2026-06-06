# T-052: Deployment blueprint standard + canonical templates

## Goal

Establish the standardized deployment blueprint so every new project adopts the same stack with no re-wiring. This ticket produces the **source-of-truth artifacts** only: a `DEPLOYMENT.md` standard, canonical template files, and a required-secrets/params manifest. The later tickets consume them — T-053 (secrets store) reads the manifest to know what each project needs; T-054 (deploy dashboard) scaffolds the templates and triggers the workflow.

No project-dashboard UI in this ticket beyond wiring the new standard into the existing global-config/sync surface (mirrors how `FRONTEND.md` is distributed).

The canonical stack (already proven in `quickcam` and `pactful`, generalized here + worker added):

| Layer | Tech | Target |
|---|---|---|
| `packages/app` | Vite | Firebase Hosting |
| `packages/api` | Fastify | Cloud Run (`gcloud run deploy --source .`) |
| `packages/worker` | Firebase Functions | `firebase deploy --only functions` |
| `packages/shared` | Zod schemas/types | — |
| DB | MongoDB Atlas | `MONGO_URI` secret |

Deploy runs in **GitHub Actions**, authenticating to GCP with a `GCP_SA_KEY` secret (a service-account JSON key minted locally via `gcloud` and pushed to GitHub). Dialocus never deploys directly.

## Work

1. **`DEPLOYMENT.md`** at the dialocus repo root, the canonical standard. It must document:
   - The canonical monorepo layout: pnpm workspace, `packages/{app, api, shared, worker}` with the role of each (table above).
   - The deploy model: a single `.github/workflows/deploy.yml` with three jobs (FE → Firebase Hosting, API → Cloud Run, worker → Firebase Functions), triggered on `push: main` **and** `workflow_dispatch` (the dispatch trigger is what T-054's Deploy button uses).
   - CI auth: `google-github-actions/auth` with `credentials_json: ${{ secrets.GCP_SA_KEY }}`. Include the exact local command to mint the key: `gcloud iam service-accounts keys create key.json --iam-account=<sa>@<project>.iam.gserviceaccount.com`, and note the value is then stored in the secrets store and pushed to GitHub (T-053).
   - Env injection: secrets passed to Cloud Run via `--set-env-vars`, and to the build steps as needed.
   - The required vs optional secrets and the per-project params (see manifest below).
   - Optional modules (documented as "not yet automated"): Firebase Auth providers, task scheduling, notifications/Resend.

2. **Canonical templates** under `templates/deploy/` in dialocus (these are what T-054 copies into a project, with placeholder substitution):
   - `deploy.yml` — generalize `quickcam/.github/workflows/deploy.yml`: keep the GCP auth + Cloud Run + Firebase Hosting jobs, **add** a Firebase Functions job for the worker, and add a `workflow_dispatch:` trigger alongside `push`. Use placeholder tokens for per-project values: `__GCP_PROJECT__`, `__REGION__`, `__API_SERVICE__`, `__FIREBASE_PROJECT__`, `__HOSTING_SITE__`.
   - `firebase.json` — hosting (serving `packages/app/dist`) + functions (pointing at `packages/worker`).
   - `deploy-manifest.json` — the machine-readable contract the other tickets read:
     ```json
     {
       "secrets": [
         { "name": "GCP_SA_KEY", "required": true, "description": "GCP service-account JSON for CI deploy" },
         { "name": "MONGO_URI", "required": true, "description": "MongoDB Atlas connection string" },
         { "name": "ANTHROPIC_API_KEY", "required": true, "description": "Anthropic API key" },
         { "name": "OPENAI_API_KEY", "required": false, "description": "OpenAI API key" },
         { "name": "RESEND_API_KEY", "required": false, "description": "Resend API key (notifications)" }
       ],
       "params": [
         { "name": "gcpProject", "description": "GCP project id" },
         { "name": "region", "description": "Cloud Run region, e.g. us-central1" },
         { "name": "apiServiceName", "description": "Cloud Run service name for the API" },
         { "name": "firebaseProject", "description": "Firebase project id" },
         { "name": "hostingSite", "description": "Firebase Hosting site id" }
       ]
     }
     ```
   - Add a `templates/deploy/CLAUDE.md` explaining these are canonical deploy assets distributed into managed projects (do not edit per-project copies; edit here).

3. **Distribute `DEPLOYMENT.md` as a standard**, following the `FRONTEND.md`/`STANDARDS.md` precedent exactly:
   - Add `deploymentMd` to `GlobalConfigSchema` and `UpdateGlobalConfigSchema` in `packages/shared/src/schemas/global-config.ts`.
   - In `packages/api/src/routes/sync.ts` `syncProject()`, write `DEPLOYMENT.md` into the project dir when `config.deploymentMd` is set (sibling of the others).
   - Add a `DEPLOYMENT.md` editor field to the global settings UI (`packages/app/src/components/global-settings.tsx`), matching the existing standards editors. Every action keeps its existing save feedback (disabled/loading + success), per FRONTEND.md.

Keep the `deploy-manifest.json` schema in `@dialocus/shared` (a Zod `DeployManifestSchema`) so T-053/T-054 can import and validate it rather than re-deriving the shape.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing. (Likely: note the standardized deployment blueprint exists.)

**PRODUCT_ZOOMED.md** — full product detail.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns. (Likely: add a "Deploy Blueprint" subsystem entry — canonical templates under `templates/deploy/`, the manifest contract, DEPLOYMENT.md distributed via sync.)

**ENGINEERING_ZOOMED.md** — full engineering detail: the manifest schema, placeholder tokens, and how T-053/T-054 consume them.

Update these when your ticket changes how something works. If nothing needed updating, say why.

## QA Flows

<!-- Verified by a separate gstack QA agent. Do not write test infrastructure from this. -->

- User opens Global Settings, sees a Deployment standard editor, edits it, and Save shows success feedback.
- User clicks Sync on a project (or Sync All); `DEPLOYMENT.md` is written into the project directory alongside `FRONTEND.md`/`STANDARDS.md`.

## Changes

**Created (source-of-truth artifacts):**
- `DEPLOYMENT.md` (repo root) — the canonical deployment blueprint standard (layout, deploy model, CI auth, env injection, secrets/params, optional modules).
- `templates/deploy/deploy.yml` — generalized 3-job GitHub Actions workflow (API→Cloud Run, frontend→Firebase Hosting, worker→Firebase Functions) with `workflow_dispatch` + `__TOKEN__` placeholders.
- `templates/deploy/firebase.json` — hosting (`packages/app/dist`) + functions (`packages/worker`).
- `templates/deploy/deploy-manifest.json` — machine-readable secrets/params contract.
- `templates/deploy/CLAUDE.md` — explains these are canonical, do-not-edit-per-project assets + token→param mapping.
- `packages/shared/src/schemas/deploy-manifest.ts` — `DeployManifestSchema` (+ `DeploySecretSchema`, `DeployParamSchema`) so T-053/T-054 import rather than re-derive the shape.

**Modified (distribute DEPLOYMENT.md as a standard, mirroring FRONTEND.md/STANDARDS.md):**
- `packages/shared/src/index.ts` — export deploy-manifest schema.
- `packages/shared/src/schemas/global-config.ts` — add `deploymentMd` to `GlobalConfigSchema` + `UpdateGlobalConfigSchema`.
- `packages/api/src/routes/global-config.ts` — add `deploymentMd: ''` to the empty-config default.
- `packages/api/src/routes/sync.ts` — write `DEPLOYMENT.md` into the project dir when `config.deploymentMd` is set.
- `packages/app/src/components/global-settings.tsx` — add a DEPLOYMENT.md editor (`StandardsSection`), extend the `field` union.

**Docs:**
- `PRODUCT.md` / `PRODUCT_ZOOMED.md` — note the standardized deployment blueprint exists; corrected the sync "writes to" list to reflect sibling files (`FRONTEND.md`/`STANDARDS.md`/`DEPLOYMENT.md`/`TEST_SETUP_INSTRUCTIONS.md`).
- `ENGINEERING.md` — Sync subsystem now lists `DEPLOYMENT.md`; added a "Deploy Blueprint" subsystem entry.
- `ENGINEERING_ZOOMED.md` — added a "Deploy Blueprint" section (manifest schema, placeholder→param mapping, workflow jobs, how T-053/T-054 consume it).

**Not changed:** No project-dashboard UI beyond the global-settings editor (deferred to T-054 per ticket). Dialocus itself has no `packages/worker`; the worker job in `deploy.yml` is template-only for managed projects.
