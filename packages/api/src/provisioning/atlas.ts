import { z } from 'zod'
import { run as defaultRun, cliError, safeJsonParse } from './cli.js'
import type { RunFn, ProvisionResult } from './cli.js'

/**
 * MongoDB Atlas provisioning primitives (`atlas`). The org + cluster already
 * exist and are SHARED infra — this module NEVER creates or deletes clusters. It
 * only mints a per-project DB user in the existing cluster and assembles the
 * connection string. The Atlas project + cluster to target come from the caller
 * (global config, added in T-059). Idempotent and never-throws.
 *
 * If `atlas` is not installed/authed, the underlying `run` returns a non-zero
 * result and these surface `{ ok: false, error }` so T-059 can fall back to a
 * pasted `MONGO_URI`.
 */

// atlas identity is a named PROFILE (`atlas config ls`), not an account — each
// profile carries its own org/API keys. Per-command flag only; the default
// profile is never changed (T-097).
function profileFlag(profile?: string): string[] {
  return profile ? ['--profile', profile] : []
}

// `atlas dbusers list --output json` → [{ username }, ...]. True if the user exists.
export function dbUserExists({ stdout, username }: { stdout: string; username: string }): boolean {
  const parsed = z.array(z.object({ username: z.string() })).safeParse(safeJsonParse(stdout))
  return parsed.success ? parsed.data.some((u) => u.username === username) : false
}

export type AtlasProject = { id: string; name: string }
export type AtlasCluster = { name: string }

// `atlas projects list --output json` → { results: [{ id, name, ... }] }. Maps to
// the picker shape, or undefined if the JSON doesn't match (handled by the caller).
export function parseAtlasProjects(stdout: string): AtlasProject[] | undefined {
  const parsed = z
    .object({ results: z.array(z.object({ id: z.string(), name: z.string() })) })
    .safeParse(safeJsonParse(stdout))
  return parsed.success ? parsed.data.results.map(({ id, name }) => ({ id, name })) : undefined
}

// `atlas clusters list --output json` → { results: [{ name, ... }] }. The cluster
// `name` is what `clusterName` needs; other fields are ignored here.
export function parseAtlasClusters(stdout: string): AtlasCluster[] | undefined {
  const parsed = z
    .object({ results: z.array(z.object({ name: z.string() })) })
    .safeParse(safeJsonParse(stdout))
  return parsed.success ? parsed.data.results.map(({ name }) => ({ name })) : undefined
}

// Read-only: the Atlas projects the user can pick, for the wizard's project select.
export async function listAtlasProjects({
  profile,
  run = defaultRun,
}: { profile?: string; run?: RunFn } = {}): Promise<ProvisionResult & { projects: AtlasProject[] }> {
  const result = await run({ cmd: 'atlas', args: ['projects', 'list', '--output', 'json', ...profileFlag(profile)] })
  if (result.code !== 0) return { ok: false, projects: [], error: cliError(result) }

  const projects = parseAtlasProjects(result.stdout)
  if (!projects) return { ok: false, projects: [], error: 'Could not parse Atlas projects' }
  return { ok: true, projects }
}

// Read-only: the clusters in one Atlas project, for the wizard's dependent select.
export async function listAtlasClusters({
  projectId,
  profile,
  run = defaultRun,
}: { projectId: string; profile?: string; run?: RunFn }): Promise<ProvisionResult & { clusters: AtlasCluster[] }> {
  const result = await run({ cmd: 'atlas', args: ['clusters', 'list', '--projectId', projectId, '--output', 'json', ...profileFlag(profile)] })
  if (result.code !== 0) return { ok: false, clusters: [], error: cliError(result) }

  const clusters = parseAtlasClusters(result.stdout)
  if (!clusters) return { ok: false, clusters: [], error: 'Could not parse Atlas clusters' }
  return { ok: true, clusters }
}

// `atlas clusters describe --output json` → { connectionStrings: { standardSrv } }.
// Returns the SRV host (scheme stripped) ready for buildMongoUri, or undefined.
export function parseClusterSrvHost(stdout: string): string | undefined {
  const parsed = z
    .object({ connectionStrings: z.object({ standardSrv: z.string() }).partial().optional() })
    .safeParse(safeJsonParse(stdout))
  const srv = parsed.success ? parsed.data.connectionStrings?.standardSrv : undefined
  return srv ? srv.replace(/^mongodb\+srv:\/\//, '') : undefined
}

// Pure assembly of a mongodb+srv URI. Credentials are percent-encoded so a
// password with `@`, `:`, `/`, etc. can't break the URI.
export function buildMongoUri({
  srvHost,
  username,
  password,
  dbName,
}: {
  srvHost: string
  username: string
  password: string
  dbName: string
}): string {
  const user = encodeURIComponent(username)
  const pass = encodeURIComponent(password)
  return `mongodb+srv://${user}:${pass}@${srvHost}/${dbName}?retryWrites=true&w=majority`
}

/**
 * Ensure a per-project DB user exists in the cluster (list-first). The password
 * is fed via STDIN (never argv). The user is scoped to the cluster
 * (`--scope <cluster>:CLUSTER`) with `readWriteAnyDatabase` for least privilege
 * to the project's own databases. The caller generates a strong password.
 */
export async function ensureAtlasDbUser({
  atlasProjectId,
  clusterName,
  username,
  password,
  profile,
  run = defaultRun,
}: {
  atlasProjectId: string
  clusterName: string
  username: string
  password: string
  profile?: string
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean }> {
  const list = await run({ cmd: 'atlas', args: ['dbusers', 'list', '--projectId', atlasProjectId, '--output', 'json', ...profileFlag(profile)] })
  if (list.code === 0 && dbUserExists({ stdout: list.stdout, username })) {
    return { ok: true, created: false }
  }
  // Password via stdin: omit --password so atlas prompts, and pipe it in. Keeps
  // the secret out of argv / the process list.
  const create = await run({
    cmd: 'atlas',
    args: [
      'dbusers', 'create',
      '--username', username,
      '--projectId', atlasProjectId,
      '--role', 'readWriteAnyDatabase',
      '--scope', `${clusterName}:CLUSTER`,
      ...profileFlag(profile),
    ],
    input: `${password}\n`,
  })
  if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  return { ok: true, created: true }
}

/**
 * A stable, Atlas-valid DB username for ONE host. The host part is `os.hostname()`
 * sanitized to lowercase alphanumerics + hyphens (collapsed, trimmed, bounded) so
 * it's a legal username and re-runs on the same machine target the same user. The
 * per-host uniqueness is the safety invariant `ensureHostAtlasDbUser` relies on to
 * reset a password without disturbing any other machine. Pure.
 */
export function hostDbUsername({ hostname }: { hostname: string }): string {
  const cleaned = hostname
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  // Bound the host part, then re-trim in case the cut landed on a hyphen.
  const bounded = cleaned.slice(0, 40).replace(/-+$/, '')
  return `dialocus-host-${bounded || 'unknown'}`
}

/**
 * Ensure THIS host's per-host Atlas DB user exists with `password`: create it if
 * absent, else UPDATE its password (`atlas dbusers update`, password via stdin —
 * never argv). The host needs the password to compose a working URI, and the
 * existing `ensureAtlasDbUser` can't recover an existing user's password — so the
 * host user is rotated instead. Resetting a password is destructive to anyone using
 * the old one, so this is SAFE ONLY because `username` is host-unique
 * (`hostDbUsername`); never call it on a shared user. Same scope/role as
 * `ensureAtlasDbUser` (`readWriteAnyDatabase`, scoped to the cluster). Never-throws.
 */
export async function ensureHostAtlasDbUser({
  atlasProjectId,
  clusterName,
  username,
  password,
  profile,
  run = defaultRun,
}: {
  atlasProjectId: string
  clusterName: string
  username: string
  password: string
  profile?: string
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean }> {
  const list = await run({ cmd: 'atlas', args: ['dbusers', 'list', '--projectId', atlasProjectId, '--output', 'json', ...profileFlag(profile)] })
  if (list.code === 0 && dbUserExists({ stdout: list.stdout, username })) {
    // Existing host user — rotate its password so the host can compose a URI.
    const update = await run({
      cmd: 'atlas',
      args: [
        'dbusers', 'update', username,
        '--projectId', atlasProjectId,
        '--role', 'readWriteAnyDatabase',
        '--scope', `${clusterName}:CLUSTER`,
        ...profileFlag(profile),
      ],
      input: `${password}\n`,
    })
    if (update.code !== 0) return { ok: false, created: false, error: cliError(update) }
    return { ok: true, created: false }
  }

  const create = await run({
    cmd: 'atlas',
    args: [
      'dbusers', 'create',
      '--username', username,
      '--projectId', atlasProjectId,
      '--role', 'readWriteAnyDatabase',
      '--scope', `${clusterName}:CLUSTER`,
      ...profileFlag(profile),
    ],
    input: `${password}\n`,
  })
  if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  return { ok: true, created: true }
}

// Resolve the cluster's SRV host and assemble the full connection URI. Returned
// to the caller to store as `MONGO_URI` (never written here).
export async function composeMongoUri({
  clusterName,
  username,
  password,
  atlasProjectId,
  dbName,
  profile,
  run = defaultRun,
}: {
  clusterName: string
  username: string
  password: string
  atlasProjectId: string
  dbName: string
  profile?: string
  run?: RunFn
}): Promise<ProvisionResult & { uri?: string }> {
  const describe = await run({
    cmd: 'atlas',
    args: ['clusters', 'describe', clusterName, '--projectId', atlasProjectId, '--output', 'json', ...profileFlag(profile)],
  })
  if (describe.code !== 0) return { ok: false, error: cliError(describe) }

  const srvHost = parseClusterSrvHost(describe.stdout)
  if (!srvHost) return { ok: false, error: `Could not resolve SRV host for cluster ${clusterName}` }

  return { ok: true, uri: buildMongoUri({ srvHost, username, password, dbName }) }
}

// --- Teardown. DESTRUCTIVE (the user only — never the cluster). T-059 only. ---

export async function deleteAtlasDbUser({
  atlasProjectId,
  username,
  profile,
  run = defaultRun,
}: {
  atlasProjectId: string
  username: string
  profile?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const result = await run({
    cmd: 'atlas',
    args: ['dbusers', 'delete', username, '--projectId', atlasProjectId, '--force', ...profileFlag(profile)],
  })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}
