import { z } from 'zod'
import { getDb } from './db.js'
import { assertSecretsAvailable, encryptValue, decryptValue } from './secrets-crypto.js'

/**
 * Per-project secrets store — the ONLY place secret VALUES live.
 *
 * Values are kept in the shared MongoDB collection `project_secrets`, one document
 * per project, **encrypted at rest** (AES-256-GCM, key from `DIALOCUS_SECRETS_KEY`
 * via scrypt — see secrets-crypto.ts). This makes secrets portable across machines
 * (T-072): a second host pointed at the same Atlas reads the same secrets once it
 * has the same key. Key NAMES and the `environments`/scope structure stay plaintext
 * (names aren't the sensitive part and the UI lists them without values); every
 * value string is ciphertext. The legacy `~/.dialocus/projects/<id>.json` files are
 * now a one-time migration source + backup (see secrets-migrate.ts), not the source
 * of truth. Nothing else should touch the collection — read/write go through here.
 *
 * The feature is LOCKED when `DIALOCUS_SECRETS_KEY` is unset: read/write throw
 * `SecretsLockedError` (callers map it to a 400) and the rest of the app runs.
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

// The in-memory store the rest of the code works on — values are PLAINTEXT here.
// On disk (Mongo) the same shape holds ciphertext values; read/write translate.
const SecretsStoreSchema = z.object({
  environments: z.array(z.string()),
  shared: z.record(z.string()),
  byEnvironment: z.record(z.record(z.string())),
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
const COLLECTION = 'project_secrets'

function freshStore(): SecretsStore {
  return {
    environments: [...DEFAULT_ENVIRONMENTS],
    shared: {},
    byEnvironment: { local: {}, prod: {} },
    meta: {},
  }
}

// The persisted (encrypted) document shape: same structure, value strings are the
// `encryptValue(...)` ciphertext. Validated on read to catch a corrupt doc rather
// than silently dropping a project's secrets.
const EncryptedStoreDocSchema = z.object({
  projectId: z.string(),
  environments: z.array(z.string()),
  shared: z.record(z.string()),
  byEnvironment: z.record(z.record(z.string())),
  meta: SecretsMetaSchema,
})

// Encrypt every value of a plaintext store into the persisted document shape.
function encryptStore(store: SecretsStore): { environments: string[]; shared: Record<string, string>; byEnvironment: Record<string, Record<string, string>>; meta: SecretsStore['meta'] } {
  const shared: Record<string, string> = {}
  for (const [key, value] of Object.entries(store.shared)) shared[key] = encryptValue(value)

  const byEnvironment: Record<string, Record<string, string>> = {}
  for (const [env, values] of Object.entries(store.byEnvironment)) {
    byEnvironment[env] = {}
    for (const [key, value] of Object.entries(values)) byEnvironment[env][key] = encryptValue(value)
  }
  return { environments: store.environments, shared, byEnvironment, meta: store.meta }
}

// Decrypt a persisted document back into the plaintext in-memory store the rest of
// the code expects. A wrong key (or tampering) throws here on the first value.
function decryptStore(doc: z.infer<typeof EncryptedStoreDocSchema>): SecretsStore {
  const shared: Record<string, string> = {}
  for (const [key, value] of Object.entries(doc.shared)) shared[key] = decryptValue(value)

  const byEnvironment: Record<string, Record<string, string>> = {}
  for (const [env, values] of Object.entries(doc.byEnvironment)) {
    byEnvironment[env] = {}
    for (const [key, value] of Object.entries(values)) byEnvironment[env][key] = decryptValue(value)
  }
  return { environments: doc.environments, shared, byEnvironment, meta: doc.meta }
}

export async function readSecretsStore({ projectId }: { projectId: string }): Promise<SecretsStore> {
  assertSecretsAvailable()
  const doc = await getDb().collection(COLLECTION).findOne({ projectId })
  // No document yet — a project with no secrets is the normal first state.
  if (!doc) return freshStore()
  return decryptStore(EncryptedStoreDocSchema.parse(doc))
}

export async function writeSecretsStore({
  projectId,
  store,
}: {
  projectId: string
  store: SecretsStore
}): Promise<void> {
  assertSecretsAvailable()
  await getDb()
    .collection(COLLECTION)
    .updateOne({ projectId }, { $set: { projectId, ...encryptStore(store) } }, { upsert: true })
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
