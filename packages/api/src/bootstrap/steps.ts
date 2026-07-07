import type { BootstrapParams, BootstrapStepKey, CreatedResource, ManualSecrets } from '@dialocus/shared'
import type { SecretsStore } from '../secrets-store.js'
import type { BootstrapEffects } from './effects.js'
import { slug, CI_SERVICE_ACCOUNT_ID } from './derive.js'

/**
 * The ordered bootstrap steps and their handlers. Each handler is idempotent
 * (safe to re-run on resume — it leans on T-058's check-then-create primitives
 * and local filesystem/git guards) and pure of orchestration: it does its one
 * thing and returns a `StepResult`. The runner (`runner.ts`) sequences them,
 * persists transitions, and enforces abort. All effects go through `effects` so
 * the whole sequence is testable with fakes.
 *
 * Secret discipline: minted/collected values are written to the secrets store and
 * NEVER returned in a `detail`/`error` or the run record. Secret NAMES are fine.
 */

export type StepResult =
  | { status: 'succeeded'; detail?: string; createdResource?: CreatedResource }
  | { status: 'skipped'; detail: string }
  | { status: 'failed'; error: string; detail?: string }

export type StepContext = {
  projectId: string
  params: BootstrapParams
  effects: BootstrapEffects
  // Only collectManualSecrets reads this — the un-mintable values from the
  // run-start (or resume) request, held in memory, never persisted to the record.
  manualSecrets?: ManualSecrets
}

type StepHandler = (ctx: StepContext) => Promise<StepResult>

export type StepDef = { key: BootstrapStepKey; label: string; handler: StepHandler }

// The initial commit includes the scaffolded `.github/workflows/deploy.yml`, and
// GitHub refuses to push a workflow file over a gh OAuth token that lacks the
// `workflow` scope (HTTPS push since T-064). The CLI gate catches this up front,
// but if the gate was bypassed the raw git reject is opaque — translate it into
// the same actionable remediation so a resume after `gh auth refresh` works.
export function describePushError(error: string | undefined): string {
  if (error && /without `?workflow`? scope/.test(error)) {
    return 'GitHub token is missing the `workflow` scope. Run `gh auth refresh -h github.com -s workflow` and Resume.'
  }
  return error ?? 'Initial commit/push failed'
}

// MONGO_URI and GCP_SA_KEY are deploy-target (prod) values — written to the prod
// environment layer. The store invariant (a key is shared XOR per-env) holds
// because these keys never also appear in `shared`.
function setProdSecret(store: SecretsStore, key: string, value: string): SecretsStore {
  return { ...store, byEnvironment: { ...store.byEnvironment, prod: { ...(store.byEnvironment.prod ?? {}), [key]: value } } }
}

// App API keys are the same value everywhere — written to the shared layer.
function setSharedSecret(store: SecretsStore, key: string, value: string): SecretsStore {
  return { ...store, shared: { ...store.shared, [key]: value } }
}

// Per-project Atlas db user, scoped to this project's databases.
function atlasUsername(params: BootstrapParams): string {
  return `${params.dbName ?? slug(params.name)}-app`
}

export const STEP_DEFS: StepDef[] = [
  {
    key: 'createProjectRecord',
    label: 'Create project record',
    handler: async ({ projectId, params, effects }) => {
      if (await effects.findProject(projectId)) return { status: 'succeeded', detail: 'Project record already exists' }
      const now = new Date().toISOString()
      await effects.insertProject({
        id: projectId,
        name: params.name,
        // Persist the machine-independent identity. The run still creates the
        // directory at `<projectsRoot>/<slug>` on this host (params.directory),
        // but the record carries the slug, not that host-specific path.
        slug: slug(params.name),
        gcpProject: params.gcpProject,
        region: params.region,
        apiServiceName: params.apiServiceName,
        firebaseProject: params.firebaseProject,
        hostingSite: params.hostingSite,
        // The chosen provisioning identities (T-097) — persisted so post-bootstrap
        // consumers (settings T-099, gh routes T-100) run as the same logins.
        // Conditionally spread: Mongo stores an explicit `undefined` as null,
        // which would fail the optional-field schema on read.
        ...(params.gcloudAccount ? { gcloudAccount: params.gcloudAccount } : {}),
        ...(params.firebaseAccount ? { firebaseAccount: params.firebaseAccount } : {}),
        ...(params.githubAccount ? { githubAccount: params.githubAccount } : {}),
        ...(params.atlasProfile ? { atlasProfile: params.atlasProfile } : {}),
        createdAt: now,
        updatedAt: now,
      })
      return { status: 'succeeded', detail: `Created project record for ${params.name}` }
    },
  },
  {
    key: 'createDirectory',
    label: 'Create project directory',
    handler: async ({ params, effects }) => {
      await effects.makeDirectory(params.directory)
      return { status: 'succeeded', detail: params.directory, createdResource: { kind: 'directory', ref: params.directory } }
    },
  },
  {
    key: 'gitInit',
    label: 'Initialize git repository',
    handler: async ({ params, effects }) => {
      if (await effects.isGitRepo(params.directory)) return { status: 'succeeded', detail: 'Already a git repository' }
      const result = await effects.gitInit(params.directory)
      return result.ok
        ? { status: 'succeeded', detail: 'Initialized git repository' }
        : { status: 'failed', error: result.error ?? 'git init failed' }
    },
  },
  {
    key: 'copySkeleton',
    label: 'Copy canonical stack skeleton',
    handler: async ({ params, effects }) => {
      await effects.copySkeleton({ dir: params.directory, projectName: slug(params.name) })
      return { status: 'succeeded', detail: 'Copied skeleton template' }
    },
  },
  {
    key: 'syncDocs',
    label: 'Sync CLAUDE.md + standards',
    handler: async ({ projectId, effects }) => {
      const ok = await effects.syncDocs({ projectId })
      return ok
        ? { status: 'succeeded', detail: 'Synced CLAUDE.md and standards' }
        : { status: 'failed', error: 'Project not found or has no directory' }
    },
  },
  {
    key: 'scaffoldDeploy',
    label: 'Scaffold deploy files',
    handler: async ({ projectId, effects }) => {
      const project = await effects.findProject(projectId)
      if (!project) return { status: 'failed', error: 'Project record missing' }
      const result = await effects.scaffoldDeploy({ project })
      return result.ok
        ? { status: 'succeeded', detail: 'Scaffolded deploy workflow + manifest' }
        : { status: 'failed', error: result.error ?? 'Deploy scaffold failed' }
    },
  },
  {
    key: 'provisionGcp',
    label: 'Provision GCP project + CI key',
    handler: async ({ projectId, params, effects }) => {
      const gcp = await effects.ensureGcpProject({
        projectId: params.gcpProject,
        name: params.name,
        billingAccountId: params.billingAccountId,
        account: params.gcloudAccount,
      })
      if (!gcp.ok) return { status: 'failed', error: gcp.error ?? 'gcloud project provisioning failed' }

      const key = await effects.createServiceAccountKey({
        projectId: params.gcpProject,
        serviceAccountId: CI_SERVICE_ACCOUNT_ID,
        account: params.gcloudAccount,
      })
      if (!key.ok || !key.key) return { status: 'failed', error: key.error ?? 'service account key creation failed' }

      const store = await effects.readSecretsStore({ projectId })
      await effects.writeSecretsStore({ projectId, store: setProdSecret(store, 'GCP_SA_KEY', key.key) })

      // Deleting the GCP project tears down its service account + key too, so the
      // project is the single tearable resource recorded here.
      return {
        status: 'succeeded',
        detail: `GCP project ${params.gcpProject} ready; CI key stored as GCP_SA_KEY`,
        createdResource: { kind: 'gcpProject', ref: params.gcpProject },
      }
    },
  },
  {
    key: 'provisionFirebase',
    label: 'Provision Firebase + hosting site',
    handler: async ({ params, effects }) => {
      const fb = await effects.ensureFirebaseProject({ gcpProjectId: params.firebaseProject, account: params.firebaseAccount })
      if (!fb.ok) return { status: 'failed', error: fb.error ?? 'Firebase provisioning failed' }

      const site = await effects.ensureHostingSite({
        firebaseProjectId: params.firebaseProject,
        siteId: params.hostingSite,
        account: params.firebaseAccount,
      })
      if (!site.ok) return { status: 'failed', error: site.error ?? 'Hosting site creation failed' }

      return {
        status: 'succeeded',
        detail: `Firebase ready; hosting site ${params.hostingSite}`,
        createdResource: { kind: 'firebaseHostingSite', ref: params.hostingSite },
      }
    },
  },
  {
    key: 'provisionMongo',
    label: 'Provision MongoDB Atlas user',
    handler: async ({ projectId, params, effects }) => {
      // Atlas is optional infra. No cluster configured (or the CLI is unusable) →
      // skip and tell the user to paste MONGO_URI; the run still completes.
      if (!params.atlasProjectId || !params.clusterName) {
        return { status: 'skipped', detail: 'No Atlas cluster configured — paste MONGO_URI (prod) in the Secrets tab.' }
      }
      const dbName = params.dbName ?? slug(params.name)
      const username = atlasUsername(params)
      const password = effects.generatePassword()

      const user = await effects.ensureAtlasDbUser({
        atlasProjectId: params.atlasProjectId,
        clusterName: params.clusterName,
        username,
        password,
        profile: params.atlasProfile,
      })
      if (!user.ok) {
        return { status: 'skipped', detail: `Atlas unusable (${user.error ?? 'unknown'}) — paste MONGO_URI (prod) in the Secrets tab.` }
      }

      const uri = await effects.composeMongoUri({
        clusterName: params.clusterName,
        username,
        password,
        atlasProjectId: params.atlasProjectId,
        dbName,
        profile: params.atlasProfile,
      })
      if (!uri.ok || !uri.uri) {
        return { status: 'skipped', detail: `Could not compose MONGO_URI (${uri.error ?? 'unknown'}) — paste it (prod) in the Secrets tab.` }
      }

      const store = await effects.readSecretsStore({ projectId })
      await effects.writeSecretsStore({ projectId, store: setProdSecret(store, 'MONGO_URI', uri.uri) })

      return {
        status: 'succeeded',
        detail: `Atlas db user ${username} ready; MONGO_URI stored`,
        createdResource: { kind: 'atlasDbUser', ref: username },
      }
    },
  },
  {
    key: 'collectManualSecrets',
    label: 'Store manual secrets',
    handler: async ({ projectId, effects, manualSecrets }) => {
      if (manualSecrets) {
        const store = await effects.readSecretsStore({ projectId })
        let next = setSharedSecret(store, 'ANTHROPIC_API_KEY', manualSecrets.ANTHROPIC_API_KEY)
        if (manualSecrets.OPENAI_API_KEY) next = setSharedSecret(next, 'OPENAI_API_KEY', manualSecrets.OPENAI_API_KEY)
        if (manualSecrets.RESEND_API_KEY) next = setSharedSecret(next, 'RESEND_API_KEY', manualSecrets.RESEND_API_KEY)
        await effects.writeSecretsStore({ projectId, store: next })
        return { status: 'succeeded', detail: 'Stored manual secrets' }
      }
      // No values this pass (e.g. resumed in a fresh process). Idempotent: if they
      // were already stored, succeed; otherwise ask the user to resume with them.
      const store = await effects.readSecretsStore({ projectId })
      if ('ANTHROPIC_API_KEY' in store.shared) return { status: 'succeeded', detail: 'Manual secrets already stored' }
      return { status: 'failed', error: 'Manual secrets were not provided. Resume the run with the secret values.' }
    },
  },
  {
    key: 'createGithubRepo',
    label: 'Create GitHub repo + initial commit',
    handler: async ({ projectId, params, effects }) => {
      const repo = await effects.ensureRepo({
        name: params.githubRepo,
        directory: params.directory,
        visibility: params.githubVisibility,
        account: params.githubAccount,
      })
      if (!repo.ok) return { status: 'failed', error: repo.error ?? 'GitHub repo creation failed' }

      // Persist the resolved `owner/repo` so other machines can clone (T-071). The
      // owner came from `gh api user` here; storing it means clone never needs it.
      if (repo.ownerRepo) await effects.setProjectGithubRepo({ projectId, githubRepo: repo.ownerRepo })

      const push = await effects.pushInitialCommit({ directory: params.directory, ref: 'main', account: params.githubAccount })
      if (!push.ok) return { status: 'failed', error: describePushError(push.error) }

      return {
        status: 'succeeded',
        detail: `GitHub repo ${params.githubRepo} ready`,
        createdResource: { kind: 'githubRepo', ref: params.githubRepo },
      }
    },
  },
  {
    key: 'pushSecrets',
    label: 'Push secrets to GitHub Actions',
    handler: async ({ projectId, params, effects }) => {
      const result = await effects.pushSecrets({ projectId, dir: params.directory, githubAccount: params.githubAccount })
      return result.ok
        ? { status: 'succeeded', detail: `Pushed ${result.pushed?.length ?? 0} secrets to GitHub Actions` }
        : { status: 'failed', error: result.error ?? 'Pushing secrets failed' }
    },
  },
]
