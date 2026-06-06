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
 */

const SecretsStoreSchema = z.object({
  env: z.record(z.string()),
  meta: z.object({
    lastPushedAt: z.string().optional(),
    lastReconciledAt: z.string().optional(),
  }),
})

export type SecretsStore = z.infer<typeof SecretsStoreSchema>

function storePath({ projectId }: { projectId: string }): string {
  return join(homedir(), '.dialocus', 'projects', `${projectId}.json`)
}

export async function readSecretsStore({ projectId }: { projectId: string }): Promise<SecretsStore> {
  let raw: string
  try {
    raw = await readFile(storePath({ projectId }), 'utf-8')
  } catch {
    // No store yet — a project with no secrets is the normal first state.
    return { env: {}, meta: {} }
  }
  // A parse failure here means the file is corrupt; surface it rather than
  // silently dropping a project's secrets.
  return SecretsStoreSchema.parse(JSON.parse(raw))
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
