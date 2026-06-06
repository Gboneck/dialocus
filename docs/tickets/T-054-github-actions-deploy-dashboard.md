# T-054: GitHub Actions deploy — scaffold, trigger & status dashboard

## Goal

Let a project adopt the deployment blueprint and deploy from the dashboard. Three capabilities: **scaffold** the canonical deploy files into a project (from T-052's templates), **trigger** a deploy by dispatching the GitHub Actions workflow, and **track** deploy state/history in the project dashboard. Dialocus does not deploy — GitHub Actions does — so this is a trigger + observability layer.

Depends on T-052 (templates + manifest + params) and T-053 (secrets must be set/pushed before a deploy will succeed).

## Work

### Deploy config (Mongo — non-secret)
Add nullable fields to `ProjectSchema` / `UpdateProjectSchema` (`packages/shared/src/schemas/project.ts`) and edit them in the UI:
`gcpProject`, `region`, `apiServiceName`, `firebaseProject`, `hostingSite` (the manifest params), plus `deployWorkflow` (default `deploy.yml`), `deployRef` (default `main`), and `productionUrl`.

### Scaffold action
- `POST /api/projects/:id/deploy/scaffold` → copy `templates/deploy/{deploy.yml,firebase.json,deploy-manifest.json}` from dialocus into the project (`deploy.yml` → `.github/workflows/deploy.yml`, `deploy-manifest.json` → `.dialocus/deploy-manifest.json`), substituting the `__GCP_PROJECT__`/`__REGION__`/`__API_SERVICE__`/`__FIREBASE_PROJECT__`/`__HOSTING_SITE__` placeholders from the project's config fields. 400 if required params are unset. This is the same "dialocus owns the canonical file, copies it in at runtime" pattern as `run-tickets.sh` (see `server.ts` `dialocusRoot()` + the copy in the tickets/run route).

### Trigger
- `POST /api/projects/:id/deploy` (cwd = project dir):
  - 400 if deploy config is incomplete, or git remote / `gh` auth missing (surface gh's message).
  - Resolve the SHA of `deployRef` (`git rev-parse <ref>` or via gh) to record what's being deployed.
  - `gh workflow run <deployWorkflow> --ref <deployRef>`.
  - **Run-id capture (known gh quirk):** `gh workflow run` does not return the run id. After dispatching, poll `gh run list --workflow <deployWorkflow> --branch <deployRef> --event workflow_dispatch --limit 5 --json databaseId,headSha,createdAt,url,status` and select the run created just after the trigger. Document this clearly in code.
  - Insert a `deployments` Mongo record: `{ id, projectId, sha, ref, triggeredAt, workflowRunId, runUrl, status: 'queued', conclusion: null }`. Add a Zod `DeploymentSchema` in `@dialocus/shared`.

### Status (lazy refresh on read — no background worker)
- `GET /api/projects/:id/deployments` → return history, latest first. Before returning, for any record in a non-terminal state (`queued`/`in_progress`), call `gh run view <workflowRunId> --json status,conclusion,url` (cwd = project dir) and update the Mongo record. Map GitHub `conclusion` → `success`/`failed`/`cancelled`; in-flight `status` → `queued`/`in_progress`.

### UI — new "Deploy" subtab in Project Settings (`project-settings.tsx`)
- Add `'deploy'` to the `SettingsTab` union + tab button.
- **Config** section: the deploy fields above, with Save feedback.
- **Scaffold** button (feedback; success = files written). Disable/explain if params incomplete.
- **Deploy** button → triggers; while a deploy is non-terminal, poll `deployments` via TanStack Query `refetchInterval` (fast while active, slow when terminal — mirror the `ticketQueue` pattern in this same file). Per FRONTEND.md, the button shows loading/disabled immediately.
- **Status**: latest deploy as a colored-dot badge (idle / deploying / success / failed — reuse the badge styling already in this file), the deployed SHA + time, and a **Production URL** link (`productionUrl`).
- **History**: a list/timeline of recent deploys (rows with faint dividers per FRONTEND.md — these are rows, not cards), each linking out to its GitHub Actions run (`runUrl`).
- If a deploy is already in flight when the user clicks Deploy, allow it but show a "deploy already running" note (GitHub manages concurrency) — not a hard block.

`gh` is assumed installed + authenticated on the host. All gh failures return structured errors surfaced in the UI, never swallowed.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — add deployment (scaffold/trigger/status) to "What's Built".

**PRODUCT_ZOOMED.md** — the deploy state machine (queued → in_progress → success/failed/cancelled), trigger-vs-observe division of labor, the "deploy happens in GitHub Actions" rule.

**ENGINEERING.md** — add a "Deploy" subsystem: scaffold copy, `gh workflow run` trigger, lazy-refresh status from `gh run view`, `deployments` collection.

**ENGINEERING_ZOOMED.md** — the run-id capture quirk, the lazy-refresh-on-read approach (why no worker), the SHA-capture step, Mongo record shape.

Update these when your ticket changes how something works. If nothing needed updating, say why.

## QA Flows

<!-- Verified by a separate gstack QA agent. Do not write test infrastructure from this. -->

- User opens a project's Deploy tab, fills in the deploy config, Saves, and sees success feedback.
- User clicks Scaffold; `.github/workflows/deploy.yml` and `firebase.json` appear in the project with placeholders filled from the config.
- User clicks Deploy; a new deployment row appears with a status badge that updates as the run progresses, and a link to the GitHub Actions run.
- The latest deploy's status, deployed SHA/time, and a clickable Production URL are visible.

## Changes

**Shared schemas:** Added the eight deploy-config fields (`gcpProject`, `region`, `apiServiceName`, `firebaseProject`, `hostingSite`, `deployWorkflow`, `deployRef`, `productionUrl`) to `ProjectSchema` (optional) and `UpdateProjectSchema` (optional+nullable). New `packages/shared/src/schemas/deployment.ts` with `DeployStatusSchema` (`queued`/`in_progress`/`success`/`failed`/`cancelled`) and `DeploymentSchema`, exported from `index.ts`.

**API (`packages/api/src/routes/deploy.ts`, new):**
- `POST /deploy/scaffold` — copies the three templates into the project (`deploy.yml`→`.github/workflows/`, `firebase.json`→root, `deploy-manifest.json`→`.dialocus/` verbatim), substituting the five `__TOKEN__` placeholders. 400 if any required param is unset.
- `POST /deploy` — `git rev-parse <ref>` for the SHA, `gh workflow run`, run-id capture by polling `gh run list` (newest workflow_dispatch run at/after the trigger, with a 10s skew buffer, up to 6 attempts), then inserts a `deployments` record (`status: 'queued'`). Surfaces git/gh stderr as 400.
- `GET /deployments` — history latest-first; lazily refreshes any non-terminal record from `gh run view` before responding (no worker). Registered in `index.ts`.

**Frontend:** `deployApi` (scaffold/trigger/list) added to `api.ts`. New `deploy-settings.tsx` (status badge, Deploy + Scaffold buttons gated on saved params with a missing-params hint, `deployments` polled via `refetchInterval` — 4s active / 20s idle, history rows with faint dividers linking to each run, config form with Save). Wired as a new `'deploy'` subtab in `project-settings.tsx`.

**Docs:** PRODUCT.md (What's Built), PRODUCT_ZOOMED.md (Deploy Dashboard section: state machine + trigger-vs-observe + "deploys run in GitHub Actions"), ENGINEERING.md (Deploy subsystem + `deployments` collection), ENGINEERING_ZOOMED.md (run-id capture quirk, lazy-refresh rationale, SHA capture, Mongo record shape) all updated.

**Verification:** `tsc --noEmit` clean across shared/api/app; app production build clean. API exercised via curl (scaffold writes correctly-substituted files to a throwaway project; `GET /deployments` returns `[]`; 400 on incomplete config). Deploy tab visually verified in-browser (renders, correct disabled/hint state, no console errors). `gh`-backed trigger/refresh not exercised against a live workflow run.
