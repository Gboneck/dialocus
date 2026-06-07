import { homedir } from 'node:os'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { z } from 'zod'

/**
 * Per-project secrets store — the ONLY place secret VALUES live.
 *
 * Values are kept in a local JSON file outside every repo
 * (`~/.dialocus/projects/<projectId>.json`), never committed and never written
 * to Mongo. GitHub Actions is write-only for values (`gh secret list` returns
 * names only), so this file is the source of truth. Nothing else should touch
 * the secrets path — read/write go through here.
 *
 * A project has several **environments** (`local`, `prod`, and any custom ones
 * like `staging`). Most keys hold ONE value everywhere (`shared`); some DIFFER
 * per environment (`byEnvironment`, e.g. a localhost vs Atlas `MONGO_URI`). The
 * invariant: a key lives in `shared` OR in `byEnvironment` — never both. The
 * materialized set for an environment is `resolveEnvironment` (shared overlaid
 * with that env's per-env values).
 */

const SecretsMetaSchema = z.object({
  lastPushedAt: z.string().optional(),
  lastReconciledAt: z.string().optional(),
})

const SecretsStoreSchema = z.object({
  environments: z.array(z.string()),
  shared: z.record(z.string()),
  byEnvironment: z.record(z.record(z.string())),
  meta: SecretsMetaSchema,
})

// The pre-T-056 flat shape: one value per key, no environments. Still on disk
// for projects created before this change — normalized on read (see below).
const LegacySecretsStoreSchema = z.object({
  env: z.record(z.string()),
  meta: SecretsMetaSchema,
})

export type SecretsStore = z.infer<typeof SecretsStoreSchema>

// What the list/patch endpoints report about a key — names + scope, never the
// value. `setIn` (perEnv only) names the environments that hold a non-empty value.
export type SecretKeyInfo = {
  name: string
  scope: 'shared' | 'perEnv'
  setIn?: string[]
}

const DEFAULT_ENVIRONMENTS = ['local', 'prod']

function freshStore(): SecretsStore {
  return {
    environments: [...DEFAULT_ENVIRONMENTS],
    shared: {},
    byEnvironment: { local: {}, prod: {} },
    meta: {},
  }
}

function storePath({ projectId }: { projectId: string }): string {
  return join(homedir(), '.dialocus', 'projects', `${projectId}.json`)
}

export async function readSecretsStore({ projectId }: { projectId: string }): Promise<SecretsStore> {
  let raw: string
  try {
    raw = await readFile(storePath({ projectId }), 'utf-8')
  } catch {
    // No store yet — a project with no secrets is the normal first state.
    return freshStore()
  }

  const parsed = JSON.parse(raw)

  // Legacy flat store: its single-value keys had one value across the board, so
  // they become `shared`. Normalized in memory; persisted in the new shape on
  // the next write.
  if (parsed && typeof parsed === 'object' && 'env' in parsed && !('environments' in parsed)) {
    const legacy = LegacySecretsStoreSchema.parse(parsed)
    return {
      environments: [...DEFAULT_ENVIRONMENTS],
      shared: legacy.env,
      byEnvironment: { local: {}, prod: {} },
      meta: legacy.meta,
    }
  }

  // A parse failure here means the file is corrupt (neither legacy nor valid);
  // surface it rather than silently dropping a project's secrets.
  return SecretsStoreSchema.parse(parsed)
}

export async function writeSecretsStore({
  projectId,
  store,
}: {
  projectId: string
  store: SecretsStore
}): Promise<void> {
  const path = storePath({ projectId })
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify(store, null, 2)}\n`, 'utf-8')
}

// The materialized key/value set for one environment: shared keys overlaid with
// that environment's per-env values. This is what write-env, push-github and
// reconcile operate on. An unknown env resolves to the shared keys alone.
export function resolveEnvironment({ store, env }: { store: SecretsStore; env: string }): Record<string, string> {
  return { ...store.shared, ...(store.byEnvironment[env] ?? {}) }
}

// Which layer a key currently lives in — the single place the invariant is read.
// `perEnv` if the key appears in any environment's map; null if untracked.
export function keyScope({ store, key }: { store: SecretsStore; key: string }): 'shared' | 'perEnv' | null {
  if (key in store.shared) return 'shared'
  if (store.environments.some((env) => key in (store.byEnvironment[env] ?? {}))) return 'perEnv'
  return null
}

// Structure-only view of the store for list/patch responses: every key with its
// scope, and (for per-env keys) which environments hold a non-empty value.
export function describeStoreKeys({ store }: { store: SecretsStore }): SecretKeyInfo[] {
  const keys: SecretKeyInfo[] = Object.keys(store.shared).map((name) => ({ name, scope: 'shared' as const }))

  const perEnvNames = new Set<string>()
  for (const env of store.environments) {
    for (const name of Object.keys(store.byEnvironment[env] ?? {})) perEnvNames.add(name)
  }
  for (const name of perEnvNames) {
    const setIn = store.environments.filter((env) => (store.byEnvironment[env]?.[name] ?? '') !== '')
    keys.push({ name, scope: 'perEnv', setIn })
  }
  return keys
}
