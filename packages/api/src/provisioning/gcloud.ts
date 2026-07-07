import { z } from 'zod'
import { run as defaultRun, cliError, safeJsonParse } from './cli.js'
import type { RunFn, ProvisionResult } from './cli.js'

/**
 * GCP provisioning primitives (`gcloud`). Every `ensure*`/`create*` is
 * idempotent — it checks existence first and treats "already exists" as success,
 * because T-059 re-invokes them on resume. Nothing here throws on an expected
 * CLI failure; it returns `{ ok: false, error }` with gcloud's own stderr.
 *
 * GCP project ids are globally unique and immutable — the CALLER (T-059) owns
 * deriving a unique id; these functions take it as given.
 */

// CI's service account needs exactly these roles to run the deploy in
// `templates/deploy/deploy.yml` (Cloud Run deploy from source → Cloud Build +
// Artifact Registry; Firebase Hosting/Functions deploy; act-as the runtime SA).
export const CI_SERVICE_ACCOUNT_ROLES = [
  'roles/run.admin',
  'roles/iam.serviceAccountUser',
  'roles/cloudbuild.builds.editor',
  'roles/artifactregistry.admin',
  'roles/firebase.admin',
] as const

// The GCP APIs the deploy needs enabled on the project.
const REQUIRED_GCP_APIS = [
  'run.googleapis.com',
  'cloudbuild.googleapis.com',
  'artifactregistry.googleapis.com',
  'firebase.googleapis.com',
] as const

function serviceAccountEmail({ projectId, serviceAccountId }: { projectId: string; serviceAccountId: string }): string {
  return `${serviceAccountId}@${projectId}.iam.gserviceaccount.com`
}

// gcloud runs as the host's globally ACTIVE login unless `account` names another
// logged-in identity. The flag is per-command — we NEVER switch the global
// active account (`gcloud config set account`), so concurrent work under other
// identities is undisturbed (T-097).
function accountFlag(account?: string): string[] {
  return account ? ['--account', account] : []
}

/**
 * Ensure the GCP project exists, is billing-linked, and has the deploy APIs on.
 * Create is skipped if the project already exists; billing-link and API-enable
 * run every time (both idempotent) so a resumed run converges them.
 */
export async function ensureGcpProject({
  projectId,
  name,
  billingAccountId,
  account,
  run = defaultRun,
}: {
  projectId: string
  name: string
  billingAccountId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean }> {
  const describe = await run({ cmd: 'gcloud', args: ['projects', 'describe', projectId, '--format=json', ...accountFlag(account)] })
  const created = describe.code !== 0
  if (created) {
    const create = await run({ cmd: 'gcloud', args: ['projects', 'create', projectId, '--name', name, ...accountFlag(account)] })
    if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  }

  const billing = await run({
    cmd: 'gcloud',
    args: ['billing', 'projects', 'link', projectId, '--billing-account', billingAccountId, ...accountFlag(account)],
  })
  if (billing.code !== 0) return { ok: false, created, error: cliError(billing) }

  const apis = await run({
    cmd: 'gcloud',
    args: ['services', 'enable', ...REQUIRED_GCP_APIS, '--project', projectId, ...accountFlag(account)],
  })
  if (apis.code !== 0) return { ok: false, created, error: cliError(apis) }

  return { ok: true, created }
}

export type BillingAccount = { id: string; name: string; open: boolean }

// Read-only: the open billing accounts the user can link, for the wizard picker.
// Billing accounts differ per gcloud login, so the wizard passes the CHOSEN
// account here (T-097).
export async function listBillingAccounts({
  account,
  run = defaultRun,
}: { account?: string; run?: RunFn } = {}): Promise<ProvisionResult & { accounts: BillingAccount[] }> {
  const result = await run({ cmd: 'gcloud', args: ['billing', 'accounts', 'list', '--format=json', ...accountFlag(account)] })
  if (result.code !== 0) return { ok: false, accounts: [], error: cliError(result) }

  const parsed = z
    .array(z.object({ name: z.string(), displayName: z.string().optional(), open: z.boolean().optional() }))
    .safeParse(safeJsonParse(result.stdout))
  if (!parsed.success) return { ok: false, accounts: [], error: 'Could not parse billing accounts' }

  // `name` is "billingAccounts/XXXXXX-XXXXXX-XXXXXX" — the id is the last segment.
  const accounts = parsed.data.map((entry) => ({
    id: entry.name.split('/').pop() ?? entry.name,
    name: entry.displayName ?? entry.name,
    open: entry.open ?? false,
  }))
  return { ok: true, accounts }
}

/**
 * Ensure the CI service account exists, grant it the deploy roles, and mint a
 * fresh JSON key. The key string is RETURNED (never written to disk or Mongo) so
 * T-059 stores it via the secrets store as `GCP_SA_KEY`. The key is read from
 * gcloud's stdout (`keys create -`) — never logged.
 */
export async function createServiceAccountKey({
  projectId,
  serviceAccountId,
  account,
  run = defaultRun,
}: {
  projectId: string
  serviceAccountId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { key?: string }> {
  const email = serviceAccountEmail({ projectId, serviceAccountId })

  const describe = await run({
    cmd: 'gcloud',
    args: ['iam', 'service-accounts', 'describe', email, '--project', projectId, ...accountFlag(account)],
  })
  if (describe.code !== 0) {
    const create = await run({
      cmd: 'gcloud',
      args: ['iam', 'service-accounts', 'create', serviceAccountId, '--project', projectId, '--display-name', 'Dialocus CI deploy', ...accountFlag(account)],
    })
    if (create.code !== 0) return { ok: false, error: cliError(create) }
  }

  for (const role of CI_SERVICE_ACCOUNT_ROLES) {
    const bind = await run({
      cmd: 'gcloud',
      args: [
        'projects', 'add-iam-policy-binding', projectId,
        '--member', `serviceAccount:${email}`,
        '--role', role,
        '--condition=None',
        ...accountFlag(account),
      ],
    })
    if (bind.code !== 0) return { ok: false, error: cliError(bind) }
  }

  // `keys create -` writes the JSON key to stdout instead of a file on disk.
  const mint = await run({
    cmd: 'gcloud',
    args: ['iam', 'service-accounts', 'keys', 'create', '-', '--iam-account', email, '--project', projectId, ...accountFlag(account)],
  })
  if (mint.code !== 0) return { ok: false, error: cliError(mint) }
  return { ok: true, key: mint.stdout }
}

// --- Teardown. DESTRUCTIVE. Invoked only by an explicit user action in T-059 —
// never as automatic rollback. ---

export async function deleteGcpProject({
  projectId,
  account,
  run = defaultRun,
}: {
  projectId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const result = await run({ cmd: 'gcloud', args: ['projects', 'delete', projectId, '--quiet', ...accountFlag(account)] })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}

export async function deleteServiceAccount({
  projectId,
  serviceAccountId,
  account,
  run = defaultRun,
}: {
  projectId: string
  serviceAccountId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const email = serviceAccountEmail({ projectId, serviceAccountId })
  const result = await run({
    cmd: 'gcloud',
    args: ['iam', 'service-accounts', 'delete', email, '--project', projectId, '--quiet', ...accountFlag(account)],
  })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}

export async function deleteServiceAccountKey({
  projectId,
  serviceAccountId,
  keyId,
  account,
  run = defaultRun,
}: {
  projectId: string
  serviceAccountId: string
  keyId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const email = serviceAccountEmail({ projectId, serviceAccountId })
  const result = await run({
    cmd: 'gcloud',
    args: ['iam', 'service-accounts', 'keys', 'delete', keyId, '--iam-account', email, '--project', projectId, '--quiet', ...accountFlag(account)],
  })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}
