import { getDb } from './db.js'
import { readSecretsStore, resolveEnvironment } from './secrets-store.js'
import type { SecretsStore } from './secrets-store.js'
import { SecretsLockedError } from './secrets-crypto.js'

/**
 * Resolve one of Dialocus's OWN server-side secrets from the `dialocus` project's
 * encrypted store — the same DB store the Secrets tab manages — so the app dogfoods
 * the model it gives every other project. `resolveLaunchEnv` (routes/server.ts) is
 * the sibling pattern: it injects a *child* project's secrets into the dev server it
 * launches; this resolves the running app's *own* key for its own AI calls.
 *
 * Precedence mirrors `resolveLaunchEnv` (project secrets spread last → win): the
 * project store wins, `process.env` is the fallback. The fallback keeps a deployed
 * instance working off its injected env with no project row required.
 *
 * Every miss falls back gracefully — a self-secret lookup must never 500 the caller:
 * project not found, secrets locked on this host, or an absent/empty value all
 * degrade to `process.env[key]` (which may itself be `undefined`).
 */

// Which project row represents this running app. Env-overridable so a rename or a
// differently-named local project doesn't silently break self-resolution. Exported
// so the host-bootstrap CLI (T-088) looks the self-project up by the SAME slug when
// it verifies the encryption key against the store.
export const SELF_SLUG = process.env.DIALOCUS_SELF_SLUG ?? 'dialocus'
// Resolve the `local` layer, exactly like resolveLaunchEnv's LAUNCH_ENV.
const SELF_ENV = 'local'

// Default lookup of the self-project row by slug. Injectable in tests so the
// resolver can run on a host with a real secrets key without a real DB.
async function defaultFindSelfProject(): Promise<{ id: string } | null> {
  const project = await getDb().collection('projects').findOne({ slug: SELF_SLUG })
  return project ? { id: project.id as string } : null
}

export async function resolveSelfSecret({
  key,
  readStore = readSecretsStore,
  findSelfProject = defaultFindSelfProject,
}: {
  key: string
  readStore?: (args: { projectId: string }) => Promise<SecretsStore>
  findSelfProject?: () => Promise<{ id: string } | null>
}): Promise<string | undefined> {
  try {
    const project = await findSelfProject()
    if (project) {
      const store = await readStore({ projectId: project.id })
      const resolved = resolveEnvironment({ store, env: SELF_ENV })
      const value = resolved[key]
      if (value) {
        // Names/sources only — never log the secret value.
        console.log(`INFO: self-secret ${key} resolved from project store`)
        return value
      }
    }
  } catch (err) {
    // Locked on this host is an expected miss, not a failure — fall through to env.
    if (!(err instanceof SecretsLockedError)) throw err
  }
  console.log(`INFO: self-secret ${key} resolved from process.env`)
  return process.env[key]
}
