import { homedir } from 'node:os'
import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { getDb } from './db.js'
import type { SecretsStore } from './secrets-store.js'
import { writeSecretsStore } from './secrets-store.js'
import { isSecretsKeyConfigured } from './secrets-crypto.js'

/**
 * One-time, idempotent startup migration of secrets from the legacy per-machine
 * local files (`~/.dialocus/projects/<projectId>.json`) into the encrypted shared
 * DB (T-072). Pre-T-072, the local file WAS the source of truth; now it's a
 * migration source + backup. Runs once at boot:
 *
 *   - skip entirely (WARN) if `DIALOCUS_SECRETS_KEY` is unset — can't encrypt;
 *   - for each local file with NO `project_secrets` doc yet, read + normalize it,
 *     then `writeSecretsStore` (which encrypts) — local file is RETAINED as backup;
 *   - skip a project that already has a DB doc (never overwrite from a stale file).
 *
 * Greppable INFO/WARN logging; never throws (a bad file is logged and skipped so
 * one corrupt project can't block startup).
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

// The pre-T-056 flat shape: one value per key, no environments. Its single-value
// keys held one value across the board, so they normalize to `shared`.
const LegacyFlatStoreSchema = z.object({
  env: z.record(z.string()),
  meta: SecretsMetaSchema,
})

const DEFAULT_ENVIRONMENTS = ['local', 'prod']

function secretsDir(): string {
  return join(homedir(), '.dialocus', 'projects')
}

// Parse a local file's contents into the plaintext in-memory store, normalizing the
// legacy flat shape. Same normalization the old file-backed `readSecretsStore` did.
function parseLocalStore(raw: string): SecretsStore {
  const parsed = JSON.parse(raw)
  if (parsed && typeof parsed === 'object' && 'env' in parsed && !('environments' in parsed)) {
    const legacy = LegacyFlatStoreSchema.parse(parsed)
    return {
      environments: [...DEFAULT_ENVIRONMENTS],
      shared: legacy.env,
      byEnvironment: { local: {}, prod: {} },
      meta: legacy.meta,
    }
  }
  return SecretsStoreSchema.parse(parsed)
}

export async function migrateLocalSecretsToDb(): Promise<void> {
  if (!isSecretsKeyConfigured()) {
    console.warn('WARN: skipping secrets migration — DIALOCUS_SECRETS_KEY not set, cannot encrypt local files into the DB')
    return
  }

  let files: string[]
  try {
    files = (await readdir(secretsDir())).filter((name) => name.endsWith('.json'))
  } catch {
    return // no local secrets dir on this host — nothing to migrate
  }

  const col = getDb().collection('project_secrets')
  for (const file of files) {
    const projectId = file.replace(/\.json$/, '')
    if (await col.findOne({ projectId })) continue // already in the DB — never overwrite from a stale file

    let store: SecretsStore
    try {
      store = parseLocalStore(await readFile(join(secretsDir(), file), 'utf-8'))
    } catch (err) {
      console.warn(`WARN: could not migrate secrets for project ${projectId} (${(err as Error).message}); skipped`)
      continue
    }

    await writeSecretsStore({ projectId, store })
    console.log(`INFO: migrated secrets for project ${projectId} to encrypted DB (local file retained as backup)`)
  }
}
