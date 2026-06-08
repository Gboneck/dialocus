# T-059: Bootstrap run orchestration (resumable state machine)

## Goal

Turn the local scaffolding steps and the T-058 provisioning primitives into a single
**persisted, resumable bootstrap run** — an ordered sequence of idempotent steps that
takes a project from nothing-on-disk to fully-wired-and-deploy-ready. The run can be
**aborted** (halts cleanly at the next step boundary), **resumed** (re-enters at the
first incomplete step), and supports **per-resource teardown** of anything already
created.

This ticket is the **backend orchestration + state model + API**. The wizard UI is
T-060. Depends on T-057 (skeleton template) and T-058 (provisioning primitives).

## Work

### Run state model

Add a `bootstrap_runs` collection (one record per project being bootstrapped) and a
Zod schema in `@dialocus/shared` (`schemas/bootstrap-run.ts`, exported from
`index.ts`). The run is the backbone for progress display, abort, teardown, and resume.

```
BootstrapRun {
  id, projectId,
  status: 'running' | 'paused' | 'aborted' | 'failed' | 'completed',
  currentStepKey: string | null,
  steps: BootstrapStep[],
  params: { name, gcpProject, region, apiServiceName, firebaseProject,
            hostingSite, billingAccountId, githubRepo, githubVisibility,
            atlasProjectId?, clusterName?, dbName? },
  createdAt, updatedAt
}
BootstrapStep {
  key, label,
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped',
  detail?: string,           // human progress / last CLI message
  error?: string,            // on failure, the CLI's own stderr
  createdResource?: {        // what to offer for teardown
    kind: 'directory' | 'gcpProject' | 'serviceAccountKey' | 'firebaseHostingSite'
        | 'atlasDbUser' | 'githubRepo',
    ref: string,             // id / path needed to tear it down
  }
}
```

Persist after **every** step transition (mirror the QA runner's status-file
discipline) so the UI polls a faithful picture and a crash is resumable.

### Ordered steps

The run executes these in order. Each step is idempotent (safe to re-run on resume)
and records `createdResource` when it creates something tearable. Group: **local**
steps need only the filesystem/git; **cloud** steps call T-058 primitives and require
the relevant CLI authed.

1. `createProjectRecord` — insert the `projects` doc (name + derived `directory` +
   derived deploy params from `params`). Must exist first so `projectId` keys the
   secrets store and this run. (Idempotent: reuse if the run already created it.)
2. `createDirectory` — `mkdir -p` the project directory. `createdResource: directory`.
3. `gitInit` — `git init` (skip if already a repo).
4. `copySkeleton` — copy `templates/skeleton/` into the directory, substituting the
   `__TOKEN__` placeholders (reuse the substitution approach from
   `routes/deploy.ts` scaffold; include `__PROJECT_NAME__` from T-057).
5. `syncDocs` — write `CLAUDE.md` + standards via the **existing** sync path
   (`routes/sync.ts` `syncProject`). Do not reimplement.
6. `scaffoldDeploy` — call the **existing** `POST /api/projects/:id/deploy/scaffold`
   logic (`templates/deploy/*` with params substituted). Reuse, don't duplicate.
7. `provisionGcp` — `ensureGcpProject` (create + link billing + enable APIs) then
   `createServiceAccountKey`; write the returned key to the secrets store as
   `GCP_SA_KEY` (prod). `createdResource: gcpProject` (+ serviceAccountKey).
8. `provisionFirebase` — `ensureFirebaseProject` + `ensureHostingSite`.
   `createdResource: firebaseHostingSite`.
9. `provisionMongo` — `ensureAtlasDbUser` + `composeMongoUri`; write `MONGO_URI` to the
   store. If `atlas` is unusable, mark the step `skipped` with a detail telling the
   user to paste `MONGO_URI` in the Secrets tab. `createdResource: atlasDbUser`.
10. `collectManualSecrets` — write the user-supplied un-mintable secrets
    (`ANTHROPIC_API_KEY`, optional `OPENAI_API_KEY`/`RESEND_API_KEY`) into the store.
    Values arrive from the wizard (T-060) on the run-start request; never logged.
11. `createGithubRepo` — `ensureRepo` + `pushInitialCommit`. `createdResource:
    githubRepo`.
12. `pushSecrets` — push prod secrets to GitHub via the **existing**
    `POST /api/projects/:id/secrets/push-github`. Reuse.

All secret writes go through `secrets-store.ts` (`readSecretsStore`/`writeSecretsStore`);
shared vs per-env follows the store's invariant (`MONGO_URI` is naturally per-env —
write it to `prod`; the user keeps a `local` value themselves).

### Param derivation (one input → many)

The wizard collects a **project name** + CLI logins (T-060). The orchestration derives
the rest, which the user can override before the run starts:

- `directory` = `<projectsRoot>/<slug(name)>` — add a `projectsRoot` field to global
  config (`schemas/global-config.ts` + the config UI is T-060; default sensibly, e.g.
  `~/workspace`).
- `gcpProject` / `firebaseProject` = `slug(name)` + a uniqueness suffix (GCP project
  ids are globally unique). `firebaseProject == gcpProject`.
- `apiServiceName` = `slug(name)-api`; `hostingSite` = `slug(name)` (+suffix if taken).
- `region` default `us-central1`.
- `githubRepo` = `slug(name)`.
- Atlas `atlasProjectId` / `clusterName` come from **global config** (one-time
  setting). Add these fields to global config too.

Provide `POST /api/provisioning/derive` (name → proposed params) so the wizard can
show editable defaults before committing.

### Endpoints (`routes/bootstrap.ts`, registered in `index.ts`)

- `POST /api/bootstrap` — start a run. Body: name, edited params, manual secret values,
  github visibility. Creates the run + project record, kicks off step execution, returns
  the run. Execution is async (like the ticket runner) — the UI polls.
- `GET /api/bootstrap/:projectId` — current run state (steps + statuses) for polling.
- `POST /api/bootstrap/:projectId/abort` — set `status: aborted`, stop before the next
  step, kill any in-flight CLI child process. Does **not** tear anything down.
- `POST /api/bootstrap/:projectId/resume` — re-enter execution at the first
  non-`succeeded` step. Because steps are idempotent, completed work is not redone.
- `POST /api/bootstrap/:projectId/teardown` — body selects which `createdResource`(s)
  to destroy; calls the matching T-058 teardown primitive (or removes the directory).
  **Per-resource, explicit, user-driven** — there is no automatic rollback. After a
  teardown, mark the owning step back to `pending` so resume can recreate it.

Concurrency: only one active run per project. Reuse the lock posture already used for
ticket runs if it generalizes; otherwise a simple per-project guard on run status.

### Constraints / non-goals

- **No wizard UI** — that's T-060. This ticket is verifiable via the API.
- **Reuse, don't reimplement**: sync (`routes/sync.ts`), deploy scaffold
  (`routes/deploy.ts`), secret push (`routes/secrets.ts`), provisioning primitives
  (T-058), secrets store (`secrets-store.ts`). New code is the run model, the step
  sequencer, derive, and abort/resume/teardown control.
- Idempotency is load-bearing: resume must never double-create. Lean on T-058's
  check-then-create primitives; for local steps, guard on filesystem/git state.
- Teardown is the **only** destructive path and is never automatic.
- Don't leak secret values into the run record, `detail`, `error`, or logs.

### Testing

Test the sequencer logic with provisioning primitives faked at the module boundary
(inject/stub T-058 functions): a run progresses through steps, a failing step sets
`failed` + halts, resume restarts at the first incomplete step and skips succeeded
ones, abort stops before the next step, teardown flips the owning step back to
`pending`. Param derivation (`slug`, suffixing, `-api`) is pure — unit test it. Use a
real Mongo for the run record per STANDARDS.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

At minimum: document the bootstrap run state machine (steps, statuses, the
abort/resume/teardown semantics, idempotency contract) in both PRODUCT (workflow +
state machine) and ENGINEERING (subsystem + data model: the new `bootstrap_runs`
collection and the global-config additions `projectsRoot`/Atlas fields). Move "agent
spawning / project bootstrap" from "What's Not Built" if appropriate.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

N/A in this ticket — there is no UI yet (the wizard is T-060). The run is driven by
API calls; record any manual end-to-end API verification (start → poll → abort →
resume → teardown) in `## Changes`. Browser QA flows live in T-060.

## Changes

<!-- Required: fill this in before closing the ticket -->
