import { homedir } from 'node:os'
import { join } from 'node:path'
import type { BootstrapParams } from '@dialocus/shared'

/**
 * Pure param derivation: one project name → the full set of bootstrap params.
 *
 * Everything here is a pure function of its inputs (the random uniqueness
 * `suffix` is passed in, never generated here) so it is unit-testable without any
 * I/O. The wizard (T-060) shows these as editable defaults before the run starts.
 */

// The CI deploy service account id, created under the GCP project. Constant
// because there is exactly one per project (6–30 chars, lowercase + hyphens).
export const CI_SERVICE_ACCOUNT_ID = 'ci-deploy'

// Lowercase, hyphen-joined, npm-package-name-safe slug. Non-alphanumerics become
// hyphens, runs collapse, and leading/trailing hyphens are trimmed. This is the
// `__PROJECT_NAME__` the skeleton substitutes and the base for every derived id.
export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

// Expand a leading `~` / `~/` to the user's home directory so a configured
// `projectsRoot` like `~/workspace` becomes a real absolute path before it is
// joined into a filesystem path. `~` alone → the home dir; any other path
// (already absolute, or relative with no `~`) is returned unchanged — the caller
// validates absoluteness.
export function expandHome(path: string): string {
  if (path === '~') return homedir()
  if (path.startsWith('~/')) return join(homedir(), path.slice(2))
  return path
}

// GCP project ids, Firebase project ids, and Hosting site ids are GLOBALLY unique,
// so they carry a short suffix to avoid collisions. The api service name, repo
// name, and db name don't need to be globally unique, so they stay clean.
export function deriveBootstrapParams({
  name,
  suffix,
  projectsRoot,
  atlasProjectId,
  atlasClusterName,
}: {
  name: string
  suffix: string
  projectsRoot: string
  atlasProjectId?: string
  atlasClusterName?: string
}): BootstrapParams {
  const base = slug(name)
  const unique = suffix ? `${base}-${suffix}` : base

  return {
    name,
    directory: join(projectsRoot, base),
    gcpProject: unique,
    region: 'us-central1',
    apiServiceName: `${base}-api`,
    firebaseProject: unique, // firebaseProject == gcpProject
    hostingSite: unique,
    billingAccountId: '', // user picks from listBillingAccounts in the wizard
    githubRepo: base,
    githubVisibility: 'private',
    // Atlas params come from global config; absent → provisionMongo is skipped.
    atlasProjectId: atlasProjectId || undefined,
    clusterName: atlasClusterName || undefined,
    dbName: base,
  }
}
