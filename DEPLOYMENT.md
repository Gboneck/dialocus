# DEPLOYMENT.md — Deployment Blueprint Standard

*The canonical deploy stack for every managed project. If a project follows this, it deploys with no re-wiring.*

This standard is distributed into each project on sync (alongside `FRONTEND.md`
and `STANDARDS.md`). The concrete artifacts it describes live in
`templates/deploy/` and are scaffolded into a project by the Deploy dashboard
(T-054); the required secrets are provisioned by the secrets store (T-053).

---

## Canonical monorepo layout

A pnpm workspace with four packages:

| Package | Tech | Role | Deploy target |
|---|---|---|---|
| `packages/app` | Vite (React) | Frontend SPA | Firebase Hosting |
| `packages/api` | Fastify | HTTP API | Cloud Run (`gcloud run deploy --source .`) |
| `packages/worker` | Firebase Functions | Background / scheduled work | `firebase deploy --only functions` |
| `packages/shared` | Zod schemas + types | Source-of-truth types shared by app/api/worker | — (built, not deployed) |

Database is **MongoDB Atlas**, reached via the `MONGO_URI` secret.

---

## Deploy model

A single `.github/workflows/deploy.yml` with three jobs:

1. **API → Cloud Run** — `gcloud run deploy <service> --source .`
2. **Frontend → Firebase Hosting** — build `packages/app`, `firebase deploy --only hosting`
3. **Worker → Firebase Functions** — build `packages/worker`, `firebase deploy --only functions`

Triggered on:

- `push:` to `main` — deploy on every merge.
- `workflow_dispatch:` — manual trigger. This is what the Deploy dashboard
  (T-054) fires via the GitHub `workflow_dispatch` API for one-click deploys.

**Dialocus never deploys directly.** All deploys run in GitHub Actions.

---

## CI auth

Jobs authenticate to GCP with `google-github-actions/auth`, reading a
service-account JSON key from the `GCP_SA_KEY` secret:

```yaml
- uses: google-github-actions/auth@v2
  with:
    credentials_json: ${{ secrets.GCP_SA_KEY }}
```

Mint the service-account key locally with `gcloud`:

```sh
gcloud iam service-accounts keys create key.json \
  --iam-account=<sa>@<project>.iam.gserviceaccount.com
```

The resulting JSON value is stored in the secrets store (T-053) and pushed to
GitHub as the `GCP_SA_KEY` repository secret. The same store pushes the rest of
the required secrets (below) to GitHub so CI can read them.

---

## Env injection

- **API (Cloud Run):** secrets are passed at deploy time via
  `--set-env-vars "NODE_ENV=production,MONGO_URI=${{ secrets.MONGO_URI }},ANTHROPIC_API_KEY=${{ secrets.ANTHROPIC_API_KEY }}"`.
  Add a project's optional secrets (e.g. `OPENAI_API_KEY`, `RESEND_API_KEY`) to
  this list as the project needs them.
- **Build steps:** any value the Vite build needs is injected into the build
  job's environment from the same GitHub secrets.

---

## Secrets & params

The machine-readable contract lives in `templates/deploy/deploy-manifest.json`
and is validated by `DeployManifestSchema` in `@dialocus/shared`. T-053 reads it
to know what each project must provide; T-054 reads it to scaffold and to surface
missing params.

**Secrets** (pushed to GitHub, read by CI):

| Secret | Required | Description |
|---|---|---|
| `GCP_SA_KEY` | yes | GCP service-account JSON for CI deploy |
| `MONGO_URI` | yes | MongoDB Atlas connection string |
| `ANTHROPIC_API_KEY` | yes | Anthropic API key |
| `OPENAI_API_KEY` | no | OpenAI API key |
| `RESEND_API_KEY` | no | Resend API key (notifications) |

**Params** (per-project values substituted into the templates):

| Param | Description |
|---|---|
| `gcpProject` | GCP project id |
| `region` | Cloud Run region, e.g. `us-central1` |
| `apiServiceName` | Cloud Run service name for the API |
| `firebaseProject` | Firebase project id |
| `hostingSite` | Firebase Hosting site id |

The templates carry `__TOKEN__` placeholders (`__GCP_PROJECT__`, `__REGION__`,
`__API_SERVICE__`, `__FIREBASE_PROJECT__`, `__HOSTING_SITE__`) that T-054
substitutes from these params. See `templates/deploy/CLAUDE.md` for the
token → param mapping.

---

## Optional modules

Documented for awareness, **not yet automated** by this blueprint:

- **Firebase Auth providers** — enabling Google/email/etc. sign-in.
- **Task scheduling** — Cloud Scheduler / Firebase scheduled functions.
- **Notifications / Resend** — transactional email via `RESEND_API_KEY`.

Wire these per-project until the blueprint absorbs them.
