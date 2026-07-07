import { z } from 'zod'

/**
 * A bootstrap run is the persisted, resumable state machine that takes a project
 * from nothing-on-disk to fully-wired-and-deploy-ready. One record per project
 * being bootstrapped (keyed by `projectId`), it is the single source of truth for
 * progress display, abort, resume, and per-resource teardown.
 *
 * The run executes an ordered sequence of idempotent STEPS. Persistence happens
 * after every step transition so the UI polls a faithful picture and a crash is
 * resumable (re-enter at the first non-succeeded step). Secret VALUES never live
 * here — they go to the out-of-repo secrets store; only step labels/details do.
 */

// The ordered step keys. Order is defined by the runner; this enum just names them
// so the schema and the UI share one vocabulary.
export const BOOTSTRAP_STEP_KEYS = [
  'createProjectRecord',
  'createDirectory',
  'gitInit',
  'copySkeleton',
  'syncDocs',
  'scaffoldDeploy',
  'provisionGcp',
  'provisionFirebase',
  'provisionMongo',
  'collectManualSecrets',
  'createGithubRepo',
  'pushSecrets',
] as const

export type BootstrapStepKey = (typeof BOOTSTRAP_STEP_KEYS)[number]

// A resource a step created that teardown can later destroy. `ref` is the single
// id/path the matching teardown primitive needs (e.g. the GCP project id, the
// directory path, the Atlas db username); the rest of what teardown needs it
// reads from the run's `params`.
export const CreatedResourceSchema = z.object({
  kind: z.enum([
    'directory',
    'gcpProject',
    'serviceAccountKey',
    'firebaseHostingSite',
    'atlasDbUser',
    'githubRepo',
  ]),
  ref: z.string(),
})

export type CreatedResource = z.infer<typeof CreatedResourceSchema>

export const BootstrapStepSchema = z.object({
  key: z.enum(BOOTSTRAP_STEP_KEYS),
  label: z.string(),
  status: z.enum(['pending', 'running', 'succeeded', 'failed', 'skipped']),
  detail: z.string().optional(), // human progress / last CLI message (never a secret)
  error: z.string().optional(), // on failure, the CLI's own stderr (never a secret)
  createdResource: CreatedResourceSchema.optional(),
})

export type BootstrapStep = z.infer<typeof BootstrapStepSchema>
export type BootstrapStepStatus = BootstrapStep['status']

// The non-secret parameters that drive the run. Derived from a project name (see
// `deriveBootstrapParams`) and editable in the wizard before the run starts.
export const BootstrapParamsSchema = z.object({
  name: z.string().min(1),
  directory: z.string().min(1),
  gcpProject: z.string().min(1),
  region: z.string().min(1),
  apiServiceName: z.string().min(1),
  firebaseProject: z.string().min(1),
  hostingSite: z.string().min(1),
  billingAccountId: z.string(),
  githubRepo: z.string().min(1),
  githubVisibility: z.enum(['private', 'public']),
  // Atlas is optional infra — absent means provisionMongo is skipped and the user
  // pastes MONGO_URI themselves.
  atlasProjectId: z.string().optional(),
  clusterName: z.string().optional(),
  dbName: z.string().optional(),
  // The host identities each CLI provisions as (T-097): a gcloud/firebase email,
  // a gh login, an atlas profile name. Absent = the host's active login. Because
  // the run record persists params, resume and teardown automatically replay
  // under the same identities.
  gcloudAccount: z.string().optional(),
  firebaseAccount: z.string().optional(),
  githubAccount: z.string().optional(),
  atlasProfile: z.string().optional(),
})

export type BootstrapParams = z.infer<typeof BootstrapParamsSchema>

// The un-mintable secret values the wizard collects on the run-start request.
// They are written into the secrets store by the collectManualSecrets step and
// are NEVER persisted into the run record or logged.
export const ManualSecretsSchema = z.object({
  ANTHROPIC_API_KEY: z.string().min(1),
  OPENAI_API_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),
})

export type ManualSecrets = z.infer<typeof ManualSecretsSchema>

export const BootstrapRunSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  status: z.enum(['running', 'paused', 'aborted', 'failed', 'completed']),
  currentStepKey: z.enum(BOOTSTRAP_STEP_KEYS).nullable(),
  steps: z.array(BootstrapStepSchema),
  params: BootstrapParamsSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type BootstrapRun = z.infer<typeof BootstrapRunSchema>
export type BootstrapRunStatus = BootstrapRun['status']
