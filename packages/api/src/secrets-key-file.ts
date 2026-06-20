import { homedir } from 'node:os'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'

/**
 * The per-host secrets-key file (T-074) — the ONLY module that touches
 * `~/.dialocus/secrets-key`. It holds the AES master key as a raw string (no JSON),
 * mode `0600`, alongside the existing `~/.dialocus/projects/` per-host state.
 *
 * It is the SECOND source for the key after `DIALOCUS_SECRETS_KEY`: the env var wins
 * when set, otherwise this file is read (see secrets-crypto.ts). Reads are sync and
 * happen per request (via the `locked()` guard), so the result is cached in-process;
 * the set endpoint calls `invalidateKeyFileCache()` after writing so a newly-set key
 * is picked up without a restart and without re-stat-ing the disk on every call.
 */

export function keyFilePath(): string {
  return join(homedir(), '.dialocus', 'secrets-key')
}

// Cached read result. `null` means "checked, no key" — distinct from "not yet
// checked" (the outer cache being null). This lets a missing file be cached too,
// so we don't hit the disk on every request when no key is configured.
let cached: { value: string | null } | null = null

// The key in the file, trimmed, or null if the file is absent/empty.
export function readKeyFile(): string | null {
  if (cached) return cached.value
  try {
    const raw = readFileSync(keyFilePath(), 'utf-8').trim()
    cached = { value: raw.length ? raw : null }
  } catch {
    cached = { value: null } // absent file — the normal unconfigured state
  }
  return cached.value
}

// Drop the cache so the next read reflects a just-written (or deleted) file.
export function invalidateKeyFileCache(): void {
  cached = null
}

// Write the key with owner-only permissions, creating `~/.dialocus` if needed, then
// invalidate the cache. Callers guard against overwriting an existing key (rotation
// is out of scope — see the POST /api/secrets/key 409).
export function writeKeyFile({ key }: { key: string }): void {
  mkdirSync(dirname(keyFilePath()), { recursive: true })
  writeFileSync(keyFilePath(), key, { mode: 0o600 })
  invalidateKeyFileCache()
}
