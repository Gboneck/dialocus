import { readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getDb } from './db.js'
import { resolveProjectDir } from './project-paths.js'
import { getProjectGitStatus } from './git-ops.js'
import { parseDotEnv } from './dotenv-parse.js'
import { readSecretsStore, writeSecretsStore, keyScope } from './secrets-store.js'
import type { SecretsStore } from './secrets-store.js'
import { isSecretsKeyConfigured } from './secrets-crypto.js'
import { run as defaultRun } from './provisioning/cli.js'
import type { RunFn } from './provisioning/cli.js'

/**
 * One-time, idempotent capture of a host's local `.env` files into the encrypted
 * shared secrets DB (T-076). The managed products read their runtime config from
 * `.env` files that only exist on THIS machine; a second host can't run them until
 * those values live somewhere both machines read. This pulls every project's
 * untracked `.env*` files into its `project_secrets` `shared` layer, so T-077 can
 * inject them at launch and T-078 can stand up a fresh machine.
 *
 * Scope is strictly the `.env` files. The legacy `~/.dialocus/projects/<id>.json`
 * secrets are a separate, already-handled path (`secrets-migrate.ts`); this module
 * never touches them.
 *
 * Three jobs are split out as PURE functions so the rules are unit-testable without
 * the filesystem, git, or Mongo:
 *   - `flattenEnvFiles` — merge a project's parsed files into one map, prefer-
 *     non-localhost on conflicts.
 *   - `mergeCapturedIntoShared` — fold the flattened map into a store's `shared`
 *     layer while respecting the shared-XOR-perEnv invariant.
 * The git/fs/DB I/O (`discoverUntrackedEnvFiles`, `captureProjectEnv`,
 * `captureAllEnvFiles`) wraps them with greppable `INFO:`/`WARN:` logging.
 *
 * NEVER prints a secret value — only key names and the decision taken.
 */

export type ParsedEnvFile = { path: string; values: Record<string, string> }

// A key seen with differing values across a project's files. `keptNonLocalhost`
// distinguishes the rule that fired: we kept a non-localhost value over a localhost
// one, vs. kept the first of several values neither rule could disambiguate.
export type EnvCollision = { key: string; keptNonLocalhost: boolean }

// A localhost value is the one we de-prefer on a conflict: on a second machine the
// loopback address points at nothing, so the non-localhost candidate is the useful
// one to keep.
function isLocalhostValue(value: string): boolean {
  return value.includes('localhost') || value.includes('127.0.0.1')
}

/**
 * Flatten all of a project's parsed `.env` files into ONE map. When the same key
 * appears in more than one file:
 *   - identical values are not a conflict (no log);
 *   - a non-localhost value is preferred over a localhost one;
 *   - otherwise (all-localhost or all-non-localhost) the FIRST encountered wins.
 * `files` must arrive in a deterministic order (the discovery sorts by path) so
 * "first encountered" is stable across runs.
 */
export function flattenEnvFiles({ files }: { files: ParsedEnvFile[] }): {
  merged: Record<string, string>
  collisions: EnvCollision[]
} {
  // Candidates per key, in the order the files were read.
  const candidates = new Map<string, string[]>()
  for (const file of files) {
    for (const [key, value] of Object.entries(file.values)) {
      const seen = candidates.get(key) ?? []
      seen.push(value)
      candidates.set(key, seen)
    }
  }

  const merged: Record<string, string> = {}
  const collisions: EnvCollision[] = []
  for (const [key, values] of candidates) {
    if (new Set(values).size === 1) {
      merged[key] = values[0] // identical everywhere — not a conflict
      continue
    }
    const firstNonLocalhost = values.find((v) => !isLocalhostValue(v))
    if (firstNonLocalhost !== undefined && values.some(isLocalhostValue)) {
      merged[key] = firstNonLocalhost
      collisions.push({ key, keptNonLocalhost: true })
    } else {
      merged[key] = values[0]
      collisions.push({ key, keptNonLocalhost: false })
    }
  }
  return { merged, collisions }
}

/**
 * Fold a captured map into a store's `shared` layer, respecting the store
 * invariant: a key lives in `shared` OR `byEnvironment`, never both. A captured key
 * already tracked `perEnv` is left alone (returned in `skippedPerEnv`); every other
 * key is written to `shared`, overwriting any existing shared value (the local
 * `.env` is the source of truth for this one-time capture). Pure — returns the next
 * store and the decisions, the caller persists + logs.
 */
export function mergeCapturedIntoShared({
  store,
  captured,
}: {
  store: SecretsStore
  captured: Record<string, string>
}): { next: SecretsStore; written: string[]; skippedPerEnv: string[] } {
  const shared = { ...store.shared }
  const written: string[] = []
  const skippedPerEnv: string[] = []
  for (const [key, value] of Object.entries(captured)) {
    if (keyScope({ store, key }) === 'perEnv') {
      skippedPerEnv.push(key)
      continue
    }
    shared[key] = value
    written.push(key)
  }
  return { next: { ...store, shared }, written, skippedPerEnv }
}

/**
 * Every `.env*` file in `dir` that git does NOT track — the ones a fresh clone
 * won't have, and therefore the ones we must capture. Git is the source of truth
 * for "won't ship with the clone": we union the untracked-ignored and
 * untracked-not-ignored listings (committed `.env*` are tracked, so they never
 * appear). `.env.example` and anything under `node_modules` are excluded; results
 * are absolute paths sorted for deterministic flatten order.
 */
export async function discoverUntrackedEnvFiles({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<string[]> {
  // `:(glob)` so `**/` spans directories — these files live at varying depths
  // (repo root, `packages/api/.env`, `packages/app/.env.development`, …). The root
  // pathspec is listed separately because `**/.env*` reads as "in a subdirectory".
  const pathspecs = [':(glob)**/.env*', ':(glob).env*']
  const ignored = await run({
    cmd: 'git',
    args: ['-C', dir, 'ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--', ...pathspecs],
  })
  const others = await run({
    cmd: 'git',
    args: ['-C', dir, 'ls-files', '-z', '--others', '--exclude-standard', '--', ...pathspecs],
  })

  const relativePaths = new Set<string>()
  for (const result of [ignored, others]) {
    if (result.code !== 0) continue
    for (const rel of result.stdout.split('\0')) {
      if (!rel) continue
      if (rel.split('/').includes('node_modules')) continue
      if (basename(rel) === '.env.example') continue
      relativePaths.add(rel)
    }
  }
  return [...relativePaths].sort().map((rel) => join(dir, rel))
}

async function readEnvFiles({ paths }: { paths: string[] }): Promise<ParsedEnvFile[]> {
  const files: ParsedEnvFile[] = []
  for (const path of paths) {
    files.push({ path, values: parseDotEnv(await readFile(path, 'utf-8')) })
  }
  return files
}

/**
 * Capture one project: discover its untracked `.env*` files, flatten them, and
 * merge the result into the project's `shared` secrets. `label` is the greppable
 * project identifier in the logs (its slug — stable, no spaces). Skips cleanly (a
 * logged INFO) when the project has no checkout here or no untracked env files, so
 * the orchestrator can run over every project unconditionally.
 */
export async function captureProjectEnv({
  projectId,
  label,
  dir,
  run = defaultRun,
}: {
  projectId: string
  label: string
  dir: string
  run?: RunFn
}): Promise<void> {
  const status = await getProjectGitStatus({ dir, run })
  if (!status.exists) {
    console.log(`INFO: ${label} no checkout on this machine; skipped`)
    return
  }
  if (!status.isRepo) {
    console.warn(`WARN: ${label} checkout is not a git repo; cannot detect untracked .env files; skipped`)
    return
  }

  const paths = await discoverUntrackedEnvFiles({ dir, run })
  if (paths.length === 0) {
    console.log(`INFO: ${label} no untracked .env files found`)
    return
  }

  const files = await readEnvFiles({ paths })
  const { merged, collisions } = flattenEnvFiles({ files })
  for (const { key, keptNonLocalhost } of collisions) {
    if (keptNonLocalhost) console.log(`INFO: ${label} ${key}: kept non-localhost value over localhost`)
    else console.log(`INFO: ${label} ${key}: kept first of multiple differing values`)
  }

  const store = await readSecretsStore({ projectId })
  const { next, written, skippedPerEnv } = mergeCapturedIntoShared({ store, captured: merged })
  for (const key of skippedPerEnv) {
    console.warn(`WARN: ${label} ${key} already tracked per-environment; left as-is`)
  }
  await writeSecretsStore({ projectId, store: next })
  console.log(
    `INFO: ${label} captured ${written.length} key(s) into shared from ${files.length} file(s)` +
      (skippedPerEnv.length ? ` (${skippedPerEnv.length} left per-environment)` : ''),
  )
}

/**
 * Capture local `.env` files for EVERY project in the DB that has a checkout here.
 * The one-shot script's entry point. Guards on the encryption key up front — with
 * no key the store can't encrypt, so we warn and exit without writing anything
 * (mirrors `migrateLocalSecretsToDb`); never writes plaintext.
 */
export async function captureAllEnvFiles({ run = defaultRun }: { run?: RunFn } = {}): Promise<void> {
  if (!isSecretsKeyConfigured()) {
    console.warn('WARN: skipping .env capture — no encryption key set on this host, cannot encrypt values into the DB')
    return
  }

  const projects = await getDb().collection('projects').find().toArray()
  for (const project of projects) {
    const label = (project.slug as string | undefined) ?? (project.name as string | undefined) ?? String(project.id)
    let dir: string
    try {
      dir = await resolveProjectDir({ project })
    } catch (err) {
      console.warn(`WARN: ${label} could not resolve a directory (${(err as Error).message}); skipped`)
      continue
    }
    await captureProjectEnv({ projectId: project.id as string, label, dir, run })
  }

  // Agreed-rule consequence worth surfacing once: a frontend key that is localhost
  // in `.env.development` and a prod URL in `.env.production` is captured as the
  // PROD value (prefer-non-localhost). On a new machine the frontend then talks to
  // the deployed API, not a local one — override per-key in the Secrets tab if not.
  console.log(
    'INFO: capture complete — keys that conflicted on localhost vs. a real host kept the non-localhost value; ' +
      'review VITE_*/base-URL keys in the Secrets tab if a machine should talk to a local server',
  )
}
