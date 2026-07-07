import { z } from 'zod'
import { run as defaultRun, cliError, safeJsonParse } from './cli.js'
import type { RunFn, ProvisionResult } from './cli.js'

/**
 * Firebase provisioning primitives (`firebase`). The Firebase project IS the GCP
 * project (`firebaseProject == gcpProject`) — we only *add* Firebase to the
 * existing GCP project. Idempotent (list-first) and never-throws, like the rest.
 */

// firebase-tools runs as the default login unless `account` names another one
// added via `firebase login:add`. Per-command flag only — we NEVER change the
// default login (`firebase login:use`) (T-097).
function accountFlag(account?: string): string[] {
  return account ? ['--account', account] : []
}

// `firebase projects:list --json` → { result: [{ projectId }, ...] }. True if the
// GCP project already has Firebase enabled.
export function firebaseProjectExists({ stdout, gcpProjectId }: { stdout: string; gcpProjectId: string }): boolean {
  const parsed = z
    .object({ result: z.array(z.object({ projectId: z.string() })).optional() })
    .safeParse(safeJsonParse(stdout))
  return parsed.success ? (parsed.data.result ?? []).some((p) => p.projectId === gcpProjectId) : false
}

// `firebase hosting:sites:list --json` → { result: { sites: [{ name }] } } where
// `name` is "projects/<p>/sites/<siteId>". True if `siteId` is already a site.
export function hostingSiteExists({ stdout, siteId }: { stdout: string; siteId: string }): boolean {
  const parsed = z
    .object({ result: z.object({ sites: z.array(z.object({ name: z.string() })).optional() }).optional() })
    .safeParse(safeJsonParse(stdout))
  if (!parsed.success) return false
  return (parsed.data.result?.sites ?? []).some((s) => s.name.split('/').pop() === siteId)
}

// Add Firebase to the existing GCP project (list-first for idempotency).
export async function ensureFirebaseProject({
  gcpProjectId,
  account,
  run = defaultRun,
}: {
  gcpProjectId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { added: boolean }> {
  const list = await run({ cmd: 'firebase', args: ['projects:list', '--json', ...accountFlag(account)] })
  if (list.code === 0 && firebaseProjectExists({ stdout: list.stdout, gcpProjectId })) {
    return { ok: true, added: false }
  }
  const add = await run({ cmd: 'firebase', args: ['projects:addfirebase', gcpProjectId, ...accountFlag(account)] })
  if (add.code !== 0) return { ok: false, added: false, error: cliError(add) }
  return { ok: true, added: true }
}

// Ensure the Hosting site exists (list-first). Site ids are globally unique —
// the caller derives a unique id.
export async function ensureHostingSite({
  firebaseProjectId,
  siteId,
  account,
  run = defaultRun,
}: {
  firebaseProjectId: string
  siteId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean }> {
  const list = await run({ cmd: 'firebase', args: ['hosting:sites:list', '--project', firebaseProjectId, '--json', ...accountFlag(account)] })
  if (list.code === 0 && hostingSiteExists({ stdout: list.stdout, siteId })) {
    return { ok: true, created: false }
  }
  const create = await run({ cmd: 'firebase', args: ['hosting:sites:create', siteId, '--project', firebaseProjectId, ...accountFlag(account)] })
  if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  return { ok: true, created: true }
}

// --- Teardown. DESTRUCTIVE. Explicit user action only (T-059). Deleting the
// Firebase project is covered by deleting the GCP project — not duplicated here. ---

export async function deleteHostingSite({
  firebaseProjectId,
  siteId,
  account,
  run = defaultRun,
}: {
  firebaseProjectId: string
  siteId: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const result = await run({
    cmd: 'firebase',
    args: ['hosting:sites:delete', siteId, '--project', firebaseProjectId, '--force', ...accountFlag(account)],
  })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}
