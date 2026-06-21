import { readSecretsStore } from './secrets-store.js'
import type { SecretsStore } from './secrets-store.js'
import { SecretsLockedError } from './secrets-crypto.js'

/**
 * The testable logic behind the host-bootstrap CLI (T-088), kept out of the
 * imperative `scripts/bootstrap-host.ts` so the file-format and key-selection rules
 * can be unit-tested without prompts, the filesystem, Mongo, or the Atlas CLI. The
 * script sequences side effects; this module holds the pieces worth testing.
 */

// Keys this host OWNS via its own bootstrap prompts. They are written to
// `packages/api/.env` from the prompts and MUST NOT be overwritten when the rest of
// the secrets are pulled down from the store: a macOS `MONGODB_URI` / projects-root
// from the source host is wrong on this (Android/Linux) box. Named here so the
// pull-down selection and its test share exactly one definition.
export const HOST_SPECIFIC_ENV_KEYS = ['MONGODB_URI', 'MONGODB_DB', 'DIALOCUS_PROJECTS_ROOT'] as const

// A bare `.env` value round-trips unquoted unless it carries whitespace, a comment
// marker, or quote characters a reader would otherwise interpret.
function needsQuoting(value: string): boolean {
  return /\s/.test(value) || value.includes('#') || value.includes('"') || value.includes("'")
}

// Single quotes are literal in dotenv (no escape processing) — the safe default.
// Fall back to double quotes only when the value itself contains a single quote.
function formatEnvValue(value: string): string {
  if (!needsQuoting(value)) return value
  if (!value.includes("'")) return `'${value}'`
  return `"${value.replace(/"/g, '\\"')}"`
}

/**
 * Merge `updates` into the text of a `.env` file (or empty): keys already present
 * are updated IN PLACE, keys that are new are appended, and every other line
 * (unrelated keys, comments, blanks) is preserved verbatim. Values that need it are
 * quoted. Pure — the only file-format logic in the bootstrap, so it lives here to be
 * unit-tested rather than buried in the I/O script.
 */
export function mergeEnvContent({
  existing,
  updates,
}: {
  existing: string
  updates: Record<string, string>
}): string {
  const pending = new Set(Object.keys(updates))
  // Drop a single trailing newline so its empty tail element doesn't push appended
  // keys past a blank line; the result re-adds exactly one trailing newline.
  const lines = existing.length ? existing.replace(/\n$/, '').split('\n') : []

  const out = lines.map((line) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) return line // comment / blank — keep verbatim
    const eq = trimmed.indexOf('=')
    if (eq === -1) return line
    const key = trimmed.slice(0, eq).trim()
    if (!(key in updates)) return line // unrelated key — keep verbatim
    pending.delete(key)
    return `${key}=${formatEnvValue(updates[key])}`
  })

  // Append the keys that weren't already present, in their insertion order.
  for (const key of Object.keys(updates)) {
    if (pending.has(key)) out.push(`${key}=${formatEnvValue(updates[key])}`)
  }

  return out.length ? `${out.join('\n')}\n` : ''
}

/**
 * The keys to materialize into `.env` when pulling the source host's secrets down:
 * every resolved `local` key EXCEPT the host-owned ones, which this host's prompts
 * already set and must keep. Pure so the selection rule is asserted in the test.
 */
export function selectPulledDownEnv({ resolved }: { resolved: Record<string, string> }): Record<string, string> {
  const hostOwned = new Set<string>(HOST_SPECIFIC_ENV_KEYS)
  const picked: Record<string, string> = {}
  for (const [key, value] of Object.entries(resolved)) {
    if (!hostOwned.has(key)) picked[key] = value
  }
  return picked
}

// The outcome of checking the configured key against the dialocus self-project's
// store. `selfProjectId` null means the row is absent (can't prove the key);
// `keyDecrypts` false with a non-null id means the key is wrong.
export type StoreKeyCheck = { selfProjectId: string | null; keyDecrypts: boolean; error?: string }

/**
 * Verify the configured encryption key against the dialocus self-project's store:
 * look the row up, read+decrypt its secrets. A missing row leaves the key unproven
 * (`selfProjectId` null); a decrypt/locked failure means the key is wrong. The
 * lookup and the store reader are injected (like `resolveSelfSecret`) so the test
 * drives it against REAL Mongo with the real `readSecretsStore`.
 */
export async function verifySelfStoreKey({
  findSelfProject,
  readStore = readSecretsStore,
}: {
  findSelfProject: () => Promise<{ id: string } | null>
  readStore?: (args: { projectId: string }) => Promise<SecretsStore>
}): Promise<StoreKeyCheck> {
  const project = await findSelfProject()
  if (!project) return { selfProjectId: null, keyDecrypts: false }
  try {
    await readStore({ projectId: project.id })
    return { selfProjectId: project.id, keyDecrypts: true }
  } catch (err) {
    const error = err instanceof SecretsLockedError ? 'secrets locked: no key configured' : (err as Error).message
    return { selfProjectId: project.id, keyDecrypts: false, error }
  }
}
